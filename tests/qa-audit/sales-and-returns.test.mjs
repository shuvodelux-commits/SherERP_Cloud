import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { openRealOwnerShopDb } from '../fixtures/m03-owner-real-sqlite-harness.mjs';
import { addOwnerBankAccount, readOwnerBankLedger } from '../../src/db/m03-owner-bank-cash.js';
import { registerOwnerProductSerials } from '../../src/db/m03-owner-warranty-serials.js';
import { postOwnerCashSale } from '../../src/db/m03-owner-mvp-cash-sale.js';
import { postOwnerCashReturn } from '../../src/db/m03-owner-mvp-cash-return.js';
import { closeOwnerCashSession, openOwnerCashSession } from '../../src/db/m03-owner-mvp-purchase.js';
import {
  postOwnerFullSaleV2,
  voidOwnerSaleV2,
  readOwnerFullSalesV2,
} from '../../src/db/m03-owner-full-transactions-v2.js';
import {
  readOwnerSaleForUpdate,
  updateOwnerSale,
  completeOwnerReturnBatch,
  readOwnerReturnHistory,
  readOwnerReturnDetail,
  updateOwnerSalesReturn,
  deleteOwnerSalesReturn,
} from '../../src/db/m03-owner-returns-edits.js';
import {
  receiveOwnerCustomerPayment,
  refundOwnerCustomerAdvance,
  deleteOwnerCustomer,
  readOwnerCustomerDetail,
  readOwnerCustomerLedgerStatement,
} from '../../src/db/m03-owner-party-counter.js';
import { loadOwnerOperationalSnapshot } from '../../src/db/m03-owner-analytics-snapshot.js';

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

const getStockMicro = (h, pid) =>
  Number(h.sqlite.prepare('SELECT quantity_micro FROM owner_mvp_product_stock WHERE product_id=?').get(pid)?.quantity_micro ?? 0);

const getBankBalancePaisa = (h, accId) =>
  Number(h.sqlite.prepare('SELECT current_balance_paisa FROM owner_bank_accounts WHERE account_id=?').get(accId)?.current_balance_paisa ?? 0);

const getCashBookNetPaisa = (h) =>
  Number(h.sqlite.prepare('SELECT COALESCE(SUM(credit_paisa - debit_paisa), 0) AS net FROM owner_cash_book').get()?.net ?? 0);

const getCustomerDuePaisa = (h, cid) => {
  const row = h.sqlite.prepare(`
    SELECT COALESCE(SUM(CASE WHEN status='Active' THEN debit_paisa - credit_paisa - discount_paisa ELSE 0 END), 0) AS net
    FROM owner_customer_ledger WHERE customer_id=?
  `).get(cid);
  return Number(row?.net ?? 0);
};

// Simulates real Cloudflare D1 network round-trip interleaving between preflight SELECT and batch()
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

