import test from 'node:test';
import assert from 'node:assert/strict';

const {
  FINANCE_TRANSACTION_SPECS,
  resolveCanonicalFinanceTxSpec,
  isHistoricalOpeningFinanceType,
  normalizePartyCombinedLedgerResponse,
  normalizeFinanceLedgerEntries,
  allocatePayeeBulkPayDue,
  slicePayeeBulkPaymentsDeterministically,
  buildPartyStatementModel,
  formatPartyStatementThermalLines,
  resolveAutoSelectedOwner,
} = await import('../frontend/hisabiq-ui/src/utils/wave3WorkflowHelpers.ts');

test('W3-U01: normalizePartyCombinedLedgerResponse hydrates 7 ADR-007 roles with independent running balances, zero cross-role netting, and Show Cancelled toggle', () => {
  const payload = {
    partyId: 'PTY-000010',
    displayName: 'Rahim Traders',
    roleLedgers: {
      Customer: {
        openingBalancePaisa: 100000,
        entries: [
          { id: 'INV-1', date: '2027-01-01', reference: 'INV-1', type: 'Sale', debitPaisa: 50000, creditPaisa: 0, status: 'Active' },
          { id: 'INV-VOID', date: '2027-01-01', reference: 'INV-VOID', type: 'Sale', debitPaisa: 99900, creditPaisa: 0, status: 'Cancelled' },
          { id: 'PAY-1', date: '2027-01-02', reference: 'PAY-1', type: 'Payment', debitPaisa: 0, creditPaisa: 30000, status: 'Active' },
        ],
      },
      Payee: {
        openingBalancePaisa: 0,
        entries: [
          { id: 'EXP-1', date: '2027-01-01', reference: 'EXP-1', type: 'Due Expense', debitPaisa: 0, creditPaisa: 80000, status: 'Active', expenseId: 'EXP-1' },
          { id: 'PD-1', date: '2027-01-02', reference: 'SET-1', type: 'Pay Due', debitPaisa: 50000, creditPaisa: 0, status: 'Active', settlementId: 'SET-1', paymentId: 'EPAY-1', expenseId: 'EXP-1' },
        ],
      },
    },
  };

  const activeOnly = normalizePartyCombinedLedgerResponse(payload, { includeCancelled: false });
  assert.deepEqual(activeOnly.activeRoles, ['Customer', 'Payee']);
  assert.equal(activeOnly.roleLedgers.Customer?.entries.length, 2);
  assert.equal(activeOnly.roleLedgers.Customer?.closingBalancePaisa, 120000);
  assert.equal(activeOnly.roleLedgers.Payee?.closingBalancePaisa, -30000);
  assert.equal(activeOnly.allActivityTimeline.length, 4);

  const withCancelled = normalizePartyCombinedLedgerResponse(payload, { includeCancelled: true });
  assert.equal(withCancelled.roleLedgers.Customer?.entries.length, 3);
  const cancelledRow = withCancelled.roleLedgers.Customer?.entries.find((e) => e.id === 'INV-VOID');
  assert.equal(cancelledRow?.isCancelled, true);
  assert.equal(cancelledRow?.deltaPaisa, 0);
  assert.equal(withCancelled.roleLedgers.Customer?.closingBalancePaisa, 120000);
});

