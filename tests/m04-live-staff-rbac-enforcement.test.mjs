import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import multiShopOwnerWorker from '../src/m03-owner-multi-shop-worker.js';
import { loadShopBootstrapSql } from '../scripts/build-admin-control-deploy.mjs';
import { bootstrapPoolShopDatabase } from '../src/provisioning/shop-pool-bootstrap.js';
import { createRealD1Adapter } from './fixtures/m03-owner-real-sqlite-harness.mjs';
import { publishOwnerWriteGrant } from '../src/db/shop-owner-write-grant.js';
import { addOwnerRole } from '../src/db/m03-owner-staff-vendors.js';
import { createOwnerProduct } from '../src/db/m03-owner-product-create.js';
import { createOwnerSupplier } from '../src/db/m03-owner-supplier-create.js';
import { issueOwnerStaffInvite } from '../src/auth/m04-owner-staff-browser-auth.js';
import {
  evaluateStaffRouteAccess,
  hasStaffModulePermission,
  resolveStaffRouteRequirement,
  STAFF_SESSION_COOKIE,
  STAFF_SHOP_COOKIE,
} from '../src/auth/m04-staff-rbac-policy.js';

const OWNER_ORIGIN = 'https://owner.example.test';
const ADMIN_ORIGIN = 'https://admin.example.test';
const OWNER_CLIENT_ID = ['9876543210-staffrbac', 'apps', 'googleusercontent', 'com'].join('.');

function extractCookie(response, name) {
  const raw = response.headers.get('Set-Cookie') || '';
  const re = new RegExp(`(?:^|,\\s*)(${name}=[^;,\\s]+)`);
  const match = re.exec(raw);
  return match ? match[1] : null;
}

test('Staff RBAC policy: Owner-only & unknown routes fail closed; Cashier/Manager/Admin permissions enforced accurately', () => {
  const adminStaff = {
    authenticated: true,
    role: 'Administrator',
    permissions: { all: true },
  };
  const cashier = {
    authenticated: true,
    role: 'Cashier',
    permissions: {
      pos: { view: true, add: true, edit: false, delete: 'disabled' },
      products: { view: true, add: false, edit: false, delete: 'disabled' },
    },
  };
  const manager = {
    authenticated: true,
    role: 'Manager',
    permissions: {
      pos: { view: true, add: true, edit: true, delete: 'disabled' },
      sales: { view: true, add: true, edit: true, delete: 'disabled' },
      purchases: { view: true, add: true, edit: true, delete: 'disabled' },
      audit: { view: true, add: false, edit: false, delete: 'disabled' },
    },
  };

  // Owner-only & unknown routes are ALWAYS denied — even for Administrator staff
  for (const [method, path] of [
    ['GET', '/api/owner/auth/session'],
    ['POST', '/api/owner/users/invite'],
    ['POST', '/api/owner/users/reissue-invite'],
    ['POST', '/api/owner/trusted-device/register'],
    ['POST', '/api/owner/quick-login'],
    ['GET', '/api/owner/support/audit'],
    ['POST', '/api/owner/delete-engine/delete'],
    ['GET', '/api/owner/unknown-future-endpoint'],
  ]) {
    const req = resolveStaffRouteRequirement(method, path);
    assert.equal(req.ownerOnly, true, `${method} ${path} must be ownerOnly`);
    const verdict = evaluateStaffRouteAccess(method, path, adminStaff);
    assert.equal(verdict.allowed, false, `${method} ${path} must deny Administrator staff`);
    assert.equal(verdict.reason, 'owner-only');
  }

  // Cashier permissions
  assert.equal(evaluateStaffRouteAccess('GET', '/api/owner/catalog', cashier).allowed, true);
  assert.equal(evaluateStaffRouteAccess('GET', '/api/owner/v2/sales', cashier).allowed, true);
  assert.equal(evaluateStaffRouteAccess('POST', '/api/owner/v2/sales', cashier).allowed, true);
  assert.equal(evaluateStaffRouteAccess('POST', '/api/owner/v2/sales/void', cashier).allowed, false);
  assert.equal(evaluateStaffRouteAccess('POST', '/api/owner/v2/purchases', cashier).allowed, false);
  assert.equal(evaluateStaffRouteAccess('GET', '/api/owner/audit/ledger', cashier).allowed, false);
  assert.equal(evaluateStaffRouteAccess('GET', '/api/owner/settings', cashier).allowed, false);

  // Manager permissions
  assert.equal(evaluateStaffRouteAccess('POST', '/api/owner/v2/sales/void', manager).allowed, true);
  assert.equal(evaluateStaffRouteAccess('POST', '/api/owner/v2/purchases', manager).allowed, true);
  assert.equal(evaluateStaffRouteAccess('GET', '/api/owner/audit/ledger', manager).allowed, true);
  assert.equal(evaluateStaffRouteAccess('GET', '/api/owner/settings', manager).allowed, false);

  // Unauthenticated session fails closed
  assert.equal(hasStaffModulePermission({ authenticated: false, role: 'Administrator', permissions: { all: true } }, 'pos', 'view'), false);
});

