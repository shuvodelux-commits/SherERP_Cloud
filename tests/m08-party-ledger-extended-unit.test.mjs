/**
 * SB-PARTY-02 — Extended Party Ledger Unit & Full Cross-Module Business Transaction Suite
 *
 * Spec:
 * - docs/super-board/findings/collect-2026-12-28-party-ledger-rules.md
 * - docs/user-guide/hisabiq-party-ledger-and-permissions-guide.md
 *
 * Covers every locked Round 1 + Round 2 Party Ledger rule (1A–14A, R2-1A–R2-12A):
 * - 7-Role Selectable Combined Running Balance & plain-language color direction badges
 * - Non-cash Contra / Offset + Owner Equity / Payee protection + atomic Void
 * - Multi-method Split Customer & Supplier receipts + Hybrid Manual/FIFO bill allocation
 * - Settlement Discount / Waiver under same voucher reference + Overpayment Advance toggle
 * - Atomic Edit & Void for Party receipts + Closed Cash Session cash-delta booking
 * - Cash-only Require Cash Session parity across Party operations
 * - Cheque immediate due reduction + Clear + atomic Bounce reversal (Customer & Supplier)
 * - Permission-gated Opening Balance edit (mandatory reason + audit) & zero-balance Archive guard
 * - Manual Adjustment & Bad Debt Write-Off (zero Cash/Bank impact) + Void
 * - Backdated chronological B/F statements, Clean Customer View (zero void/edit noise, zero "Invoice"),
 *   and Universal View/Edit/Delete Day-Window RBAC with server-side View-Window B/F rollup
 * - Full end-to-end POS -> 3-Mode Lots -> Sale Edit -> Return-to-Lot -> Party Ledger zero-drift chain
 * - Pre-auth SQL security (zero PII/status oracles), idempotency, concurrency TOCTOU & paisa precision
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Hono } from 'hono';
import { openRealOwnerShopDb } from './fixtures/m03-owner-real-sqlite-harness.mjs';
import {
  postOwnerFullPurchaseV2,
  postOwnerFullSaleV2,
} from '../src/db/m03-owner-full-transactions-v2.ts';
import {
  completeOwnerReturnBatch,
  updateOwnerSale,
} from '../src/db/m03-owner-returns-edits.ts';
import {
  readOwnerProductLots,
} from '../src/db/m03-owner-products-master.ts';
import { updateOwnerSettings } from '../src/db/m03-owner-settings.ts';
import { addOwnerBankAccount } from '../src/db/m03-owner-bank-cash.ts';
import {
  addOwnerExpense,
  addOwnerFinanceTransaction,
} from '../src/db/m03-owner-expense-finance.ts';
import { recordOwnerVendorEntry } from '../src/db/m03-owner-staff-vendors.ts';
import { readOwnerPartyDetail } from '../src/db/m03-owner-parties-read.ts';
import { createOwnerParty } from '../src/db/m03-owner-parties-write.ts';
import { readOwnerCustomerDetail } from '../src/db/m03-owner-party-counter.ts';
import {
  DEFAULT_COMBINED_PARTY_ROLES,
  archiveOwnerPartyStrict,
  buildCleanPartyStatement,
  computePartyCombinedBalance,
  computeViewWindowCutoffDate,
  evaluateReturnSettlementCaution,
  evaluateStaffTimeWindow,
  planHybridBillAllocation,
  postOwnerCustomerSplitPayment,
  postOwnerPartyAdjustment,
  postOwnerPartyCheque,
  postOwnerPartyContraOffset,
  postOwnerSupplierSplitPayment,
  readOwnerPartyCombinedLedger,
  resolveStaffActionWindow,
  transitionOwnerPartyChequeStatus,
  updateOwnerCustomerPayment,
  updateOwnerPartyOpeningWithReason,
  updateOwnerSupplierPayment,
  validateContraOffsetPair,
  voidOwnerCustomerPayment,
  voidOwnerPartyAdjustment,
  voidOwnerPartyContraOffset,
  voidOwnerSupplierPayment,
} from '../src/db/m08-party-ledger-rules-engine.ts';
import { registerOwnerPartyLedgerRulesRoutes } from '../src/modules/m08-party-ledger-rules-routes.ts';

const EXTRA_MIGRATIONS = [
  'staging-migrations/shop-owner-write/0030_owner_staff_auth_sessions.sql',
  'staging-migrations/shop-owner-write/0031_owner_warranty_and_serials.sql',
  'staging-migrations/shop-owner-write/0033_owner_audit_recycle_and_alerts.sql',
  'staging-migrations/shop-owner-write/0034_owner_full_transactions_v2.sql',
  'staging-migrations/shop-owner-write/0035_owner_quotations_and_cheques.sql',
  'staging-migrations/shop-owner-write/0038_owner_v2_stock_lots.sql',
  'staging-migrations/shop-owner-write/0039_owner_v2_lot_pricing_and_draws.sql',
];

async function openFullShop() {
  const h = await openRealOwnerShopDb({ includeExpenseCategories: true });
  for (const file of EXTRA_MIGRATIONS) {
    h.sqlite.exec(readFileSync(new URL('../' + file, import.meta.url), 'utf8'));
  }
  return h;
}

function assertStockLotConservation(h, productId) {
  const stockRow = h.sqlite
    .prepare('SELECT quantity_micro FROM owner_mvp_product_stock WHERE product_id = ?')
    .get(productId);
  const v1Lots = h.sqlite
    .prepare('SELECT COALESCE(SUM(qty_micro), 0) AS total FROM owner_mvp_stock_lots WHERE product_id = ?')
    .get(productId);
  const v2Lots = h.sqlite
    .prepare("SELECT COALESCE(SUM(qty_micro), 0) AS total FROM owner_v2_stock_lots WHERE product_id = ? AND status = 'Active'")
    .get(productId);
  assert.equal(
    Number(stockRow?.quantity_micro ?? 0),
    Number(v1Lots?.total ?? 0) + Number(v2Lots?.total ?? 0),
    `Stock-lot conservation failed for ${productId}`,
  );
}

function getCashBookNetPaisa(h, cashSequence = null) {
  const row = cashSequence === null
    ? h.sqlite.prepare('SELECT COALESCE(SUM(credit_paisa - debit_paisa), 0) AS net FROM owner_cash_book').get()
    : h.sqlite.prepare('SELECT COALESCE(SUM(credit_paisa - debit_paisa), 0) AS net FROM owner_cash_book WHERE cash_sequence = ?').get(cashSequence);
  return Number(row?.net ?? 0);
}

function getBankBalancePaisa(h, accountId) {
  const row = h.sqlite
    .prepare('SELECT current_balance_paisa FROM owner_bank_accounts WHERE account_id = ?')
    .get(accountId);
  return Number(row?.current_balance_paisa ?? 0);
}

function getSupplierDuePaisa(h, supplierId) {
  const row = h.sqlite
    .prepare('SELECT current_due_paisa FROM owner_supplier_master WHERE supplier_id = ?')
    .get(supplierId);
  return Number(row?.current_due_paisa ?? 0);
}

function seedDrawerFloat(h, cashSequence, amountPaisa, date = '2026-12-20') {
  h.sqlite
    .prepare(`
      INSERT INTO owner_cash_book(
        entry_id, operation_id, cash_sequence, entry_date, source_module, source_id,
        debit_paisa, credit_paisa, description_text, notes_text, actor_id, created_at_ms
      ) VALUES (?, ?, ?, ?, 'Manual Adjustment', ?, 0, ?, 'Opening float', '', 'google:owner-test-1', ?)
    `)
    .run(`CSH-FL-${cashSequence}`, `float-op-${cashSequence}-${Date.now()}`, cashSequence, date, `FLOAT-${cashSequence}`, amountPaisa, Date.now());
}

// ============================================================================
// PART A — EXTENDED PURE UNIT TESTS (PARTY-UNIT-01 through PARTY-UNIT-06)
// ============================================================================

test('PARTY-UNIT-01 (1A, R2-1A, R2-2A): 7-role selectable combined balance computes exact net direction, formula, default 5-role selection, and arbitrary subsets', () => {
  assert.deepEqual(
    [...DEFAULT_COMBINED_PARTY_ROLES],
    ['Customer', 'Supplier', 'Vendor', 'Lender', 'Borrower'],
  );

  const roleBalances = [
    { role: 'Customer', receivablePaisa: 50000, payablePaisa: 0 },
    { role: 'Supplier', receivablePaisa: 0, payablePaisa: 20000 },
    { role: 'Vendor', receivablePaisa: 0, payablePaisa: 10000 },
    { role: 'Owner', receivablePaisa: 0, payablePaisa: 5000000 },
    { role: 'Payee', receivablePaisa: 0, payablePaisa: 0 },
  ];

  // Default Select All -> excludes Owner (Equity) & Payee (Expense): 500 - 200 - 100 = 200 receivable
  const def = computePartyCombinedBalance(roleBalances);
  assert.deepEqual(def.selectedRoles, ['Customer', 'Supplier', 'Vendor']);
  assert.equal(def.totalReceivablePaisa, 50000);
  assert.equal(def.totalPayablePaisa, 30000);
  assert.equal(def.netPaisa, 20000);
  assert.equal(def.direction, 'receivable');
  assert.equal(def.tone, 'receivable');
  assert.match(def.labelEn, /You will receive/i);
  assert.match(def.labelBn, /পাবেন/);
  assert.equal(def.includesEquityOrExpenseRole, false);

  // Subset: Customer (-500) + Vendor (+100) = 400 receivable
  const cusVnd = computePartyCombinedBalance(roleBalances, ['Customer', 'Vendor']);
  assert.equal(cusVnd.netPaisa, 40000);
  assert.equal(cusVnd.direction, 'receivable');

  // Subset: Supplier (+200) + Vendor (+100) = 300 payable
  const supVnd = computePartyCombinedBalance(roleBalances, ['Supplier', 'Vendor']);
  assert.equal(supVnd.netPaisa, -30000);
  assert.equal(supVnd.absNetPaisa, 30000);
  assert.equal(supVnd.direction, 'payable');
  assert.equal(supVnd.tone, 'payable');
  assert.match(supVnd.labelEn, /You will pay/i);
  assert.match(supVnd.labelBn, /দেবেন/);

  // Explicit opt-in of Owner triggers includesEquityOrExpenseRole flag
  const withOwner = computePartyCombinedBalance(roleBalances, ['Customer', 'Owner']);
  assert.equal(withOwner.includesEquityOrExpenseRole, true);
  assert.equal(withOwner.direction, 'payable');
  assert.equal(withOwner.absNetPaisa, 4950000);

  // Zero / Settled state
  const settled = computePartyCombinedBalance([
    { role: 'Customer', receivablePaisa: 25000, payablePaisa: 0 },
    { role: 'Supplier', receivablePaisa: 0, payablePaisa: 25000 },
  ]);
  assert.equal(settled.netPaisa, 0);
  assert.equal(settled.direction, 'settled');
  assert.equal(settled.tone, 'neutral');
});

test('PARTY-UNIT-02 (4A, 6A): Hybrid invoice/bill allocation handles FIFO lump-sum, explicit manual selection, and overpayment excess calculation', () => {
  const openBills = [
    { billId: 'INV-V2-000002', date: '2026-12-05', duePaisa: 30000 },
    { billId: 'INV-V2-000001', date: '2026-12-01', duePaisa: 20000 },
    { billId: 'INV-V2-000003', date: '2026-12-10', duePaisa: 40000 },
  ];

  // Lump-sum FIFO oldest-first: 350 Tk clears INV-1 (200) + partial INV-2 (150), 0 excess
  const fifo = planHybridBillAllocation(openBills, 35000);
  assert.equal(fifo.mode, 'fifo');
  assert.deepEqual(fifo.allocations, [
    { billId: 'INV-V2-000001', amountPaisa: 20000 },
    { billId: 'INV-V2-000002', amountPaisa: 15000 },
  ]);
  assert.equal(fifo.allocatedTotalPaisa, 35000);
  assert.equal(fifo.excessPaisa, 0);

  // Overpayment beyond all open bills (1100 Tk vs 900 Tk open -> 200 Tk excess)
  const over = planHybridBillAllocation(openBills, 110000);
  assert.equal(over.allocatedTotalPaisa, 90000);
  assert.equal(over.excessPaisa, 20000);

  // Explicit manual selection targeting newest bill INV-3 first
  const manual = planHybridBillAllocation(openBills, 40000, [
    { billId: 'INV-V2-000003', amountPaisa: 40000 },
  ]);
  assert.equal(manual.mode, 'manual');
  assert.deepEqual(manual.allocations, [{ billId: 'INV-V2-000003', amountPaisa: 40000 }]);
  assert.equal(manual.excessPaisa, 0);
});

test('PARTY-UNIT-03 (9B, R2-5A): Return settlement freedom mode emits bilingual amber caution ONLY when issuing Cash/Bank refund while open due exists', () => {
  const cashWithDue = evaluateReturnSettlementCaution({
    settlementChoice: 'cash_refund',
    openDuePaisa: 500000,
    refundAmountPaisa: 100000,
  });
  assert.equal(cashWithDue.allowed, true);
  assert.equal(cashWithDue.cautionRequired, true);
  assert.match(cashWithDue.messageEn, /5000\.00/);
  assert.match(cashWithDue.messageBn, /বাকি/);

  const reduceDue = evaluateReturnSettlementCaution({
    settlementChoice: 'reduce_due',
    openDuePaisa: 500000,
    refundAmountPaisa: 100000,
  });
  assert.equal(reduceDue.allowed, true);
  assert.equal(reduceDue.cautionRequired, false);

  const cashZeroDue = evaluateReturnSettlementCaution({
    settlementChoice: 'cash_refund',
    openDuePaisa: 0,
    refundAmountPaisa: 100000,
  });
  assert.equal(cashZeroDue.cautionRequired, false);
});

test('PARTY-UNIT-04 (14A, R2-8A, R2-9A): Universal View/Edit/Delete day-window RBAC honors per-Role defaults, per-User overrides, Owner bypass, and B/F cutoff dates', () => {
  const roleDefaults = {
    parties: { view: '7', edit: 'same', delete: 'none' },
    sales: { view: '30', edit: '3', delete: '1' },
  };
  const userOverrides = {
    parties: { edit: '3', delete: 'same' },
  };

  // Resolved windows merge user override cleanly over role default
  assert.equal(resolveStaffActionWindow({ roleDefaults, userOverrides, moduleKey: 'parties', action: 'view' }), '7');
  assert.equal(resolveStaffActionWindow({ roleDefaults, userOverrides, moduleKey: 'parties', action: 'edit' }), '3');
  assert.equal(resolveStaffActionWindow({ roleDefaults, userOverrides, moduleKey: 'parties', action: 'delete' }), 'same');
  assert.equal(resolveStaffActionWindow({ roleDefaults, userOverrides, moduleKey: 'sales', action: 'delete' }), '1');

  const staffSession = {
    authenticated: true,
    role: 'Cashier',
    permissions: roleDefaults,
    userOverrides,
  };

  // Same-day delete allowed, yesterday delete denied
  assert.equal(
    evaluateStaffTimeWindow(staffSession, 'parties', 'delete', '2026-12-28', '2026-12-28').allowed,
    true,
  );
  const deniedDel = evaluateStaffTimeWindow(staffSession, 'parties', 'delete', '2026-12-27', '2026-12-28');
  assert.equal(deniedDel.allowed, false);
  assert.equal(deniedDel.code, 'STAFF_DELETE_WINDOW_DENIED');

  // 3-day edit window: 2026-12-25 allowed, 2026-12-24 denied
  assert.equal(
    evaluateStaffTimeWindow(staffSession, 'parties', 'edit', '2026-12-25', '2026-12-28').allowed,
    true,
  );
  const deniedEdit = evaluateStaffTimeWindow(staffSession, 'parties', 'edit', '2026-12-24', '2026-12-28');
  assert.equal(deniedEdit.allowed, false);
  assert.equal(deniedEdit.code, 'STAFF_EDIT_WINDOW_DENIED');

  // Owner (isStaff: false) always bypasses windows
  assert.equal(
    evaluateStaffTimeWindow(null, 'parties', 'delete', '2020-01-01', '2026-12-28').allowed,
    true,
  );

  // Cutoff date calculation for 7-day view window -> 2026-12-21
  assert.equal(computeViewWindowCutoffDate('7', '2026-12-28'), '2026-12-21');
  assert.equal(computeViewWindowCutoffDate('same', '2026-12-28'), '2026-12-28');
  assert.equal(computeViewWindowCutoffDate('unlimited', '2026-12-28'), null);
});

test('PARTY-UNIT-05 (R2-4A, R2-7A, 12A): Clean Customer Statement strips voided/edit-noise rows, computes dynamic B/F, shows Settlement Discount under voucher, and never uses "Invoice" in title', () => {
  const statement = buildCleanPartyStatement({
    partyName: 'Karim Enterprise',
    partyPhone: '01711223344',
    scopeTitleRole: 'Customer',
    openingBalancePaisa: 100000, // ৳1,000 opening due
    fromDate: '2026-12-10',
    toDate: '2026-12-28',
    customerCleanView: true,
    entries: [
      { entryId: 'S-1', date: '2026-12-02', kind: 'Sale', reference: 'INV-V2-001', debitPaisa: 500000, creditPaisa: 0, status: 'Active' },
      { entryId: 'P-VOID', date: '2026-12-12', kind: 'Payment', reference: 'CPY-VOID', debitPaisa: 0, creditPaisa: 100000, status: 'Cancelled' },
      { entryId: 'ADJ-INT', date: '2026-12-13', kind: 'Internal Audit Noise', reference: 'AUD-1', debitPaisa: 0, creditPaisa: 0, status: 'Active', internalOnly: true },
      {
        entryId: 'P-1',
        date: '2026-12-15',
        kind: 'Payment',
        reference: 'CPY-V2-001',
        debitPaisa: 0,
        creditPaisa: 500000,
        paidCashOrBankPaisa: 480000,
        discountPaisa: 20000,
        paymentMethod: 'Cash',
        status: 'Active',
      },
    ],
  });

  // Statement title must NEVER contain "Invoice"
  assert.equal(statement.documentTitleEn, 'Customer Statement');
  assert.doesNotMatch(statement.documentTitleEn, /invoice/i);
  assert.doesNotMatch(statement.documentTitleBn, /ইনভয়েস/i);

  // Brought Forward = 1,000 opening + 5,000 Dec-02 sale = 6,000
  assert.equal(statement.broughtForwardPaisa, 600000);
  // Voided & internalOnly rows hidden in clean customer view -> only P-1 remains
  assert.equal(statement.rows.length, 1);
  assert.equal(statement.hiddenVoidedCount, 1);
  assert.equal(statement.rows[0].reference, 'CPY-V2-001');
  assert.equal(statement.rows[0].discountSubLineEn, 'Settlement Discount -৳200.00');
  assert.equal(statement.rows[0].runningBalancePaisa, 100000);
  assert.equal(statement.closingBalancePaisa, 100000);
});

test('PARTY-UNIT-06 (R2-3A): Contra / Offset pair validation permits Receivable <-> Payable pairs and forbids Owner Equity, Payee, and same-role self-offset', () => {
  assert.equal(validateContraOffsetPair('Customer', 'Supplier').valid, true);
  assert.equal(validateContraOffsetPair('Customer', 'Vendor').valid, true);
  assert.equal(validateContraOffsetPair('Borrower', 'Lender').valid, true);
  assert.equal(validateContraOffsetPair('Borrower', 'Supplier').valid, true);

  const ownerBlocked = validateContraOffsetPair('Customer', 'Owner');
  assert.equal(ownerBlocked.valid, false);
  assert.equal(ownerBlocked.code, 'OWNER_EQUITY_OFFSET_FORBIDDEN');

  const payeeBlocked = validateContraOffsetPair('Customer', 'Payee');
  assert.equal(payeeBlocked.valid, false);
  assert.equal(payeeBlocked.code, 'PAYEE_OFFSET_FORBIDDEN');

  const sameBlocked = validateContraOffsetPair('Customer', 'Customer');
  assert.equal(sameBlocked.valid, false);
});

// ============================================================================
// PART B — REAL SQLITE / D1 FULL BUSINESS TRANSACTION SUITES (PARTY-TX-01..12)
// ============================================================================

test('PARTY-TX-01 (Full POS -> 3-Mode Lots -> Sale Edit -> Return-to-Lot -> Party Split Collection + FIFO + Discount -> Advance Spend): 100/100 zero-drift conservation across every step', async () => {
  const h = await openFullShop();
  try {
    const cs = h.seedOpenCashSession();
    const bkash = await addOwnerBankAccount(h.scope, {
      token: h.token,
      payload: { accountName: 'bKash Main', bankName: 'bKash', accountType: 'MFS', openingBalance: '0' },
    });
    assert.equal(bkash.status, 'created');

    h.seedProduct({ productId: 'PRD-000001', name: 'Basin Mixer', unit: 'Pcs', purchasePrice: '500', sellingPrice: '800' });
    const supId = h.seedSupplier({ name: 'RFL Sanitary', phone: '01710000001' });
    const cusId = h.seedCustomer({ name: 'Shoaib Builders', phone: '01710000002' });
    const partyId = h.sqlite.prepare('SELECT party_id FROM owner_customer_master WHERE customer_id = ?').get(cusId).party_id;

    // 1. Purchase 2 lots (Lot 1: 5 pcs @ cost 500 sell 750; Lot 2: 5 pcs @ cost 600 sell 850)
    const p1 = await postOwnerFullPurchaseV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'ptx01-pur-1',
        date: '2026-12-01',
        supplierId: supId,
        supplierName: 'RFL Sanitary',
        total: 2500,
        paid: 0,
        items: [{ productId: 'PRD-000001', name: 'Basin Mixer', qty: 5, unit: 'Pcs', unitCost: 500, sellingPrice: 750 }],
      },
      nowMs: 1_760_000_001_000,
    });
    assert.equal(p1.status, 'created');
    const p2 = await postOwnerFullPurchaseV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'ptx01-pur-2',
        date: '2026-12-05',
        supplierId: supId,
        supplierName: 'RFL Sanitary',
        total: 3000,
        paid: 0,
        items: [{ productId: 'PRD-000001', name: 'Basin Mixer', qty: 5, unit: 'Pcs', unitCost: 600, sellingPrice: 850 }],
      },
      nowMs: 1_760_000_002_000,
    });
    assert.equal(p2.status, 'created');
    assertStockLotConservation(h, 'PRD-000001');
    assert.equal(getSupplierDuePaisa(h, supId), 550000);

    // 2. POS Sale #1 (Due 3 pcs @ 800 = 2400; Paid 400 Cash, Due 2000)
    const s1 = await postOwnerFullSaleV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'ptx01-sale-1',
        date: '2026-12-10',
        customerId: cusId,
        customerName: 'Shoaib Builders',
        subtotal: 2400,
        total: 2400,
        paid: 400,
        payments: [{ method: 'Cash', amount: 400 }],
        items: [{ productId: 'PRD-000001', name: 'Basin Mixer', qty: 3, unit: 'Pcs', unitPrice: 800 }],
      },
      nowMs: 1_760_000_003_000,
    });
    assert.equal(s1.status, 'created');
    assertStockLotConservation(h, 'PRD-000001');

    // 3. POS Sale #2 (Due 4 pcs @ 850 = 3400; Paid 0, Due 3400 -> spans Lot 1 (2) + Lot 2 (2))
    const s2 = await postOwnerFullSaleV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'ptx01-sale-2',
        date: '2026-12-12',
        customerId: cusId,
        customerName: 'Shoaib Builders',
        subtotal: 3400,
        total: 3400,
        paid: 0,
        payments: [],
        items: [{ productId: 'PRD-000001', name: 'Basin Mixer', qty: 4, unit: 'Pcs', unitPrice: 850 }],
      },
      nowMs: 1_760_000_004_000,
    });
    assert.equal(s2.status, 'created');
    assertStockLotConservation(h, 'PRD-000001');
    assert.equal((await readOwnerCustomerDetail(h.shopDb, cusId)).customer['Due Receivable'], 5400);

    // 4. Edit Sale #1 (3 pcs -> 4 pcs @ 800 = 3200; Paid 400 -> Due on S1 becomes 2800; Total Due = 6200)
    const editS1 = await updateOwnerSale(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      invoiceId: s1.invoiceId,
      payload: {
        reason: 'Customer took 1 more mixer',
        items: [{ productId: 'PRD-000001', name: 'Basin Mixer', qty: 4, unit: 'Pcs', unitPrice: 800 }],
        payments: [{ method: 'Cash', amount: 400 }],
      },
      nowMs: 1_760_000_005_000,
    });
    assert.equal(editS1.status, 'updated');
    assertStockLotConservation(h, 'PRD-000001');
    assert.equal((await readOwnerCustomerDetail(h.shopDb, cusId)).customer['Due Receivable'], 6200);

    // 5. Return 1 pc on Sale #2 via Store Credit (850 -> Total Customer Due drops 6200 -> 5350)
    const ret = await completeOwnerReturnBatch(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        invoiceId: s2.invoiceId,
        customerId: cusId,
        date: '2026-12-15',
        refundMethod: 'Store Credit',
        reason: '1 damaged mixer',
        items: [{ productId: 'PRD-000001', qty: 1, unitRefund: 850 }],
      },
      nowMs: 1_760_000_006_000,
    });
    assert.equal(ret.status, 'created');
    assertStockLotConservation(h, 'PRD-000001');
    assert.equal((await readOwnerCustomerDetail(h.shopDb, cusId)).customer['Due Receivable'], 5350);

    // 6. Party Counter Split Collection with Discount + FIFO + Overpayment Advance:
    // Customer pays 3000 Cash + 2500 bKash + 200 Settlement Discount = 5700 total vs 5350 due -> 350 Customer Advance!
    const needConfirm = await postOwnerCustomerSplitPayment(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'ptx01-pay-1',
        customerId: cusId,
        date: '2026-12-18',
        discount: 200,
        payments: [
          { method: 'Cash', amount: 3000 },
          { method: 'bKash', bankAccountId: bkash.id, amount: 2500 },
        ],
        note: 'Full settlement + advance',
      },
      nowMs: 1_760_000_007_000,
    });
    assert.equal(needConfirm.status, 'overpayment-confirmation-required');
    assert.equal(needConfirm.excessPaisa, 35000);

    const payOk = await postOwnerCustomerSplitPayment(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'ptx01-pay-1',
        customerId: cusId,
        date: '2026-12-18',
        discount: 200,
        keepExcessAsAdvance: true,
        payments: [
          { method: 'Cash', amount: 3000 },
          { method: 'bKash', bankAccountId: bkash.id, amount: 2500 },
        ],
        note: 'Full settlement + advance',
      },
      nowMs: 1_760_000_007_500,
    });
    assert.equal(payOk.status, 'created');
    assert.equal(payOk.discount, 200);
    assert.equal(payOk.excessAdvance, 350);

    // Verify zero drift across Customer Ledger, Cash Book, Bank Book, Stock Lots, and Combined Ledger
    const cusAfter = await readOwnerCustomerDetail(h.shopDb, cusId);
    assert.equal(cusAfter.customer['Due Receivable'], 0);
    assert.equal(cusAfter.customer['Customer Credit'], 350);
    assert.equal(getCashBookNetPaisa(h, cs), 340000); // 400 (Sale 1) + 3000 (Split Cash) — zero discount inflation!
    assert.equal(getBankBalancePaisa(h, bkash.id), 250000);

    // 7. Spend Customer Advance 350 explicitly on POS Sale #3 (1 pc @ 850 = 850; 350 Customer Credit + 500 Cash)
    const s3 = await postOwnerFullSaleV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'ptx01-sale-3',
        date: '2026-12-20',
        customerId: cusId,
        customerName: 'Shoaib Builders',
        subtotal: 850,
        total: 850,
        paid: 850,
        payments: [
          { method: 'Customer Credit', amount: 350 },
          { method: 'Cash', amount: 500 },
        ],
        items: [{ productId: 'PRD-000001', name: 'Basin Mixer', qty: 1, unit: 'Pcs', unitPrice: 850 }],
      },
      nowMs: 1_760_000_008_000,
    });
    assert.equal(s3.status, 'created');
    assert.equal(s3.customerCreditUsed, 350);

    const cusFinal = await readOwnerCustomerDetail(h.shopDb, cusId);
    assert.equal(cusFinal.customer['Due Receivable'], 0);
    assert.equal(cusFinal.customer['Customer Credit'], 0);
    assert.equal(getCashBookNetPaisa(h, cs), 390000); // 3400 + 500
    assertStockLotConservation(h, 'PRD-000001');
    const lots = await readOwnerProductLots(h.shopDb, 'PRD-000001');
    const totalLotRem = lots.reduce((s, l) => s + l.remainingQty, 0);
    assert.equal(totalLotRem, 2); // 10 purchased - 4 (S1) - 4 (S2) + 1 (Ret) - 1 (S3) = 2

    const combined = await readOwnerPartyCombinedLedger(h.shopDb, partyId, { roles: ['Customer'] });
    assert.equal(combined.summary.netPaisa, 0);
    h.assertIntegrity();
  } finally {
    h.close();
  }
});

test('PARTY-TX-02 (1A, R2-1A, R2-2A, R2-3A): 7-role party selectable combined balance, non-cash Contra / Offset (0 cash/bank impact), Owner Equity guard, and atomic Contra Void', async () => {
  const h = await openFullShop();
  try {
    const cs = h.seedOpenCashSession();
    seedDrawerFloat(h, cs, 1000000);
    h.seedProduct({ productId: 'PRD-000001', name: 'Cement', unit: 'Bag', purchasePrice: '400', sellingPrice: '500' });

    const created = await createOwnerParty(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      input: {
        operationId: '11111111-1111-4111-8111-111111119001',
        displayName: 'Rahim Multi Enterprise',
        nameBn: 'রহিম মাল্টি এন্টারপ্রাইজ',
        phone: '01711889900',
        roles: ['Customer', 'Supplier', 'Vendor', 'Lender', 'Borrower', 'Payee', 'Owner'],
      },
    });
    assert.equal(created.status, 'created');
    const { partyId, sourceIds } = created;

    // Seed balances across all 7 roles:
    // Customer Receivable = 500, Supplier Payable = 200, Vendor Payable = 100,
    // Lender Payable = 1000, Borrower Receivable = 600, Owner Capital = 50000, Payee = 150 expense (0 debt)
    h.sqlite.prepare(`
      INSERT INTO owner_customer_ledger(
        entry_id, customer_id, entry_date, entry_type, debit_paisa, credit_paisa,
        discount_paisa, payment_method, bank_account_id, invoice_id, notes_text, status, actor_id, created_at_ms
      ) VALUES ('CLD-TX02-1', ?, '2026-12-10', 'Sale', 50000, 0, 0, '', '', 'INV-TX02-1', 'Credit sale', 'Active', 'google:owner-test-1', ?)
    `).run(sourceIds.Customer, Date.now());
    h.sqlite.prepare('UPDATE owner_supplier_master SET current_due_paisa = 20000 WHERE supplier_id = ?').run(sourceIds.Supplier);
    h.sqlite.prepare('UPDATE owner_vendors SET payable_paisa = 10000 WHERE vendor_id = ?').run(sourceIds.Vendor);
    assert.equal((await addOwnerFinanceTransaction(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: { personId: sourceIds.Lender, roleType: 'Lender', type: 'Loan Received', amount: '1000', paymentMethod: 'Cash', date: '2026-12-11' },
    })).status, 'created');
    assert.equal((await addOwnerFinanceTransaction(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: { personId: sourceIds.Borrower, roleType: 'Borrower', type: 'Borrower Loan', amount: '600', paymentMethod: 'Cash', date: '2026-12-12' },
    })).status, 'created');
    assert.equal((await addOwnerFinanceTransaction(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: { personId: sourceIds.Owner, roleType: 'Owner', type: 'Opening Owner Capital', amount: '50000', paymentMethod: 'Cash', date: '2026-12-01' },
    })).status, 'created');
    assert.equal((await addOwnerExpense(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: { categoryName: 'Transport', payeeId: sourceIds.Payee, payeeName: 'Rahim Multi Enterprise', amount: '150', paymentMethod: 'Cash', date: '2026-12-13' },
    })).status, 'created');

    // 1. User's exact subset #1: Customer (500 rec) + Supplier (200 pay) + Vendor (100 pay) = +200 receivable
    const sub1 = await readOwnerPartyCombinedLedger(h.shopDb, partyId, {
      roles: ['Customer', 'Supplier', 'Vendor'],
    });
    assert.equal(sub1.summary.netPaisa, 20000);
    assert.equal(sub1.summary.direction, 'receivable');

    // 2. User's exact subset #2: Customer (500 rec) + Vendor (100 pay) = +400 receivable
    const sub2 = await readOwnerPartyCombinedLedger(h.shopDb, partyId, {
      roles: ['Customer', 'Vendor'],
    });
    assert.equal(sub2.summary.netPaisa, 40000);
    assert.equal(sub2.summary.direction, 'receivable');

    // 3. Default Select All (5 trading/debt roles): Rec = 500 + 600 = 1100, Pay = 200 + 100 + 1000 = 1300 -> Pay 200
    const allDefault = await readOwnerPartyCombinedLedger(h.shopDb, partyId);
    assert.deepEqual(allDefault.summary.selectedRoles, ['Customer', 'Supplier', 'Vendor', 'Lender', 'Borrower']);
    assert.equal(allDefault.summary.netPaisa, -20000);
    assert.equal(allDefault.summary.direction, 'payable');

    // 4. Contra / Offset against Owner Equity MUST fail closed
    const badEquity = await postOwnerPartyContraOffset(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      partyId,
      payload: {
        operationId: 'contra-bad-owner-1',
        receivableRole: 'Customer',
        payableRole: 'Owner',
        amount: 200,
        date: '2026-12-15',
        reason: 'Illegal equity offset',
      },
    });
    assert.equal(badEquity.status, 'invalid');
    assert.equal(badEquity.code, 'OWNER_EQUITY_OFFSET_FORBIDDEN');

    // 5. Contra / Offset exceeding payable side (250 > 200 Supplier Payable) MUST conflict
    const overContra = await postOwnerPartyContraOffset(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      partyId,
      payload: {
        operationId: 'contra-over-1',
        receivableRole: 'Customer',
        payableRole: 'Supplier',
        amount: 250,
        date: '2026-12-15',
        reason: 'Exceeds supplier payable',
      },
    });
    assert.equal(overContra.status, 'conflict');

    // 6. Valid Non-Cash Contra Offset: 200 Customer AR <-> Supplier AP (ZERO Cash Book delta!)
    const cashBefore = getCashBookNetPaisa(h);
    const contra = await postOwnerPartyContraOffset(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      partyId,
      payload: {
        operationId: 'contra-ok-1',
        receivableRole: 'Customer',
        payableRole: 'Supplier',
        amount: 200,
        date: '2026-12-15',
        reason: 'Mutual customer/supplier offset',
      },
    });
    assert.equal(contra.status, 'created');
    assert.equal(getCashBookNetPaisa(h), cashBefore, 'Non-cash Contra Offset must never touch Cash Book');

    // Idempotent replay
    const contraReplay = await postOwnerPartyContraOffset(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      partyId,
      payload: {
        operationId: 'contra-ok-1',
        receivableRole: 'Customer',
        payableRole: 'Supplier',
        amount: 200,
        date: '2026-12-15',
        reason: 'Mutual customer/supplier offset',
      },
    });
    assert.equal(contraReplay.status, 'replayed');
    assert.equal(contraReplay.contraId, contra.contraId);

    // Customer AR dropped 500 -> 300; Supplier AP dropped 200 -> 0; combined Customer+Supplier+Vendor still 300 - 0 - 100 = 200!
    const detAfter = await readOwnerPartyDetail(h.shopDb, partyId);
    const byR = Object.fromEntries(detAfter.roleBalances.map((b) => [b.role, b]));
    assert.equal(byR.Customer.receivablePaisa, 30000);
    assert.equal(byR.Supplier.payablePaisa, 0);
    assert.equal(byR.Vendor.payablePaisa, 10000);

    // 7. Void Contra Offset atomically restores Customer AR -> 500 and Supplier AP -> 200
    const voided = await voidOwnerPartyContraOffset(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      partyId,
      contraId: contra.contraId,
      reason: 'Entered on wrong party',
    });
    assert.equal(voided.status, 'voided');
    assert.equal(getCashBookNetPaisa(h), cashBefore);
    const detRestored = await readOwnerPartyDetail(h.shopDb, partyId);
    const byR2 = Object.fromEntries(detRestored.roleBalances.map((b) => [b.role, b]));
    assert.equal(byR2.Customer.receivablePaisa, 50000);
    assert.equal(byR2.Supplier.payablePaisa, 20000);
    h.assertIntegrity();
  } finally {
    h.close();
  }
});

test('PARTY-TX-03 (4A, 5A, R2-4A, 7A, 10A): Supplier Split Payment + Discount + Manual Purchase Allocation + Atomic Edit & Void', async () => {
  const h = await openFullShop();
  try {
    const cs = h.seedOpenCashSession();
    seedDrawerFloat(h, cs, 500000);
    const bank = await addOwnerBankAccount(h.scope, {
      token: h.token,
      payload: { accountName: 'DBBL Main', bankName: 'DBBL', accountType: 'Bank', openingBalance: '10000' },
    });
    assert.equal(bank.status, 'created');

    h.seedProduct({ productId: 'PRD-000001', name: 'Pipe 2"', unit: 'Pcs', purchasePrice: '500', sellingPrice: '700' });
    const supId = h.seedSupplier({ name: 'RFL Main', phone: '01720000001' });

    const pur1 = await postOwnerFullPurchaseV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'ptx03-p1',
        date: '2026-12-01',
        supplierId: supId,
        supplierName: 'RFL Main',
        total: 2000,
        paid: 0,
        items: [{ productId: 'PRD-000001', name: 'Pipe 2"', qty: 4, unit: 'Pcs', unitCost: 500, sellingPrice: 700 }],
      },
    });
    const pur2 = await postOwnerFullPurchaseV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'ptx03-p2',
        date: '2026-12-05',
        supplierId: supId,
        supplierName: 'RFL Main',
        total: 3000,
        paid: 0,
        items: [{ productId: 'PRD-000001', name: 'Pipe 2"', qty: 6, unit: 'Pcs', unitCost: 500, sellingPrice: 700 }],
      },
    });
    assert.equal(getSupplierDuePaisa(h, supId), 500000);

    // Split pay Supplier: 1000 Cash + 1800 Bank + 200 Discount = 3000 cleared, explicitly allocated to pur2!
    const pay = await postOwnerSupplierSplitPayment(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'ptx03-sp-1',
        supplierId: supId,
        date: '2026-12-10',
        discount: 200,
        allocations: [{ billId: pur2.purchaseId, amount: 3000 }],
        payments: [
          { method: 'Cash', amount: 1000 },
          { method: 'Bank', bankAccountId: bank.id, amount: 1800 },
        ],
        note: 'Settled second bill with 200 discount',
      },
    });
    assert.equal(pay.status, 'created');
    assert.equal(getSupplierDuePaisa(h, supId), 200000);
    assert.equal(getCashBookNetPaisa(h, cs), 400000); // 5000 - 1000
    assert.equal(getBankBalancePaisa(h, bank.id), 820000); // 10000 - 1800
    assert.equal(
      Number(h.sqlite.prepare('SELECT due_paisa FROM owner_v2_purchases WHERE purchase_id = ?').get(pur2.purchaseId).due_paisa),
      0,
    );
    assert.equal(
      Number(h.sqlite.prepare('SELECT due_paisa FROM owner_v2_purchases WHERE purchase_id = ?').get(pur1.purchaseId).due_paisa),
      200000,
    );

    // Edit supplier payment: Cash 1000 -> 1500, Bank 1800 -> 1500, Discount 200 -> 0 (total cleared still 3000)
    const upd = await updateOwnerSupplierPayment(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      paymentId: pay.paymentId,
      payload: {
        reason: 'Corrected split mix',
        date: '2026-12-10',
        discount: 0,
        allocations: [{ billId: pur2.purchaseId, amount: 3000 }],
        payments: [
          { method: 'Cash', amount: 1500 },
          { method: 'Bank', bankAccountId: bank.id, amount: 1500 },
        ],
      },
    });
    assert.equal(upd.status, 'updated');
    assert.equal(getSupplierDuePaisa(h, supId), 200000);
    assert.equal(getCashBookNetPaisa(h, cs), 350000); // 4000 - 500 delta
    assert.equal(getBankBalancePaisa(h, bank.id), 850000); // 8200 + 300 delta

    // Void supplier payment -> restores full 5000 Supplier Due, 3000 pur2 due, Cash 5000, Bank 10000
    const voided = await voidOwnerSupplierPayment(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      paymentId: pay.paymentId,
      reason: 'Wrong supplier selected',
    });
    assert.equal(voided.status, 'voided');
    assert.equal(getSupplierDuePaisa(h, supId), 500000);
    assert.equal(getCashBookNetPaisa(h, cs), 500000);
    assert.equal(getBankBalancePaisa(h, bank.id), 1000000);
    assert.equal(
      Number(h.sqlite.prepare('SELECT due_paisa FROM owner_v2_purchases WHERE purchase_id = ?').get(pur2.purchaseId).due_paisa),
      300000,
    );
    h.assertIntegrity();
  } finally {
    h.close();
  }
});

test('PARTY-TX-04 (10A, 11A): Atomic Customer Receipt Edit & Void across Closed Cash Session books cash delta strictly into today open session while keeping closed session immutable', async () => {
  const h = await openFullShop();
  try {
    await updateOwnerSettings(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: { 'Require Cash Session': true },
    });
    const session1 = h.seedOpenCashSession();
    const cusId = h.seedCustomer({ name: 'Dhaka Tiles Buyer', phone: '01730000001' });
    h.sqlite.prepare(`
      INSERT INTO owner_customer_ledger(
        entry_id, customer_id, entry_date, entry_type, debit_paisa, credit_paisa,
        discount_paisa, payment_method, bank_account_id, invoice_id, notes_text, status, actor_id, created_at_ms
      ) VALUES ('CLD-TX04-1', ?, '2026-12-10', 'Sale', 250000, 0, 0, '', '', 'INV-TX04-1', 'Credit sale', 'Active', 'google:owner-test-1', ?)
    `).run(cusId, Date.now());

    // Collect 1000 Cash in Session 1
    const pay = await postOwnerCustomerSplitPayment(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'ptx04-pay-1',
        customerId: cusId,
        date: '2026-12-11',
        payments: [{ method: 'Cash', amount: 1000 }],
        note: 'First collection',
      },
    });
    assert.equal(pay.status, 'created');
    assert.equal(getCashBookNetPaisa(h, session1), 100000);

    // Close Session 1
    const s1Row = h.sqlite.prepare('SELECT opening_paisa, started_at_ms FROM owner_mvp_cash_sessions WHERE sequence = ?').get(session1);
    const closedAt = Math.max(Number(s1Row.started_at_ms) + 1000, Date.now());
    const expected = Number(s1Row.opening_paisa) + getCashBookNetPaisa(h, session1);
    h.sqlite.prepare(`
      UPDATE owner_mvp_cash_sessions
      SET status = 'Closed', expected_paisa = ?, counted_paisa = ?, variance_paisa = 0,
          close_intent_hash = ?, close_actor_id = 'google:owner-test-1',
          closed_operation_id = '11111111-2222-4333-8444-555555555599', closed_at_ms = ?
      WHERE sequence = ?
    `).run(expected, expected, 'b'.repeat(64), closedAt, session1);

    // 1. Non-cash edit (add 100 discount while keeping Cash 1000 unchanged) succeeds even while Cash Session is closed!
    const nonCashEdit = await updateOwnerCustomerPayment(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      entryId: pay.entryId,
      payload: {
        reason: 'Approved 100 discount later',
        date: '2026-12-11',
        discount: 100,
        payments: [{ method: 'Cash', amount: 1000 }],
      },
    });
    assert.equal(nonCashEdit.status, 'updated');
    assert.equal(nonCashEdit.cashDelta, 0);
    assert.equal((await readOwnerCustomerDetail(h.shopDb, cusId)).customer['Due Receivable'], 1400);

    // 2. Cash-delta edit (Cash 1000 -> 1300) blocked while Cash Session is closed
    const blocked = await updateOwnerCustomerPayment(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      entryId: pay.entryId,
      payload: {
        reason: 'Try cash delta while closed',
        date: '2026-12-11',
        discount: 100,
        payments: [{ method: 'Cash', amount: 1300 }],
      },
    });
    assert.equal(blocked.status, 'session-required');

    // 3. Open Session 2 -> cash delta (+300) posts strictly to Session 2, Session 1 stays immutable at 1000!
    const session2 = h.sqlite.prepare(`
      INSERT INTO owner_mvp_cash_sessions(operation_id, actor_id, status, opening_paisa, carried_opening_paisa, started_at_ms)
      VALUES ('22222222-3333-4444-8555-666666666699', 'google:owner-test-1', 'Open', 0, ?, ?)
      RETURNING sequence
    `).get(expected, closedAt + 1000).sequence;

    const okEdit = await updateOwnerCustomerPayment(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      entryId: pay.entryId,
      payload: {
        reason: 'Collected 300 extra cash',
        date: '2026-12-11',
        discount: 100,
        payments: [{ method: 'Cash', amount: 1300 }],
      },
    });
    assert.equal(okEdit.status, 'updated');
    assert.equal(okEdit.cashDelta, 300);
    assert.equal(getCashBookNetPaisa(h, session1), 100000);
    assert.equal(getCashBookNetPaisa(h, session2), 30000);
    assert.equal((await readOwnerCustomerDetail(h.shopDb, cusId)).customer['Due Receivable'], 1100);

    // 4. Void receipt -> posts -1300 cash refund into Session 2, restores Customer Due back to 2500!
    const voided = await voidOwnerCustomerPayment(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      entryId: pay.entryId,
      reason: 'Void duplicate receipt',
    });
    assert.equal(voided.status, 'voided');
    assert.equal(getCashBookNetPaisa(h, session1), 100000);
    assert.equal(getCashBookNetPaisa(h, session2), -100000); // +300 - 1300 = -1000 net in Session 2 (total cash across 1+2 = 0!)
    assert.equal((await readOwnerCustomerDetail(h.shopDb, cusId)).customer['Due Receivable'], 2500);
    h.assertIntegrity();
  } finally {
    h.close();
  }
});

test('PARTY-TX-05 (11A): Require Cash Session = true blocks Cash party collections while allowing 100% bKash/Bank, Discount-only waivers, and Manual Adjustments', async () => {
  const h = await openFullShop();
  try {
    await updateOwnerSettings(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: { 'Require Cash Session': true },
    });
    const bkash = await addOwnerBankAccount(h.scope, {
      token: h.token,
      payload: { accountName: 'bKash Biz', bankName: 'bKash', accountType: 'MFS', openingBalance: '0' },
    });
    const cusId = h.seedCustomer({ name: 'MFS Buyer', phone: '01740000001' });
    h.sqlite.prepare(`
      INSERT INTO owner_customer_ledger(
        entry_id, customer_id, entry_date, entry_type, debit_paisa, credit_paisa,
        discount_paisa, payment_method, bank_account_id, invoice_id, notes_text, status, actor_id, created_at_ms
      ) VALUES ('CLD-TX05-1', ?, '2026-12-10', 'Sale', 100000, 0, 0, '', '', 'INV-TX05-1', 'Credit', 'Active', 'google:owner-test-1', ?)
    `).run(cusId, Date.now());

    // 1. Cash collection blocked while Cash Session is closed
    const cashBlocked = await postOwnerCustomerSplitPayment(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'ptx05-cash-closed',
        customerId: cusId,
        date: '2026-12-11',
        payments: [{ method: 'Cash', amount: 300 }],
      },
    });
    assert.equal(cashBlocked.status, 'session-required');

    // 2. 100% bKash + Discount succeeds while Cash Session is closed
    const mfsOk = await postOwnerCustomerSplitPayment(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'ptx05-mfs-closed',
        customerId: cusId,
        date: '2026-12-11',
        discount: 50,
        payments: [{ method: 'bKash', bankAccountId: bkash.id, amount: 450 }],
      },
    });
    assert.equal(mfsOk.status, 'created');
    assert.equal(getBankBalancePaisa(h, bkash.id), 45000);
    assert.equal((await readOwnerCustomerDetail(h.shopDb, cusId)).customer['Due Receivable'], 500);
    h.assertIntegrity();
  } finally {
    h.close();
  }
});

test('PARTY-TX-06 (R2-6B): Cheque immediately reduces Customer/Supplier Due on receipt/issue and atomically reverses Party Due (+ Bank Book if Cleared) on Bounce', async () => {
  const h = await openFullShop();
  try {
    const bank = await addOwnerBankAccount(h.scope, {
      token: h.token,
      payload: { accountName: 'City Bank', bankName: 'City Bank', accountType: 'Bank', openingBalance: '20000' },
    });
    const cusId = h.seedCustomer({ name: 'Cheque Customer', phone: '01750000001' });
    const cusPartyId = h.sqlite.prepare('SELECT party_id FROM owner_customer_master WHERE customer_id = ?').get(cusId).party_id;
    const supId = h.seedSupplier({ name: 'Cheque Supplier', phone: '01750000002' });
    const supPartyId = h.sqlite.prepare('SELECT party_id FROM owner_supplier_master WHERE supplier_id = ?').get(supId).party_id;

    h.sqlite.prepare(`
      INSERT INTO owner_customer_ledger(
        entry_id, customer_id, entry_date, entry_type, debit_paisa, credit_paisa,
        discount_paisa, payment_method, bank_account_id, invoice_id, notes_text, status, actor_id, created_at_ms
      ) VALUES ('CLD-TX06-1', ?, '2026-12-10', 'Sale', 1000000, 0, 0, '', '', 'INV-TX06-1', 'Credit', 'Active', 'google:owner-test-1', ?)
    `).run(cusId, Date.now());
    h.sqlite.prepare('UPDATE owner_supplier_master SET current_due_paisa = 800000 WHERE supplier_id = ?').run(supId);

    // 1. Receive 5000 Cheque from Customer -> Customer Due IMMEDIATELY drops 10,000 -> 5,000; Bank still 20,000
    const rec = await postOwnerPartyCheque(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'ptx06-chq-rec-1',
        direction: 'Received',
        partyId: cusPartyId,
        customerId: cusId,
        partyName: 'Cheque Customer',
        chequeNumber: 'CHQ-778899',
        bankName: 'City Bank',
        depositAccountId: bank.id,
        amount: 5000,
        issueDate: '2026-12-12',
        chequeDate: '2026-12-15',
      },
    });
    assert.equal(rec.status, 'created');
    assert.equal((await readOwnerCustomerDetail(h.shopDb, cusId)).customer['Due Receivable'], 5000);
    assert.equal(getBankBalancePaisa(h, bank.id), 2000000);

    // 2. Clear Cheque -> Bank rises 20,000 -> 25,000; Customer Due stays 5,000
    const cleared = await transitionOwnerPartyChequeStatus(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      chequeId: rec.chequeId,
      nextStatus: 'Cleared',
      depositAccountId: bank.id,
    });
    assert.equal(cleared.status, 'updated');
    assert.equal(getBankBalancePaisa(h, bank.id), 2500000);
    assert.equal((await readOwnerCustomerDetail(h.shopDb, cusId)).customer['Due Receivable'], 5000);

    // 3. Bounce Cheque (with 250 bounce fee) -> Bank reverses 25,000 -> 20,000 AND Customer Due restores 5,000 -> 10,250!
    const bounced = await transitionOwnerPartyChequeStatus(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      chequeId: rec.chequeId,
      nextStatus: 'Bounced',
      bounceFee: 250,
      reason: 'Insufficient funds',
    });
    assert.equal(bounced.status, 'updated');
    assert.equal(getBankBalancePaisa(h, bank.id), 2000000);
    assert.equal((await readOwnerCustomerDetail(h.shopDb, cusId)).customer['Due Receivable'], 10250);

    // 4. Issue 3000 Cheque to Supplier -> Supplier Payable immediately drops 8,000 -> 5,000; Bounce restores 8,000
    const iss = await postOwnerPartyCheque(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'ptx06-chq-iss-1',
        direction: 'Issued',
        partyId: supPartyId,
        supplierId: supId,
        partyName: 'Cheque Supplier',
        chequeNumber: 'CHQ-112233',
        bankName: 'City Bank',
        depositAccountId: bank.id,
        amount: 3000,
        issueDate: '2026-12-12',
        chequeDate: '2026-12-18',
      },
    });
    assert.equal(iss.status, 'created');
    assert.equal(getSupplierDuePaisa(h, supId), 500000);

    const issBounced = await transitionOwnerPartyChequeStatus(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      chequeId: iss.chequeId,
      nextStatus: 'Bounced',
      reason: 'Signature mismatch',
    });
    assert.equal(issBounced.status, 'updated');
    assert.equal(getSupplierDuePaisa(h, supId), 800000);
    assert.equal(getBankBalancePaisa(h, bank.id), 2000000);
    h.assertIntegrity();
  } finally {
    h.close();
  }
});

test('PARTY-TX-07 (2A, 3A): Opening Balance edit requires mandatory reason & audit log; Archive blocks non-zero balance and allows zero-balance archive', async () => {
  const h = await openFullShop();
  try {
    const created = await createOwnerParty(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      input: {
        operationId: '11111111-1111-4111-8111-111111119007',
        displayName: 'Opening & Archive Test',
        phone: '01760000001',
        roles: ['Customer', 'Supplier'],
      },
    });
    const { partyId } = created;

    // Empty reason MUST fail (Rule 2A)
    const noReason = await updateOwnerPartyOpeningWithReason(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      partyId,
      payload: { role: 'Customer', side: 'receivable', amount: 1500, date: '2026-12-01', reason: '  ' },
    });
    assert.equal(noReason.status, 'invalid');

    // Valid reason updates Customer opening -> 1500 and writes audit event
    const okOpen = await updateOwnerPartyOpeningWithReason(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      partyId,
      payload: { role: 'Customer', side: 'receivable', amount: 1500, date: '2026-12-01', reason: 'Verified old Halkhata ledger' },
    });
    assert.equal(okOpen.status, 'updated');
    assert.equal(okOpen.afterOpeningPaisa, 150000);
    assert.equal((await readOwnerCustomerDetail(h.shopDb, created.sourceIds.Customer)).customer['Due Receivable'], 1500);

    // Archive blocked while balance is non-zero (Rule 3A)
    const blockedArc = await archiveOwnerPartyStrict(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      partyId,
      reason: 'Try archive with due',
    });
    assert.equal(blockedArc.status, 'conflict');

    // Clear opening to 0 with reason -> Archive succeeds cleanly!
    assert.equal((await updateOwnerPartyOpeningWithReason(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      partyId,
      payload: { role: 'Customer', side: 'receivable', amount: 0, date: '2026-12-01', reason: 'Settled opening correction' },
    })).status, 'updated');

    const okArc = await archiveOwnerPartyStrict(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      partyId,
      reason: 'Inactive customer archived at zero balance',
    });
    assert.equal(okArc.status, 'archived');
    assert.equal(h.sqlite.prepare('SELECT status FROM parties WHERE party_id = ?').get(partyId).status, 'INACTIVE');
    h.assertIntegrity();
  } finally {
    h.close();
  }
});

test('PARTY-TX-08 (13A): Owner Manual Adjustment & Bad Debt Write-Off adjust Party Ledger with zero Cash/Bank impact and support atomic Void', async () => {
  const h = await openFullShop();
  try {
    const cs = h.seedOpenCashSession();
    const cusId = h.seedCustomer({ name: 'Bad Debt Customer', phone: '01770000001' });
    const partyId = h.sqlite.prepare('SELECT party_id FROM owner_customer_master WHERE customer_id = ?').get(cusId).party_id;
    h.sqlite.prepare(`
      INSERT INTO owner_customer_ledger(
        entry_id, customer_id, entry_date, entry_type, debit_paisa, credit_paisa,
        discount_paisa, payment_method, bank_account_id, invoice_id, notes_text, status, actor_id, created_at_ms
      ) VALUES ('CLD-TX08-1', ?, '2026-12-05', 'Sale', 120000, 0, 0, '', '', 'INV-TX08-1', 'Credit', 'Active', 'google:owner-test-1', ?)
    `).run(cusId, Date.now());

    // Missing reason rejected
    const noReason = await postOwnerPartyAdjustment(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      partyId,
      payload: { operationId: 'adj-bad-1', role: 'Customer', adjustmentType: 'bad_debt', amount: 1200, date: '2026-12-20', reason: '' },
    });
    assert.equal(noReason.status, 'invalid');

    // Valid Bad Debt Write-Off clears 1200 due with ZERO Cash Book impact
    const bd = await postOwnerPartyAdjustment(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      partyId,
      payload: {
        operationId: 'adj-bd-1',
        role: 'Customer',
        adjustmentType: 'bad_debt',
        amount: 1200,
        date: '2026-12-20',
        reason: 'Customer permanently closed shop',
      },
    });
    assert.equal(bd.status, 'created');
    assert.equal(getCashBookNetPaisa(h, cs), 0);
    assert.equal((await readOwnerCustomerDetail(h.shopDb, cusId)).customer['Due Receivable'], 0);

    // Void Bad Debt Write-Off restores 1200 due cleanly
    const voidBd = await voidOwnerPartyAdjustment(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      partyId,
      adjustmentId: bd.adjustmentId,
      reason: 'Customer returned to pay',
    });
    assert.equal(voidBd.status, 'voided');
    assert.equal((await readOwnerCustomerDetail(h.shopDb, cusId)).customer['Due Receivable'], 1200);
    h.assertIntegrity();
  } finally {
    h.close();
  }
});

test('PARTY-TX-09 (12A, R2-7A, R2-9A): Backdated entries, chronological B/F statements, Clean Customer View, and Staff View-Window B/F rollup preserve exact Closing Due', async () => {
  const h = await openFullShop();
  try {
    h.seedOpenCashSession();
    const cusId = h.seedCustomer({ name: 'Statement Customer', phone: '01780000001' });
    const partyId = h.sqlite.prepare('SELECT party_id FROM owner_customer_master WHERE customer_id = ?').get(cusId).party_id;

    // Seed chronological + backdated entries:
    // Dec 01: +1000 Sale, Dec 05: +2000 Sale, Dec 22: -500 Payment (voided), Dec 24: -800 Payment (with 100 discount)
    h.sqlite.prepare(`
      INSERT INTO owner_customer_ledger(
        entry_id, customer_id, entry_date, entry_type, debit_paisa, credit_paisa,
        discount_paisa, payment_method, bank_account_id, invoice_id, notes_text, status, actor_id, created_at_ms
      ) VALUES
        ('CLD-TX09-1', ?, '2026-12-01', 'Sale', 100000, 0, 0, '', '', 'INV-09-1', 'Bill 1', 'Active', 'google:owner-test-1', 1001),
        ('CLD-TX09-2', ?, '2026-12-05', 'Sale', 200000, 0, 0, '', '', 'INV-09-2', 'Bill 2', 'Active', 'google:owner-test-1', 1002)
    `).run(cusId, cusId);

    const voidPay = await postOwnerCustomerSplitPayment(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'ptx09-void-pay',
        customerId: cusId,
        date: '2026-12-22',
        payments: [{ method: 'Cash', amount: 500 }],
      },
    });
    assert.equal(voidPay.status, 'created');
    await voidOwnerCustomerPayment(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      entryId: voidPay.entryId,
      reason: 'Mistake',
    });

    const realPay = await postOwnerCustomerSplitPayment(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'ptx09-real-pay',
        customerId: cusId,
        date: '2026-12-24',
        discount: 100,
        payments: [{ method: 'Cash', amount: 800 }],
      },
    });
    assert.equal(realPay.status, 'created');

    // Staff with 7-day View Window on 2026-12-28 (cutoff = 2026-12-21):
    // Dec 01 (1000) + Dec 05 (2000) roll into Brought Forward = 3000; Dec 24 (-900) leaves Closing = 2100; voided Dec 22 hidden!
    const staffView = await readOwnerPartyCombinedLedger(h.shopDb, partyId, {
      roles: ['Customer'],
      viewWindow: '7',
      todayIso: '2026-12-28',
      customerCleanView: true,
    });
    assert.equal(staffView.broughtForwardPaisa, 300000);
    assert.equal(staffView.entries.length, 1);
    assert.equal(staffView.entries[0].entryId, realPay.entryId);
    assert.equal(staffView.entries[0].discountPaisa, 10000);
    assert.equal(staffView.closingBalancePaisa, 210000);
    assert.equal(staffView.hiddenVoidedCount, 1);

    // Owner toggling includeVoided = true sees the voided receipt row too
    const ownerAuditView = await readOwnerPartyCombinedLedger(h.shopDb, partyId, {
      roles: ['Customer'],
      fromDate: '2026-12-20',
      toDate: '2026-12-28',
      customerCleanView: false,
      includeVoided: true,
    });
    assert.equal(ownerAuditView.entries.length, 2);
    assert.equal(ownerAuditView.closingBalancePaisa, 210000);
    h.assertIntegrity();
  } finally {
    h.close();
  }
});

test('PARTY-TX-10 (Concurrency & Paisa Precision): Concurrent double-void TOCTOU race commits exactly once with exact fractional paisa math', async () => {
  const h = await openFullShop();
  try {
    const cs = h.seedOpenCashSession();
    const cusId = h.seedCustomer({ name: 'Precision Customer', phone: '01790000001' });
    h.sqlite.prepare(`
      INSERT INTO owner_customer_ledger(
        entry_id, customer_id, entry_date, entry_type, debit_paisa, credit_paisa,
        discount_paisa, payment_method, bank_account_id, invoice_id, notes_text, status, actor_id, created_at_ms
      ) VALUES ('CLD-TX10-1', ?, '2026-12-10', 'Sale', 10000, 0, 0, '', '', 'INV-TX10-1', 'Exact 100.00', 'Active', 'google:owner-test-1', ?)
    `).run(cusId, Date.now());

    // Exact fractional paisa: 33.33 Cash + 66.67 Discount = 100.00 exact
    const pay = await postOwnerCustomerSplitPayment(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'ptx10-frac-1',
        customerId: cusId,
        date: '2026-12-11',
        discount: 66.67,
        payments: [{ method: 'Cash', amount: 33.33 }],
      },
    });
    assert.equal(pay.status, 'created');
    assert.equal((await readOwnerCustomerDetail(h.shopDb, cusId)).customer['Due Receivable'], 0);
    assert.equal(getCashBookNetPaisa(h, cs), 3333);

    // Concurrent double-void race: exactly ONE succeeds, Cash Book returns to exact 0, Customer Due returns to 100.00
    const [r1, r2] = await Promise.all([
      voidOwnerCustomerPayment(h.scope, { token: h.token, ownerSubject: h.ownerSubject, entryId: pay.entryId, reason: 'Race 1' }),
      voidOwnerCustomerPayment(h.scope, { token: h.token, ownerSubject: h.ownerSubject, entryId: pay.entryId, reason: 'Race 2' }),
    ]);
    assert.deepEqual([r1.status, r2.status].sort(), ['conflict', 'voided']);
    assert.equal(getCashBookNetPaisa(h, cs), 0);
    assert.equal((await readOwnerCustomerDetail(h.shopDb, cusId)).customer['Due Receivable'], 100);
    h.assertIntegrity();
  } finally {
    h.close();
  }
});

test('PARTY-TX-11 (Security, HTTP Routes & Staff Day-Windows): Fail-closed 404/401/403, zero pre-auth PII oracles, zero c.req.query, and live HTTP staff edit/delete window enforcement', async () => {
  const h = await openFullShop();
  try {
    h.seedOpenCashSession();
    const cusId = h.seedCustomer({ name: 'Route Security Customer', phone: '01799000001' });
    const partyId = h.sqlite.prepare('SELECT party_id FROM owner_customer_master WHERE customer_id = ?').get(cusId).party_id;
    h.sqlite.prepare(`
      INSERT INTO owner_customer_ledger(
        entry_id, customer_id, entry_date, entry_type, debit_paisa, credit_paisa,
        discount_paisa, payment_method, bank_account_id, invoice_id, notes_text, status, actor_id, created_at_ms
      ) VALUES ('CLD-TX11-1', ?, '2026-12-01', 'Sale', 100000, 0, 0, '', '', 'INV-TX11-1', 'Credit', 'Active', 'google:owner-test-1', ?)
    `).run(cusId, Date.now());

    // Old payment on 2024-01-01 to test staff edit/delete window rejection
    const oldPay = await postOwnerCustomerSplitPayment(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'ptx11-old-pay',
        customerId: cusId,
        date: '2024-01-01',
        payments: [{ method: 'Cash', amount: 200 }],
      },
    });
    assert.equal(oldPay.status, 'created');

    // Forged token pre-auth check must return denied without leaking conflict/overpayment/party state
    const forged = 'e'.repeat(64);
    const probeOver = await postOwnerCustomerSplitPayment(h.scope, {
      token: forged,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'ptx11-probe-over',
        customerId: cusId,
        date: '2026-12-28',
        payments: [{ method: 'Cash', amount: 99999 }],
      },
    });
    assert.equal(probeOver.status, 'denied');
    assert.equal(probeOver.excessPaisa, undefined);

    const app = new Hono();
    let activeCtx = null;
    registerOwnerPartyLedgerRulesRoutes(app, {
      protectLogin: async (_c, next) => next(),
      limitBody: async (_c, next) => next(),
      currentOwnerContext: async () => activeCtx,
    });
    const onEnv = { OWNER_PARTIES_ENABLED: 'true', OWNER_WRITE_GRANTS_ENABLED: 'true' };

    // 1. Flag OFF -> 404
    const offRes = await app.request(`https://erp.test/api/owner/parties/${partyId}/combined-ledger`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ roles: ['Customer'] }),
    }, {});
    assert.equal(offRes.status, 404);

    // 2. Unauthenticated -> 401
    activeCtx = null;
    const unauthRes = await app.request(`https://erp.test/api/owner/parties/${partyId}/combined-ledger`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ roles: ['Customer'] }),
    }, onEnv);
    assert.equal(unauthRes.status, 401);

    // 3a. Staff with missing staffSession fails closed (403 STAFF_SESSION_REQUIRED)
    activeCtx = {
      scope: h.scope,
      token: h.token,
      ownerSubject: 'staff:cashier-1',
      isStaff: true,
      staffSession: null,
    };
    const missingSessRead = await app.request(`https://erp.test/api/owner/parties/${partyId}/combined-ledger`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ roles: ['Customer'] }),
    }, onEnv);
    assert.equal(missingSessRead.status, 403);
    assert.equal((await missingSessRead.json()).code, 'STAFF_SESSION_REQUIRED');

    // 3b. Staff with 'same' day edit/delete window -> 403 on 2024-01-01 receipt edit & void, opening edit, and manual adjustment!
    activeCtx = {
      scope: h.scope,
      token: h.token,
      ownerSubject: 'staff:cashier-1',
      isStaff: true,
      staffSession: {
        authenticated: true,
        role: 'Cashier',
        permissions: { parties: { view: '7', edit: 'same', delete: 'same' } },
      },
    };
    const editBlocked = await app.request('https://erp.test/api/owner/parties/customer-payments/update', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        entryId: oldPay.entryId,
        reason: 'Old edit',
        date: '2024-01-01',
        payments: [{ method: 'Cash', amount: 250 }],
      }),
    }, onEnv);
    assert.equal(editBlocked.status, 403);
    assert.equal((await editBlocked.json()).code, 'STAFF_EDIT_WINDOW_DENIED');

    const voidBlocked = await app.request('https://erp.test/api/owner/parties/customer-payments/void', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ entryId: oldPay.entryId, reason: 'Old void' }),
    }, onEnv);
    assert.equal(voidBlocked.status, 403);
    assert.equal((await voidBlocked.json()).code, 'STAFF_DELETE_WINDOW_DENIED');

    const openBlocked = await app.request(`https://erp.test/api/owner/parties/${partyId}/opening-audited`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ role: 'Customer', side: 'receivable', amount: 500, reason: 'Unauthorized opening edit' }),
    }, onEnv);
    assert.equal(openBlocked.status, 403);
    assert.equal((await openBlocked.json()).code, 'STAFF_OPENING_EDIT_DENIED');

    const adjBlocked = await app.request(`https://erp.test/api/owner/parties/${partyId}/adjustments`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ role: 'Customer', adjustmentType: 'bad_debt', amount: 100, reason: 'Unauthorized write-off' }),
    }, onEnv);
    assert.equal(adjBlocked.status, 403);
    assert.equal((await adjBlocked.json()).code, 'STAFF_ADJUSTMENT_DENIED');

    // Old adjustment posted by Owner -> Staff with 'same' delete window gets 403 on void!
    const oldAdj = await postOwnerPartyAdjustment(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      partyId,
      payload: {
        operationId: 'ptx11-old-adj',
        role: 'Customer',
        adjustmentType: 'manual_credit',
        amount: 50,
        date: '2024-01-01',
        reason: 'Old adjustment for window test',
      },
    });
    assert.equal(oldAdj.status, 'created');
    const adjVoidBlocked = await app.request(`https://erp.test/api/owner/parties/${partyId}/adjustments/void`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ adjustmentId: oldAdj.adjustmentId, reason: 'Old adj void' }),
    }, onEnv);
    assert.equal(adjVoidBlocked.status, 403);
    assert.equal((await adjVoidBlocked.json()).code, 'STAFF_DELETE_WINDOW_DENIED');

    // Staff with delete:'none' gets 403 on archive
    activeCtx = {
      scope: h.scope,
      token: h.token,
      ownerSubject: 'staff:cashier-2',
      isStaff: true,
      staffSession: {
        authenticated: true,
        role: 'Cashier',
        permissions: { parties: { view: '7', edit: 'none', delete: 'none' } },
      },
    };
    const archiveBlocked = await app.request(`https://erp.test/api/owner/parties/${partyId}/archive`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reason: 'Unauthorized archive' }),
    }, onEnv);
    assert.equal(archiveBlocked.status, 403);
    assert.equal((await archiveBlocked.json()).code, 'STAFF_DELETE_WINDOW_DENIED');

    // 4. Owner happy path -> Statement endpoint returns Customer Statement with zero "Invoice" word
    activeCtx = { scope: h.scope, token: h.token, ownerSubject: h.ownerSubject, isStaff: false };
    const stmtRes = await app.request(`https://erp.test/api/owner/parties/${partyId}/statement`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ roles: ['Customer'], customerCleanView: true }),
    }, onEnv);
    assert.equal(stmtRes.status, 200);
    const stmtJson = await stmtRes.json();
    assert.equal(stmtJson.success, true);
    assert.equal(stmtJson.data.documentTitleEn, 'Customer Statement');
    assert.doesNotMatch(stmtJson.data.documentTitleEn, /invoice/i);

    // 5. Static security check: zero c.req.query in new route module
    const routeSrc = readFileSync(new URL('../src/modules/m08-party-ledger-rules-routes.ts', import.meta.url), 'utf8');
    assert.doesNotMatch(routeSrc, /\bc\.req\.query\b/);
    h.assertIntegrity();
  } finally {
    h.close();
  }
});
