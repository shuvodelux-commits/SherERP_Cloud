import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { createRealD1Adapter } from './fixtures/m03-owner-real-sqlite-harness.mjs';
import { hashOpaqueSessionToken } from '../src/auth/session-token.js';
import {
  approveBusinessSignup,
  BD_BUSINESS_CATEGORIES,
  listBusinessSignups,
  rejectBusinessSignup,
  submitBusinessSignup,
} from '../src/auth/platform-signup-requests.js';
import {
  buildAccountRecoveryEmail,
  buildShopApprovedEmail,
  sendPlatformEmail,
} from '../src/notifications/email-provider.js';
import { sendBangladeshSmsOtp } from '../src/notifications/sms-provider.js';
import {
  listAvailablePoolSlots,
  resolveProvisioningMode,
  resolveShopDbBinding,
  runChunkedShopMigrations,
} from '../src/provisioning/shop-provisioning-router.js';

async function openControlDbWithSignupMigration() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec('PRAGMA foreign_keys = ON;');
  for (const file of [
    'staging-migrations/platform-auth/0001_platform_bootstrap.sql',
    'staging-migrations/platform-auth/0002_platform_sessions.sql',
    'staging-migrations/platform-onboarding/0001_shop_reservations.sql',
    'staging-migrations/platform-onboarding/0002_shop_bindings.sql',
    'staging-migrations/platform-onboarding/0007_owner_gmail_approvals.sql',
    'staging-migrations/platform-onboarding/0011_control_center_provisioning.sql',
    'staging-migrations/platform-onboarding/0013_platform_signup_requests.sql',
  ]) {
    sqlite.exec(readFileSync(file, 'utf8'));
  }
  // Idempotent re-apply of 0013 must succeed cleanly
  sqlite.exec(readFileSync('staging-migrations/platform-onboarding/0013_platform_signup_requests.sql', 'utf8'));

  const now = Date.now();
  const adminToken = 'a'.repeat(64);
  const setupHash = '1'.repeat(64);
  const bindingHash = '2'.repeat(64);
  sqlite.prepare('INSERT INTO platform_setup_tickets VALUES (?,?,?,?,?,?,NULL)')
    .run(setupHash, 'n'.repeat(43), 'https://accounts.google.com', 'super-admin-1', now - 10_000, now + 60_000);
  sqlite.prepare('INSERT INTO platform_first_superadmin VALUES (1,?,?,?,?)')
    .run('https://accounts.google.com', 'super-admin-1', setupHash, now - 5000);
  sqlite.prepare('INSERT INTO platform_admin_auth VALUES (1,1,1)').run();
  sqlite.prepare('INSERT INTO platform_login_challenges VALUES (?,?,?)')
    .run(bindingHash, 'c'.repeat(43), now + 60_000);
  sqlite.prepare('INSERT INTO platform_login_attempts VALUES (?,?)').run(bindingHash, now - 500);
  sqlite.prepare(`
    INSERT INTO platform_admin_sessions(token_hash, binding_hash, singleton, factor_version, otp_step, issued_at_ms, expires_at_ms)
    VALUES (?, ?, 1, 1, 1, ?, ?)
  `).run(await hashOpaqueSessionToken(adminToken), bindingHash, now - 200, now + 3_600_000);

  return { sqlite, db: createRealD1Adapter(sqlite), adminToken, close: () => sqlite.close() };
}

test('Phase 1: public signup validates Gmail, Bangla/BD mobile, BD categories, and blocks duplicate pending/approved apps', async () => {
  const { sqlite, db, close } = await openControlDbWithSignupMigration();
  try {
    assert.ok(BD_BUSINESS_CATEGORIES.includes('Hardware & Sanitary'));
    assert.ok(BD_BUSINESS_CATEGORIES.includes('Electronics & Mobile'));
    assert.ok(BD_BUSINESS_CATEGORIES.includes('Garments & Fashion'));

    // Rejects invalid Gmail, invalid mobile, invalid category, or extra spoofed fields
    for (const bad of [
      { gmail: 'user@yahoo.com', mobile: '01712345678', businessName: 'Test Shop', businessCategory: 'Hardware & Sanitary' },
      { gmail: 'owner@gmail.com', mobile: '12345', businessName: 'Test Shop', businessCategory: 'Hardware & Sanitary' },
      { gmail: 'owner@gmail.com', mobile: '01712345678', businessName: 'Test Shop', businessCategory: 'Invalid Category' },
      { gmail: 'owner@gmail.com', mobile: '01712345678', businessName: 'Test Shop', businessCategory: 'Hardware & Sanitary', status: 'APPROVED' },
    ]) {
      const r = await submitBusinessSignup(db, bad);
      assert.equal(r.status, 'invalid');
    }

    // Accepts Bangla digits mobile and normalizes Gmail + mobile
    const created = await submitBusinessSignup(db, {
      gmail: '  Kathmahal.Owner@Gmail.com ',
      mobile: '০১৭১২৩৪৫৬৭৮',
      businessName: 'Kathmahal Hardware',
      businessCategory: 'Hardware & Sanitary',
    });
    assert.equal(created.status, 'created');
    assert.equal(created.gmail, 'kathmahal.owner@gmail.com');
    assert.equal(created.mobileKey, '01712345678');
    assert.match(created.message, /check your gmail/i);

    // Duplicate Gmail or mobile while PENDING returns conflict
    const dupGmail = await submitBusinessSignup(db, {
      gmail: 'kathmahal.owner@gmail.com',
      mobile: '01811111111',
      businessName: 'Other Shop',
      businessCategory: 'Garments & Fashion',
    });
    assert.equal(dupGmail.status, 'conflict');
    const dupMobile = await submitBusinessSignup(db, {
      gmail: 'other.owner@gmail.com',
      mobile: '+8801712345678',
      businessName: 'Other Shop',
      businessCategory: 'Garments & Fashion',
    });
    assert.equal(dupMobile.status, 'conflict');

    // Immutability trigger blocks DELETE on platform_signup_requests
    assert.throws(() => sqlite.prepare('DELETE FROM platform_signup_requests').run(), /immutable/);
  } finally {
    close();
  }
});