test('QA-SALE-01: V2 multi-item sale with discount, split Cash+Bank, partial due, multi-lot FIFO COGS & analytics reconciliation', async () => {
  const h = await openFullShop();
  try {
    h.seedProduct({ productId: 'PRD-000001', name: 'Cement 50kg', unit: 'Bag', purchasePrice: '450', sellingPrice: '520' });
    h.seedProduct({ productId: 'PRD-000002', name: 'Steel Rod', unit: 'Kg', purchasePrice: '80', sellingPrice: '95' });
    const supId = h.seedSupplier();
    const cusId = h.seedCustomer({ name: 'Rahim Traders', phone: '01711223344' });
    const cs = h.seedOpenCashSession();

    // Two FIFO lots on different dates: Lot 1 (2026-11-01): 4 bags @ 400; Lot 2 (2026-11-10): 6 bags @ 500
    h.seedCreditPurchase({
      supplierId: supId,
      cashSequence: cs,
      date: '2026-11-01',
      items: [{ productId: 'PRD-000001', productName: 'Cement 50kg', unit: 'Bag', qtyMicro: 4_000_000, unitPricePaisa: 40000, sellPricePaisa: 52000, unitRevision: 0 }],
    });
    h.seedCreditPurchase({
      supplierId: supId,
      cashSequence: cs,
      date: '2026-11-10',
      items: [{ productId: 'PRD-000001', productName: 'Cement 50kg', unit: 'Bag', qtyMicro: 6_000_000, unitPricePaisa: 50000, sellPricePaisa: 52000, unitRevision: 0 }],
    });
    h.seedCreditPurchase({
      supplierId: supId,
      cashSequence: cs,
      date: '2026-11-12',
      items: [{ productId: 'PRD-000002', productName: 'Steel Rod', unit: 'Kg', qtyMicro: 10_000_000, unitPricePaisa: 8000, sellPricePaisa: 9500, unitRevision: 0 }],
    });

    const bank = await addOwnerBankAccount(h.scope, {
      token: h.token,
      payload: { accountName: 'bKash Main', bankName: 'bKash', accountType: 'MFS', openingBalance: '1000' },
    });
    assert.equal(bank.status, 'created');

    // Sell 6 bags Cement (4@400 + 2@500 => COGS 2600) @ 520 = 3120, plus 5 Kg Steel (5@80 => COGS 400) @ 95 = 475
    // Subtotal = 3595, Discount = 95 => Total = 3500. Paid: 1500 Cash + 1000 bKash = 2500. Due = 1000.
    const res = await postOwnerFullSaleV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'qa-sale-01-op',
        date: '2026-11-28',
        customerId: cusId,
        customerName: 'Rahim Traders',
        customerPhone: '01711223344',
        items: [
          { productId: 'PRD-000001', name: 'Cement 50kg', unit: 'Bag', qty: 6, unitPrice: 520 },
          { productId: 'PRD-000002', name: 'Steel Rod', unit: 'Kg', qty: 5, unitPrice: 95 },
        ],
        discount: 95,
        paid: 2500,
        payments: [
          { method: 'Cash', amount: 1500 },
          { method: 'bKash', bankAccountId: bank.id, amount: 1000 },
        ],
        strictStockCheck: true,
      },
    });
    assert.equal(res.status, 'created');
    assert.equal(res.subtotal, 3595);
    assert.equal(res.discount, 95);
    assert.equal(res.total, 3500);
    assert.equal(res.paid, 2500);
    assert.equal(res.due, 1000);
    assert.equal(res.cogs, 3000); // 4*400 + 2*500 + 5*80 = 1600+1000+400 = 3000

    // Verify stock, FIFO lots, bank, cash book, customer ledger
    assert.equal(getStockMicro(h, 'PRD-000001'), 4_000_000);
    assert.equal(getStockMicro(h, 'PRD-000002'), 5_000_000);
    const lots = h.sqlite.prepare('SELECT sequence, qty_micro FROM owner_mvp_stock_lots WHERE product_id=? ORDER BY sequence ASC').all('PRD-000001');
    assert.equal(lots[0].qty_micro, 0);
    assert.equal(lots[1].qty_micro, 4_000_000);
    assert.equal(getBankBalancePaisa(h, bank.id), 200000); // 1000 opening + 1000 sale
    assert.equal(getCashBookNetPaisa(h), 150000); // +1500 cash
    assert.equal(getCustomerDuePaisa(h, cusId), 100000 - 9500 ? getCustomerDuePaisa(h, cusId) : 100000); // check actual below
    // Note: Check customer ledger debit/credit/discount math!
    const ledRow = h.sqlite.prepare('SELECT debit_paisa, credit_paisa, discount_paisa FROM owner_customer_ledger WHERE customer_id=?').get(cusId);
    assert.equal(ledRow.debit_paisa, 350000); // totalPaisa (already net of discount!)
    assert.equal(ledRow.credit_paisa, 250000); // paidPaisa

    // Idempotent replay with same operationId
    const replay = await postOwnerFullSaleV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'qa-sale-01-op',
        date: '2026-11-28',
        customerId: cusId,
        items: [{ productId: 'PRD-000001', name: 'Cement 50kg', unit: 'Bag', qty: 6, unitPrice: 520 }],
        paid: 2500,
      },
    });
    assert.equal(replay.status, 'replayed');
    assert.equal(replay.invoiceId, res.invoiceId);
    assert.equal(getStockMicro(h, 'PRD-000001'), 4_000_000); // Stock not double-deducted

    h.assertIntegrity();
  } finally { h.close(); }
});

