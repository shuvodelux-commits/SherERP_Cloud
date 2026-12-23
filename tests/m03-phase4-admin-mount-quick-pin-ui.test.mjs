import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import ownerWorker from '../src/m03-owner-redemption-worker.js';
import platformControlCenterWorker from '../src/m03-platform-control-center-worker.js';
import { createRealD1Adapter } from './fixtures/m03-owner-real-sqlite-harness.mjs';
import { hashOpaqueSessionToken } from '../src/auth/session-token.ts';
import { PLATFORM_SESSION_COOKIE } from '../src/modules/m03-platform-signup-admin-routes.ts';
import { TRUSTED_DEVICE_COOKIE } from '../src/modules/m04-owner-quick-pin-routes.ts';

const OWNER_ORIGIN = 'https://owner.example.test';
const ADMIN_ORIGIN = 'https://admin.example.test';

async function openPhase4ControlDb() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec('PRAGMA foreign_keys = ON;');
  for (const file of [
    'staging-migrations/platform-auth/0001_platform_bootstrap.sql',
    'staging-migrations/platform-auth/0002_platform_sessions.sql',
    'staging-migrations/platform-onboarding/0001_shop_reservations.sql',
    'staging-migrations/platform-onboarding/0002_shop_bindings.sql',
    'staging-migrations/platform-onboarding/0003_owner_invitations.sql',
    'staging-migrations/platform-onboarding/0004_first_shop_owner.sql',
    'staging-migrations/platform-onboarding/0005_owner_sessions.sql',
    'staging-migrations/platform-onboarding/0007_owner_gmail_approvals.sql',
    'staging-migrations/platform-onboarding/0011_control_center_provisioning.sql',
    'staging-migrations/platform-onboarding/0013_platform_signup_requests.sql',
    'staging-migrations/platform-onboarding/0014_owner_trusted_device_pin_and_recovery.sql',
  ]) {
    sqlite.exec(readFileSync(file, 'utf8'));
  }

  const now = Date.now();
  const adminToken = 'd'.repeat(64);
  const setupHash = '9'.repeat(64);
  const bindingHash = 'e'.repeat(64);
  sqlite.prepare('INSERT INTO platform_setup_tickets VALUES (?,?,?,?,?,?,NULL)')
    .run(setupHash, 'n'.repeat(43), 'https://accounts.google.com', 'super-admin-p4', now - 10_000, now + 60_000);
  sqlite.prepare('INSERT INTO platform_first_superadmin VALUES (1,?,?,?,?)')
    .run('https://accounts.google.com', 'super-admin-p4', setupHash, now - 5000);
  sqlite.prepare('INSERT INTO platform_admin_auth VALUES (1,1,1)').run();
  sqlite.prepare('INSERT INTO platform_login_challenges VALUES (?,?,?)')
    .run(bindingHash, 'c'.repeat(43), now + 60_000);
  sqlite.prepare('INSERT INTO platform_login_attempts VALUES (?,?)').run(bindingHash, now - 500);
  sqlite.prepare(`
    INSERT INTO platform_admin_sessions(token_hash, binding_hash, singleton, factor_version, otp_step, issued_at_ms, expires_at_ms)
    VALUES (?, ?, 1, 1, 1, ?, ?)
  `).run(await hashOpaqueSessionToken(adminToken), bindingHash, now - 200, now + 3_600_000);

  const shopId = crypto.randomUUID();
  const dbId = crypto.randomUUID();
  const marker = crypto.randomUUID();
  const inviteHash = 'f'.repeat(64);
  sqlite.prepare('INSERT INTO platform_shop_reservations VALUES (?,?,?,?,?)')
    .run(shopId, crypto.randomUUID(), 'Bengal Hardware', 'super-admin-p4', now - 5000);
  sqlite.prepare('INSERT INTO platform_shop_bindings VALUES (?,?,?,?,?)')
    .run(shopId, dbId, marker, 'super-admin-p4', now - 4500);
  sqlite.prepare('INSERT INTO platform_owner_gmail_approvals VALUES (?,?,?,?)')
    .run(shopId, 'bengal.owner@gmail.com', 'super-admin-p4', now - 4000);
  sqlite.prepare('INSERT INTO platform_owner_invitations VALUES (?,?,?,?,?,?,?)')
    .run(inviteHash, shopId, 'https://accounts.google.com', 'owner-sub-p4', 'super-admin-p4', now - 3500, now + 60_000);
  sqlite.prepare('INSERT INTO platform_first_shop_owners VALUES (?,?,?,?,?)')
    .run(shopId, inviteHash, 'https://accounts.google.com', 'owner-sub-p4', now - 3000);
  sqlite.prepare(`
    INSERT INTO platform_owner_identities(identity_id, shop_id, identity_type, identity_key, mobile_key, status, security_epoch, created_at_ms)
    VALUES (?, ?, 'google_gmail', 'bengal.owner@gmail.com', '01722334455', 'Active', 1, ?)
  `).run(crypto.randomUUID(), shopId, now - 2500);

  return { sqlite, controlDb: createRealD1Adapter(sqlite), adminToken, shopId, close: () => sqlite.close() };
}