async function setupTwoShopRbacFixture() {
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
  ]) {
    controlSqlite.exec(readFileSync(file, 'utf8'));
  }

  const now = Date.now();
  const setupShop = async (displayName, bindingKey) => {
    const shopId = crypto.randomUUID();
    const dbId = crypto.randomUUID();
    const marker = crypto.randomUUID();
    const sqlite = new DatabaseSync(':memory:');
    sqlite.exec('PRAGMA foreign_keys = ON;');
    const db = createRealD1Adapter(sqlite);
    await bootstrapPoolShopDatabase({
      shopDb: db,
      shopId,
      databaseId: dbId,
      databaseMarker: marker,
      ...sqlBundle,
    });
    const scope = { shopId, databaseId: dbId, databaseMarker: marker, shopDb: db };
    const ownerToken = crypto.randomUUID().replace(/-/g, '') + crypto.randomUUID().replace(/-/g, '');
    await publishOwnerWriteGrant(db, scope, ownerToken, 1, now + 3_600_000);

    controlSqlite.prepare('INSERT INTO platform_shop_reservations VALUES (?,?,?,?,?)')
      .run(shopId, crypto.randomUUID(), displayName, 'admin-sub', now - 2000);
    controlSqlite.prepare('INSERT INTO platform_shop_bindings VALUES (?,?,?,?,?)')
      .run(shopId, dbId, marker, 'admin-sub', now - 1500);
    if (bindingKey) {
      controlSqlite.prepare(`
        INSERT INTO platform_shop_provisioning(shop_id, owner_email, database_marker, stage, database_id, binding_key, allocation_evidence)
        VALUES (?, ?, ?, 'ready', ?, ?, 'prewarmed-pool-claim')
      `).run(shopId, `${bindingKey.toLowerCase()}@gmail.com`, marker, dbId, bindingKey);
    }
    return { shopId, dbId, marker, db, sqlite, scope, ownerToken };
  };

  const shopA = await setupShop('Pilot Shop A', null);
  const shopB = await setupShop('Pool Shop B', 'SHOP_POOL_01');

  // Seed distinct products & supplier in Shop B only
  const prodB = await createOwnerProduct(shopB.scope, {
    token: shopB.ownerToken,
    ownerSubject: 'owner-b',
    input: {
      operationId: crypto.randomUUID(),
      name: 'Shop B Plywood 18mm',
      unit: 'Sheet',
      category: 'Timber',
      brand: '',
      purchasePrice: '1200',
      sellingPrice: '1500',
      stock: '0',
      minStock: '5',
      barcode: '',
      productType: 'Standard',
      components: [],
    },
  });
  assert.equal(prodB.status, 'created');
  shopB.sqlite.prepare("INSERT INTO owner_mvp_product_stock(product_id, quantity_micro) VALUES (?, 10000000)").run(prodB.id);

  const supB = await createOwnerSupplier(shopB.scope, {
    token: shopB.ownerToken,
    ownerSubject: 'owner-b',
    input: {
      operationId: crypto.randomUUID(),
      name: 'Shop B Timber Mill',
      phone: '01711112222',
      address: 'Dhaka',
      notes: '',
    },
  });
  assert.equal(supB.status, 'created');

  // Seed Cashier & Manager roles in Shop B
  assert.equal((await addOwnerRole(shopB.scope, {
    token: shopB.ownerToken,
    payload: {
      name: 'Cashier',
      permissions: {
        pos: { view: true, add: true, edit: false, delete: 'disabled' },
        products: { view: true, add: false, edit: false, delete: 'disabled' },
      },
    },
  })).status, 'created');

  assert.equal((await addOwnerRole(shopB.scope, {
    token: shopB.ownerToken,
    payload: {
      name: 'Manager',
      permissions: {
        pos: { view: true, add: true, edit: true, delete: 'disabled' },
        sales: { view: true, add: true, edit: true, delete: 'disabled' },
        purchases: { view: true, add: true, edit: true, delete: 'disabled' },
        products: { view: true, add: true, edit: true, delete: 'disabled' },
        audit: { view: true, add: false, edit: false, delete: 'disabled' },
      },
    },
  })).status, 'created');

  const cashierInvite = await issueOwnerStaffInvite(shopB.scope, {
    token: shopB.ownerToken,
    ownerSubject: 'owner-b',
    payload: { fullName: 'Anis Cashier', mobile: '01720000001', roleName: 'Cashier' },
  });
  assert.equal(cashierInvite.status, 'created');

  const managerInvite = await issueOwnerStaffInvite(shopB.scope, {
    token: shopB.ownerToken,
    ownerSubject: 'owner-b',
    payload: { fullName: 'Karim Manager', mobile: '01720000002', roleName: 'Manager' },
  });
  assert.equal(managerInvite.status, 'created');

  return {
    controlDb: createRealD1Adapter(controlSqlite),
    shopA,
    shopB,
    prodBId: prodB.id,
    supBId: supB.id,
    cashierInvite,
    managerInvite,
    close: () => {
      shopB.sqlite.close();
      shopA.sqlite.close();
      controlSqlite.close();
    },
  };
}

