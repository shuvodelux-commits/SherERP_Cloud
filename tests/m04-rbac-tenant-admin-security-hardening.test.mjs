import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import ownerWorker from '../src/m03-owner-redemption-worker.js';
import controlCenterWorker from '../src/m03-platform-control-center-worker.js';
import { createRealD1Adapter, openRealOwnerShopDb } from './fixtures/m03-owner-real-sqlite-harness.mjs';
import { createOpaqueSessionToken, hashOpaqueSessionToken } from '../src/auth/session-token.js';
import { createOwnerUser, resetOwnerUserPassword } from '../src/db/m03-owner-staff-vendors.js';
import { verifyOwnerStaffPassword } from '../src/auth/m04-owner-staff-browser-auth.js';
import {
  evaluateStaffRouteAccess,
  resolveStaffRouteRequirement,
} from '../src/auth/m04-staff-rbac-policy.js';
import { registerOwnerImportDraftsRoutes } from '../src/modules/m05-owner-import-drafts-routes.js';
import { issueStaffActivationCode } from '../src/auth/platform-staff-simple-code.js';
import {
  freezeOwnerShop,
  recoverOwnerAccountGmail,
  unfreezeOwnerShop,
} from '../src/auth/platform-owner-recovery.js';
import { setPlatformShopFeatureGrant } from '../src/auth/platform-shop-entitlements.js';
import { PLATFORM_SESSION_COOKIE } from '../src/modules/m03-platform-signup-admin-routes.js';

const OWNER_ORIGIN = 'https://owner.example.test';
const ADMIN_ORIGIN = 'https://admin.example.test';

function applySqlFile(sqlite, relPath) {
  const raw = readFileSync(new URL(`../${relPath}`, import.meta.url), 'utf8');
  for (const chunk of raw.split(/--\s*next statement/i)) {
    const stmt = chunk.trim();
    if (stmt) sqlite.exec(stmt);
  }
}

test('Security: createOwnerUser and resetOwnerUserPassword store salted 210k PBKDF2-SHA256 hashes (zero unsalted sha256:)', async () => {
  const h = await openRealOwnerShopDb();
  try {
    // Rejects short passwords (< 8 chars)
    const tooShort = await createOwnerUser(h.scope, {
      token: h.token,
      payload: { name: 'Short Pass', mobile: '01711112222', role: 'Cashier', password: 'short77' },
    });
    assert.equal(tooShort.status, 'invalid');

    const created = await createOwnerUser(h.scope, {
      token: h.token,
      payload: { name: 'PBKDF2 Staff', mobile: '01711112222', role: 'Cashier', password: 'StrongPassword#2026' },
    });
    assert.equal(created.status, 'created');
    const row1 = h.sqlite.prepare('SELECT password_hash FROM owner_staff_users WHERE user_id=?').get(created.id);
    assert.match(row1.password_hash, /^pbkdf2\$210000\$[0-9a-f]{48}\$[0-9a-f]{64}$/);
    assert.doesNotMatch(row1.password_hash, /^sha256:/);
    assert.equal(await verifyOwnerStaffPassword('StrongPassword#2026', row1.password_hash), true);

    // Reset generates fresh random salt + PBKDF2 hash
    const reset = await resetOwnerUserPassword(h.scope, {
      token: h.token,
      userId: created.id,
      password: 'RotatedPassword#2026',
    });
    assert.equal(reset.status, 'updated');
    const row2 = h.sqlite.prepare('SELECT password_hash FROM owner_staff_users WHERE user_id=?').get(created.id);
    assert.match(row2.password_hash, /^pbkdf2\$210000\$[0-9a-f]{48}\$[0-9a-f]{64}$/);
    assert.notEqual(row2.password_hash, row1.password_hash);
    assert.equal(await verifyOwnerStaffPassword('RotatedPassword#2026', row2.password_hash), true);
  } finally {
    h.close();
  }
});

