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
const OWNER_CLIENT_ID = '9876543210-p0f-e2e.apps.googleusercontent.com';
const ISSUER = 'https://accounts.google.com';
const KID = 'p0f-two-shop-google-kid';

const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: 'jwk' }), kid: KID, alg: 'RS256', use: 'sig' };
const b64url = obj => Buffer.from(JSON.stringify(obj)).toString('base64url');

function dhakaTodayIso() {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Dhaka',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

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

async function openMultiShopFixture(sqlBundle) {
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
  ]) {
    controlSqlite.exec(readFileSync(file, 'utf8'));
  }

  const now = Date.now();
  const adminToken = 'a'.repeat(64);
  const setupHash = '1'.repeat(64);
  const bindingHash = '2'.repeat(64);
  controlSqlite.prepare('INSERT INTO platform_setup_tickets VALUES (?,?,?,?,?,?,NULL)')
    .run(setupHash, 'n'.repeat(43), ISSUER, 'super-admin-p0f', now - 10_000, now + 60_000);
  controlSqlite.prepare('INSERT INTO platform_first_superadmin VALUES (1,?,?,?,?)')
    .run(ISSUER, 'super-admin-p0f', setupHash, now - 5000);
  controlSqlite.prepare('INSERT INTO platform_admin_auth VALUES (1,1,1)').run();
  controlSqlite.prepare('INSERT INTO platform_login_challenges VALUES (?,?,?)')
    .run(bindingHash, 'c'.repeat(43), now + 60_000);
  controlSqlite.prepare('INSERT INTO platform_login_attempts VALUES (?,?)').run(bindingHash, now - 500);
  controlSqlite.prepare(`
    INSERT INTO platform_admin_sessions(token_hash, binding_hash, singleton, factor_version, otp_step, issued_at_ms, expires_at_ms)
    VALUES (?, ?, 1, 1, 1, ?, ?)
  `).run(await hashOpaqueSessionToken(adminToken), bindingHash, now - 200, now + 3_600_000);

  // Existing Pilot Shop DB (keeps multi-shop worker pilot binding valid, stays unused)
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

  // Two blank pre-warmed Pool D1 slots for Shop A & Shop B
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

async function ownerJson(ownerEnv, cookie, method, path, body) {
  const headers = { Cookie: cookie };
  if (method === 'POST') {
    headers.Origin = OWNER_ORIGIN;
    headers['Content-Type'] = 'application/json';
  }
  const res = await multiShopOwnerWorker.fetch(
    new Request(OWNER_ORIGIN + path, {
      method,
      headers,
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    }),
    ownerEnv,
  );
  const json = await res.json().catch(() => null);
  return { status: res.status, json, res };
}

async function googleSignInOwner(ownerEnv, { sub, email }) {
  const challengeRes = await multiShopOwnerWorker.fetch(
    new Request(OWNER_ORIGIN + '/api/owner/auth/challenge', {
      method: 'POST',
      headers: { Origin: OWNER_ORIGIN },
    }),
    ownerEnv,
  );
  assert.equal(challengeRes.status, 200);
  const loginCookie = extractCookie(challengeRes, '__Host-shererp-owner-login');
  assert.ok(loginCookie);
  const { nonce } = await challengeRes.json();

  const loginRes = await multiShopOwnerWorker.fetch(
    new Request(OWNER_ORIGIN + '/api/owner/auth/login', {
      method: 'POST',
      headers: { Origin: OWNER_ORIGIN, 'Content-Type': 'application/json', Cookie: loginCookie },
      body: JSON.stringify({
        credential: makeGoogleIdToken({ nonce, sub, email }),
      }),
    }),
    ownerEnv,
  );
  assert.equal(loginRes.status, 200, `Google login failed for ${email}`);
  const sessionCookie = extractCookie(loginRes, '__Host-shererp-owner-session');
  assert.ok(sessionCookie);
  return sessionCookie;
}