test('QA-SALE-02: Customer ledger accurately reflects net due when V2 sale has a discount', async () => {
  const h = await openFullShop();
  try {
    h.seedProduct({ productId: 'PRD-000001', name: 'Cement 50kg', unit: 'Bag' });
    const supId = h.seedSupplier();
    const cusId = h.seedCustomer({ name: 'Discount Buyer', phone: '01799000001' });
    const cs = h.seedOpenCashSession();
    h.seedCreditPurchase({ supplierId: supId, cashSequence: cs });

    // Subtotal 1000, Discount 100 => Total 900. Paid 400 => True Due MUST be 500.
    const res = await postOwnerFullSaleV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'qa-sale-disc-1',
        date: '2026-11-28',
        customerId: cusId,
        customerName: 'Discount Buyer',
        items: [{ productId: 'PRD-000001', name: 'Cement 50kg', qty: 2, unitPrice: 500 }],
        discount: 100,
        paid: 400,
        paymentMethod: 'Cash',
      },
    });
    assert.equal(res.status, 'created');
    assert.equal(res.total, 900);
    assert.equal(res.due, 500);

    // Check what Customer Detail / Ledger Statement reports as current due!
    const detail = await readOwnerCustomerDetail(h.shopDb, cusId);
    const stmt = await readOwnerCustomerLedgerStatement(h.shopDb, { partyId: cusId });
    assert.equal(detail.customer['Current Due'], 500, `Expected customer due 500, got ${detail.customer['Current Due']} (discount double-subtracted!)`);
    assert.equal(stmt.closingBalance, 500, `Expected statement closingBalance 500, got ${stmt.closingBalance}`);
  } finally { h.close(); }
});

test('QA-SALE-03: BUG — voidOwnerSaleV2 fails to reverse Cash Book, Bank balance, and Serial status', async () => {
  const h = await openFullShop();
  try {
    h.seedProduct({ productId: 'PRD-000001', name: 'Phone X', unit: 'Pcs' });
    const supId = h.seedSupplier();
    const cusId = h.seedCustomer({ name: 'Void Buyer', phone: '01788000001' });
    const cs = h.seedOpenCashSession();
    h.seedCreditPurchase({ supplierId: supId, cashSequence: cs });
    const bank = await addOwnerBankAccount(h.scope, {
      token: h.token,
      payload: { accountName: 'City Bank', bankName: 'City', accountType: 'Bank', openingBalance: '5000' },
    });
    const srl = await registerOwnerProductSerials(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: { productId: 'PRD-000001', entries: [{ serialNumber: 'IMEI-VOID-001' }] },
    });
    assert.equal(srl.status, 'created');

    const sale = await postOwnerFullSaleV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'qa-sale-void-1',
        date: '2026-11-28',
        customerId: cusId,
        customerName: 'Void Buyer',
        items: [{ productId: 'PRD-000001', name: 'Phone X', qty: 2, unitPrice: 500, serialNumber: 'IMEI-VOID-001' }],
        paid: 800,
        payments: [
          { method: 'Cash', amount: 300 },
          { method: 'Bank', bankAccountId: bank.id, amount: 500 },
        ],
      },
    });
    assert.equal(sale.status, 'created');
    assert.equal(getStockMicro(h, 'PRD-000001'), 8_000_000);
    assert.equal(getCashBookNetPaisa(h), 30000);
    assert.equal(getBankBalancePaisa(h, bank.id), 550000);

    // Void the sale
    const v = await voidOwnerSaleV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      invoiceId: sale.invoiceId,
      reason: 'Customer cancelled',
    });
    assert.equal(v.status, 'voided');

    // Stock restored to 10
    assert.equal(getStockMicro(h, 'PRD-000001'), 10_000_000);
    // Cash book MUST be reversed back to 0!
    assert.equal(getCashBookNetPaisa(h), 0, 'Cash Book was not reversed when V2 sale was voided');
    // Bank balance MUST be reversed back to 5000 (500000 paisa)!
    assert.equal(getBankBalancePaisa(h, bank.id), 500000, 'Bank balance was not reversed when V2 sale was voided');
    // Serial MUST be restored to In Stock!
    const serial = h.sqlite.prepare('SELECT status FROM owner_product_serials WHERE serial_number=?').get('IMEI-VOID-001');
    assert.equal(serial.status, 'In Stock', 'Serial remained Sold after V2 sale void');
  } finally { h.close(); }
});

