/**
 * Wave 4B-4 Regression Suite — Critical QA-W4-10, QA-W4-05, QA-W4-07 & Returns Cash Session parity:
 * - QA-W4-10 (CRITICAL): deleteOwnerPurchaseReturn on a Cash Purchase Return uses valid
 *   source_module='Return Reversal' (no SQLITE_CONSTRAINT_CHECK crash) and reverses stock/lots/cash.
 * - QA-W4-05: completeOwnerPurchaseReturn & deleteOwnerPurchaseReturn on multi-line same-product
 *   V2 Purchases allocate sequentially per lot row (zero double-deduction / zero double-restoration).
 * - QA-W4-07: completeOwnerReturnBatch restores FIFO stock lots and deleteOwnerSalesReturn deducts them back
 *   so Stock Report mismatchCount stays 0.
 * - QA-W4-08 (Returns): Require Cash Session = false allows Cash Sales Returns & Cash Purchase Returns
 *   (and their deletions) without an open Cash Session.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { openRealOwnerShopDb } from '../fixtures/m03-owner-real-sqlite-harness.mjs';
import { openOwnerCashSession } from '../../src/db/m03-owner-mvp-purchase.js';
import {
  postOwnerFullPurchaseV2,
  postOwnerFullSaleV2,
} from '../../src/db/m03-owner-full-transactions-v2.ts';
import {
  completeOwnerPurchaseReturn,
  deleteOwnerPurchaseReturn,
  completeOwnerReturnBatch,
  deleteOwnerSalesReturn,
} from '../../src/db/m03-owner-returns-edits.ts';
import { updateOwnerSettings } from '../../src/db/m03-owner-settings.ts';
import { loadOwnerOperationalSnapshot } from '../../src/db/m03-owner-analytics-snapshot.ts';
import { projectStockReport } from '../../src/modules/stock-report-read.js';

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
  const h = await openRealOwnerShopDb({ includeExpenseCategories: true });
  for (const file of EXTRA_MIGRATIONS) {
    h.sqlite.exec(readFileSync(file, 'utf8'));
  }
  return h;
}

const getStockMicro = (h, pid) =>
  Number(h.sqlite.prepare('SELECT quantity_micro FROM owner_mvp_product_stock WHERE product_id=?').get(pid)?.quantity_micro ?? 0);
const getV2LotsMicro = (h, pid) =>
  Number(h.sqlite.prepare("SELECT COALESCE(SUM(qty_micro), 0) AS qty FROM owner_v2_stock_lots WHERE product_id=? AND status='Active'").get(pid)?.qty ?? 0);
const getCashBookNetPaisa = (h) =>
  Number(h.sqlite.prepare('SELECT COALESCE(SUM(credit_paisa - debit_paisa), 0) AS net FROM owner_cash_book').get()?.net ?? 0);

test('QA-W4-10 (CRITICAL): deleteOwnerPurchaseReturn on a Cash Purchase Return succeeds cleanly without CHECK constraint crash', async () => {
  const h = await openFullShop();
  try {
    h.seedProduct({ productId: 'PRD-000001', name: 'Cement 50kg', unit: 'Bag' });
    const supId = h.seedSupplier({ name: 'Cash Return Delete Sup' });
    await openOwnerCashSession(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      operationId: crypto.randomUUID(),
      openingCash: '5000',
      notes: 'Cash purchase return delete test',
    });

    const pur = await postOwnerFullPurchaseV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'w4b4-10-pur',
        date: '2026-11-28',
        supplierId: supId,
        items: [{ productId: 'PRD-000001', name: 'Cement 50kg', qty: 10, unitCost: 400 }],
        paid: 4000,
        paymentMethod: 'Cash',
      },
    });
    assert.equal(pur.status, 'created');
    assert.equal(getCashBookNetPaisa(h), -400000);

    const pr = await completeOwnerPurchaseReturn(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        purchaseId: pur.purchaseId,
        items: [{ productId: 'PRD-000001', qty: 2, unitCost: 400 }],
        refundMethod: 'Cash',
        date: '2026-11-28',
      },
    });
    assert.equal(pr.status, 'created');
    assert.equal(getStockMicro(h, 'PRD-000001'), 8_000_000);
    assert.equal(getV2LotsMicro(h, 'PRD-000001'), 8_000_000);
    assert.equal(getCashBookNetPaisa(h), -320000);

    const del = await deleteOwnerPurchaseReturn(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      returnId: pr.returnId,
      reason: 'Undo cash purchase return',
    });
    assert.equal(del.status, 'deleted');
    assert.equal(getStockMicro(h, 'PRD-000001'), 10_000_000);
    assert.equal(getV2LotsMicro(h, 'PRD-000001'), 10_000_000);
    assert.equal(getCashBookNetPaisa(h), -400000);
    h.assertIntegrity();
  } finally {
    h.close();
  }
});

test('QA-W4-05: multi-line same-product V2 Purchase Return deducts & reverses owner_v2_stock_lots sequentially without double-deduction', async () => {
  const h = await openFullShop();
  try {
    h.seedProduct({ productId: 'PRD-000001', name: 'Cement 50kg', unit: 'Bag' });
    const supId = h.seedSupplier({ name: 'Multi-Line Supplier' });
    h.seedOpenCashSession();

    const pur = await postOwnerFullPurchaseV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'w4b4-05-pur',
        date: '2026-11-28',
        supplierId: supId,
        items: [
          { productId: 'PRD-000001', name: 'Cement 50kg', qty: 5, unitCost: 400 },
          { productId: 'PRD-000001', name: 'Cement 50kg', qty: 5, unitCost: 420 },
        ],
        paid: 0,
      },
    });
    assert.equal(pur.status, 'created');
    assert.equal(getStockMicro(h, 'PRD-000001'), 10_000_000);
    assert.equal(getV2LotsMicro(h, 'PRD-000001'), 10_000_000);

    // Return 3 across 2 lines (5 + 5) -> lot 1 becomes 2, lot 2 stays 5 => total 7 (NOT 4!)
    const pr = await completeOwnerPurchaseReturn(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        purchaseId: pur.purchaseId,
        items: [{ productId: 'PRD-000001', qty: 3, unitCost: 400 }],
        refundMethod: 'Supplier Credit',
        date: '2026-11-28',
      },
    });
    assert.equal(pr.status, 'created');
    assert.equal(getStockMicro(h, 'PRD-000001'), 7_000_000);
    assert.equal(getV2LotsMicro(h, 'PRD-000001'), 7_000_000);

    // Delete that return -> restores back to 10 (5 + 5) cleanly
    const del = await deleteOwnerPurchaseReturn(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      returnId: pr.returnId,
      reason: 'Undo multi-line return',
    });
    assert.equal(del.status, 'deleted');
    assert.equal(getStockMicro(h, 'PRD-000001'), 10_000_000);
    assert.equal(getV2LotsMicro(h, 'PRD-000001'), 10_000_000);
    h.assertIntegrity();
  } finally {
    h.close();
  }
});

test('QA-W4-07: completeOwnerReturnBatch restores FIFO stock lots & deleteOwnerSalesReturn reverses them cleanly with 0 Stock Report mismatch', async () => {
  const h = await openFullShop();
  try {
    h.seedProduct({ productId: 'PRD-000001', name: 'Cement 50kg', unit: 'Bag', purchasePrice: '400', sellingPrice: '520' });
    const supId = h.seedSupplier({ name: 'Return Lot Supplier' });
    const cusId = h.seedCustomer({ name: 'Return Lot Customer', phone: '01790001122' });
    h.seedOpenCashSession();

    await postOwnerFullPurchaseV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'w4b4-07-pur',
        date: '2026-11-28',
        supplierId: supId,
        items: [{ productId: 'PRD-000001', name: 'Cement 50kg', qty: 10, unitCost: 400 }],
        paid: 0,
      },
    });
    const sale = await postOwnerFullSaleV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'w4b4-07-sale',
        date: '2026-11-28',
        customerId: cusId,
        customerName: 'Return Lot Customer',
        items: [{ productId: 'PRD-000001', name: 'Cement 50kg', qty: 4, unitPrice: 520 }],
        paid: 0,
      },
    });
    assert.equal(sale.status, 'created');
    assert.equal(getV2LotsMicro(h, 'PRD-000001'), 6_000_000);

    const ret = await completeOwnerReturnBatch(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        invoiceId: sale.invoiceId,
        customerId: cusId,
        items: [{ productId: 'PRD-000001', qty: 2, unitRefund: 520 }],
        refundMethod: 'Store Credit',
        date: '2026-11-28',
      },
    });
    assert.equal(ret.status, 'created');
    assert.equal(getStockMicro(h, 'PRD-000001'), 8_000_000);
    assert.equal(getV2LotsMicro(h, 'PRD-000001'), 8_000_000);

    const snap1 = await loadOwnerOperationalSnapshot(h.shopDb, { today: '2026-11-28' });
    const stockRep1 = projectStockReport(snap1);
    assert.equal(stockRep1.totals.mismatchCount, 0);
    assert.equal(stockRep1.totals.inventoryValue, 3200);

    // Deleting the Sales Return deducts lots back to 6 with 0 mismatch
    const delRet = await deleteOwnerSalesReturn(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      returnId: ret.batchId,
      reason: 'Undo sales return',
    });
    assert.equal(delRet.status, 'deleted');
    assert.equal(getStockMicro(h, 'PRD-000001'), 6_000_000);
    assert.equal(getV2LotsMicro(h, 'PRD-000001'), 6_000_000);

    const snap2 = await loadOwnerOperationalSnapshot(h.shopDb, { today: '2026-11-28' });
    assert.equal(projectStockReport(snap2).totals.mismatchCount, 0);
    h.assertIntegrity();
  } finally {
    h.close();
  }
});

test('QA-W4-08 (Returns): Require Cash Session = false allows Cash Sales & Purchase Returns (and deletions) without an open Cash Session', async () => {
  const h = await openFullShop();
  try {
    h.seedProduct({ productId: 'PRD-000001', name: 'Cement 50kg', unit: 'Bag' });
    const supId = h.seedSupplier({ name: 'Freedom Sup' });
    const cusId = h.seedCustomer({ name: 'Freedom Cus', phone: '01780001122' });

    assert.equal((await updateOwnerSettings(h.scope, {
      token: h.token,
      payload: { 'Require Cash Session': false },
    })).status, 'saved');

    const pur = await postOwnerFullPurchaseV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'w4b4-08-pur',
        date: '2026-11-28',
        supplierId: supId,
        items: [{ productId: 'PRD-000001', name: 'Cement 50kg', qty: 10, unitCost: 400 }],
        paid: 4000,
        paymentMethod: 'Cash',
      },
    });
    assert.equal(pur.status, 'created');

    const sale = await postOwnerFullSaleV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'w4b4-08-sale',
        date: '2026-11-28',
        customerId: cusId,
        customerName: 'Freedom Cus',
        items: [{ productId: 'PRD-000001', name: 'Cement 50kg', qty: 4, unitPrice: 500 }],
        paid: 2000,
        paymentMethod: 'Cash',
      },
    });
    assert.equal(sale.status, 'created');

    const cashRet = await completeOwnerReturnBatch(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        invoiceId: sale.invoiceId,
        items: [{ productId: 'PRD-000001', qty: 1, unitRefund: 500 }],
        refundMethod: 'Cash',
        date: '2026-11-28',
      },
    });
    assert.equal(cashRet.status, 'created');

    const cashPurRet = await completeOwnerPurchaseReturn(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        purchaseId: pur.purchaseId,
        items: [{ productId: 'PRD-000001', qty: 1, unitCost: 400 }],
        refundMethod: 'Cash',
        date: '2026-11-28',
      },
    });
    assert.equal(cashPurRet.status, 'created');

    assert.equal((await deleteOwnerSalesReturn(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      returnId: cashRet.batchId,
      reason: 'Delete without session',
    })).status, 'deleted');
    assert.equal((await deleteOwnerPurchaseReturn(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      returnId: cashPurRet.returnId,
      reason: 'Delete without session',
    })).status, 'deleted');
    h.assertIntegrity();
  } finally {
    h.close();
  }
});