test('Live Multi-Shop Staff RBAC E2E: Cashier/Manager execute permitted V2 transactions on SHOP_POOL_01, blocked on forbidden/Owner-only/cross-shop routes, and revoked cleanly on logout', async t => {
  const fx = await setupTwoShopRbacFixture();
  t.after(() => fx.close());

  const baseEnv = {
    CONTROL_DB: fx.controlDb,
    PLATFORM_PILOT_DB: fx.shopA.db,
    PLATFORM_PILOT_SHOP_ID: fx.shopA.shopId,
    PLATFORM_PILOT_D1_ID: fx.shopA.dbId,
    PLATFORM_PILOT_MARKER: fx.shopA.marker,
    SHOP_POOL_01: fx.shopB.db,
    OWNER_AUTH_ORIGIN: OWNER_ORIGIN,
    PLATFORM_AUTH_ORIGIN: ADMIN_ORIGIN,
    PLATFORM_OWNER_CLIENT_ID: OWNER_CLIENT_ID,
    OWNER_INGRESS: { limit: async () => ({ success: true }) },
    OWNER_LOGIN_ENABLED: 'true',
    OWNER_DASHBOARD_BOOTSTRAP_ENABLED: 'true',
    OWNER_CATALOG_ENABLED: 'true',
    OWNER_CLEAN_PRODUCTS_ENABLED: 'true',
    OWNER_WRITE_GRANTS_ENABLED: 'true',
    OWNER_STAFF_VENDORS_ENABLED: 'true',
    OWNER_STAFF_LOGIN_ENABLED: 'true',
    OWNER_AUDIT_ALERTS_ENABLED: 'true',
    OWNER_SETTINGS_ENABLED: 'true',
    OWNER_FULL_TRANSACTIONS_V2_ENABLED: 'true',
    ASSETS: {
      fetch: async () => new Response('<html><body>HisabIQ App</body></html>', {
        status: 200,
        headers: { 'Content-Type': 'text/html; charset=utf-8' },
      }),
    },
  };

  const rbacOnEnv = { ...baseEnv, OWNER_STAFF_RBAC_ENABLED: 'true' };

  // 1. Cashier activates & signs in on Shop B (SHOP_POOL_01) via multi-shop router
  const actCashier = await multiShopOwnerWorker.fetch(
    new Request(OWNER_ORIGIN + '/api/owner/staff/activate', {
      method: 'POST',
      headers: { Origin: OWNER_ORIGIN, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        selectedShopId: fx.shopB.shopId,
        activationToken: fx.cashierInvite.activationToken,
        password: 'Cashier-Live-2026!',
      }),
    }),
    rbacOnEnv,
  );
  assert.equal(actCashier.status, 200);

  const loginCashier = await multiShopOwnerWorker.fetch(
    new Request(OWNER_ORIGIN + '/api/owner/staff/login', {
      method: 'POST',
      headers: { Origin: OWNER_ORIGIN, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        selectedShopId: fx.shopB.shopId,
        mobile: '01720000001',
        password: 'Cashier-Live-2026!',
      }),
    }),
    rbacOnEnv,
  );
  assert.equal(loginCashier.status, 200);
  const cashierSessCookie = extractCookie(loginCashier, STAFF_SESSION_COOKIE);
  const cashierShopCookie = extractCookie(loginCashier, STAFF_SHOP_COOKIE);
  assert.ok(cashierSessCookie);
  assert.equal(cashierShopCookie, `${STAFF_SHOP_COOKIE}=${fx.shopB.shopId}`);
  const cashierCookies = `${cashierSessCookie}; ${cashierShopCookie}`;

  // 2. Flag-OFF (OWNER_STAFF_RBAC_ENABLED absent): staff cookie cannot access /api/owner/*
  const flagOffCat = await multiShopOwnerWorker.fetch(
    new Request(OWNER_ORIGIN + '/api/owner/catalog', {
      method: 'GET',
      headers: { Cookie: cashierCookies },
    }),
    baseEnv,
  );
  assert.equal(flagOffCat.status, 401);

  // 3. Flag-ON: Cashier reads Shop B catalog, opens /hisabiq shell, and posts V2 Sale on SHOP_POOL_01
  const catRes = await multiShopOwnerWorker.fetch(
    new Request(OWNER_ORIGIN + '/api/owner/catalog', {
      method: 'GET',
      headers: { Cookie: cashierCookies },
    }),
    rbacOnEnv,
  );
  assert.equal(catRes.status, 200);
  const catBody = await catRes.json();
  assert.equal(catBody.data.length, 1);
  assert.equal(catBody.data[0].name, 'Shop B Plywood 18mm');

  const uiRes = await multiShopOwnerWorker.fetch(
    new Request(OWNER_ORIGIN + '/hisabiq', {
      method: 'GET',
      headers: { Cookie: cashierCookies },
    }),
    rbacOnEnv,
  );
  assert.equal(uiRes.status, 200);

  const saleRes = await multiShopOwnerWorker.fetch(
    new Request(OWNER_ORIGIN + '/api/owner/v2/sales', {
      method: 'POST',
      headers: { Origin: OWNER_ORIGIN, 'Content-Type': 'application/json', Cookie: cashierCookies },
      body: JSON.stringify({
        operationId: crypto.randomUUID(),
        customerName: 'Counter Buyer',
        paid: 3000,
        items: [{ productId: fx.prodBId, name: 'Shop B Plywood 18mm', qty: 2, unit: 'Sheet', rate: 1500 }],
      }),
    }),
    rbacOnEnv,
  );
  assert.equal(saleRes.status, 201);
  const saleData = (await saleRes.json()).data;
  assert.equal(saleData.total, 3000);

  // Verify SQL-time staff actor attribution & tenant isolation (Shop B updated, Shop A untouched)
  const saleRow = fx.shopB.sqlite.prepare('SELECT actor_id, total_paisa FROM owner_v2_sales WHERE invoice_id=?').get(saleData.invoiceId);
  assert.equal(saleRow.actor_id, `staff:${fx.cashierInvite.userId}`);
  assert.equal(fx.shopB.sqlite.prepare('SELECT quantity_micro FROM owner_mvp_product_stock WHERE product_id=?').get(fx.prodBId).quantity_micro, 8_000_000);
  assert.equal(fx.shopA.sqlite.prepare('SELECT COUNT(*) AS n FROM owner_v2_sales').get().n, 0);

  // 4. Cashier is DENIED (403 STAFF_PERMISSION_DENIED) on Purchases, Void, Audit, and Settings
  for (const [method, path, body] of [
    ['POST', '/api/owner/v2/purchases', { supplierId: fx.supBId, supplierName: 'Shop B Timber Mill', items: [{ productId: fx.prodBId, name: 'Shop B Plywood 18mm', qty: 1, unitCost: 1200 }] }],
    ['POST', '/api/owner/v2/sales/void', { invoiceId: saleData.invoiceId, reason: 'Try void' }],
    ['GET', '/api/owner/audit/ledger', null],
    ['GET', '/api/owner/settings', null],
  ]) {
    const res = await multiShopOwnerWorker.fetch(
      new Request(OWNER_ORIGIN + path, {
        method,
        headers: {
          ...(method === 'POST' ? { Origin: OWNER_ORIGIN, 'Content-Type': 'application/json' } : {}),
          Cookie: cashierCookies,
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
      }),
      rbacOnEnv,
    );
    assert.equal(res.status, 403, `${method} ${path} should be 403 for Cashier`);
    assert.equal((await res.json()).code, 'STAFF_PERMISSION_DENIED');
  }

  // 5. Cashier is DENIED (403 OWNER_SESSION_REQUIRED) on Owner-only endpoints
  const inviteAttempt = await multiShopOwnerWorker.fetch(
    new Request(OWNER_ORIGIN + '/api/owner/users/invite', {
      method: 'POST',
      headers: { Origin: OWNER_ORIGIN, 'Content-Type': 'application/json', Cookie: cashierCookies },
      body: JSON.stringify({ fullName: 'Rogue', mobile: '01799999999', roleName: 'Cashier' }),
    }),
    rbacOnEnv,
  );
  assert.equal(inviteAttempt.status, 403);
  assert.equal((await inviteAttempt.json()).code, 'OWNER_SESSION_REQUIRED');

  // 6. Cross-shop tamper: Shop B staff token paired with Shop A shop cookie fails closed (401)
  const crossShopRes = await multiShopOwnerWorker.fetch(
    new Request(OWNER_ORIGIN + '/api/owner/catalog', {
      method: 'GET',
      headers: { Cookie: `${cashierSessCookie}; ${STAFF_SHOP_COOKIE}=${fx.shopA.shopId}` },
    }),
    rbacOnEnv,
  );
  assert.equal(crossShopRes.status, 401);

  // 7. Manager activates & logs in on Shop B -> CAN void sale, post V2 purchase, and read audit ledger
  assert.equal((await multiShopOwnerWorker.fetch(
    new Request(OWNER_ORIGIN + '/api/owner/staff/activate', {
      method: 'POST',
      headers: { Origin: OWNER_ORIGIN, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        selectedShopId: fx.shopB.shopId,
        activationToken: fx.managerInvite.activationToken,
        password: 'Manager-Live-2026!',
      }),
    }),
    rbacOnEnv,
  )).status, 200);

  const loginManager = await multiShopOwnerWorker.fetch(
    new Request(OWNER_ORIGIN + '/api/owner/staff/login', {
      method: 'POST',
      headers: { Origin: OWNER_ORIGIN, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        selectedShopId: fx.shopB.shopId,
        mobile: '01720000002',
        password: 'Manager-Live-2026!',
      }),
    }),
    rbacOnEnv,
  );
  assert.equal(loginManager.status, 200);
  const managerCookies = `${extractCookie(loginManager, STAFF_SESSION_COOKIE)}; ${extractCookie(loginManager, STAFF_SHOP_COOKIE)}`;

  const voidRes = await multiShopOwnerWorker.fetch(
    new Request(OWNER_ORIGIN + '/api/owner/v2/sales/void', {
      method: 'POST',
      headers: { Origin: OWNER_ORIGIN, 'Content-Type': 'application/json', Cookie: managerCookies },
      body: JSON.stringify({ invoiceId: saleData.invoiceId, reason: 'Manager approved cancellation' }),
    }),
    rbacOnEnv,
  );
  assert.equal(voidRes.status, 200);
  assert.equal(fx.shopB.sqlite.prepare('SELECT quantity_micro FROM owner_mvp_product_stock WHERE product_id=?').get(fx.prodBId).quantity_micro, 10_000_000);

  const purRes = await multiShopOwnerWorker.fetch(
    new Request(OWNER_ORIGIN + '/api/owner/v2/purchases', {
      method: 'POST',
      headers: { Origin: OWNER_ORIGIN, 'Content-Type': 'application/json', Cookie: managerCookies },
      body: JSON.stringify({
        operationId: crypto.randomUUID(),
        supplierId: fx.supBId,
        supplierName: 'Shop B Timber Mill',
        paid: 0,
        items: [{ productId: fx.prodBId, name: 'Shop B Plywood 18mm', qty: 5, unit: 'Sheet', unitCost: 1200 }],
      }),
    }),
    rbacOnEnv,
  );
  assert.equal(purRes.status, 201);
  assert.equal(fx.shopB.sqlite.prepare('SELECT quantity_micro FROM owner_mvp_product_stock WHERE product_id=?').get(fx.prodBId).quantity_micro, 15_000_000);

  const auditRes = await multiShopOwnerWorker.fetch(
    new Request(OWNER_ORIGIN + '/api/owner/audit/ledger', {
      method: 'GET',
      headers: { Cookie: managerCookies },
    }),
    rbacOnEnv,
  );
  assert.equal(auditRes.status, 200);
  assert.ok((await auditRes.json()).data.events.length >= 2);

  // Manager is still blocked on Owner-only invite route
  const mgrInviteAttempt = await multiShopOwnerWorker.fetch(
    new Request(OWNER_ORIGIN + '/api/owner/users/invite', {
      method: 'POST',
      headers: { Origin: OWNER_ORIGIN, 'Content-Type': 'application/json', Cookie: managerCookies },
      body: JSON.stringify({ fullName: 'Rogue2', mobile: '01788888888', roleName: 'Cashier' }),
    }),
    rbacOnEnv,
  );
  assert.equal(mgrInviteAttempt.status, 403);
  assert.equal((await mgrInviteAttempt.json()).code, 'OWNER_SESSION_REQUIRED');

  // 8. Logout revokes Cashier session immediately -> subsequent API call returns 401
  const outRes = await multiShopOwnerWorker.fetch(
    new Request(OWNER_ORIGIN + '/api/owner/staff/logout', {
      method: 'POST',
      headers: { Origin: OWNER_ORIGIN, Cookie: cashierCookies },
    }),
    rbacOnEnv,
  );
  assert.equal(outRes.status, 200);
  assert.match(outRes.headers.get('Set-Cookie') || '', /__Host-shererp-staff-shop=; Max-Age=0/i);

  const afterOutRes = await multiShopOwnerWorker.fetch(
    new Request(OWNER_ORIGIN + '/api/owner/v2/sales', {
      method: 'GET',
      headers: { Cookie: cashierCookies },
    }),
    rbacOnEnv,
  );
  assert.equal(afterOutRes.status, 401);
});

