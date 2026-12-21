/**
 * Simplified 6-Digit Staff Activation / Password Reset Code Service
 * (M13-W6 TypeScript).
 *
 * Reuses the existing Control D1 `platform_otp_challenges` table (channel='email',
 * 10-minute TTL, max 5 attempts, single-use atomic consumption) so Shop Owners can
 * give staff a 6-digit numeric code instead of a 36-char Shop UUID + 64-char hex token.
 */
import type { D1DatabaseLike } from '../types/worker-env.js';

export interface IssueStaffActivationCodeOptions {
  readonly shopId?: unknown;
  readonly mobile?: unknown;
  readonly nowMs?: number;
}

export type IssueStaffActivationCodeResult =
  | {
      readonly ok: true;
      readonly shopId: string;
      readonly mobile: string;
      readonly code: string;
      readonly expiresInSeconds: number;
    }
  | {
      readonly ok: false;
      readonly status: number;
      readonly message: string;
    };

export interface ConsumeStaffActivationCodeOptions {
  readonly shopId?: unknown;
  readonly mobile?: unknown;
  readonly code?: unknown;
  readonly nowMs?: number;
}

export type ConsumeStaffActivationCodeResult =
  | {
      readonly verified: true;
      readonly shopId: string;
      readonly mobile: string;
    }
  | {
      readonly verified: false;
      readonly status: number;
      readonly message: string;
    };

interface StaffCodeChallengeRow {
  readonly challenge_hash?: string;
  readonly code_hash?: string;
  readonly attempts?: number | string;
  readonly expires_at_ms?: number | string;
  readonly consumed_at_ms?: number | string | null;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const OTP6_RE = /^[0-9]{6}$/;
const CODE_TTL_MS = 10 * 60 * 1000; // 10 minutes (within CHECK <= 600000)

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

function randomCode6(): string {
  const buf = new Uint32Array(1);
  crypto.getRandomValues(buf);
  return String(buf[0] % 1_000_000).padStart(6, '0');
}

function normalizeBdMobile(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const latin = raw
    .replace(/[০-৯]/g, (d) => String('০১২৩৪৫৬৭৮৯'.indexOf(d)))
    .trim()
    .replace(/[\s-]/g, '');
  if (/^\+?8801[3-9]\d{8}$/.test(latin)) return latin.replace(/^\+?880/, '0');
  if (/^1[3-9]\d{8}$/.test(latin)) return `0${latin}`;
  return /^01[3-9]\d{8}$/.test(latin) ? latin : null;
}

function normalizeCode6(raw: unknown): string | null {
  if (typeof raw !== 'string' && typeof raw !== 'number') return null;
  const latin = String(raw).replace(/[০-৯]/g, (d) => String('০১২৩৪৫৬৭৮৯'.indexOf(d))).trim();
  return OTP6_RE.test(latin) ? latin : null;
}

export async function issueStaffActivationCode(
  controlDb: D1DatabaseLike | null | undefined,
  { shopId, mobile, nowMs = Date.now() }: IssueStaffActivationCodeOptions = {},
): Promise<IssueStaffActivationCodeResult> {
  if (!controlDb?.prepare) return { ok: false, status: 503, message: 'Activation database unavailable.' };
  const cleanShopId = typeof shopId === 'string' ? shopId.trim().toLowerCase() : '';
  const phoneKey = normalizeBdMobile(mobile);
  if (!UUID_RE.test(cleanShopId) || !phoneKey) {
    return { ok: false, status: 400, message: 'Valid shop ID and Bangladesh mobile number are required.' };
  }

  const destinationKey = `staff:${cleanShopId}:${phoneKey}`.slice(0, 128);
  const challengeHash = await sha256Hex(randomHex(32));
  const code = randomCode6();
  const codeHash = await sha256Hex(`${challengeHash}:${code}`);
  const issuedAtMs = Number(nowMs);
  const expiresAtMs = issuedAtMs + CODE_TTL_MS;

  await controlDb.prepare(
    `DELETE FROM platform_otp_challenges
     WHERE channel = 'email' AND destination_key = ? AND consumed_at_ms IS NULL`,
  ).bind(destinationKey).run();

  await controlDb.prepare(
    `INSERT INTO platform_otp_challenges(
       challenge_hash, channel, destination_key, code_hash,
       attempts, issued_at_ms, expires_at_ms, consumed_at_ms
     ) VALUES (?, 'email', ?, ?, 0, ?, ?, NULL)`,
  ).bind(challengeHash, destinationKey, codeHash, issuedAtMs, expiresAtMs).run();

  return {
    ok: true,
    shopId: cleanShopId,
    mobile: phoneKey,
    code,
    expiresInSeconds: Math.floor(CODE_TTL_MS / 1000),
  };
}

export async function consumeStaffActivationCode(
  controlDb: D1DatabaseLike | null | undefined,
  { shopId, mobile, code, nowMs = Date.now() }: ConsumeStaffActivationCodeOptions = {},
): Promise<ConsumeStaffActivationCodeResult> {
  if (!controlDb?.prepare) return { verified: false, status: 503, message: 'Activation database unavailable.' };
  const cleanShopId = typeof shopId === 'string' ? shopId.trim().toLowerCase() : '';
  const phoneKey = normalizeBdMobile(mobile);
  const cleanCode = normalizeCode6(code);
  if (!UUID_RE.test(cleanShopId) || !phoneKey || !cleanCode) {
    return { verified: false, status: 400, message: 'Enter a valid mobile number and 6-digit activation code.' };
  }

  const destinationKey = `staff:${cleanShopId}:${phoneKey}`.slice(0, 128);
  const row = await controlDb.prepare(
    `SELECT challenge_hash, code_hash, attempts, expires_at_ms, consumed_at_ms
     FROM platform_otp_challenges
     WHERE channel = 'email' AND destination_key = ? AND consumed_at_ms IS NULL
     ORDER BY issued_at_ms DESC
     LIMIT 1`,
  ).bind(destinationKey).first<StaffCodeChallengeRow>();

  if (!row) {
    return { verified: false, status: 401, message: 'Activation code is invalid, expired, or already used.' };
  }
  if (Number(nowMs) > Number(row.expires_at_ms)) {
    return { verified: false, status: 401, message: 'Activation code has expired. Ask your Shop Owner for a new 6-digit code.' };
  }
  if (Number(row.attempts) >= 5) {
    return { verified: false, status: 429, message: 'Too many incorrect attempts. Ask your Shop Owner for a new 6-digit code.' };
  }

  const expectedHash = await sha256Hex(`${row.challenge_hash}:${cleanCode}`);
  if (expectedHash !== row.code_hash) {
    await controlDb.prepare(
      `UPDATE platform_otp_challenges
       SET attempts = attempts + 1
       WHERE challenge_hash = ? AND attempts < 5`,
    ).bind(row.challenge_hash).run();
    return { verified: false, status: 401, message: 'Incorrect 6-digit activation code.' };
  }

  const consumed = await controlDb.prepare(
    `UPDATE platform_otp_challenges
     SET consumed_at_ms = ?
     WHERE challenge_hash = ? AND consumed_at_ms IS NULL AND attempts < 5 AND expires_at_ms >= ?`,
  ).bind(Number(nowMs), row.challenge_hash, Number(nowMs)).run();

  if (Number(consumed?.meta?.changes ?? 0) !== 1) {
    return { verified: false, status: 401, message: 'Activation code is no longer valid.' };
  }

  return { verified: true, shopId: cleanShopId, mobile: phoneKey };
}
