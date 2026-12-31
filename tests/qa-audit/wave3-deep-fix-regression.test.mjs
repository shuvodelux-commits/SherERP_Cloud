/**
 * Wave 3 Deep-Fix Regression Suite (promoted from RED probes to GREEN regression tests).
 * Covers all 11 confirmed Wave 3 defects plus configurable Cash Session settings,
 * freedom-mode V2 Purchase Returns + Deletion, and Owner-configurable Staff Delete Windows.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Hono } from 'hono';
import { openRealOwnerShopDb } from '../fixtures/m03-owner-real-sqlite-harness.mjs';
import { openOwnerCashSession } from '../../src/db/m03-owner-mvp-purchase.ts';
import { addOwnerBankAccount, setOwnerBankAccountStatus } from '../../src/db/m03-owner-bank-cash.ts';
import {
  postOwnerFullSaleV2,
  postOwnerFullPurchaseV2,
  updateOwnerPurchaseV2,
  postOwnerSupplierPaymentV2,
  voidOwnerSaleV2,
} from '../../src/db/m03-owner-full-transactions-v2.ts';
import {
  completeOwnerReturnBatch,
  completeOwnerPurchaseReturn,
  deleteOwnerPurchaseReturn,
  searchOwnerPurchasesForReturn,
  readOwnerPurchaseForReturn,
} from '../../src/db/m03-owner-returns-edits.ts';
import { deleteOwnerRecord, readOwnerDeletedRecords } from '../../src/db/m03-owner-delete-engine.ts';
import { registerOwnerProductSerials } from '../../src/db/m03-owner-warranty-serials.ts';
import { saveOwnerQuotation, convertOwnerQuotationToSaleV2 } from '../../src/db/m06-owner-quotations.ts';
import { readOwnerSupplierLedgerStatement } from '../../src/db/m03-owner-party-counter.ts';
import { readOwnerPartyRoleLedger } from '../../src/db/m03-owner-parties-read.ts';
import { createOwnerParty } from '../../src/db/m03-owner-parties-write.ts';
import { loadOwnerOperationalSnapshot } from '../../src/db/m03-owner-analytics-snapshot.ts';
import { updateOwnerSettings } from '../../src/db/m03-owner-settings.ts';
import { evaluateStaffDeleteWindow } from '../../src/auth/m04-staff-rbac-policy.ts';
import { projectProfitReport } from '../../src/modules/profit-report-read.ts';
import { projectPurchaseReport } from '../../src/modules/purchase-report-read.ts';
import { registerOwnerFullTransactionsV2Routes } from '../../src/modules/m06-owner-full-transactions-v2-routes.ts';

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

function withAsyncInterleaving(scope) {
  const inner = scope.shopDb;
  const wrapStmt = (st) => ({
    bind(...args) { return wrapStmt(st.bind(...args)); },
    async first() { await new Promise(r => setTimeout(r, 1)); return st.first(); },
    async all() { await new Promise(r => setTimeout(r, 1)); return st.all(); },
    async run() { await new Promise(r => setTimeout(r, 1)); return st.run(); },
    _exec() { return st._exec(); },
  });
  return {
    ...scope,
    shopDb: {
      prepare(sql) { return wrapStmt(inner.prepare(sql)); },
      async batch(stmts) { await new Promise(r => setTimeout(r, 1)); return inner.batch(stmts); },
    },
  };
}

const getStockMicro = (h, pid) =>
  Number(h.sqlite.prepare('SELECT quantity_micro FROM owner_mvp_product_stock WHERE product_id=?').get(pid)?.quantity_micro ?? 0);

test('RED-W3-01: Profit Report shows 0 COGS (100% fake profit) for V2 Sales', async () => {
  const h = await openFullShop();
  try {
    h.seedProduct({ productId: 'PRD-000001', name: 'Cement', unit: 'Bag', purchasePrice: '450', sellingPrice: '550' });
    const supId = h.seedSupplier();
    const cs = h.seedOpenCashSession();
    h.seedCreditPurchase({ supplierId: supId, cashSequence: cs }); // 10 @ 450

    const sale = await postOwnerFullSaleV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'red-w3-cogs-1',
        date: '2026-11-28',
        items: [{ productId: 'PRD-000001', name: 'Cement', qty: 4, unitPrice: 550 }],
        paid: 2200,
      },
    });
    assert.equal(sale.status, 'created');
    assert.equal(sale.cogs, 1800); // 4 * 450

    const snap = await loadOwnerOperationalSnapshot(h.shopDb, { today: '2026-11-28' });
    const profit = projectProfitReport(snap, { from: '2026-11-01', to: '2026-11-30' }, snap.today);
    assert.equal(profit.totals.cogs, 1800, `Profit report reported COGS=${profit.totals.cogs} instead of 1800!`);
    assert.equal(profit.totals.grossProfit, 400);
  } finally { h.close(); }
});

test('RED-W3-02: voidOwnerSaleV2 after partial Sales Return double-restores stock & double-refunds cash', async () => {
  const h = await openFullShop();
  try {
    h.seedProduct({ productId: 'PRD-000001', name: 'Cement', unit: 'Bag' });
    const supId = h.seedSupplier();
    await openOwnerCashSession(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, operationId: crypto.randomUUID(), openingCash: '5000', notes: 'Void after return',
    });
    h.seedCreditPurchase({ supplierId: supId, cashSequence: 1 }); // 10 bags

    const sale = await postOwnerFullSaleV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'red-w3-void-after-ret',
        date: '2026-11-28',
        items: [{ productId: 'PRD-000001', name: 'Cement', qty: 5, unitPrice: 500 }],
        paid: 2500,
      },
    });
    assert.equal(sale.status, 'created');
    const ret = await completeOwnerReturnBatch(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        invoiceId: sale.invoiceId,
        items: [{ productId: 'PRD-000001', qty: 2, unitRefund: 500 }],
        refundMethod: 'Cash',
        date: '2026-11-28',
      },
    });
    assert.equal(ret.status, 'created');

    // Voiding sale while active return exists MUST conflict (not restore +5 on top of +2 -> stock 12!)
    const voidRes = await voidOwnerSaleV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      invoiceId: sale.invoiceId,
      reason: 'Attempt void with active return',
    });
    assert.equal(voidRes.status, 'conflict', `Expected conflict when voiding sale with active returns, got ${voidRes.status}; stock=${getStockMicro(h, 'PRD-000001') / 1e6}`);
  } finally { h.close(); }
});

test('RED-W3-03: Supplier Ledger Statement, Unified Party Supplier Ledger & Purchase Report miss V2 Purchases and V2 Supplier Payments', async () => {
  const h = await openFullShop();
  try {
    h.seedProduct({ productId: 'PRD-000001', name: 'Cement', unit: 'Bag' });
    await openOwnerCashSession(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      operationId: crypto.randomUUID(),
      openingCash: '5000',
      notes: 'Sup ledger sync',
    });
    const p = await createOwnerParty(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      input: { operationId: crypto.randomUUID(), displayName: 'V2 Supplier Co', phone: '01711119999', roles: ['Supplier'] },
    });
    const supId = p.sourceIds.Supplier;

    const pur = await postOwnerFullPurchaseV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'red-w3-sup-pur',
        date: '2026-11-28',
        supplierId: supId,
        items: [{ productId: 'PRD-000001', name: 'Cement', qty: 4, unitCost: 500 }],
        paid: 0,
      },
    });
    assert.equal(pur.status, 'created');
    const spay = await postOwnerSupplierPaymentV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: { operationId: 'red-w3-sup-pay', supplierId: supId, date: '2026-11-28', amount: 800 },
    });
    assert.equal(spay.status, 'created');

    // Counter Supplier Statement must show BOTH the V2 purchase and the V2 payment!
    const counterStmt = await readOwnerSupplierLedgerStatement(h.shopDb, { partyId: supId });
    assert.equal(counterStmt.rows.length, 2, `Counter Supplier Ledger Statement had ${counterStmt.rows.length} rows instead of 2!`);

    // Unified Party Role Ledger for Supplier must show BOTH and reconcile closingBalancePaisa = 120000!
    const partyLed = await readOwnerPartyRoleLedger(h.shopDb, p.partyId, 'Supplier');
    assert.equal(partyLed.entries.length, 2, `Unified Party Supplier Ledger had ${partyLed.entries.length} entries instead of 2!`);
    assert.equal(partyLed.closingBalancePaisa, 120000);

    // Purchase Report must reflect the 800 paidLater settlement -> due 1200!
    const snap = await loadOwnerOperationalSnapshot(h.shopDb, { today: '2026-11-28' });
    const purRep = projectPurchaseReport(snap, { from: '2026-11-01', to: '2026-11-30' }, snap.today);
    assert.equal(purRep.totals.due, 1200, `Purchase Report showed due=${purRep.totals.due} instead of 1200!`);
  } finally { h.close(); }
});

test('RED-W3-04: Analytics snapshot assigns MULTI instead of per-item invoiceId and Walk-in customer on multi-invoice return batches', async () => {
  const h = await openFullShop();
  try {
    h.seedProduct({ productId: 'PRD-000001', name: 'Cement', unit: 'Bag' });
    const supId = h.seedSupplier();
    const cusId = h.seedCustomer({ name: 'Multi Buyer', phone: '01722223333' });
    const cs = h.seedOpenCashSession();
    h.seedCreditPurchase({ supplierId: supId, cashSequence: cs });

    const inv1 = await postOwnerFullSaleV2(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: { operationId: 'red-multi-inv-1', date: '2026-11-28', customerId: cusId, customerName: 'Multi Buyer', items: [{ productId: 'PRD-000001', qty: 2, unitPrice: 500 }], paid: 0 },
    });
    const inv2 = await postOwnerFullSaleV2(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: { operationId: 'red-multi-inv-2', date: '2026-11-28', customerId: cusId, customerName: 'Multi Buyer', items: [{ productId: 'PRD-000001', qty: 2, unitPrice: 500 }], paid: 0 },
    });
    assert.equal(inv1.status, 'created');
    assert.equal(inv2.status, 'created');
    const ret = await completeOwnerReturnBatch(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: {
        customerId: cusId,
        invoices: [
          { invoiceId: inv1.invoiceId, items: [{ productId: 'PRD-000001', qty: 1, unitRefund: 500 }] },
          { invoiceId: inv2.invoiceId, items: [{ productId: 'PRD-000001', qty: 1, unitRefund: 500 }] },
        ],
        refundMethod: 'Store Credit',
        date: '2026-11-28',
      },
    });
    assert.equal(ret.status, 'created');

    const snap = await loadOwnerOperationalSnapshot(h.shopDb, { today: '2026-11-28' });
    assert.equal(snap.salesReturnItems[0]['Invoice ID'], inv1.invoiceId, `Expected ${inv1.invoiceId}, got ${snap.salesReturnItems[0]['Invoice ID']}`);
    assert.equal(snap.daybookSnapshot.salesReturns[0]['Customer Name'], 'Multi Buyer');
  } finally { h.close(); }
});

test('RED-W3-05: Same Serial/IMEI can be sold TWICE to two different customers in postOwnerFullSaleV2', async () => {
  const h = await openFullShop();
  try {
    h.seedProduct({ productId: 'PRD-000001', name: 'Phone', unit: 'Pcs' });
    const supId = h.seedSupplier();
    const cs = h.seedOpenCashSession();
    h.seedCreditPurchase({ supplierId: supId, cashSequence: cs });
    await registerOwnerProductSerials(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: { productId: 'PRD-000001', entries: [{ serialNumber: 'IMEI-UNIQUE-1' }] },
    });

    const s1 = await postOwnerFullSaleV2(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: { operationId: 'red-srl-1', date: '2026-11-28', customerName: 'Buyer A', items: [{ productId: 'PRD-000001', qty: 1, unitPrice: 1000, serialNumber: 'IMEI-UNIQUE-1' }], paid: 0 },
    });
    assert.equal(s1.status, 'created');

    // Selling the EXACT SAME IMEI again MUST fail with conflict!
    const s2 = await postOwnerFullSaleV2(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: { operationId: 'red-srl-2', date: '2026-11-28', customerName: 'Buyer B', items: [{ productId: 'PRD-000001', qty: 1, unitPrice: 1000, serialNumber: 'IMEI-UNIQUE-1' }], paid: 0 },
    });
    assert.equal(s2.status, 'conflict', `Expected conflict on double-selling IMEI, got ${s2.status}`);
  } finally { h.close(); }
});

test('RED-W3-06: Concurrent convertOwnerQuotationToSaleV2 with distinct operationIds creates TWO sales & double-deducts stock', async () => {
  const h = await openFullShop();
  try {
    h.seedProduct({ productId: 'PRD-000001', name: 'Inverter', unit: 'Pcs' });
    const supId = h.seedSupplier();
    const cs = h.seedOpenCashSession();
    h.seedCreditPurchase({ supplierId: supId, cashSequence: cs }); // 10

    const qt = await saveOwnerQuotation(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: { customerName: 'Race Quote', date: '2026-11-28', validUntil: '2026-12-30', lines: [{ productId: 'PRD-000001', name: 'Inverter', qty: 3, rate: 500 }] },
    });
    assert.equal(qt.status, 'created');

    const asyncScope = withAsyncInterleaving(h.scope);
    const [c1, c2] = await Promise.all([
      convertOwnerQuotationToSaleV2(asyncScope, { token: h.token, ownerSubject: h.ownerSubject, quoteId: qt.quoteId, payload: { operationId: 'race-qt-op-1', paid: 0, date: '2026-11-28' }, nowMs: Date.parse('2026-11-28T06:00:00Z') }),
      convertOwnerQuotationToSaleV2(asyncScope, { token: h.token, ownerSubject: h.ownerSubject, quoteId: qt.quoteId, payload: { operationId: 'race-qt-op-2', paid: 0, date: '2026-11-28' }, nowMs: Date.parse('2026-11-28T06:00:00Z') }),
    ]);
    const salesCount = h.sqlite.prepare("SELECT COUNT(*) AS n FROM owner_v2_sales WHERE status='Posted'").get().n;
    assert.equal(salesCount, 1, `Concurrent quotation conversion created ${salesCount} sales! statuses=${c1.status},${c2.status}`);
    assert.equal(getStockMicro(h, 'PRD-000001'), 7_000_000);
  } finally { h.close(); }
});

test('RED-W3-07: Concurrent updateOwnerPurchaseV2 applies BOTH stock deltas on stale preflight read', async () => {
  const h = await openFullShop();
  try {
    h.seedProduct({ productId: 'PRD-000001', name: 'Cement', unit: 'Bag' });
    const supId = h.seedSupplier();
    h.seedOpenCashSession();
    const pur = await postOwnerFullPurchaseV2(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: { operationId: 'red-conc-upd-pur', date: '2026-11-28', supplierId: supId, items: [{ productId: 'PRD-000001', name: 'Cement', qty: 10, unitCost: 400 }], paid: 0 },
    });
    assert.equal(pur.status, 'created');

    const asyncScope = withAsyncInterleaving(h.scope);
    const [u1, u2] = await Promise.all([
      updateOwnerPurchaseV2(asyncScope, { token: h.token, ownerSubject: h.ownerSubject, purchaseId: pur.purchaseId, payload: { items: [{ productId: 'PRD-000001', name: 'Cement', qty: 12, unitCost: 400 }], reason: 'Edit A' } }),
      updateOwnerPurchaseV2(asyncScope, { token: h.token, ownerSubject: h.ownerSubject, purchaseId: pur.purchaseId, payload: { items: [{ productId: 'PRD-000001', name: 'Cement', qty: 12, unitCost: 400 }], reason: 'Edit B' } }),
    ]);
    // Must not end up with 14 in stock (10 + 2 + 2) when final purchase qty is 12!
    assert.equal(getStockMicro(h, 'PRD-000001'), 12_000_000, `Stock drifted to ${getStockMicro(h, 'PRD-000001') / 1e6} after concurrent purchase edits (${u1.status}, ${u2.status})!`);
  } finally { h.close(); }
});

test('RED-W3-08: Delete Engine omits owner_delete_log for V2 Sale and blocks V2 Supplier Payment deletion', async () => {
  const h = await openFullShop();
  try {
    h.seedProduct({ productId: 'PRD-000001', name: 'Cement', unit: 'Bag' });
    const supId = h.seedSupplier();
    await openOwnerCashSession(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, operationId: crypto.randomUUID(), openingCash: '5000', notes: 'Del engine V2',
    });
    const sale = await postOwnerFullSaleV2(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: { operationId: 'red-del-v2-sale', date: '2026-11-28', items: [{ productId: 'PRD-000001', qty: 1, unitPrice: 500 }], paid: 500 },
    });
    const delSale = await deleteOwnerRecord(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, moduleKey: 'sale', recordId: sale.invoiceId, reason: 'Delete V2 sale',
    });
    assert.equal(delSale.status, 'deleted');
    const delLog = await readOwnerDeletedRecords(h.shopDb, '');
    assert.ok(Array.isArray(delLog) && delLog.some(r => r.recordId === sale.invoiceId), 'Deleted V2 sale missing from owner_delete_log!');

    const spay = await postOwnerSupplierPaymentV2(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: { operationId: 'red-del-v2-spay', supplierId: supId, date: '2026-11-28', amount: 300 },
    });
    const delSpay = await deleteOwnerRecord(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, moduleKey: 'supplier-payment', recordId: spay.paymentId, reason: 'Reverse V2 supplier payment',
    });
    assert.equal(delSpay.status, 'deleted', `Expected V2 supplier payment deletion to succeed, got ${delSpay.status}`);
  } finally { h.close(); }
});

test('RED-W3-09: V2 HTTP routes return 503 instead of 409 on inactive bank account conflict', async () => {
  const h = await openFullShop();
  try {
    h.seedProduct({ productId: 'PRD-000001', name: 'Cement', unit: 'Bag' });
    const bank = await addOwnerBankAccount(h.scope, {
      token: h.token, payload: { accountName: 'Inactive Bank', bankName: 'City', accountType: 'Bank', openingBalance: '1000' },
    });
    await setOwnerBankAccountStatus(h.scope, { token: h.token, bankAccountId: bank.id, status: 'Inactive' });

    const app = new Hono();
    registerOwnerFullTransactionsV2Routes(app, {
      protectLogin: async (_c, next) => next(),
      limitBody: async (_c, next) => next(),
      currentOwnerContext: async () => ({ scope: h.scope, token: h.token, ownerSubject: h.ownerSubject, isStaff: false }),
    });
    const env = { OWNER_WRITE_GRANTS_ENABLED: 'true', OWNER_FULL_TRANSACTIONS_V2_ENABLED: 'true' };
    const res = await app.request('https://owner.example.test/api/owner/v2/sales', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        items: [{ productId: 'PRD-000001', qty: 1, rate: 500 }],
        paid: 500,
        payments: [{ method: 'Bank', bankAccountId: bank.id, amount: 500 }],
      }),
    }, env);
    assert.equal(res.status, 409, `Expected HTTP 409 Conflict for inactive bank account, got HTTP ${res.status}`);
  } finally { h.close(); }
});

test('RED-W3-10: V2 Purchases cannot be searched or returned via Purchase Returns module', async () => {
  const h = await openFullShop();
  try {
    h.seedProduct({ productId: 'PRD-000001', name: 'Cement', unit: 'Bag' });
    const supId = h.seedSupplier();
    h.seedOpenCashSession();
    const pur = await postOwnerFullPurchaseV2(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: { operationId: 'red-v2-pur-ret', date: '2026-11-28', supplierId: supId, items: [{ productId: 'PRD-000001', name: 'Cement', qty: 5, unitCost: 400 }], paid: 0 },
    });
    assert.equal(pur.status, 'created');
    const found = await searchOwnerPurchasesForReturn(h.shopDb, pur.purchaseId);
    assert.ok(found.some(p => p.purchaseId === pur.purchaseId), 'V2 purchase missing from searchOwnerPurchasesForReturn');
    const ret = await completeOwnerPurchaseReturn(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: { purchaseId: pur.purchaseId, items: [{ productId: 'PRD-000001', qty: 2, unitCost: 400 }], refundMethod: 'Supplier Credit', date: '2026-11-28' },
    });
    assert.equal(ret.status, 'created', `Expected V2 purchase return to succeed, got ${ret.status}`);
  } finally { h.close(); }
});

test('RED-W3-11: V2 Purchases report 0 Inventory Asset Value and lotMismatch=1 in Stock Report & Balance Sheet', async () => {
  const h = await openFullShop();
  try {
    const { projectStockReport } = await import('../../src/modules/stock-report-read.ts');
    const { projectBalanceSheetReport } = await import('../../src/modules/balance-sheet-report-read.ts');
    h.seedProduct({ productId: 'PRD-000001', name: 'Cement', unit: 'Bag', purchasePrice: '400', sellingPrice: '500' });
    const supId = h.seedSupplier();
    h.seedOpenCashSession();
    const pur = await postOwnerFullPurchaseV2(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: { operationId: 'red-w3-v2-stock-val', date: '2026-11-28', supplierId: supId, items: [{ productId: 'PRD-000001', name: 'Cement', qty: 10, unitCost: 400, sellingPrice: 500 }], paid: 0 },
    });
    assert.equal(pur.status, 'created');

    const snap = await loadOwnerOperationalSnapshot(h.shopDb, { today: '2026-11-28' });
    const stockRep = projectStockReport(snap);
    const bsRep = projectBalanceSheetReport(snap, '2026-11-28');
    assert.equal(stockRep.totals.mismatchCount, 0, `Stock report flagged ${stockRep.totals.mismatchCount} lot mismatch(es) for V2 purchase!`);
    assert.equal(stockRep.totals.inventoryValue, 4000, `Stock report valued 10 bags @ 400 as ${stockRep.totals.inventoryValue}!`);
    assert.equal(bsRep.assets.inventory, 4000, `Balance Sheet valued inventory as ${bsRep.assets.inventory}!`);
  } finally { h.close(); }
});

test('QA-W3-12: Configurable Require Cash Session setting toggles strict enforcement ON/OFF for V2 Cash transactions', async () => {
  const h = await openFullShop();
  try {
    h.seedProduct({ productId: 'PRD-000001', name: 'Cement', unit: 'Bag' });
    const supId = h.seedSupplier();

    // Default OFF (freedom mode): V2 Cash Purchase & Sale succeed without an open Cash Session
    const purOff = await postOwnerFullPurchaseV2(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: { operationId: 'qa-cs-off-pur', date: '2026-11-28', supplierId: supId, items: [{ productId: 'PRD-000001', name: 'Cement', qty: 5, unitCost: 400 }], paid: 2000, paymentMethod: 'Cash' },
    });
    assert.equal(purOff.status, 'created');
    const saleOff = await postOwnerFullSaleV2(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: { operationId: 'qa-cs-off-sale', date: '2026-11-28', customerName: 'Walk-in', items: [{ productId: 'PRD-000001', name: 'Cement', qty: 1, rate: 500 }], paid: 500, paymentMethod: 'Cash' },
    });
    assert.equal(saleOff.status, 'created');

    // Turn ON Require Cash Session via Settings
    const savedOn = await updateOwnerSettings(h.scope, { token: h.token, payload: { 'Require Cash Session': true } });
    assert.equal(savedOn.status, 'saved');

    // Now V2 Cash Sale, Cash Purchase, and Cash Supplier Payment MUST fail with session-required
    const saleBlocked = await postOwnerFullSaleV2(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: { operationId: 'qa-cs-on-sale-blk', date: '2026-11-28', customerName: 'Walk-in', items: [{ productId: 'PRD-000001', name: 'Cement', qty: 1, rate: 500 }], paid: 500, paymentMethod: 'Cash' },
    });
    assert.equal(saleBlocked.status, 'session-required');

    const purBlocked = await postOwnerFullPurchaseV2(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: { operationId: 'qa-cs-on-pur-blk', date: '2026-11-28', supplierId: supId, items: [{ productId: 'PRD-000001', name: 'Cement', qty: 2, unitCost: 400 }], paid: 800, paymentMethod: 'Cash' },
    });
    assert.equal(purBlocked.status, 'session-required');

    const spayBlocked = await postOwnerSupplierPaymentV2(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: { operationId: 'qa-cs-on-spay-blk', date: '2026-11-28', supplierId: supId, amount: 100, paymentMethod: 'Cash' },
    });
    assert.equal(spayBlocked.status, 'session-required');

    // Credit (0 cash) V2 purchase still succeeds even when Cash Session is ON & closed
    const creditOk = await postOwnerFullPurchaseV2(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: { operationId: 'qa-cs-on-credit-ok', date: '2026-11-28', supplierId: supId, items: [{ productId: 'PRD-000001', name: 'Cement', qty: 2, unitCost: 400 }], paid: 0 },
    });
    assert.equal(creditOk.status, 'created');

    // Opening a Cash Session unblocks V2 Cash Sale immediately
    h.seedOpenCashSession();
    const saleOpen = await postOwnerFullSaleV2(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: { operationId: 'qa-cs-on-sale-ok', date: '2026-11-28', customerName: 'Walk-in', items: [{ productId: 'PRD-000001', name: 'Cement', qty: 1, rate: 500 }], paid: 500, paymentMethod: 'Cash' },
    });
    assert.equal(saleOpen.status, 'created');

    // Turning Require Cash Session back OFF works cleanly
    const savedOff = await updateOwnerSettings(h.scope, { token: h.token, payload: { 'Require Cash Session': false } });
    assert.equal(savedOff.status, 'saved');
  } finally { h.close(); }
});

test('QA-W3-13: Freedom-mode V2 Purchase Return caution prompt + atomic Purchase Return Deletion & double-delete block', async () => {
  const h = await openFullShop();
  try {
    h.seedProduct({ productId: 'PRD-000001', name: 'Cement', unit: 'Bag' });
    const supId = h.seedSupplier();
    h.seedOpenCashSession();

    const pur = await postOwnerFullPurchaseV2(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: { operationId: 'qa-pr-del-pur', date: '2026-11-28', supplierId: supId, items: [{ productId: 'PRD-000001', name: 'Cement', qty: 10, unitCost: 400 }], paid: 0 },
    });
    assert.equal(pur.status, 'created');

    // Readback shows PURCHASE_FULL_DUE caution
    const detail = await readOwnerPurchaseForReturn(h.shopDb, pur.purchaseId);
    assert.equal(detail.purchaseId, pur.purchaseId);
    assert.ok(detail.cautions.some(c => c.code === 'PURCHASE_FULL_DUE'));

    // Unknown refundMethod rejected cleanly
    const badMeth = await completeOwnerPurchaseReturn(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: { purchaseId: pur.purchaseId, items: [{ productId: 'PRD-000001', qty: 2, unitCost: 400 }], refundMethod: 'Bitcoin', date: '2026-11-28' },
    });
    assert.equal(badMeth.status, 'invalid');

    // Opt-in caution confirmation gate returns caution-required before confirmCaution: true
    const caution = await completeOwnerPurchaseReturn(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: { purchaseId: pur.purchaseId, items: [{ productId: 'PRD-000001', qty: 3, unitCost: 400 }], refundMethod: 'Supplier Credit', date: '2026-11-28', requireCautionConfirmation: true },
    });
    assert.equal(caution.status, 'caution-required');
    assert.ok(caution.cautions.some(c => c.code === 'PURCHASE_FULL_DUE'));

    // Confirming caution creates the return (stock 10 -> 7, supplier due 4000 -> 2800)
    const ret = await completeOwnerPurchaseReturn(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: { purchaseId: pur.purchaseId, items: [{ productId: 'PRD-000001', qty: 3, unitCost: 400 }], refundMethod: 'Supplier Credit', date: '2026-11-28', requireCautionConfirmation: true, confirmCaution: true },
    });
    assert.equal(ret.status, 'created');
    assert.equal(h.sqlite.prepare("SELECT quantity_micro FROM owner_mvp_product_stock WHERE product_id='PRD-000001'").get().quantity_micro, 7_000_000);
    assert.equal(h.sqlite.prepare('SELECT current_due_paisa FROM owner_supplier_master WHERE supplier_id=?').get(supId).current_due_paisa, 280000);

    // Delete the purchase return -> restores stock (7 -> 10), V2 stock lot (7 -> 10), supplier due (2800 -> 4000), logs owner_delete_log
    const del = await deleteOwnerPurchaseReturn(h.scope, { token: h.token, ownerSubject: h.ownerSubject, returnId: ret.returnId, reason: 'Returned by mistake' });
    assert.equal(del.status, 'deleted');
    assert.equal(h.sqlite.prepare("SELECT quantity_micro FROM owner_mvp_product_stock WHERE product_id='PRD-000001'").get().quantity_micro, 10_000_000);
    assert.equal(h.sqlite.prepare("SELECT qty_micro FROM owner_v2_stock_lots WHERE purchase_id=?").get(pur.purchaseId).qty_micro, 10_000_000);
    assert.equal(h.sqlite.prepare('SELECT current_due_paisa FROM owner_supplier_master WHERE supplier_id=?').get(supId).current_due_paisa, 400000);

    // Double-delete blocked cleanly
    const del2 = await deleteOwnerPurchaseReturn(h.scope, { token: h.token, ownerSubject: h.ownerSubject, returnId: ret.returnId, reason: 'Duplicate delete' });
    assert.equal(del2.status, 'conflict');
  } finally { h.close(); }
});

test('QA-W3-14: Owner-configurable Staff Delete Windows enforce Settings role limits while keeping Admin freedom', () => {
  const admin = { authenticated: true, role: 'Administrator', permissions: { all: true } };
  assert.equal(evaluateStaffDeleteWindow(admin, 'sales', '2020-01-01', '2026-11-28').allowed, true);

  const cashierDisabled = { authenticated: true, role: 'Cashier', permissions: { sales: { view: true, add: true, delete: 'disabled' } } };
  assert.equal(evaluateStaffDeleteWindow(cashierDisabled, 'sales', '2026-11-28', '2026-11-28').allowed, false);

  const cashierSameDay = { authenticated: true, role: 'Cashier', permissions: { sales: { view: true, delete: 'same' } } };
  assert.equal(evaluateStaffDeleteWindow(cashierSameDay, 'sales', '2026-11-28', '2026-11-28').allowed, true);
  assert.equal(evaluateStaffDeleteWindow(cashierSameDay, 'sales', '2026-11-27', '2026-11-28').allowed, false);

  const manager7Days = { authenticated: true, role: 'Manager', permissions: { returns: { view: true, delete: '7' } } };
  assert.equal(evaluateStaffDeleteWindow(manager7Days, 'returns', '2026-11-21', '2026-11-28').allowed, true);
  assert.equal(evaluateStaffDeleteWindow(manager7Days, 'returns', '2026-11-20', '2026-11-28').allowed, false);

  const seniorUnlimited = { authenticated: true, role: 'Senior', permissions: { purchase: { view: true, delete: 'unlimited' } } };
  assert.equal(evaluateStaffDeleteWindow(seniorUnlimited, 'purchase', '2024-01-01', '2026-11-28').allowed, true);
});