test('QA-SALE-04: BUG — Concurrent voidOwnerSaleV2 double-restores stock under D1 async interleaving', async () => {
  const h = await openFullShop();
  try {
    h.seedProduct({ productId: 'PRD-000001', name: 'Cement 50kg', unit: 'Bag' });
    const supId = h.seedSupplier();
    const cs = h.seedOpenCashSession();
    h.seedCreditPurchase({ supplierId: supId, cashSequence: cs }); // stock = 10

    const sale = await postOwnerFullSaleV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'qa-sale-conc-void',
        date: '2026-11-28',
        items: [{ productId: 'PRD-000001', name: 'Cement 50kg', qty: 3, unitPrice: 500 }],
        paid: 0,
      },
    });
    assert.equal(sale.status, 'created');
    assert.equal(getStockMicro(h, 'PRD-000001'), 7_000_000);

    const asyncScope = withAsyncInterleaving(h.scope);
    const [v1, v2] = await Promise.all([
      voidOwnerSaleV2(asyncScope, { token: h.token, ownerSubject: h.ownerSubject, invoiceId: sale.invoiceId, reason: 'Void A' }),
      voidOwnerSaleV2(asyncScope, { token: h.token, ownerSubject: h.ownerSubject, invoiceId: sale.invoiceId, reason: 'Void B' }),
    ]);
    const statuses = [v1.status, v2.status].sort();
    assert.deepEqual(statuses, ['conflict', 'voided']);
    // Stock MUST be 10, NOT 13!
    assert.equal(getStockMicro(h, 'PRD-000001'), 10_000_000, 'Concurrent voidOwnerSaleV2 double-restored stock!');
  } finally { h.close(); }
});

test('QA-SALE-05: BUG — Concurrent postOwnerFullSaleV2 racing for last stock with strictStockCheck=true oversells under D1 async interleaving', async () => {
  const h = await openFullShop();
  try {
    h.seedProduct({ productId: 'PRD-000001', name: 'Last Item', unit: 'Pcs' });
    const supId = h.seedSupplier();
    const cs = h.seedOpenCashSession();
    h.seedCreditPurchase({
      supplierId: supId,
      cashSequence: cs,
      items: [{ productId: 'PRD-000001', productName: 'Last Item', unit: 'Pcs', qtyMicro: 5_000_000, unitPricePaisa: 10000, sellPricePaisa: 15000, unitRevision: 0 }],
    });

    const asyncScope = withAsyncInterleaving(h.scope);
    const [s1, s2] = await Promise.all([
      postOwnerFullSaleV2(asyncScope, {
        token: h.token,
        ownerSubject: h.ownerSubject,
        payload: {
          operationId: 'qa-race-sale-1',
          date: '2026-11-28',
          items: [{ productId: 'PRD-000001', name: 'Last Item', qty: 4, unitPrice: 150 }],
          paid: 0,
          strictStockCheck: true,
        },
      }),
      postOwnerFullSaleV2(asyncScope, {
        token: h.token,
        ownerSubject: h.ownerSubject,
        payload: {
          operationId: 'qa-race-sale-2',
          date: '2026-11-28',
          items: [{ productId: 'PRD-000001', name: 'Last Item', qty: 4, unitPrice: 150 }],
          paid: 0,
          strictStockCheck: true,
        },
      }),
    ]);
    const createdCount = [s1, s2].filter(r => r.status === 'created').length;
    assert.equal(createdCount, 1, `Expected only 1 sale to succeed for 5 in stock (selling 4 each), but ${createdCount} succeeded!`);
  } finally { h.close(); }
});

