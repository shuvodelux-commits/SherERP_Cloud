import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import ownerWorker from '../src/m03-owner-redemption-worker.js';
import { createRealD1Adapter } from './fixtures/m03-owner-real-sqlite-harness.mjs';
import {
  EMAIL_OTP_LIMITS,
  canonicalGmailKey,
  issueEmailOtp,
  verifyEmailOtp,
} from '../src/auth/platform-email-otp.js';
import { verifyTurnstileToken } from '../src/auth/turnstile-verify.js';

const OWNER_ORIGIN = 'https://owner.example.test';
const ADMIN_ORIGIN = 'https://admin.example.test';

function openSecurityControlDb() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec('PRAGMA foreign_keys = ON;');
  for (const file of [
    'staging-migrations/platform-onboarding/0001_shop_reservations.sql',
    'staging-migrations/platform-onboarding/0002_shop_bindings.sql',
    'staging-migrations/platform-onboarding/0007_owner_gmail_approvals.sql',
    'staging-migrations/platform-onboarding/0013_platform_signup_requests.sql',
  ]) {
    sqlite.exec(readFileSync(file, 'utf8'));
  }
  return { sqlite, controlDb: createRealD1Adapter(sqlite), close: () => sqlite.close() };
}

function ownerEnv(controlDb, overrides = {}) {
  return {
    OWNER_LOGIN_ENABLED: 'true',
    OWNER_PUBLIC_SIGNUP_ENABLED: 'true',
    OWNER_STAFF_LOGIN_ENABLED: 'true',
    OWNER_AUTH_ORIGIN: OWNER_ORIGIN,
    PLATFORM_AUTH_ORIGIN: ADMIN_ORIGIN,
    PLATFORM_OWNER_CLIENT_ID: '1234567890-abcdefg.apps.googleusercontent.com',
    OWNER_INGRESS: { limit: async () => ({ success: true }) },
    CONTROL_DB: controlDb,
    ...overrides,
  };
}