test('Security: Staff RBAC blocks audit alias escalation, financial-integrity owner-only routes, and cross-module party imports', async () => {
  const adminStaff = { authenticated: true, role: 'Administrator', permissions: { all: true } };
  const settingsOnlyStaff = {
    authenticated: true,
    role: 'SettingsEditor',
    permissions: {
      settings: { view: true, add: true, edit: true, delete: 'disabled' },
      reports: { view: true, add: true, edit: true, delete: 'disabled' },
    },
  };
  const productsOnlyStaff = {
    authenticated: true,
    role: 'InventoryClerk',
    permissions: {
      products: { view: true, add: true, edit: true, delete: 'disabled' },
    },
  };

  // Sensitive financial-integrity & audit-write routes are strictly ownerOnly (even Administrator staff denied)
  for (const [method, path] of [
    ['POST', '/api/owner/audit/events'],
    ['POST', '/api/owner/recycle-bin/restore'],
    ['POST', '/api/owner/products/lots/correct-cost'],
    ['POST', '/api/owner/products/lots/correct-costs'],
    ['POST', '/api/owner/parties/PTY-0001/opening'],
    ['POST', '/api/owner/suppliers/SUP-0001/opening'],
    ['POST', '/api/owner/suppliers/SUP-0001/cash-pay'],
  ]) {
    assert.equal(resolveStaffRouteRequirement(method, path).ownerOnly, true, `${method} ${path} must be ownerOnly`);
    assert.equal(evaluateStaffRouteAccess(method, path, adminStaff).allowed, false);
  }

  // settings/reports permissions must NOT grant audit ledger or recycle bin reads (no audit alias bleed)
  assert.equal(evaluateStaffRouteAccess('GET', '/api/owner/audit/ledger', settingsOnlyStaff).allowed, false);
  assert.equal(evaluateStaffRouteAccess('GET', '/api/owner/recycle-bin', settingsOnlyStaff).allowed, false);

  // Products-only staff cannot preview or commit party bulk imports (cross-module enumeration guard)
  const h = await openRealOwnerShopDb();
  try {
    const app = new Hono();
    registerOwnerImportDraftsRoutes(app, {
      protectLogin: async (_c, next) => next(),
      limitBody: async (_c, next) => next(),
      currentOwnerContext: async () => ({
        token: h.token,
        ownerSubject: 'staff:USR-0001',
        isStaff: true,
        staffSession: productsOnlyStaff,
        scope: { ...h.scope, isStaff: true },
      }),
    });
    const env = { OWNER_IMPORT_DRAFTS_ENABLED: 'true', OWNER_WRITE_GRANTS_ENABLED: 'true' };

    const previewParties = await app.request('https://owner.example.test/api/owner/import/preview', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ importKind: 'parties', rows: [{ role: 'Customer', name: 'Probe Name' }] }),
    }, env);
    assert.equal(previewParties.status, 403);

    const commitParties = await app.request('https://owner.example.test/api/owner/import/commit', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        importKind: 'parties',
        operationId: crypto.randomUUID(),
        rows: [{ role: 'Customer', name: 'Injected Party' }],
      }),
    }, env);
    assert.equal(commitParties.status, 403);
  } finally {
    h.close();
  }
});