test('W3-U01b (regression): same-day entries preserve createdAtMs / sequence / stable input order instead of alphabetical ID inversion (EXP-001 before EPAY-001)', () => {
  // 1. No sequence/createdAtMs -> stable input order keeps EXP-001 before EPAY-001 even though 'EPAY-001' < 'EXP-001'
  const stableRes = normalizePartyCombinedLedgerResponse({
    partyId: 'PTY-000011',
    displayName: 'Same Day Payee',
    roleLedgers: {
      Payee: {
        openingBalancePaisa: 0,
        entries: [
          { id: 'EXP-001', date: '2027-01-02', reference: 'EXP-001', type: 'Due Expense', debitPaisa: 0, creditPaisa: 80000, status: 'Active' },
          { id: 'EPAY-001', date: '2027-01-02', reference: 'EPAY-001', type: 'Pay Due', debitPaisa: 50000, creditPaisa: 0, status: 'Active' },
        ],
      },
    },
  });
  const stableRows = stableRes.roleLedgers.Payee?.entries ?? [];
  assert.deepEqual(
    stableRows.map((r) => r.id),
    ['EXP-001', 'EPAY-001'],
  );
  assert.deepEqual(
    stableRows.map((r) => r.runningBalancePaisa),
    [-80000, -30000],
  );
  assert.deepEqual(
    stableRes.allActivityTimeline.map((r) => r.id),
    ['EXP-001', 'EPAY-001'],
  );

  // 2. Explicit sequence orders same-day rows regardless of input order
  const seqRes = normalizePartyCombinedLedgerResponse({
    partyId: 'PTY-000012',
    displayName: 'Sequenced Payee',
    roleLedgers: {
      Payee: {
        openingBalancePaisa: 0,
        entries: [
          { id: 'EPAY-001', date: '2027-01-02', sequence: 2, reference: 'EPAY-001', type: 'Pay Due', debitPaisa: 50000, creditPaisa: 0, status: 'Active' },
          { id: 'EXP-001', date: '2027-01-02', sequence: 1, reference: 'EXP-001', type: 'Due Expense', debitPaisa: 0, creditPaisa: 80000, status: 'Active' },
        ],
      },
    },
  });
  assert.deepEqual(
    seqRes.roleLedgers.Payee?.entries.map((r) => r.id),
    ['EXP-001', 'EPAY-001'],
  );

  // 3. Cross-table createdAtMs takes precedence over table-local sequence on the same day
  const tsRes = normalizePartyCombinedLedgerResponse({
    partyId: 'PTY-000013',
    displayName: 'Timestamped Payee',
    roleLedgers: {
      Payee: {
        openingBalancePaisa: 0,
        entries: [
          { id: 'EPAY-001', date: '2027-01-02', sequence: 1, created_at_ms: 1798848002000, reference: 'EPAY-001', type: 'Pay Due', debitPaisa: 50000, creditPaisa: 0, status: 'Active' },
          { id: 'EXP-001', date: '2027-01-02', sequence: 9, created_at_ms: 1798848001000, reference: 'EXP-001', type: 'Due Expense', debitPaisa: 0, creditPaisa: 80000, status: 'Active' },
        ],
      },
    },
  });
  assert.deepEqual(
    tsRes.roleLedgers.Payee?.entries.map((r) => r.id),
    ['EXP-001', 'EPAY-001'],
  );

  // 4. buildPartyStatementModel preserves same-day chronological running balances
  const stmt = buildPartyStatementModel({
    shopName: 'HisabIQ Demo Shop',
    partyId: 'PTY-000013',
    partyName: 'Timestamped Payee',
    role: 'Payee',
    language: 'en',
    fromDate: '2027-01-02',
    toDate: '2027-01-02',
    openingBalanceBeforeAllPaisa: 0,
    entries: tsRes.roleLedgers.Payee?.entries ?? [],
  });
  assert.deepEqual(
    stmt.rows.map((r) => ({ id: r.id, running: r.runningBalancePaisa })),
    [
      { id: 'EXP-001', running: -80000 },
      { id: 'EPAY-001', running: -30000 },
    ],
  );
});