test('PR #994 Staff RBAC SQL parity: Staff reads (/sales, /customers, /suppliers) and dual-auth writes across D1 adapters succeed while Owner-only SQL stays blocked', async t => {
  const fx = await setupTwoShopRbacFixture();
  t.after(() => fx.close());

  // Seed an Operations Lead role with broad module permissions (non-Owner)
  assert.equal((await addOwnerRole(fx.shopB.scope, {
    token: fx.shopB.ownerToken,
    payload: {
      name: 'OpsLead',
      permissions: {
        pos: { view: true, add: true, edit: true, delete: 'disabled' },
        sales: { view: true, add: true, edit: true, delete: 'disabled' },
        customers: { view: true, add: true, edit: true, delete: 'disabled' },
        suppliers: { view: true, add: true, edit: true, delete: 'disabled' },
        products: { view: true, add: true, edit: true, delete: 'disabled' },
        expenses: { view: true, add: true, edit: true, delete: 'disabled' },
        bank: { view: true, add: true, edit: true, delete: 'disabled' },
        vendors: { view: true, add: true, edit: true, delete: 'disabled' },
        settings: { view: true, add: false, edit: true, delete: 'disabled' },
      },
    },
  })).status, 'created');

  const opsInvite = await issueOwnerStaffInvite(fx.shopB.scope, {
    token: fx.shopB.ownerToken,
    ownerSubject: 'owner-b',
    payload: { fullName: 'Nadia Ops', mobile: '01720000009', roleName: 'OpsLead' },
  });
  assert.equal(opsInvite.status, 'created');

  const env = {
    CONTROL_DB: fx.controlDb,
    PLATFORM_PILOT_DB: fx.shopA.db,
    PLATFORM_PILOT_SHOP_ID: fx.shopA.shopId,
    PLATFORM_PILOT_D1_ID: fx.shopA.dbId,
    PLATFORM_PILOT_MARKER: fx.shopA.marker,
    SHOP_POOL_01: fx.shopB.db,
    OWNER_AUTH_ORIGIN: OWNER_ORIGIN,
    PLATFORM_AUTH_ORIGIN: ADMIN_ORIGIN,
    PLATFORM_OWNER_CLIENT_ID: OWNER_CLIENT_ID,
    OWNER_INGRESS: { limit: async () => ({ success: true }) },
    OWNER_LOGIN_ENABLED: 'true',
    OWNER_DASHBOARD_BOOTSTRAP_ENABLED: 'true',
    OWNER_CATALOG_ENABLED: 'true',
    OWNER_CLEAN_PRODUCTS_ENABLED: 'true',
    OWNER_WRITE_GRANTS_ENABLED: 'true',
    OWNER_MVP_PURCHASE_ENABLED: 'true',
    OWNER_MVP_POS_CASH_ENABLED: 'true',
    OWNER_CUSTOMERS_ENABLED: 'true',
    OWNER_POS_DRAFTS_ENABLED: 'true',
    OWNER_PRODUCTS_MASTER_ENABLED: 'true',
    OWNER_EXPENSE_FINANCE_ENABLED: 'true',
    OWNER_BANK_ENABLED: 'true',
    OWNER_STAFF_VENDORS_ENABLED: 'true',
    OWNER_STAFF_LOGIN_ENABLED: 'true',
    OWNER_STAFF_RBAC_ENABLED: 'true',
    OWNER_SETTINGS_ENABLED: 'true',
    OWNER_FULL_TRANSACTIONS_V2_ENABLED: 'true',
  };

  assert.equal((await multiShopOwnerWorker.fetch(
    new Request(OWNER_ORIGIN + '/api/owner/staff/activate', {
      method: 'POST',
      headers: { Origin: OWNER_ORIGIN, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        selectedShopId: fx.shopB.shopId,
        activationToken: opsInvite.activationToken,
        password: 'OpsLead-Live-2026!',
      }),
    }),
    env,
  )).status, 200);

  const loginRes = await multiShopOwnerWorker.fetch(
    new Request(OWNER_ORIGIN + '/api/owner/staff/login', {
      method: 'POST',
      headers: { Origin: OWNER_ORIGIN, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        selectedShopId: fx.shopB.shopId,
        mobile: '01720000009',
        password: 'OpsLead-Live-2026!',
      }),
    }),
    env,
  );
  assert.equal(loginRes.status, 200);
  const sessCookie = extractCookie(loginRes, STAFF_SESSION_COOKIE);
  const shopCookie = extractCookie(loginRes, STAFF_SHOP_COOKIE);
  const staffToken = sessCookie.split('=')[1];
  const opsCookies = `${sessCookie}; ${shopCookie}`;

  // 1. Staff read parity on previously Owner-cookie-only endpoints
  for (const path of ['/api/owner/sales', '/api/owner/customers', '/api/owner/suppliers']) {
    const res = await multiShopOwnerWorker.fetch(
      new Request(OWNER_ORIGIN + path, { method: 'GET', headers: { Cookie: opsCookies } }),
      env,
    );
    assert.equal(res.status, 200, `GET ${path} should succeed for permitted Staff`);
  }

  // 2. Dual-auth SQL write parity across POS drafts, Expenses, Bank, Products Master, Vendors, Settings
  const draftRes = await multiShopOwnerWorker.fetch(
    new Request(OWNER_ORIGIN + '/api/owner/pos/drafts', {
      method: 'POST',
      headers: { Origin: OWNER_ORIGIN, 'Content-Type': 'application/json', Cookie: opsCookies },
      body: JSON.stringify({
        customerName: 'Draft Walk-In',
        items: [{ productId: fx.prodBId, name: 'Shop B Plywood 18mm', qty: 1, rate: 1500 }],
      }),
    }),
    env,
  );
  assert.equal(draftRes.status, 201, 'Staff POS draft write must succeed via dual SQL auth');

  const expCatRes = await multiShopOwnerWorker.fetch(
    new Request(OWNER_ORIGIN + '/api/owner/expenses/categories', {
      method: 'POST',
      headers: { Origin: OWNER_ORIGIN, 'Content-Type': 'application/json', Cookie: opsCookies },
      body: JSON.stringify({ name: 'Workshop Electricity', description: 'Monthly utility' }),
    }),
    env,
  );
  assert.equal(expCatRes.status, 201, 'Staff Expense category write must succeed via dual SQL auth');

  const bankRes = await multiShopOwnerWorker.fetch(
    new Request(OWNER_ORIGIN + '/api/owner/bank/accounts', {
      method: 'POST',
      headers: { Origin: OWNER_ORIGIN, 'Content-Type': 'application/json', Cookie: opsCookies },
      body: JSON.stringify({ accountName: 'bKash Counter', accountType: 'MFS', accountNumber: '01700001111' }),
    }),
    env,
  );
  assert.equal(bankRes.status, 201, 'Staff Bank account write must succeed via dual SQL auth');

  const prodCatRes = await multiShopOwnerWorker.fetch(
    new Request(OWNER_ORIGIN + '/api/owner/products/categories', {
      method: 'POST',
      headers: { Origin: OWNER_ORIGIN, 'Content-Type': 'application/json', Cookie: opsCookies },
      body: JSON.stringify({ name: 'CNC Hardware' }),
    }),
    env,
  );
  assert.equal(prodCatRes.status, 201, 'Staff Product category write must succeed via dual SQL auth');

  const vendorRes = await multiShopOwnerWorker.fetch(
    new Request(OWNER_ORIGIN + '/api/owner/vendors', {
      method: 'POST',
      headers: { Origin: OWNER_ORIGIN, 'Content-Type': 'application/json', Cookie: opsCookies },
      body: JSON.stringify({ name: 'Chattogram Timber Co', phone: '01811223344' }),
    }),
    env,
  );
  assert.equal(vendorRes.status, 201, 'Staff Vendor write must succeed via dual SQL auth');

  const settingsRes = await multiShopOwnerWorker.fetch(
    new Request(OWNER_ORIGIN + '/api/owner/settings', {
      method: 'POST',
      headers: { Origin: OWNER_ORIGIN, 'Content-Type': 'application/json', Cookie: opsCookies },
      body: JSON.stringify({ 'Shop Name': 'Pool Shop B Updated' }),
    }),
    env,
  );
  assert.equal(settingsRes.status, 200, 'Staff Settings update must succeed via dual SQL auth');

  // 3. Role/User management stays strictly Owner-only at both HTTP (403) and SQL (denied) layers
  const roleHttpRes = await multiShopOwnerWorker.fetch(
    new Request(OWNER_ORIGIN + '/api/owner/roles', {
      method: 'POST',
      headers: { Origin: OWNER_ORIGIN, 'Content-Type': 'application/json', Cookie: opsCookies },
      body: JSON.stringify({ name: 'RogueRole', permissions: { all: true } }),
    }),
    env,
  );
  assert.equal(roleHttpRes.status, 403);

  const roleSqlRes = await addOwnerRole({ ...fx.shopB.scope, isStaff: true }, {
    token: staffToken,
    payload: { name: 'RogueSqlRole', permissions: { all: true } },
  });
  assert.equal(roleSqlRes.status, 'denied', 'Role mutations must reject Staff tokens at SQL layer');
});