test('Security: multi-shop staff routes reject non-allowlisted binding_key and mismatched physical shop_identity', async () => {
  const controlSql = new DatabaseSync(':memory:');
  for (const m of [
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
  ]) {
    applySqlFile(controlSql, m);
  }

  const wrongShopSql = new DatabaseSync(':memory:');
  applySqlFile(wrongShopSql, 'staging-migrations/shop-identity/0001_shop_identity.sql');
  applySqlFile(wrongShopSql, 'staging-migrations/shop-owner-write/0021_owner_staff_and_vendors.sql');
  applySqlFile(wrongShopSql, 'staging-migrations/shop-owner-write/0030_owner_staff_auth_sessions.sql');

  const now = Date.now();
  const shopId = '11111111-1111-4111-8111-111111111111';
  const dbId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1';
  const marker = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1';

  // Physical shop_identity has a DIFFERENT shop_id (simulates misbound D1)
  wrongShopSql.prepare('INSERT INTO shop_identity VALUES (1,?,?,?)')
    .run('99999999-9999-4999-8999-999999999999', dbId, marker);
  wrongShopSql.prepare(`INSERT INTO owner_staff_users(user_id, full_name, mobile, role_name, password_hash, status, auth_version, created_at_ms, updated_at_ms) VALUES (?,?,?,?,?,?,?,?,?)`)
    .run('USR-0001', 'Wrong Shop Staff', '01733334444', 'Cashier', 'a'.repeat(64), 'Active', 1, now, now);

  controlSql.prepare('INSERT INTO platform_shop_reservations VALUES (?,?,?,?,?)')
    .run(shopId, crypto.randomUUID(), 'Target Shop', 'admin', now);
  controlSql.prepare('INSERT INTO platform_shop_bindings VALUES (?,?,?,?,?)')
    .run(shopId, dbId, marker, 'admin', now);
  controlSql.prepare(`
    INSERT INTO platform_shop_provisioning(shop_id, owner_email, database_marker, stage, database_id, binding_key, allocation_evidence)
    VALUES (?, ?, ?, 'ready', ?, ?, 'prewarmed-pool-claim')
  `).run(shopId, 'target@gmail.com', marker, dbId, 'SHOP_POOL_01');

  const ownerToken = createOpaqueSessionToken();
  const ownerHash = await hashOpaqueSessionToken(ownerToken);
  const inviteHash = '2'.repeat(64);
  controlSql.prepare('INSERT INTO platform_owner_invitations VALUES (?,?,?,?,?,?,?)')
    .run(inviteHash, shopId, 'https://accounts.google.com', 'owner-sub', 'admin', now - 5000, now + 60_000);
  controlSql.prepare('INSERT INTO platform_first_shop_owners VALUES (?,?,?,?,?)')
    .run(shopId, inviteHash, 'https://accounts.google.com', 'owner-sub', now - 4000);
  controlSql.prepare('INSERT INTO platform_shop_owner_sessions(shop_id, token_hash, issued_at_ms) VALUES (?,?,?)')
    .run(shopId, ownerHash, now - 1000);

  const controlDb = createRealD1Adapter(controlSql);
  const env = {
    OWNER_AUTH_ORIGIN: OWNER_ORIGIN,
    PLATFORM_AUTH_ORIGIN: ADMIN_ORIGIN,
    PLATFORM_OWNER_CLIENT_ID: '123456.apps.googleusercontent.com',
    OWNER_LOGIN_ENABLED: 'true',
    OWNER_STAFF_LOGIN_ENABLED: 'true',
    OWNER_INGRESS: { limit: async () => ({ success: true }) },
    CONTROL_DB: controlDb,
    SHOP_POOL_01: createRealD1Adapter(wrongShopSql),
  };

  try {
    // 1. resolve-shop ignores misbound D1 whose physical shop_identity does not match
    const resolveRes = await ownerWorker.fetch(
      new Request(`${OWNER_ORIGIN}/api/owner/staff/resolve-shop`, {
        method: 'POST',
        headers: { Origin: OWNER_ORIGIN, 'Content-Type': 'application/json' },
        body: JSON.stringify({ mobile: '01733334444' }),
      }),
      env,
    );
    assert.equal(resolveRes.status, 200);
    assert.deepEqual((await resolveRes.json()).shops, []);

    // 2. /api/owner/staff/code fails closed (401) when shop_identity does not match
    const codeRes = await ownerWorker.fetch(
      new Request(`${OWNER_ORIGIN}/api/owner/staff/code`, {
        method: 'POST',
        headers: {
          Origin: OWNER_ORIGIN,
          'Content-Type': 'application/json',
          Cookie: `__Host-shererp-owner-session=${ownerToken}`,
        },
        body: JSON.stringify({ mobile: '01733334444' }),
      }),
      env,
    );
    assert.equal(codeRes.status, 401);

    // 3. /api/owner/staff/simple-activate cannot update password on a misbound D1 even with a valid code
    const issued = await issueStaffActivationCode(controlDb, { shopId, mobile: '01733334444' });
    assert.equal(issued.ok, true);
    const actRes = await ownerWorker.fetch(
      new Request(`${OWNER_ORIGIN}/api/owner/staff/simple-activate`, {
        method: 'POST',
        headers: { Origin: OWNER_ORIGIN, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mobile: '01733334444',
          code: issued.code,
          password: 'NewStaffPassword#2026',
        }),
      }),
      env,
    );
    assert.equal(actRes.status, 404);
    assert.equal(wrongShopSql.prepare('SELECT auth_version FROM owner_staff_users WHERE user_id=?').get('USR-0001').auth_version, 1);
  } finally {
    wrongShopSql.close();
    controlSql.close();
  }
});