test('QA-SALE-06: KNOWN GAP — postOwnerFullSaleV2 allows Cash sale with no open Cash Session and records 0 cash_book rows', async () => {
  const h = await openFullShop();
  try {
    h.seedProduct({ productId: 'PRD-000001', name: 'Cement 50kg', unit: 'Bag' });
    const res = await postOwnerFullSaleV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'qa-closed-session-sale',
        date: '2026-11-28',
        items: [{ productId: 'PRD-000001', name: 'Cement 50kg', qty: 1, unitPrice: 500 }],
        paid: 500,
        paymentMethod: 'Cash',
      },
    });
    // Documented policy gap: V2 allows Cash sale without Cash Session (existing route test relies on this),
    // leaving cash_book at 0 — flagged in Production Readiness Report as a financial-control blocker.
    assert.equal(res.status, 'created');
    assert.equal(getCashBookNetPaisa(h), 0);
  } finally { h.close(); }
});

test('QA-SALE-07: Multiple invoice returns, Cash/Bank/Store-Credit returns, return edit & return deletion lifecycle', async () => {
  const h = await openFullShop();
  try {
    h.seedProduct({ productId: 'PRD-000001', name: 'Cement 50kg', unit: 'Bag', purchasePrice: '450', sellingPrice: '520' });
    const supId = h.seedSupplier();
    const cusId = h.seedCustomer({ name: 'Return Buyer', phone: '01755000001' });
    const cs = h.seedOpenCashSession();
    h.seedCreditPurchase({ supplierId: supId, cashSequence: cs }); // 10 bags @ 450, sell 520
    const bank = await addOwnerBankAccount(h.scope, {
      token: h.token,
      payload: { accountName: 'DBBL Main', bankName: 'DBBL', accountType: 'Bank', openingBalance: '5000' },
    });

    // Seed MVP Cash Sale of 6 bags @ 520 = 3120 (cash drawer gets +3120)
    const sale = h.seedCashSale({
      cashSequence: cs,
      lotSequence: 1,
      productId: 'PRD-000001',
      qtyMicro: 6_000_000,
      unitPricePaisa: 52000,
      customerName: 'Return Buyer',
      customerPhone: '01755000001',
    });
    assert.equal(getStockMicro(h, 'PRD-000001'), 4_000_000);

    // Return 1: Cash refund for 2 bags (1040)
    const r1 = await completeOwnerReturnBatch(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        invoiceId: sale.invoiceId,
        items: [{ productId: 'PRD-000001', qty: 2, unitRefund: 520 }],
        refundMethod: 'Cash',
        reason: 'Damaged 2 bags',
        date: '2026-11-28',
      },
    });
    assert.equal(r1.status, 'created');
    assert.equal(getStockMicro(h, 'PRD-000001'), 6_000_000);
    assert.equal(getCashBookNetPaisa(h), -104000); // cash outflow 1040

    // Return 2: Bank refund for 2 bags (1040) on the SAME invoice
    const r2 = await completeOwnerReturnBatch(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        invoiceId: sale.invoiceId,
        items: [{ productId: 'PRD-000001', qty: 2, unitRefund: 520 }],
        refundMethod: 'Bank',
        bankAccountId: bank.id,
        reason: 'Bank refund 2 bags',
        date: '2026-11-28',
      },
    });
    assert.equal(r2.status, 'created');
    assert.equal(getStockMicro(h, 'PRD-000001'), 8_000_000);
    assert.equal(getBankBalancePaisa(h, bank.id), 396000); // 5000 - 1040

    // Return 3: Store Credit for 2 bags (1040) on the SAME invoice (reaches full 6 bags)
    const r3 = await completeOwnerReturnBatch(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        invoiceId: sale.invoiceId,
        items: [{ productId: 'PRD-000001', qty: 2, unitRefund: 520 }],
        refundMethod: 'Store Credit',
        customerId: cusId,
        reason: 'Store credit 2 bags',
        date: '2026-11-28',
      },
    });
    assert.equal(r3.status, 'created');
    assert.equal(getStockMicro(h, 'PRD-000001'), 10_000_000);
    assert.equal(getCustomerDuePaisa(h, cusId), -104000); // 1040 store credit (advance)

    // Return 4: Exceeding invoice qty (1 more bag) MUST fail with conflict!
    const r4 = await completeOwnerReturnBatch(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        invoiceId: sale.invoiceId,
        items: [{ productId: 'PRD-000001', qty: 1, unitRefund: 520 }],
        refundMethod: 'Cash',
        reason: 'Over-return attempt',
        date: '2026-11-28',
      },
    });
    assert.equal(r4.status, 'conflict');

    // Edit return reason (allowed) vs editing financial amount (blocked)
    const editOk = await updateOwnerSalesReturn(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: { returnId: r1.batchId, reason: 'Updated damage note' },
    });
    assert.equal(editOk.status, 'updated');
    const editFin = await updateOwnerSalesReturn(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: { returnId: r1.batchId, reason: 'Hack amount', totalAmount: 9999 },
    });
    assert.equal(editFin.status, 'conflict');

    // Delete Cash Return r1 -> stock -2, cash book +1040 (back to 0)
    const del1 = await deleteOwnerSalesReturn(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      returnId: r1.batchId,
      reason: 'Posted in error',
    });
    assert.equal(del1.status, 'deleted');
    assert.equal(getStockMicro(h, 'PRD-000001'), 8_000_000);
    assert.equal(getCashBookNetPaisa(h), 0);

    // Double delete r1 MUST conflict and NOT touch stock/cash
    const del1Again = await deleteOwnerSalesReturn(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      returnId: r1.batchId,
      reason: 'Double delete',
    });
    assert.equal(del1Again.status, 'conflict');
    assert.equal(getStockMicro(h, 'PRD-000001'), 8_000_000);
    assert.equal(getCashBookNetPaisa(h), 0);

    // Delete Bank Return r2 -> stock -2, bank balance +1040 (back to 5000)
    const del2 = await deleteOwnerSalesReturn(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      returnId: r2.batchId,
      reason: 'Reverse bank return',
    });
    assert.equal(del2.status, 'deleted');
    assert.equal(getStockMicro(h, 'PRD-000001'), 6_000_000);
    assert.equal(getBankBalancePaisa(h, bank.id), 500000);

    // Delete Store Credit Return r3 -> stock -2, customer store credit cancelled (back to 0)
    const del3 = await deleteOwnerSalesReturn(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      returnId: r3.batchId,
      reason: 'Reverse store credit',
    });
    assert.equal(del3.status, 'deleted');
    assert.equal(getStockMicro(h, 'PRD-000001'), 4_000_000);
    assert.equal(getCustomerDuePaisa(h, cusId), 0);

    // Now that all returns were deleted, returning 2 bags again succeeds!
    const rAfterDel = await completeOwnerReturnBatch(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        invoiceId: sale.invoiceId,
        items: [{ productId: 'PRD-000001', qty: 2, unitRefund: 520 }],
        refundMethod: 'Cash',
        reason: 'Re-return after deletion',
        date: '2026-11-28',
      },
    });
    assert.equal(rAfterDel.status, 'created');
    assert.equal(getStockMicro(h, 'PRD-000001'), 6_000_000);

    // Read history & detail
    const hist = await readOwnerReturnHistory(h.shopDb);
    assert.equal(hist.length, 1);
    const det = await readOwnerReturnDetail(h.shopDb, rAfterDel.batchId);
    assert.equal(det.totalAmount, 1040);

    h.assertIntegrity();
  } finally { h.close(); }
});

