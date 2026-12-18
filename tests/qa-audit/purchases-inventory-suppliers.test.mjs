import test from 'node:test';
import { openOwnerCashSession } from '../../src/db/m03-owner-mvp-purchase.js';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { openRealOwnerShopDb } from '../fixtures/m03-owner-real-sqlite-harness.mjs';
import { addOwnerBankAccount } from '../../src/db/m03-owner-bank-cash.js';
import {
  postOwnerFullPurchaseV2,
  updateOwnerPurchaseV2,
  deleteOwnerPurchaseV2,
  postOwnerSupplierPaymentV2,
  postOwnerFullSaleV2,
  readOwnerFullPurchasesV2,
} from '../../src/db/m03-owner-full-transactions-v2.js';
import {
  completeOwnerPurchaseReturn,
  readOwnerPurchaseReturnHistory,
  updateOwnerPurchase,
} from '../../src/db/m03-owner-returns-edits.js';
import {
  adjustOwnerProductStock,
  setOwnerProductStatus,
  readOwnerProductLots,
  readOwnerAllStockLots,
  correctOwnerStockLotCosts,
} from '../../src/db/m03-owner-products-master.js';
import { postOwnerSupplierCashPayment } from '../../src/db/m08-owner-supplier-cash-pay.js';

const EXTRA_MIGRATIONS = [
  'staging-migrations/shop-owner-write/0030_owner_staff_auth_sessions.sql',
  'staging-migrations/shop-owner-write/0031_owner_warranty_and_serials.sql',
  'staging-migrations/shop-owner-write/0032_owner_import_and_purchase_drafts.sql',
  'staging-migrations/shop-owner-write/0033_owner_audit_recycle_and_alerts.sql',
  'staging-migrations/shop-owner-write/0034_owner_full_transactions_v2.sql',
  'staging-migrations/shop-owner-write/0035_owner_quotations_and_cheques.sql',
];

