import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import platformControlCenterWorker from '../src/m03-platform-control-center-worker.js';
import multiShopOwnerWorker from '../src/m03-owner-multi-shop-worker.js';
import { loadShopBootstrapSql } from '../scripts/build-admin-control-deploy.mjs';
import { bootstrapPoolShopDatabase } from '../src/provisioning/shop-pool-bootstrap.js';
import { createRealD1Adapter } from './fixtures/m03-owner-real-sqlite-harness.mjs';
import { hashOpaqueSessionToken } from '../src/auth/session-token.js';
import { PLATFORM_SESSION_COOKIE } from '../src/modules/m03-platform-signup-admin-routes.js';

const OWNER_ORIGIN = 'https://owner.example.test';
const ADMIN_ORIGIN = 'https://admin.example.test';
const OWNER_CLIENT_ID = '9876543210-multishop.apps.googleusercontent.com';
const ISSUER = 'https://accounts.google.com';
const KID = 'phase5-google-kid';

const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: 'jwk' }), kid: KID, alg: 'RS256', use: 'sig' };
const b64url = obj => Buffer.from(JSON.stringify(obj)).toString('base64url');

function makeGoogleIdToken({ nonce, sub, email }) {
  const now = Math.floor(Date.now() / 1000);
  const header = b64url({ alg: 'RS256', kid: KID, typ: 'JWT' });
  const payload = b64url({
    iss: ISSUER,
    sub,
    email,
    email_verified: true,
    aud: OWNER_CLIENT_ID,
    nonce,
    iat: now - 5,
    exp: now + 300,
  });
  const sig = sign('RSA-SHA256', Buffer.from(`${header}.${payload}`), privateKey).toString('base64url');
  return `${header}.${payload}.${sig}`;
}

function extractCookie(response, name) {
  const raw = response.headers.get('Set-Cookie') || '';
  const re = new RegExp(`(?:^|,\\s*)(${name}=[^;,\\s]+)`);
  const match = re.exec(raw);
  return match ? match[1] : null;
}

