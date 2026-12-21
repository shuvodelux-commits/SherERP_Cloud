/**
 * 6-Digit Gmail OTP Challenge Service (Control D1 `platform_otp_challenges`)
 * (M13-W6 TypeScript).
 *
 * Supports registration (`purpose = 'signup'`) and account recovery (`purpose = 'recovery'`)
 * using the existing `platform_otp_challenges` table (channel='email', 10-minute TTL,
 * max 5 attempts, single-use atomic consumption, 60-second resend cooldown, and
 * 5-email per 24-hour cap keyed by dot/alias-canonicalized Gmail).
 */
import type { D1DatabaseLike } from '../types/worker-env.js';

export type EmailOtpPurpose = 'signup' | 'recovery';

export interface IssueEmailOtpOptions {
  readonly gmail?: unknown;
  readonly purpose?: unknown;
  readonly nowMs?: number;
  readonly enforceLimits?: boolean;
}

export type IssueEmailOtpResult =
  | {
      readonly ok: true;
      readonly gmail: string;
      readonly canonicalGmail: string;
      readonly purpose: EmailOtpPurpose;
      readonly challengeToken: string;
      readonly otpCode: string;
      readonly expiresInSeconds: number;
    }
  | {
      readonly ok: false;
      readonly status: number;
      readonly message: string;
      readonly retryAfterSeconds?: number;
    };

export interface VerifyEmailOtpOptions {
  readonly challengeToken?: unknown;
  readonly gmail?: unknown;
  readonly purpose?: unknown;
  readonly otpCode?: unknown;
  readonly nowMs?: number;
}

export type VerifyEmailOtpResult =
  | {
      readonly verified: true;
      readonly gmail: string;
      readonly canonicalGmail: string;
      readonly purpose: EmailOtpPurpose;
    }
  | {
      readonly verified: false;
      readonly status: number;
      readonly message: string;
    };

interface RecentOtpStatsRow {
  readonly last_issued_ms?: number | string | null;
  readonly sent_24h?: number | string | null;
}

interface OtpChallengeRow {
  readonly challenge_hash?: string;
  readonly destination_key?: string;
  readonly code_hash?: string;
  readonly attempts?: number | string;
  readonly expires_at_ms?: number | string;
  readonly consumed_at_ms?: number | string | null;
}

const GMAIL_RE = /^[a-z0-9._%+-]{1,64}@gmail\.com$/;
const CANONICAL_LOCAL_RE = /^[a-z0-9_%-]{1,64}$/;
const HEX64_RE = /^[0-9a-f]{64}$/;
const OTP6_RE = /^[0-9]{6}$/;
const OTP_TTL_MS = 10 * 60 * 1000; // 10 minutes (within CHECK <= 600000)

export const EMAIL_OTP_LIMITS = Object.freeze({
  ttlMs: OTP_TTL_MS,
  cooldownMs: 60 * 1000,
  dailyWindowMs: 24 * 60 * 60 * 1000,
  maxPerDay: 5,
} as const);

function toHex(bytes: ArrayBuffer | Uint8Array): string {
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  return [...arr].map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(text)));
  return toHex(digest);
}

function randomHex(byteCount: number = 32): string {
  const buf = new Uint8Array(byteCount);
  crypto.getRandomValues(buf);
  return toHex(buf);
}

function randomOtp6(): string {
  const buf = new Uint32Array(1);
  crypto.getRandomValues(buf);
  return String(buf[0] % 1_000_000).padStart(6, '0');
}

export function normalizeGmail(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const cleaned = raw.trim().toLowerCase();
  return GMAIL_RE.test(cleaned) ? cleaned : null;
}

/**
 * Strips Gmail dot-variations and `+alias` tags into a canonical key so a single
 * Gmail inbox cannot bypass resend cooldowns, daily OTP caps, or duplicate-signup checks.
 */
