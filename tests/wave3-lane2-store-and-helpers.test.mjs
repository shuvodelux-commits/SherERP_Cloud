import test from 'node:test';
import assert from 'node:assert/strict';
import {
  FINANCE_TRANSACTION_SPECS,
  allocatePayeeBulkPayDue,
  sliceBulkPayDuePayments,
  hydrateFinanceLedgerRows,
  normalizePartyCombinedLedger,
  buildPartyStatementModel,
} from '../frontend/hisabiq-ui/src/utils/wave3WorkflowHelpers.ts';

test('W3-U01: normalizePartyCombinedLedger hydrates 7 roles with independent running balances, Show Cancelled toggle, and zero cross-role netting', () => {
  const raw = {
    partyId: 'PTY-000010',
    roleLedgers: {
      Customer: {
        openingBalancePaisa: 100000,
        entries: [
          { id: 'INV-1', date: '2027-01-01', ref: 'INV-1', details: 'Sale', debitPaisa: 50000, creditPaisa: 0, status: 'Active' },
          { id: 'INV-2', date: '2027-01-02', ref: 'INV-2', details: 'Voided Sale', debitPaisa: 25000, creditPaisa: 0, status: 'Cancelled' },
        ],
      },
      Payee: {
        openingBalancePaisa: 0,
        entries: [
          { id: 'EXP-1', date: '2027-01-01', ref: 'EXP-1', details: 'Rent Due', debitPaisa: 0, creditPaisa: 80000, status: 'Active' },
          { id: 'PAY-1', date: '2027-01-02', ref: 'SETT-1', details: 'Pay Due', debitPaisa: 30000, creditPaisa: 0, status: 'Active' },
        ],
      },
    },
  };

  const activeOnly = normalizePartyCombinedLedger(raw, { includeCancelled: false });
  assert.deepEqual(activeOnly.roles, ['Customer', 'Payee']);
  assert.equal(activeOnly.roleLedgers.Customer.entries.length, 1);
  assert.equal(activeOnly.roleLedgers.Customer.closingBalancePaisa, 150000);
  assert.equal(activeOnly.roleLedgers.Payee.closingBalancePaisa, -50000);
  assert.equal(activeOnly.timeline.length, 3);

  const withCancelled = normalizePartyCombinedLedger(raw, { includeCancelled: true });
  assert.equal(withCancelled.roleLedgers.Customer.entries.length, 2);
  assert.equal(withCancelled.roleLedgers.Customer.entries[1].isCancelled, true);
  assert.equal(withCancelled.roleLedgers.Customer.entries[1].debitPaisa, 0);
  assert.equal(withCancelled.roleLedgers.Customer.closingBalancePaisa, 150000);
});

test('W3-U02: hydrateFinanceLedgerRows parses 0046 multi-leg rows and legacy pre-0046 rows cleanly', () => {
  assert.equal(FINANCE_TRANSACTION_SPECS['Capital'].txType, 'Owner Investment');
  assert.equal(FINANCE_TRANSACTION_SPECS['Loan Taken'].txType, 'Loan Received');
  assert.equal(FINANCE_TRANSACTION_SPECS['Loan Given'].txType, 'Borrower Loan');

  const rows = hydrateFinanceLedgerRows([
    {
      finance_id: 'FIN-0001',
      tx_date: '2027-01-02',
      person_id: 'FINP-01',
      party_id: 'PTY-01',
      role_type: 'Owner',
      tx_type: 'Owner Investment',
      amount_paisa: 150000,
      payment_method: 'Bank',
      status: 'Active',
      payments: [
        { payment_id: 'FP-1', method: 'Cash', amount_paisa: 50000, status: 'Active' },
        { payment_id: 'FP-2', method: 'Bank', bank_account_id: 'BNK-01', amount_paisa: 100000, status: 'Active' },
      ],
    },
    {
      finance_id: 'FIN-0002',
      tx_date: '2026-12-20',
      person_id: 'FINP-02',
      role_type: 'Lender',
      tx_type: 'Loan Received',
      amount_paisa: 200000,
      payment_method: 'Cash',
      status: 'Active',
    },
  ]);

  assert.equal(rows.length, 2);
  assert.equal(rows[0].payments.length, 2);
  assert.equal(rows[0].uiLabel, 'Capital');
  assert.equal(rows[1].payments.length, 1);
  assert.equal(rows[1].payments[0].paymentId, 'FIN-0002-LEGACY');
  assert.equal(rows[1].payments[0].amountPaisa, 200000);
});