async function openControlDbWithPilotShop(sqlBundle) {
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
  ]) {
    controlSqlite.exec(readFileSync(file, 'utf8'));
  }

  const now = Date.now();
  const adminToken = 'e'.repeat(64);
  const setupHash = '1'.repeat(64);
  const bindingHash = '2'.repeat(64);
  controlSqlite.prepare('INSERT INTO platform_setup_tickets VALUES (?,?,?,?,?,?,NULL)')
    .run(setupHash, 'n'.repeat(43), ISSUER, 'super-admin-p5', now - 10_000, now + 60_000);
  controlSqlite.prepare('INSERT INTO platform_first_superadmin VALUES (1,?,?,?,?)')
    .run(ISSUER, 'super-admin-p5', setupHash, now - 5000);
  controlSqlite.prepare('INSERT INTO platform_admin_auth VALUES (1,1,1)').run();
  controlSqlite.prepare('INSERT INTO platform_login_challenges VALUES (?,?,?)')
    .run(bindingHash, 'c'.repeat(43), now + 60_000);
  controlSqlite.prepare('INSERT INTO platform_login_attempts VALUES (?,?)').run(bindingHash, now - 500);
  controlSqlite.prepare(`
    INSERT INTO platform_admin_sessions(token_hash, binding_hash, singleton, factor_version, otp_step, issued_at_ms, expires_at_ms)
    VALUES (?, ?, 1, 1, 1, ?, ?)
  `).run(await hashOpaqueSessionToken(adminToken), bindingHash, now - 200, now + 3_600_000);

  // Pilot Shop A (already enrolled owner on PLATFORM_PILOT_DB)
  const pilotShopId = crypto.randomUUID();
  const pilotDbId = crypto.randomUUID();
  const pilotMarker = crypto.randomUUID();
  const pilotSqlite = new DatabaseSync(':memory:');
  pilotSqlite.exec('PRAGMA foreign_keys = ON;');
  const pilotDb = createRealD1Adapter(pilotSqlite);
  await bootstrapPoolShopDatabase({
    shopDb: pilotDb,
    shopId: pilotShopId,
    databaseId: pilotDbId,
    databaseMarker: pilotMarker,
    ...sqlBundle,
  });

  const pilotInviteHash = '3'.repeat(64);
  controlSqlite.prepare('INSERT INTO platform_shop_reservations VALUES (?,?,?,?,?)')
    .run(pilotShopId, crypto.randomUUID(), 'Pilot Hardware', 'super-admin-p5', now - 4000);
  controlSqlite.prepare('INSERT INTO platform_shop_bindings VALUES (?,?,?,?,?)')
    .run(pilotShopId, pilotDbId, pilotMarker, 'super-admin-p5', now - 3500);
  controlSqlite.prepare('INSERT INTO platform_owner_gmail_approvals VALUES (?,?,?,?)')
    .run(pilotShopId, 'pilot.owner@gmail.com', 'super-admin-p5', now - 3000);
  controlSqlite.prepare('INSERT INTO platform_owner_invitations VALUES (?,?,?,?,?,?,?)')
    .run(pilotInviteHash, pilotShopId, ISSUER, 'pilot-google-sub-1', 'super-admin-p5', now - 2500, now + 60_000);
  controlSqlite.prepare('INSERT INTO platform_first_shop_owners VALUES (?,?,?,?,?)')
    .run(pilotShopId, pilotInviteHash, ISSUER, 'pilot-google-sub-1', now - 2000);

  // Blank pre-warmed Pool Slot 01 & Pool Slot 02
  const pool01Sqlite = new DatabaseSync(':memory:');
  pool01Sqlite.exec('PRAGMA foreign_keys = ON;');
  const pool01Db = createRealD1Adapter(pool01Sqlite);
  const pool01Id = crypto.randomUUID();

  const pool02Sqlite = new DatabaseSync(':memory:');
  pool02Sqlite.exec('PRAGMA foreign_keys = ON;');
  const pool02Db = createRealD1Adapter(pool02Sqlite);
  const pool02Id = crypto.randomUUID();

  return {
    controlSqlite,
    controlDb: createRealD1Adapter(controlSqlite),
    adminToken,
    pilot: { shopId: pilotShopId, dbId: pilotDbId, marker: pilotMarker, db: pilotDb, sqlite: pilotSqlite },
    pool01: { dbId: pool01Id, db: pool01Db, sqlite: pool01Sqlite },
    pool02: { dbId: pool02Id, db: pool02Db, sqlite: pool02Sqlite },
    close: () => {
      pool02Sqlite.close();
      pool01Sqlite.close();
      pilotSqlite.close();
      controlSqlite.close();
    },
  };
}