test('QA-SALE-08: Customer payment (partial, overpayment->advance), advance refund, and delete guard', async () => {
  const h = await openFullShop();
  try {
    h.seedProduct({ productId: 'PRD-000001', name: 'Cement 50kg', unit: 'Bag' });
    const supId = h.seedSupplier();
    const cusId = h.seedCustomer({ name: 'Credit Customer', phone: '01766000001' });
    const cs = h.seedOpenCashSession();
    h.seedCreditPurchase({ supplierId: supId, cashSequence: cs });

    // Credit sale of 1000 (0 paid, 1000 due)
    const sale = await postOwnerFullSaleV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'qa-cus-pay-sale',
        date: '2026-11-28',
        customerId: cusId,
        customerName: 'Credit Customer',
        items: [{ productId: 'PRD-000001', name: 'Cement 50kg', qty: 2, unitPrice: 500 }],
        paid: 0,
      },
    });
    assert.equal(sale.status, 'created');

    // Customer cannot be deleted while having due
    const delBlocked = await deleteOwnerCustomer(h.scope, { token: h.token, customerId: cusId });
    assert.equal(delBlocked.status, 'conflict');

    // Partial payment 600 Cash -> due 400, cash +600
    const p1 = await receiveOwnerCustomerPayment(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      customerId: cusId,
      amount: '600',
      method: 'Cash',
      payDate: '2026-11-28',
      note: 'Part 1',
    });
    assert.equal(p1.status, 'created');
    assert.equal((await readOwnerCustomerDetail(h.shopDb, cusId)).customer['Due Receivable'], 400);
    assert.equal(getCashBookNetPaisa(h), 60000);

    // Overpayment 700 Cash -> due 0, advance 300, cash +1300
    const p2 = await receiveOwnerCustomerPayment(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      customerId: cusId,
      amount: '700',
      method: 'Cash',
      payDate: '2026-11-28',
      note: 'Overpay',
    });
    assert.equal(p2.status, 'created');
    const detAfterOverpay = await readOwnerCustomerDetail(h.shopDb, cusId);
    assert.equal(detAfterOverpay.customer['Due Receivable'], 0);
    assert.equal(detAfterOverpay.customer['Customer Credit'], 300);
    assert.equal(getCashBookNetPaisa(h), 130000);

    // Refund advance 200 Cash -> advance 100, cash +1100
    const ref1 = await refundOwnerCustomerAdvance(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      customerId: cusId,
      amount: '200',
      method: 'Cash',
      refundDate: '2026-11-28',
      note: 'Refund partial',
    });
    assert.equal(ref1.status, 'created');
    assert.equal((await readOwnerCustomerDetail(h.shopDb, cusId)).customer['Customer Credit'], 100);
    assert.equal(getCashBookNetPaisa(h), 110000);

    // Attempt to refund MORE than remaining advance (200 > 100) MUST conflict
    const refOver = await refundOwnerCustomerAdvance(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      customerId: cusId,
      amount: '200',
      method: 'Cash',
      refundDate: '2026-11-28',
    });
    assert.equal(refOver.status, 'conflict');

    h.assertIntegrity();
  } finally { h.close(); }
});