test('W3-U02 (helper): normalizeFinanceLedgerEntries parses 0046 multi-leg rows, pre-0046 legacy fallback, UI FinanceTransactionType aliases & single-Owner auto-select', () => {
  assert.equal(FINANCE_TRANSACTION_SPECS.length, 9);
  assert.equal(resolveCanonicalFinanceTxSpec('Capital')?.canonicalType, 'Owner Investment');
  assert.equal(resolveCanonicalFinanceTxSpec('Owner Drawing')?.canonicalType, 'Owner Withdrawal');
  assert.equal(resolveCanonicalFinanceTxSpec('Loan Taken')?.canonicalType, 'Loan Received');
  assert.equal(resolveCanonicalFinanceTxSpec('Loan Given')?.canonicalType, 'Borrower Loan');
  // Existing UI FinanceTransactionType aliases
  assert.equal(resolveCanonicalFinanceTxSpec('Owner Credit')?.canonicalType, 'Owner Investment');
  assert.equal(resolveCanonicalFinanceTxSpec('Owner Debit')?.canonicalType, 'Owner Withdrawal');
  assert.equal(resolveCanonicalFinanceTxSpec('Lender Credit')?.canonicalType, 'Loan Received');
  assert.equal(resolveCanonicalFinanceTxSpec('Lender Debit')?.canonicalType, 'Loan Repayment');
  assert.equal(resolveCanonicalFinanceTxSpec('Borrower Debit')?.canonicalType, 'Borrower Loan');
  assert.equal(resolveCanonicalFinanceTxSpec('Borrower Credit')?.canonicalType, 'Borrower Repayment');
  assert.equal(isHistoricalOpeningFinanceType('Opening Owner Capital'), true);
  assert.equal(isHistoricalOpeningFinanceType('Owner Investment'), false);

  const entries = normalizeFinanceLedgerEntries({
    entries: [
      {
        finance_id: 'FIN-000101',
        tx_date: '2027-01-02',
        person_id: 'FINP-001',
        role_type: 'Owner',
        tx_type: 'Owner Investment',
        amount_paisa: 1500000,
        payment_method: 'Bank',
        payments: [
          { payment_id: 'FPAY-1', method: 'Cash', bank_account_id: '', amount_paisa: 500000, status: 'Active' },
          { payment_id: 'FPAY-2', method: 'Bank', bank_account_id: 'BNK-001', amount_paisa: 1000000, status: 'Active' },
        ],
        status: 'Active',
      },
      {
        finance_id: 'FIN-LEGACY-01',
        tx_date: '2026-12-20',
        person_id: 'FINP-002',
        role_type: 'Lender',
        tx_type: 'Loan Received',
        amount_paisa: 500000,
        payment_method: 'Bank',
        bank_account_id: 'BNK-001',
        status: 'Active',
      },
    ],
  });

  assert.equal(entries.length, 2);
  assert.equal(entries[0]?.payments.length, 2);
  assert.equal(entries[1]?.payments.length, 1);
  assert.equal(entries[1]?.payments[0]?.bankAccountId, 'BNK-001');

  assert.equal(resolveAutoSelectedOwner([{ id: 'FINP-1', name: 'Owner A', status: 'Active' }])?.id, 'FINP-1');
  assert.equal(
    resolveAutoSelectedOwner([
      { id: 'FINP-1', name: 'Partner A', status: 'Active' },
      { id: 'FINP-2', name: 'Partner B', status: 'Active' },
    ]),
    null,
  );
});

test('W3-U04: allocatePayeeBulkPayDue & slicePayeeBulkPaymentsDeterministically enforce exact FIFO, manual override, leg #0-only operationId, and RangeError on payment/allocation mismatch', () => {
  const vouchers = [
    { expenseId: 'EXP-003', date: '2027-01-03', duePaisa: 300000 },
    { expenseId: 'EXP-001', date: '2027-01-01', duePaisa: 200000 },
    { expenseId: 'EXP-002', date: '2027-01-02', duePaisa: 400000 },
  ];

  // Default FIFO: ৳5,000 -> EXP-001 (৳2,000) + EXP-002 (৳3,000)
  const fifo = allocatePayeeBulkPayDue(vouchers, 500000);
  assert.equal(fifo.mode, 'fifo');
  assert.equal(fifo.totalAllocatedPaisa, 500000);
  assert.equal(fifo.unallocatedPaisa, 0);
  assert.deepEqual(fifo.allocations, [
    { expenseId: 'EXP-001', allocatedPaisa: 200000, remainingDuePaisa: 0 },
    { expenseId: 'EXP-002', allocatedPaisa: 300000, remainingDuePaisa: 100000 },
  ]);

  // Manual override: pay EXP-003 ৳3,000 + EXP-001 ৳1,000 (clamped to due)
  const manual = allocatePayeeBulkPayDue(vouchers, 400000, { 'EXP-003': 350000, 'EXP-001': 100000 });
  assert.equal(manual.mode, 'manual');
  assert.equal(manual.totalAllocatedPaisa, 400000);
  assert.deepEqual(manual.allocations, [
    { expenseId: 'EXP-001', allocatedPaisa: 100000, remainingDuePaisa: 100000 },
    { expenseId: 'EXP-003', allocatedPaisa: 300000, remainingDuePaisa: 0 },
  ]);

  // Deterministic leg slicing: Cash ৳1,500 + bKash ৳3,500 across EXP-001 (৳2,000) & EXP-002 (৳3,000)
  const legs = slicePayeeBulkPaymentsDeterministically(
    fifo.allocations,
    [
      { method: 'Cash', amountPaisa: 150000 },
      { method: 'bKash', bankAccountId: 'BNK-MFS-1', amountPaisa: 350000 },
    ],
    'op-bulk-payee-001',
  );
  assert.equal(legs.length, 3);
  assert.equal(legs[0]?.operationId, 'op-bulk-payee-001');
  assert.equal(legs[1]?.operationId, null);
  assert.equal(legs[2]?.operationId, null);
  assert.equal(
    legs.reduce((sum, l) => sum + l.amountPaisa, 0),
    500000,
  );

  // Strict mismatch guard: underpaid or overpaid payment total MUST throw RangeError (never silently truncate)
  assert.throws(
    () =>
      slicePayeeBulkPaymentsDeterministically(
        fifo.allocations,
        [{ method: 'Cash', amountPaisa: 400000 }],
        'op-mismatch-under',
      ),
    RangeError,
  );
  assert.throws(
    () =>
      slicePayeeBulkPaymentsDeterministically(
        fifo.allocations,
        [{ method: 'Cash', amountPaisa: 600000 }],
        'op-mismatch-over',
      ),
    RangeError,
  );
  assert.throws(
    () =>
      slicePayeeBulkPaymentsDeterministically(
        fifo.allocations,
        [
          { method: 'Cash', amountPaisa: -100 },
          { method: 'Bank', bankAccountId: 'BNK-1', amountPaisa: 500100 },
        ],
        'op-negative',
      ),
    RangeError,
  );
});