async function openFullShop() {
  const h = await openRealOwnerShopDb();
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
const getSupplierDuePaisa = (h, sid) =>
  Number(h.sqlite.prepare('SELECT current_due_paisa FROM owner_supplier_master WHERE supplier_id=?').get(sid)?.current_due_paisa ?? 0);
const getBankBalancePaisa = (h, accId) =>
  Number(h.sqlite.prepare('SELECT current_balance_paisa FROM owner_bank_accounts WHERE account_id=?').get(accId)?.current_balance_paisa ?? 0);
const getCashBookNetPaisa = (h) =>
  Number(h.sqlite.prepare('SELECT COALESCE(SUM(credit_paisa - debit_paisa), 0) AS net FROM owner_cash_book').get()?.net ?? 0);

test('QA-PUR-01: V1 credit purchase -> multiple purchase returns (Supplier Credit, Cash, Bank), over-return & sold-stock blocks', async () => {
  const h = await openFullShop();
  try {
    h.seedProduct({ productId: 'PRD-000001', name: 'Cement 50kg', unit: 'Bag', purchasePrice: '450', sellingPrice: '520' });
    const supId = h.seedSupplier({ name: 'Padma Cement' });
    const cs = h.seedOpenCashSession();
    const pur = h.seedCreditPurchase({
      supplierId: supId,
      cashSequence: cs,
      date: '2026-11-28',
      items: [{ productId: 'PRD-000001', productName: 'Cement 50kg', unit: 'Bag', qtyMicro: 10_000_000, unitPricePaisa: 45000, sellPricePaisa: 52000, unitRevision: 0 }],
    });
    const bank = await addOwnerBankAccount(h.scope, {
      token: h.token,
      payload: { accountName: 'Supplier Bank', bankName: 'IBBL', accountType: 'Bank', openingBalance: '1000' },
    });

    assert.equal(getStockMicro(h, 'PRD-000001'), 10_000_000);
    assert.equal(getSupplierDuePaisa(h, supId), 450000); // 10 * 450

    // Sell 6 bags so only 4 remain in stock
    h.seedCashSale({ cashSequence: cs, lotSequence: 1, productId: 'PRD-000001', qtyMicro: 6_000_000, unitPricePaisa: 52000 });
    assert.equal(getStockMicro(h, 'PRD-000001'), 4_000_000);

    // Purchase return of 5 bags (exceeds remaining stock of 4) MUST conflict!
    const overStock = await completeOwnerPurchaseReturn(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        purchaseId: pur.purchaseId,
        items: [{ productId: 'PRD-000001', qty: 5, unitCost: 450 }],
        refundMethod: 'Supplier Credit',
        reason: 'Too many returned',
        date: '2026-11-28',
      },
    });
    assert.equal(overStock.status, 'conflict');

    // Return 2 bags via Supplier Credit -> stock 2, supplier due -900 (3600)
    const pr1 = await completeOwnerPurchaseReturn(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        purchaseId: pur.purchaseId,
        items: [{ productId: 'PRD-000001', qty: 2, unitCost: 450 }],
        refundMethod: 'Supplier Credit',
        reason: 'Damaged 2',
        date: '2026-11-28',
      },
    });
    assert.equal(pr1.status, 'created');
    assert.equal(getStockMicro(h, 'PRD-000001'), 2_000_000);
    assert.equal(getSupplierDuePaisa(h, supId), 360000);

    // Return 1 bag via Cash -> stock 1, cash book +450
    const pr2 = await completeOwnerPurchaseReturn(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        purchaseId: pur.purchaseId,
        items: [{ productId: 'PRD-000001', qty: 1, unitCost: 450 }],
        refundMethod: 'Cash',
        reason: 'Cash refund 1',
        date: '2026-11-28',
      },
    });
    assert.equal(pr2.status, 'created');
    assert.equal(getStockMicro(h, 'PRD-000001'), 1_000_000);
    assert.equal(getCashBookNetPaisa(h), 45000);

    // Return 1 bag via Bank -> stock 0, bank balance +450 (1450)
    const pr3 = await completeOwnerPurchaseReturn(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        purchaseId: pur.purchaseId,
        items: [{ productId: 'PRD-000001', qty: 1, unitCost: 450 }],
        refundMethod: 'Bank',
        bankAccountId: bank.id,
        reason: 'Bank refund 1',
        date: '2026-11-28',
      },
    });
    assert.equal(pr3.status, 'created');
    assert.equal(getStockMicro(h, 'PRD-000001'), 0);
    assert.equal(getBankBalancePaisa(h, bank.id), 145000);

    // Immutable V1 purchase financial edit must conflict
    const badEdit = await updateOwnerPurchase(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      purchaseId: pur.purchaseId,
      payload: { totalAmount: 100, reason: 'Try mutate' },
    });
    assert.equal(badEdit.status, 'conflict');

    const hist = await readOwnerPurchaseReturnHistory(h.shopDb);
    assert.equal(hist.length, 3);
    h.assertIntegrity();
  } finally { h.close(); }
});