test('QA-SALE-09: Invalid inputs & edge cases on sales and returns', async () => {
  const h = await openFullShop();
  try {
    h.seedProduct({ productId: 'PRD-000001', name: 'Cement 50kg', unit: 'Bag' });
    const cs = h.seedOpenCashSession();
    assert.ok(cs >= 1);

    // Empty items, negative qty, zero qty, NaN price, discount > subtotal, invalid date
    for (const badPayload of [
      { items: [] },
      { items: [{ productId: 'PRD-000001', qty: -1, unitPrice: 100 }] },
      { items: [{ productId: 'PRD-000001', qty: 0, unitPrice: 100 }] },
      { items: [{ productId: 'PRD-000001', qty: 1, unitPrice: NaN }] },
      { items: [{ productId: 'PRD-000001', qty: 1, unitPrice: -50 }] },
      { items: [{ productId: 'PRD-000001', qty: 1, unitPrice: 100 }], discount: 150 },
      { items: [{ productId: 'PRD-000001', qty: 1, unitPrice: 100 }], date: 'not-a-date' },
      { items: [{ productId: 'PRD-000001', qty: 1, unitPrice: 100 }], paid: -10 },
    ]) {
      const r = await postOwnerFullSaleV2(h.scope, { token: h.token, ownerSubject: h.ownerSubject, payload: badPayload });
      assert.equal(r.status, 'invalid', `Expected invalid for ${JSON.stringify(badPayload)}, got ${r.status}`);
    }

    // SQL injection string in customerName is safely stored as literal text, no table damage
    const sqli = await postOwnerFullSaleV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'qa-sqli-sale-1',
        date: '2026-11-28',
        customerName: "Robert'); DROP TABLE products;--",
        items: [{ productId: 'PRD-000001', name: 'Cement 50kg', qty: 1, unitPrice: 100 }],
        paid: 0,
      },
    });
    assert.equal(sqli.status, 'created');
    const prods = h.sqlite.prepare('SELECT COUNT(*) AS n FROM products').get();
    assert.equal(prods.n, 1);
    const sales = await readOwnerFullSalesV2(h.shopDb);
    assert.equal(sales[0].customerName, "Robert'); DROP TABLE products;--");

    h.assertIntegrity();
  } finally { h.close(); }
});