test('Security: Admin GET /control and /api/platform/signups enforce limitIngress (429) and Admin writes fence session revocation in SQL', async () => {
  const controlSql = new DatabaseSync(':memory:');
  controlSql.exec('PRAGMA foreign_keys = ON;');
  for (const m of [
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
    'staging-migrations/platform-onboarding/0015_platform_shop_feature_grants.sql',
  ]) {
    applySqlFile(controlSql, m);
  }

  const now = Date.now();
  const adminToken = createOpaqueSessionToken();
  const adminHash = await hashOpaqueSessionToken(adminToken);
  const setupHash = '3'.repeat(64);
  const bindingHash = '4'.repeat(64);
  controlSql.prepare('INSERT INTO platform_setup_tickets VALUES (?,?,?,?,?,?,NULL)')
    .run(setupHash, 'n'.repeat(43), 'https://accounts.google.com', 'super-admin-sec', now - 10_000, now + 60_000);
  controlSql.prepare('INSERT INTO platform_first_superadmin VALUES (1,?,?,?,?)')
    .run('https://accounts.google.com', 'super-admin-sec', setupHash, now - 5000);
  controlSql.prepare('INSERT INTO platform_admin_auth VALUES (1,1,1)').run();
  controlSql.prepare('INSERT INTO platform_login_challenges VALUES (?,?,?)')
    .run(bindingHash, 'c'.repeat(43), now + 60_000);
  controlSql.prepare('INSERT INTO platform_login_attempts VALUES (?,?)').run(bindingHash, now - 500);
  controlSql.prepare(`
    INSERT INTO platform_admin_sessions(token_hash, binding_hash, singleton, factor_version, otp_step, issued_at_ms, expires_at_ms)
    VALUES (?, ?, 1, 1, 1, ?, ?)
  `).run(adminHash, bindingHash, now - 200, now + 3_600_000);

  const shopId = crypto.randomUUID();
  controlSql.prepare('INSERT INTO platform_shop_reservations VALUES (?,?,?,?,?)')
    .run(shopId, crypto.randomUUID(), 'Admin Test Shop', 'super-admin-sec', now - 5000);
  controlSql.prepare('INSERT INTO platform_shop_bindings VALUES (?,?,?,?,?)')
    .run(shopId, crypto.randomUUID(), crypto.randomUUID(), 'super-admin-sec', now - 4000);
  controlSql.prepare('INSERT INTO platform_owner_gmail_approvals VALUES (?,?,?,?)')
    .run(shopId, 'owner.admin@gmail.com', 'super-admin-sec', now - 3000);

  const controlDb = createRealD1Adapter(controlSql);
  try {
    // 1. Rate limiter blocks GET /control and GET /api/platform/signups with 429 before D1 access
    const blockedEnv = {
      CONTROL_DB: controlDb,
      PLATFORM_AUTH_ORIGIN: ADMIN_ORIGIN,
      PLATFORM_AUTH_SCOPE: 'private-platform-auth',
      PLATFORM_CLIENT_ID: '123456-admin.apps.googleusercontent.com',
      PLATFORM_SIGNUP_APPROVALS_ENABLED: 'true',
      PLATFORM_INGRESS: { limit: async () => ({ success: false }) },
    };
    for (const path of ['/control', '/api/platform/signups']) {
      const res = await controlCenterWorker.fetch(
        new Request(`${ADMIN_ORIGIN}${path}`, {
          method: 'GET',
          headers: { Cookie: `${PLATFORM_SESSION_COOKIE}=${adminToken}`, 'CF-Connecting-IP': '198.51.100.40' },
        }),
        blockedEnv,
      );
      assert.equal(res.status, 429, `GET ${path} must enforce PLATFORM_INGRESS`);
    }

    // 2. Revoking the Super Admin session right before the SQL batch fences writes cleanly (returns denied, 0 audit rows)
    const revokingDb = {
      prepare: controlDb.prepare.bind(controlDb),
      async batch(stmts) {
        controlSql.prepare('UPDATE platform_admin_sessions SET revoked_at_ms = ? WHERE token_hash = ?')
          .run(Date.now(), adminHash);
        return controlDb.batch(stmts);
      },
    };

    const fencedFreeze = await freezeOwnerShop(revokingDb, adminToken, { shopId, reason: 'TOCTOU test' });
    assert.equal(fencedFreeze.status, 'denied');
    assert.equal(controlSql.prepare('SELECT COUNT(*) AS n FROM platform_owner_recovery_events').get().n, 0);

    // Restore session and verify unfreeze + recovery + feature grant are all SQL-fenced too
    controlSql.prepare('UPDATE platform_admin_sessions SET revoked_at_ms = NULL WHERE token_hash = ?').run(adminHash);
    const fencedUnfreeze = await unfreezeOwnerShop(revokingDb, adminToken, { shopId, reason: 'TOCTOU unfreeze' });
    assert.equal(fencedUnfreeze.status, 'denied');

    controlSql.prepare('UPDATE platform_admin_sessions SET revoked_at_ms = NULL WHERE token_hash = ?').run(adminHash);
    const fencedRecover = await recoverOwnerAccountGmail({ CONTROL_DB: revokingDb }, adminToken, {
      shopId,
      newGmail: 'replacement.owner@gmail.com',
      reason: 'TOCTOU recover',
    });
    assert.equal(fencedRecover.status, 'denied');
    assert.equal(
      controlSql.prepare('SELECT email FROM platform_owner_gmail_approvals WHERE shop_id=?').get(shopId).email,
      'owner.admin@gmail.com',
    );

    controlSql.prepare('UPDATE platform_admin_sessions SET revoked_at_ms = NULL WHERE token_hash = ?').run(adminHash);
    const fencedGrant = await setPlatformShopFeatureGrant(revokingDb, adminToken, {
      shopId,
      enabled: true,
      reason: 'TOCTOU grant',
    });
    assert.equal(fencedGrant.status, 'denied');
    assert.equal(controlSql.prepare('SELECT COUNT(*) AS n FROM platform_shop_feature_grants').get().n, 0);
  } finally {
    controlSql.close();
  }
});
