import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import platformControlCenterWorker from '../src/m03-platform-control-center-worker.js';
import multiShopOwnerWorker from '../src/m03-owner-multi-shop-worker.js';
import { loadShopBootstrapSql } from '../scripts/build-admin-control-deploy.mjs';
import { createRealD1Adapter } from './fixtures/m03-owner-real-sqlite-harness.mjs';
import { hashOpaqueSessionToken } from '../src/auth/session-token.js';
import { PLATFORM_SESSION_COOKIE } from '../src/modules/m03-platform-signup-admin-routes.js';
import { publishOwnerWriteGrant } from '../src/db/shop-owner-write-grant.js';
import { createOwnerProduct } from '../src/db/m03-owner-product-create.js';
import {
  hostedSupportEnabled,
  resolveVerifiedSupportShopScope,
} from '../src/auth/m03-hosted-support-scope.js';
import { hostedSupportRequest } from '../src/auth/m03-hosted-support.js';
import {
  activeAdminSupportVisit,
  readSupportErpData,
} from '../src/auth/m03-hosted-support-erp.js';

const OWNER_ORIGIN = 'https://owner.example.test';
const ADMIN_ORIGIN = 'https://admin.example.test';
const ISSUER = 'https://accounts.google.com';
const ADMIN_SUBJECT = 'super-admin-support-765';

