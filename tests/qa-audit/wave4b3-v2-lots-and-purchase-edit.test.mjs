/**
 * Wave 4B-3 Regression Suite — QA-W4-01 through QA-W4-04:
 * - QA-W4-01: voidOwnerSaleV2 restores consumed owner_v2_stock_lots & owner_mvp_stock_lots
 * - QA-W4-02: deleteOwnerPurchaseV2 blocks deletion while active owner_purchase_returns exist
 * - QA-W4-03: updateOwnerPurchaseV2 preserves consumed V2 stock lot qty instead of resurrecting sold units
 * - QA-W4-04: updateOwnerPurchaseV2 reconciles Cash<->Bank and BankA<->BankB payment switches even when paidDelta=0
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { openRealOwnerShopDb } from '../fixtures/m03-owner-real-sqlite-harness.mjs';
import { openOwnerCashSession } from '../../src/db/m03-owner-mvp-purchase.ts';
import { addOwnerBankAccount } from '../../src/db/m03-owner-bank-cash.ts';
import {
  postOwnerFullSaleV2,
  postOwnerFullPurchaseV2,
  updateOwnerPurchaseV2,
  deleteOwnerPurchaseV2,
  voidOwnerSaleV2,
} from '../../src/db/m03-owner-full-transactions-v2.ts';
import { completeOwnerPurchaseReturn } from '../../src/db/m03-owner-returns-edits.ts';
import { loadOwnerOperationalSnapshot } from '../../src/db/m03-owner-analytics-snapshot.ts';
import { projectStockReport } from '../../src/modules/stock-report-read.ts';
import { projectBalanceSheetReport } from '../../src/modules/balance-sheet-report-read.ts';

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
const getBankBalancePaisa = (h, accId) =>
  Number(h.sqlite.prepare('SELECT current_balance_paisa FROM owner_bank_accounts WHERE account_id=?').get(accId)?.current_balance_paisa ?? 0);
const getCashBookNetPaisa = (h) =>
  Number(h.sqlite.prepare('SELECT COALESCE(SUM(credit_paisa - debit_paisa), 0) AS net FROM owner_cash_book').get()?.net ?? 0);
const getSupplierDuePaisa = (h, sid) =>
  Number(h.sqlite.prepare('SELECT current_due_paisa FROM owner_supplier_master WHERE supplier_id=?').get(sid)?.current_due_paisa ?? 0);

test('QA-W4-01: voidOwnerSaleV2 restores consumed owner_v2_stock_lots so Stock Report & Balance Sheet stay reconciled', async () => {
  const h = await openFullShop();
  try {
    h.seedProduct({ productId: 'PRD-000001', name: 'Cement 50kg', unit: 'Bag', purchasePrice: '400', sellingPrice: '520' });
    const supId = h.seedSupplier({ name: 'Padma Cement' });
    h.seedOpenCashSession();

    const pur = await postOwnerFullPurchaseV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'w4b3-01-pur',
        date: '2026-11-28',
        supplierId: supId,
        items: [{ productId: 'PRD-000001', name: 'Cement 50kg', qty: 10, unitCost: 400, sellingPrice: 520 }],
        paid: 0,
      },
    });
    assert.equal(pur.status, 'created');
    assert.equal(getV2LotsMicro(h, 'PRD-000001'), 10_000_000);

    const sale = await postOwnerFullSaleV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'w4b3-01-sale',
        date: '2026-11-28',
        items: [{ productId: 'PRD-000001', name: 'Cement 50kg', qty: 4, unitPrice: 520 }],
        paid: 2080,
        paymentMethod: 'Cash',
      },
    });
    assert.equal(sale.status, 'created');
    assert.equal(getStockMicro(h, 'PRD-000001'), 6_000_000);
    assert.equal(getV2LotsMicro(h, 'PRD-000001'), 6_000_000);

    const voided = await voidOwnerSaleV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      invoiceId: sale.invoiceId,
      reason: 'Void sale and verify lot restoration',
    });
    assert.equal(voided.status, 'voided');
    assert.equal(getStockMicro(h, 'PRD-000001'), 10_000_000);
    assert.equal(getV2LotsMicro(h, 'PRD-000001'), 10_000_000);

    const snap = await loadOwnerOperationalSnapshot(h.shopDb, { today: '2026-11-28' });
    const stockRep = projectStockReport(snap);
    const bsRep = projectBalanceSheetReport(snap, '2026-11-28');
    assert.equal(stockRep.totals.mismatchCount, 0);
    assert.equal(stockRep.totals.inventoryValue, 4000);
    assert.equal(bsRep.assets.inventory, 4000);
    h.assertIntegrity();
  } finally {
    h.close();
  }
});

test('QA-W4-02: deleteOwnerPurchaseV2 blocks deletion while an active Purchase Return references the purchase', async () => {
  const h = await openFullShop();
  try {
    h.seedProduct({ productId: 'PRD-000001', name: 'Cement 50kg', unit: 'Bag' });
    const supId = h.seedSupplier({ name: 'Guard Supplier' });
    h.seedOpenCashSession();

    const pur = await postOwnerFullPurchaseV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'w4b3-02-pur',
        date: '2026-11-28',
        supplierId: supId,
        items: [{ productId: 'PRD-000001', name: 'Cement 50kg', qty: 10, unitCost: 400 }],
        paid: 0,
      },
    });
    assert.equal(pur.status, 'created');
    assert.equal(getSupplierDuePaisa(h, supId), 400000);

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
    assert.equal(getSupplierDuePaisa(h, supId), 280000);

    const delRes = await deleteOwnerPurchaseV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      purchaseId: pur.purchaseId,
      reason: 'Attempt delete with active purchase return',
    });
    assert.equal(delRes.status, 'conflict');
    assert.equal(getStockMicro(h, 'PRD-000001'), 7_000_000);
    assert.equal(getSupplierDuePaisa(h, supId), 280000);
    h.assertIntegrity();
  } finally {
    h.close();
  }
});

test('QA-W4-03: updateOwnerPurchaseV2 preserves already-consumed V2 stock lot quantities instead of resurrecting sold units', async () => {
  const h = await openFullShop();
  try {
    h.seedProduct({ productId: 'PRD-000001', name: 'Cement 50kg', unit: 'Bag', purchasePrice: '400', sellingPrice: '520' });
    const supId = h.seedSupplier({ name: 'Lot Edit Supplier' });
    h.seedOpenCashSession();

    const pur = await postOwnerFullPurchaseV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'w4b3-03-pur',
        date: '2026-11-28',
        supplierId: supId,
        items: [{ productId: 'PRD-000001', name: 'Cement 50kg', qty: 10, unitCost: 400 }],
        paid: 0,
      },
    });
    assert.equal(pur.status, 'created');

    const sale = await postOwnerFullSaleV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'w4b3-03-sale',
        date: '2026-11-28',
        items: [{ productId: 'PRD-000001', name: 'Cement 50kg', qty: 4, unitPrice: 520 }],
        paid: 0,
      },
    });
    assert.equal(sale.status, 'created');
    assert.equal(getStockMicro(h, 'PRD-000001'), 6_000_000);
    assert.equal(getV2LotsMicro(h, 'PRD-000001'), 6_000_000);

    // Edit purchase qty 10 -> 12 (+2 delta => stock becomes 8, lot remaining MUST be 8, NOT 12)
    const upd = await updateOwnerPurchaseV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      purchaseId: pur.purchaseId,
      payload: {
        items: [{ productId: 'PRD-000001', name: 'Cement 50kg', qty: 12, unitCost: 400 }],
        reason: 'Received 2 extra bags',
      },
    });
    assert.equal(upd.status, 'updated');
    assert.equal(getStockMicro(h, 'PRD-000001'), 8_000_000);
    assert.equal(getV2LotsMicro(h, 'PRD-000001'), 8_000_000);

    const snap = await loadOwnerOperationalSnapshot(h.shopDb, { today: '2026-11-28' });
    const stockRep = projectStockReport(snap);
    assert.equal(stockRep.totals.mismatchCount, 0);
    assert.equal(stockRep.totals.inventoryValue, 3200);
    h.assertIntegrity();
  } finally {
    h.close();
  }
});

test('QA-W4-04: updateOwnerPurchaseV2 reconciles Cash->Bank and BankA->BankB payment-method switches when paid amount is unchanged', async () => {
  const h = await openFullShop();
  try {
    h.seedProduct({ productId: 'PRD-000001', name: 'Cement 50kg', unit: 'Bag' });
    const supId = h.seedSupplier({ name: 'Method Switch Supplier' });
    await openOwnerCashSession(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      operationId: crypto.randomUUID(),
      openingCash: '5000',
      notes: 'Method switch test',
    });
    const bankA = await addOwnerBankAccount(h.scope, {
      token: h.token,
      payload: { accountName: 'Main Bank', bankName: 'DBBL', accountType: 'Bank', openingBalance: '5000' },
    });
    const bankB = await addOwnerBankAccount(h.scope, {
      token: h.token,
      payload: { accountName: 'Second Bank', bankName: 'City', accountType: 'Bank', openingBalance: '5000' },
    });
    assert.equal(bankA.status, 'created');
    assert.equal(bankB.status, 'created');

    // Paid 800 in Cash -> Cash Book = -800, Bank A = 5000
    const pur = await postOwnerFullPurchaseV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'w4b3-04-pur',
        date: '2026-11-28',
        supplierId: supId,
        items: [{ productId: 'PRD-000001', name: 'Cement 50kg', qty: 2, unitCost: 400 }],
        paid: 800,
        paymentMethod: 'Cash',
      },
    });
    assert.equal(pur.status, 'created');
    assert.equal(getCashBookNetPaisa(h), -80000);
    assert.equal(getBankBalancePaisa(h, bankA.id), 500000);

    // 1. Switch Cash 800 -> Bank A 800 (paidDelta = 0)
    const upd1 = await updateOwnerPurchaseV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      purchaseId: pur.purchaseId,
      payload: {
        paid: 800,
        paymentMethod: 'Bank',
        bankAccountId: bankA.id,
        payments: [{ method: 'Bank', bankAccountId: bankA.id, amount: 800 }],
        reason: 'Switched from Cash to Bank A',
      },
    });
    assert.equal(upd1.status, 'updated');
    assert.equal(getCashBookNetPaisa(h), 0);
    assert.equal(getBankBalancePaisa(h, bankA.id), 420000);

    // 2. Switch Bank A 800 -> Bank B 800 (without passing payments array, only paymentMethod + bankAccountId)
    const upd2 = await updateOwnerPurchaseV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      purchaseId: pur.purchaseId,
      payload: {
        paymentMethod: 'Bank',
        bankAccountId: bankB.id,
        reason: 'Switched from Bank A to Bank B',
      },
    });
    assert.equal(upd2.status, 'updated');
    assert.equal(getBankBalancePaisa(h, bankA.id), 500000);
    assert.equal(getBankBalancePaisa(h, bankB.id), 420000);
    h.assertIntegrity();
  } finally {
    h.close();
  }
});
