import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import ownerWorker from '../src/m03-owner-redemption-worker.js';
import { lookupOwnerApprovalStatus } from '../src/modules/m03-public-signup-routes.js';
import { issueEmailOtp } from '../src/auth/platform-email-otp.js';
import { issueStaffActivationCode } from '../src/auth/platform-staff-simple-code.js';
import { createOpaqueSessionToken, hashOpaqueSessionToken } from '../src/auth/session-token.js';
import { verifyOwnerStaffPassword } from '../src/auth/m04-owner-staff-browser-auth.js';
import { sendOtpEmail } from '../src/notifications/otp-email-sender.js';
import { renderPublicSignupHtml } from '../src/ui/public-signup-page.js';

const OWNER_ORIGIN = 'https://owner.example.test';

function d1FromSqlite(sqlite) {
  return {
    prepare(sql) {
      return {
        bind(...args) {
          return {
            async run() {
              const res = sqlite.prepare(sql).run(...args);
              return { success: true, meta: { changes: Number(res?.changes ?? 0) } };
            },
            async first() {
              return sqlite.prepare(sql).get(...args) ?? null;
            },
            async all() {
              return { success: true, results: sqlite.prepare(sql).all(...args) };
            },
          };
        },
        async all() {
          return { success: true, results: sqlite.prepare(sql).all() };
        },
        async first() {
          return sqlite.prepare(sql).get() ?? null;
        },
      };
    },
  };
}

function applySqlFile(sqlite, relPath) {
  const raw = readFileSync(new URL(`../${relPath}`, import.meta.url), 'utf8');
  for (const chunk of raw.split(/--\s*next statement/i)) {
    const stmt = chunk.trim();
    if (stmt) sqlite.exec(stmt);
  }
}

