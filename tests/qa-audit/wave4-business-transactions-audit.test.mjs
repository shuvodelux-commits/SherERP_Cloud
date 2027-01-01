/**
 * Wave 4 Whole-ERP Business Transaction Deep Audit & Regression Suite.
 *
 * Exercises full cross-module business lifecycles against real SQLite + D1
 * migrations (0002–0038) and verifies all 10 Wave 4 transaction fixes
 * resolved across PRs #1103–#1109 plus E2E business-day & negative-stock
 * conservation checks.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { openRealOwnerShopDb } from '../fixtures/m03-owner-real-sqlite-harness.mjs';
import {
  openOwnerCashSession,
  readOwnerCashSession,
  closeOwnerCashSession,
} from '../../src/db/m03-owner-mvp-purchase.ts';
import { addOwnerBankAccount, transferOwnerBankAccounts } from '../../src/db/m03-owner-bank-cash.ts';
import {
  postOwnerFullSaleV2,
  postOwnerFullPurchaseV2,
  updateOwnerPurchaseV2,
  deleteOwnerPurchaseV2,
  postOwnerSupplierPaymentV2,
  voidOwnerSaleV2,
} from '../../src/db/m03-owner-full-transactions-v2.ts';
import {
  completeOwnerReturnBatch,
  completeOwnerPurchaseReturn,
  deleteOwnerPurchaseReturn,
} from '../../src/db/m03-owner-returns-edits.ts';
import {
  addOwnerExpenseCategory,
  addOwnerExpense,
  addOwnerFinancePerson,
  addOwnerFinanceTransaction,
} from '../../src/db/m03-owner-expense-finance.ts';
import {
  receiveOwnerCustomerPayment,
  refundOwnerCustomerAdvance,
  readOwnerCustomerDetail,
} from '../../src/db/m03-owner-party-counter.ts';
import {
  createOwnerParty,
  deleteOwnerParty,
} from '../../src/db/m03-owner-parties-write.ts';
import {
  readOwnerProductLots,
  readOwnerAllStockLots,
} from '../../src/db/m03-owner-products-master.ts';
import {
  saveOwnerQuotation,
  convertOwnerQuotationToSaleV2,
} from '../../src/db/m06-owner-quotations.ts';
import {
  createOwnerCheque,
  transitionOwnerChequeStatus,
} from '../../src/db/m08-owner-cheques.ts';
import { updateOwnerSettings } from '../../src/db/m03-owner-settings.ts';
import { loadOwnerOperationalSnapshot } from '../../src/db/m03-owner-analytics-snapshot.ts';
import { projectSalesReport } from '../../src/modules/sales-report-read.ts';
import { projectPurchaseReport } from '../../src/modules/purchase-report-read.ts';
import { projectProfitReport } from '../../src/modules/profit-report-read.ts';
import { projectStockReport } from '../../src/modules/stock-report-read.ts';
import { projectCashBankReport } from '../../src/modules/cash-bank-report-read.ts';
import { dhakaTodayIso } from '../../src/db/m03-owner-dhaka-date.ts';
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

test('QA-W4-01: voidOwnerSaleV2 restores owner_v2_stock_lots so Stock Report & Balance Sheet stay reconciled', async () => {
  const h = await openFullShop();
  try {
    h.seedProduct({ productId: 'PRD-000001', name: 'Cement 50kg', unit: 'Bag', purchasePrice: '400', sellingPrice: '520' });
    const supId = h.seedSupplier({ name: 'Padma Cement' });
    h.seedOpenCashSession();

    const pur = await postOwnerFullPurchaseV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'w4-01-pur',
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
        operationId: 'w4-01-sale',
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
    assert.equal(getV2LotsMicro(h, 'PRD-000001'), 10_000_000, 'voidOwnerSaleV2 failed to restore owner_v2_stock_lots');

    const snap = await loadOwnerOperationalSnapshot(h.shopDb, { today: '2026-11-28' });
    const stockRep = projectStockReport(snap);
    const bsRep = projectBalanceSheetReport(snap, '2026-11-28');
    assert.equal(stockRep.totals.mismatchCount, 0, 'Stock Report has lot mismatch after voidOwnerSaleV2');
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
        operationId: 'w4-02-pur',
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

    // Deleting the purchase while an active purchase return exists MUST fail with conflict
    const delRes = await deleteOwnerPurchaseV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      purchaseId: pur.purchaseId,
      reason: 'Attempt delete with active purchase return',
    });
    assert.equal(delRes.status, 'conflict', `Expected conflict deleting purchase with active return, got ${delRes.status}`);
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
        operationId: 'w4-03-pur',
        date: '2026-11-28',
        supplierId: supId,
        items: [{ productId: 'PRD-000001', name: 'Cement 50kg', qty: 10, unitCost: 400 }],
        paid: 0,
      },
    });
    assert.equal(pur.status, 'created');

    // Sell 4 bags -> 6 remaining in both stock and V2 lot
    const sale = await postOwnerFullSaleV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'w4-03-sale',
        date: '2026-11-28',
        items: [{ productId: 'PRD-000001', name: 'Cement 50kg', qty: 4, unitPrice: 520 }],
        paid: 0,
      },
    });
    assert.equal(sale.status, 'created');
    assert.equal(getStockMicro(h, 'PRD-000001'), 6_000_000);
    assert.equal(getV2LotsMicro(h, 'PRD-000001'), 6_000_000);

    // Edit purchase qty 10 -> 12 (+2 delta => stock becomes 8, lot remaining MUST be 8, NOT 12!)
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
    assert.equal(getV2LotsMicro(h, 'PRD-000001'), 8_000_000, 'updateOwnerPurchaseV2 resurrected 4 already-sold units into owner_v2_stock_lots');

    const snap = await loadOwnerOperationalSnapshot(h.shopDb, { today: '2026-11-28' });
    const stockRep = projectStockReport(snap);
    assert.equal(stockRep.totals.mismatchCount, 0);
    assert.equal(stockRep.totals.inventoryValue, 3200);
    h.assertIntegrity();
  } finally {
    h.close();
  }
});

test('QA-W4-04: updateOwnerPurchaseV2 switching payment method from Cash to Bank (same paid amount) reconciles both Cash & Bank', async () => {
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
    const bank = await addOwnerBankAccount(h.scope, {
      token: h.token,
      payload: { accountName: 'Main Bank', bankName: 'DBBL', accountType: 'Bank', openingBalance: '5000' },
    });
    assert.equal(bank.status, 'created');

    // Paid 800 in Cash -> Cash Book = -800, Bank = 5000
    const pur = await postOwnerFullPurchaseV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'w4-04-pur',
        date: '2026-11-28',
        supplierId: supId,
        items: [{ productId: 'PRD-000001', name: 'Cement 50kg', qty: 2, unitCost: 400 }],
        paid: 800,
        paymentMethod: 'Cash',
      },
    });
    assert.equal(pur.status, 'created');
    assert.equal(getCashBookNetPaisa(h), -80000);
    assert.equal(getBankBalancePaisa(h, bank.id), 500000);

    // Edit payment method from Cash 800 -> Bank 800 (paidDelta = 0, but method changed!)
    const upd = await updateOwnerPurchaseV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      purchaseId: pur.purchaseId,
      payload: {
        paid: 800,
        paymentMethod: 'Bank',
        bankAccountId: bank.id,
        payments: [{ method: 'Bank', bankAccountId: bank.id, amount: 800 }],
        reason: 'Corrected payment method from Cash to Bank',
      },
    });
    assert.equal(upd.status, 'updated');
    assert.equal(getCashBookNetPaisa(h), 0, 'Cash Book was not credited back when purchase payment switched from Cash to Bank');
    assert.equal(getBankBalancePaisa(h, bank.id), 420000, 'Bank balance was not debited when purchase payment switched from Cash to Bank');
    h.assertIntegrity();
  } finally {
    h.close();
  }
});

test('QA-W4-05: completeOwnerPurchaseReturn on V2 purchase with 2 lines of the same product allocates sequentially without double-deducting owner_v2_stock_lots', async () => {
  const h = await openFullShop();
  try {
    h.seedProduct({ productId: 'PRD-000001', name: 'Cement 50kg', unit: 'Bag' });
    const supId = h.seedSupplier({ name: 'Multi-Line Supplier' });
    h.seedOpenCashSession();

    const pur = await postOwnerFullPurchaseV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'w4-05-pur',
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
    assert.equal(getV2LotsMicro(h, 'PRD-000001'), 7_000_000, 'Purchase return double-deducted owner_v2_stock_lots across duplicate product lines');
    h.assertIntegrity();
  } finally {
    h.close();
  }
});

test('QA-W4-06: readOwnerProductLots and readOwnerAllStockLots include active owner_v2_stock_lots', async () => {
  const h = await openFullShop();
  try {
    h.seedProduct({ productId: 'PRD-000001', name: 'Tile Box', unit: 'Box', purchasePrice: '600', sellingPrice: '750' });
    const supId = h.seedSupplier({ name: 'Tile Supplier' });
    h.seedOpenCashSession();

    const pur = await postOwnerFullPurchaseV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'w4-06-pur',
        date: '2026-11-28',
        supplierId: supId,
        items: [{ productId: 'PRD-000001', name: 'Tile Box', qty: 8, unitCost: 600, sellingPrice: 750 }],
        paid: 0,
      },
    });
    assert.equal(pur.status, 'created');

    const prodLots = await readOwnerProductLots(h.shopDb, 'PRD-000001');
    const allLots = await readOwnerAllStockLots(h.shopDb);
    assert.ok(prodLots.length >= 1, 'readOwnerProductLots returned 0 lots for a V2 purchase');
    assert.ok(allLots.count >= 1, 'readOwnerAllStockLots returned count 0 for a V2 purchase');
    assert.ok(
      allLots.lots.some(l => l.productId === 'PRD-000001' && l.purchaseId === pur.purchaseId),
      'readOwnerAllStockLots omitted V2 stock lots',
    );
    h.assertIntegrity();
  } finally {
    h.close();
  }
});

test('QA-W4-07: completeOwnerReturnBatch (Sales Return) restores FIFO stock lots so Stock Report stays mismatch-free', async () => {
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
        operationId: 'w4-07-pur',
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
        operationId: 'w4-07-sale',
        date: '2026-11-28',
        customerId: cusId,
        customerName: 'Return Lot Customer',
        items: [{ productId: 'PRD-000001', name: 'Cement 50kg', qty: 4, unitPrice: 520 }],
        paid: 0,
      },
    });
    assert.equal(sale.status, 'created');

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
    assert.equal(getV2LotsMicro(h, 'PRD-000001'), 8_000_000, 'Sales return restored stock quantity without restoring FIFO stock lot quantity');

    const snap = await loadOwnerOperationalSnapshot(h.shopDb, { today: '2026-11-28' });
    const stockRep = projectStockReport(snap);
    assert.equal(stockRep.totals.mismatchCount, 0, 'Stock Report flagged lot mismatch after V2 sales return');
    assert.equal(stockRep.totals.inventoryValue, 3200);
    h.assertIntegrity();
  } finally {
    h.close();
  }
});

test('QA-W4-08: Require Cash Session = false (freedom mode) allows Cash Sales/Purchase Returns, Expenses, Finance & Customer Payments without an open Cash Session', async () => {
  const h = await openFullShop();
  try {
    h.seedProduct({ productId: 'PRD-000001', name: 'Cement 50kg', unit: 'Bag' });
    const supId = h.seedSupplier({ name: 'Freedom Sup' });
    const cusId = h.seedCustomer({ name: 'Freedom Cus', phone: '01780001122' });
    await addOwnerExpenseCategory(h.scope, { token: h.token, payload: { name: 'Tea & Snacks' } });
    const ownerP = await addOwnerFinancePerson(h.scope, {
      token: h.token,
      payload: { name: 'Shop Owner', roles: ['Owner'], phone: '01780009999' },
    });
    assert.equal(ownerP.status, 'created');

    const setOff = await updateOwnerSettings(h.scope, { token: h.token, payload: { 'Require Cash Session': false } });
    assert.equal(setOff.status, 'saved');

    const pur = await postOwnerFullPurchaseV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'w4-08-pur',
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
        operationId: 'w4-08-sale',
        date: '2026-11-28',
        customerId: cusId,
        customerName: 'Freedom Cus',
        items: [{ productId: 'PRD-000001', name: 'Cement 50kg', qty: 4, unitPrice: 500 }],
        paid: 1000,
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
    const cashExp = await addOwnerExpense(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: { category: 'Tea & Snacks', amount: '100', paymentMethod: 'Cash', date: '2026-11-28', description: 'Tea' },
    });
    const cashFin = await addOwnerFinanceTransaction(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: { personId: ownerP.id, roleType: 'Owner', type: 'Owner Investment', amount: '1000', paymentMethod: 'Cash', date: '2026-11-28' },
    });
    const cashCusPay = await receiveOwnerCustomerPayment(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      customerId: cusId,
      amount: '500',
      method: 'Cash',
      payDate: '2026-11-28',
    });

    assert.equal(cashRet.status, 'created', `Cash Sales Return ignored Require Cash Session=false (got ${cashRet.status})`);
    assert.equal(cashPurRet.status, 'created', `Cash Purchase Return ignored Require Cash Session=false (got ${cashPurRet.status})`);
    assert.equal(cashExp.status, 'created', `Cash Expense ignored Require Cash Session=false (got ${cashExp.status})`);
    assert.equal(cashFin.status, 'created', `Cash Finance ignored Require Cash Session=false (got ${cashFin.status})`);
    assert.equal(cashCusPay.status, 'created', `Cash Customer Payment ignored Require Cash Session=false (got ${cashCusPay.status})`);
    h.assertIntegrity();
  } finally {
    h.close();
  }
});

test('QA-W4-10: deleteOwnerPurchaseReturn on a Cash Purchase Return succeeds without violating owner_cash_book source_module CHECK constraint', async () => {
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
        operationId: 'w4-10-pur',
        date: '2026-11-28',
        supplierId: supId,
        items: [{ productId: 'PRD-000001', name: 'Cement 50kg', qty: 10, unitCost: 400 }],
        paid: 4000,
        paymentMethod: 'Cash',
      },
    });
    assert.equal(pur.status, 'created');
    assert.equal(getCashBookNetPaisa(h), -400000);

    // Cash Purchase Return of 2 bags (800 Cash IN -> Cash Book net -3200)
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
    assert.equal(getCashBookNetPaisa(h), -320000);

    // Delete Cash Purchase Return -> MUST succeed (valid 'Return Reversal' source_module)
    const del = await deleteOwnerPurchaseReturn(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      returnId: pr.returnId,
      reason: 'Undo cash purchase return',
    });
    assert.equal(del.status, 'deleted');
    assert.equal(getStockMicro(h, 'PRD-000001'), 10_000_000);
    assert.equal(getCashBookNetPaisa(h), -400000);
    h.assertIntegrity();
  } finally {
    h.close();
  }
});

test('QA-W4-11: deleteOwnerParty blocks deleting a Supplier with posted V2 Purchases or V2 Supplier Payments', async () => {
  const h = await openFullShop();
  try {
    h.seedProduct({ productId: 'PRD-000001', name: 'Cement 50kg', unit: 'Bag' });
    await openOwnerCashSession(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      operationId: crypto.randomUUID(),
      openingCash: '5000',
      notes: 'Party V2 delete guard',
    });
    const party = await createOwnerParty(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      input: {
        operationId: crypto.randomUUID(),
        displayName: 'V2-Only Supplier',
        phone: '01777889900',
        roles: ['Supplier'],
      },
    });
    assert.equal(party.status, 'created');
    const supId = party.sourceIds.Supplier;

    // Fully paid V2 purchase (0 due, 0 V1 rows — only owner_v2_purchases history)
    const pur = await postOwnerFullPurchaseV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'w4-11-pur',
        date: '2026-11-28',
        supplierId: supId,
        items: [{ productId: 'PRD-000001', name: 'Cement 50kg', qty: 2, unitCost: 400 }],
        paid: 800,
        paymentMethod: 'Cash',
      },
    });
    assert.equal(pur.status, 'created');

    // Deleting a Supplier with live V2 Purchase history MUST conflict!
    const delParty = await deleteOwnerParty(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      partyId: party.partyId,
      reason: 'Should be blocked by V2 purchase history',
    });
    assert.equal(delParty.status, 'conflict', `Expected conflict deleting Supplier with V2 purchase history, got ${delParty.status}`);
    h.assertIntegrity();
  } finally {
    h.close();
  }
});

test('QA-W4-09: Full end-to-end running-shop business day conservation across Sales, Purchases, Payments, Expenses, Finance, Bank Transfers, Cheques & Quotations', async () => {
  const h = await openFullShop();
  try {
    h.seedProduct({ productId: 'PRD-000001', name: 'Cement 50kg', unit: 'Bag', purchasePrice: '400', sellingPrice: '500' });
    h.seedProduct({ productId: 'PRD-000002', name: 'Rod 12mm', unit: 'Kg', purchasePrice: '80', sellingPrice: '100' });
    const supId = h.seedSupplier({ name: 'Bashundhara Supply' });
    const cusId = h.seedCustomer({ name: 'Karim Builders', phone: '01711220033' });

    const cs = await openOwnerCashSession(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      operationId: crypto.randomUUID(),
      openingCash: '10000',
      notes: 'Full business day E2E',
    });
    assert.equal(cs.status, 'started');

    const dbbl = await addOwnerBankAccount(h.scope, {
      token: h.token,
      payload: { accountName: 'DBBL Main', bankName: 'DBBL', accountType: 'Bank', openingBalance: '20000' },
    });
    const bkash = await addOwnerBankAccount(h.scope, {
      token: h.token,
      payload: { accountName: 'bKash Shop', bankName: 'bKash', accountType: 'MFS', openingBalance: '5000' },
    });
    assert.equal(dbbl.status, 'created');
    assert.equal(bkash.status, 'created');

    const pur = await postOwnerFullPurchaseV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'w4-e2e-pur-1',
        date: '2026-11-28',
        supplierId: supId,
        items: [
          { productId: 'PRD-000001', name: 'Cement 50kg', qty: 20, unitCost: 400, sellingPrice: 500 },
          { productId: 'PRD-000002', name: 'Rod 12mm', qty: 50, unitCost: 80, sellingPrice: 100 },
        ],
        paid: 6000,
        payments: [
          { method: 'Cash', amount: 2000 },
          { method: 'Bank', bankAccountId: dbbl.id, amount: 4000 },
        ],
      },
    });
    assert.equal(pur.status, 'created');

    const spay = await postOwnerSupplierPaymentV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'w4-e2e-spay-1',
        supplierId: supId,
        date: '2026-11-28',
        amount: 3500,
        discount: 500,
        payments: [
          { method: 'Cash', amount: 1500 },
          { method: 'Bank', bankAccountId: dbbl.id, amount: 2000 },
        ],
      },
    });
    assert.equal(spay.status, 'created');
    assert.equal(getSupplierDuePaisa(h, supId), 200000);

    const sale = await postOwnerFullSaleV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'w4-e2e-sale-1',
        date: '2026-11-28',
        customerId: cusId,
        customerName: 'Karim Builders',
        items: [
          { productId: 'PRD-000001', name: 'Cement 50kg', qty: 10, unitPrice: 500 },
          { productId: 'PRD-000002', name: 'Rod 12mm', qty: 20, unitPrice: 100 },
        ],
        discount: 200,
        paid: 4800,
        payments: [
          { method: 'Cash', amount: 3000 },
          { method: 'bKash', bankAccountId: bkash.id, amount: 1800 },
        ],
      },
    });
    assert.equal(sale.status, 'created');
    assert.equal(sale.cogs, 5600);

    const qt = await saveOwnerQuotation(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        partyId: cusId,
        customerName: 'Karim Builders',
        date: '2026-11-28',
        validUntil: '2026-12-30',
        lines: [{ productId: 'PRD-000001', name: 'Cement 50kg', qty: 5, rate: 500 }],
      },
    });
    assert.equal(qt.status, 'created');
    const conv = await convertOwnerQuotationToSaleV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      quoteId: qt.quoteId,
      payload: { paid: 2500, paymentMethod: 'Cash', date: '2026-11-28' },
    });
    assert.equal(conv.status, 'converted');

    assert.equal((await receiveOwnerCustomerPayment(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, customerId: cusId, amount: '2500', method: 'Cash', payDate: '2026-11-28',
    })).status, 'created');
    assert.equal((await refundOwnerCustomerAdvance(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, customerId: cusId, amount: '200', method: 'Cash', payDate: '2026-11-28',
    })).status, 'created');
    const cusDet = await readOwnerCustomerDetail(h.shopDb, cusId);
    assert.equal(cusDet.customer['Due Receivable'], 0);
    assert.equal(cusDet.customer['Customer Credit'], 300);

    await addOwnerExpenseCategory(h.scope, { token: h.token, payload: { name: 'Electricity' } });
    assert.equal((await addOwnerExpense(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: { category: 'Electricity', amount: '600', paymentMethod: 'Cash', date: '2026-11-28', description: 'Bill A' },
    })).status, 'created');
    assert.equal((await addOwnerExpense(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: { category: 'Electricity', amount: '400', paymentMethod: 'Bank', bankAccountId: dbbl.id, date: '2026-11-28', description: 'Bill B' },
    })).status, 'created');

    const ownP = await addOwnerFinancePerson(h.scope, { token: h.token, payload: { name: 'Owner', roles: ['Owner'] } });
    const lenP = await addOwnerFinancePerson(h.scope, { token: h.token, payload: { name: 'Lender', roles: ['Lender'] } });
    const borP = await addOwnerFinancePerson(h.scope, { token: h.token, payload: { name: 'Borrower', roles: ['Borrower'] } });
    assert.equal((await addOwnerFinanceTransaction(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: { personId: ownP.id, roleType: 'Owner', type: 'Owner Investment', amount: '3000', paymentMethod: 'Cash', date: '2026-11-28' },
    })).status, 'created');
    assert.equal((await addOwnerFinanceTransaction(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: { personId: lenP.id, roleType: 'Lender', type: 'Loan Received', amount: '4000', paymentMethod: 'Bank', bankAccountId: dbbl.id, date: '2026-11-28' },
    })).status, 'created');
    assert.equal((await addOwnerFinanceTransaction(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: { personId: borP.id, roleType: 'Borrower', type: 'Borrower Loan', amount: '1000', paymentMethod: 'Cash', date: '2026-11-28' },
    })).status, 'created');

    assert.equal((await transferOwnerBankAccounts(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: { fromAccountId: bkash.id, toAccountId: dbbl.id, amount: '1000', date: '2026-11-28' },
    })).status, 'created');

    const chq = await createOwnerCheque(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'w4-e2e-chq-1', direction: 'Received', chequeNumber: 'CHQ-W4-01',
        bankName: 'DBBL', partyName: 'Client Cheque', amount: 1500, depositAccountId: dbbl.id, chequeDate: '2026-11-28',
      },
    });
    assert.equal(chq.status, 'created');
    assert.equal((await transitionOwnerChequeStatus(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, chequeId: chq.chequeId, nextStatus: 'Cleared',
    })).status, 'updated');

    assert.equal(getStockMicro(h, 'PRD-000001'), 5_000_000);
    assert.equal(getStockMicro(h, 'PRD-000002'), 30_000_000);
    assert.equal(getBankBalancePaisa(h, dbbl.id), 2_010_000);
    assert.equal(getBankBalancePaisa(h, bkash.id), 580_000);

    // Cash Session live summary & Close Day must match exact 15,700 expected cash with 0 variance
    const liveSession = await readOwnerCashSession(h.shopDb);
    assert.equal(liveSession.expectedCash, 15700);
    const closed = await closeOwnerCashSession(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      operationId: crypto.randomUUID(),
      countedCash: '15700',
      notes: 'Full day balanced',
    });
    assert.equal(closed.status, 'closed');
    assert.equal(closed.expected, 15700);
    assert.equal(closed.variance, 0);

    const reportTo = dhakaTodayIso() > '2026-12-31' ? dhakaTodayIso() : '2026-12-31';
    const snap = await loadOwnerOperationalSnapshot(h.shopDb, { today: reportTo });
    const salesRep = projectSalesReport(snap, { from: '2026-01-01', to: reportTo }, snap.today);
    const purRep = projectPurchaseReport(snap, { from: '2026-01-01', to: reportTo }, snap.today);
    const profitRep = projectProfitReport(snap, { from: '2026-01-01', to: reportTo }, snap.today);
    const stockRep = projectStockReport(snap);
    const cbRep = projectCashBankReport(snap, { from: '2026-01-01', to: reportTo }, snap.today);
    const bsRep = projectBalanceSheetReport(snap, reportTo);

    assert.equal(salesRep.totals.grossSales, 9300);
    assert.equal(purRep.totals.grossPurchases, 12000);
    assert.equal(purRep.totals.due, 2000);
    assert.equal(profitRep.totals.cogs, 7600);
    assert.equal(profitRep.totals.grossProfit, 1700);
    assert.equal(stockRep.totals.mismatchCount, 0);
    assert.equal(stockRep.totals.inventoryValue, 4400);
    assert.equal(cbRep.cash.closing, 15700);
    assert.equal(cbRep.bankTotals.closing, 25900);
    assert.equal(bsRep.assets.cash, 15700);
    assert.equal(bsRep.assets.bank, 20100);
    assert.equal(bsRep.assets.mobileBanking, 5800);
    assert.equal(bsRep.assets.inventory, 4400);
    assert.equal(snap.financeSummary.ownerCapital, 3000);
    assert.equal(snap.financeSummary.outstandingLoan, 4000);
    assert.equal(snap.financeSummary.borrowerReceivable, 1000);

    h.assertIntegrity();
  } finally {
    h.close();
  }
});

test('QA-W4-12: Negative-stock V2 sale followed by restocking V2 purchase keeps stock and FIFO lot math clean', async () => {
  const h = await openFullShop();
  try {
    h.seedProduct({ productId: 'PRD-000001', name: 'Sanitary Valve', unit: 'Pcs', purchasePrice: '200', sellingPrice: '300' });
    const supId = h.seedSupplier({ name: 'Sanitary Supply' });
    h.seedOpenCashSession();

    // Sell 3 units at 0 initial stock (default negative-stock freedom mode)
    const negSale = await postOwnerFullSaleV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'w4-12-neg-sale',
        date: '2026-11-28',
        items: [{ productId: 'PRD-000001', name: 'Sanitary Valve', qty: 3, unitPrice: 300 }],
        paid: 900,
        paymentMethod: 'Cash',
      },
    });
    assert.equal(negSale.status, 'created');
    assert.equal(negSale.cogs, 600); // fallback purchase_price 200 * 3

    // Restock 10 units @ 220
    const restock = await postOwnerFullPurchaseV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'w4-12-restock',
        date: '2026-11-28',
        supplierId: supId,
        items: [{ productId: 'PRD-000001', name: 'Sanitary Valve', qty: 10, unitCost: 220, sellingPrice: 300 }],
        paid: 0,
      },
    });
    assert.equal(restock.status, 'created');

    // Subsequent sale of 2 units draws FIFO lot @ 220 -> COGS 440
    const nextSale = await postOwnerFullSaleV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'w4-12-next-sale',
        date: '2026-11-28',
        items: [{ productId: 'PRD-000001', name: 'Sanitary Valve', qty: 2, unitPrice: 300 }],
        paid: 600,
        paymentMethod: 'Cash',
      },
    });
    assert.equal(nextSale.status, 'created');
    assert.equal(nextSale.cogs, 440);
    assert.equal(getV2LotsMicro(h, 'PRD-000001'), 8_000_000);
    h.assertIntegrity();
  } finally {
    h.close();
  }
});
