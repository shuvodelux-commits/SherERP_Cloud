import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import platformControlCenterWorker from '../src/m03-platform-control-center-worker.js';
import multiShopOwnerWorker from '../src/m03-owner-multi-shop-worker.js';
import { loadShopBootstrapSql } from '../scripts/build-admin-control-deploy.mjs';
import { createRealD1Adapter } from './fixtures/m03-owner-real-sqlite-harness.mjs';
import { hashOpaqueSessionToken } from '../src/auth/session-token.ts';
import { PLATFORM_SESSION_COOKIE } from '../src/modules/m03-platform-signup-admin-routes.ts';
import { publishOwnerWriteGrant } from '../src/db/shop-owner-write-grant.ts';
import { createOwnerProduct } from '../src/db/m03-owner-product-create.ts';

const OWNER_ORIGIN = 'https://owner.example.test';
const ADMIN_ORIGIN = 'https://admin.example.test';
const ISSUER = 'https://accounts.google.com';
const ADMIN_SUBJECT = 'super-admin-control-765';

async function openControlCenterSupportFixture() {
  const sqlBundle = await loadShopBootstrapSql();
  const controlSqlite = new DatabaseSync(':memory:');
  controlSqlite.exec('PRAGMA foreign_keys = ON;');

  for (const file of [
    'staging-migrations/platform-auth/0001_platform_bootstrap.sql',
    'staging-migrations/platform-auth/0002_platform_sessions.sql',
    'staging-migrations/platform-onboarding/0001_shop_reservations.sql',
    'staging-migrations/platform-onboarding/0002_shop_bindings.sql',
    'staging-migrations/platform-onboarding/0003_owner_invitations.sql',
    'staging-migrations/platform-onboarding/0004_first_shop_owner.sql',
    'staging-migrations/platform-onboarding/0005_owner_sessions.sql',
    'staging-migrations/platform-onboarding/0006_owner_login_challenges.sql',
    'staging-migrations/platform-onboarding/0007_owner_gmail_approvals.sql',
    'staging-migrations/platform-onboarding/0008_owner_gmail_challenges.sql',
    'staging-migrations/platform-owner-write/0009_owner_session_generation.sql',
    'staging-migrations/platform-owner-write/0010_owner_grant_claim.sql',
    'staging-migrations/platform-onboarding/0011_control_center_provisioning.sql',
    'staging-migrations/platform-onboarding/0013_platform_signup_requests.sql',
    'staging-migrations/platform-onboarding/0014_owner_trusted_device_pin_and_recovery.sql',
    'staging-migrations/platform-onboarding/0015_platform_shop_feature_grants.sql',
    'staging-migrations/platform-onboarding/0016_platform_support_grants_and_events.sql',
  ]) {
    controlSqlite.exec(readFileSync(file, 'utf8'));
  }

  const now = Date.now();
  const adminToken = '9'.repeat(64);
  const setupHash = '1'.repeat(64);
  const bindingHash = '2'.repeat(64);
  controlSqlite
    .prepare('INSERT INTO platform_setup_tickets VALUES (?,?,?,?,?,?,NULL)')
    .run(setupHash, 'n'.repeat(43), ISSUER, ADMIN_SUBJECT, now - 10_000, now + 60_000);
  controlSqlite
    .prepare('INSERT INTO platform_first_superadmin VALUES (1,?,?,?,?)')
    .run(ISSUER, ADMIN_SUBJECT, setupHash, now - 5000);
  controlSqlite.prepare('INSERT INTO platform_admin_auth VALUES (1,1,1)').run();
  controlSqlite
    .prepare('INSERT INTO platform_login_challenges VALUES (?,?,?)')
    .run(bindingHash, 'c'.repeat(43), now + 60_000);
  controlSqlite
    .prepare('INSERT INTO platform_login_attempts VALUES (?,?)')
    .run(bindingHash, now - 500);
  controlSqlite
    .prepare(
      `INSERT INTO platform_admin_sessions(token_hash, binding_hash, singleton, factor_version, otp_step, issued_at_ms, expires_at_ms)
       VALUES (?, ?, 1, 1, 1, ?, ?)`,
    )
    .run(await hashOpaqueSessionToken(adminToken), bindingHash, now - 200, now + 3_600_000);

  const pool01Sqlite = new DatabaseSync(':memory:');
  pool01Sqlite.exec('PRAGMA foreign_keys = ON;');
  const pool01Db = createRealD1Adapter(pool01Sqlite);
  const pool01Id = crypto.randomUUID();
  const controlDb = createRealD1Adapter(controlSqlite);

  const baseAdminEnv = {
    CONTROL_DB: controlDb,
    SHOP_POOL_01: pool01Db,
    SHOP_POOL_INVENTORY: JSON.stringify([{ binding: 'SHOP_POOL_01', databaseId: pool01Id }]),
    SHOP_BOOTSTRAP_MIGRATION_SQL: sqlBundle,
    PLATFORM_AUTH_ORIGIN: ADMIN_ORIGIN,
    PLATFORM_AUTH_SCOPE: 'private-platform-auth',
    PLATFORM_CLIENT_ID: '123456-admin.apps.googleusercontent.com',
    PLATFORM_INGRESS: { limit: async () => ({ success: true }) },
    PLATFORM_SIGNUP_APPROVALS_ENABLED: 'true',
    OWNER_AUTH_ORIGIN: OWNER_ORIGIN,
    D1_PROVISION_MODE: 'pool',
    EMAIL_PROVIDER: 'disabled',
  };

  const ownerSignupEnv = {
    CONTROL_DB: controlDb,
    OWNER_AUTH_ORIGIN: OWNER_ORIGIN,
    PLATFORM_AUTH_ORIGIN: ADMIN_ORIGIN,
    PLATFORM_OWNER_CLIENT_ID: '9876543210-ctrl765.apps.googleusercontent.com',
    OWNER_INGRESS: { limit: async () => ({ success: true }) },
    OWNER_LOGIN_ENABLED: 'true',
    OWNER_PUBLIC_SIGNUP_ENABLED: 'true',
  };

  const adminCookie = `${PLATFORM_SESSION_COOKIE}=${adminToken}`;
  const signupRes = await multiShopOwnerWorker.fetch(
    new Request(OWNER_ORIGIN + '/api/owner/signup', {
      method: 'POST',
      headers: { Origin: OWNER_ORIGIN, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        businessName: 'Control Support Hardware',
        businessCategory: 'Tiles & Ceramics',
        gmail: 'control.support.owner@gmail.com',
        mobile: '01766000001',
      }),
    }),
    ownerSignupEnv,
  );
  assert.equal(signupRes.status, 201);
  const { data: created } = await signupRes.json();

  const approveRes = await platformControlCenterWorker.fetch(
    new Request(ADMIN_ORIGIN + '/api/platform/signups/approve', {
      method: 'POST',
      headers: { Cookie: adminCookie, Origin: ADMIN_ORIGIN, 'Content-Type': 'application/json' },
      body: JSON.stringify({ signupId: created.signupId }),
    }),
    baseAdminEnv,
  );
  assert.equal(approveRes.status, 200);
  const shop = await approveRes.json();

  // Seed one product in Shop A so read-only ERP catalog readback is verifiable
  const idRow = pool01Sqlite
    .prepare('SELECT shop_id, database_id, database_marker FROM shop_identity WHERE singleton = 1')
    .get();
  const scope = {
    shopId: shop.shopId,
    databaseId: idRow.database_id,
    databaseMarker: idRow.database_marker,
    shopDb: pool01Db,
  };
  const ownerToken = crypto.randomUUID().replace(/-/g, '') + crypto.randomUUID().replace(/-/g, '');
  await publishOwnerWriteGrant(pool01Db, scope, ownerToken, 1, Date.now() + 3_600_000);
  const prod = await createOwnerProduct(scope, {
    token: ownerToken,
    ownerSubject: 'owner-ctrl-1',
    input: {
      operationId: crypto.randomUUID(),
      name: 'Control Ceramic Basin',
      unit: 'pcs',
      category: 'Sanitary',
      brand: '',
      purchasePrice: '1200.00',
      sellingPrice: '1600.00',
      stock: '0',
      minStock: '2',
      barcode: '',
      productType: 'Standard',
      components: [],
    },
  });
  assert.equal(prod.status, 'created');

  return {
    controlSqlite,
    baseAdminEnv,
    adminCookie,
    shop,
    close: () => {
      pool01Sqlite.close();
      controlSqlite.close();
    },
  };
}