test('Wave 17/18/19: staff shop resolver, owner-issued 6-digit staff code with shop isolation, simplified activation, /signup OTP & admin approval status', async () => {
  // 1. /signup HTML includes 6-slot OTP UI, Resend flow, and preserves administrator approval copy
  const signupHtml = renderPublicSignupHtml();
  assert.match(signupHtml, /id="signup-otp-wrap"/);
  assert.match(signupHtml, /id="signup-otp-slots"/);
  assert.match(signupHtml, /\/api\/owner\/signup\/otp\/send/);
  assert.match(signupHtml, /Check your Gmail for administrator approval/i);
  assert.match(signupHtml, /\.pin-real-input::placeholder\s*\{\s*color:transparent/);

  const ownerAuthHtml = readFileSync(new URL('../frontend/owner-auth/index.html', import.meta.url), 'utf8');
  assert.doesNotMatch(ownerAuthHtml, /placeholder="Shop UUID"/);
  assert.match(ownerAuthHtml, /id="activate-mobile"/);
  assert.match(ownerAuthHtml, /id="activate-shop-picker-wrap"/);

  const ownerAuthJs = readFileSync(new URL('../frontend/owner-auth/owner-auth.js', import.meta.url), 'utf8');
  assert.match(ownerAuthJs, /\/signup\/status/);
  assert.match(ownerAuthJs, /\/staff\/simple-activate/);
  assert.match(ownerAuthJs, /formatApprovalFailure/);
  assert.match(ownerAuthJs, /setBtnState\(btn,'loading'/);
  assert.match(ownerAuthJs, /setBtnState\(btn,'success'/);

  const ownerAuthCss = readFileSync(new URL('../frontend/owner-auth/owner-auth.css', import.meta.url), 'utf8');
  assert.match(ownerAuthCss, /button\.is-loading::before/);
  assert.match(ownerAuthCss, /button\.is-success/);

  const staffCodeBtnTsx = readFileSync(new URL('../frontend/hisabiq-ui/src/features/auth/StaffCodeGeneratorButton.tsx', import.meta.url), 'utf8');
  assert.match(staffCodeBtnTsx, /\/api\/owner\/staff\/code/);
  assert.match(staffCodeBtnTsx, /Copy for WhatsApp/);
  assert.match(staffCodeBtnTsx, /https:\/\/wa\.me\//);

  const teamSettingsTsx = readFileSync(new URL('../frontend/hisabiq-ui/src/settings/magic/TeamSettings.tsx', import.meta.url), 'utf8');
  assert.match(teamSettingsTsx, /setSherErpStaffUserStatus\(res\.data\.userId, 'Active'\)/);

  const deployBuilderJs = readFileSync(new URL('../scripts/build-shop-user-deploy.mjs', import.meta.url), 'utf8');
  assert.match(deployBuilderJs, /'OWNER_STAFF_RBAC_ENABLED'/);

  // 2. Real Control D1 + 2 Shop D1s: mobile-only staff shop resolver matches exact display_name
  const controlSql = new DatabaseSync(':memory:');
  for (const migration of [
    'staging-migrations/platform-onboarding/0001_shop_reservations.sql',
    'staging-migrations/platform-onboarding/0002_shop_bindings.sql',
    'staging-migrations/platform-onboarding/0003_owner_invitations.sql',
    'staging-migrations/platform-onboarding/0004_first_shop_owner.sql',
    'staging-migrations/platform-onboarding/0005_owner_sessions.sql',
    'staging-migrations/platform-onboarding/0006_owner_login_challenges.sql',
    'staging-migrations/platform-onboarding/0007_owner_gmail_approvals.sql',
    'staging-migrations/platform-onboarding/0008_owner_gmail_challenges.sql',
    'staging-migrations/platform-onboarding/0011_control_center_provisioning.sql',
    'staging-migrations/platform-onboarding/0013_platform_signup_requests.sql',
    'staging-migrations/platform-onboarding/0014_owner_trusted_device_pin_and_recovery.sql',
  ]) {
    applySqlFile(controlSql, migration);
  }

  const shop1Sql = new DatabaseSync(':memory:');
  applySqlFile(shop1Sql, 'staging-migrations/shop-identity/0001_shop_identity.sql');
  applySqlFile(shop1Sql, 'staging-migrations/shop-owner-write/0021_owner_staff_and_vendors.sql');
  applySqlFile(shop1Sql, 'staging-migrations/shop-owner-write/0030_owner_staff_auth_sessions.sql');

  const shop2Sql = new DatabaseSync(':memory:');
  applySqlFile(shop2Sql, 'staging-migrations/shop-identity/0001_shop_identity.sql');
  applySqlFile(shop2Sql, 'staging-migrations/shop-owner-write/0021_owner_staff_and_vendors.sql');
  applySqlFile(shop2Sql, 'staging-migrations/shop-owner-write/0030_owner_staff_auth_sessions.sql');

  const shop1Id = '11111111-1111-4111-8111-111111111111';
  const shop2Id = '22222222-2222-4222-8222-222222222222';
  const now = Date.now();
  for (const [id, name, dbId, marker, binding, shopSql] of [
    [shop1Id, 'Hossain Hardware', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1', 'SHOP_POOL_01', shop1Sql],
    [shop2Id, 'Shermohammad Sanitary', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb2', 'SHOP_POOL_02', shop2Sql],
  ]) {
    shopSql.prepare('INSERT INTO shop_identity(singleton, shop_id, database_id, database_marker) VALUES (1, ?, ?, ?)')
      .run(id, dbId, marker);
    controlSql.prepare('INSERT INTO platform_shop_reservations VALUES (?,?,?,?,?)')
      .run(id, crypto.randomUUID(), name, 'admin-test', now);
    controlSql.prepare('INSERT INTO platform_shop_bindings VALUES (?,?,?,?,?)')
      .run(id, dbId, marker, 'admin-test', now);
    controlSql.prepare(`
      INSERT INTO platform_shop_provisioning(shop_id, owner_email, database_marker, stage, database_id, binding_key, allocation_evidence)
      VALUES (?, ?, ?, 'allocated', ?, ?, 'prewarmed-pool-claim')
    `).run(id, `${binding.toLowerCase()}@gmail.com`, marker, dbId, binding);
  }

  // Seed an active Shop 1 Owner session to prove POST /api/owner/staff/code auth & cross-shop isolation
  const owner1InviteHash = '1'.repeat(64);
  const owner1SessionToken = createOpaqueSessionToken();
  const owner1SessionHash = await hashOpaqueSessionToken(owner1SessionToken);
  controlSql.prepare('INSERT INTO platform_owner_invitations VALUES (?,?,?,?,?,?,?)')
    .run(owner1InviteHash, shop1Id, 'https://accounts.google.com', 'owner-sub-1', 'admin-test', now - 10_000, now + 60_000);
  controlSql.prepare('INSERT INTO platform_first_shop_owners VALUES (?,?,?,?,?)')
    .run(shop1Id, owner1InviteHash, 'https://accounts.google.com', 'owner-sub-1', now - 5_000);
  controlSql.prepare(
    `INSERT INTO platform_shop_owner_sessions(shop_id, token_hash, issued_at_ms) VALUES (?, ?, ?)`,
  ).run(shop1Id, owner1SessionHash, now - 1_000);

  const dummyHash = 'a'.repeat(64);
  // Shop 1 stores canonical 017..., Shop 2 stores +88017... with dash — both must resolve cleanly
  shop1Sql.prepare(`INSERT INTO owner_staff_users(user_id, full_name, mobile, role_name, password_hash, status, auth_version, created_at_ms, updated_at_ms) VALUES (?,?,?,?,?,?,?,?,?)`)
    .run('USR-0001', 'Karim', '01711223344', 'Cashier', dummyHash, 'Active', 1, now, now);
  shop2Sql.prepare(`INSERT INTO owner_staff_users(user_id, full_name, mobile, role_name, password_hash, status, auth_version, created_at_ms, updated_at_ms) VALUES (?,?,?,?,?,?,?,?,?)`)
    .run('USR-0002', 'Karim', '+880 1711-223344', 'Manager', dummyHash, 'Active', 1, now, now);
  shop1Sql.prepare(`INSERT INTO owner_staff_users(user_id, full_name, mobile, role_name, password_hash, status, auth_version, created_at_ms, updated_at_ms) VALUES (?,?,?,?,?,?,?,?,?)`)
    .run('USR-0003', 'Rahim', '+880 1819-223344', 'Cashier', dummyHash, 'Active', 1, now, now);
  shop2Sql.prepare(`INSERT INTO owner_staff_users(user_id, full_name, mobile, role_name, password_hash, status, auth_version, created_at_ms, updated_at_ms) VALUES (?,?,?,?,?,?,?,?,?)`)
    .run('USR-0004', 'Shop2Only', '01911223344', 'Cashier', dummyHash, 'Active', 1, now, now);

  const controlDb = d1FromSqlite(controlSql);
  const env = {
    OWNER_AUTH_ORIGIN: OWNER_ORIGIN,
    PLATFORM_AUTH_ORIGIN: 'https://admin.example.test',
    PLATFORM_OWNER_CLIENT_ID: '123456.apps.googleusercontent.com',
    OWNER_LOGIN_ENABLED: 'true',
    OWNER_STAFF_LOGIN_ENABLED: 'true',
    OWNER_PUBLIC_SIGNUP_ENABLED: 'true',
    OWNER_INGRESS: { limit: async () => ({ success: true }) },
    CONTROL_DB: controlDb,
    SHOP_POOL_01: d1FromSqlite(shop1Sql),
    SHOP_POOL_02: d1FromSqlite(shop2Sql),
  };

  // Wave 19: Unauthenticated POST /api/owner/staff/code fails closed (401)
  const unauthCodeRes = await ownerWorker.fetch(
    new Request(`${OWNER_ORIGIN}/api/owner/staff/code`, {
      method: 'POST',
      headers: { Origin: OWNER_ORIGIN, 'Content-Type': 'application/json' },
      body: JSON.stringify({ mobile: '01819223344' }),
    }),
    env,
  );
  assert.equal(unauthCodeRes.status, 401);

  // Wave 19: Shop 1 Owner CANNOT issue a 6-digit code for a staff member who only belongs to Shop 2 (404 isolation)
  const crossShopCodeRes = await ownerWorker.fetch(
    new Request(`${OWNER_ORIGIN}/api/owner/staff/code`, {
      method: 'POST',
      headers: {
        Origin: OWNER_ORIGIN,
        'Content-Type': 'application/json',
        Cookie: `__Host-shererp-owner-session=${owner1SessionToken}`,
      },
      body: JSON.stringify({ mobile: '01911223344' }),
    }),
    env,
  );
  assert.equal(crossShopCodeRes.status, 404);

  // Wave 19: Shop 1 Owner issues a 6-digit code for Shop 1 staff and staff activates end-to-end without Shop UUID
  const ownerCodeRes = await ownerWorker.fetch(
    new Request(`${OWNER_ORIGIN}/api/owner/staff/code`, {
      method: 'POST',
      headers: {
        Origin: OWNER_ORIGIN,
        'Content-Type': 'application/json',
        Cookie: `__Host-shererp-owner-session=${owner1SessionToken}`,
      },
      body: JSON.stringify({ mobile: '০১৮১৯-২২৩৩৪৪' }),
    }),
    env,
  );
  assert.equal(ownerCodeRes.status, 200);
  const ownerCodeBody = await ownerCodeRes.json();
  assert.equal(ownerCodeBody.success, true);
  assert.match(ownerCodeBody.data.code, /^[0-9]{6}$/);
  assert.equal(ownerCodeBody.data.shopName, 'Hossain Hardware');
  assert.match(ownerCodeBody.data.whatsappText, /Hossain Hardware/);
  assert.match(ownerCodeBody.data.whatsappText, new RegExp(ownerCodeBody.data.code));

  // Bangla digits normalize to 01711223344 and return both shop display names
  const res = await ownerWorker.fetch(
    new Request(`${OWNER_ORIGIN}/api/owner/staff/resolve-shop`, {
      method: 'POST',
      headers: { Origin: OWNER_ORIGIN, 'Content-Type': 'application/json' },
      body: JSON.stringify({ mobile: '০১৭১১-২২৩৩৪৪' }),
    }),
    env,
  );
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.success, true);
  assert.equal(body.shops.length, 2);
  assert.deepEqual(
    body.shops.map(s => s.shopName).sort(),
    ['Hossain Hardware', 'Shermohammad Sanitary'],
  );

  // Use the Owner-issued 6-digit code (converted to Bangla digits) on /api/owner/staff/simple-activate
  const bnCode = ownerCodeBody.data.code.replace(/[0-9]/g, d => '০১২৩৪৫৬৭৮৯'[Number(d)]);
  const simpleAct = await ownerWorker.fetch(
    new Request(`${OWNER_ORIGIN}/api/owner/staff/simple-activate`, {
      method: 'POST',
      headers: { Origin: OWNER_ORIGIN, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        mobile: '০১৮১৯-২২৩৩৪৪',
        code: bnCode,
        password: 'StaffNewPassword#2026',
      }),
    }),
    env,
  );
  assert.equal(simpleAct.status, 200);
  const simpleActBody = await simpleAct.json();
  assert.equal(simpleActBody.success, true);
  assert.equal(simpleActBody.data.shopId, shop1Id);

  const updatedStaff = shop1Sql.prepare(`SELECT password_hash, auth_version FROM owner_staff_users WHERE user_id = ?`).get('USR-0003');
  assert.equal(updatedStaff.auth_version, 2);
  assert.equal(await verifyOwnerStaffPassword('StaffNewPassword#2026', updatedStaff.password_hash), true);

  // Replay of consumed 6-digit code fails closed (401)
  const replayAct = await ownerWorker.fetch(
    new Request(`${OWNER_ORIGIN}/api/owner/staff/simple-activate`, {
      method: 'POST',
      headers: { Origin: OWNER_ORIGIN, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        mobile: '01819223344',
        code: ownerCodeBody.data.code,
        password: 'AnotherPassword#2026',
      }),
    }),
    env,
  );
  assert.equal(replayAct.status, 401);

  // Direct service helper still works independently
  const directCode = await issueStaffActivationCode(controlDb, { shopId: shop1Id, mobile: '01819223344' });
  assert.equal(directCode.ok, true);

  // Disabled email provider returns otpProviderDisabled: true so /signup falls back cleanly
  const otpRes = await ownerWorker.fetch(
    new Request(`${OWNER_ORIGIN}/api/owner/signup/otp/send`, {
      method: 'POST',
      headers: { Origin: OWNER_ORIGIN, 'Content-Type': 'application/json' },
      body: JSON.stringify({ gmail: 'newshop@gmail.com', businessName: 'Admi Software Solutions' }),
    }),
    env,
  );
  assert.equal(otpRes.status, 503);
  const otpBody = await otpRes.json();
  assert.equal(otpBody.otpProviderDisabled, true);

  // Auto-uses Resend when RESEND_API_KEY is present and EMAIL_PROVIDER is unset
  let resendCalled = false;
  const sent = await sendOtpEmail(
    { RESEND_API_KEY: 're_test_key', EMAIL_FROM: 'noreply@myhisabiq.com' },
    { to: 'newshop@gmail.com', otpCode: '907001', purpose: 'signup', businessName: 'Admi Software Solutions' },
    {
      fetchImpl: async url => {
        resendCalled = String(url).includes('api.resend.com');
        return new Response(JSON.stringify({ id: 'email_123' }), { status: 200 });
      },
    },
  );
  assert.equal(resendCalled, true);
  assert.equal(sent.sent, true);

  // OTP-verified POST /api/owner/signup strips otpChallengeToken/otpCode before strict submitBusinessSignup validation
  const issued = await issueEmailOtp(controlDb, { gmail: 'newshop@gmail.com', purpose: 'signup' });
  assert.equal(issued.ok, true);
  const signupRes = await ownerWorker.fetch(
    new Request(`${OWNER_ORIGIN}/api/owner/signup`, {
      method: 'POST',
      headers: { Origin: OWNER_ORIGIN, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        businessName: 'Admi Software Solutions',
        businessCategory: 'Computer & IT',
        gmail: 'newshop@gmail.com',
        mobile: '01716303647',
        otpChallengeToken: issued.challengeToken,
        otpCode: issued.otpCode,
      }),
    }),
    env,
  );
  assert.equal(signupRes.status, 201);
  const signupBody = await signupRes.json();
  assert.equal(signupBody.success, true);
  assert.equal(signupBody.data.status, 'PENDING');
  assert.equal(signupBody.data.businessName, 'Admi Software Solutions');

  // Reusing the same mobile with a brand new Gmail tells the user clearly that the MOBILE number is already used
  const mobileConflict = await ownerWorker.fetch(
    new Request(`${OWNER_ORIGIN}/api/owner/signup/otp/send`, {
      method: 'POST',
      headers: { Origin: OWNER_ORIGIN, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        gmail: 'different@gmail.com',
        mobile: '01716303647',
        businessName: 'Second Shop',
      }),
    }),
    env,
  );
  assert.equal(mobileConflict.status, 409);
  const mobileConflictBody = await mobileConflict.json();
  assert.match(mobileConflictBody.message, /Mobile number 01716303647/);

  // Approval status lookup clearly explains PENDING vs NOT_REGISTERED without allowing unauthenticated enumeration
  const pendingStatus = await lookupOwnerApprovalStatus(controlDb, 'newshop@gmail.com');
  assert.equal(pendingStatus.status, 'PENDING');
  assert.equal(pendingStatus.businessName, 'Admi Software Solutions');
  assert.match(pendingStatus.message, /Admi Software Solutions/);
  assert.match(pendingStatus.message, /waiting for Super Admin approval/i);

  const unregisteredStatus = await lookupOwnerApprovalStatus(controlDb, 'unknown.user@gmail.com');
  assert.equal(unregisteredStatus.status, 'NOT_REGISTERED');
  assert.match(unregisteredStatus.message, /not approved for any shop yet/i);

  // /api/owner/signup/status fails closed (401) on unverified Google credentials
  const unauthStatus = await ownerWorker.fetch(
    new Request(`${OWNER_ORIGIN}/api/owner/signup/status`, {
      method: 'POST',
      headers: { Origin: OWNER_ORIGIN, 'Content-Type': 'application/json' },
      body: JSON.stringify({ credential: 'invalid.jwt.token', nonce: '1234567890abcdef1234567890abcdef' }),
    }),
    env,
  );
  assert.equal(unauthStatus.status, 401);

  controlSql.close();
  shop1Sql.close();
  shop2Sql.close();
});