test('Phase 1: Super Admin approves signup -> claims Pre-Warmed D1 pool slot, records Owner identity, and sends Brevo or Resend email', async () => {
  const { sqlite, db, adminToken, close } = await openControlDbWithSignupMigration();
  const poolSqlite = new DatabaseSync(':memory:');
  try {
    const poolDb = createRealD1Adapter(poolSqlite);
    const poolDbId = crypto.randomUUID();
    const signup = await submitBusinessSignup(db, {
      gmail: 'shop.one@gmail.com',
      mobile: '+8801799001122',
      businessName: 'Padma Electronics',
      businessCategory: 'Electronics & Mobile',
    });
    assert.equal(signup.status, 'created');

    // Unauthenticated list & approve fail closed
    assert.equal((await listBusinessSignups(db, '0'.repeat(64))).status, 'denied');
    assert.equal((await approveBusinessSignup({ CONTROL_DB: db }, '0'.repeat(64), { signupId: signup.signupId })).status, 'denied');

    const listed = await listBusinessSignups(db, adminToken, { statusFilter: 'PENDING' });
    assert.equal(listed.status, 'ok');
    assert.equal(listed.signups.length, 1);
    assert.equal(listed.signups[0].businessCategory, 'Electronics & Mobile');

    // Approve with Brevo + Pre-Warmed Pool
    const sentRequests = [];
    const mockFetch = async (url, init) => {
      sentRequests.push({ url, headers: init.headers, body: JSON.parse(init.body) });
      return new Response(JSON.stringify({ messageId: 'brevo-msg-1' }), { status: 201 });
    };

    const env = {
      CONTROL_DB: db,
      D1_PROVISION_MODE: 'pool',
      SHOP_POOL_01: poolDb,
      SHOP_POOL_INVENTORY: JSON.stringify([{ binding: 'SHOP_POOL_01', databaseId: poolDbId }]),
      EMAIL_PROVIDER: 'brevo',
      BREVO_API_KEY: 'xkeysib-test',
      EMAIL_FROM: 'noreply@hisabiq.test',
      OWNER_AUTH_ORIGIN: 'https://shererp.hisab.workers.dev',
    };

    const freeBefore = await listAvailablePoolSlots(env, db);
    assert.equal(freeBefore.length, 1);
    assert.equal(freeBefore[0].binding, 'SHOP_POOL_01');

    const approved = await approveBusinessSignup(env, adminToken, {
      signupId: signup.signupId,
      fetchImpl: mockFetch,
    });
    assert.equal(approved.status, 'approved');
    assert.equal(approved.provisioningMode, 'pool');
    assert.equal(approved.provisioningStage, 'allocated');
    assert.equal(approved.poolBinding, 'SHOP_POOL_01');
    assert.equal(approved.email.sent, true);
    assert.equal(approved.email.provider, 'brevo');
    assert.equal(sentRequests.length, 1);
    assert.equal(sentRequests[0].url, 'https://api.brevo.com/v3/smtp/email');
    assert.equal(sentRequests[0].body.to[0].email, 'shop.one@gmail.com');

    // Pool slot is now marked used; owner identity & allocated provisioning recorded
    assert.equal((await listAvailablePoolSlots(env, db)).length, 0);
    assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM platform_owner_identities WHERE shop_id=?').get(approved.shopId).n, 1);
    assert.equal(sqlite.prepare("SELECT stage FROM platform_shop_provisioning WHERE shop_id=?").get(approved.shopId).stage, 'allocated');

    // Marking provisioning 'ready' fires the existing 0011 trigger to create binding + Gmail approval atomically
    sqlite.prepare("UPDATE platform_shop_provisioning SET stage='ready' WHERE shop_id=?").run(approved.shopId);
    assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM platform_shop_bindings WHERE shop_id=?').get(approved.shopId).n, 1);
    assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM platform_owner_gmail_approvals WHERE shop_id=?').get(approved.shopId).n, 1);

    // Re-approving an already approved signup fails closed with conflict
    assert.equal((await approveBusinessSignup(env, adminToken, { signupId: signup.signupId, fetchImpl: mockFetch })).status, 'conflict');

    // Reject flow works for a second signup
    const signup2 = await submitBusinessSignup(db, {
      gmail: 'shop.two@gmail.com',
      mobile: '01855667788',
      businessName: 'Rejected Garments',
      businessCategory: 'Garments & Fashion',
    });
    const rejected = await rejectBusinessSignup(db, adminToken, { signupId: signup2.signupId, reason: 'Incomplete verification' });
    assert.equal(rejected.status, 'rejected');

    // Pluggable Resend email + custom domain origin works identically
    const resendCalls = [];
    const resendRes = await sendPlatformEmail(
      {
        EMAIL_PROVIDER: 'resend',
        RESEND_API_KEY: 're_test_123',
        EMAIL_FROM: 'noreply@hisabiq.com',
      },
      {
        to: 'shop.one@gmail.com',
        ...buildAccountRecoveryEmail({
          businessName: 'Padma Electronics',
          newGmail: 'new.owner@gmail.com',
          loginOrigin: 'https://app.hisabiq.com',
        }),
      },
      {
        fetchImpl: async (url, init) => {
          resendCalls.push({ url, body: JSON.parse(init.body) });
          return new Response(JSON.stringify({ id: 're_msg_1' }), { status: 200 });
        },
      },
    );
    assert.equal(resendRes.sent, true);
    assert.equal(resendRes.provider, 'resend');
    assert.equal(resendCalls[0].url, 'https://api.resend.com/emails');
    assert.match(resendCalls[0].body.html, /https:\/\/app\.hisabiq\.com\//);
  } finally {
    poolSqlite.close();
    close();
  }
});

test('Phase 1: chunked migrations, dynamic mode, SMS OTP seam, and magic-saas MVP nav contracts work cleanly', async () => {
  // 1. Chunked shop migration stays under Free 50-query ceiling
  const sqlite = new DatabaseSync(':memory:');
  try {
    const db = createRealD1Adapter(sqlite);
    const stmts = [
      'CREATE TABLE t1 (id INTEGER PRIMARY KEY) STRICT',
      ...Array.from({ length: 45 }, (_, i) => `INSERT INTO t1(id) VALUES (${i + 1})`),
    ];
    const ran = await runChunkedShopMigrations(db, stmts, { chunkSize: 20 });
    assert.equal(ran.executed, 46);
    assert.equal(ran.batches, 3);
    assert.equal(resolveProvisioningMode({ D1_PROVISION_MODE: 'dynamic' }), 'dynamic');
    assert.equal(resolveProvisioningMode({}), 'pool');
    assert.equal(resolveShopDbBinding({ SHOP_POOL_01: db }, { binding: 'SHOP_POOL_01' }), db);
    assert.equal(resolveShopDbBinding({ BAD_BINDING: db }, { binding: 'BAD_BINDING' }), null);
  } finally {
    sqlite.close();
  }

  // 2. SMS OTP seam fails closed when disabled and validates BD mobile when enabled
  const disabledSms = await sendBangladeshSmsOtp({}, { mobile: '01712345678', otpCode: '123456' });
  assert.equal(disabledSms.skipped, true);
  const badSms = await sendBangladeshSmsOtp({ SMS_PROVIDER: 'sslwireless', SMS_API_KEY: 'k', SMS_SENDER_ID: 'HISABIQ' }, { mobile: 'bad', otpCode: '123456' });
  assert.equal(badSms.sent, false);

  // 3. Approval email template rejects non-HTTPS origins
  assert.throws(() => buildShopApprovedEmail({ businessName: 'Test', shopId: crypto.randomUUID(), loginOrigin: 'http://insecure.test' }));

  // 4. magic-saas MVP nav gate & live client contracts are present with zero hardcoded origins
  const mvpNavSrc = readFileSync('frontend/hisabiq-ui/src/magic-saas/mvpNav.ts', 'utf8');
  for (const route of ['/saas/home', '/saas/tenants', '/saas/support', '/saas/audit']) {
    assert.ok(mvpNavSrc.includes(route), `Expected MVP route ${route} in mvpNav.ts`);
  }
  assert.match(mvpNavSrc, /export function filterMagicSaasNavForMvp/);

  const liveStoreSrc = readFileSync('frontend/hisabiq-ui/src/magic-saas/data/platform-live-store.ts', 'utf8');
  assert.match(liveStoreSrc, /credentials:\s*'same-origin'/);
  assert.match(liveStoreSrc, /\/api\/platform/);
  assert.doesNotMatch(liveStoreSrc, /workers\.dev/, 'Live client must never hardcode workers.dev hostnames');
});