test('W3-U04: allocatePayeeBulkPayDue computes exact integer-paisa FIFO & manual overrides and deterministic payment slicing', () => {
  const vouchers = [
    { expenseId: 'EXP-003', date: '2027-01-03', sequence: 3, duePaisa: 300000 },
    { expenseId: 'EXP-001', date: '2027-01-01', sequence: 1, duePaisa: 200000 },
    { expenseId: 'EXP-002', date: '2027-01-02', sequence: 2, duePaisa: 400000 },
  ];

  const fifo = allocatePayeeBulkPayDue(vouchers, 500000);
  assert.equal(fifo.totalAllocatedPaisa, 500000);
  assert.equal(fifo.unallocatedPaisa, 0);
  assert.deepEqual(fifo.allocations, [
    { expenseId: 'EXP-001', allocatedPaisa: 200000, remainingDuePaisa: 0 },
    { expenseId: 'EXP-002', allocatedPaisa: 300000, remainingDuePaisa: 100000 },
  ]);

  const manual = allocatePayeeBulkPayDue(vouchers, 500000, [
    { expenseId: 'EXP-003', selected: true, amountPaisa: 250000 },
    { expenseId: 'EXP-001', selected: true, amountPaisa: 250000 },
  ]);
  assert.equal(manual.totalAllocatedPaisa, 450000);
  assert.equal(manual.unallocatedPaisa, 50000);
  assert.deepEqual(manual.allocations, [
    { expenseId: 'EXP-003', allocatedPaisa: 250000, remainingDuePaisa: 50000 },
    { expenseId: 'EXP-001', allocatedPaisa: 200000, remainingDuePaisa: 0 },
  ]);

  const slices = sliceBulkPayDuePayments(
    fifo.allocations,
    [
      { method: 'Cash', amountPaisa: 300000 },
      { method: 'bKash', bankAccountId: 'BNK-BKASH', amountPaisa: 200000 },
    ],
    'op-bulk-payee-001',
  );
  assert.equal(slices.length, 3);
  assert.equal(slices[0].operationId, 'op-bulk-payee-001');
  assert.equal(slices[1].operationId, null);
  assert.equal(slices[2].operationId, null);
  assert.equal(slices.reduce((s, l) => s + l.amountPaisa, 0), 500000);
});

test('W3-U06: buildPartyStatementModel computes pre-fromDate Opening Balance, Active-only period rows, and A4/Thermal EN & BN formatting', () => {
  const entries = [
    { id: 'E1', role: 'Customer', date: '2026-12-28', ref: 'INV-0', details: 'Prior', debitPaisa: 40000, creditPaisa: 0, runningBalancePaisa: 40000, status: 'Active', isCancelled: false },
    { id: 'E2', role: 'Customer', date: '2027-01-01', ref: 'INV-1', details: 'Sale', debitPaisa: 60000, creditPaisa: 0, runningBalancePaisa: 100000, status: 'Active', isCancelled: false },
    { id: 'E3', role: 'Customer', date: '2027-01-02', ref: 'INV-X', details: 'Cancelled', debitPaisa: 99999, creditPaisa: 0, runningBalancePaisa: 100000, status: 'Cancelled', isCancelled: true },
    { id: 'E4', role: 'Customer', date: '2027-01-02', ref: 'PAY-1', details: 'Receipt', debitPaisa: 0, creditPaisa: 25000, runningBalancePaisa: 75000, status: 'Active', isCancelled: false },
  ];

  const a4En = buildPartyStatementModel({
    shopName: 'SherERP Shop',
    partyName: 'Rahim',
    role: 'Customer',
    fromDate: '2027-01-01',
    toDate: '2027-01-02',
    openingBalancePaisa: 10000,
    entries,
    format: 'a4',
    language: 'en',
  });
  assert.equal(a4En.openingBalancePaisa, 50000);
  assert.equal(a4En.rows.length, 2);
  assert.equal(a4En.closingBalancePaisa, 85000);
  assert.equal(a4En.title, 'Party Statement (Customer)');

  const thermalBn = buildPartyStatementModel({
    shopName: 'SherERP Shop',
    partyName: 'রহিম',
    role: 'Customer',
    fromDate: '2027-01-01',
    toDate: '2027-01-02',
    openingBalancePaisa: 10000,
    entries,
    format: 'thermal58',
    language: 'bn',
  });
  assert.equal(thermalBn.title, 'পার্টি স্টেটমেন্ট (Customer)');
  assert.match(thermalBn.rows[0].compactThermalLine, /\+৳600\.00/);
  assert.match(thermalBn.rows[1].compactThermalLine, /-৳250\.00/);
});