test('Phase 4: Composed Admin Control Center Worker enforces HTTPS origin, no-query, TOTP auth, /control Freeze/Recovery UI, and delegates legacy routes', async () => {
  const { controlDb, adminToken, shopId, close } = await openPhase4ControlDb();
  try {
    const adminEnv = {
      CONTROL_DB: controlDb,
      PLATFORM_AUTH_ORIGIN: ADMIN_ORIGIN,
      PLATFORM_AUTH_SCOPE: 'private-platform-auth',
      PLATFORM_CLIENT_ID: '1234567890-admin.apps.googleusercontent.com',
      PLATFORM_INGRESS: { limit: async () => ({ success: true }) },
      PLATFORM_SIGNUP_APPROVALS_ENABLED: 'true',
      PLATFORM_OWNER_RECOVERY_ENABLED: 'true',
      OWNER_AUTH_ORIGIN: OWNER_ORIGIN,
      D1_PROVISION_MODE: 'pool',
      EMAIL_PROVIDER: 'disabled',
      ASSETS: {
        fetch: async (req) => new URL(req.url).pathname === '/control/index.html'
          ? new Response('<!doctype html><html><head><title>HisabIQ Control Center</title><script type="module" src="/control/assets/admin.js"></script></head><body><div id="root"></div></body></html>', { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' } })
          : new Response('Not Found', { status: 404 }),
      },
    };

    // 1. Wrong origin & query parameters rejected fail-closed
    const badOrigin = await platformControlCenterWorker.fetch(
      new Request('https://evil.example.test/control'),
      adminEnv,
    );
    assert.equal(badOrigin.status, 403);

    const badQuery = await platformControlCenterWorker.fetch(
      new Request(ADMIN_ORIGIN + '/control?tab=security'),
      adminEnv,
    );
    assert.equal(badQuery.status, 400);

    // 2. Authenticated GET /control serves hardened SPA shell (zero unsafe-inline CSP)
    const cookie = `${PLATFORM_SESSION_COOKIE}=${adminToken}`;
    const controlPage = await platformControlCenterWorker.fetch(
      new Request(ADMIN_ORIGIN + '/control', { headers: { Cookie: cookie } }),
      adminEnv,
    );
    assert.equal(controlPage.status, 200);
    const html = await controlPage.text();
    assert.match(html, /HisabIQ Control Center/);
    assert.match(html, /\/control\/assets\/admin\.js/);
    assert.doesNotMatch(controlPage.headers.get('content-security-policy') || '', /unsafe-inline/);
    assert.doesNotMatch(html, /workers\.dev/);

    // 3. POST /api/platform/shops/freeze & /recovery-events work end-to-end on composed Worker
    const freezeRes = await platformControlCenterWorker.fetch(
      new Request(ADMIN_ORIGIN + '/api/platform/shops/freeze', {
        method: 'POST',
        headers: { Cookie: cookie, Origin: ADMIN_ORIGIN, 'Content-Type': 'application/json' },
        body: JSON.stringify({ shopId, reason: 'Phase 4 freeze test' }),
      }),
      adminEnv,
    );
    assert.equal(freezeRes.status, 200);
    const freezeJson = await freezeRes.json();
    assert.equal(freezeJson.status, 'frozen');
    assert.equal(freezeJson.securityEpoch, 2);

    const evRes = await platformControlCenterWorker.fetch(
      new Request(ADMIN_ORIGIN + '/api/platform/shops/recovery-events', {
        method: 'POST',
        headers: { Cookie: cookie, Origin: ADMIN_ORIGIN, 'Content-Type': 'application/json' },
        body: JSON.stringify({ shopId }),
      }),
      adminEnv,
    );
    assert.equal(evRes.status, 200);
    const evJson = await evRes.json();
    assert.equal(evJson.events.length, 1);
    assert.equal(evJson.events[0].action, 'FREEZE_SHOP');

    // 4. Legacy /api/platform/auth/session delegates cleanly to m03-private-platform-auth-worker.js
    const legacySession = await platformControlCenterWorker.fetch(
      new Request(ADMIN_ORIGIN + '/api/platform/auth/session', { headers: { Cookie: cookie } }),
      adminEnv,
    );
    assert.equal(legacySession.status, 200);
    const legacyJson = await legacySession.json();
    assert.equal(legacyJson.role, 'PlatformSuperAdmin');
  } finally {
    close();
  }
});

test('Phase 4: Owner Worker serves /api/owner/auth/capabilities and frontend/owner-auth preserves existing Owner/Staff flows with gated Quick-PIN & Signup panels', async () => {
  const { controlDb, close } = await openPhase4ControlDb();
  try {
    const baseEnv = {
      OWNER_LOGIN_ENABLED: 'true',
      OWNER_AUTH_ORIGIN: OWNER_ORIGIN,
      PLATFORM_AUTH_ORIGIN: ADMIN_ORIGIN,
      PLATFORM_OWNER_CLIENT_ID: '1234567890-owner.apps.googleusercontent.com',
      OWNER_INGRESS: { limit: async () => ({ success: true }) },
      CONTROL_DB: controlDb,
    };

    // Default flags OFF -> capabilities all false
    const offRes = await ownerWorker.fetch(new Request(OWNER_ORIGIN + '/api/owner/auth/capabilities'), baseEnv);
    assert.equal(offRes.status, 200);
    assert.deepEqual(await offRes.json(), {
      quickPinEnabled: false,
      publicSignupEnabled: false,
      staffLoginEnabled: false,
      hasTrustedDevice: false,
    });

    // Flags ON + Trusted Device cookie present -> capabilities accurately reflect enabled state without leaking cookie
    const onRes = await ownerWorker.fetch(
      new Request(OWNER_ORIGIN + '/api/owner/auth/capabilities', {
        headers: { Cookie: `${TRUSTED_DEVICE_COOKIE}=${'a'.repeat(64)}` },
      }),
      {
        ...baseEnv,
        OWNER_QUICK_PIN_ENABLED: 'true',
        OWNER_PUBLIC_SIGNUP_ENABLED: 'true',
        OWNER_STAFF_LOGIN_ENABLED: 'true',
      },
    );
    assert.equal(onRes.status, 200);
    const onBody = await onRes.json();
    assert.deepEqual(onBody, {
      quickPinEnabled: true,
      publicSignupEnabled: true,
      staffLoginEnabled: true,
      hasTrustedDevice: true,
    });

    // Owner sign-in UI retains all gated Quick-PIN, Signup, and Staff panels hidden by default
    const html = readFileSync('frontend/owner-auth/index.html', 'utf8');
    const js = readFileSync('frontend/owner-auth/owner-auth.js', 'utf8');
    assert.match(html, /id="open-quick-pin"[^>]*hidden/);
    assert.match(html, /id="open-public-signup"[^>]*hidden/);
    assert.match(html, /id="open-quick-pin-setup"[^>]*hidden/);
    assert.match(html, /id="quick-pin-form"/);
    assert.match(html, /id="quick-pin-setup-form"/);
    assert.match(js, /\/api\/owner\/auth\/capabilities/);
    assert.match(js, /\/quick-login/);
    assert.match(js, /\/trusted-device\/setup/);
    assert.doesNotMatch(js, /localStorage|sessionStorage/);
  } finally {
    close();
  }
});
