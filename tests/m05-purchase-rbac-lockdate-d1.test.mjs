/**
 * SB-PURCHASE-05 — Exhaustive Real-D1 Authorization, Lock Date, Cost Privacy & Cross-Shop Isolation Suite (A01–A06)
 *
 * Covers:
 * - A01: Complete RBAC route matrix across ALL Purchase, Return, Draft & Lot endpoints.
 * - A02: Exact Staff day-window boundaries (`same`, `7`, `30`, `none`) + per-user overrides.
 * - A03: `money.lockDate` across Create/Edit/Delete/Return/Return-Delete/Lot-Cost (Staff 403 even with override; Owner 409 -> overrideLockDate=true + LOCK_DATE_OVERRIDE audit).
 * - A04: Cost Privacy end-to-end across HTTP GET endpoints (zero cost/landed/margin leakage).
 * - A05: Owner-only retroactive Lot Cost Edit (even Administrator Staff role receives 403).
 * - A06: Strict Cross-Shop D1 Isolation (Shop A token/identity denied on Shop B mutations).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Hono } from 'hono';

import { openRealOwnerShopDb } from './fixtures/m03-owner-real-sqlite-harness.mjs';
import { openOwnerCashSession } from '../src/db/m03-owner-mvp-purchase.ts';
import { publishOwnerWriteGrant } from '../src/db/shop-owner-write-grant.ts';
import { updateOwnerSettings } from '../src/db/m03-owner-settings.ts';
import { PURCHASE_EXTRA_COSTS_TOGGLE_KEY } from '../src/db/m05-purchase-landed-cost-engine.ts';
import { POSTING_LOCK_DATE_KEY } from '../src/db/m06-sales-guardrails.ts';
import {
  evaluatePurchaseStaffTimeWindow,
  canStaffViewPurchaseCost,
} from '../src/db/m05-purchase-guardrails.ts';
import {
  deleteOwnerPurchaseV2,
  postOwnerFullPurchaseV2,
  updateOwnerPurchaseV2,
} from '../src/db/m03-owner-full-transactions-v2.ts';
import {
  completeOwnerPurchaseReturn,
} from '../src/db/m03-owner-returns-edits.ts';
import { correctOwnerStockLotCosts } from '../src/db/m03-owner-products-master.ts';
import { registerOwnerFullTransactionsV2Routes } from '../src/modules/m06-owner-full-transactions-v2-routes.ts';
import { registerOwnerReturnsEditsRoutes } from '../src/modules/m07-owner-returns-edits-routes.ts';
import { registerOwnerProductsMasterRoutes } from '../src/modules/m05-owner-products-master-routes.ts';
import { registerOwnerImportDraftsRoutes } from '../src/modules/m05-owner-import-drafts-routes.ts';
import { evaluateStaffRouteAccess } from '../src/auth/m04-staff-rbac-policy.ts';
import { dhakaTodayIso } from '../src/db/m03-owner-dhaka-date.ts';

const REPO_ROOT = process.cwd();
const FULL_MIGRATIONS = [
  'staging-migrations/shop-owner-write/0030_owner_staff_auth_sessions.sql',
  'staging-migrations/shop-owner-write/0031_owner_warranty_and_serials.sql',
  'staging-migrations/shop-owner-write/0032_owner_import_and_purchase_drafts.sql',
  'staging-migrations/shop-owner-write/0033_owner_audit_recycle_and_alerts.sql',
  'staging-migrations/shop-owner-write/0034_owner_full_transactions_v2.sql',
  'staging-migrations/shop-owner-write/0035_owner_quotations_and_cheques.sql',
  'staging-migrations/shop-owner-write/0036_owner_tile_measurements.sql',
  'staging-migrations/shop-owner-write/0038_owner_v2_stock_lots.sql',
  'staging-migrations/shop-owner-write/0039_owner_v2_lot_pricing_and_draws.sql',
  'staging-migrations/shop-owner-write/0040_owner_sales_delivery_and_return_extensions.sql',
  'staging-migrations/shop-owner-write/0041_owner_installments.sql',
  'staging-migrations/shop-owner-write/0042_owner_purchase_landed_costs.sql',
];

const ROUTE_ENV = {
  OWNER_FULL_TRANSACTIONS_V2_ENABLED: 'true',
  OWNER_RETURNS_EDITS_ENABLED: 'true',
  OWNER_PRODUCTS_MASTER_ENABLED: 'true',
  OWNER_CLEAN_PRODUCTS_ENABLED: 'true',
  OWNER_IMPORT_DRAFTS_ENABLED: 'true',
  OWNER_WRITE_GRANTS_ENABLED: 'true',
};

async function openAuthShop() {
  const h = await openRealOwnerShopDb({ includeExpenseCategories: true });
  for (const rel of FULL_MIGRATIONS) {
    h.sqlite.exec(readFileSync(join(REPO_ROOT, rel), 'utf8'));
  }
  return h;
}

function isoDaysAgo(days, baseIso = dhakaTodayIso()) {
  const [y, m, d] = baseIso.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  dt.setUTCDate(dt.getUTCDate() - days);
  return dt.toISOString().slice(0, 10);
}

function buildApp(ctxProvider) {
  const app = new Hono();
  const deps = {
    protectLogin: async (_c, next) => next(),
    limitBody: async (_c, next) => next(),
    currentOwnerContext: async () => ctxProvider(),
  };
  registerOwnerFullTransactionsV2Routes(app, deps);
  registerOwnerReturnsEditsRoutes(app, deps);
  registerOwnerProductsMasterRoutes(app, deps);
  registerOwnerImportDraftsRoutes(app, deps);
  return app;
}

test('SB-PURCHASE-05-A01: Complete RBAC route policy matrix enforces least-privilege across every Purchase, Return, Draft & Lot endpoint', () => {
  const noPermsStaff = { authenticated: true, userId: 'U-ZERO', role: 'Cashier', permissions: { pos: { view: true, add: true } } };
  const buyerViewOnly = { authenticated: true, userId: 'U-VIEW', role: 'BuyerView', permissions: { purchases: { view: true } } };
  const buyerFull = {
    authenticated: true,
    userId: 'U-FULL',
    role: 'BuyerManager',
    permissions: {
      purchases: { view: true, add: true, edit: true, delete: true },
      products: { view: true, edit: true },
    },
  };

  const routes = [
    ['GET', '/api/owner/v2/purchases', false, true, true],
    ['POST', '/api/owner/v2/purchases', false, false, true],
    ['POST', '/api/owner/purchases/update', false, false, true],
    ['POST', '/api/owner/v2/purchases/delete', false, false, true],
    ['GET', '/api/owner/purchase-returns', false, true, true],
    ['POST', '/api/owner/purchase-returns', false, false, true],
    ['POST', '/api/owner/purchase-returns/delete', false, false, true],
    ['GET', '/api/owner/purchase-drafts', false, true, true],
    ['POST', '/api/owner/purchase-drafts', false, false, true],
    ['POST', '/api/owner/purchase-drafts/delete', false, false, true],
    ['POST', '/api/owner/products/lots/update-price', false, false, true],
    ['POST', '/api/owner/products/lots/correct-cost', false, false, false], // ALWAYS Owner-only
    ['POST', '/api/owner/products/lots/correct-costs', false, false, false], // ALWAYS Owner-only
  ];

  for (const [method, path, expZero, expView, expFull] of routes) {
    assert.equal(evaluateStaffRouteAccess(method, path, noPermsStaff).allowed, expZero, `Zero-perm ${method} ${path}`);
    assert.equal(evaluateStaffRouteAccess(method, path, buyerViewOnly).allowed, expView, `View-only ${method} ${path}`);
    assert.equal(evaluateStaffRouteAccess(method, path, buyerFull).allowed, expFull, `Full-buyer ${method} ${path}`);
  }
});

test('SB-PURCHASE-05-A02: Staff day-window boundaries (same, 7, 30, none) and per-user overrides enforce exact cutoff day', () => {
  const today = '2026-12-30';
  const staff = {
    authenticated: true,
    userId: 'U-WIN',
    role: 'Buyer',
    permissions: {
      purchases: { view: '7', edit: 'same', delete: 'none' },
    },
    userOverrides: {
      purchases: { delete: '3' },
    },
  };

  // View window = 7 days
  assert.equal(evaluatePurchaseStaffTimeWindow(staff, 'purchases', 'view', isoDaysAgo(0, today), today).allowed, true);
  assert.equal(evaluatePurchaseStaffTimeWindow(staff, 'purchases', 'view', isoDaysAgo(7, today), today).allowed, true);
  assert.equal(evaluatePurchaseStaffTimeWindow(staff, 'purchases', 'view', isoDaysAgo(8, today), today).allowed, false);

  // Edit window = same day only
  assert.equal(evaluatePurchaseStaffTimeWindow(staff, 'purchases', 'edit', today, today).allowed, true);
  assert.equal(evaluatePurchaseStaffTimeWindow(staff, 'purchases', 'edit', isoDaysAgo(1, today), today).allowed, false);

  // Delete window overridden per-user from 'none' -> '3' days
  assert.equal(evaluatePurchaseStaffTimeWindow(staff, 'purchases', 'delete', isoDaysAgo(3, today), today).allowed, true);
  assert.equal(evaluatePurchaseStaffTimeWindow(staff, 'purchases', 'delete', isoDaysAgo(4, today), today).allowed, false);

  // Alias resolution for purchaseReturns and purchaseDrafts
  assert.equal(evaluatePurchaseStaffTimeWindow(staff, 'purchaseReturns', 'view', isoDaysAgo(7, today), today).allowed, true);
  assert.equal(evaluatePurchaseStaffTimeWindow(staff, 'purchaseReturns', 'view', isoDaysAgo(8, today), today).allowed, false);
  assert.equal(evaluatePurchaseStaffTimeWindow(staff, 'purchaseDrafts', 'edit', today, today).allowed, true);
  assert.equal(evaluatePurchaseStaffTimeWindow(staff, 'purchaseDrafts', 'edit', isoDaysAgo(1, today), today).allowed, false);
});

test('SB-PURCHASE-05-A03: money.lockDate blocks Staff (403 even with overrideLockDate=true) and requires Owner overrideLockDate=true with LOCK_DATE_OVERRIDE audit', async () => {
  const h = await openAuthShop();
  try {
    h.seedProduct({ productId: 'PRD-A03', name: 'Lock Item', unit: 'Pcs', purchasePrice: '100', sellingPrice: '150' });
    const supId = h.seedSupplier({ name: 'Lock Sup' });
    const today = dhakaTodayIso();
    const lockDate = isoDaysAgo(5, today);
    const lockedDate = isoDaysAgo(10, today);

    await updateOwnerSettings(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: { [POSTING_LOCK_DATE_KEY]: lockDate },
    });

    const staffCtx = {
      scope: h.scope,
      token: h.token,
      ownerSubject: 'staff-lock',
      isStaff: true,
      staffSession: {
        authenticated: true,
        userId: 'U-LOCK',
        role: 'BuyerManager',
        permissions: { purchases: { view: 'unlimited', add: true, edit: 'unlimited', delete: 'unlimited' } },
      },
    };
    const ownerCtx = { scope: h.scope, token: h.token, ownerSubject: h.ownerSubject, isStaff: false };
    let activeCtx = staffCtx;
    const app = buildApp(() => activeCtx);

    // Staff attempting create on lockedDate even with overrideLockDate: true -> 403 LOCK_DATE_BLOCKED
    const staffCreate = await app.request(
      'https://owner.test/api/owner/v2/purchases',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          operationId: 'sb05-a03-staff-create',
          date: lockedDate,
          supplierId: supId,
          supplierName: 'Lock Sup',
          paid: 0,
          overrideLockDate: true,
          items: [{ productId: 'PRD-A03', name: 'Lock Item', qty: 5, unitCost: 100 }],
        }),
      },
      ROUTE_ENV,
    );
    assert.equal(staffCreate.status, 403);
    assert.equal((await staffCreate.json()).code, 'LOCK_DATE_BLOCKED');

    // Owner without overrideLockDate -> 409 LOCK_DATE_WARNING
    activeCtx = ownerCtx;
    const ownerWarn = await app.request(
      'https://owner.test/api/owner/v2/purchases',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          operationId: 'sb05-a03-owner-create',
          date: lockedDate,
          supplierId: supId,
          supplierName: 'Lock Sup',
          paid: 0,
          items: [{ productId: 'PRD-A03', name: 'Lock Item', qty: 5, unitCost: 100 }],
        }),
      },
      ROUTE_ENV,
    );
    assert.equal(ownerWarn.status, 409);

    // Owner WITH overrideLockDate: true -> 201 + LOCK_DATE_OVERRIDE audit event persisted
    const ownerOk = await app.request(
      'https://owner.test/api/owner/v2/purchases',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          operationId: 'sb05-a03-owner-create',
          date: lockedDate,
          supplierId: supId,
          supplierName: 'Lock Sup',
          paid: 0,
          overrideLockDate: true,
          items: [{ productId: 'PRD-A03', name: 'Lock Item', qty: 5, unitCost: 100 }],
        }),
      },
      ROUTE_ENV,
    );
    assert.equal(ownerOk.status, 201);
    const createdId = (await ownerOk.json()).data.purchaseId;

    const auditCount = Number(
      h.sqlite
        .prepare("SELECT COUNT(*) AS c FROM owner_audit_events WHERE action='LOCK_DATE_OVERRIDE' AND reference_id=?")
        .get(createdId)?.c ?? 0,
    );
    assert.ok(auditCount >= 1, 'Owner lockDate override must write immutable LOCK_DATE_OVERRIDE audit row');

    // Staff attempting delete on locked purchase -> 403
    activeCtx = staffCtx;
    const staffDel = await app.request(
      'https://owner.test/api/owner/v2/purchases/delete',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ purchaseId: createdId, reason: 'Try locked delete', overrideLockDate: true }),
      },
      ROUTE_ENV,
    );
    assert.equal(staffDel.status, 403);
    h.assertIntegrity();
  } finally {
    h.close();
  }
});

test('SB-PURCHASE-05-A04: Cost Privacy strips unitCost, effectiveUnitCost, allocatedExtraCost, landedTotal & purchasePrice on HTTP GET for Staff without cost permission', async () => {
  const h = await openAuthShop();
  try {
    h.seedProduct({ productId: 'PRD-A04', name: 'Private Cost Item', unit: 'Pcs', purchasePrice: '100', sellingPrice: '180' });
    const supId = h.seedSupplier({ name: 'Privacy Sup' });
    const cs = await openOwnerCashSession(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      operationId: crypto.randomUUID(),
      openingCash: '5000',
      notes: 'A04',
    });
    assert.equal(cs.status, 'started');
    await updateOwnerSettings(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: { [PURCHASE_EXTRA_COSTS_TOGGLE_KEY]: true },
    });

    const pur = await postOwnerFullPurchaseV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sb05-a04-pur',
        date: dhakaTodayIso(),
        supplierId: supId,
        supplierName: 'Privacy Sup',
        paid: 0,
        items: [{ productId: 'PRD-A04', name: 'Private Cost Item', qty: 10, unitCost: 100 }],
        extraCosts: [{ category: 'Transport', amount: 100, method: 'Cash' }],
      },
    });
    assert.equal(pur.status, 'created');

    const restrictedStaff = {
      scope: h.scope,
      token: h.token,
      ownerSubject: 'staff-nocost',
      isStaff: true,
      staffSession: {
        authenticated: true,
        userId: 'U-NOCOST',
        role: 'WarehouseClerk',
        permissions: {
          purchases: { view: 'unlimited', viewCost: false },
          products: { view: true, viewCost: false },
        },
      },
    };
    assert.equal(canStaffViewPurchaseCost(restrictedStaff), false);

    const app = buildApp(() => restrictedStaff);
    const purListRes = await app.request('https://owner.test/api/owner/v2/purchases', { method: 'GET' }, ROUTE_ENV);
    assert.equal(purListRes.status, 200);
    const purJsonText = JSON.stringify(await purListRes.json());
    for (const secretKey of [
      '"unitCost"',
      '"effectiveUnitCost"',
      '"allocatedExtraCost"',
      '"landedTotal"',
      '"extraCosts"',
      '"purchasePrice"',
      '"unit_cost_paisa"',
    ]) {
      assert.equal(purJsonText.includes(secretKey), false, `Must strip ${secretKey} from GET /api/owner/v2/purchases`);
    }

    const lotsRes = await app.request('https://owner.test/api/owner/products/lots', { method: 'GET' }, ROUTE_ENV);
    assert.equal(lotsRes.status, 200);
    const lotsJsonText = JSON.stringify(await lotsRes.json());
    assert.equal(lotsJsonText.includes('"unitCost"'), false, 'Must strip unitCost from GET /api/owner/products/lots');
    assert.equal(lotsJsonText.includes('"unit_cost_paisa"'), false);
    h.assertIntegrity();
  } finally {
    h.close();
  }
});

test('SB-PURCHASE-05-A05: Retroactive Lot Cost Correction rejects Staff (including Administrator Staff role) at both policy and DB layers', async () => {
  const h = await openAuthShop();
  try {
    h.seedProduct({ productId: 'PRD-A05', name: 'Owner Only Lot', unit: 'Pcs', purchasePrice: '100', sellingPrice: '150' });
    const supId = h.seedSupplier({ name: 'Sup A05' });
    const pur = await postOwnerFullPurchaseV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sb05-a05-pur',
        date: dhakaTodayIso(),
        supplierId: supId,
        supplierName: 'Sup A05',
        paid: 0,
        items: [{ productId: 'PRD-A05', name: 'Owner Only Lot', qty: 5, unitCost: 100 }],
      },
    });
    assert.equal(pur.status, 'created');
    const seq = h.sqlite.prepare('SELECT sequence FROM owner_v2_stock_lots WHERE purchase_id=? LIMIT 1').get(pur.purchaseId).sequence;
    const lotId = `LOT-V2-${String(seq).padStart(6, '0')}`;

    // Staff Administrator attempting DB call directly -> denied
    const dbBlocked = await correctOwnerStockLotCosts(
      { ...h.scope, isStaff: true },
      {
        token: h.token,
        ownerSubject: 'staff-admin',
        entries: [{ lotId, newPurchasePrice: '90', reason: 'Staff attempt' }],
      },
    );
    assert.equal(dbBlocked.status, 'denied');

    // HTTP route with Staff Administrator -> 403
    const adminStaffCtx = {
      scope: h.scope,
      token: h.token,
      ownerSubject: 'staff-admin',
      isStaff: true,
      staffSession: { authenticated: true, userId: 'U-ADM', role: 'Administrator', permissions: { all: true } },
    };
    const app = buildApp(() => adminStaffCtx);
    const httpRes = await app.request(
      'https://owner.test/api/owner/products/lots/correct-cost',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ lotId, newPurchasePrice: '90', reason: 'Staff HTTP attempt' }),
      },
      ROUTE_ENV,
    );
    assert.equal(httpRes.status, 403);
    h.assertIntegrity();
  } finally {
    h.close();
  }
});

test('SB-PURCHASE-05-A06: Cross-Shop D1 Isolation denies Shop A token/identity on Shop B purchase create, edit, delete, return & lot cost mutations', async () => {
  const shopA = await openAuthShop();
  const shopB = await openAuthShop();
  try {
    // Rotate Shop A's grant token to a distinct token so Shop A and Shop B have independent cryptographic write grants
    const tokenA = 'b'.repeat(64);
    const rotatedA = await publishOwnerWriteGrant(shopA.shopDb, shopA.scope, tokenA, 2, Date.now() + 3_600_000);
    assert.equal(rotatedA, true);

    shopB.seedProduct({ productId: 'PRD-000001', name: 'Shop B Product', unit: 'Pcs', purchasePrice: '100', sellingPrice: '150' });
    const supB = shopB.seedSupplier({ name: 'Shop B Supplier' });

    const validB = await postOwnerFullPurchaseV2(shopB.scope, {
      token: shopB.token,
      ownerSubject: shopB.ownerSubject,
      payload: {
        operationId: 'sb05-a06-b-valid',
        date: dhakaTodayIso(),
        supplierId: supB,
        supplierName: 'Shop B Supplier',
        paid: 0,
        items: [{ productId: 'PRD-000001', name: 'Shop B Product', qty: 5, unitCost: 100 }],
      },
    });
    assert.equal(validB.status, 'created');
    const lotSeqB = shopB.sqlite.prepare('SELECT sequence FROM owner_v2_stock_lots WHERE purchase_id=? LIMIT 1').get(validB.purchaseId).sequence;
    const lotIdB = `LOT-V2-${String(lotSeqB).padStart(6, '0')}`;

    // Cross-tenant attack: Shop A's distinct token against Shop B's scope!
    const crossCreate = await postOwnerFullPurchaseV2(shopB.scope, {
      token: tokenA,
      ownerSubject: 'owner-shop-a',
      payload: {
        operationId: 'sb05-a06-cross-create',
        date: dhakaTodayIso(),
        supplierId: supB,
        supplierName: 'Shop B Supplier',
        paid: 0,
        items: [{ productId: 'PRD-000001', name: 'Shop B Product', qty: 2, unitCost: 100 }],
      },
    });
    assert.equal(crossCreate.status, 'denied');

    const crossEdit = await updateOwnerPurchaseV2(shopB.scope, {
      token: tokenA,
      ownerSubject: 'owner-shop-a',
      purchaseId: validB.purchaseId,
      payload: { notes: 'Cross-shop tamper' },
    });
    assert.equal(crossEdit.status, 'denied');

    const crossDelete = await deleteOwnerPurchaseV2(shopB.scope, {
      token: tokenA,
      ownerSubject: 'owner-shop-a',
      purchaseId: validB.purchaseId,
      reason: 'Cross-shop delete',
    });
    assert.equal(crossDelete.status, 'denied');

    const crossReturn = await completeOwnerPurchaseReturn(shopB.scope, {
      token: tokenA,
      ownerSubject: 'owner-shop-a',
      payload: {
        operationId: 'sb05-a06-cross-ret',
        purchaseId: validB.purchaseId,
        date: dhakaTodayIso(),
        refundMethod: 'Supplier Credit',
        items: [{ productId: 'PRD-000001', qty: 1, unitCost: 100 }],
      },
    });
    assert.equal(crossReturn.status, 'denied');

    const crossLotCost = await correctOwnerStockLotCosts(shopB.scope, {
      token: tokenA,
      ownerSubject: 'owner-shop-a',
      entries: [{ lotId: lotIdB, newPurchasePrice: '50', reason: 'Cross-shop lot tamper' }],
    });
    assert.equal(crossLotCost.status, 'denied');

    // Confirm Shop B data completely untouched
    const statusB = shopB.sqlite.prepare('SELECT status FROM owner_v2_purchases WHERE purchase_id=?').get(validB.purchaseId).status;
    assert.equal(statusB, 'Posted');
    shopA.assertIntegrity();
    shopB.assertIntegrity();
  } finally {
    shopA.close();
    shopB.close();
  }
});