test('QA-PUR-02: V2 multi-item purchase with discount, split Cash+Bank+Credit, replay & supplier payment V2', async () => {
  const h = await openFullShop();
  try {
    h.seedProduct({ productId: 'PRD-000001', name: 'Cement', unit: 'Bag' });
    h.seedProduct({ productId: 'PRD-000002', name: 'Sand', unit: 'Cft' });
    const supId = h.seedSupplier({ name: 'Meghna Group' });
    const csRes = await openOwnerCashSession(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      operationId: crypto.randomUUID(),
      openingCash: '5000',
      notes: 'QA open',
    });
    assert.equal(csRes.status, 'started');
    const bank = await addOwnerBankAccount(h.scope, {
      token: h.token,
      payload: { accountName: 'Corp Bank', bankName: 'DBBL', accountType: 'Bank', openingBalance: '10000' },
    });

    // Subtotal = 10*400 + 20*50 = 5000; discount = 200; total = 4800. Paid = 1000 Cash + 1800 Bank = 2800. Due = 2000.
    const pur = await postOwnerFullPurchaseV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'qa-pur-v2-01',
        date: '2026-11-28',
        supplierId: supId,
        supplierName: 'Meghna Group',
        items: [
          { productId: 'PRD-000001', name: 'Cement', unit: 'Bag', qty: 10, unitCost: 400, sellingPrice: 500 },
          { productId: 'PRD-000002', name: 'Sand', unit: 'Cft', qty: 20, unitCost: 50, sellingPrice: 70 },
        ],
        discount: 200,
        paid: 2800,
        payments: [
          { method: 'Cash', amount: 1000 },
          { method: 'Bank', bankAccountId: bank.id, amount: 1800 },
        ],
      },
    });
    assert.equal(pur.status, 'created');
    assert.equal(pur.total, 4800);
    assert.equal(pur.paid, 2800);
    assert.equal(pur.due, 2000);
    assert.equal(getStockMicro(h, 'PRD-000001'), 10_000_000);
    assert.equal(getStockMicro(h, 'PRD-000002'), 20_000_000);
    assert.equal(getSupplierDuePaisa(h, supId), 200000);
    assert.equal(getCashBookNetPaisa(h), -100000);
    assert.equal(getBankBalancePaisa(h, bank.id), 820000); // 10000 - 1800

    // Replay same operationId
    const replay = await postOwnerFullPurchaseV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'qa-pur-v2-01',
        date: '2026-11-28',
        supplierId: supId,
        items: [{ productId: 'PRD-000001', name: 'Cement', qty: 10, unitCost: 400 }],
        paid: 0,
      },
    });
    assert.equal(replay.status, 'replayed');
    assert.equal(replay.purchaseId, pur.purchaseId);
    assert.equal(getStockMicro(h, 'PRD-000001'), 10_000_000);

    // Supplier payment V2: pay 1500 (500 Cash + 1000 Bank) + 100 discount => due reduces by 1600 -> 400
    const spay = await postOwnerSupplierPaymentV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'qa-spay-v2-01',
        supplierId: supId,
        date: '2026-11-28',
        amount: 1500,
        discount: 100,
        payments: [
          { method: 'Cash', amount: 500 },
          { method: 'Bank', bankAccountId: bank.id, amount: 1000 },
        ],
      },
    });
    assert.equal(spay.status, 'created');
    assert.equal(getSupplierDuePaisa(h, supId), 40000); // 2000 - 1600 = 400
    assert.equal(getCashBookNetPaisa(h), -150000); // -1000 - 500
    assert.equal(getBankBalancePaisa(h, bank.id), 720000); // 8200 - 1000

    h.assertIntegrity();
  } finally { h.close(); }
});