async function openPooledSupportFixture() {
  const sqlBundle = await loadShopBootstrapSql();
  const controlSqlite = new DatabaseSync(':memory:');
  controlSqlite.exec('PRAGMA foreign_keys = ON;');

  const controlMigrations = [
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
  ];
  for (const file of controlMigrations) {
    controlSqlite.exec(readFileSync(file, 'utf8'));
  }
  // Verify 0016 is idempotent when re-applied on an already-migrated Control D1
  controlSqlite.exec(
    readFileSync(
      'staging-migrations/platform-onboarding/0016_platform_support_grants_and_events.sql',
      'utf8',
    ),
  );

  const now = Date.now();
  const adminToken = '7'.repeat(64);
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

  const pool02Sqlite = new DatabaseSync(':memory:');
  pool02Sqlite.exec('PRAGMA foreign_keys = ON;');
  const pool02Db = createRealD1Adapter(pool02Sqlite);
  const pool02Id = crypto.randomUUID();

  const controlDb = createRealD1Adapter(controlSqlite);
  const adminEnv = {
    CONTROL_DB: controlDb,
    SHOP_POOL_01: pool01Db,
    SHOP_POOL_02: pool02Db,
    SHOP_POOL_INVENTORY: JSON.stringify([
      { binding: 'SHOP_POOL_01', databaseId: pool01Id },
      { binding: 'SHOP_POOL_02', databaseId: pool02Id },
    ]),
    SHOP_BOOTSTRAP_MIGRATION_SQL: sqlBundle,
    PLATFORM_AUTH_ORIGIN: ADMIN_ORIGIN,
    PLATFORM_AUTH_SCOPE: 'private-platform-auth',
    PLATFORM_CLIENT_ID: '123456-admin.apps.googleusercontent.com',
    PLATFORM_INGRESS: { limit: async () => ({ success: true }) },
    PLATFORM_SIGNUP_APPROVALS_ENABLED: 'true',
    PLATFORM_HOSTED_SUPPORT_ENABLED: 'true',
    OWNER_AUTH_ORIGIN: OWNER_ORIGIN,
    D1_PROVISION_MODE: 'pool',
    EMAIL_PROVIDER: 'disabled',
  };

  const ownerSignupEnv = {
    CONTROL_DB: controlDb,
    OWNER_AUTH_ORIGIN: OWNER_ORIGIN,
    PLATFORM_AUTH_ORIGIN: ADMIN_ORIGIN,
    PLATFORM_OWNER_CLIENT_ID: '9876543210-support765.apps.googleusercontent.com',
    OWNER_INGRESS: { limit: async () => ({ success: true }) },
    OWNER_LOGIN_ENABLED: 'true',
    OWNER_PUBLIC_SIGNUP_ENABLED: 'true',
  };

  const adminCookie = `${PLATFORM_SESSION_COOKIE}=${adminToken}`;
  const provisionShop = async ({ businessName, businessCategory, gmail, mobile, expectedPool }) => {
    const signupRes = await multiShopOwnerWorker.fetch(
      new Request(OWNER_ORIGIN + '/api/owner/signup', {
        method: 'POST',
        headers: { Origin: OWNER_ORIGIN, 'Content-Type': 'application/json' },
        body: JSON.stringify({ businessName, businessCategory, gmail, mobile }),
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
      adminEnv,
    );
    assert.equal(approveRes.status, 200);
    const approved = await approveRes.json();
    assert.equal(approved.poolBinding, expectedPool);
    assert.equal(approved.provisioningStage, 'ready');
    return approved;
  };

  const shopA = await provisionShop({
    businessName: 'Pool Support Sanitary A',
    businessCategory: 'Tiles & Ceramics',
    gmail: 'support.pool.a@gmail.com',
    mobile: '01755000001',
    expectedPool: 'SHOP_POOL_01',
  });
  const shopB = await provisionShop({
    businessName: 'Pool Support Furniture B',
    businessCategory: 'Furniture & Timber',
    gmail: 'support.pool.b@gmail.com',
    mobile: '01755000002',
    expectedPool: 'SHOP_POOL_02',
  });

  // Seed distinct products in Shop A and Shop B via real Owner write grants
  const seedProduct = async (shopDb, sqlite, shopId, productName) => {
    const idRow = sqlite
      .prepare('SELECT shop_id, database_id, database_marker FROM shop_identity WHERE singleton = 1')
      .get();
    const scope = {
      shopId,
      databaseId: idRow.database_id,
      databaseMarker: idRow.database_marker,
      shopDb,
    };
    const ownerToken = crypto.randomUUID().replace(/-/g, '') + crypto.randomUUID().replace(/-/g, '');
    await publishOwnerWriteGrant(shopDb, scope, ownerToken, 1, Date.now() + 3_600_000);
    const res = await createOwnerProduct(scope, {
      token: ownerToken,
      ownerSubject: 'owner-' + shopId.slice(0, 8),
      input: {
        operationId: crypto.randomUUID(),
        name: productName,
        unit: 'pcs',
        category: 'General',
        brand: '',
        purchasePrice: '100.00',
        sellingPrice: '150.00',
        stock: '0',
        minStock: '1',
        barcode: '',
        productType: 'Standard',
        components: [],
      },
    });
    assert.equal(res.status, 'created');
    return res.id;
  };

  await seedProduct(pool01Db, pool01Sqlite, shopA.shopId, 'Shop A Sanitary Pipe');
  await seedProduct(pool02Db, pool02Sqlite, shopB.shopId, 'Shop B Teak Chair');

  return {
    controlSqlite,
    controlDb,
    adminEnv,
    adminToken,
    shopA,
    shopB,
    pool01Db,
    pool02Db,
    close: () => {
      pool02Sqlite.close();
      pool01Sqlite.close();
      controlSqlite.close();
    },
  };
}

test('Issue #765 PR 1: multi-shop pooled Support Access resolves SHOP_POOL_01..09, isolates two shops, blocks swapped D1, audits START/READ/END, and enforces MFA/flag gates', async t => {
  const fx = await openPooledSupportFixture();
  t.after(() => fx.close());

  // 1. Flag-OFF fails closed
  const flagOffEnv = { ...fx.adminEnv, PLATFORM_HOSTED_SUPPORT_ENABLED: 'false' };
  assert.equal(hostedSupportEnabled(flagOffEnv), false);
  assert.equal(await resolveVerifiedSupportShopScope(flagOffEnv, fx.shopA.shopId), null);
  const offStart = await hostedSupportRequest(
    flagOffEnv,
    'start',
    {
      shopId: fx.shopA.shopId,
      operationId: crypto.randomUUID(),
      reason: 'Troubleshooting Shop A catalog issue',
    },
    fx.adminToken,
  );
  assert.equal(offStart.status, 403);

  // 2. Flag-ON resolves both pooled shops accurately
  assert.equal(hostedSupportEnabled(fx.adminEnv), true);
  const scopeA = await resolveVerifiedSupportShopScope(fx.adminEnv, fx.shopA.shopId);
  const scopeB = await resolveVerifiedSupportShopScope(fx.adminEnv, fx.shopB.shopId);
  assert.equal(scopeA?.bindingKey, 'SHOP_POOL_01');
  assert.equal(scopeB?.bindingKey, 'SHOP_POOL_02');

  // 3. Swapped D1 bindings fail closed on physical shop_identity mismatch
  const swappedEnv = {
    ...fx.adminEnv,
    SHOP_POOL_01: fx.pool02Db,
    SHOP_POOL_02: fx.pool01Db,
  };
  assert.equal(await resolveVerifiedSupportShopScope(swappedEnv, fx.shopA.shopId), null);
  assert.equal(await resolveVerifiedSupportShopScope(swappedEnv, fx.shopB.shopId), null);

  // 4. Start 5-minute read-only support grant for Shop A
  const opA = crypto.randomUUID();
  const startA = await hostedSupportRequest(
    fx.adminEnv,
    'start',
    {
      shopId: fx.shopA.shopId,
      operationId: opA,
      reason: 'Investigating Shop A catalog readback',
    },
    fx.adminToken,
  );
  assert.equal(startA.status, 201);
  assert.match(startA.body.supportToken, /^[a-f0-9]{64}$/);

  // Diagnostics succeed on Shop A and DENY on Shop B with Shop A's token
  const diagA = await hostedSupportRequest(
    fx.adminEnv,
    'diagnostics',
    {
      shopId: fx.shopA.shopId,
      eventId: crypto.randomUUID(),
      supportToken: startA.body.supportToken,
    },
    fx.adminToken,
  );
  assert.equal(diagA.status, 200);
  assert.equal(diagA.body.shopId, fx.shopA.shopId);

  const crossDiag = await hostedSupportRequest(
    fx.adminEnv,
    'diagnostics',
    {
      shopId: fx.shopB.shopId,
      eventId: crypto.randomUUID(),
      supportToken: startA.body.supportToken,
    },
    fx.adminToken,
  );
  assert.equal(crossDiag.status, 403);

  // 5. Read-only Support ERP data reads ONLY Shop A's catalog & activity
  const visitA = await activeAdminSupportVisit(fx.adminEnv, fx.adminToken);
  assert.equal(visitA?.grant.shopId, fx.shopA.shopId);

  const catA = await readSupportErpData(fx.adminEnv, fx.adminToken, 'catalog');
  assert.equal(catA.status, 200);
  const namesA = (catA.body.data || []).map(p => p.name);
  assert.ok(namesA.includes('Shop A Sanitary Pipe'));
  assert.ok(!namesA.includes('Shop B Teak Chair'));

  const actA = await readSupportErpData(fx.adminEnv, fx.adminToken, 'activity');
  assert.equal(actA.status, 200);
  assert.equal(actA.body.data.shopId, fx.shopA.shopId);
  assert.ok(actA.body.data.items.some(i => i.eventType === 'Support START'));
  assert.ok(actA.body.data.items.some(i => i.eventType === 'Support READ'));

  // Swapped env denies ERP read even with an active grant
  const swappedRead = await readSupportErpData(swappedEnv, fx.adminToken, 'catalog');
  assert.equal(swappedRead.status, 403);

  // 6. End Shop A grant -> immediately revoked & audited as END
  const endA = await hostedSupportRequest(
    fx.adminEnv,
    'end',
    { shopId: fx.shopA.shopId, operationId: opA },
    fx.adminToken,
  );
  assert.equal(endA.status, 200);
  assert.equal(endA.body.status, 'revoked');

  const afterEndRead = await readSupportErpData(fx.adminEnv, fx.adminToken, 'catalog');
  assert.equal(afterEndRead.status, 403);

  // 7. Start a new grant on Shop B -> reads Shop B only without leaking Shop A
  const opB = crypto.randomUUID();
  const startB = await hostedSupportRequest(
    fx.adminEnv,
    'start',
    {
      shopId: fx.shopB.shopId,
      operationId: opB,
      reason: 'Inspecting Shop B inventory setup',
    },
    fx.adminToken,
  );
  assert.equal(startB.status, 201);

  const catB = await readSupportErpData(fx.adminEnv, fx.adminToken, 'catalog');
  assert.equal(catB.status, 200);
  const namesB = (catB.body.data || []).map(p => p.name);
  assert.ok(namesB.includes('Shop B Teak Chair'));
  assert.ok(!namesB.includes('Shop A Sanitary Pipe'));

  // 8. Immutable audit triggers enforced by 0016 migration
  assert.throws(
    () => fx.controlSqlite.prepare('DELETE FROM m03_local_support_events').run(),
    /immutable support audit/,
  );
  assert.throws(
    () => fx.controlSqlite.prepare('DELETE FROM m03_local_support_grants').run(),
    /immutable support grant/,
  );

  // 9. MFA rotation fences active Shop B support session immediately
  fx.controlSqlite.prepare('UPDATE platform_admin_auth SET factor_version = 2 WHERE singleton = 1').run();
  const afterMfa = await readSupportErpData(fx.adminEnv, fx.adminToken, 'catalog');
  assert.equal(afterMfa.status, 403);

  // Confirm audit trail captured START -> READ... -> END for Shop A and START -> READ for Shop B
  const eventsA = fx.controlSqlite
    .prepare('SELECT event_type FROM m03_local_support_events WHERE shop_id = ? ORDER BY rowid')
    .all(fx.shopA.shopId)
    .map(r => r.event_type);
  assert.equal(eventsA[0], 'START');
  assert.ok(eventsA.includes('READ'));
  assert.equal(eventsA.at(-1), 'END');

  const eventsB = fx.controlSqlite
    .prepare('SELECT event_type FROM m03_local_support_events WHERE shop_id = ? ORDER BY rowid')
    .all(fx.shopB.shopId)
    .map(r => r.event_type);
  assert.equal(eventsB[0], 'START');
  assert.ok(eventsB.includes('READ'));
});