test('Issue #690 P0-F: Two freshly provisioned shops run full operational ERP lifecycle with strict cross-shop isolation and logout/relogin persistence', async t => {
  const sqlBundle = await loadShopBootstrapSql();
  const fx = await openMultiShopFixture(sqlBundle);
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
    OWNER_CUSTOMERS_ENABLED: 'true',
    OWNER_PARTIES_ENABLED: 'true',
    OWNER_DASHBOARD_BOOTSTRAP_ENABLED: 'true',
    OWNER_MVP_PURCHASE_ENABLED: 'true',
    OWNER_MVP_POS_CASH_ENABLED: 'true',
    OWNER_MVP_CASH_RETURN_ENABLED: 'true',
    OWNER_MVP_SUPPLIER_CASH_PAY_ENABLED: 'true',
    OWNER_FULL_TRANSACTIONS_V2_ENABLED: 'true',
    OWNER_BANK_ENABLED: 'true',
    OWNER_PARTY_COUNTER_ENABLED: 'true',
    OWNER_ANALYTICS_ENABLED: 'true',
    OWNER_SETTINGS_ENABLED: 'true',
  };

  const adminCookie = `${PLATFORM_SESSION_COOKIE}=${fx.adminToken}`;
  const todayIso = dhakaTodayIso();

  // 1. Provision Shop A (SHOP_POOL_01) and Shop B (SHOP_POOL_02) via public signup + Super Admin approval
  const provisionShop = async ({ businessName, businessCategory, gmail, mobile, expectedPool }) => {
    const signupRes = await multiShopOwnerWorker.fetch(
      new Request(OWNER_ORIGIN + '/api/owner/signup', {
        method: 'POST',
        headers: { Origin: OWNER_ORIGIN, 'Content-Type': 'application/json' },
        body: JSON.stringify({ businessName, businessCategory, gmail, mobile }),
      }),
      ownerEnv,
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
    assert.equal(approved.status, 'approved');
    assert.equal(approved.poolBinding, expectedPool);
    assert.equal(approved.provisioningStage, 'ready');
    assert.equal(approved.bootstrap.status, 'bootstrapped');
    return approved;
  };

  const shopA = await provisionShop({
    businessName: 'Shermohammad Sanitary',
    businessCategory: 'Tiles & Ceramics',
    gmail: 'shop.a.owner@gmail.com',
    mobile: '01711000001',
    expectedPool: 'SHOP_POOL_01',
  });
  const shopB = await provisionShop({
    businessName: 'Kathmahal Furniture',
    businessCategory: 'Furniture & Timber',
    gmail: 'shop.b.owner@gmail.com',
    mobile: '01711000002',
    expectedPool: 'SHOP_POOL_02',
  });
  assert.notEqual(shopA.shopId, shopB.shopId);

  // 2. Both Owners sign in with Google on the SAME multi-shop Worker
  let cookieA = await googleSignInOwner(ownerEnv, { sub: 'google-sub-shop-a', email: 'shop.a.owner@gmail.com' });
  const cookieB = await googleSignInOwner(ownerEnv, { sub: 'google-sub-shop-b', email: 'shop.b.owner@gmail.com' });

  const sessA = await ownerJson(ownerEnv, cookieA, 'GET', '/api/owner/auth/session');
  const sessB = await ownerJson(ownerEnv, cookieB, 'GET', '/api/owner/auth/session');
  assert.equal(sessA.status, 200);
  assert.equal(sessB.status, 200);
  assert.equal(sessA.json.shopId, shopA.shopId);
  assert.equal(sessB.json.shopId, shopB.shopId);

  // 3. Shop A: Products, Supplier, Customer, Bank Account, and Cash Session Start
  const prodA1 = await ownerJson(ownerEnv, cookieA, 'POST', '/api/owner/catalog', {
    operationId: crypto.randomUUID(),
    name: 'UPVC Pipe 4in',
    unit: 'pcs',
    category: 'Pipes',
    brand: 'RFL',
    purchasePrice: '200.00',
    sellingPrice: '260.00',
    stock: '0',
    minStock: '5',
    barcode: '',
    productType: 'Standard',
    components: [],
  });
  assert.equal(prodA1.status, 201);
  const prodA1Id = prodA1.json.data.id;

  const prodA2 = await ownerJson(ownerEnv, cookieA, 'POST', '/api/owner/catalog', {
    operationId: crypto.randomUUID(),
    name: 'Brass Bib Cock',
    unit: 'pcs',
    category: 'Fittings',
    brand: 'Sharif',
    purchasePrice: '100.00',
    sellingPrice: '150.00',
    stock: '0',
    minStock: '5',
    barcode: '',
    productType: 'Standard',
    components: [],
  });
  assert.equal(prodA2.status, 201);
  const prodA2Id = prodA2.json.data.id;

  const supA = await ownerJson(ownerEnv, cookieA, 'POST', '/api/owner/suppliers', {
    operationId: crypto.randomUUID(),
    name: 'Padma Sanitary Supply',
    phone: '01722000001',
    address: 'Nawabpur, Dhaka',
    notes: 'Primary supplier',
  });
  assert.equal(supA.status, 201);
  const supAId = supA.json.data.id;

  const cusA = await ownerJson(ownerEnv, cookieA, 'POST', '/api/owner/customers', {
    operationId: crypto.randomUUID(),
    name: 'Rahim Builders',
    phone: '01833000001',
    fatherName: '',
    relationType: 'Father',
    address: 'Bogura',
    notes: '',
    openingBalance: '0',
  });
  assert.equal(cusA.status, 201);
  const cusAId = cusA.json.data.id;

  const bankA = await ownerJson(ownerEnv, cookieA, 'POST', '/api/owner/bank/accounts', {
    accountName: 'DBBL Shop A',
    bankName: 'DBBL',
    accountType: 'Bank',
    openingBalance: '20000',
  });
  assert.equal(bankA.status, 201);
  const bankAId = bankA.json.data.id;

  const cashStartA = await ownerJson(ownerEnv, cookieA, 'POST', '/api/owner/cash-session/start', {
    operationId: crypto.randomUUID(),
    openingCash: '0',
    notes: 'Shop A Day 1',
  });
  assert.equal(cashStartA.status, 201);

  // 4. Shop A: Multi-item V2 Purchase (Bank 1500 + Credit Due 1000 = 2500) + idempotent replay
  const purOpA = crypto.randomUUID();
  const purPayloadA = {
    operationId: purOpA,
    supplierId: supAId,
    supplierName: 'Padma Sanitary Supply',
    supplierBillRef: 'PSS-101',
    discount: 0,
    paid: 1500,
    payments: [{ method: 'Bank', bankAccountId: bankAId, amount: 1500 }],
    items: [
      { productId: prodA1Id, name: 'UPVC Pipe 4in', qty: 10, unit: 'pcs', unitCost: 200, sellingPrice: 260 },
      { productId: prodA2Id, name: 'Brass Bib Cock', qty: 5, unit: 'pcs', unitCost: 100, sellingPrice: 150 },
    ],
  };
  const purA = await ownerJson(ownerEnv, cookieA, 'POST', '/api/owner/v2/purchases', purPayloadA);
  assert.equal(purA.status, 201);
  assert.equal(purA.json.data.total, 2500);
  assert.equal(purA.json.data.due, 1000);

  const purReplayA = await ownerJson(ownerEnv, cookieA, 'POST', '/api/owner/v2/purchases', purPayloadA);
  assert.equal(purReplayA.status, 200);
  assert.equal(purReplayA.json.data.status, 'replayed');
  assert.equal(purReplayA.json.data.purchaseId, purA.json.data.purchaseId);

  // Verify FIFO stock & Bank balance in Shop A D1, and zero rows in Shop B D1
  assert.equal(
    fx.pool01.sqlite.prepare('SELECT quantity_micro FROM owner_mvp_product_stock WHERE product_id=?').get(prodA1Id).quantity_micro,
    10_000_000,
  );
  assert.equal(
    fx.pool01.sqlite.prepare('SELECT current_balance_paisa FROM owner_bank_accounts WHERE account_id=?').get(bankAId).current_balance_paisa,
    1_850_000,
  );
  assert.equal(fx.pool02.sqlite.prepare('SELECT COUNT(*) AS n FROM products').get().n, 0);
  assert.equal(fx.pool02.sqlite.prepare('SELECT COUNT(*) AS n FROM owner_v2_purchases').get().n, 0);

  // 5. Shop A: Multi-item V2 POS Sale (subtotal 1600, discount 100, total 1500, paid Cash 500 + Bank 400, due 600) + replay
  const saleOpA = crypto.randomUUID();
  const salePayloadA = {
    operationId: saleOpA,
    customerId: cusAId,
    customerName: 'Rahim Builders',
    customerPhone: '01833000001',
    discount: 100,
    paid: 900,
    payments: [
      { method: 'Cash', amount: 500 },
      { method: 'Bank', bankAccountId: bankAId, amount: 400 },
    ],
    items: [
      { productId: prodA1Id, name: 'UPVC Pipe 4in', qty: 5, unit: 'pcs', rate: 260 },
      { productId: prodA2Id, name: 'Brass Bib Cock', qty: 2, unit: 'pcs', rate: 150 },
    ],
  };
  const saleA = await ownerJson(ownerEnv, cookieA, 'POST', '/api/owner/v2/sales', salePayloadA);
  assert.equal(saleA.status, 201);
  assert.equal(saleA.json.data.total, 1500);
  assert.equal(saleA.json.data.due, 600);
  assert.equal(saleA.json.data.cogs, 5 * 200 + 2 * 100); // 1200

  const saleReplayA = await ownerJson(ownerEnv, cookieA, 'POST', '/api/owner/v2/sales', salePayloadA);
  assert.equal(saleReplayA.status, 200);
  assert.equal(saleReplayA.json.data.status, 'replayed');

  // 6. Shop A: Receive partial Customer Due in Cash (300 Tk) -> Customer Due drops 600 -> 300, Cash drawer rises 500 -> 800
  const cusPayA = await ownerJson(ownerEnv, cookieA, 'POST', '/api/owner/customers/receive-payment', {
    customerId: cusAId,
    amount: '300',
    method: 'Cash',
    payDate: todayIso,
    note: 'Partial due collection',
  });
  assert.equal(cusPayA.status, 201);

  const cusDetailA = await ownerJson(ownerEnv, cookieA, 'GET', `/api/owner/customers/${cusAId}`);
  assert.equal(cusDetailA.status, 200);
  assert.equal(cusDetailA.json.data.customer['Current Due'], 300);

  // 7. Shop A: Settle Supplier Due (300 Cash + 650 Bank + 50 discount = 1000 cleared)
  const supPayA = await ownerJson(ownerEnv, cookieA, 'POST', '/api/owner/v2/supplier-payments', {
    operationId: crypto.randomUUID(),
    supplierId: supAId,
    amount: 950,
    discount: 50,
    reference: 'PSS-101',
    payments: [
      { method: 'Cash', amount: 300 },
      { method: 'Bank', bankAccountId: bankAId, amount: 650 },
    ],
  });
  assert.equal(supPayA.status, 201);
  assert.equal(
    fx.pool01.sqlite.prepare('SELECT current_due_paisa FROM owner_supplier_master WHERE supplier_id=?').get(supAId).current_due_paisa,
    0,
  );

  // 8. Shop A: Second Sale + Void/Return reversal -> verifies FIFO stock restoration & Customer due reversal
  const saleToVoidA = await ownerJson(ownerEnv, cookieA, 'POST', '/api/owner/v2/sales', {
    operationId: crypto.randomUUID(),
    customerId: cusAId,
    customerName: 'Rahim Builders',
    customerPhone: '01833000001',
    paid: 0,
    items: [{ productId: prodA1Id, name: 'UPVC Pipe 4in', qty: 2, unit: 'pcs', rate: 260 }],
  });
  assert.equal(saleToVoidA.status, 201);
  assert.equal(
    fx.pool01.sqlite.prepare('SELECT quantity_micro FROM owner_mvp_product_stock WHERE product_id=?').get(prodA1Id).quantity_micro,
    3_000_000,
  );

  const voidedA = await ownerJson(ownerEnv, cookieA, 'POST', '/api/owner/v2/sales/void', {
    invoiceId: saleToVoidA.json.data.invoiceId,
    reason: 'Returned at counter',
  });
  assert.equal(voidedA.status, 200);
  assert.equal(voidedA.json.data.voided, true);
  assert.equal(
    fx.pool01.sqlite.prepare('SELECT quantity_micro FROM owner_mvp_product_stock WHERE product_id=?').get(prodA1Id).quantity_micro,
    5_000_000,
  );

  // 9. Shop B: Independent clean lifecycle on SHOP_POOL_02
  const prodB1 = await ownerJson(ownerEnv, cookieB, 'POST', '/api/owner/catalog', {
    operationId: crypto.randomUUID(),
    name: 'Teak Dining Chair',
    unit: 'pcs',
    category: 'Furniture',
    brand: 'Kathmahal',
    purchasePrice: '3000.00',
    sellingPrice: '4500.00',
    stock: '0',
    minStock: '2',
    barcode: '',
    productType: 'Standard',
    components: [],
  });
  assert.equal(prodB1.status, 201);
  const prodB1Id = prodB1.json.data.id;

  const supB = await ownerJson(ownerEnv, cookieB, 'POST', '/api/owner/suppliers', {
    operationId: crypto.randomUUID(),
    name: 'Chittagong Teak Depot',
    phone: '01744000002',
    address: 'Chattogram',
    notes: '',
  });
  assert.equal(supB.status, 201);

  const purB = await ownerJson(ownerEnv, cookieB, 'POST', '/api/owner/v2/purchases', {
    operationId: crypto.randomUUID(),
    supplierId: supB.json.data.id,
    supplierName: 'Chittagong Teak Depot',
    paid: 0,
    items: [{ productId: prodB1Id, name: 'Teak Dining Chair', qty: 4, unit: 'pcs', unitCost: 3000, sellingPrice: 4500 }],
  });
  assert.equal(purB.status, 201);

  const saleB = await ownerJson(ownerEnv, cookieB, 'POST', '/api/owner/v2/sales', {
    operationId: crypto.randomUUID(),
    customerName: 'Walk-in Buyer B',
    paid: 4500,
    items: [{ productId: prodB1Id, name: 'Teak Dining Chair', qty: 1, unit: 'pcs', rate: 4500 }],
  });
  assert.equal(saleB.status, 201);

  // 10. Reports, Daybook & Parties verification across both shops (zero cross-shop leakage)
  const [dashA, stockA, salesRepA, purRepA, profitA, bsA, daybookA, partiesA] = await Promise.all([
    ownerJson(ownerEnv, cookieA, 'GET', '/api/owner/dashboard'),
    ownerJson(ownerEnv, cookieA, 'GET', '/api/owner/reports/stock'),
    ownerJson(ownerEnv, cookieA, 'POST', '/api/owner/reports/sales', {}),
    ownerJson(ownerEnv, cookieA, 'POST', '/api/owner/reports/purchase', {}),
    ownerJson(ownerEnv, cookieA, 'POST', '/api/owner/reports/profit', {}),
    ownerJson(ownerEnv, cookieA, 'POST', '/api/owner/reports/balance-sheet', {}),
    ownerJson(ownerEnv, cookieA, 'POST', '/api/owner/daybook/transactions', {}),
    ownerJson(ownerEnv, cookieA, 'GET', '/api/owner/parties'),
  ]);
  for (const [label, r] of [
    ['dashA', dashA],
    ['stockA', stockA],
    ['salesRepA', salesRepA],
    ['purRepA', purRepA],
    ['profitA', profitA],
    ['bsA', bsA],
    ['daybookA', daybookA],
    ['partiesA', partiesA],
  ]) {
    assert.equal(r.status, 200, `${label} should return 200`);
    assert.equal(r.json.success, true, `${label} should succeed`);
  }

  const catalogA = await ownerJson(ownerEnv, cookieA, 'GET', '/api/owner/catalog');
  const catalogB = await ownerJson(ownerEnv, cookieB, 'GET', '/api/owner/catalog');
  assert.equal(catalogA.status, 200);
  assert.equal(catalogB.status, 200);
  assert.equal(catalogA.json.data.some(p => p.name === 'UPVC Pipe 4in'), true);
  assert.equal(catalogA.json.data.some(p => p.name === 'Teak Dining Chair'), false);
  assert.equal(catalogB.json.data.some(p => p.name === 'Teak Dining Chair'), true);
  assert.equal(catalogB.json.data.some(p => p.name === 'UPVC Pipe 4in'), false);

  const salesListA = await ownerJson(ownerEnv, cookieA, 'GET', '/api/owner/v2/sales');
  const salesListB = await ownerJson(ownerEnv, cookieB, 'GET', '/api/owner/v2/sales');
  assert.equal(salesListA.status, 200);
  assert.equal(salesListB.status, 200);
  assert.equal(salesListA.json.data.sales.some(s => s.invoiceId === saleB.json.data.invoiceId), false);
  assert.equal(salesListB.json.data.sales.some(s => s.invoiceId === saleA.json.data.invoiceId), false);

  // 11. Cross-shop tamper, forged cookie, logout, and re-login continuity
  const crossVoid = await ownerJson(ownerEnv, cookieB, 'POST', '/api/owner/v2/sales/void', {
    invoiceId: saleA.json.data.invoiceId,
    reason: 'Cross-shop attack',
  });
  assert.equal(crossVoid.status, 404);

  const crossCustomer = await ownerJson(ownerEnv, cookieB, 'GET', `/api/owner/customers/${cusAId}`);
  assert.equal(crossCustomer.status, 404);

  const forgedRes = await ownerJson(
    ownerEnv,
    `__Host-shererp-owner-session=${'f'.repeat(64)}`,
    'GET',
    '/api/owner/v2/sales',
  );
  assert.equal(forgedRes.status, 401);

  // Logout Shop A -> immediately denied, while Shop B stays active
  const logoutA = await ownerJson(ownerEnv, cookieA, 'POST', '/api/owner/auth/logout');
  assert.equal(logoutA.status, 200);

  const afterLogoutA = await ownerJson(ownerEnv, cookieA, 'GET', '/api/owner/catalog');
  assert.equal(afterLogoutA.status, 401);

  const stillActiveB = await ownerJson(ownerEnv, cookieB, 'GET', '/api/owner/catalog');
  assert.equal(stillActiveB.status, 200);

  // Shop A re-authenticates -> all persisted products, sales & customer due remain intact
  cookieA = await googleSignInOwner(ownerEnv, { sub: 'google-sub-shop-a', email: 'shop.a.owner@gmail.com' });
  const reloginCusA = await ownerJson(ownerEnv, cookieA, 'GET', `/api/owner/customers/${cusAId}`);
  assert.equal(reloginCusA.status, 200);
  assert.equal(reloginCusA.json.data.customer['Current Due'], 300);

  assert.equal(fx.pool01.sqlite.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
  assert.equal(fx.pool02.sqlite.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
});