function postJson(path, body, extraHeaders = {}) {
  return new Request(`${OWNER_ORIGIN}${path}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: OWNER_ORIGIN,
      'CF-Connecting-IP': '103.10.20.30',
      ...extraHeaders,
    },
    body: JSON.stringify(body),
  });
}

test('Security: canonicalGmailKey normalizes dot-variations and +alias tricks and enforces 60s cooldown + 5/24h cap', async () => {
  assert.equal(canonicalGmailKey('Shop.Owner+spam1@Gmail.COM'), 'shopowner@gmail.com');
  assert.equal(canonicalGmailKey('s.h.o.p.o.w.n.e.r@gmail.com'), 'shopowner@gmail.com');

  const { controlDb, close } = openSecurityControlDb();
  try {
    const t0 = 1_760_000_000_000;
    const first = await issueEmailOtp(controlDb, { gmail: 'shop.owner@gmail.com', purpose: 'signup', nowMs: t0 });
    assert.equal(first.ok, true);

    // Immediate resend using dot-variation hits 60s cooldown
    const tooFast = await issueEmailOtp(controlDb, {
      gmail: 's.h.o.p.owner@gmail.com',
      purpose: 'signup',
      nowMs: t0 + 15_000,
    });
    assert.equal(tooFast.ok, false);
    assert.equal(tooFast.status, 429);
    assert.equal(tooFast.retryAfterSeconds, 45);

    // After 60s, issuing up to 5 total codes in 24h succeeds; 6th fails with 429 daily limit
    let lastIssued = first;
    for (let i = 1; i < EMAIL_OTP_LIMITS.maxPerDay; i += 1) {
      const next = await issueEmailOtp(controlDb, {
        gmail: i % 2 === 0 ? 'shopowner@gmail.com' : 'shop.owner@gmail.com',
        purpose: 'signup',
        nowMs: t0 + i * (EMAIL_OTP_LIMITS.cooldownMs + 5_000),
      });
      assert.equal(next.ok, true, `attempt ${i + 1} should succeed`);
      lastIssued = next;
    }

    // Earlier unconsumed OTP was invalidated when newer OTP was issued
    const staleVerify = await verifyEmailOtp(controlDb, {
      challengeToken: first.challengeToken,
      gmail: 'shop.owner@gmail.com',
      purpose: 'signup',
      otpCode: first.otpCode,
      nowMs: t0 + 5 * (EMAIL_OTP_LIMITS.cooldownMs + 5_000) + 1000,
    });
    assert.equal(staleVerify.verified, false);

    // 6th OTP within 24h is blocked
    const dailyCapped = await issueEmailOtp(controlDb, {
      gmail: 'shopowner@gmail.com',
      purpose: 'signup',
      nowMs: t0 + EMAIL_OTP_LIMITS.maxPerDay * (EMAIL_OTP_LIMITS.cooldownMs + 5_000),
    });
    assert.equal(dailyCapped.ok, false);
    assert.equal(dailyCapped.status, 429);
    assert.match(dailyCapped.message, /Daily verification code limit/i);

    // Latest OTP verifies cleanly even with different dot placement
    const okVerify = await verifyEmailOtp(controlDb, {
      challengeToken: lastIssued.challengeToken,
      gmail: 's.h.o.p.o.w.n.e.r@gmail.com',
      purpose: 'signup',
      otpCode: lastIssued.otpCode,
      nowMs: t0 + (EMAIL_OTP_LIMITS.maxPerDay - 1) * (EMAIL_OTP_LIMITS.cooldownMs + 5_000) + 2000,
    });
    assert.equal(okVerify.verified, true);
  } finally {
    close();
  }
});

test('Security: POST /api/owner/signup enforces OTP when Resend is active, blocks +aliases, dot-dupes, and honeypot bots', async () => {
  const { controlDb, close } = openSecurityControlDb();
  try {
    let emailsSent = 0;
    const resendEnv = ownerEnv(controlDb, {
      EMAIL_PROVIDER: 'resend',
      RESEND_API_KEY: 're_test_key',
      EMAIL_FROM: 'noreply@myhisabiq.com',
      __EMAIL_FETCH_IMPL: async () => {
        emailsSent += 1;
        return new Response(JSON.stringify({ id: `email_${emailsSent}` }), { status: 200 });
      },
    });

    // 1. Bot omitting OTP fields is blocked with 400 when email OTP is active
    const bypassAttempt = await ownerWorker.fetch(
      postJson('/api/owner/signup', {
        businessName: 'Bot Spam Mart',
        businessCategory: 'Other',
        gmail: 'botspam@gmail.com',
        mobile: '01711112222',
      }),
      resendEnv,
    );
    assert.equal(bypassAttempt.status, 400);

    // 2. Honeypot trap rejects automated form fillers immediately
    const honeypotAttempt = await ownerWorker.fetch(
      postJson('/api/owner/signup/otp/send', {
        gmail: 'realowner@gmail.com',
        mobile: '01711112222',
        businessName: 'Real Hardware',
        website: 'https://spam-link.example',
      }),
      resendEnv,
    );
    assert.equal(honeypotAttempt.status, 400);
    assert.equal(emailsSent, 0);

    // 3. Plus-alias Gmail is rejected on OTP send
    const aliasAttempt = await ownerWorker.fetch(
      postJson('/api/owner/signup/otp/send', {
        gmail: 'realowner+bot1@gmail.com',
        mobile: '01711112222',
        businessName: 'Real Hardware',
      }),
      resendEnv,
    );
    assert.equal(aliasAttempt.status, 400);
    assert.equal(emailsSent, 0);

    // 4. Legitimate verified signup succeeds once OTP is checked
    const issued = await issueEmailOtp(controlDb, { gmail: 'real.owner@gmail.com', purpose: 'signup' });
    assert.equal(issued.ok, true);
    const created = await ownerWorker.fetch(
      postJson('/api/owner/signup', {
        businessName: 'Real Hardware',
        businessCategory: 'Hardware & Sanitary',
        gmail: 'real.owner@gmail.com',
        mobile: '01711112222',
        otpChallengeToken: issued.challengeToken,
        otpCode: issued.otpCode,
      }),
      resendEnv,
    );
    assert.equal(created.status, 201);

    // 5. Dot-variation of same Gmail is blocked as 409 duplicate before sending any OTP
    const dotDupeOtp = await ownerWorker.fetch(
      postJson('/api/owner/signup/otp/send', {
        gmail: 'r.e.a.l.owner@gmail.com',
        mobile: '01811113333',
        businessName: 'Clone Hardware',
      }),
      resendEnv,
    );
    assert.equal(dotDupeOtp.status, 409);
    assert.equal(emailsSent, 0);
  } finally {
    close();
  }
});

test('Security: POST /api/owner/recovery/otp/send never emails unregistered Gmails and rate-limits registered owners', async () => {
  const { sqlite, controlDb, close } = openSecurityControlDb();
  try {
    const shopId = crypto.randomUUID();
    const dbId = crypto.randomUUID();
    const marker = crypto.randomUUID();
    const now = Date.now();
    sqlite.prepare('INSERT INTO platform_shop_reservations VALUES (?,?,?,?,?)')
      .run(shopId, crypto.randomUUID(), 'Approved Mart', 'admin-sub', now - 10_000);
    sqlite.prepare('INSERT INTO platform_shop_bindings VALUES (?,?,?,?,?)')
      .run(shopId, dbId, marker, 'admin-sub', now - 9_000);
    sqlite.prepare('INSERT INTO platform_owner_gmail_approvals VALUES (?,?,?,?)')
      .run(shopId, 'approved.owner@gmail.com', 'admin-sub', now - 8_000);

    const emailedTo = [];
    const env = ownerEnv(controlDb, {
      EMAIL_PROVIDER: 'resend',
      RESEND_API_KEY: 're_test_key',
      EMAIL_FROM: 'noreply@myhisabiq.com',
      __EMAIL_FETCH_IMPL: async (_url, init) => {
        const parsed = JSON.parse(init.body);
        emailedTo.push(...parsed.to);
        return new Response(JSON.stringify({ id: `rec_${emailedTo.length}` }), { status: 200 });
      },
    });

    // 1. Unknown/victim Gmail gets indistinguishable 200 but ZERO outbound emails
    const strangerRes = await ownerWorker.fetch(
      postJson('/api/owner/recovery/otp/send', { gmail: 'random.stranger@gmail.com' }),
      env,
    );
    assert.equal(strangerRes.status, 200);
    const strangerJson = await strangerRes.json();
    assert.equal(strangerJson.success, true);
    assert.match(strangerJson.data.challengeToken, /^[0-9a-f]{64}$/);
    assert.equal(emailedTo.length, 0, 'Unregistered Gmail must never receive recovery email');

    // 2. Approved owner Gmail receives exactly 1 recovery email
    const ownerRes = await ownerWorker.fetch(
      postJson('/api/owner/recovery/otp/send', { gmail: 'approved.owner@gmail.com' }),
      env,
    );
    assert.equal(ownerRes.status, 200);
    assert.deepEqual(emailedTo, ['approved.owner@gmail.com']);

    // 3. Immediate second request (even via dot-variation) is blocked with 429 + Retry-After
    const floodRes = await ownerWorker.fetch(
      postJson('/api/owner/recovery/otp/send', { gmail: 'approvedowner@gmail.com' }),
      env,
    );
    assert.equal(floodRes.status, 429);
    assert.ok(Number(floodRes.headers.get('Retry-After')) >= 1);
    assert.equal(emailedTo.length, 1);
  } finally {
    close();
  }
});

test('Security: Turnstile siteverify enforces token/action/hostname when TURNSTILE_SECRET is set and OWNER_OTP_LIMITER blocks abuse', async () => {
  const { controlDb, close } = openSecurityControlDb();
  try {
    const req = postJson('/api/owner/signup/otp/send', { gmail: 'test@gmail.com' });

    // Unit check: missing token -> 400
    const missing = await verifyTurnstileToken(req, { TURNSTILE_SECRET: 'sec_123' }, '', {
      expectedAction: 'signup',
      fetchImpl: async () => new Response(JSON.stringify({ success: true }), { status: 200 }),
    });
    assert.equal(missing.ok, false);
    assert.equal(missing.status, 400);

    // Unit check: action mismatch -> 403
    const badAction = await verifyTurnstileToken(req, { TURNSTILE_SECRET: 'sec_123' }, 'tok_abc', {
      expectedAction: 'signup',
      fetchImpl: async () => new Response(JSON.stringify({
        success: true,
        action: 'other',
        hostname: 'owner.example.test',
      }), { status: 200 }),
    });
    assert.equal(badAction.ok, false);
    assert.equal(badAction.status, 403);

    // Unit check: valid token + matching action + matching hostname -> ok
    const goodToken = await verifyTurnstileToken(req, { TURNSTILE_SECRET: 'sec_123' }, 'tok_valid', {
      expectedAction: 'signup',
      fetchImpl: async () => new Response(JSON.stringify({
        success: true,
        action: 'signup',
        hostname: 'owner.example.test',
      }), { status: 200 }),
    });
    assert.equal(goodToken.ok, true);

    // Route check: Turnstile blocks /api/owner/signup/otp/send when secret is configured and token missing
    const tsEnv = ownerEnv(controlDb, {
      TURNSTILE_SECRET: 'sec_123',
      TURNSTILE_SITE_KEY: '0x4AAAAAAATestSiteKey1234',
      __TURNSTILE_FETCH_IMPL: async () => new Response(JSON.stringify({
        success: true,
        action: 'signup',
        hostname: 'owner.example.test',
      }), { status: 200 }),
    });
    const blockedNoToken = await ownerWorker.fetch(
      postJson('/api/owner/signup/otp/send', { gmail: 'newbiz@gmail.com', mobile: '01799887766' }),
      tsEnv,
    );
    assert.equal(blockedNoToken.status, 400);

    // GET /signup includes Turnstile script & widget when TURNSTILE_SITE_KEY is configured
    const signupPage = await ownerWorker.fetch(new Request(`${OWNER_ORIGIN}/signup`), tsEnv);
    assert.equal(signupPage.status, 200);
    assert.match(signupPage.headers.get('Content-Security-Policy') || '', /challenges\.cloudflare\.com/);
    const html = await signupPage.text();
    assert.match(html, /class="cf-turnstile"/);
    assert.match(html, /name="website"/);

    // Dedicated OWNER_OTP_LIMITER blocks /api/owner/staff/resolve-shop floods with 429
    const limitedStaff = await ownerWorker.fetch(
      postJson('/api/owner/staff/resolve-shop', { mobile: '01711223344' }),
      ownerEnv(controlDb, {
        OWNER_OTP_LIMITER: { limit: async () => ({ success: false }) },
      }),
    );
    assert.equal(limitedStaff.status, 429);
  } finally {
    close();
  }
});