test('Issue #765 PR 2: Control Center Worker routes pooled Read-Only Support Mode when flag-ON, fails closed when flag-OFF, and gates /control Open ERP UI on server capability', async t => {
  const fx = await openControlCenterSupportFixture();
  t.after(() => fx.close());

  const adminReq = (env, method, path, body) =>
    platformControlCenterWorker.fetch(
      new Request(ADMIN_ORIGIN + path, {
        method,
        headers: {
          Cookie: fx.adminCookie,
          ...(method === 'POST' ? { Origin: ADMIN_ORIGIN, 'Content-Type': 'application/json' } : {}),
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      }),
      env,
    );

  // 1. Flag-OFF: session hides supportDiagnosticsEnabled, /api/platform/support/start returns 404
  const offSessionRes = await adminReq(fx.baseAdminEnv, 'GET', '/api/platform/auth/session');
  assert.equal(offSessionRes.status, 200);
  const offSession = await offSessionRes.json();
  assert.equal(offSession.supportDiagnosticsEnabled, undefined);

  const offStartRes = await adminReq(fx.baseAdminEnv, 'POST', '/api/platform/support/start', {
    shopId: fx.shop.shopId,
    operationId: crypto.randomUUID(),
    reason: 'Should fail closed when support flag is off',
  });
  assert.equal(offStartRes.status, 404);

  // 2. Flag-ON: session advertises supportDiagnosticsEnabled=true and /control serves hardened SPA shell
  const onEnv = {
    ...fx.baseAdminEnv,
    PLATFORM_HOSTED_SUPPORT_ENABLED: 'true',
    ASSETS: {
      fetch: async (req) => new URL(req.url).pathname === '/control/index.html'
        ? new Response('<!doctype html><html><head><title>HisabIQ Control Center</title><script type="module" src="/control/assets/admin.js"></script></head><body><div id="root"></div></body></html>', { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' } })
        : new Response('Not Found', { status: 404 }),
    },
  };

  const onSessionRes = await adminReq(onEnv, 'GET', '/api/platform/auth/session');
  assert.equal(onSessionRes.status, 200);
  const onSession = await onSessionRes.json();
  assert.equal(onSession.supportDiagnosticsEnabled, true);

  const controlRes = await adminReq(onEnv, 'GET', '/control');
  assert.equal(controlRes.status, 200);
  const html = await controlRes.text();
  assert.match(html, /HisabIQ Control Center/);
  assert.match(html, /\/control\/assets\/admin\.js/);
  assert.doesNotMatch(controlRes.headers.get('content-security-policy') || '', /unsafe-inline/);

  // 3. Full HTTP support visit lifecycle through platformControlCenterWorker on SHOP_POOL_01
  const opId = crypto.randomUUID();
  const startRes = await adminReq(onEnv, 'POST', '/api/platform/support/start', {
    shopId: fx.shop.shopId,
    operationId: opId,
    reason: 'Inspecting Control Ceramic Basin catalog setup',
  });
  assert.equal(startRes.status, 201);
  const grant = await startRes.json();
  assert.match(grant.supportToken, /^[a-f0-9]{64}$/);

  const erpSessionRes = await adminReq(onEnv, 'GET', '/api/platform/support/erp/session');
  assert.equal(erpSessionRes.status, 200);
  const erpSession = await erpSessionRes.json();
  assert.equal(erpSession.role, 'PlatformSupport');
  assert.equal(erpSession.shopId, fx.shop.shopId);

  const erpCatRes = await adminReq(onEnv, 'GET', '/api/platform/support/erp/catalog');
  assert.equal(erpCatRes.status, 200);
  const erpCat = await erpCatRes.json();
  assert.ok((erpCat.data || []).some(p => p.name === 'Control Ceramic Basin'));

  // Write attempts on /api/platform/support/erp/* must fail closed (never 200)
  const writeAttempt = await adminReq(onEnv, 'POST', '/api/platform/support/erp/catalog', {
    name: 'Unauthorized Write',
  });
  assert.notEqual(writeAttempt.status, 200);
  assert.notEqual(writeAttempt.status, 201);

  // 4. End visit -> immediately revokes ERP read access & writes END audit row
  const endRes = await adminReq(onEnv, 'POST', '/api/platform/support/end', {
    shopId: fx.shop.shopId,
    operationId: opId,
  });
  assert.equal(endRes.status, 200);
  assert.equal((await endRes.json()).status, 'revoked');

  const afterEndRes = await adminReq(onEnv, 'GET', '/api/platform/support/erp/catalog');
  assert.equal(afterEndRes.status, 403);

  const auditEvents = fx.controlSqlite
    .prepare('SELECT event_type FROM m03_local_support_events WHERE shop_id = ? ORDER BY rowid')
    .all(fx.shop.shopId)
    .map(r => r.event_type);
  assert.equal(auditEvents[0], 'START');
  assert.ok(auditEvents.includes('READ'));
  assert.equal(auditEvents.at(-1), 'END');
});