test('W3-U06: buildPartyStatementModel & formatPartyStatementThermalLines compute exact Opening/Closing balances, exclude cancelled rows, and format EN/BN thermal lines', () => {
  const normalized = normalizePartyCombinedLedgerResponse(
    {
      partyId: 'PTY-000020',
      displayName: 'Karim Enterprise',
      roleLedgers: {
        Customer: {
          openingBalancePaisa: 50000,
          entries: [
            { id: 'INV-OLD', date: '2026-12-28', reference: 'INV-OLD', type: 'Sale', debitPaisa: 100000, creditPaisa: 0, status: 'Active' },
            { id: 'INV-CUR', date: '2027-01-02', reference: 'INV-CUR', type: 'Sale', debitPaisa: 75000, creditPaisa: 0, status: 'Active' },
            { id: 'INV-CAN', date: '2027-01-02', reference: 'INV-CAN', type: 'Sale', debitPaisa: 90000, creditPaisa: 0, status: 'Cancelled' },
            { id: 'PAY-CUR', date: '2027-01-02', reference: 'PAY-CUR', type: 'Payment', debitPaisa: 0, creditPaisa: 25000, status: 'Active' },
          ],
        },
      },
    },
    { includeCancelled: true },
  );

  const stmt = buildPartyStatementModel({
    shopName: 'HisabIQ Demo Shop',
    partyId: 'PTY-000020',
    partyName: 'Karim Enterprise',
    role: 'Customer',
    language: 'bn',
    fromDate: '2027-01-01',
    toDate: '2027-01-02',
    openingBalanceBeforeAllPaisa: 50000,
    entries: normalized.roleLedgers.Customer?.entries ?? [],
  });

  // Opening = 50,000 + 100,000 (pre-fromDate) = 150,000; Period = +75,000 - 25,000; Closing = 200,000; Cancelled excluded
  assert.equal(stmt.openingBalancePaisa, 150000);
  assert.equal(stmt.periodDebitPaisa, 75000);
  assert.equal(stmt.periodCreditPaisa, 25000);
  assert.equal(stmt.closingBalancePaisa, 200000);
  assert.equal(stmt.rows.length, 2);

  const thermalBn = formatPartyStatementThermalLines(stmt, '58mm');
  assert.ok(thermalBn.some((line) => line.includes('প্রারম্ভিক জের: ৳1500')));
  assert.ok(thermalBn.some((line) => line.includes('সমাপনী জের: ৳2000')));
  assert.ok(thermalBn.some((line) => line.includes('INV-CUR')));
  assert.equal(thermalBn.some((line) => line.includes('INV-CAN')), false);
});
