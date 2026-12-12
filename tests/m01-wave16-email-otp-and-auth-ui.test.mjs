import test from 'node:test';
import assert from 'node:assert/strict';
import { issueEmailOtp, normalizeGmail, normalizeOtpCode, verifyEmailOtp } from '../src/auth/platform-email-otp.js';
import { buildOtpEmail } from '../src/notifications/otp-email-sender.js';

function createMemoryOtpDb() {
  const rows = new Map();
  return {
    prepare(sql) {
      return {
        bind(...args) {
          return {
            async run() {
              if (sql.includes('DELETE FROM platform_otp_challenges')) {
                const [dest] = args;
                for (const [k, v] of rows.entries()) {
                  if (v.destination_key === dest && v.consumed_at_ms === null) rows.delete(k);
                }
                return { meta: { changes: 1 } };
              }
              if (sql.includes('INSERT INTO platform_otp_challenges')) {
                const [challenge_hash, destination_key, code_hash, issued_at_ms, expires_at_ms] = args;
                rows.set(challenge_hash, {
                  challenge_hash, channel: 'email', destination_key, code_hash,
                  attempts: 0, issued_at_ms, expires_at_ms, consumed_at_ms: null,
                });
                return { meta: { changes: 1 } };
              }
              if (sql.includes('SET attempts = attempts + 1')) {
                const [hash] = args;
                const row = rows.get(hash);
                if (row && row.attempts < 5) {
                  row.attempts += 1;
                  return { meta: { changes: 1 } };
                }
                return { meta: { changes: 0 } };
              }
              if (sql.includes('SET consumed_at_ms = ?')) {
                const [consumedAt, hash, nowMs] = args;
                const row = rows.get(hash);
                if (row && row.consumed_at_ms === null && row.attempts < 5 && row.expires_at_ms >= nowMs) {
                  row.consumed_at_ms = consumedAt;
                  return { meta: { changes: 1 } };
                }
                return { meta: { changes: 0 } };
              }
              return { meta: { changes: 0 } };
            },
            async first() {
              const [hash] = args;
              return rows.get(hash) ?? null;
            },
          };
        },
      };
    },
  };
}

test('6-digit Gmail OTP: issues, verifies Bangla/Latin digits once, rejects replay & builds Resend email', async () => {
  assert.equal(normalizeGmail('  ShopOwner@Gmail.COM '), 'shopowner@gmail.com');
  assert.equal(normalizeGmail('not-a-gmail@yahoo.com'), null);
  assert.equal(normalizeOtpCode('১২৩৪৫৬'), '123456');

  const db = createMemoryOtpDb();
  const now = 1_760_000_000_000;
  const issued = await issueEmailOtp(db, { gmail: 'ShopOwner@Gmail.com', purpose: 'signup', nowMs: now });
  assert.equal(issued.ok, true);
  assert.match(issued.otpCode, /^[0-9]{6}$/);

  const email = buildOtpEmail({ otpCode: issued.otpCode, purpose: 'signup', businessName: 'Hossain Hardware' });
  assert.match(email.subject, new RegExp(issued.otpCode));
  assert.match(email.html, /Hossain Hardware/);

  const bad = await verifyEmailOtp(db, {
    challengeToken: issued.challengeToken,
    gmail: 'shopowner@gmail.com',
    purpose: 'signup',
    otpCode: issued.otpCode === '000000' ? '111111' : '000000',
    nowMs: now + 1000,
  });
  assert.equal(bad.verified, false);
  assert.equal(bad.status, 401);

  const ok = await verifyEmailOtp(db, {
    challengeToken: issued.challengeToken,
    gmail: 'shopowner@gmail.com',
    purpose: 'signup',
    otpCode: issued.otpCode,
    nowMs: now + 2000,
  });
  assert.equal(ok.verified, true);

  // Replay must fail closed
  const replay = await verifyEmailOtp(db, {
    challengeToken: issued.challengeToken,
    gmail: 'shopowner@gmail.com',
    purpose: 'signup',
    otpCode: issued.otpCode,
    nowMs: now + 3000,
  });
  assert.equal(replay.verified, false);
});