test('QA-PUR-03: BUG — Concurrent deleteOwnerPurchaseV2 double-reverses stock, supplier due, and bank balance', async () => {
  const h = await openFullShop();
  try {
    h.seedProduct({ productId: 'PRD-000001', name: 'Cement', unit: 'Bag' });
    const supId = h.seedSupplier({ name: 'Race Supplier' });
    const cs = h.seedOpenCashSession();
    const bank = await addOwnerBankAccount(h.scope, {
      token: h.token,
      payload: { accountName: 'Race Bank', bankName: 'City', accountType: 'Bank', openingBalance: '5000' },
    });
    // Seed initial stock 10 via V1 purchase so stock doesn't hit 0 floor
    h.seedCreditPurchase({ supplierId: supId, cashSequence: cs }); // stock=10, supDue=4500

    const pur = await postOwnerFullPurchaseV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'qa-pur-conc-del',
        date: '2026-11-28',
        supplierId: supId,
        items: [{ productId: 'PRD-000001', name: 'Cement', qty: 4, unitCost: 500 }],
        paid: 1000,
        payments: [{ method: 'Bank', bankAccountId: bank.id, amount: 1000 }],
      },
    });
    assert.equal(pur.status, 'created');
    assert.equal(getStockMicro(h, 'PRD-000001'), 14_000_000);
    assert.equal(getSupplierDuePaisa(h, supId), 550000); // 4500 + 1000 due
    assert.equal(getBankBalancePaisa(h, bank.id), 400000); // 5000 - 1000

    const asyncScope = withAsyncInterleaving(h.scope);
    const [d1, d2] = await Promise.all([
      deleteOwnerPurchaseV2(asyncScope, { token: h.token, ownerSubject: h.ownerSubject, purchaseId: pur.purchaseId, reason: 'Del A' }),
      deleteOwnerPurchaseV2(asyncScope, { token: h.token, ownerSubject: h.ownerSubject, purchaseId: pur.purchaseId, reason: 'Del B' }),
    ]);
    assert.deepEqual([d1.status, d2.status].sort(), ['conflict', 'deleted']);
    assert.equal(getStockMicro(h, 'PRD-000001'), 10_000_000, 'Concurrent deleteOwnerPurchaseV2 double-deducted stock!');
    assert.equal(getSupplierDuePaisa(h, supId), 450000, 'Concurrent deleteOwnerPurchaseV2 double-reduced supplier due!');
    assert.equal(getBankBalancePaisa(h, bank.id), 500000, 'Concurrent deleteOwnerPurchaseV2 double-credited bank!');
  } finally { h.close(); }
});

test('QA-PUR-04: BUG — updateOwnerPurchaseV2 changes paid amount without reconciling Cash Book or Bank Book', async () => {
  const h = await openFullShop();
  try {
    h.seedProduct({ productId: 'PRD-000001', name: 'Cement', unit: 'Bag' });
    const supId = h.seedSupplier({ name: 'Edit Supplier' });
    const csRes = await openOwnerCashSession(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      operationId: crypto.randomUUID(),
      openingCash: '5000',
      notes: 'QA open',
    });
    assert.equal(csRes.status, 'started');

    const pur = await postOwnerFullPurchaseV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'qa-pur-edit-cash',
        date: '2026-11-28',
        supplierId: supId,
        items: [{ productId: 'PRD-000001', name: 'Cement', qty: 2, unitCost: 500 }],
        paid: 0,
      },
    });
    assert.equal(pur.status, 'created');
    assert.equal(getCashBookNetPaisa(h), 0);

    // Edit purchase to mark 600 paid in Cash
    const upd = await updateOwnerPurchaseV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      purchaseId: pur.purchaseId,
      payload: { paid: 600, paymentMethod: 'Cash', reason: 'Paid cash on edit' },
    });
    assert.equal(upd.status, 'updated');
    // Supplier due became 400, so Cash Book MUST reflect -600 (60000 paisa debit)!
    assert.equal(getSupplierDuePaisa(h, supId), 40000);
    assert.equal(getCashBookNetPaisa(h), -60000, 'updateOwnerPurchaseV2 changed paid amount from 0 to 600 without posting Cash Book debit!');
  } finally { h.close(); }
});

test('QA-PUR-05: KNOWN SCHEMA GAP — postOwnerFullPurchaseV2 cannot insert into owner_mvp_stock_lots (FK to V1 purchase lines)', async () => {
  const h = await openFullShop();
  try {
    h.seedProduct({ productId: 'PRD-000001', name: 'Pipe', unit: 'Pcs', purchasePrice: '100', sellingPrice: '150' });
    const supId = h.seedSupplier({ name: 'Pipe Co' });
    h.seedOpenCashSession();

    const pur1 = await postOwnerFullPurchaseV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'qa-pur-lot-1',
        date: '2026-11-01',
        supplierId: supId,
        items: [{ productId: 'PRD-000001', name: 'Pipe', qty: 5, unitCost: 80, sellingPrice: 150 }],
        paid: 0,
      },
    });
    assert.equal(pur1.status, 'created');
    // Stock is incremented, but 0 FIFO stock lots are created because owner_mvp_stock_lots FK references owner_mvp_purchase_lines.
    // Flagged as a HIGH architectural blocker in Production Readiness Report (requires M03 migration for V2 FIFO lots).
    assert.equal(getStockMicro(h, 'PRD-000001'), 5_000_000);
    const lots = await readOwnerProductLots(h.shopDb, 'PRD-000001');
    assert.equal(lots.length, 0);
  } finally { h.close(); }
});

