/**
 * SB-PURCHASE-03: Purchase RBAC Day-Windows, money.lockDate, Cost Privacy,
 * Owner-Only Audited Lot Cost Correction (P12), and Reports/Daybook Conservation (P15).
 *
 * Strictly real SQLite/D1 integration + HTTP route tests.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Hono } from 'hono';

import { openRealOwnerShopDb } from './fixtures/m03-owner-real-sqlite-harness.mjs';
import { openOwnerCashSession } from '../src/db/m03-owner-mvp-purchase.ts';
import { addOwnerBankAccount } from '../src/db/m03-owner-bank-cash.ts';
import { updateOwnerSettings } from '../src/db/m03-owner-settings.ts';
import {
  PURCHASE_EXTRA_COSTS_TOGGLE_KEY,
} from '../src/db/m05-purchase-landed-cost-engine.ts';
import {
  POSTING_LOCK_DATE_KEY,
} from '../src/db/m06-sales-guardrails.ts';
import {
  canStaffViewPurchaseCost,
  checkPurchasePostingLockDate,
  evaluatePurchaseStaffTimeWindow,
  filterPurchaseRowsByStaffViewWindow,
  stripPurchaseCostsForStaff,
} from '../src/db/m05-purchase-guardrails.ts';
import {
  deleteOwnerPurchaseV2,
  postOwnerFullPurchaseV2,
  postOwnerFullSaleV2,
} from '../src/db/m03-owner-full-transactions-v2.ts';
import {
  completeOwnerPurchaseReturn,
  deleteOwnerPurchaseReturn,
} from '../src/db/m03-owner-returns-edits.ts';
import { correctOwnerStockLotCosts } from '../src/db/m03-owner-products-master.ts';
import { saveOwnerPurchaseDraft } from '../src/db/m03-owner-import-purchase-drafts.ts';
import { loadOwnerOperationalSnapshot } from '../src/db/m03-owner-analytics-snapshot.ts';
import { projectPurchaseReport } from '../src/modules/purchase-report-read.ts';
import { projectProfitReport } from '../src/modules/profit-report-read.ts';
import { projectStockReport } from '../src/modules/stock-report-read.ts';
import { projectCashBankReport } from '../src/modules/cash-bank-report-read.ts';
import { registerOwnerFullTransactionsV2Routes } from '../src/modules/m06-owner-full-transactions-v2-routes.ts';
import { registerOwnerReturnsEditsRoutes } from '../src/modules/m07-owner-returns-edits-routes.ts';
import { registerOwnerProductsMasterRoutes } from '../src/modules/m05-owner-products-master-routes.ts';
import { registerOwnerImportDraftsRoutes } from '../src/modules/m05-owner-import-drafts-routes.ts';
import {
  evaluateStaffRouteAccess,
  resolveStaffRouteRequirement,
} from '../src/auth/m04-staff-rbac-policy.ts';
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

async function openPurchaseGuardrailShop() {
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

const ROUTE_ENV = {
  OWNER_FULL_TRANSACTIONS_V2_ENABLED: 'true',
  OWNER_RETURNS_EDITS_ENABLED: 'true',
  OWNER_PRODUCTS_MASTER_ENABLED: 'true',
  OWNER_CLEAN_PRODUCTS_ENABLED: 'true',
  OWNER_IMPORT_DRAFTS_ENABLED: 'true',
  OWNER_WRITE_GRANTS_ENABLED: 'true',
};

test('SB-PURCHASE-03-01 (RBAC Policy): v2/purchases/delete, lots/correct-cost(s) ownerOnly, lots/update-price products:edit', () => {
  assert.deepEqual(resolveStaffRouteRequirement('POST', '/api/owner/v2/purchases/delete'), {
    ownerOnly: false,
    module: 'purchases',
    action: 'delete',
  });
  assert.deepEqual(resolveStaffRouteRequirement('POST', '/api/owner/products/lots/correct-cost'), {
    ownerOnly: true,
    module: null,
    action: null,
  });
  assert.deepEqual(resolveStaffRouteRequirement('POST', '/api/owner/products/lots/correct-costs'), {
    ownerOnly: true,
    module: null,
    action: null,
  });
  assert.deepEqual(resolveStaffRouteRequirement('POST', '/api/owner/products/lots/update-price'), {
    ownerOnly: false,
    module: 'products',
    action: 'edit',
  });
  assert.deepEqual(resolveStaffRouteRequirement('POST', '/api/owner/purchase-drafts/delete'), {
    ownerOnly: false,
    module: 'purchases',
    action: 'delete',
  });

  const adminStaff = { authenticated: true, userId: 'U-ADM', role: 'Administrator', permissions: { all: true } };
  assert.equal(evaluateStaffRouteAccess('POST', '/api/owner/products/lots/correct-cost', adminStaff).allowed, false);
  assert.equal(evaluateStaffRouteAccess('POST', '/api/owner/products/lots/correct-costs', adminStaff).allowed, false);

  const clerkNoEdit = { authenticated: true, userId: 'U-1', role: 'Clerk', permissions: { products: { view: true, edit: false } } };
  const clerkEdit = { authenticated: true, userId: 'U-2', role: 'Clerk', permissions: { products: { view: true, edit: true } } };
  assert.equal(evaluateStaffRouteAccess('POST', '/api/owner/products/lots/update-price', clerkNoEdit).allowed, false);
  assert.equal(evaluateStaffRouteAccess('POST', '/api/owner/products/lots/update-price', clerkEdit).allowed, true);
});

test('SB-PURCHASE-03-02 (P14 Day-Windows): Staff View/Edit/Delete day-windows on Purchases, Purchase Returns & Purchase Drafts', async () => {
  const h = await openPurchaseGuardrailShop();
  try {
    h.seedProduct({ productId: 'PRD-000001', name: 'Tile', unit: 'Pcs', purchasePrice: '100', sellingPrice: '160' });
    const supId = h.seedSupplier({ name: 'Window Sup' });
    h.seedOpenCashSession();

    const today = dhakaTodayIso();
    const recentDate = isoDaysAgo(2, today);
    const oldDate = isoDaysAgo(20, today);

    const pRecent = await postOwnerFullPurchaseV2(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sb03-win-recent', date: recentDate, supplierId: supId, supplierName: 'Window Sup',
        paid: 0, items: [{ productId: 'PRD-000001', name: 'Tile', qty: 5, unitCost: 100 }],
      },
    });
    const pOld = await postOwnerFullPurchaseV2(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sb03-win-old', date: oldDate, supplierId: supId, supplierName: 'Window Sup',
        paid: 0, items: [{ productId: 'PRD-000001', name: 'Tile', qty: 5, unitCost: 100 }],
      },
    });
    assert.equal(pRecent.status, 'created');
    assert.equal(pOld.status, 'created');

    // Old and recent purchase returns
    const prRecent = await completeOwnerPurchaseReturn(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: { operationId: 'sb03-pr-rec', purchaseId: pRecent.purchaseId, date: recentDate, refundMethod: 'Supplier Credit', items: [{ productId: 'PRD-000001', qty: 1, unitCost: 100 }] },
    });
    const prOld = await completeOwnerPurchaseReturn(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: { operationId: 'sb03-pr-old', purchaseId: pOld.purchaseId, date: oldDate, refundMethod: 'Supplier Credit', items: [{ productId: 'PRD-000001', qty: 1, unitCost: 100 }] },
    });
    assert.equal(prRecent.status, 'created');
    assert.equal(prOld.status, 'created');

    // Old and recent purchase drafts
    const dRecent = await saveOwnerPurchaseDraft(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: { draftId: 'PDR-REC-01', supplierId: supId, supplierName: 'Window Sup', purchaseDate: recentDate, items: [{ productId: 'PRD-000001', qty: 2, unitCost: 100 }] },
    });
    const dOld = await saveOwnerPurchaseDraft(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: { draftId: 'PDR-OLD-01', supplierId: supId, supplierName: 'Window Sup', purchaseDate: oldDate, items: [{ productId: 'PRD-000001', qty: 2, unitCost: 100 }] },
    });
    assert.equal(dRecent.status, 'saved');
    assert.equal(dOld.status, 'saved');

    const staffCtx = {
      scope: h.scope,
      token: h.token,
      ownerSubject: 'staff-buyer',
      isStaff: true,
      staffSession: {
        authenticated: true,
        userId: 'USR-BUY-1',
        role: 'PurchaseClerk',
        permissions: {
          purchases: { view: '7', add: true, edit: '7', delete: '3' },
        },
      },
    };
    const ownerCtx = { scope: h.scope, token: h.token, ownerSubject: h.ownerSubject, isStaff: false };
    let activeCtx = staffCtx;
    const app = buildApp(() => activeCtx);

    // Pure window helper checks
    assert.equal(evaluatePurchaseStaffTimeWindow(staffCtx, 'purchases', 'view', recentDate, today).allowed, true);
    assert.equal(evaluatePurchaseStaffTimeWindow(staffCtx, 'purchases', 'view', oldDate, today).allowed, false);
    assert.equal(filterPurchaseRowsByStaffViewWindow(staffCtx, 'purchases', [{ d: recentDate }, { d: oldDate }], (r) => r.d, today).length, 1);

    // GET /api/owner/v2/purchases filters old purchase for Staff (7-day window)
    const listStaff = await (await app.request('https://owner.test/api/owner/v2/purchases', { method: 'GET' }, ROUTE_ENV)).json();
    assert.equal(listStaff.success, true);
    assert.deepEqual(listStaff.data.purchases.map((p) => p.purchaseId), [pRecent.purchaseId]);

    // POST /api/owner/purchases/update blocks Staff editing 20-day-old purchase
    const editOld = await app.request('https://owner.test/api/owner/purchases/update', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ purchaseId: pOld.purchaseId, payload: { notes: 'Late edit' } }),
    }, ROUTE_ENV);
    assert.equal(editOld.status, 403);
    assert.equal((await editOld.json()).code, 'STAFF_EDIT_WINDOW_DENIED');

    // POST /api/owner/v2/purchases/delete blocks Staff deleting 20-day-old purchase
    const delOld = await app.request('https://owner.test/api/owner/v2/purchases/delete', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ purchaseId: pOld.purchaseId, reason: 'Old delete' }),
    }, ROUTE_ENV);
    assert.equal(delOld.status, 403);
    assert.equal((await delOld.json()).code, 'STAFF_DELETE_WINDOW_DENIED');

    // GET /api/owner/purchase-returns filters out old return for Staff; detail returns 403
    const prList = await (await app.request('https://owner.test/api/owner/purchase-returns', { method: 'GET' }, ROUTE_ENV)).json();
    assert.deepEqual(prList.data.map((r) => r.returnId), [prRecent.returnId]);
    const prDetailOld = await app.request(`https://owner.test/api/owner/purchase-returns/${prOld.returnId}`, { method: 'GET' }, ROUTE_ENV);
    assert.equal(prDetailOld.status, 403);
    const prDelOld = await app.request('https://owner.test/api/owner/purchase-returns/delete', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ returnId: prOld.returnId, reason: 'Old ret del' }),
    }, ROUTE_ENV);
    assert.equal(prDelOld.status, 403);

    // Purchase Drafts view & status edit/delete windows
    const draftsList = await (await app.request('https://owner.test/api/owner/purchase-drafts', { method: 'GET' }, ROUTE_ENV)).json();
    assert.deepEqual(draftsList.data.drafts.map((d) => d.draftId), ['PDR-REC-01']);
    const draftDelOld = await app.request('https://owner.test/api/owner/purchase-drafts/status', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ draftId: 'PDR-OLD-01', nextStatus: 'Deleted' }),
    }, ROUTE_ENV);
    assert.equal(draftDelOld.status, 403);

    // Owner sees all purchases, returns, and drafts
    activeCtx = ownerCtx;
    const listOwner = await (await app.request('https://owner.test/api/owner/v2/purchases', { method: 'GET' }, ROUTE_ENV)).json();
    assert.equal(listOwner.data.purchases.length, 2);
    h.assertIntegrity();
  } finally {
    h.close();
  }
});

test('SB-PURCHASE-03-03 (P14 money.lockDate): Staff hard-blocked (403) and Owner requires overrideLockDate=true with LOCK_DATE_OVERRIDE audit', async () => {
  const h = await openPurchaseGuardrailShop();
  try {
    h.seedProduct({ productId: 'PRD-000001', name: 'Cement', unit: 'Bag', purchasePrice: '500', sellingPrice: '600' });
    const supId = h.seedSupplier({ name: 'Lock Sup' });
    h.seedOpenCashSession();

    // Seed an existing purchase on 2026-12-10 before setting lockDate = 2026-12-15
    const seededPur = await postOwnerFullPurchaseV2(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sb03-ld-seed', date: '2026-12-10', supplierId: supId, supplierName: 'Lock Sup',
        paid: 0, items: [{ productId: 'PRD-000001', name: 'Cement', qty: 10, unitCost: 500 }],
      },
    });
    assert.equal(seededPur.status, 'created');
    const lotSeq = h.sqlite.prepare('SELECT sequence FROM owner_v2_stock_lots WHERE purchase_id=?').get(seededPur.purchaseId).sequence;
    const lotId = `LOT-V2-${String(lotSeq).padStart(6, '0')}`;

    // Lock period <= 2026-12-15
    assert.equal((await updateOwnerSettings(h.scope, {
      token: h.token,
      payload: { [POSTING_LOCK_DATE_KEY]: '2026-12-15' },
    })).status, 'saved');

    const staffCtx = {
      scope: h.scope,
      token: h.token,
      ownerSubject: 'staff-1',
      isStaff: true,
      staffSession: {
        authenticated: true, userId: 'USR-1', role: 'Manager',
        permissions: { purchases: { view: 'unlimited', add: true, edit: 'unlimited', delete: 'unlimited' } },
      },
    };
    const ownerCtx = { scope: h.scope, token: h.token, ownerSubject: h.ownerSubject, isStaff: false };
    let activeCtx = staffCtx;
    const app = buildApp(() => activeCtx);

    // Direct helper check: Staff blocked even with overrideLockDate=true
    const staffCheck = await checkPurchasePostingLockDate(h.shopDb, staffCtx, '2026-12-15', { overrideLockDate: true });
    assert.equal(staffCheck.allowed, false);
    assert.equal(staffCheck.status, 403);
    assert.equal(staffCheck.code, 'LOCK_DATE_BLOCKED');

    // 1. Staff blocked (403) on Purchase Create, Edit, Delete, and Purchase Return on/before lockDate
    const stCreate = await app.request('https://owner.test/api/owner/v2/purchases', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        operationId: 'sb03-ld-st-create', date: '2026-12-15', supplierId: supId, supplierName: 'Lock Sup',
        overrideLockDate: true, paid: 0, items: [{ productId: 'PRD-000001', name: 'Cement', qty: 2, unitCost: 500 }],
      }),
    }, ROUTE_ENV);
    assert.equal(stCreate.status, 403);
    assert.equal((await stCreate.json()).code, 'LOCK_DATE_BLOCKED');

    const stEdit = await app.request('https://owner.test/api/owner/purchases/update', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ purchaseId: seededPur.purchaseId, overrideLockDate: true, payload: { notes: 'Staff locked edit' } }),
    }, ROUTE_ENV);
    assert.equal(stEdit.status, 403);

    const stDel = await app.request('https://owner.test/api/owner/v2/purchases/delete', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ purchaseId: seededPur.purchaseId, overrideLockDate: true, reason: 'Staff locked del' }),
    }, ROUTE_ENV);
    assert.equal(stDel.status, 403);

    const stRet = await app.request('https://owner.test/api/owner/purchase-returns', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        operationId: 'sb03-ld-st-ret', purchaseId: seededPur.purchaseId, date: '2026-12-12',
        overrideLockDate: true, refundMethod: 'Supplier Credit', items: [{ productId: 'PRD-000001', qty: 1, unitCost: 500 }],
      }),
    }, ROUTE_ENV);
    assert.equal(stRet.status, 403);

    // 2. Owner blocked by default (409 LOCK_DATE_WARNING), succeeds with overrideLockDate: true + writes LOCK_DATE_OVERRIDE audit!
    activeCtx = ownerCtx;
    const ownCreateWarn = await app.request('https://owner.test/api/owner/v2/purchases', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        operationId: 'sb03-ld-own-create', date: '2026-12-14', supplierId: supId, supplierName: 'Lock Sup',
        paid: 0, items: [{ productId: 'PRD-000001', name: 'Cement', qty: 2, unitCost: 500 }],
      }),
    }, ROUTE_ENV);
    assert.equal(ownCreateWarn.status, 409);
    assert.equal((await ownCreateWarn.json()).code, 'LOCK_DATE_WARNING');

    const ownCreateOk = await app.request('https://owner.test/api/owner/v2/purchases', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        operationId: 'sb03-ld-own-create', date: '2026-12-14', supplierId: supId, supplierName: 'Lock Sup',
        overrideLockDate: true, overrideReason: 'Backdated tax invoice',
        paid: 0, items: [{ productId: 'PRD-000001', name: 'Cement', qty: 2, unitCost: 500 }],
      }),
    }, ROUTE_ENV);
    assert.equal(ownCreateOk.status, 201);
    const createdLockedPurId = (await ownCreateOk.json()).data.purchaseId;

    // Owner Purchase Return & Return Delete with lockDate warning -> override
    const ownRetOk = await app.request('https://owner.test/api/owner/purchase-returns', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        operationId: 'sb03-ld-own-ret', purchaseId: seededPur.purchaseId, date: '2026-12-12',
        overrideLockDate: true, overrideReason: 'Audit adjustment',
        refundMethod: 'Supplier Credit', items: [{ productId: 'PRD-000001', qty: 1, unitCost: 500 }],
      }),
    }, ROUTE_ENV);
    assert.equal(ownRetOk.status, 201);
    const lockedRetId = (await ownRetOk.json()).data.returnId;

    const ownRetDelWarn = await app.request('https://owner.test/api/owner/purchase-returns/delete', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ returnId: lockedRetId, reason: 'Undo' }),
    }, ROUTE_ENV);
    assert.equal(ownRetDelWarn.status, 409);
    assert.equal((await ownRetDelWarn.json()).code, 'LOCK_DATE_WARNING');

    const ownRetDelOk = await app.request('https://owner.test/api/owner/purchase-returns/delete', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ returnId: lockedRetId, overrideLockDate: true, reason: 'Owner undo' }),
    }, ROUTE_ENV);
    assert.equal(ownRetDelOk.status, 200);

    // Owner Purchase Delete with lockDate warning -> override
    const ownDelWarn = await app.request('https://owner.test/api/owner/v2/purchases/delete', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ purchaseId: createdLockedPurId, reason: 'Remove test' }),
    }, ROUTE_ENV);
    assert.equal(ownDelWarn.status, 409);
    const ownDelOk = await app.request('https://owner.test/api/owner/v2/purchases/delete', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ purchaseId: createdLockedPurId, overrideLockDate: true, reason: 'Owner remove' }),
    }, ROUTE_ENV);
    assert.equal(ownDelOk.status, 200);

    // Owner Lot Cost Correction on locked lot warns (409) then succeeds with overrideLockDate: true
    const lotWarn = await app.request('https://owner.test/api/owner/products/lots/correct-cost', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ lotId, newPurchasePrice: '520', reason: 'Freight invoice arrived' }),
    }, ROUTE_ENV);
    assert.equal(lotWarn.status, 409);
    assert.equal((await lotWarn.json()).code, 'LOCK_DATE_WARNING');

    const lotOk = await app.request('https://owner.test/api/owner/products/lots/correct-cost', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ lotId, newPurchasePrice: '520', reason: 'Freight invoice arrived', overrideLockDate: true }),
    }, ROUTE_ENV);
    assert.equal(lotOk.status, 200);

    // Verify immutable LOCK_DATE_OVERRIDE audit events were recorded
    const auditRows = h.sqlite.prepare("SELECT action, reference_id FROM owner_audit_events WHERE action = 'LOCK_DATE_OVERRIDE'").all();
    assert.ok(auditRows.length >= 5, `Expected >= 5 LOCK_DATE_OVERRIDE audit rows, got ${auditRows.length}`);
    h.assertIntegrity();
  } finally {
    h.close();
  }
});

test('SB-PURCHASE-03-04 (P14 Cost Privacy): stripPurchaseCostsForStaff strips all cost/landed/margin fields for Staff lacking cost permission', async () => {
  const sample = {
    purchaseId: 'PUR-V2-1',
    extraCostTotal: 200,
    items: [
      {
        productId: 'PRD-000001',
        qty: 5,
        unitCost: 100,
        effectiveUnitCost: 110,
        allocatedExtraCost: 50,
        landedTotal: 550,
        purchasePrice: 110,
        margin: 25,
        sellingPrice: 150,
      },
    ],
  };
  const stripped = stripPurchaseCostsForStaff(sample);
  assert.equal(stripped.purchaseId, 'PUR-V2-1');
  assert.equal('extraCostTotal' in stripped, false);
  assert.equal(stripped.items[0].sellingPrice, 150);
  for (const k of ['unitCost', 'effectiveUnitCost', 'allocatedExtraCost', 'landedTotal', 'purchasePrice', 'margin']) {
    assert.equal(k in stripped.items[0], false, `Expected ${k} to be stripped`);
  }

  const h = await openPurchaseGuardrailShop();
  try {
    h.seedProduct({ productId: 'PRD-000001', name: 'Paint', unit: 'Ltr', purchasePrice: '400', sellingPrice: '550' });
    const supId = h.seedSupplier({ name: 'Privacy Sup' });
    h.seedOpenCashSession();
    const pur = await postOwnerFullPurchaseV2(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sb03-priv-pur', date: dhakaTodayIso(), supplierId: supId, supplierName: 'Privacy Sup',
        paid: 0, items: [{ productId: 'PRD-000001', name: 'Paint', qty: 4, unitCost: 400, sellingPrice: 550 }],
      },
    });
    assert.equal(pur.status, 'created');

    const cashierNoCost = {
      scope: h.scope, token: h.token, ownerSubject: 'cashier-1', isStaff: true,
      staffSession: { authenticated: true, userId: 'U-C', role: 'Cashier', permissions: { pos: { view: true, add: true }, products: { view: true } } },
    };
    const buyerRestrictedCost = {
      scope: h.scope, token: h.token, ownerSubject: 'buyer-1', isStaff: true,
      staffSession: { authenticated: true, userId: 'U-B', role: 'Buyer', permissions: { purchases: { view: true, viewCost: false } } },
    };
    const ownerCtx = { scope: h.scope, token: h.token, ownerSubject: h.ownerSubject, isStaff: false };

    assert.equal(canStaffViewPurchaseCost(cashierNoCost), false);
    assert.equal(canStaffViewPurchaseCost(buyerRestrictedCost), false);
    assert.equal(canStaffViewPurchaseCost(ownerCtx), true);

    let activeCtx = cashierNoCost;
    const app = buildApp(() => activeCtx);

    // Cashier reading product lots gets unitSell but NO unitCost
    const lotsRes = await (await app.request('https://owner.test/api/owner/products/PRD-000001/lots', { method: 'GET' }, ROUTE_ENV)).json();
    assert.equal(lotsRes.success, true);
    assert.equal(lotsRes.data.length, 1);
    assert.equal('unitCost' in lotsRes.data[0], false);
    assert.equal(lotsRes.data[0].unitSell, 550);

    // Restricted buyer reading purchases gets stripped item unitCost
    activeCtx = buyerRestrictedCost;
    const purRes = await (await app.request('https://owner.test/api/owner/v2/purchases', { method: 'GET' }, ROUTE_ENV)).json();
    assert.equal(purRes.success, true);
    assert.equal('unitCost' in purRes.data.purchases[0].items[0], false);

    // Owner receives full unitCost
    activeCtx = ownerCtx;
    const ownerLots = await (await app.request('https://owner.test/api/owner/products/PRD-000001/lots', { method: 'GET' }, ROUTE_ENV)).json();
    assert.equal(ownerLots.data[0].unitCost, 400);
    h.assertIntegrity();
  } finally {
    h.close();
  }
});

test('SB-PURCHASE-03-05 (P12 Audited Lot Cost Edit): Owner-only enforcement, owner_lot_cost_audit_events COGS variance, and 0 closed-sale mutation', async () => {
  const h = await openPurchaseGuardrailShop();
  try {
    h.seedProduct({ productId: 'PRD-000001', name: 'Cable', unit: 'Roll', purchasePrice: '100', sellingPrice: '180' });
    const supId = h.seedSupplier({ name: 'Lot Audit Sup' });
    h.seedOpenCashSession();

    const pur = await postOwnerFullPurchaseV2(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sb03-p12-pur', date: dhakaTodayIso(), supplierId: supId, supplierName: 'Lot Audit Sup',
        paid: 0, items: [{ productId: 'PRD-000001', name: 'Cable', qty: 10, unitCost: 100 }],
      },
    });
    const sale = await postOwnerFullSaleV2(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sb03-p12-sale', date: dhakaTodayIso(), paid: 720, paymentMethod: 'Cash',
        items: [{ productId: 'PRD-000001', name: 'Cable', qty: 4, unitPrice: 180 }],
      },
    });
    assert.equal(pur.status, 'created');
    assert.equal(sale.status, 'created');

    const lotSeq = h.sqlite.prepare('SELECT sequence FROM owner_v2_stock_lots WHERE purchase_id=?').get(pur.purchaseId).sequence;
    const lotId = `LOT-V2-${String(lotSeq).padStart(6, '0')}`;
    const origSaleCogs = h.sqlite.prepare('SELECT cogs_paisa FROM owner_v2_sales WHERE invoice_id=?').get(sale.invoiceId).cogs_paisa;
    assert.equal(origSaleCogs, 40000);

    // Staff blocked at route level (defense-in-depth 403 OWNER_ONLY)
    let activeCtx = {
      scope: h.scope, token: h.token, ownerSubject: 'staff-mgr', isStaff: true,
      staffSession: { authenticated: true, userId: 'U-M', role: 'Manager', permissions: { products: { view: true, edit: true } } },
    };
    const app = buildApp(() => activeCtx);
    const staffTry = await app.request('https://owner.test/api/owner/products/lots/correct-cost', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ lotId, newPurchasePrice: '125', reason: 'Staff try' }),
    }, ROUTE_ENV);
    assert.equal(staffTry.status, 403);
    assert.equal((await staffTry.json()).code, 'OWNER_ONLY');

    // Owner with short reason (< 3 chars) rejected (400)
    activeCtx = { scope: h.scope, token: h.token, ownerSubject: h.ownerSubject, isStaff: false };
    const shortReason = await app.request('https://owner.test/api/owner/products/lots/correct-cost', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ lotId, newPurchasePrice: '125', reason: 'ok' }),
    }, ROUTE_ENV);
    assert.equal(shortReason.status, 400);

    // Owner corrects lot cost 100 -> 125 (sold=4 -> COGS variance = +10000 paisa = +৳100)
    const okRes = await app.request('https://owner.test/api/owner/products/lots/correct-cost', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ lotId, newPurchasePrice: '125', reason: 'Supplier revised landed cost' }),
    }, ROUTE_ENV);
    assert.equal(okRes.status, 200);

    // Verify lot updated, owner_lot_cost_audit_events written, and historical closed sale UNMUTATED
    assert.equal(h.sqlite.prepare('SELECT unit_cost_paisa FROM owner_v2_stock_lots WHERE sequence=?').get(lotSeq).unit_cost_paisa, 12500);
    const lca = h.sqlite.prepare('SELECT old_unit_cost_paisa, new_unit_cost_paisa, remaining_micro, sold_micro, cogs_variance_paisa FROM owner_lot_cost_audit_events WHERE lot_origin=? AND lot_sequence=?').get('v2', lotSeq);
    assert.ok(lca, 'Expected owner_lot_cost_audit_events row to be written');
    assert.equal(lca.old_unit_cost_paisa, 10000);
    assert.equal(lca.new_unit_cost_paisa, 12500);
    assert.equal(lca.remaining_micro, 6_000_000);
    assert.equal(lca.sold_micro, 4_000_000);
    assert.equal(lca.cogs_variance_paisa, 10000);
    assert.equal(h.sqlite.prepare('SELECT cogs_paisa FROM owner_v2_sales WHERE invoice_id=?').get(sale.invoiceId).cogs_paisa, origSaleCogs);
    h.assertIntegrity();
  } finally {
    h.close();
  }
});

test('SB-PURCHASE-03-06 (P15 Reports & Daybook Conservation): Net Purchases, Landed Inventory Valuation, Landed FIFO COGS, 0 Operating Expense double-count & 0 Supplier Payable pollution', async () => {
  const h = await openPurchaseGuardrailShop();
  try {
    h.seedProduct({ productId: 'PRD-000001', name: 'Basin', unit: 'Pcs', purchasePrice: '100', sellingPrice: '150' });
    const supId = h.seedSupplier({ name: 'Conservation Sup' });
    const today = dhakaTodayIso();

    await openOwnerCashSession(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, operationId: crypto.randomUUID(), openingCash: '5000', notes: 'P15',
    });
    const bank = await addOwnerBankAccount(h.scope, {
      token: h.token, payload: { accountName: 'P15 Bank', bankName: 'DBBL', accountType: 'Bank', openingBalance: '5000' },
    });
    assert.equal(bank.status, 'created');
    assert.equal((await updateOwnerSettings(h.scope, {
      token: h.token, payload: { [PURCHASE_EXTRA_COSTS_TOGGLE_KEY]: true },
    })).status, 'saved');

    // 1. Purchase #1: 10 pcs @ ৳100 (৳1000), discount ৳100 => Net Invoice ৳900 (Paid ৳400 Cash, Due ৳500)
    //    Extra Cost: Transport ৳100 paid Cash => Landed total ৳1000 => Effective Landed Unit Cost = ৳100/pc
    const p1 = await postOwnerFullPurchaseV2(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sb03-p15-p1', date: today, supplierId: supId, supplierName: 'Conservation Sup',
        discount: 100, paid: 400, paymentMethod: 'Cash',
        extraCosts: [{ category: 'Transport', amount: 100, method: 'Cash', payeeName: 'Truck Co' }],
        items: [{ productId: 'PRD-000001', name: 'Basin', qty: 10, unitCost: 100 }],
      },
    });
    assert.equal(p1.status, 'created');

    // 2. Purchase #2 (voided): 5 pcs @ ৳200 (৳1000) -> Voided! Must be excluded from Net Purchases.
    const p2 = await postOwnerFullPurchaseV2(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sb03-p15-p2', date: today, supplierId: supId, supplierName: 'Conservation Sup',
        paid: 0, items: [{ productId: 'PRD-000001', name: 'Basin', qty: 5, unitCost: 200 }],
      },
    });
    assert.equal(p2.status, 'created');
    assert.equal((await deleteOwnerPurchaseV2(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, purchaseId: p2.purchaseId, reason: 'Voided duplicate',
    })).status, 'deleted');

    // 3. POS FIFO Sale: 4 pcs @ ৳150 (৳600 Cash) -> draws from p1 lot @ Landed Unit Cost ৳100 => COGS = ৳400!
    const s1 = await postOwnerFullSaleV2(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sb03-p15-s1', date: today, paid: 600, paymentMethod: 'Cash',
        items: [{ productId: 'PRD-000001', name: 'Basin', qty: 4, unitPrice: 150 }],
      },
    });
    assert.equal(s1.status, 'created');

    // 4. Partial Purchase Return (active): 2 pcs on p1
    //    - Supplier Invoice Credit = 2/10 * ৳900 = ৳180 -> Due-First reduces Supplier Due ৳500 -> ৳320
    //    - Prorated Landed Cost = 2/10 * ৳100 = ৳20 -> reversed to Cash!
    const prActive = await completeOwnerPurchaseReturn(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sb03-p15-pr1', purchaseId: p1.purchaseId, date: today, refundMethod: 'Cash',
        items: [{ productId: 'PRD-000001', qty: 2, unitCost: 90 }],
      },
    });
    assert.equal(prActive.status, 'created');

    // 5. Second Purchase Return -> Deleted! Must NOT reduce Net Purchases.
    const prDel = await completeOwnerPurchaseReturn(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sb03-p15-pr2', purchaseId: p1.purchaseId, date: today, refundMethod: 'Cash',
        items: [{ productId: 'PRD-000001', qty: 1, unitCost: 90 }],
      },
    });
    assert.equal(prDel.status, 'created');
    assert.equal((await deleteOwnerPurchaseReturn(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, returnId: prDel.returnId, reason: 'Undo test return',
    })).status, 'deleted');

    // Load live operational snapshot and project all reports
    const snap = await loadOwnerOperationalSnapshot(h.shopDb, { today });
    const range = { from: today, to: today };
    const purRep = projectPurchaseReport(snap, range, today);
    const profRep = projectProfitReport(snap, range, today);
    const stockRep = projectStockReport(snap);
    const cbRep = projectCashBankReport(snap, range, today);

    // Purchase Report Conservation (F-01: Voided p2 excluded, Deleted prDel excluded, V2 prActive matched,
    // and reversed landed cost ৳20 subtracted from Extra Cost so extraCosts=80, landedPurchases=800 === Stock 400 + COGS 400!)
    assert.equal(purRep.totals.purchases, 1);
    assert.equal(purRep.totals.grossPurchases, 900);
    assert.equal(purRep.totals.returned, 180);
    assert.equal(purRep.totals.netPurchases, 720);
    assert.equal(purRep.totals.due, 320); // 500 - 180 Due-First (not double-subtracted!)
    assert.equal(purRep.totals.extraCosts, 80);
    assert.equal(purRep.totals.landedPurchases, 800);

    // Inventory Valuation reflects capitalized Landed Unit Cost (4 unsold pcs x ৳100 = ৳400)
    assert.equal(stockRep.totals.inventoryValue, 400);
    assert.equal(purRep.totals.landedPurchases, stockRep.totals.inventoryValue + profRep.totals.cogs);

    // Profit Report: Landed FIFO COGS = ৳400, Gross Profit = ৳200, Operating Expenses = 0 (no double-count of Transport!)
    assert.equal(profRep.totals.netRevenue, 600);
    assert.equal(profRep.totals.cogs, 400);
    assert.equal(profRep.totals.grossProfit, 200);
    assert.equal(profRep.totals.expenses, 0);
    assert.equal(profRep.totals.netProfit, 200);

    // Supplier Master Payable is strictly ৳320 (never polluted by ৳100 Cash Transport!)
    const supDuePaisa = h.sqlite.prepare('SELECT current_due_paisa FROM owner_supplier_master WHERE supplier_id=?').get(supId).current_due_paisa;
    assert.equal(supDuePaisa, 32000);

    // Cash Book net balance: 5000 opening - 400 purchase paid - 100 transport + 600 sale + 20 transport return = 5120
    assert.equal(cbRep.cash.closing, 5120);
    h.assertIntegrity();
  } finally {
    h.close();
  }
});


test('SB-PURCHASE-03-RB1-01 (F-01): 100% full purchase return with extra costs yields 0 netPurchases, 0 extraCosts, and 0 landedPurchases', async () => {
  const h = await openPurchaseGuardrailShop();
  try {
    h.seedProduct({ productId: 'PRD-000001', name: 'Pipe', unit: 'Pcs', purchasePrice: '100', sellingPrice: '150' });
    const supId = h.seedSupplier({ name: 'RB1 F01 Sup' });
    const today = dhakaTodayIso();
    await openOwnerCashSession(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, operationId: crypto.randomUUID(), openingCash: '5000', notes: 'RB1-F01',
    });
    assert.equal((await updateOwnerSettings(h.scope, {
      token: h.token, payload: { [PURCHASE_EXTRA_COSTS_TOGGLE_KEY]: true },
    })).status, 'saved');

    const p = await postOwnerFullPurchaseV2(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sb03-rb1-f01-p', date: today, supplierId: supId, supplierName: 'RB1 F01 Sup',
        paid: 500, paymentMethod: 'Cash',
        extraCosts: [{ category: 'Transport', amount: 100, method: 'Cash' }],
        items: [{ productId: 'PRD-000001', name: 'Pipe', qty: 5, unitCost: 100 }],
      },
    });
    assert.equal(p.status, 'created');
    const pr = await completeOwnerPurchaseReturn(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sb03-rb1-f01-ret', purchaseId: p.purchaseId, date: today, refundMethod: 'Cash',
        items: [{ productId: 'PRD-000001', qty: 5, unitCost: 100 }],
      },
    });
    assert.equal(pr.status, 'created');
    assert.equal(pr.landedCostReversed, 100);

    const snap = await loadOwnerOperationalSnapshot(h.shopDb, { today });
    const purRep = projectPurchaseReport(snap, { from: today, to: today }, today);
    const stockRep = projectStockReport(snap);
    assert.equal(purRep.totals.netPurchases, 0);
    assert.equal(purRep.totals.extraCosts, undefined);
    assert.equal(purRep.totals.landedPurchases, undefined);
    assert.equal(stockRep.totals.inventoryValue, 0);
    h.assertIntegrity();
  } finally {
    h.close();
  }
});

test('SB-PURCHASE-03-RB1-02 (F-02): Staff cannot backdate a recent purchase or draft outside their edit day-window', async () => {
  const h = await openPurchaseGuardrailShop();
  try {
    h.seedProduct({ productId: 'PRD-000001', name: 'Valve', unit: 'Pcs', purchasePrice: '100', sellingPrice: '150' });
    const supId = h.seedSupplier({ name: 'RB1 F02 Sup' });
    h.seedOpenCashSession();
    const today = dhakaTodayIso();
    const backdate60 = isoDaysAgo(60, today);

    const pur = await postOwnerFullPurchaseV2(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sb03-rb1-f02-p', date: today, supplierId: supId, supplierName: 'RB1 F02 Sup',
        paid: 0, items: [{ productId: 'PRD-000001', name: 'Valve', qty: 3, unitCost: 100 }],
      },
    });
    assert.equal(pur.status, 'created');
    assert.equal((await saveOwnerPurchaseDraft(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: { draftId: 'PDR-RB1-F02', supplierId: supId, supplierName: 'RB1 F02 Sup', purchaseDate: today, items: [{ productId: 'PRD-000001', qty: 2, unitCost: 100 }] },
    })).status, 'saved');

    const staffCtx = {
      scope: h.scope, token: h.token, ownerSubject: 'staff-buyer', isStaff: true,
      staffSession: {
        authenticated: true, userId: 'U-BUY', role: 'Buyer',
        permissions: { purchases: { view: '7', add: true, edit: '7', delete: '3' } },
      },
    };
    const app = buildApp(() => staffCtx);

    const purBackdate = await app.request('https://owner.test/api/owner/purchases/update', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ purchaseId: pur.purchaseId, payload: { date: backdate60, notes: 'Attempt backdate' } }),
    }, ROUTE_ENV);
    assert.equal(purBackdate.status, 403);
    assert.equal((await purBackdate.json()).code, 'STAFF_EDIT_WINDOW_DENIED');

    const draftBackdate = await app.request('https://owner.test/api/owner/purchase-drafts', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        draftId: 'PDR-RB1-F02', supplierId: supId, supplierName: 'RB1 F02 Sup',
        purchaseDate: backdate60, items: [{ productId: 'PRD-000001', qty: 2, unitCost: 100 }],
      }),
    }, ROUTE_ENV);
    assert.equal(draftBackdate.status, 403);
    assert.equal((await draftBackdate.json()).code, 'STAFF_EDIT_WINDOW_DENIED');
    h.assertIntegrity();
  } finally {
    h.close();
  }
});

test('SB-PURCHASE-03-RB1-03 (F-03 & F-04): correctOwnerStockLotCosts excludes returned qty from soldMicro, rejects duplicate bulk lotIds & Staff scope, and strips indirect cost keys', async () => {
  const indirect = stripPurchaseCostsForStaff({
    lotId: 'LOT-V2-000001',
    qty: 5,
    unitSell: 180,
    totalCost: 500,
    costPrice: 100,
    cogs: 400,
    cogsVariance: 50,
    remainingValue: 500,
    stockValue: 500,
    profit: 200,
    grossProfit: 200,
  });
  assert.equal(indirect.lotId, 'LOT-V2-000001');
  assert.equal(indirect.unitSell, 180);
  for (const k of ['totalCost', 'costPrice', 'cogs', 'cogsVariance', 'remainingValue', 'stockValue', 'profit', 'grossProfit']) {
    assert.equal(k in indirect, false, `Expected ${k} to be stripped`);
  }

  const h = await openPurchaseGuardrailShop();
  try {
    h.seedProduct({ productId: 'PRD-000001', name: 'Switch', unit: 'Pcs', purchasePrice: '100', sellingPrice: '150' });
    const supId = h.seedSupplier({ name: 'RB1 F03 Sup' });
    const today = dhakaTodayIso();
    h.seedOpenCashSession();

    const pur = await postOwnerFullPurchaseV2(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sb03-rb1-f03-p', date: today, supplierId: supId, supplierName: 'RB1 F03 Sup',
        paid: 0, items: [{ productId: 'PRD-000001', name: 'Switch', qty: 10, unitCost: 100 }],
      },
    });
    assert.equal(pur.status, 'created');
    // Return 3 units to supplier (0 sold!)
    assert.equal((await completeOwnerPurchaseReturn(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sb03-rb1-f03-ret', purchaseId: pur.purchaseId, date: today, refundMethod: 'Supplier Credit',
        items: [{ productId: 'PRD-000001', qty: 3, unitCost: 100 }],
      },
    })).status, 'created');

    const lotSeq = h.sqlite.prepare('SELECT sequence FROM owner_v2_stock_lots WHERE purchase_id=?').get(pur.purchaseId).sequence;
    const lotId = `LOT-V2-${String(lotSeq).padStart(6, '0')}`;

    // F-04: DB-layer Staff scope rejected fail-closed
    const staffDbRes = await correctOwnerStockLotCosts({ ...h.scope, isStaff: true }, {
      token: h.token, ownerSubject: 'staff-1',
      entries: [{ lotId, newPurchasePrice: '120', reason: 'Staff DB attempt' }],
    });
    assert.equal(staffDbRes.status, 'denied');

    // F-03: Duplicate lotId in bulk call rejected
    const dupRes = await correctOwnerStockLotCosts(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      entries: [
        { lotId, newPurchasePrice: '115', reason: 'First correction' },
        { lotId, newPurchasePrice: '120', reason: 'Duplicate correction' },
      ],
    });
    assert.equal(dupRes.status, 'invalid');

    // F-03: Correcting returned-only lot (3 returned, 0 sold) logs sold_micro=0 & cogs_variance_paisa=0
    const corr1 = await correctOwnerStockLotCosts(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      entries: [{ lotId, newPurchasePrice: '120', reason: 'Freight adjustment after return' }],
    });
    assert.equal(corr1.status, 'corrected');
    assert.equal(corr1.historicalCogsDelta, 0);
    const lca1 = h.sqlite.prepare('SELECT remaining_micro, sold_micro, cogs_variance_paisa FROM owner_lot_cost_audit_events WHERE lot_origin=? AND lot_sequence=?').get('v2', lotSeq);
    assert.equal(lca1.remaining_micro, 7_000_000);
    assert.equal(lca1.sold_micro, 0);
    assert.equal(lca1.cogs_variance_paisa, 0);

    // Sell 2 units, then bulk-correct [existing lotId + non-existent LOT-V2-999999] -> historicalCogsDelta only counts matched lot (2 * +৳10 = +৳20)
    assert.equal((await postOwnerFullSaleV2(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sb03-rb1-f03-sale', date: today, paid: 300, paymentMethod: 'Cash',
        items: [{ productId: 'PRD-000001', name: 'Switch', qty: 2, unitPrice: 150 }],
      },
    })).status, 'created');
    const corr2 = await correctOwnerStockLotCosts(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      entries: [
        { lotId, newPurchasePrice: '130', reason: 'Revised invoice cost' },
        { lotId: 'LOT-V2-999999', newPurchasePrice: '999', reason: 'Missing lot' },
      ],
    });
    assert.equal(corr2.status, 'corrected');
    assert.equal(corr2.correctedCount, 1);
    assert.equal(corr2.historicalCogsDelta, 20);
    h.assertIntegrity();
  } finally {
    h.close();
  }
});