export function canonicalGmailKey(raw: unknown): string | null {
  const normalized = normalizeGmail(raw);
  if (!normalized) return null;
  const localPart = normalized.slice(0, normalized.indexOf('@'));
  const withoutPlus = localPart.split('+')[0];
  const canonicalLocal = withoutPlus.replaceAll('.', '');
  if (!CANONICAL_LOCAL_RE.test(canonicalLocal)) return null;
  return `${canonicalLocal}@gmail.com`;
}

export function normalizeOtpCode(raw: unknown): string | null {
  if (typeof raw !== 'string' && typeof raw !== 'number') return null;
  const latin = String(raw).replace(/[০-৯]/g, (d) => String('০১২৩৪৫৬৭৮৯'.indexOf(d))).trim();
  return OTP6_RE.test(latin) ? latin : null;
}

export async function issueEmailOtp(
  controlDb: D1DatabaseLike | null | undefined,
  { gmail, purpose = 'signup', nowMs = Date.now(), enforceLimits = true }: IssueEmailOtpOptions = {},
): Promise<IssueEmailOtpResult> {
  if (!controlDb?.prepare) return { ok: false, status: 503, message: 'OTP database unavailable.' };
  const normalizedGmail = normalizeGmail(gmail);
  const canonicalKey = canonicalGmailKey(normalizedGmail);
  if (!normalizedGmail || !canonicalKey) {
    return { ok: false, status: 400, message: 'Enter a valid @gmail.com address.' };
  }
  const safePurpose: EmailOtpPurpose = purpose === 'recovery' ? 'recovery' : 'signup';
  const destinationKey = `${safePurpose}:${canonicalKey}`.slice(0, 128);
  const issuedAtMs = Number(nowMs);
  if (!Number.isSafeInteger(issuedAtMs) || issuedAtMs <= 0) {
    return { ok: false, status: 400, message: 'Invalid OTP timestamp.' };
  }

  if (enforceLimits) {
    const windowStartMs = issuedAtMs - EMAIL_OTP_LIMITS.dailyWindowMs;
    const recent = await controlDb.prepare(
      `SELECT MAX(issued_at_ms) AS last_issued_ms, COUNT(*) AS sent_24h
       FROM platform_otp_challenges
       WHERE channel = 'email' AND destination_key = ? AND issued_at_ms > ?`,
    ).bind(destinationKey, windowStartMs).first<RecentOtpStatsRow>();

    if (recent?.last_issued_ms !== null && recent?.last_issued_ms !== undefined) {
      const elapsedMs = issuedAtMs - Number(recent.last_issued_ms);
      if (elapsedMs >= 0 && elapsedMs < EMAIL_OTP_LIMITS.cooldownMs) {
        const retryAfterSeconds = Math.max(1, Math.ceil((EMAIL_OTP_LIMITS.cooldownMs - elapsedMs) / 1000));
        return {
          ok: false,
          status: 429,
          retryAfterSeconds,
          message: `Please wait ${retryAfterSeconds}s before requesting another verification code.`,
        };
      }
    }
    if (Number(recent?.sent_24h ?? 0) >= EMAIL_OTP_LIMITS.maxPerDay) {
      return {
        ok: false,
        status: 429,
        retryAfterSeconds: 3600,
        message: 'Daily verification code limit reached for this Gmail. Please try again tomorrow.',
      };
    }
  }

  const challengeToken = randomHex(32);
  const challengeHash = await sha256Hex(challengeToken);
  const otpCode = randomOtp6();
  const codeHash = await sha256Hex(`${challengeHash}:${otpCode}`);
  const expiresAtMs = issuedAtMs + OTP_TTL_MS;

  // Invalidate prior unconsumed codes WITHOUT deleting recent rows so 24h cap & cooldown persist.
  await controlDb.prepare(
    `UPDATE platform_otp_challenges
     SET consumed_at_ms = CASE WHEN ? >= issued_at_ms THEN ? ELSE issued_at_ms END
     WHERE channel = 'email' AND destination_key = ? AND consumed_at_ms IS NULL`,
  ).bind(issuedAtMs, issuedAtMs, destinationKey).run();

  // Prune stale rows older than 24h for this destination to prevent unbounded table growth.
  await controlDb.prepare(
    `DELETE FROM platform_otp_challenges
     WHERE channel = 'email' AND destination_key = ? AND issued_at_ms <= ?`,
  ).bind(destinationKey, issuedAtMs - EMAIL_OTP_LIMITS.dailyWindowMs).run();

  await controlDb.prepare(
    `INSERT INTO platform_otp_challenges(
       challenge_hash, channel, destination_key, code_hash,
       attempts, issued_at_ms, expires_at_ms, consumed_at_ms
     ) VALUES (?, 'email', ?, ?, 0, ?, ?, NULL)`,
  ).bind(challengeHash, destinationKey, codeHash, issuedAtMs, expiresAtMs).run();

  return {
    ok: true,
    gmail: normalizedGmail,
    canonicalGmail: canonicalKey,
    purpose: safePurpose,
    challengeToken,
    otpCode,
    expiresInSeconds: Math.floor(OTP_TTL_MS / 1000),
  };
}

