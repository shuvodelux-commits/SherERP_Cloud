/**
 * Step 2 Regression Tests:
 * 1. Live Staff Delete-Window HTTP Route Enforcement on:
 *    - POST /api/owner/v2/sales/void (sales delete window)
 *    - POST /api/owner/returns/delete (returns delete window)
 *    - POST /api/owner/purchase-returns/delete (purchases delete window)
 * 2. Owner/Admin full freedom mode bypasses staff delete windows.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Hono } from 'hono';
import { openRealOwnerShopDb } from '../fixtures/m03-owner-real-sqlite-harness.mjs';
import { postOwnerFullSaleV2, postOwnerFullPurchaseV2 } from '../../src/db/m03-owner-full-transactions-v2.js';
import { completeOwnerReturnBatch, completeOwnerPurchaseReturn } from '../../src/db/m03-owner-returns-edits.js';
import { registerOwnerFullTransactionsV2Routes } from '../../src/modules/m06-owner-full-transactions-v2-routes.js';
import { registerOwnerReturnsEditsRoutes } from '../../src/modules/m07-owner-returns-edits-routes.js';

const EXTRA_MIGRATIONS = [
  'staging-migrations/shop-owner-write/0030_owner_staff_auth_sessions.sql',
  'staging-migrations/shop-owner-write/0031_owner_warranty_and_serials.sql',
  'staging-migrations/shop-owner-write/0032_owner_import_and_purchase_drafts.sql',
  'staging-migrations/shop-owner-write/0033_owner_audit_recycle_and_alerts.sql',
  'staging-migrations/shop-owner-write/0034_owner_full_transactions_v2.sql',
  'staging-migrations/shop-owner-write/0035_owner_quotations_and_cheques.sql',
  'staging-migrations/shop-owner-write/0038_owner_v2_stock_lots.sql',
];

async function openFullShop() {
  const h = await openRealOwnerShopDb();
  for (const f of EXTRA_MIGRATIONS) {
    h.sqlite.exec(readFileSync(f, 'utf8'));
  }
  return h;
}

function makeApp(getCtx) {
  const app = new Hono();
  const protectLogin = async (_c, next) => next();
  const limitBody = async (_c, next) => next();
  registerOwnerFullTransactionsV2Routes(app, { protectLogin, limitBody, currentOwnerContext: getCtx });
  registerOwnerReturnsEditsRoutes(app, { protectLogin, limitBody, currentOwnerContext: getCtx });
  return app;
}

const ENV = {
  OWNER_FULL_TRANSACTIONS_V2_ENABLED: 'true',
  OWNER_RETURNS_EDITS_ENABLED: 'true',
  OWNER_WRITE_GRANTS_ENABLED: 'true',
};

test('STEP2-RBAC-01: Live HTTP routes enforce Owner-configured Staff Delete Windows on V2 Sale Void, Sales Return Delete, and Purchase Return Delete', async () => {
  const h = await openFullShop();
  try {
    h.seedProduct({ productId: 'PRD-000001', name: 'Cement', unit: 'Bag' });
    const supId = h.seedSupplier();
    const cusId = h.seedCustomer({ name: 'Walk Customer', phone: '01755556666' });
    h.seedOpenCashSession();

    // Seed old records dated 2024-01-01 (guaranteed outside 'same' and '7' day windows)
    const pur = await postOwnerFullPurchaseV2(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: { operationId: 'step2-old-pur', date: '2024-01-01', supplierId: supId, items: [{ productId: 'PRD-000001', name: 'Cement', qty: 10, unitCost: 400 }], paid: 0 },
    });
    assert.equal(pur.status, 'created');

    const sale = await postOwnerFullSaleV2(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: { operationId: 'step2-old-sale', date: '2024-01-01', customerId: cusId, customerName: 'Walk Customer', items: [{ productId: 'PRD-000001', name: 'Cement', qty: 4, rate: 500 }], paid: 2000, paymentMethod: 'Cash' },
    });
    assert.equal(sale.status, 'created');

    const sret = await completeOwnerReturnBatch(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: { invoiceId: sale.invoiceId, date: '2024-01-01', refundMethod: 'Cash', items: [{ productId: 'PRD-000001', qty: 1, unitRefund: 500 }] },
    });
    assert.equal(sret.status, 'created');

    const pret = await completeOwnerPurchaseReturn(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: { purchaseId: pur.purchaseId, date: '2024-01-01', refundMethod: 'Supplier Credit', items: [{ productId: 'PRD-000001', qty: 1, unitCost: 400 }] },
    });
    assert.equal(pret.status, 'created');

    // Staff Cashier with 'same' day delete window on sales, returns, purchases
    const cashierCtx = {
      scope: h.scope,
      token: h.token,
      ownerSubject: 'staff:cashier-1',
      isStaff: true,
      staffSession: {
        authenticated: true,
        role: 'Cashier',
        permissions: {
          sales: { view: true, add: true, edit: true, delete: 'same' },
          returns: { view: true, add: true, delete: 'same' },
          purchases: { view: true, add: true, delete: 'same' },
        },
      },
    };
    const app = makeApp(() => cashierCtx);

    // 1. Cashier trying to void old 2024-01-01 V2 sale -> MUST be blocked HTTP 403 STAFF_DELETE_WINDOW_DENIED
    const voidOld = await app.request('/api/owner/v2/sales/void', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ invoiceId: sale.invoiceId, reason: 'Old void' }),
    }, ENV);
    assert.equal(voidOld.status, 403, `Expected 403 for Cashier voiding old sale, got ${voidOld.status}`);
    const voidOldBody = await voidOld.json();
    assert.equal(voidOldBody.code, 'STAFF_DELETE_WINDOW_DENIED');

    // 2. Cashier trying to delete old 2024-01-01 Sales Return -> MUST be blocked HTTP 403 STAFF_DELETE_WINDOW_DENIED
    const delSretOld = await app.request('/api/owner/returns/delete', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ returnId: sret.batchId, reason: 'Old return del' }),
    }, ENV);
    assert.equal(delSretOld.status, 403, `Expected 403 for Cashier deleting old sales return, got ${delSretOld.status}`);
    const delSretBody = await delSretOld.json();
    assert.equal(delSretBody.code, 'STAFF_DELETE_WINDOW_DENIED');

    // 3. Cashier trying to delete old 2024-01-01 Purchase Return -> MUST be blocked HTTP 403 STAFF_DELETE_WINDOW_DENIED
    const delPretOld = await app.request('/api/owner/purchase-returns/delete', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ returnId: pret.returnId, reason: 'Old pret del' }),
    }, ENV);
    assert.equal(delPretOld.status, 403, `Expected 403 for Cashier deleting old purchase return, got ${delPretOld.status}`);
    const delPretBody = await delPretOld.json();
    assert.equal(delPretBody.code, 'STAFF_DELETE_WINDOW_DENIED');

    // 4. Owner (isStaff: false) operating in full freedom mode CAN delete old 2024-01-01 records cleanly!
    const ownerApp = makeApp(() => ({ scope: h.scope, token: h.token, ownerSubject: h.ownerSubject, isStaff: false }));
    const ownerDelPret = await ownerApp.request('/api/owner/purchase-returns/delete', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ returnId: pret.returnId, reason: 'Owner freedom delete' }),
    }, ENV);
    assert.equal(ownerDelPret.status, 200);
  } finally { h.close(); }
});
