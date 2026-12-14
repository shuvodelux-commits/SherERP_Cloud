/**
 * 6-Digit Gmail OTP Challenge Service (Control D1 `platform_otp_challenges`).
 *
 * Supports registration (`purpose = 'signup'`) and account recovery (`purpose = 'recovery'`)
 * using the existing `platform_otp_challenges` table (channel='email', 10-minute TTL,
 * max 5 attempts, single-use atomic consumption, 60-second resend cooldown, and
 * 5-email per 24-hour cap keyed by dot/alias-canonicalized Gmail).
 */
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
});

function toHex(bytes) {
  return [...new Uint8Array(bytes)].map(b => b.toString(16).padStart(2, '0')).join('');
}

async function sha256Hex(text) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(text)));
  return toHex(digest);
}

function randomHex(byteCount = 32) {
  const buf = new Uint8Array(byteCount);
  crypto.getRandomValues(buf);
  return toHex(buf);
}

function randomOtp6() {
  const buf = new Uint32Array(1);
  crypto.getRandomValues(buf);
  return String(buf[0] % 1_000_000).padStart(6, '0');
}

export function normalizeGmail(raw) {
  if (typeof raw !== 'string') return null;
  const cleaned = raw.trim().toLowerCase();
  return GMAIL_RE.test(cleaned) ? cleaned : null;
}

/**
 * Strips Gmail dot-variations and `+alias` tags into a canonical key so a single
 * Gmail inbox cannot bypass resend cooldowns, daily OTP caps, or duplicate-signup checks.
 */
export function canonicalGmailKey(raw) {
  const normalized = normalizeGmail(raw);
  if (!normalized) return null;
  const localPart = normalized.slice(0, normalized.indexOf('@'));
  const withoutPlus = localPart.split('+')[0];
  const canonicalLocal = withoutPlus.replaceAll('.', '');
  if (!CANONICAL_LOCAL_RE.test(canonicalLocal)) return null;
  return `${canonicalLocal}@gmail.com`;
}

export function normalizeOtpCode(raw) {
  if (typeof raw !== 'string' && typeof raw !== 'number') return null;
  const latin = String(raw).replace(/[০-৯]/g, d => String('০১২৩৪৫৬৭৮৯'.indexOf(d))).trim();
  return OTP6_RE.test(latin) ? latin : null;
}

export async function issueEmailOtp(
  controlDb,
  { gmail, purpose = 'signup', nowMs = Date.now(), enforceLimits = true } = {},
) {
  if (!controlDb?.prepare) return { ok: false, status: 503, message: 'OTP database unavailable.' };
  const normalizedGmail = normalizeGmail(gmail);
  const canonicalKey = canonicalGmailKey(normalizedGmail);
  if (!normalizedGmail || !canonicalKey) {
    return { ok: false, status: 400, message: 'Enter a valid @gmail.com address.' };
  }
  const safePurpose = purpose === 'recovery' ? 'recovery' : 'signup';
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
    ).bind(destinationKey, windowStartMs).first();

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
  controlDb,
  { challengeToken, gmail, purpose = 'signup', otpCode, nowMs = Date.now() } = {},
) {
  if (!controlDb?.prepare) return { verified: false, status: 503, message: 'OTP database unavailable.' };
  const normalizedGmail = normalizeGmail(gmail);
  const canonicalKey = canonicalGmailKey(normalizedGmail);
  const code = normalizeOtpCode(otpCode);
  const token = typeof challengeToken === 'string' ? challengeToken.trim().toLowerCase() : '';
  if (!normalizedGmail || !canonicalKey || !code || !HEX64_RE.test(token)) {
    return { verified: false, status: 400, message: 'Enter a valid 6-digit verification code.' };
  }

  const safePurpose = purpose === 'recovery' ? 'recovery' : 'signup';
  const destinationKey = `${safePurpose}:${canonicalKey}`.slice(0, 128);
  const challengeHash = await sha256Hex(token);

  const row = await controlDb.prepare(
    `SELECT challenge_hash, destination_key, code_hash, attempts, expires_at_ms, consumed_at_ms
     FROM platform_otp_challenges
     WHERE challenge_hash = ? AND channel = 'email'
     LIMIT 1`,
  ).bind(challengeHash).first();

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

  if ((consumed?.meta?.changes ?? 0) !== 1) {
    return { verified: false, status: 401, message: 'Verification code is no longer valid.' };
  }

  return { verified: true, gmail: normalizedGmail, canonicalGmail: canonicalKey, purpose: safePurpose };
}