test('Phase 5 E2E: Signup -> Approve auto-bootstraps SHOP_POOL_01 & promotes ready -> Google login & ERP routes isolate two shops automatically', async t => {
  const sqlBundle = await loadShopBootstrapSql();
  const fx = await openControlDbWithPilotShop(sqlBundle);
  t.after(() => fx.close());

  t.mock.method(globalThis, 'fetch', async url => {
    if (String(url).includes('googleapis.com/oauth2/v3/certs')) {
      return Response.json({ keys: [jwk] });
    }
    throw new Error('Unexpected fetch: ' + url);
  });

  const adminEnv = {
    CONTROL_DB: fx.controlDb,
    SHOP_POOL_01: fx.pool01.db,
    SHOP_POOL_02: fx.pool02.db,
    SHOP_POOL_INVENTORY: JSON.stringify([
      { binding: 'SHOP_POOL_01', databaseId: fx.pool01.dbId },
      { binding: 'SHOP_POOL_02', databaseId: fx.pool02.dbId },
    ]),
    SHOP_BOOTSTRAP_MIGRATION_SQL: sqlBundle,
    PLATFORM_AUTH_ORIGIN: ADMIN_ORIGIN,
    PLATFORM_AUTH_SCOPE: 'private-platform-auth',
    PLATFORM_CLIENT_ID: '123456-admin.apps.googleusercontent.com',
    PLATFORM_INGRESS: { limit: async () => ({ success: true }) },
    PLATFORM_SIGNUP_APPROVALS_ENABLED: 'true',
    PLATFORM_OWNER_RECOVERY_ENABLED: 'true',
    OWNER_AUTH_ORIGIN: OWNER_ORIGIN,
    D1_PROVISION_MODE: 'pool',
    EMAIL_PROVIDER: 'disabled',
  };

  const ownerEnv = {
    CONTROL_DB: fx.controlDb,
    PLATFORM_PILOT_DB: fx.pilot.db,
    PLATFORM_PILOT_SHOP_ID: fx.pilot.shopId,
    PLATFORM_PILOT_D1_ID: fx.pilot.dbId,
    PLATFORM_PILOT_MARKER: fx.pilot.marker,
    SHOP_POOL_01: fx.pool01.db,
    SHOP_POOL_02: fx.pool02.db,
    OWNER_AUTH_ORIGIN: OWNER_ORIGIN,
    PLATFORM_AUTH_ORIGIN: ADMIN_ORIGIN,
    PLATFORM_OWNER_CLIENT_ID: OWNER_CLIENT_ID,
    OWNER_INGRESS: { limit: async () => ({ success: true }) },
    OWNER_LOGIN_ENABLED: 'true',
    OWNER_GMAIL_SIGNUP_ENABLED: 'true',
    OWNER_PUBLIC_SIGNUP_ENABLED: 'true',
    OWNER_WRITE_GRANTS_ENABLED: 'true',
    OWNER_CATALOG_ENABLED: 'true',
    OWNER_CLEAN_PRODUCTS_ENABLED: 'true',
    OWNER_DASHBOARD_BOOTSTRAP_ENABLED: 'true',
  };

  const adminCookie = `${PLATFORM_SESSION_COOKIE}=${fx.adminToken}`;

  // 1. Public business signup on multi-shop Owner Worker
  const signupRes = await multiShopOwnerWorker.fetch(
    new Request(OWNER_ORIGIN + '/api/owner/signup', {
      method: 'POST',
      headers: { Origin: OWNER_ORIGIN, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        businessName: 'Kathmahal Timber',
        businessCategory: 'Furniture & Timber',
        gmail: 'kathmahal.owner@gmail.com',
        mobile: '01716303647',
      }),
    }),
    ownerEnv,
  );
  assert.equal(signupRes.status, 201);
  const { data: createdSignup } = await signupRes.json();

  // 2. Super Admin clicks Approve & Provision on /control -> auto-bootstraps SHOP_POOL_01 & promotes ready!
  const approveRes = await platformControlCenterWorker.fetch(
    new Request(ADMIN_ORIGIN + '/api/platform/signups/approve', {
      method: 'POST',
      headers: { Cookie: adminCookie, Origin: ADMIN_ORIGIN, 'Content-Type': 'application/json' },
      body: JSON.stringify({ signupId: createdSignup.signupId }),
    }),
    adminEnv,
  );
  assert.equal(approveRes.status, 200);
  const approved = await approveRes.json();
  assert.equal(approved.status, 'approved');
  assert.equal(approved.poolBinding, 'SHOP_POOL_01');
  assert.equal(approved.provisioningStage, 'ready');
  assert.equal(approved.bootstrap.status, 'bootstrapped');

  // Verify SHOP_POOL_01 has immutable shop_identity + shop_owner_write_grant + Control D1 bindings/approvals
  const poolIdentity = fx.pool01.sqlite.prepare('SELECT shop_id, database_id FROM shop_identity WHERE singleton = 1').get();
  assert.equal(poolIdentity.shop_id, approved.shopId);
  assert.equal(poolIdentity.database_id, fx.pool01.dbId);

  // 3. New Shop B Owner signs in with Google (first-time Gmail approval) with ZERO manual variable edits!
  const challengeB = await multiShopOwnerWorker.fetch(
    new Request(OWNER_ORIGIN + '/api/owner/auth/challenge', {
      method: 'POST',
      headers: { Origin: OWNER_ORIGIN },
    }),
    ownerEnv,
  );
  assert.equal(challengeB.status, 200);
  const loginCookieB = extractCookie(challengeB, '__Host-shererp-owner-login');
  assert.ok(loginCookieB);
  const { nonce: nonceB } = await challengeB.json();

  // Unapproved Gmail fails closed (401) without creating a session
  const badLoginRes = await multiShopOwnerWorker.fetch(
    new Request(OWNER_ORIGIN + '/api/owner/auth/login', {
      method: 'POST',
      headers: { Origin: OWNER_ORIGIN, 'Content-Type': 'application/json', Cookie: loginCookieB },
      body: JSON.stringify({
        credential: makeGoogleIdToken({ nonce: nonceB, sub: 'evil-sub', email: 'unapproved@gmail.com' }),
      }),
    }),
    ownerEnv,
  );
  assert.equal(badLoginRes.status, 401);

  // Issue fresh challenge and sign in as approved Kathmahal owner
  const challengeB2 = await multiShopOwnerWorker.fetch(
    new Request(OWNER_ORIGIN + '/api/owner/auth/challenge', {
      method: 'POST',
      headers: { Origin: OWNER_ORIGIN },
    }),
    ownerEnv,
  );
  const loginCookieB2 = extractCookie(challengeB2, '__Host-shererp-owner-login');
  const { nonce: nonceB2 } = await challengeB2.json();

  const loginBRes = await multiShopOwnerWorker.fetch(
    new Request(OWNER_ORIGIN + '/api/owner/auth/login', {
      method: 'POST',
      headers: { Origin: OWNER_ORIGIN, 'Content-Type': 'application/json', Cookie: loginCookieB2 },
      body: JSON.stringify({
        credential: makeGoogleIdToken({
          nonce: nonceB2,
          sub: 'kathmahal-google-sub-99',
          email: 'kathmahal.owner@gmail.com',
        }),
      }),
    }),
    ownerEnv,
  );
  assert.equal(loginBRes.status, 200);
  const sessionCookieB = extractCookie(loginBRes, '__Host-shererp-owner-session');
  assert.ok(sessionCookieB);

  // Challenge replay must fail closed (401)
  const replayRes = await multiShopOwnerWorker.fetch(
    new Request(OWNER_ORIGIN + '/api/owner/auth/login', {
      method: 'POST',
      headers: { Origin: OWNER_ORIGIN, 'Content-Type': 'application/json', Cookie: loginCookieB2 },
      body: JSON.stringify({
        credential: makeGoogleIdToken({
          nonce: nonceB2,
          sub: 'kathmahal-google-sub-99',
          email: 'kathmahal.owner@gmail.com',
        }),
      }),
    }),
    ownerEnv,
  );
  assert.equal(replayRes.status, 401);

  // 4. Returning Pilot Shop A Owner signs in with Google on the SAME Worker concurrently!
  const challengeA = await multiShopOwnerWorker.fetch(
    new Request(OWNER_ORIGIN + '/api/owner/auth/challenge', {
      method: 'POST',
      headers: { Origin: OWNER_ORIGIN },
    }),
    ownerEnv,
  );
  const loginCookieA = extractCookie(challengeA, '__Host-shererp-owner-login');
  const { nonce: nonceA } = await challengeA.json();

  const loginARes = await multiShopOwnerWorker.fetch(
    new Request(OWNER_ORIGIN + '/api/owner/auth/login', {
      method: 'POST',
      headers: { Origin: OWNER_ORIGIN, 'Content-Type': 'application/json', Cookie: loginCookieA },
      body: JSON.stringify({
        credential: makeGoogleIdToken({
          nonce: nonceA,
          sub: 'pilot-google-sub-1',
          email: 'pilot.owner@gmail.com',
        }),
      }),
    }),
    ownerEnv,
  );
  assert.equal(loginARes.status, 200);
  const sessionCookieA = extractCookie(loginARes, '__Host-shererp-owner-session');
  assert.ok(sessionCookieA);

  // 5. Verify both sessions resolve to their OWN distinct shopId & isolated D1 writes!
  const sessARes = await multiShopOwnerWorker.fetch(
    new Request(OWNER_ORIGIN + '/api/owner/auth/session', { headers: { Cookie: sessionCookieA } }),
    ownerEnv,
  );
  assert.equal(sessARes.status, 200);
  assert.equal((await sessARes.json()).shopId, fx.pilot.shopId);

  const sessBRes = await multiShopOwnerWorker.fetch(
    new Request(OWNER_ORIGIN + '/api/owner/auth/session', { headers: { Cookie: sessionCookieB } }),
    ownerEnv,
  );
  assert.equal(sessBRes.status, 200);
  assert.equal((await sessBRes.json()).shopId, approved.shopId);

  // Shop B creates a product -> lands ONLY in SHOP_POOL_01 (0 rows in PLATFORM_PILOT_DB)
  const createProdB = await multiShopOwnerWorker.fetch(
    new Request(OWNER_ORIGIN + '/api/owner/products', {
      method: 'POST',
      headers: { Origin: OWNER_ORIGIN, 'Content-Type': 'application/json', Cookie: sessionCookieB },
      body: JSON.stringify({
        operationId: crypto.randomUUID(),
        name: 'Teak Wood Plank',
        unit: 'cft',
        category: 'Timber',
        brand: '',
        purchasePrice: '1200.00',
        sellingPrice: '1500.00',
        stock: '0',
        minStock: '0',
        barcode: '',
        productType: 'Standard',
        components: [],
      }),
    }),
    ownerEnv,
  );
  assert.equal(createProdB.status, 201);
  assert.equal(fx.pool01.sqlite.prepare('SELECT COUNT(*) AS n FROM products').get().n, 1);
  assert.equal(fx.pilot.sqlite.prepare('SELECT COUNT(*) AS n FROM products').get().n, 0);

  // 6. Test 1-click Sync / Init DB route (POST /api/platform/shops/bootstrap-pool-db) on an already-ready shop with blank DB
  const repairShopId = crypto.randomUUID();
  const repairMarker = crypto.randomUUID();
  fx.controlSqlite.prepare('INSERT INTO platform_shop_reservations VALUES (?,?,?,?,?)')
    .run(repairShopId, crypto.randomUUID(), 'Pre-Approved Blank Pool Shop', 'super-admin-p5', Date.now());
  fx.controlSqlite.prepare(`
    INSERT INTO platform_shop_provisioning(shop_id, owner_email, database_marker, stage, database_id, binding_key, allocation_evidence)
    VALUES (?, 'repair.owner@gmail.com', ?, 'allocated', ?, 'SHOP_POOL_02', 'prewarmed-pool-claim')
  `).run(repairShopId, repairMarker, fx.pool02.dbId);

  const syncRes = await platformControlCenterWorker.fetch(
    new Request(ADMIN_ORIGIN + '/api/platform/shops/bootstrap-pool-db', {
      method: 'POST',
      headers: { Cookie: adminCookie, Origin: ADMIN_ORIGIN, 'Content-Type': 'application/json' },
      body: JSON.stringify({ shopId: repairShopId }),
    }),
    adminEnv,
  );
  assert.equal(syncRes.status, 200);
  const syncJson = await syncRes.json();
  assert.equal(syncJson.status, 'ready');
  assert.equal(syncJson.poolBinding, 'SHOP_POOL_02');
  assert.equal(syncJson.bootstrap.status, 'bootstrapped');
  assert.equal(fx.pool02.sqlite.prepare('SELECT shop_id FROM shop_identity WHERE singleton = 1').get().shop_id, repairShopId);

  // Re-running Sync / Init DB is idempotent
  const syncAgain = await platformControlCenterWorker.fetch(
    new Request(ADMIN_ORIGIN + '/api/platform/shops/bootstrap-pool-db', {
      method: 'POST',
      headers: { Cookie: adminCookie, Origin: ADMIN_ORIGIN, 'Content-Type': 'application/json' },
      body: JSON.stringify({ shopId: repairShopId }),
    }),
    adminEnv,
  );
  assert.equal(syncAgain.status, 200);
  assert.equal((await syncAgain.json()).bootstrap.status, 'already-initialized');
});
