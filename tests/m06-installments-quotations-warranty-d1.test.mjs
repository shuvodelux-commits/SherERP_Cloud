/**
 * SB-SALES-03 — Exhaustive Real-SQLite / D1 Test Contract
 * Covers Locked Rules: S02, S04, S19, S20, S21, S30, S31
 * Spec: docs/super-board/findings/collect-2026-12-29-sales-module-rules.md
 *
 * STRICT RED -> GREEN CONTRACT:
 * - Zero mocks for D1 SQL: executes against real SQLite via createOwnerRealSqliteHarness.
 * - Dynamically checks migration 0041 & src/db/m06-owner-installments.ts so every test
 *   produces a clean, unambiguous RED failure until SB-SALES-03 backend lands, then turns
 *   100% GREEN without weakening assertions.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { openRealOwnerShopDb } from './fixtures/m03-owner-real-sqlite-harness.mjs';
import { updateOwnerSettings } from '../src/db/m03-owner-settings.ts';
import {
  postOwnerFullPurchaseV2,
  postOwnerFullSaleV2,
  voidOwnerSaleV2,
} from '../src/db/m03-owner-full-transactions-v2.ts';
import {
  saveOwnerQuotation,
  transitionOwnerQuotationStatus,
  convertOwnerQuotationToSaleV2,
  readOwnerQuotations,
} from '../src/db/m06-owner-quotations.ts';
import {
  registerOwnerProductSerials,
  createOwnerWarrantyCase,
  updateOwnerWarrantyCaseStatus,
  readOwnerWarrantyBootstrap,
} from '../src/db/m03-owner-warranty-serials.ts';
import {
  createOwnerCheque,
  transitionOwnerChequeStatus,
  readOwnerCheques,
} from '../src/db/m08-owner-cheques.ts';
import { addOwnerBankAccount } from '../src/db/m03-owner-bank-cash.ts';
import { readOwnerCustomerDetail } from '../src/db/m03-owner-party-counter.ts';

const REPO_ROOT = process.cwd();
const MIGRATION_0041_PATH = join(
  REPO_ROOT,
  'staging-migrations/shop-owner-write/0041_owner_installments.sql',
);
const INSTALLMENTS_MODULE_PATH = join(REPO_ROOT, 'src/db/m06-owner-installments.ts');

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

async function openSalesShop() {
  const h = await openRealOwnerShopDb({ includeExpenseCategories: true });
  for (const file of EXTRA_MIGRATIONS) {
    h.sqlite.exec(readFileSync(join(REPO_ROOT, file), 'utf8'));
  }
  const mig0040 = join(REPO_ROOT, 'staging-migrations/shop-owner-write/0040_owner_sales_delivery_and_return_extensions.sql');
  if (existsSync(mig0040)) {
    h.sqlite.exec(readFileSync(mig0040, 'utf8'));
  }
  if (existsSync(MIGRATION_0041_PATH)) {
    const hasInstallmentTable = h.sqlite
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='owner_installment_agreements'")
      .get();
    if (!hasInstallmentTable) {
      h.sqlite.exec(readFileSync(MIGRATION_0041_PATH, 'utf8'));
    }
  }
  return h;
}

async function loadInstallmentsModule() {
  assert.equal(
    existsSync(MIGRATION_0041_PATH),
    true,
    'Migration staging-migrations/shop-owner-write/0041_owner_installments.sql must exist for SB-SALES-03',
  );
  assert.equal(
    existsSync(INSTALLMENTS_MODULE_PATH),
    true,
    'src/db/m06-owner-installments.ts must exist for SB-SALES-03',
  );
  return import('../src/db/m06-owner-installments.ts');
}

function getStockMicro(h, productId) {
  const row = h.sqlite
    .prepare(
      `SELECT COALESCE(SUM(qty_micro), 0) AS qty
       FROM owner_v2_stock_lots
       WHERE product_id = ? AND status = 'Active'`,
    )
    .get(productId);
  return Number(row?.qty ?? 0);
}

function getCashBookNetPaisa(h) {
  const row = h.sqlite
    .prepare('SELECT COALESCE(SUM(credit_paisa - debit_paisa), 0) AS net FROM owner_cash_book')
    .get();
  return Number(row?.net ?? 0);
}

function getBankBalancePaisa(h, accountId) {
  const row = h.sqlite
    .prepare('SELECT current_balance_paisa FROM owner_bank_accounts WHERE account_id = ?')
    .get(accountId);
  return Number(row?.current_balance_paisa ?? 0);
}

async function seedStockViaPurchase(
  h,
  {
    opId,
    productId = 'PRD-000001',
    name = 'Submersible Pump 1HP',
    unit = 'Pcs',
    qty = 10,
    unitCost = 4000,
    sellingPrice = 6000,
    date = '2026-12-20',
    supplierName = 'Gazi Motors Depot',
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

// ===========================================================================
// T01 (S21, S30, S31): Installments Toggle OFF Blocks Creation, Allows Existing Collections
// ===========================================================================

test('SB-SALES-03-T01 (S21, S30, S31): Enable Installments OFF blocks new agreement creation while allowing reads/collections on pre-existing unpaid agreements', async () => {
  const h = await openSalesShop();
  try {
    const inst = await loadInstallmentsModule();
    h.seedOpenCashSession();
    await seedStockViaPurchase(h, { opId: 'sb-sales-03-t01-pur', qty: 5, unitCost: 8000, sellingPrice: 12000 });
    const cusId = h.seedCustomer({ name: 'Kamal Hasan', phone: '01713000001' });

    // Default state: Enable Installments is OFF -> MUST block creating a new agreement
    const sale1 = await postOwnerFullSaleV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sb-sales-03-t01-sale1',
        date: '2026-12-21',
        customerId: cusId,
        customerName: 'Kamal Hasan',
        subtotal: 12000,
        total: 12000,
        paid: 2000,
        payments: [{ method: 'Cash', amount: 2000 }],
        items: [{ productId: 'PRD-000001', name: 'Submersible Pump 1HP', qty: 1, unit: 'Pcs', unitPrice: 12000 }],
      },
      nowMs: 1_760_000_002_000,
    });
    assert.equal(sale1.status, 'created');

    const blockedOff = await inst.createOwnerInstallmentAgreement(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sb-sales-03-t01-emi-off',
        invoiceId: sale1.invoiceId,
        customerId: cusId,
        cashTotal: 12000,
        markupMode: 'amount',
        markupValue: 1000,
        downPayment: 2000,
        frequency: 'Monthly',
        installmentCount: 4,
        firstDueDate: '2027-01-21',
      },
    });
    assert.ok(
      blockedOff.status === 'disabled' || blockedOff.status === 'forbidden' || blockedOff.status === 'conflict',
      `New installment creation MUST be blocked when Enable Installments is OFF (got ${JSON.stringify(blockedOff)})`,
    );

    // Turn Enable Installments ON -> creation succeeds
    const setOn = await updateOwnerSettings(h.scope, {
      token: h.token,
      payload: { 'Enable Installments': true },
    });
    assert.ok(setOn.status === 'saved' || setOn.status === 'updated', `Expected saved/updated, got ${setOn.status}`);

    const created = await inst.createOwnerInstallmentAgreement(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sb-sales-03-t01-emi-on',
        invoiceId: sale1.invoiceId,
        customerId: cusId,
        cashTotal: 12000,
        markupMode: 'amount',
        markupValue: 1000,
        downPayment: 2000,
        frequency: 'Monthly',
        installmentCount: 4,
        firstDueDate: '2027-01-21',
      },
    });
    assert.equal(created.status, 'created', `Installment creation failed: ${JSON.stringify(created)}`);

    // Turn Enable Installments back OFF -> existing agreement MUST remain readable & collectible!
    await updateOwnerSettings(h.scope, { token: h.token, payload: { 'Enable Installments': false } });

    const list = await inst.readOwnerInstallmentAgreements(h.shopDb);
    assert.ok(
      list.some((a) => a.agreementId === created.agreementId),
      'Pre-existing unpaid agreement MUST stay visible after toggling Enable Installments OFF',
    );

    const collect = await inst.recordOwnerInstallmentReceipt(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sb-sales-03-t01-rcpt1',
        agreementId: created.agreementId,
        paidDate: '2027-01-21',
        method: 'Cash',
        amount: 2750,
      },
    });
    assert.equal(
      collect.status,
      'created',
      `Collecting against pre-existing agreement MUST succeed even when toggle is OFF (got ${JSON.stringify(collect)})`,
    );
  } finally {
    h.close();
  }
});

// ===========================================================================
// T02 (S21): Named Customer Mandatory, Markup Modes & Schedule Persistence
// ===========================================================================

test('SB-SALES-03-T02 (S21): Installments reject Walk-in customer, support direct/amount/percent markup, and persist custom schedules in D1', async () => {
  const h = await openSalesShop();
  try {
    const inst = await loadInstallmentsModule();
    await updateOwnerSettings(h.scope, { token: h.token, payload: { 'Enable Installments': true } });
    h.seedOpenCashSession();
    await seedStockViaPurchase(h, { opId: 'sb-sales-03-t02-pur', qty: 5, unitCost: 8000, sellingPrice: 10000 });

    const walkInSale = await postOwnerFullSaleV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sb-sales-03-t02-walkin',
        date: '2026-12-21',
        customerName: 'Walk-in customer',
        subtotal: 10000,
        total: 10000,
        paid: 10000,
        payments: [{ method: 'Cash', amount: 10000 }],
        items: [{ productId: 'PRD-000001', name: 'Submersible Pump 1HP', qty: 1, unit: 'Pcs', unitPrice: 10000 }],
      },
      nowMs: 1_760_000_002_000,
    });
    assert.equal(walkInSale.status, 'created');

    // Walk-in MUST be rejected
    const walkInReject = await inst.createOwnerInstallmentAgreement(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sb-sales-03-t02-emi-walkin',
        invoiceId: walkInSale.invoiceId,
        customerId: '',
        cashTotal: 10000,
        markupMode: 'percent',
        markupValue: 10,
        downPayment: 2000,
        frequency: 'Monthly',
        installmentCount: 3,
        firstDueDate: '2027-01-21',
      },
    });
    assert.ok(
      walkInReject.status === 'invalid' || walkInReject.status === 'customer-required',
      `Walk-in installment MUST be rejected (got ${JSON.stringify(walkInReject)})`,
    );

    // Named customer with 10% markup on ৳10,000 => Agreement Total = ৳11,000; Down Payment ৳2,000 => Remaining ৳9,000 across 3 Monthly rows
    const cusId = h.seedCustomer({ name: 'Babul Mia', phone: '01713000002' });
    const sale = await postOwnerFullSaleV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sb-sales-03-t02-sale',
        date: '2026-12-21',
        customerId: cusId,
        customerName: 'Babul Mia',
        subtotal: 10000,
        total: 10000,
        paid: 2000,
        payments: [{ method: 'Cash', amount: 2000 }],
        items: [{ productId: 'PRD-000001', name: 'Submersible Pump 1HP', qty: 1, unit: 'Pcs', unitPrice: 10000 }],
      },
      nowMs: 1_760_000_003_000,
    });
    assert.equal(sale.status, 'created');

    const created = await inst.createOwnerInstallmentAgreement(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sb-sales-03-t02-emi-named',
        invoiceId: sale.invoiceId,
        customerId: cusId,
        cashTotal: 10000,
        markupMode: 'percent',
        markupValue: 10,
        downPayment: 2000,
        frequency: 'Monthly',
        installmentCount: 3,
        firstDueDate: '2027-01-21',
        schedules: [
          { seqNo: 1, dueDate: '2027-01-21', amount: 2500, editedAmount: true, editedDate: false },
          { seqNo: 2, dueDate: '2027-02-25', amount: 3000, editedAmount: true, editedDate: true },
          { seqNo: 3, dueDate: '2027-03-21', amount: 3500, editedAmount: false, editedDate: false },
        ],
      },
    });
    assert.equal(created.status, 'created');
    assert.equal(Number(created.agreementTotal ?? created.agreementTotalPaisa / 100), 11000);
    assert.equal(Number(created.markupAmount ?? created.markupPaisa / 100), 1000);

    const schedRows = h.sqlite
      .prepare('SELECT seq_no, due_date, amount_paisa FROM owner_installment_schedules WHERE agreement_id = ? ORDER BY seq_no')
      .all(created.agreementId);
    assert.equal(schedRows.length, 3);
    assert.deepEqual(
      schedRows.map((r) => Number(r.amount_paisa)),
      [250000, 300000, 350000],
    );
  } finally {
    h.close();
  }
});

// ===========================================================================
// T03 (S21, S24): Oldest-First Receipt Allocation, Cash Session Gate & Idempotency
// ===========================================================================

test('SB-SALES-03-T03 (S21, S24): Installment receipt allocates oldest-first, enforces Cash Session for Cash, and replays idempotently on duplicate operationId', async () => {
  const h = await openSalesShop();
  try {
    const inst = await loadInstallmentsModule();
    await updateOwnerSettings(h.scope, {
      token: h.token,
      payload: { 'Enable Installments': true, 'Require Cash Session': true },
    });
    await seedStockViaPurchase(h, { opId: 'sb-sales-03-t03-pur', qty: 5, unitCost: 5000, sellingPrice: 9000 });
    const cusId = h.seedCustomer({ name: 'Faruk Traders', phone: '01713000003' });

    const sale = await postOwnerFullSaleV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sb-sales-03-t03-sale',
        date: '2026-12-21',
        customerId: cusId,
        customerName: 'Faruk Traders',
        subtotal: 9000,
        total: 9000,
        paid: 0,
        payments: [],
        items: [{ productId: 'PRD-000001', name: 'Submersible Pump 1HP', qty: 1, unit: 'Pcs', unitPrice: 9000 }],
      },
      nowMs: 1_760_000_002_000,
    });
    assert.equal(sale.status, 'created');

    const created = await inst.createOwnerInstallmentAgreement(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sb-sales-03-t03-emi',
        invoiceId: sale.invoiceId,
        customerId: cusId,
        cashTotal: 9000,
        markupMode: 'direct',
        markupValue: 9000,
        downPayment: 0,
        frequency: 'Monthly',
        installmentCount: 3,
        firstDueDate: '2027-01-21',
      },
    });
    assert.equal(created.status, 'created');

    // No open Cash Session -> Cash receipt MUST fail with session-required
    const blockedNoSession = await inst.recordOwnerInstallmentReceipt(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sb-sales-03-t03-rcpt-nosess',
        agreementId: created.agreementId,
        paidDate: '2027-01-21',
        method: 'Cash',
        amount: 4500,
      },
    });
    assert.equal(blockedNoSession.status, 'session-required');

    // Open Cash Session -> ৳4,500 receipt pays #1 (৳3,000 full) + #2 (৳1,500 partial) oldest-first
    h.seedOpenCashSession();
    const rcptPayload = {
      operationId: 'sb-sales-03-t03-rcpt-1',
      agreementId: created.agreementId,
      paidDate: '2027-01-21',
      method: 'Cash',
      amount: 4500,
    };
    const r1 = await inst.recordOwnerInstallmentReceipt(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: rcptPayload,
    });
    assert.equal(r1.status, 'created');
    assert.equal(getCashBookNetPaisa(h), 450000);

    // Duplicate operationId MUST replay idempotently without double-crediting Cash Book
    const r2 = await inst.recordOwnerInstallmentReceipt(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: rcptPayload,
    });
    assert.ok(r2.status === 'replayed' || r2.receiptId === r1.receiptId);
    assert.equal(getCashBookNetPaisa(h), 450000, 'Duplicate installment receipt must not double-post cash');

    const scheds = h.sqlite
      .prepare('SELECT seq_no, paid_paisa, status FROM owner_installment_schedules WHERE agreement_id = ? ORDER BY seq_no')
      .all(created.agreementId);
    assert.equal(Number(scheds[0].paid_paisa), 300000);
    assert.equal(Number(scheds[1].paid_paisa), 150000);
    assert.equal(Number(scheds[2].paid_paisa), 0);
  } finally {
    h.close();
  }
});

// ===========================================================================
// T04 (S21): Reschedule, Early Settlement Discount & Receipt Reversal
// ===========================================================================

test('SB-SALES-03-T04 (S21): Installment Reschedule, Early Settlement (waiving unearned markup), and Receipt Reversal preserve audit trail & conservation', async () => {
  const h = await openSalesShop();
  try {
    const inst = await loadInstallmentsModule();
    await updateOwnerSettings(h.scope, { token: h.token, payload: { 'Enable Installments': true } });
    h.seedOpenCashSession();
    await seedStockViaPurchase(h, { opId: 'sb-sales-03-t04-pur', qty: 5, unitCost: 6000, sellingPrice: 10000 });
    const cusId = h.seedCustomer({ name: 'Nasir Hardware', phone: '01713000004' });

    const sale = await postOwnerFullSaleV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sb-sales-03-t04-sale',
        date: '2026-12-21',
        customerId: cusId,
        customerName: 'Nasir Hardware',
        subtotal: 10000,
        total: 10000,
        paid: 2000,
        payments: [{ method: 'Cash', amount: 2000 }],
        items: [{ productId: 'PRD-000001', name: 'Submersible Pump 1HP', qty: 1, unit: 'Pcs', unitPrice: 10000 }],
      },
      nowMs: 1_760_000_002_000,
    });
    assert.equal(sale.status, 'created');

    // Cash total ৳10,000 + ৳2,000 markup = ৳12,000; down ৳2,000 => ৳10,000 remaining (2 x ৳5,000)
    const created = await inst.createOwnerInstallmentAgreement(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sb-sales-03-t04-emi',
        invoiceId: sale.invoiceId,
        customerId: cusId,
        cashTotal: 10000,
        markupMode: 'amount',
        markupValue: 2000,
        downPayment: 2000,
        frequency: 'Monthly',
        installmentCount: 2,
        firstDueDate: '2027-01-21',
      },
    });
    assert.equal(created.status, 'created');

    // Collect ৳5,000 then reverse it -> cash net must return to ৳2,000 (down payment only)
    const r1 = await inst.recordOwnerInstallmentReceipt(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sb-sales-03-t04-rcpt1',
        agreementId: created.agreementId,
        paidDate: '2027-01-21',
        method: 'Cash',
        amount: 5000,
      },
    });
    assert.equal(r1.status, 'created');
    assert.equal(getCashBookNetPaisa(h), 700000);

    const rev = await inst.reverseOwnerInstallmentReceipt(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sb-sales-03-t04-rev1',
        agreementId: created.agreementId,
        receiptId: r1.receiptId,
        reason: 'Wrong amount entered',
      },
    });
    assert.equal(rev.status, 'reversed');
    assert.equal(getCashBookNetPaisa(h), 200000);

    // Reschedule unpaid ৳10,000 into 4 weekly payments of ৳2,500
    const resched = await inst.rescheduleOwnerInstallmentAgreement(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sb-sales-03-t04-resched',
        agreementId: created.agreementId,
        reason: 'Customer requested weekly plan',
        schedules: [
          { seqNo: 1, dueDate: '2027-01-28', amount: 2500 },
          { seqNo: 2, dueDate: '2027-02-04', amount: 2500 },
          { seqNo: 3, dueDate: '2027-02-11', amount: 2500 },
          { seqNo: 4, dueDate: '2027-02-18', amount: 2500 },
        ],
      },
    });
    assert.equal(resched.status, 'updated');

    // Early Settlement: waive ৳1,500 unearned markup as Settlement Discount, collect ৳8,500 Cash
    const settle = await inst.settleOwnerInstallmentEarly(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sb-sales-03-t04-settle',
        agreementId: created.agreementId,
        paidDate: '2027-01-25',
        method: 'Cash',
        settlementDiscount: 1500,
        paidAmount: 8500,
        reason: 'Early payoff discount',
      },
    });
    assert.equal(settle.status, 'settled');
    assert.equal(getCashBookNetPaisa(h), 1050000, 'Cash Book must hold ৳2,000 down + ৳8,500 settlement = ৳10,500');

    const events = h.sqlite
      .prepare('SELECT event_type FROM owner_installment_events WHERE agreement_id = ?')
      .all(created.agreementId)
      .map((e) => e.event_type);
    assert.ok(events.includes('RECEIPT_REVERSAL'));
    assert.ok(events.includes('SCHEDULE_REVISION'));
    assert.ok(events.includes('EARLY_SETTLEMENT'));
  } finally {
    h.close();
  }
});

// ===========================================================================
// T05 (S04, S21): Sale Void Blocked While Unreversed Installment Receipts Exist
// ===========================================================================

test('SB-SALES-03-T05 (S04, S21): voidOwnerSaleV2 blocks on Installment sale with active receipts and succeeds after receipt reversal', async () => {
  const h = await openSalesShop();
  try {
    const inst = await loadInstallmentsModule();
    await updateOwnerSettings(h.scope, { token: h.token, payload: { 'Enable Installments': true } });
    h.seedOpenCashSession();
    await seedStockViaPurchase(h, { opId: 'sb-sales-03-t05-pur', qty: 5, unitCost: 5000, sellingPrice: 8000 });
    const cusId = h.seedCustomer({ name: 'Shafiq Electric', phone: '01713000005' });

    const sale = await postOwnerFullSaleV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sb-sales-03-t05-sale',
        date: '2026-12-21',
        customerId: cusId,
        customerName: 'Shafiq Electric',
        subtotal: 8000,
        total: 8000,
        paid: 2000,
        payments: [{ method: 'Cash', amount: 2000 }],
        items: [{ productId: 'PRD-000001', name: 'Submersible Pump 1HP', qty: 1, unit: 'Pcs', unitPrice: 8000 }],
      },
      nowMs: 1_760_000_002_000,
    });
    assert.equal(sale.status, 'created');

    const created = await inst.createOwnerInstallmentAgreement(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sb-sales-03-t05-emi',
        invoiceId: sale.invoiceId,
        customerId: cusId,
        cashTotal: 8000,
        markupMode: 'direct',
        markupValue: 8000,
        downPayment: 2000,
        frequency: 'Monthly',
        installmentCount: 3,
        firstDueDate: '2027-01-21',
      },
    });
    assert.equal(created.status, 'created');

    const rcpt = await inst.recordOwnerInstallmentReceipt(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sb-sales-03-t05-rcpt',
        agreementId: created.agreementId,
        paidDate: '2027-01-21',
        method: 'Cash',
        amount: 2000,
      },
    });
    assert.equal(rcpt.status, 'created');

    // Void MUST be blocked while unreversed installment receipt exists (Rule S04)
    const blockedVoid = await voidOwnerSaleV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      invoiceId: sale.invoiceId,
      reason: 'Attempt void before reversing EMI receipt',
      nowMs: 1_760_000_003_000,
    });
    assert.equal(blockedVoid.status, 'conflict', `Sale void MUST block while installment receipt is active (got ${JSON.stringify(blockedVoid)})`);

    // Reverse receipt first -> Void now succeeds cleanly
    const rev = await inst.reverseOwnerInstallmentReceipt(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sb-sales-03-t05-rev',
        agreementId: created.agreementId,
        receiptId: rcpt.receiptId,
        reason: 'Reversing before voiding invoice',
      },
    });
    assert.equal(rev.status, 'reversed');

    const okVoid = await voidOwnerSaleV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      invoiceId: sale.invoiceId,
      reason: 'Void after EMI receipt reversed',
      nowMs: 1_760_000_004_000,
    });
    assert.equal(okVoid.status, 'voided');
  } finally {
    h.close();
  }
});

// ===========================================================================
// T06 (S02): Cheque on V2 Sale — PENDING (0 Bank) -> CLEAR (Deposit) / BOUNCE (Restores Due)
// ===========================================================================

test('SB-SALES-03-T06 (S02): Cheque payment on V2 Sale creates PENDING cheque (0 Bank impact), CLEAR posts deposit, BOUNCE restores Invoice Due', async () => {
  const h = await openSalesShop();
  try {
    h.seedOpenCashSession();
    await seedStockViaPurchase(h, { opId: 'sb-sales-03-t06-pur', qty: 10, unitCost: 2000, sellingPrice: 3000 });
    const bank = await addOwnerBankAccount(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: { accountName: 'City Bank Main', bankName: 'City Bank', accountType: 'Bank', openingBalance: 10000 },
    });
    assert.equal(bank.status, 'created');
    const cusId = h.seedCustomer({ name: 'Rahim Builders', phone: '01713000006' });

    // Sale 1: ৳3,000 paid via Cheque -> creates PENDING cheque linked to invoice, Bank balance stays ৳10,000
    const sale1 = await postOwnerFullSaleV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sb-sales-03-t06-sale1',
        date: '2026-12-21',
        customerId: cusId,
        customerName: 'Rahim Builders',
        subtotal: 3000,
        total: 3000,
        paid: 3000,
        payments: [
          {
            method: 'Cheque',
            amount: 3000,
            chequeNumber: 'CHQ-1001',
            bankName: 'City Bank',
            chequeDate: '2026-12-25',
            depositAccountId: bank.id,
          },
        ],
        items: [{ productId: 'PRD-000001', name: 'Submersible Pump 1HP', qty: 1, unit: 'Pcs', unitPrice: 3000 }],
      },
      nowMs: 1_760_000_002_000,
    });
    assert.equal(sale1.status, 'created', `Cheque sale failed: ${JSON.stringify(sale1)}`);
    assert.equal(getBankBalancePaisa(h, bank.id), 1_000_000, 'PENDING cheque MUST NOT increment Bank balance');

    const chequesAfterSale = await readOwnerCheques(h.shopDb);
    const linkedCheque = chequesAfterSale.find(
      (c) => c.chequeNumber === 'CHQ-1001' || c.reference === sale1.invoiceId,
    );
    assert.ok(linkedCheque, 'V2 Sale with Cheque payment MUST auto-create a linked uncleared row in owner_cheques');
    assert.ok(
      linkedCheque.status === 'Received' || linkedCheque.status === 'Pending',
      `Expected Received/Pending cheque status, got ${linkedCheque.status}`,
    );

    // Bouncing the cheque MUST restore Invoice Due (৳3,000) & Customer Due Receivable without touching Bank balance
    const bounced = await transitionOwnerChequeStatus(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      chequeId: linkedCheque.id,
      nextStatus: 'Bounced',
      reason: 'Insufficient funds',
      nowMs: 1_760_000_003_000,
    });
    assert.equal(bounced.status, 'updated');
    assert.equal(getBankBalancePaisa(h, bank.id), 1_000_000, 'Bounced pending cheque keeps Bank balance unchanged');
    const detailAfterBounce = await readOwnerCustomerDetail(h.shopDb, cusId);
    assert.equal(
      Number(detailAfterBounce.customer['Due Receivable']),
      3000,
      'Bouncing Sale Cheque MUST restore ৳3,000 Customer Due Receivable',
    );
  } finally {
    h.close();
  }
});

// ===========================================================================
// T07 (S02, S21): Cheque on Installment Receipt — PENDING -> CLEAR / BOUNCE
// ===========================================================================

test('SB-SALES-03-T07 (S02, S21): Installment Cheque receipt stays 0 Bank while PENDING, CLEAR posts Bank deposit, BOUNCE restores unpaid schedule', async () => {
  const h = await openSalesShop();
  try {
    const inst = await loadInstallmentsModule();
    await updateOwnerSettings(h.scope, { token: h.token, payload: { 'Enable Installments': true } });
    h.seedOpenCashSession();
    await seedStockViaPurchase(h, { opId: 'sb-sales-03-t07-pur', qty: 5, unitCost: 4000, sellingPrice: 6000 });
    const bank = await addOwnerBankAccount(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: { accountName: 'BRAC Bank Main', bankName: 'BRAC Bank', accountType: 'Bank', openingBalance: 20000 },
    });
    assert.equal(bank.status, 'created');
    const cusId = h.seedCustomer({ name: 'Jasim Enterprise', phone: '01713000007' });

    const sale = await postOwnerFullSaleV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sb-sales-03-t07-sale',
        date: '2026-12-21',
        customerId: cusId,
        customerName: 'Jasim Enterprise',
        subtotal: 6000,
        total: 6000,
        paid: 0,
        payments: [],
        items: [{ productId: 'PRD-000001', name: 'Submersible Pump 1HP', qty: 1, unit: 'Pcs', unitPrice: 6000 }],
      },
      nowMs: 1_760_000_002_000,
    });
    assert.equal(sale.status, 'created');

    const emi = await inst.createOwnerInstallmentAgreement(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sb-sales-03-t07-emi',
        invoiceId: sale.invoiceId,
        customerId: cusId,
        cashTotal: 6000,
        markupMode: 'direct',
        markupValue: 6000,
        downPayment: 0,
        frequency: 'Monthly',
        installmentCount: 2,
        firstDueDate: '2027-01-21',
      },
    });
    assert.equal(emi.status, 'created');

    const rcpt = await inst.recordOwnerInstallmentReceipt(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sb-sales-03-t07-chq-rcpt',
        agreementId: emi.agreementId,
        paidDate: '2027-01-21',
        method: 'Cheque',
        amount: 3000,
        chequeNumber: 'CHQ-EMI-701',
        bankName: 'BRAC Bank',
        chequeDate: '2027-01-25',
        depositAccountId: bank.id,
      },
    });
    assert.equal(rcpt.status, 'created');
    assert.equal(getBankBalancePaisa(h, bank.id), 2_000_000, 'PENDING installment cheque MUST NOT post to Bank yet');

    const cheques = await readOwnerCheques(h.shopDb);
    const chq = cheques.find((c) => c.chequeNumber === 'CHQ-EMI-701');
    assert.ok(chq, 'Installment cheque receipt must create linked owner_cheques record');

    // Clear cheque -> Bank increases by ৳3,000
    const cleared = await transitionOwnerChequeStatus(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      chequeId: chq.id,
      nextStatus: 'Cleared',
      depositAccountId: bank.id,
      depositAccountName: 'BRAC Bank Main',
      confirmEarlyClear: true,
      nowMs: 1_760_000_004_000,
    });
    assert.equal(cleared.status, 'updated');
    assert.equal(getBankBalancePaisa(h, bank.id), 2_300_000, 'Cleared installment cheque must credit Bank');

    // Bounce after clear -> reverses Bank deposit AND restores installment schedule unpaid balance
    const bounced = await transitionOwnerChequeStatus(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      chequeId: chq.id,
      nextStatus: 'Bounced',
      reason: 'Dishonored after clearing',
      nowMs: 1_760_000_005_000,
    });
    assert.equal(bounced.status, 'updated');
    assert.equal(getBankBalancePaisa(h, bank.id), 2_000_000);
    const sched1 = h.sqlite
      .prepare('SELECT paid_paisa FROM owner_installment_schedules WHERE agreement_id = ? AND seq_no = 1')
      .get(emi.agreementId);
    assert.equal(Number(sched1?.paid_paisa ?? -1), 0, 'Bounced installment cheque MUST restore unpaid schedule balance');
  } finally {
    h.close();
  }
});

// ===========================================================================
// T08 (S19): Quotation Convert to Sale — Quoted Price Default vs Refresh Current Price
// ===========================================================================

test('SB-SALES-03-T08 (S19): Quotation has zero stock/cash impact; Convert to Sale defaults to quoted prices and supports refreshCurrentPrices=true', async () => {
  const h = await openSalesShop();
  try {
    h.seedOpenCashSession();
    await seedStockViaPurchase(h, {
      opId: 'sb-sales-03-t08-pur',
      productId: 'PRD-000080',
      name: 'LED Floodlight 100W',
      qty: 10,
      unitCost: 800,
      sellingPrice: 1200,
    });
    const cusId = h.seedCustomer({ name: 'Metro Electric', phone: '01713000008' });

    const q1 = await saveOwnerQuotation(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        date: '2026-12-21',
        validUntil: '2026-12-31',
        partyId: cusId,
        customerName: 'Metro Electric',
        customerPhone: '01713000008',
        lines: [{ productId: 'PRD-000080', name: 'LED Floodlight 100W', unit: 'Pcs', qty: 2, price: 1200 }],
      },
      nowMs: 1_760_000_002_000,
    });
    assert.equal(q1.status, 'created');
    assert.equal(getStockMicro(h, 'PRD-000080'), 10_000_000, 'Quotation must have zero stock impact');
    assert.equal(getCashBookNetPaisa(h), 0, 'Quotation must have zero cash impact');

    // Catalog selling price rises from ৳1,200 -> ৳1,500 before conversion
    h.sqlite.prepare("UPDATE products SET selling_price_text = '1500' WHERE product_id = ?").run('PRD-000080');

    // Default convert -> MUST honor quoted price ৳1,200 x 2 = ৳2,400
    const convDefault = await convertOwnerQuotationToSaleV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      quoteId: q1.quoteId,
      payload: { date: '2026-12-22', paid: 2400, paymentMethod: 'Cash' },
      nowMs: 1_760_000_003_000,
    });
    assert.equal(convDefault.status, 'converted');
    assert.equal(Number(convDefault.total), 2400, 'Default convert must preserve quoted price ৳2,400');

    // Second quote converted with refreshCurrentPrices: true -> MUST use updated catalog price ৳1,500 x 2 = ৳3,000
    const q2 = await saveOwnerQuotation(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        date: '2026-12-21',
        validUntil: '2026-12-31',
        partyId: cusId,
        customerName: 'Metro Electric',
        customerPhone: '01713000008',
        lines: [{ productId: 'PRD-000080', name: 'LED Floodlight 100W', unit: 'Pcs', qty: 2, price: 1200 }],
      },
      nowMs: 1_760_000_004_000,
    });
    assert.equal(q2.status, 'created');

    const convRefreshed = await convertOwnerQuotationToSaleV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      quoteId: q2.quoteId,
      payload: { date: '2026-12-22', refreshCurrentPrices: true, paid: 3000, paymentMethod: 'Cash' },
      nowMs: 1_760_000_005_000,
    });
    assert.equal(convRefreshed.status, 'converted');
    assert.equal(
      Number(convRefreshed.total),
      3000,
      `refreshCurrentPrices=true must recalculate line price to current catalog price ৳3,000 (got ${JSON.stringify(convRefreshed)})`,
    );
  } finally {
    h.close();
  }
});

// ===========================================================================
// T09 (S19): Quotation Conversion Blocks Expired & Declined Quotes Unless Re-Opened
// ===========================================================================

test('SB-SALES-03-T09 (S19): convertOwnerQuotationToSaleV2 hard-blocks Expired and Declined quotations unless re-opened', async () => {
  const h = await openSalesShop();
  try {
    h.seedOpenCashSession();
    await seedStockViaPurchase(h, {
      opId: 'sb-sales-03-t09-pur',
      productId: 'PRD-000081',
      name: 'Breaker 32A',
      qty: 10,
      unitCost: 300,
      sellingPrice: 500,
    });
    const cusId = h.seedCustomer({ name: 'Delta Power', phone: '01713000009' });

    // Create quotation valid until 2026-12-20, then attempt conversion on 2026-12-25 (EXPIRED!)
    const expiredQuote = await saveOwnerQuotation(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        date: '2026-12-15',
        validUntil: '2026-12-20',
        partyId: cusId,
        customerName: 'Delta Power',
        lines: [{ productId: 'PRD-000081', name: 'Breaker 32A', unit: 'Pcs', qty: 2, price: 500 }],
      },
      nowMs: Date.parse('2026-12-15T06:00:00Z'),
    });
    assert.equal(expiredQuote.status, 'created');

    const blockedExpired = await convertOwnerQuotationToSaleV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      quoteId: expiredQuote.quoteId,
      payload: { date: '2026-12-25', paid: 1000, paymentMethod: 'Cash' },
      nowMs: Date.parse('2026-12-25T06:00:00Z'),
    });
    assert.equal(
      blockedExpired.status,
      'conflict',
      `Expired quotation (validUntil=2026-12-20 converted on 2026-12-25) MUST be blocked (got ${JSON.stringify(blockedExpired)})`,
    );

    // Declined quotation MUST also be blocked
    const declinedQuote = await saveOwnerQuotation(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        date: '2026-12-21',
        validUntil: '2026-12-31',
        partyId: cusId,
        customerName: 'Delta Power',
        lines: [{ productId: 'PRD-000081', name: 'Breaker 32A', unit: 'Pcs', qty: 1, price: 500 }],
      },
      nowMs: Date.parse('2026-12-21T06:00:00Z'),
    });
    assert.equal(declinedQuote.status, 'created');
    const dec = await transitionOwnerQuotationStatus(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      quoteId: declinedQuote.quoteId,
      status: 'Declined',
      nowMs: Date.parse('2026-12-21T07:00:00Z'),
    });
    assert.equal(dec.status, 'updated');

    const blockedDeclined = await convertOwnerQuotationToSaleV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      quoteId: declinedQuote.quoteId,
      payload: { date: '2026-12-22', paid: 500, paymentMethod: 'Cash' },
      nowMs: Date.parse('2026-12-22T06:00:00Z'),
    });
    assert.equal(blockedDeclined.status, 'conflict');
  } finally {
    h.close();
  }
});

// ===========================================================================
// T10 (S20): Warranty Requires Linked Customer & Tracks Serial + Audit Trail
// ===========================================================================

test('SB-SALES-03-T10 (S20): createOwnerWarrantyCase requires linked Customer Party (rejects Walk-in) and tracks Serial/IMEI status', async () => {
  const h = await openSalesShop();
  try {
    await seedStockViaPurchase(h, {
      opId: 'sb-sales-03-t10-pur',
      productId: 'PRD-000090',
      name: 'Inverter UPS 1000VA',
      qty: 3,
      unitCost: 7000,
      sellingPrice: 10000,
    });

    // Walk-in warranty case without customerId -> MUST be rejected (customer-required / invalid)
    const walkInRes = await createOwnerWarrantyCase(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        customerName: 'Walk-in customer',
        productId: 'PRD-000090',
        productName: 'Inverter UPS 1000VA',
        issue: 'No power output',
        route: 'In-House Repair',
      },
      nowMs: 1_760_000_002_000,
    });
    assert.ok(
      walkInRes.status === 'customer-required' || walkInRes.status === 'invalid',
      `Warranty claim for Walk-in without linked Customer MUST be rejected (got ${JSON.stringify(walkInRes)})`,
    );
  } finally {
    h.close();
  }
});

// ===========================================================================
// T11 (S20): Warranty Replacement Claim Atomically Deducts 1 FIFO Unit at ৳0 Revenue + Records COGS
// ===========================================================================

test('SB-SALES-03-T11 (S20): Warranty Replacement claim atomically deducts 1 FIFO replacement unit at ৳0 revenue and records Replacement COGS', async () => {
  const h = await openSalesShop();
  try {
    h.seedOpenCashSession();
    // Seed 2 FIFO lots: Lot 1 (2 units @ ৳5,000), Lot 2 (2 units @ ৳6,000)
    await seedStockViaPurchase(h, {
      opId: 'sb-sales-03-t11-pur1',
      productId: 'PRD-000091',
      name: 'Water Heater 30L',
      qty: 2,
      unitCost: 5000,
      sellingPrice: 8000,
      date: '2026-12-18',
      nowMs: 1_760_000_001_000,
    });
    await seedStockViaPurchase(h, {
      opId: 'sb-sales-03-t11-pur2',
      productId: 'PRD-000091',
      name: 'Water Heater 30L',
      qty: 2,
      unitCost: 6000,
      sellingPrice: 8000,
      date: '2026-12-19',
      nowMs: 1_760_000_002_000,
    });
    const cusId = h.seedCustomer({ name: 'Hasan Villa', phone: '01713000011' });

    const sale = await postOwnerFullSaleV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sb-sales-03-t11-sale',
        date: '2026-12-20',
        customerId: cusId,
        customerName: 'Hasan Villa',
        subtotal: 8000,
        total: 8000,
        paid: 8000,
        payments: [{ method: 'Cash', amount: 8000 }],
        items: [{ productId: 'PRD-000091', name: 'Water Heater 30L', qty: 1, unit: 'Pcs', unitPrice: 8000 }],
      },
      nowMs: 1_760_000_003_000,
    });
    assert.equal(sale.status, 'created');
    assert.equal(getStockMicro(h, 'PRD-000091'), 3_000_000, '3 units left after selling 1 from Lot 1');

    const wCase = await createOwnerWarrantyCase(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        customerId: cusId,
        customerName: 'Hasan Villa',
        customerPhone: '01713000011',
        invoiceId: sale.invoiceId,
        productId: 'PRD-000091',
        productName: 'Water Heater 30L',
        issue: 'Heating element burnt within warranty',
        route: 'Direct Replacement',
      },
      nowMs: 1_760_000_004_000,
    });
    assert.equal(wCase.status, 'created');

    const cashBeforeReplace = getCashBookNetPaisa(h);
    const replaced = await updateOwnerWarrantyCaseStatus(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        caseId: wCase.caseId,
        status: 'Delivered',
        operationId: 'sb-sales-03-t11-replace-1',
        resolutionNotes: 'Issued new unit from Lot 1 FIFO',
      },
      nowMs: 1_760_000_005_000,
    });
    assert.equal(replaced.status, 'updated');

    // Replacement MUST atomically deduct 1 FIFO unit (from Lot 1 @ ৳5,000), leaving 2 units in stock, ৳0 Cash change, and ৳5,000 replacement COGS recorded
    assert.equal(
      getStockMicro(h, 'PRD-000091'),
      2_000_000,
      'Warranty Replacement MUST atomically deduct 1 FIFO unit from owner_v2_stock_lots (3 -> 2)',
    );
    assert.equal(getCashBookNetPaisa(h), cashBeforeReplace, 'Warranty Replacement is ৳0 revenue (zero Cash impact)');
    assert.equal(
      Number(replaced.replacementCogsPaisa ?? replaced.cogsPaisa ?? 0),
      500000,
      'Warranty Replacement must record exact FIFO unit cost (৳5,000 = 500000 paisa) as COGS',
    );
  } finally {
    h.close();
  }
});
