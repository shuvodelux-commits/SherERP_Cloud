/**
 * M15-W1: Full Control Center HTTP Route Contract, 5-Role KISS RBAC Matrix,
 * Transport Security Boundaries, Deploy `DEMO_DB` Binding Config & Public
 * Re-Signup Unblock Integration Tests (Issue #1195).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import platformControlCenterWorker from '../src/m03-platform-control-center-worker.js';
import { createRealD1Adapter } from './fixtures/m03-owner-real-sqlite-harness.mjs';
import { CONTROL_D1_MIGRATIONS, buildPortableAdminConfig, PORTABLE_CONFIG_VERSION } from '../scripts/portable-account-config.mjs';
import { buildAdminControlDeployment, APPROVAL_TOKEN } from '../scripts/build-admin-control-deploy.mjs';
import { splitSqlStatements } from '../src/provisioning/shop-pool-bootstrap.ts';
import { hashOpaqueSessionToken } from '../src/auth/session-token.ts';
import { encryptStaffTotpSecret } from '../src/auth/platform-staff-auth.ts';
import { PLATFORM_SESSION_COOKIE } from '../src/modules/m03-platform-signup-admin-routes.ts';
import { Hono } from 'hono';
import { registerPublicSignupRoutes } from '../src/modules/m03-public-signup-routes.ts';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const ADMIN_ORIGIN = 'https://sadmin.example.test';
const OWNER_ORIGIN = 'https://pos.example.test';
const GOOGLE_ISSUER = 'https://accounts.google.com';
const ROOT_SUBJECT = 'super-admin-http-m15';
const ROOT_TOTP_SECRET = '1234567890abcdef1234567890abcdef12345678';
const STAFF_KEK = 'a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90';

function applySqlFile(sqlite, relPath) {
  const sql = readFileSync(join(ROOT, relPath), 'utf8');
  for (const stmt of splitSqlStatements(sql)) {
    sqlite.exec(stmt);
  }
}

function createControlDb() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec('PRAGMA foreign_keys = ON');
  for (const entry of CONTROL_D1_MIGRATIONS) {
    applySqlFile(sqlite, entry.path);
  }
  return sqlite;
}

function createDemoDb() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(`
    CREATE TABLE demo_access_leads (
      canonical_gmail TEXT PRIMARY KEY CHECK(length(canonical_gmail) BETWEEN 11 AND 128),
      gmail TEXT NOT NULL CHECK(length(gmail) BETWEEN 11 AND 128),
      mobile_key TEXT NOT NULL UNIQUE CHECK(length(mobile_key) = 11),
      locked_category TEXT NOT NULL CHECK(locked_category IN ('hardware','pharmacy','fabric','tiles','electronics','grocery')),
      shop_name TEXT NOT NULL CHECK(length(shop_name) BETWEEN 2 AND 120),
      owner_name TEXT NOT NULL DEFAULT '' CHECK(length(owner_name) <= 80),
      verified_at_ms INTEGER NOT NULL CHECK(verified_at_ms > 0),
      last_visit_ms INTEGER NOT NULL CHECK(last_visit_ms > 0),
      visit_count INTEGER NOT NULL DEFAULT 1 CHECK(visit_count >= 1)
    ) STRICT
  `);
  return sqlite;
}

async function seedAdminAndRoles(controlSqlite) {
  const now = Date.now();
  const rootToken = crypto.randomBytes(32).toString('hex');
  const bindingHash = await hashOpaqueSessionToken(crypto.randomBytes(32).toString('hex'));
  const setupHash = await hashOpaqueSessionToken(crypto.randomBytes(32).toString('hex'));

  controlSqlite
    .prepare('INSERT INTO platform_setup_tickets VALUES (?,?,?,?,?,?,NULL)')
    .run(setupHash, 'n'.repeat(43), GOOGLE_ISSUER, ROOT_SUBJECT, now - 60_000, now + 60_000);
  controlSqlite
    .prepare('INSERT INTO platform_first_superadmin VALUES (1,?,?,?,?)')
    .run(GOOGLE_ISSUER, ROOT_SUBJECT, setupHash, now - 55_000);
  controlSqlite.prepare('INSERT INTO platform_admin_auth VALUES (1,1,1)').run();
  controlSqlite
    .prepare('INSERT INTO platform_login_challenges VALUES (?,?,?)')
    .run(bindingHash, 'c'.repeat(43), now + 60_000);
  controlSqlite
    .prepare('INSERT INTO platform_login_attempts VALUES (?,?)')
    .run(bindingHash, now - 500);
  controlSqlite
    .prepare(`
      INSERT INTO platform_admin_sessions(token_hash, binding_hash, singleton, factor_version, otp_step, issued_at_ms, expires_at_ms)
      VALUES (?, ?, 1, 1, 1, ?, ?)
    `)
    .run(await hashOpaqueSessionToken(rootToken), bindingHash, now - 200, now + 3_600_000);

  const roleTokens = { SUPER_ADMIN: rootToken };
  for (const roleCode of ['OPS_ADMIN', 'BILLING_ADMIN', 'SUPPORT_AGENT', 'READ_ONLY_AUDITOR']) {
    const staffId = crypto.randomUUID();
    const staffSub = `sub-${roleCode.toLowerCase()}`;
    const email = `${roleCode.toLowerCase()}@hisabiq.com`;
    const enc = await encryptStaffTotpSecret({
      secretHex: 'abcdef1234567890abcdef1234567890abcdef12',
      staffId,
      factorVersion: 1,
      kekHex: STAFF_KEK,
      kekVersion: 1,
    });
    controlSqlite
      .prepare(`
        INSERT INTO platform_staff(
          staff_id, email, display_name, google_issuer, google_subject, status,
          totp_ciphertext, totp_iv, totp_kek_version, totp_enrolled_at_ms,
          factor_version, invited_by_subject, last_active_at_ms, created_at_ms, updated_at_ms
        ) VALUES (?, ?, ?, ?, ?, 'ACTIVE', ?, ?, 1, ?, 1, ?, ?, ?, ?)
      `)
      .run(staffId, email, roleCode, GOOGLE_ISSUER, staffSub, enc.ciphertext, enc.iv, now - 5000, ROOT_SUBJECT, now - 1000, now - 5000, now - 1000);
    controlSqlite
      .prepare(`
        INSERT INTO platform_staff_assignments(
          assignment_id, staff_id, role_code, scope_type, status, assigned_by_subject, created_at_ms, revoked_at_ms, updated_at_ms
        ) VALUES (?, ?, ?, 'ALL', 'ACTIVE', ?, ?, NULL, ?)
      `)
      .run(crypto.randomUUID(), staffId, roleCode, ROOT_SUBJECT, now - 5000, now - 5000);
    const staffToken = crypto.randomBytes(32).toString('hex');
    controlSqlite
      .prepare(`
        INSERT INTO platform_staff_sessions(
          token_hash, staff_id, binding_hash, factor_version, otp_step, issued_at_ms, expires_at_ms, revoked_at_ms
        ) VALUES (?, ?, ?, 1, 2, ?, ?, NULL)
      `)
      .run(await hashOpaqueSessionToken(staffToken), staffId, bindingHash, now - 200, now + 3_600_000);
    roleTokens[roleCode] = staffToken;
  }

  return roleTokens;
}

async function reqControl(env, path, { method = 'POST', token = null, body = {}, origin = ADMIN_ORIGIN, query = '' } = {}) {
  const headers = {
    ...(origin ? { Origin: origin } : {}),
    ...(method !== 'GET' ? { 'Content-Type': 'application/json' } : {}),
    ...(token ? { Cookie: `${PLATFORM_SESSION_COOKIE}=${token}` } : {}),
  };
  const request = new Request(`${ADMIN_ORIGIN}${path}${query}`, {
    method,
    headers,
    ...(method !== 'GET' ? { body: JSON.stringify(body) } : {}),
  });
  const res = await platformControlCenterWorker.fetch(request, env, {});
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { status: res.status, headers: res.headers, json };
}

test('M15-W1 Routes #1: 5-Role KISS RBAC Matrix + Transport Boundaries across all M15 endpoints', async () => {
  const controlSqlite = createControlDb();
  const controlDb = createRealD1Adapter(controlSqlite);
  const demoSqlite = createDemoDb();
  const demoDb = createRealD1Adapter(demoSqlite);
  const roleTokens = await seedAdminAndRoles(controlSqlite);
  const now = Date.now();

  demoSqlite
    .prepare('INSERT INTO demo_access_leads VALUES (?,?,?,?,?,?,?,?,?)')
    .run('routesdemo@gmail.com', 'routes.demo@gmail.com', '01799000111', 'hardware', 'Routes Demo Shop', 'Hasan', now - 5000, now - 1000, 2);

  const shopId = crypto.randomUUID();
  const ownerAccountId = crypto.randomUUID();
  controlSqlite
    .prepare('INSERT INTO platform_shop_reservations VALUES (?,?,?,?,?)')
    .run(shopId, crypto.randomUUID(), 'Route Target Shop', ROOT_SUBJECT, now - 10_000);
  controlSqlite
    .prepare('INSERT INTO saas_owner_accounts VALUES (?,?,NULL,?,?,?)')
    .run(ownerAccountId, 'routetarget@gmail.com', 'Route Target Shop', now - 10_000, now - 10_000);
  controlSqlite
    .prepare("INSERT INTO saas_subscriptions VALUES (?, 'FREE', 'TRIAL', ?, ?, NULL, '', ?)")
    .run(ownerAccountId, now - 10_000, now + 86_400_000, now - 10_000);
  controlSqlite
    .prepare("INSERT INTO saas_shop_billing_state VALUES (?, ?, 'ACTIVE', 0, '', ?)")
    .run(shopId, ownerAccountId, now - 10_000);

  const env = {
    CONTROL_DB: controlDb,
    DEMO_DB: demoDb,
    PLATFORM_AUTH_ORIGIN: ADMIN_ORIGIN,
    PLATFORM_AUTH_SCOPE: 'private-platform-auth',
    PLATFORM_TOTP_SECRET: ROOT_TOTP_SECRET,
    PLATFORM_STAFF_TOTP_KEK: STAFF_KEK,
    PLATFORM_SAAS_CONTROL_ENABLED: 'true',
    PLATFORM_STAFF_AUTH_ENABLED: 'true',
    PLATFORM_INGRESS: { limit: async () => ({ success: true }) },
  };

  // Flag OFF -> 404
  const offRes = await reqControl({ ...env, PLATFORM_SAAS_CONTROL_ENABLED: 'false' }, '/api/platform/saas/crm/leads/list', {
    token: roleTokens.SUPER_ADMIN,
  });
  assert.equal(offRes.status, 404);

  // Query string -> 400
  const qsRes = await reqControl(env, '/api/platform/saas/crm/leads/list', {
    token: roleTokens.SUPER_ADMIN,
    query: '?stage=NEW_LEAD',
  });
  assert.equal(qsRes.status, 400);

  // Bad origin -> 403
  const badOrigin = await reqControl(env, '/api/platform/saas/crm/leads/list', {
    token: roleTokens.SUPER_ADMIN,
    origin: 'https://evil.example.test',
  });
  assert.equal(badOrigin.status, 403);

  // Unauthenticated -> 401
  const unauth = await reqControl(env, '/api/platform/saas/crm/leads/list');
  assert.equal(unauth.status, 401);

  // CRM sync: allowed for SUPER_ADMIN, OPS_ADMIN, SUPPORT_AGENT; denied for BILLING_ADMIN & READ_ONLY_AUDITOR
  for (const role of ['SUPER_ADMIN', 'OPS_ADMIN', 'SUPPORT_AGENT']) {
    const res = await reqControl(env, '/api/platform/saas/crm/sync', { token: roleTokens[role] });
    assert.equal(res.status, 200, `${role} should be allowed to sync CRM`);
    assert.equal(res.json.demoDbConnected, true);
  }
  for (const role of ['BILLING_ADMIN', 'READ_ONLY_AUDITOR']) {
    const res = await reqControl(env, '/api/platform/saas/crm/sync', { token: roleTokens[role] });
    assert.equal(res.status, 403, `${role} must be denied crm.manage`);
    assert.equal(res.json.code, 'INSUFFICIENT_ROLE_PERMISSION');
  }

  // CRM read + notifications + templates GET: allowed for ALL 5 roles
  for (const role of ['SUPER_ADMIN', 'OPS_ADMIN', 'BILLING_ADMIN', 'SUPPORT_AGENT', 'READ_ONLY_AUDITOR']) {
    const listRes = await reqControl(env, '/api/platform/saas/crm/leads/list', { token: roleTokens[role], body: { skipAutoSync: true } });
    assert.equal(listRes.status, 200, `${role} should read CRM leads`);
    const tplRes = await reqControl(env, '/api/platform/saas/crm/templates', { method: 'GET', token: roleTokens[role] });
    assert.equal(tplRes.status, 200, `${role} should read CRM templates`);
    const notifRes = await reqControl(env, '/api/platform/saas/notifications/list', { token: roleTokens[role] });
    assert.equal(notifRes.status, 200, `${role} should list notifications`);
  }

  // Templates update: SUPER_ADMIN only (settings.manage)
  for (const role of ['OPS_ADMIN', 'BILLING_ADMIN', 'SUPPORT_AGENT', 'READ_ONLY_AUDITOR']) {
    const res = await reqControl(env, '/api/platform/saas/crm/templates/update', {
      token: roleTokens[role],
      body: { templates: [] },
    });
    assert.equal(res.status, 403, `${role} must be denied templates/update`);
  }

  // Shop Delete / Restore / Purge: SUPER_ADMIN ONLY!
  for (const role of ['OPS_ADMIN', 'BILLING_ADMIN', 'SUPPORT_AGENT', 'READ_ONLY_AUDITOR']) {
    const delRes = await reqControl(env, '/api/platform/saas/shops/delete', {
      token: roleTokens[role],
      body: { shopId, reason: 'Unauthorized attempt' },
    });
    assert.equal(delRes.status, 403, `${role} must be denied shops/delete`);

    const purgeRes = await reqControl(env, '/api/platform/saas/shops/purge', {
      token: roleTokens[role],
      body: { shopId, confirmShopName: 'Route Target Shop', totpCode: '123456', reason: 'Unauthorized purge' },
    });
    assert.equal(purgeRes.status, 403, `${role} must be denied shops/purge`);
  }

  // SUPER_ADMIN can soft-delete + see via lifecycleFilter=DELETED + restore
  const delOk = await reqControl(env, '/api/platform/saas/shops/delete', {
    token: roleTokens.SUPER_ADMIN,
    body: { shopId, reason: 'Cleanup via HTTP route' },
  });
  assert.equal(delOk.status, 200);
  assert.equal(delOk.json.lifecycleState, 'SOFT_DELETED');

  const deletedList = await reqControl(env, '/api/platform/saas/shops/list', {
    token: roleTokens.SUPER_ADMIN,
    body: { lifecycleFilter: 'DELETED' },
  });
  assert.equal(deletedList.status, 200);
  assert.ok(deletedList.json.shops.some((s) => s.shopId === shopId && s.lifecycleState === 'SOFT_DELETED'));

  const detailRes = await reqControl(env, '/api/platform/saas/shops/detail', {
    token: roleTokens.SUPER_ADMIN,
    body: { shopId },
  });
  assert.equal(detailRes.status, 200);
  assert.equal(detailRes.json.lifecycle.state, 'SOFT_DELETED');
  assert.equal(detailRes.json.lifecycle.canRestore, true);
  assert.equal(detailRes.json.lifecycle.canPurge, true);

  const restoreOk = await reqControl(env, '/api/platform/saas/shops/restore', {
    token: roleTokens.SUPER_ADMIN,
    body: { shopId, reason: 'Restore via HTTP route' },
  });
  assert.equal(restoreOk.status, 200);
  assert.equal(restoreOk.json.lifecycleState, 'ACTIVE');
});

test('M15-W1 Routes #2: Public signup OTP/submit unblocks re-signup for SOFT_DELETED/PURGED shops & deploy scripts wire optional DEMO_DB', async () => {
  const controlSqlite = createControlDb();
  const controlDb = createRealD1Adapter(controlSqlite);
  const now = Date.now();
  const shopId = crypto.randomUUID();

  controlSqlite
    .prepare('INSERT INTO platform_shop_reservations VALUES (?,?,?,?,?)')
    .run(shopId, crypto.randomUUID(), 'Old Deleted Shop', ROOT_SUBJECT, now - 10_000);
  controlSqlite
    .prepare(`
      INSERT INTO platform_signup_requests(
        signup_id, gmail, mobile_key, business_name, business_category, status, shop_id,
        rejection_reason, reviewed_by_subject, created_at_ms, reviewed_at_ms
      ) VALUES (?, 'reusable@gmail.com', '01722334455', 'Old Deleted Shop', 'Hardware & Sanitary', 'APPROVED', ?, '', ?, ?, ?)
    `)
    .run(crypto.randomUUID(), shopId, ROOT_SUBJECT, now - 12_000, now - 10_000);
  controlSqlite
    .prepare(`
      INSERT INTO saas_shop_lifecycle(
        shop_id, state, deleted_at_ms, deleted_by_subject, delete_reason, updated_at_ms
      ) VALUES (?, 'SOFT_DELETED', ?, ?, 'Removed test shop', ?)
    `)
    .run(shopId, now - 5_000, ROOT_SUBJECT, now - 5_000);

  const ownerApp = new Hono();
  registerPublicSignupRoutes(ownerApp, {
    protectLogin: async (_c, next) => next(),
    limitBody: async (_c, next) => next(),
  });

  const ownerEnv = {
    CONTROL_DB: controlDb,
    OWNER_PUBLIC_SIGNUP_ENABLED: 'true',
    EMAIL_PROVIDER: 'disabled',
  };

  const signupReq = new Request(`${OWNER_ORIGIN}/api/owner/signup`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: OWNER_ORIGIN },
    body: JSON.stringify({
      gmail: 'reusable@gmail.com',
      mobile: '01722334455',
      businessName: 'Fresh Reborn Shop',
      businessCategory: 'Hardware & Sanitary',
    }),
  });
  const signupRes = await ownerApp.fetch(signupReq, ownerEnv, {});
  assert.equal(signupRes.status, 201, 'Re-signup for SOFT_DELETED shop Gmail/mobile must succeed');

  // Verify buildAdminControlDeployment & buildPortableAdminConfig wire optional DEMO_DB
  const controlId = crypto.randomUUID();
  const pilotId = crypto.randomUUID();
  const demoId = crypto.randomUUID();
  const deployCfg = buildAdminControlDeployment({
    WORKERS_CI: '1',
    WORKERS_CI_BRANCH: 'main',
    ADMIN_CONTROL_RELEASE: APPROVAL_TOKEN,
    ADMIN_CONTROL_DB_NAME: 'control-db',
    ADMIN_CONTROL_DB_ID: controlId,
    ADMIN_PILOT_DB_NAME: 'pilot-db',
    ADMIN_PILOT_DB_ID: pilotId,
    ADMIN_DEMO_DB_NAME: 'hisabiq-demo-db',
    ADMIN_DEMO_DB_ID: demoId,
  });
  const demoBinding = deployCfg.d1_databases.find((d) => d.binding === 'DEMO_DB');
  assert.ok(demoBinding, 'DEMO_DB binding should be attached when ADMIN_DEMO_DB_NAME/ID provided');
  assert.equal(demoBinding.database_id, demoId);

  const portableCfg = buildPortableAdminConfig({
    formatVersion: PORTABLE_CONFIG_VERSION,
    accountId: 'a'.repeat(32),
    workersSubdomain: 'hisab',
    workers: { admin: 'admin-hisabiq', owner: 'shererp' },
    googleClientId: '123456.apps.googleusercontent.com',
    d1: {
      control: { name: 'control-db', id: controlId },
      pilot: { name: 'pilot-db', id: pilotId, shopId: crypto.randomUUID(), marker: crypto.randomUUID() },
      demoDb: { name: 'hisabiq-demo-db', id: demoId },
      pool: [],
    },
  });
  assert.ok(portableCfg.d1_databases.some((d) => d.binding === 'DEMO_DB' && d.database_id === demoId));
});
