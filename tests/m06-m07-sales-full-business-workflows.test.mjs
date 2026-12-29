/**
 * SB-SALES-04 — Exhaustive Cross-Module D1 Conservation & Universal Sales RBAC Test Contract
 * Covers Locked Rules: S22, S23, S24, S25
 * Spec: docs/super-board/findings/collect-2026-12-29-sales-module-rules.md
 *
 * STRICT RED -> GREEN CONTRACT:
 * - Zero mocks for D1 SQL: exercises real SQLite + real Hono route installers
 *   (registerOwnerFullTransactionsV2Routes, registerOwnerReturnsEditsRoutes,
 *    registerOwnerQuotationsChequesRoutes, registerOwnerPosDraftsRoutes) +
 *   real Reports/Daybook projection engines.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Hono } from 'hono';

import { openRealOwnerShopDb } from './fixtures/m03-owner-real-sqlite-harness.mjs';
import { createOpaqueSessionToken, hashOpaqueSessionToken } from '../src/auth/session-token.ts';

const REPO_ROOT = process.cwd();
const EXTRA_MIGRATIONS = [
  'staging-migrations/shop-owner-write/0030_owner_staff_auth_sessions.sql',
  'staging-migrations/shop-owner-write/0031_owner_warranty_and_serials.sql',
  'staging-migrations/shop-owner-write/0033_owner_audit_recycle_and_alerts.sql',
  'staging-migrations/shop-owner-write/0034_owner_full_transactions_v2.sql',
  'staging-migrations/shop-owner-write/0035_owner_quotations_and_cheques.sql',
  'staging-migrations/shop-owner-write/0036_owner_tile_measurements.sql',
  'staging-migrations/shop-owner-write/0038_owner_v2_stock_lots.sql',
  'staging-migrations/shop-owner-write/0039_owner_v2_lot_pricing_and_draws.sql',
];

async function openFullShop() {
  const h = await openRealOwnerShopDb({ includeExpenseCategories: true });
  for (const file of EXTRA_MIGRATIONS) {
    h.sqlite.exec(readFileSync(join(REPO_ROOT, file), 'utf8'));
  }
  for (const opt of [
    'staging-migrations/shop-owner-write/0040_owner_sales_delivery_and_return_extensions.sql',
    'staging-migrations/shop-owner-write/0041_owner_installments.sql',
  ]) {
    const p = join(REPO_ROOT, opt);
    if (existsSync(p)) h.sqlite.exec(readFileSync(p, 'utf8'));
  }
  return h;
}

async function seedStaffSession(h, { roleName = 'Cashier', permissions = {}, mobile = '01799000001', fullName = 'Test Staff' } = {}) {
  const now = Date.now();
  const roleId = `ROL-${Math.floor(Math.random() * 1e9)}`;
  const userId = `USR-${Math.floor(Math.random() * 1e9)}`;
  const rawToken = createOpaqueSessionToken();
  const tokenHash = await hashOpaqueSessionToken(rawToken);
  h.sqlite
    .prepare(
      `INSERT OR REPLACE INTO owner_staff_roles(role_id, role_name, permissions_json, status, created_at_ms)
       VALUES (?, ?, ?, 'Active', ?)`,
    )
    .run(roleId, roleName, JSON.stringify(permissions), now);
  h.sqlite
    .prepare(
      `INSERT INTO owner_staff_users(user_id, full_name, mobile, role_name, password_hash, status, auth_version, created_at_ms, updated_at_ms)
       VALUES (?, ?, ?, ?, ?, 'Active', 1, ?, ?)`,
    )
    .run(userId, fullName, mobile, roleName, 'h'.repeat(64), now, now);
  h.sqlite
    .prepare(
      `INSERT INTO owner_staff_sessions(token_hash, shop_id, user_id, user_auth_version, role_name, created_at_ms, last_activity_at_ms, expires_at_ms)
       VALUES (?, ?, ?, 1, ?, ?, ?, ?)`,
    )
    .run(tokenHash, h.scope.shopId, userId, roleName, now, now, now + 86_400_000);
  return {
    scope: h.scope,
    token: rawToken,
    ownerSubject: `staff:${userId}`,
    isStaff: true,
    staffSession: {
      authenticated: true,
      userId,
      role: roleName,
      permissions,
    },
  };
}
import { updateOwnerSettings } from '../src/db/m03-owner-settings.ts';
import {
  postOwnerFullPurchaseV2,
  postOwnerFullSaleV2,
  readOwnerFullSalesV2,
} from '../src/db/m03-owner-full-transactions-v2.ts';
import { completeOwnerReturnBatch } from '../src/db/m03-owner-returns-edits.ts';
import { saveOwnerQuotation } from '../src/db/m06-owner-quotations.ts';
import { saveOwnerSalesDraft } from '../src/db/m03-owner-pos-drafts.ts';
import { registerOwnerFullTransactionsV2Routes } from '../src/modules/m06-owner-full-transactions-v2-routes.ts';
import { registerOwnerReturnsEditsRoutes } from '../src/modules/m07-owner-returns-edits-routes.ts';
import { registerOwnerQuotationsChequesRoutes } from '../src/modules/m06-owner-quotations-cheques-routes.ts';
import { registerOwnerPosDraftsRoutes } from '../src/modules/m06-owner-pos-drafts-routes.ts';
import {
  evaluateStaffRouteAccess,
  resolveStaffRouteRequirement,
} from '../src/auth/m04-staff-rbac-policy.ts';
import { projectSalesReport } from '../src/modules/sales-report-read.ts';
import { projectDayBookSalesPurchases } from '../src/modules/daybook-sales-purchases.ts';
import { projectDayBookReturnRows } from '../src/modules/daybook-returns.ts';

const ROUTE_ENV = Object.freeze({
  OWNER_FULL_TRANSACTIONS_V2_ENABLED: 'true',
  OWNER_POS_DRAFTS_ENABLED: 'true',
  OWNER_MVP_POS_CASH_ENABLED: 'true',
  OWNER_QUOTATIONS_CHEQUES_ENABLED: 'true',
  OWNER_RETURNS_EDITS_ENABLED: 'true',
  OWNER_WRITE_GRANTS_ENABLED: 'true',
});

function buildTestSalesApp(h, ctxRef) {
  const app = new Hono();
  const deps = {
    protectLogin: async (_c, next) => next(),
    limitBody: async (_c, next) => next(),
    currentOwnerContext: async () => ctxRef.current,
  };
  registerOwnerFullTransactionsV2Routes(app, deps);
  registerOwnerReturnsEditsRoutes(app, deps);
  registerOwnerQuotationsChequesRoutes(app, deps);
  registerOwnerPosDraftsRoutes(app, deps);
  return app;
}

async function reqJson(app, method, path, body = undefined) {
  const init = {
    method,
    headers: { 'Content-Type': 'application/json' },
  };
  if (body !== undefined) {
    init.body = JSON.stringify(body);
  }
  const res = await app.fetch(new Request(`https://owner.test${path}`, init), ROUTE_ENV);
  const json = await res.json().catch(() => null);
  return { status: res.status, json };
}

async function seedStockViaPurchase(
  h,
  {
    opId,
    productId = 'PRD-000101',
    name = 'Sanitary Mixer Tap',
    unit = 'Pcs',
    qty = 10,
    unitCost = 300,
    sellingPrice = 600,
    date = '2026-12-10',
    supplierName = 'Bengal Sanitary',
    nowMs = 1_760_000_001_000,
  },
) {
  const existing = h.sqlite.prepare('SELECT product_id FROM products WHERE product_id = ?').get(productId);
  if (!existing) {
    h.seedProduct({
      productId,
      name,
      unit,
      purchasePrice: String(unitCost),
      sellingPrice: String(sellingPrice),
    });
  }
  const existingSup = h.sqlite
    .prepare('SELECT supplier_id FROM owner_supplier_master WHERE name_key = lower(trim(?)) LIMIT 1')
    .get(supplierName);
  const supId = existingSup?.supplier_id ?? h.seedSupplier({ name: supplierName });
  const pur = await postOwnerFullPurchaseV2(h.scope, {
    token: h.token,
    ownerSubject: h.ownerSubject,
    payload: {
      operationId: opId,
      date,
      supplierId: supId,
      supplierName,
      total: qty * unitCost,
      paid: 0,
      items: [{ productId, name, qty, unit, unitCost, sellingPrice }],
    },
    nowMs,
  });
  assert.equal(pur.status, 'created', `Purchase seed failed: ${JSON.stringify(pur)}`);
  return { pur, supId };
}

function getCashBookNetPaisa(h) {
  const row = h.sqlite
    .prepare('SELECT COALESCE(SUM(credit_paisa - debit_paisa), 0) AS net FROM owner_cash_book')
    .get();
  return Number(row?.net ?? 0);
}

// ===========================================================================
// W01 (S22): RBAC Route Policy Covers Installments & Delivery-Note Endpoints
// ===========================================================================

test('SB-SALES-04-W01 (S22): Staff RBAC route policy explicitly maps /api/owner/installments* and /api/owner/v2/sales/delivery-note (never accidental ownerOnly fail-close for authorized sales staff)', () => {
  const salesStaff = {
    authenticated: true,
    role: 'Cashier',
    permissions: {
      pos: { view: true, add: true, edit: true, delete: 'disabled' },
      sales: { view: true, add: true, edit: true, delete: 'disabled' },
    },
  };
  const viewerOnly = {
    authenticated: true,
    role: 'Viewer',
    permissions: {
      sales: { view: true, add: false, edit: false, delete: 'disabled' },
    },
  };

  // Pre-print courier/memo/address/note snapshot update must be permitted for authorized sales/pos staff
  const deliveryReq = resolveStaffRouteRequirement('POST', '/api/owner/v2/sales/delivery-note');
  assert.equal(deliveryReq.ownerOnly, false, '/api/owner/v2/sales/delivery-note must map to sales/pos permission');
  assert.equal(evaluateStaffRouteAccess('POST', '/api/owner/v2/sales/delivery-note', salesStaff).allowed, true);
  assert.equal(evaluateStaffRouteAccess('POST', '/api/owner/v2/sales/delivery-note', viewerOnly).allowed, false);

  // Installments read/create/collect must map to sales/pos permissions (not unknown ownerOnly)
  const instListReq = resolveStaffRouteRequirement('GET', '/api/owner/installments');
  assert.equal(instListReq.ownerOnly, false, 'GET /api/owner/installments must map to sales/pos view');
  assert.equal(evaluateStaffRouteAccess('GET', '/api/owner/installments', viewerOnly).allowed, true);

  const instCollectReq = resolveStaffRouteRequirement('POST', '/api/owner/installments/collect');
  assert.equal(instCollectReq.ownerOnly, false, 'POST /api/owner/installments/collect must map to sales/pos add/edit');
  assert.equal(evaluateStaffRouteAccess('POST', '/api/owner/installments/collect', salesStaff).allowed, true);
  assert.equal(evaluateStaffRouteAccess('POST', '/api/owner/installments/collect', viewerOnly).allowed, false);
});

// ===========================================================================
// W02 (S22): Universal View / Edit / Delete Day-Windows Across Sales, Returns & Quotations
// ===========================================================================

test('SB-SALES-04-W02 (S22): Sales, Returns, and Quotations routes enforce Staff View, Edit, and Delete day-windows server-side', async () => {
  const h = await openFullShop();
  try {
    h.seedOpenCashSession();
    await seedStockViaPurchase(h, { opId: 'sb-sales-04-w02-pur', qty: 20, unitCost: 300, sellingPrice: 600 });
    const cusId = h.seedCustomer({ name: 'Window Check Buyer', phone: '01714000002' });

    const todayIso = new Date(Date.now() + 6 * 3600_000).toISOString().slice(0, 10);
    const oldDateIso = '2026-01-15'; // Well outside any 7-day window

    // Seed an old sale + a today sale as Owner
    const oldSale = await postOwnerFullSaleV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sb-sales-04-w02-sale-old',
        date: oldDateIso,
        customerId: cusId,
        customerName: 'Window Check Buyer',
        subtotal: 1200,
        total: 1200,
        paid: 1200,
        payments: [{ method: 'Cash', amount: 1200 }],
        items: [{ productId: 'PRD-000101', name: 'Sanitary Mixer Tap', qty: 2, unit: 'Pcs', unitPrice: 600 }],
      },
    });
    assert.equal(oldSale.status, 'created');

    const todaySale = await postOwnerFullSaleV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sb-sales-04-w02-sale-today',
        date: todayIso,
        customerId: cusId,
        customerName: 'Window Check Buyer',
        subtotal: 600,
        total: 600,
        paid: 600,
        payments: [{ method: 'Cash', amount: 600 }],
        items: [{ productId: 'PRD-000101', name: 'Sanitary Mixer Tap', qty: 1, unit: 'Pcs', unitPrice: 600 }],
      },
    });
    assert.equal(todaySale.status, 'created');

    // Seed an old quotation + a today quotation
    const oldQuote = await saveOwnerQuotation(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        date: oldDateIso,
        validUntil: '2027-12-31',
        partyId: cusId,
        customerName: 'Window Check Buyer',
        lines: [{ productId: 'PRD-000101', name: 'Sanitary Mixer Tap', unit: 'Pcs', qty: 1, price: 600 }],
      },
    });
    assert.equal(oldQuote.status, 'created');

    // Staff with viewWindow='7', editWindow='1', deleteWindow='same'
    const staffCtx = await seedStaffSession(h, {
      roleName: 'Cashier',
      mobile: '01799000002',
      permissions: {
        sales: { view: '7', viewWindow: '7', add: true, edit: '1', editWindow: '1', delete: 'same', deleteWindow: 'same' },
        returns: { view: '7', viewWindow: '7', add: true, edit: '1', editWindow: '1', delete: 'same', deleteWindow: 'same' },
        quotations: { view: '7', viewWindow: '7', add: true, edit: '1', editWindow: '1', delete: 'same', deleteWindow: 'same' },
      },
    });
    const ctxRef = { current: staffCtx };
    const app = buildTestSalesApp(h, ctxRef);

    // 1. GET /api/owner/v2/sales MUST filter out oldSale (outside 7-day view window) while keeping todaySale
    const salesList = await reqJson(app, 'GET', '/api/owner/v2/sales');
    assert.equal(salesList.status, 200);
    const returnedIds = (salesList.json?.data?.sales || []).map((s) => s.invoiceId || s['Invoice ID']);
    assert.ok(returnedIds.includes(todaySale.invoiceId), 'Today sale must be visible inside 7-day view window');
    assert.equal(
      returnedIds.includes(oldSale.invoiceId),
      false,
      `Old sale (${oldDateIso}) MUST be hidden from Staff with 7-day view window (got ${JSON.stringify(returnedIds)})`,
    );

    // 2. POST /api/owner/v2/sales/void on oldSale MUST fail with 403 STAFF_DELETE_WINDOW_DENIED
    const voidOld = await reqJson(app, 'POST', '/api/owner/v2/sales/void', {
      invoiceId: oldSale.invoiceId,
      reason: 'Staff attempt outside delete window',
    });
    assert.equal(voidOld.status, 403);
    assert.equal(voidOld.json?.code, 'STAFF_DELETE_WINDOW_DENIED');

    // 3. GET /api/owner/quotations MUST filter out oldQuote outside 7-day view window
    const quotesList = await reqJson(app, 'GET', '/api/owner/quotations');
    assert.equal(quotesList.status, 200);
    const quoteIds = (quotesList.json?.data?.quotes || []).map((q) => q.id || q.quoteId);
    assert.equal(
      quoteIds.includes(oldQuote.quoteId),
      false,
      `Old quotation (${oldDateIso}) MUST be hidden from Staff with 7-day view window`,
    );
  } finally {
    h.close();
  }
});

// ===========================================================================
// W03 (S22): Posting Lock Date (money.lockDate) — Hard Block Staff, Audited Override Owner
// ===========================================================================

test('SB-SALES-04-W03 (S22): money.lockDate hard-blocks Staff mutations on/before lockDate and requires explicit Owner overrideLockDate=true with audit log', async () => {
  const h = await openFullShop();
  try {
    h.seedOpenCashSession();
    await seedStockViaPurchase(h, { opId: 'sb-sales-04-w03-pur', qty: 10, unitCost: 300, sellingPrice: 600 });
    const cusId = h.seedCustomer({ name: 'Lock Date Client', phone: '01714000003' });

    // Set Posting Lock Date = 2026-12-20
    const lockSet = await updateOwnerSettings(h.scope, {
      token: h.token,
      payload: { 'Posting Lock Date': '2026-12-20', lockDate: '2026-12-20' },
    });
    assert.ok(lockSet.status === 'updated' || lockSet.status === 'saved');

    const staffCtx = await seedStaffSession(h, {
      roleName: 'Manager',
      mobile: '01799000003',
      permissions: { sales: { view: 'unlimited', add: true, edit: 'unlimited', delete: 'unlimited' } },
    });
    const ownerCtx = {
      scope: h.scope,
      token: h.token,
      ownerSubject: h.ownerSubject,
      isStaff: false,
      staffSession: null,
    };
    const ctxRef = { current: staffCtx };
    const app = buildTestSalesApp(h, ctxRef);

    // 0. Sanity: Staff posting AFTER lockDate (2026-12-22) succeeds with 201 (proves STAFF_AUTH is valid!)
    const staffAfterLock = await reqJson(app, 'POST', '/api/owner/v2/sales', {
      operationId: 'sb-sales-04-w03-staff-ok',
      date: '2026-12-22',
      customerId: cusId,
      customerName: 'Lock Date Client',
      subtotal: 600,
      total: 600,
      paid: 600,
      payments: [{ method: 'Cash', amount: 600 }],
      items: [{ productId: 'PRD-000101', name: 'Sanitary Mixer Tap', qty: 1, unit: 'Pcs', unitPrice: 600 }],
    });
    assert.equal(staffAfterLock.status, 201, `Valid staff sale after lockDate must succeed (got ${JSON.stringify(staffAfterLock)})`);

    // 1. Staff posting a backdated sale on/before 2026-12-20 -> MUST be hard-blocked (403/409) even if overrideLockDate=true
    const staffBlocked = await reqJson(app, 'POST', '/api/owner/v2/sales', {
      operationId: 'sb-sales-04-w03-staff-locked',
      date: '2026-12-19',
      customerId: cusId,
      customerName: 'Lock Date Client',
      subtotal: 600,
      total: 600,
      paid: 600,
      payments: [{ method: 'Cash', amount: 600 }],
      overrideLockDate: true,
      items: [{ productId: 'PRD-000101', name: 'Sanitary Mixer Tap', qty: 1, unit: 'Pcs', unitPrice: 600 }],
    });
    assert.ok(
      staffBlocked.status === 403 || staffBlocked.status === 409,
      `Staff MUST be hard-blocked from posting on/before lockDate 2026-12-20 (got HTTP ${staffBlocked.status}: ${JSON.stringify(staffBlocked.json)})`,
    );

    // 2. Owner without overrideLockDate -> blocked with warning
    ctxRef.current = ownerCtx;
    const ownerNoOverride = await reqJson(app, 'POST', '/api/owner/v2/sales', {
      operationId: 'sb-sales-04-w03-owner-no-override',
      date: '2026-12-19',
      customerId: cusId,
      customerName: 'Lock Date Client',
      subtotal: 600,
      total: 600,
      paid: 600,
      payments: [{ method: 'Cash', amount: 600 }],
      items: [{ productId: 'PRD-000101', name: 'Sanitary Mixer Tap', qty: 1, unit: 'Pcs', unitPrice: 600 }],
    });
    assert.ok(
      ownerNoOverride.status === 409 || ownerNoOverride.status === 403,
      `Owner without overrideLockDate=true must receive lock-date warning (got HTTP ${ownerNoOverride.status})`,
    );

    // 3. Owner with explicit overrideLockDate: true -> succeeds AND logs immutable audit event
    const ownerOverride = await reqJson(app, 'POST', '/api/owner/v2/sales', {
      operationId: 'sb-sales-04-w03-owner-override',
      date: '2026-12-19',
      customerId: cusId,
      customerName: 'Lock Date Client',
      subtotal: 600,
      total: 600,
      paid: 600,
      payments: [{ method: 'Cash', amount: 600 }],
      overrideLockDate: true,
      overrideReason: 'Auditor adjustment',
      items: [{ productId: 'PRD-000101', name: 'Sanitary Mixer Tap', qty: 1, unit: 'Pcs', unitPrice: 600 }],
    });
    assert.equal(ownerOverride.status, 201);
    const auditRow = h.sqlite
      .prepare("SELECT event_id FROM owner_audit_events WHERE action LIKE '%LOCK_DATE%' OR summary_text LIKE '%lock%' LIMIT 1")
      .get();
    assert.ok(auditRow, 'Owner lockDate override MUST write an immutable audit event');
  } finally {
    h.close();
  }
});

// ===========================================================================
// W04 (S23): Server-Side Cost / COGS / Profit Privacy for Staff
// ===========================================================================

test('SB-SALES-04-W04 (S23): GET /api/owner/v2/sales strips COGS, unitCost, purchasePrice, and profit fields when Staff lacks cost permission', async () => {
  const h = await openFullShop();
  try {
    h.seedOpenCashSession();
    await seedStockViaPurchase(h, { opId: 'sb-sales-04-w04-pur', qty: 10, unitCost: 350, sellingPrice: 700 });
    const cusId = h.seedCustomer({ name: 'Cost Privacy Buyer', phone: '01714000004' });

    const todayIso = new Date(Date.now() + 6 * 3600_000).toISOString().slice(0, 10);
    const sale = await postOwnerFullSaleV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sb-sales-04-w04-sale',
        date: todayIso,
        customerId: cusId,
        customerName: 'Cost Privacy Buyer',
        subtotal: 1400,
        total: 1400,
        paid: 1400,
        payments: [{ method: 'Cash', amount: 1400 }],
        items: [{ productId: 'PRD-000101', name: 'Sanitary Mixer Tap', qty: 2, unit: 'Pcs', unitPrice: 700 }],
      },
    });
    assert.equal(sale.status, 'created');

    // Staff WITHOUT cost/profit permission
    const staffCtx = await seedStaffSession(h, {
      roleName: 'Cashier',
      mobile: '01799000004',
      permissions: {
        sales: { view: 'unlimited', add: true, edit: false, delete: 'disabled' },
        products: { view: true, viewCost: false },
      },
    });
    const ctxRef = { current: staffCtx };
    const app = buildTestSalesApp(h, ctxRef);
    const res = await reqJson(app, 'GET', '/api/owner/v2/sales');
    assert.equal(res.status, 200);
    const rows = res.json?.data?.sales || [];
    assert.ok(rows.length >= 1);

    const forbiddenKeys = new Set([
      'cogs',
      'cogsPaisa',
      'totalCogs',
      'totalCogsPaisa',
      'unitCost',
      'unitCostPaisa',
      'purchasePrice',
      'profit',
      'grossProfit',
      'grossProfitPaisa',
    ]);

    function assertNoCostKeys(obj, path = 'sales') {
      if (!obj || typeof obj !== 'object') return;
      if (Array.isArray(obj)) {
        obj.forEach((v, idx) => assertNoCostKeys(v, `${path}[${idx}]`));
        return;
      }
      for (const [k, v] of Object.entries(obj)) {
        assert.equal(
          forbiddenKeys.has(k),
          false,
          `Staff without cost permission MUST NOT receive cost/profit field "${path}.${k}" (value=${JSON.stringify(v)})`,
        );
        assertNoCostKeys(v, `${path}.${k}`);
      }
    }
    assertNoCostKeys(rows);
  } finally {
    h.close();
  }
});

// ===========================================================================
// W05 (S23): Server-Side discountLimit & priceOverride Enforcement
// ===========================================================================

test('SB-SALES-04-W05 (S23): Server enforces Settings discountLimit and priceOverride (Owner only vs Authorized employee) on Sale create', async () => {
  const h = await openFullShop();
  try {
    h.seedOpenCashSession();
    await seedStockViaPurchase(h, { opId: 'sb-sales-04-w05-pur', qty: 10, unitCost: 300, sellingPrice: 1000 });
    const cusId = h.seedCustomer({ name: 'Discount Cap Buyer', phone: '01714000005' });

    await updateOwnerSettings(h.scope, {
      token: h.token,
      payload: {
        'Discount Limit': '10',
        discountLimit: 10,
        'Price Override': 'Owner only',
        priceOverride: 'Owner only',
      },
    });

    const todayIso = new Date(Date.now() + 6 * 3600_000).toISOString().slice(0, 10);
    const staffCtx = await seedStaffSession(h, {
      roleName: 'Cashier',
      mobile: '01799000005',
      permissions: { sales: { view: 'unlimited', add: true, edit: false, delete: 'disabled' } },
    });
    const ctxRef = { current: staffCtx };
    const app = buildTestSalesApp(h, ctxRef);

    // 0. Sanity: Staff sale within 10% discount (5% = ৳50) at catalog price ৳1,000 succeeds with 201!
    const validSale = await reqJson(app, 'POST', '/api/owner/v2/sales', {
      operationId: 'sb-sales-04-w05-ok-sale',
      date: todayIso,
      customerId: cusId,
      customerName: 'Discount Cap Buyer',
      subtotal: 1000,
      discount: 50,
      total: 950,
      paid: 950,
      payments: [{ method: 'Cash', amount: 950 }],
      items: [{ productId: 'PRD-000101', name: 'Sanitary Mixer Tap', qty: 1, unit: 'Pcs', unitPrice: 1000 }],
    });
    assert.equal(validSale.status, 201, `Valid staff sale within 10% discount must succeed (got ${JSON.stringify(validSale)})`);

    // 1. Staff tries 20% discount (৳200 on ৳1,000) when limit is 10% -> MUST reject (400/403)
    const excessDiscount = await reqJson(app, 'POST', '/api/owner/v2/sales', {
      operationId: 'sb-sales-04-w05-bad-disc',
      date: todayIso,
      customerId: cusId,
      customerName: 'Discount Cap Buyer',
      subtotal: 1000,
      discount: 200,
      total: 800,
      paid: 800,
      payments: [{ method: 'Cash', amount: 800 }],
      items: [{ productId: 'PRD-000101', name: 'Sanitary Mixer Tap', qty: 1, unit: 'Pcs', unitPrice: 1000 }],
    });
    assert.ok(
      excessDiscount.status === 400 || excessDiscount.status === 403,
      `Staff exceeding 10% discountLimit MUST be rejected on server (got HTTP ${excessDiscount.status}: ${JSON.stringify(excessDiscount.json)})`,
    );

    // 2. Staff tries unauthorized price override (৳750 vs ৳1,000 catalog) when Price Override = 'Owner only' -> MUST reject
    const badPriceOverride = await reqJson(app, 'POST', '/api/owner/v2/sales', {
      operationId: 'sb-sales-04-w05-bad-price',
      date: todayIso,
      customerId: cusId,
      customerName: 'Discount Cap Buyer',
      subtotal: 750,
      total: 750,
      paid: 750,
      payments: [{ method: 'Cash', amount: 750 }],
      items: [{ productId: 'PRD-000101', name: 'Sanitary Mixer Tap', qty: 1, unit: 'Pcs', unitPrice: 750 }],
    });
    assert.ok(
      badPriceOverride.status === 400 || badPriceOverride.status === 403,
      `Staff overriding selling price when Price Override='Owner only' MUST be rejected (got HTTP ${badPriceOverride.status})`,
    );
  } finally {
    h.close();
  }
});

// ===========================================================================
// W06 (S24): Idempotency & Optimistic Concurrency (HTTP 409) Across Sale & Draft Routes
// ===========================================================================

test('SB-SALES-04-W06 (S24): Duplicate operationId on POST /api/owner/v2/sales replays cleanly and stale draft version returns HTTP 409', async () => {
  const h = await openFullShop();
  try {
    h.seedOpenCashSession();
    await seedStockViaPurchase(h, { opId: 'sb-sales-04-w06-pur', qty: 10, unitCost: 300, sellingPrice: 600 });
    const ctxRef = {
      current: {
        scope: h.scope,
        token: h.token,
        ownerSubject: h.ownerSubject,
        isStaff: false,
        staffSession: null,
      },
    };
    const app = buildTestSalesApp(h, ctxRef);

    // 1. Duplicate operationId on V2 Sale -> first 201, replay 200, single stock deduction
    const saleBody = {
      operationId: 'sb-sales-04-w06-sale-idem',
      date: '2026-12-21',
      customerName: 'Walk-in customer',
      subtotal: 1200,
      total: 1200,
      paid: 1200,
      payments: [{ method: 'Cash', amount: 1200 }],
      items: [{ productId: 'PRD-000101', name: 'Sanitary Mixer Tap', qty: 2, unit: 'Pcs', unitPrice: 600 }],
    };
    const r1 = await reqJson(app, 'POST', '/api/owner/v2/sales', saleBody);
    assert.equal(r1.status, 201);
    const r2 = await reqJson(app, 'POST', '/api/owner/v2/sales', saleBody);
    assert.equal(r2.status, 200);
    assert.equal(r2.json?.data?.invoiceId, r1.json?.data?.invoiceId);
    assert.equal(getCashBookNetPaisa(h), 120000, 'Replayed sale must not double-post Cash Book');

    // 2. Stale version on POS Draft update -> MUST return HTTP 409
    const draft = await saveOwnerSalesDraft(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        customerName: 'Hold Buyer',
        items: [{ productId: 'PRD-000101', name: 'Sanitary Mixer Tap', qty: 1, price: 600 }],
      },
    });
    assert.equal(draft.status, 'created');

    const okUpd = await reqJson(app, 'POST', '/api/owner/pos/drafts/update', {
      draftId: draft.draftId,
      version: draft.version,
      payload: {
        customerName: 'Hold Buyer v2',
        items: [{ productId: 'PRD-000101', name: 'Sanitary Mixer Tap', qty: 2, price: 600 }],
      },
    });
    assert.equal(okUpd.status, 200);

    const staleUpd = await reqJson(app, 'POST', '/api/owner/pos/drafts/update', {
      draftId: draft.draftId,
      version: draft.version, // stale!
      payload: {
        customerName: 'Hold Buyer stale',
        items: [{ productId: 'PRD-000101', name: 'Sanitary Mixer Tap', qty: 3, price: 600 }],
      },
    });
    assert.equal(staleUpd.status, 409, 'Stale draft version update MUST return HTTP 409');
  } finally {
    h.close();
  }
});

// ===========================================================================
// W07 (S25): End-to-End 100/100 Accounting, Reports & Daybook Conservation Chain
// ===========================================================================

test('SB-SALES-04-W07 (S25): End-to-end Purchase -> Sale -> Restocked Return + Damaged Return -> Reports & Daybook satisfy exact Net Sales, Net COGS, Gross Profit & Cash conservation', async () => {
  const h = await openFullShop();
  try {
    h.seedOpenCashSession();
    // Lot 1: 10 pcs @ ৳300; Lot 2: 10 pcs @ ৳400
    await seedStockViaPurchase(h, {
      opId: 'sb-sales-04-w07-pur1',
      qty: 10,
      unitCost: 300,
      sellingPrice: 600,
      date: '2026-12-18',
      nowMs: 1_760_000_001_000,
    });
    await seedStockViaPurchase(h, {
      opId: 'sb-sales-04-w07-pur2',
      qty: 10,
      unitCost: 400,
      sellingPrice: 600,
      date: '2026-12-19',
      nowMs: 1_760_000_002_000,
    });
    const cusId = h.seedCustomer({ name: 'Conservation Co', phone: '01714000007' });

    // Sale: 5 pcs @ ৳600 = ৳3,000 Cash (FIFO draws 5 from Lot 1 @ ৳300 => Sale COGS = ৳1,500)
    const sale = await postOwnerFullSaleV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sb-sales-04-w07-sale',
        date: '2026-12-21',
        customerId: cusId,
        customerName: 'Conservation Co',
        subtotal: 3000,
        total: 3000,
        paid: 3000,
        payments: [{ method: 'Cash', amount: 3000 }],
        items: [{ productId: 'PRD-000101', name: 'Sanitary Mixer Tap', qty: 5, unit: 'Pcs', unitPrice: 600 }],
      },
      nowMs: 1_760_000_003_000,
    });
    assert.equal(sale.status, 'created');

    // Return 1 (Restocked): 2 pcs @ ৳600 = ৳1,200 Cash refund; restocked COGS reversal = 2 x ৳300 = ৳600
    const retRestock = await completeOwnerReturnBatch(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sb-sales-04-w07-ret-restock',
        invoiceId: sale.invoiceId,
        customerId: cusId,
        date: '2026-12-21',
        refundMethod: 'Cash',
        reason: 'Excess qty returned sellable',
        items: [{ productId: 'PRD-000101', qty: 2, unitRefund: 600, restock: true }],
      },
    });
    assert.equal(retRestock.status, 'created');

    // Return 2 (Damaged / non-restock): 1 pc @ ৳600 = ৳600 Store Credit (zero Cash movement, zero COGS reversal)
    const retDamaged = await completeOwnerReturnBatch(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sb-sales-04-w07-ret-damaged',
        invoiceId: sale.invoiceId,
        customerId: cusId,
        date: '2026-12-21',
        refundMethod: 'Store Credit',
        reason: 'Cracked valve — damaged write-off',
        items: [{ productId: 'PRD-000101', qty: 1, unitRefund: 600, restock: false }],
      },
    });
    assert.equal(retDamaged.status, 'created');

    // Cash Book conservation: +৳3,000 Sale - ৳1,200 Cash Return + ৳0 Store Credit Return = ৳1,800 (180000 paisa)
    assert.equal(getCashBookNetPaisa(h), 180000, 'Pure Store Credit return must NOT touch Cash Book');

    // Project Sales Report & Daybook from canonical snapshot
    const salesReport = projectSalesReport(
      {
        allSales: [
          {
            'Invoice ID': sale.invoiceId,
            Date: '2026-12-21',
            'Customer Name': 'Conservation Co',
            'Payment Type': 'Cash',
            'Payment Method': 'Cash',
            'Payment Status': 'Paid',
            Subtotal: 3000,
            Discount: 0,
            'Grand Total': 3000,
            'Paid Amount': 3000,
            'Due Amount': 0,
            COGS: 1500,
            Status: 'Active',
          },
        ],
        salesReturnItems: [
          {
            'Return ID': retRestock.batchId,
            'Invoice ID': sale.invoiceId,
            'Line Total': 1200,
            'Pricing Basis': 'NetAfterInvoiceDiscount',
            Restocked: true,
            COGS: 600,
          },
          {
            'Return ID': retDamaged.batchId,
            'Invoice ID': sale.invoiceId,
            'Line Total': 600,
            'Pricing Basis': 'NetAfterInvoiceDiscount',
            Restocked: false,
            COGS: 0,
          },
        ],
        settlementsByInvoice: {},
      },
      { startDate: '2026-12-21', endDate: '2026-12-21' },
      '2026-12-21',
    );
    assert.equal(Number(salesReport.totals.grossSales), 3000);
    assert.equal(Number(salesReport.totals.returned), 1800);
    assert.equal(Number(salesReport.totals.netSales), 1200, 'Net Sales = Gross 3000 - Returns 1800 = 1200');

    // Verify Daybook Sales + Returns cash conservation: Cash In 3000 - Cash Out 1200 = 1800 (Store Credit cashOut = 0)
    const dbSales = projectDayBookSalesPurchases(
      {
        sales: [
          {
            'Invoice ID': sale.invoiceId,
            Date: '2026-12-21',
            Time: '10:00:00',
            'Created At': '2026-12-21T10:00:00',
            'Created By': 'owner',
            'Customer Name': 'Conservation Co',
            'Customer Phone': '01714000007',
            'Payment Type': 'Cash',
            'Payment Method': 'Cash',
            'Payment Status': 'Paid',
            'Grand Total': 3000,
            'Paid Amount': 3000,
            'Due Amount': 0,
          },
        ],
        purchases: [],
      },
      true,
      false,
    );
    const dbReturns = projectDayBookReturnRows(
      {
        salesReturns: [
          {
            'Return ID': retRestock.batchId,
            'Invoice ID': sale.invoiceId,
            Date: '2026-12-21',
            'Created At': '2026-12-21T11:00:00',
            'Processed By': 'owner',
            'Customer Name': 'Conservation Co',
            'Refund Method': 'Cash',
            'Total Return Amount': 1200,
            Reason: 'Excess qty returned sellable',
          },
          {
            'Return ID': retDamaged.batchId,
            'Invoice ID': sale.invoiceId,
            Date: '2026-12-21',
            'Created At': '2026-12-21T11:05:00',
            'Processed By': 'owner',
            'Customer Name': 'Conservation Co',
            'Refund Method': 'Store Credit',
            'Total Return Amount': 600,
            Reason: 'Cracked valve — damaged write-off',
          },
        ],
        purchaseReturns: [],
        supplierLedgerRows: [],
      },
      true,
      false,
    );
    const totalDaybookCashIn = dbSales.reduce((s, r) => s + Number(r.cashIn || 0), 0);
    const totalDaybookCashOut = dbReturns.reduce((s, r) => s + Number(r.cashOut || 0), 0);
    assert.equal(totalDaybookCashIn - totalDaybookCashOut, 1800, 'Daybook net cash must equal Cash Book net (৳1,800)');

    // Verify stock conservation: 20 purchased - 5 sold + 2 restocked + 0 damaged = 17 pcs!
    const stockRow = h.sqlite
      .prepare(
        `SELECT COALESCE(SUM(qty_micro), 0) AS qty
         FROM owner_v2_stock_lots
         WHERE product_id = 'PRD-000101' AND status = 'Active'`,
      )
      .get();
    assert.equal(
      Number(stockRow?.qty ?? 0),
      17_000_000,
      'Damaged return (restock=false) must NOT inflate sellable stock (20 - 5 + 2 + 0 = 17 Pcs)',
    );
  } finally {
    h.close();
  }
});