export async function verifyEmailOtp(
  controlDb: D1DatabaseLike | null | undefined,
  { challengeToken, gmail, purpose = 'signup', otpCode, nowMs = Date.now() }: VerifyEmailOtpOptions = {},
): Promise<VerifyEmailOtpResult> {
  if (!controlDb?.prepare) return { verified: false, status: 503, message: 'OTP database unavailable.' };
  const normalizedGmail = normalizeGmail(gmail);
  const canonicalKey = canonicalGmailKey(normalizedGmail);
  const code = normalizeOtpCode(otpCode);
  const token = typeof challengeToken === 'string' ? challengeToken.trim().toLowerCase() : '';
  if (!normalizedGmail || !canonicalKey || !code || !HEX64_RE.test(token)) {
    return { verified: false, status: 400, message: 'Enter a valid 6-digit verification code.' };
  }

  const safePurpose: EmailOtpPurpose = purpose === 'recovery' ? 'recovery' : 'signup';
  const destinationKey = `${safePurpose}:${canonicalKey}`.slice(0, 128);
  const challengeHash = await sha256Hex(token);

  const row = await controlDb.prepare(
    `SELECT challenge_hash, destination_key, code_hash, attempts, expires_at_ms, consumed_at_ms
     FROM platform_otp_challenges
     WHERE challenge_hash = ? AND channel = 'email'
     LIMIT 1`,
  ).bind(challengeHash).first<OtpChallengeRow>();

  if (!row || row.destination_key !== destinationKey || row.consumed_at_ms !== null) {
    return { verified: false, status: 401, message: 'Verification code is invalid or already used.' };
  }
  if (Number(nowMs) > Number(row.expires_at_ms)) {
    return { verified: false, status: 401, message: 'Verification code has expired. Request a new code.' };
  }
  if (Number(row.attempts) >= 5) {
    return { verified: false, status: 429, message: 'Too many incorrect attempts. Request a new code.' };
  }

  const expectedHash = await sha256Hex(`${challengeHash}:${code}`);
  if (expectedHash !== row.code_hash) {
    await controlDb.prepare(
      `UPDATE platform_otp_challenges
       SET attempts = attempts + 1
       WHERE challenge_hash = ? AND attempts < 5`,
    ).bind(challengeHash).run();
    return { verified: false, status: 401, message: 'Incorrect 6-digit verification code.' };
  }

  const consumed = await controlDb.prepare(
    `UPDATE platform_otp_challenges
     SET consumed_at_ms = ?
     WHERE challenge_hash = ? AND consumed_at_ms IS NULL AND attempts < 5 AND expires_at_ms >= ?`,
  ).bind(Number(nowMs), challengeHash, Number(nowMs)).run();

  if (Number(consumed?.meta?.changes ?? 0) !== 1) {
    return { verified: false, status: 401, message: 'Verification code is no longer valid.' };
  }

  return { verified: true, gmail: normalizedGmail, canonicalGmail: canonicalKey, purpose: safePurpose };
}