test('QA-PUR-06: Stock adjustment underflow guard & product status/lot cost correction', async () => {
  const h = await openFullShop();
  try {
    h.seedProduct({ productId: 'PRD-000001', name: 'Cement', unit: 'Bag' });
    const supId = h.seedSupplier();
    const cs = h.seedOpenCashSession();
    h.seedCreditPurchase({ supplierId: supId, cashSequence: cs }); // 10 bags

    const up = await adjustOwnerProductStock(h.scope, { token: h.token, productId: 'PRD-000001', delta: 5, note: 'Found 5' });
    assert.equal(up.status, 'adjusted');
    assert.equal(up.stock, 15);

    const under = await adjustOwnerProductStock(h.scope, { token: h.token, productId: 'PRD-000001', delta: -20, note: 'Underflow' });
    assert.equal(under.status, 'conflict');
    assert.equal(getStockMicro(h, 'PRD-000001'), 15_000_000);

    const inactive = await setOwnerProductStatus(h.scope, { token: h.token, productId: 'PRD-000001', status: 'Inactive' });
    assert.equal(inactive.status, 'updated');

    const lots = await readOwnerProductLots(h.shopDb, 'PRD-000001');
    assert.equal(lots.length, 1);
    h.assertIntegrity();
  } finally { h.close(); }
});

test('QA-PUR-07: Invalid inputs on purchases and supplier payments', async () => {
  const h = await openFullShop();
  try {
    h.seedProduct({ productId: 'PRD-000001', name: 'Cement', unit: 'Bag' });
    const supId = h.seedSupplier();
    h.seedOpenCashSession();

    for (const bad of [
      { supplierId: supId, items: [] },
      { supplierId: supId, items: [{ productId: 'PRD-000001', qty: -2, unitCost: 100 }] },
      { supplierId: supId, items: [{ productId: 'PRD-000001', qty: 0, unitCost: 100 }] },
      { supplierId: supId, items: [{ productId: 'PRD-000001', qty: 2, unitCost: -10 }] },
      { supplierId: supId, items: [{ productId: 'PRD-000001', qty: 2, unitCost: 100 }], discount: 250 },
      { supplierId: supId, items: [{ productId: 'PRD-000001', qty: 2, unitCost: 100 }], paid: 250 },
      { supplierId: supId, items: [{ productId: 'PRD-000001', qty: 2, unitCost: 100 }], date: '2026-99-99-bad' },
    ]) {
      const r = await postOwnerFullPurchaseV2(h.scope, { token: h.token, ownerSubject: h.ownerSubject, payload: bad });
      assert.equal(r.status, 'invalid', `Expected invalid for ${JSON.stringify(bad)}, got ${r.status}`);
    }

    for (const badPay of [
      { supplierId: supId, amount: 0 },
      { supplierId: supId, amount: -50 },
      { supplierId: supId, amount: NaN },
      { supplierId: '', amount: 100 },
    ]) {
      const r = await postOwnerSupplierPaymentV2(h.scope, { token: h.token, ownerSubject: h.ownerSubject, payload: badPay });
      assert.equal(r.status, 'invalid', `Expected invalid for ${JSON.stringify(badPay)}, got ${r.status}`);
    }
    h.assertIntegrity();
  } finally { h.close(); }
});
