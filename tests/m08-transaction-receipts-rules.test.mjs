/**
 * SB-RECEIPT-02 — Unified Branded A4 / 80mm / 58mm Transaction Receipts,
 * Universal Receivable / Balance Reminders & Opt-In ADR-007 Multi-Role Summary.
 *
 * Covers Locked Rules: R01, R02, R03, R04, R05, R06, R07, R08
 * Spec: docs/super-board/findings/collect-2026-12-30-receipts-and-party-photos.md
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

const REPO_ROOT = process.cwd();
const RULES_PATH = join(REPO_ROOT, 'frontend/hisabiq-ui/src/utils/transactionReceiptRules.ts');

async function loadReceiptRules() {
  assert.equal(
    existsSync(RULES_PATH),
    true,
    'frontend/hisabiq-ui/src/utils/transactionReceiptRules.ts must exist for SB-RECEIPT-02',
  );
  return import('../frontend/hisabiq-ui/src/utils/transactionReceiptRules.ts');
}

// ===========================================================================
// T01 (R01, R02.1): POS Sales Invoice Customer Due Reminder
// ===========================================================================

test('SB-RECEIPT-02-T01 (R01, R02.1): POS Sale receipt appends Previous Due & Total Customer Receivable reminder for named Customer and skips walk-in sales', async () => {
  const rules = await loadReceiptRules();

  const baseSaleProps = {
    language: 'English + Bangla',
    invoice: 'INV-2026-0091',
    customer: 'Rahim Hardware',
    customerPhone: '01711000111',
    lines: [{ name: 'PVC Pipe', qty: '5 Pcs', price: 200, total: 1000 }],
    subtotal: 1000,
    discount: 0,
    rounding: 0,
    total: 1000,
    paid: 1000,
    due: 0,
    method: 'Cash',
    deliveryNoteLines: ['Note: Paid in full for today'],
  };

  // Even when today's bill is fully paid (due=0), prior customer due (৳3,500) must appear as a receivable reminder!
  const withReminder = rules.appendCustomerDueReminderToReceipt(baseSaleProps, {
    isWalkIn: false,
    previousDue: 3500,
    currentCustomerDue: 3500,
  });
  assert.ok(
    withReminder.deliveryNoteLines.some((l) => l.includes('Previous Due') && l.includes('৳3,500.00')),
    `Expected Previous Due line, got: ${withReminder.deliveryNoteLines.join(' | ')}`,
  );
  assert.ok(
    withReminder.deliveryNoteLines.some((l) => l.includes('Total Customer Receivable') && l.includes('৳3,500.00')),
    `Expected Total Customer Receivable line, got: ${withReminder.deliveryNoteLines.join(' | ')}`,
  );

  // Partial sale (invoice due ৳600 + prior due ৳1,400 => Total Receivable ৳2,000)
  const partialWithPrior = rules.appendCustomerDueReminderToReceipt(
    { ...baseSaleProps, paid: 400, due: 600 },
    { isWalkIn: false, previousDue: 1400 },
  );
  assert.ok(
    partialWithPrior.deliveryNoteLines.some((l) => l.includes('Total Customer Receivable') && l.includes('৳2,000.00')),
    'Must sum previousDue + invoice due into Total Customer Receivable',
  );

  // Anonymous walk-in cash sale must NOT append any account balance reminder
  const walkIn = rules.appendCustomerDueReminderToReceipt(
    { ...baseSaleProps, customer: 'Walk-in' },
    { isWalkIn: true, previousDue: 9999, currentCustomerDue: 9999 },
  );
  assert.equal(
    walkIn.deliveryNoteLines.some((l) => /Previous Due|Total Customer Receivable/i.test(l)),
    false,
    'Walk-in cash sales must never show a customer balance reminder',
  );
});

// ===========================================================================
// T02 (R02.2): Sales Return Slip Customer Due Reminder + hideDue + Formatted Split
// ===========================================================================

test('SB-RECEIPT-02-T02 (R02.2): buildSalesReturnReceiptProps sets Customer partyLabel, hideDue=true, formatted split lines & Current Customer Due reminder', async () => {
  const salesRules = await import('../frontend/hisabiq-ui/src/utils/salesWorkflowRules.ts');

  const retWithDue = salesRules.buildSalesReturnReceiptProps(
    {
      id: 'RET-000045',
      date: '30 Dec 2026',
      customer: 'Karim Traders',
      invoices: ['INV-2026-0080'],
      items: 'PVC Pipe 1 Inch × 2 Pcs',
      amount: 1200,
      settlement: 'Adjust due',
      refundMethod: 'Cash',
      refundAccount: 'Cash counter',
    },
    'English + Bangla',
    {
      customerPhone: '01812000333',
      dueReduced: 1200,
      excessRefund: 0,
      deliveryDeduction: 100,
      customerDue: 2800,
    },
  );

  assert.deepEqual(retWithDue.partyLabel, { en: 'Customer', bn: 'ক্রেতা' });
  assert.equal(retWithDue.hideDue, true, 'Settled Sales Return Slip must suppress misleading invoice Due row');
  assert.equal(retWithDue.customerPhone, '01812000333');
  assert.ok(
    retWithDue.deliveryNoteLines.some((l) => l.includes('৳1,200.00') && /Due Reduced/i.test(l)),
    'Sales Return Slip must show formatted Due Reduced line',
  );
  assert.ok(
    retWithDue.deliveryNoteLines.some((l) => l.includes('৳100.00') && /Delivery Deduction/i.test(l)),
    'Sales Return Slip must show formatted Delivery Deduction line',
  );
  assert.ok(
    retWithDue.deliveryNoteLines.some((l) => l.includes('Current Customer Due') && l.includes('৳2,800.00')),
    `Sales Return Slip must remind remaining Customer Due, got: ${retWithDue.deliveryNoteLines.join(' | ')}`,
  );

  // When customer has 0 due and ৳500 advance credit, show Customer Credit instead of Due
  const retWithCredit = salesRules.buildSalesReturnReceiptProps(
    {
      id: 'RET-000046',
      date: '30 Dec 2026',
      customer: 'Karim Traders',
      invoices: ['INV-2026-0081'],
      items: 'LED Bulb × 5 Pcs',
      amount: 500,
      settlement: 'Customer credit',
    },
    'English + Bangla',
    { customerDue: 0, customerCredit: 500 },
  );
  assert.equal(
    retWithCredit.deliveryNoteLines.some((l) => /Current Customer Due/i.test(l)),
    false,
  );
  assert.ok(
    retWithCredit.deliveryNoteLines.some((l) => l.includes('Current Customer Credit') && l.includes('৳500.00')),
  );
});

// ===========================================================================
// T03 (R02.3): Customer Payment Received Receipt
// ===========================================================================

test('SB-RECEIPT-02-T03 (R02.3): buildPartyPaymentReceiptProps builds Customer Payment Receipt with Previous Due, Settlement Discount & Remaining Due reminder', async () => {
  const rules = await loadReceiptRules();

  const props = rules.buildPartyPaymentReceiptProps({
    role: 'Customer',
    kind: 'payment',
    receiptId: 'PAY-C-0012',
    date: '30 Dec 2026',
    partyName: 'Rahim Hardware',
    partyPhone: '01711000111',
    amount: 3000,
    discount: 200,
    previousDue: 5000,
    remainingDue: 1800,
    method: 'bKash',
    account: 'bKash Merchant',
    note: 'Part payment via mobile banking',
  });

  assert.deepEqual(props.documentTitle, { en: 'Payment Receipt', bn: 'টাকা জমার রসিদ' });
  assert.deepEqual(props.partyLabel, { en: 'Customer', bn: 'ক্রেতা' });
  assert.equal(props.hideDue, true);
  assert.equal(props.total, 3000);
  assert.equal(props.paid, 3000);
  assert.ok(props.deliveryNoteLines.some((l) => l.includes('Previous Due') && l.includes('৳5,000.00')));
  assert.ok(props.deliveryNoteLines.some((l) => l.includes('Settlement Discount') && l.includes('৳200.00')));
  assert.ok(props.deliveryNoteLines.some((l) => l.includes('Remaining Customer Due') && l.includes('৳1,800.00')));
});

// ===========================================================================
// T04 (R02.4): Customer Advance Payment Received Receipt
// ===========================================================================

test('SB-RECEIPT-02-T04 (R02.4): buildPartyPaymentReceiptProps builds dedicated Customer Advance Payment Received Receipt with Applied-to-Due & Current Customer Credit', async () => {
  const rules = await loadReceiptRules();

  const props = rules.buildPartyPaymentReceiptProps({
    role: 'Customer',
    kind: 'advance',
    receiptId: 'ADV-C-0007',
    date: '30 Dec 2026',
    partyName: 'Natore Builders',
    partyPhone: '01755000999',
    amount: 10000,
    previousDue: 2500,
    appliedToDue: 2500,
    advanceAdded: 7500,
    remainingDue: 0,
    remainingCredit: 7500,
    method: 'Bank',
    account: 'DBBL Main',
    note: 'Advance booking for tiles order',
  });

  assert.deepEqual(props.documentTitle, {
    en: 'Customer Advance Receipt',
    bn: 'ক্রেতার অগ্রিম জমার রসিদ',
  });
  assert.deepEqual(props.partyLabel, { en: 'Customer', bn: 'ক্রেতা' });
  assert.equal(props.hideDue, true);
  assert.equal(props.total, 10000);
  assert.ok(props.deliveryNoteLines.some((l) => l.includes('Applied to Due') && l.includes('৳2,500.00')));
  assert.ok(props.deliveryNoteLines.some((l) => l.includes('Advance Received') && l.includes('৳7,500.00')));
  assert.ok(props.deliveryNoteLines.some((l) => l.includes('Current Customer Credit') && l.includes('৳7,500.00')));
});

// ===========================================================================
// T05 (R02.5): Customer Credit Refund Receipt
// ===========================================================================

test('SB-RECEIPT-02-T05 (R02.5): buildPartyCreditRefundReceiptProps builds Customer Credit Refund Receipt with Previous Credit, Refunded Amount & Remaining Credit', async () => {
  const rules = await loadReceiptRules();

  const props = rules.buildPartyCreditRefundReceiptProps({
    role: 'Customer',
    receiptId: 'CRF-0003',
    date: '30 Dec 2026',
    partyName: 'Natore Builders',
    partyPhone: '01755000999',
    amount: 3000,
    previousCredit: 7500,
    remainingCredit: 4500,
    method: 'Cash',
    account: 'Cash counter',
    reason: 'Cancelled extra tiles booking',
  });

  assert.deepEqual(props.documentTitle, {
    en: 'Customer Credit Refund Receipt',
    bn: 'ক্রেতার অগ্রিম ফেরত রসিদ',
  });
  assert.deepEqual(props.partyLabel, { en: 'Customer', bn: 'ক্রেতা' });
  assert.equal(props.hideDue, true);
  assert.equal(props.total, 3000);
  assert.ok(props.deliveryNoteLines.some((l) => l.includes('Previous Customer Credit') && l.includes('৳7,500.00')));
  assert.ok(props.deliveryNoteLines.some((l) => l.includes('Refunded Amount') && l.includes('৳3,000.00')));
  assert.ok(props.deliveryNoteLines.some((l) => l.includes('Remaining Customer Credit') && l.includes('৳4,500.00')));
  assert.ok(props.deliveryNoteLines.some((l) => l.includes('Cancelled extra tiles booking')));
});

// ===========================================================================
// T06 (R03): Supplier Payment, Supplier Advance & Supplier Advance Refund + Purchase Return Due Reminder
// ===========================================================================

test('SB-RECEIPT-02-T06 (R03): Supplier Payment, Advance, Advance Refund & Purchase Return Slip show Supplier Payable/Advance balance reminders', async () => {
  const rules = await loadReceiptRules();
  const purRules = await import('../frontend/hisabiq-ui/src/utils/purchaseWorkflowRules.ts');

  const supPay = rules.buildPartyPaymentReceiptProps({
    role: 'Supplier',
    kind: 'payment',
    receiptId: 'SPY-0041',
    date: '30 Dec 2026',
    partyName: 'Bismillah Steel House',
    amount: 8000,
    discount: 500,
    previousDue: 12000,
    remainingDue: 3500,
    method: 'Bank',
    account: 'Islami Bank',
  });
  assert.deepEqual(supPay.documentTitle, {
    en: 'Supplier Payment Voucher',
    bn: 'সরবরাহকারী পরিশোধ রসিদ',
  });
  assert.deepEqual(supPay.partyLabel, { en: 'Supplier', bn: 'সরবরাহকারী' });
  assert.equal(supPay.hideDue, true);
  assert.ok(supPay.deliveryNoteLines.some((l) => l.includes('Current Supplier Payable') && l.includes('৳3,500.00')));

  const supAdv = rules.buildPartyPaymentReceiptProps({
    role: 'Supplier',
    kind: 'advance',
    receiptId: 'SADV-0011',
    date: '30 Dec 2026',
    partyName: 'Bismillah Steel House',
    amount: 5000,
    remainingCredit: 5000,
    method: 'Cash',
  });
  assert.deepEqual(supAdv.documentTitle, {
    en: 'Supplier Advance Voucher',
    bn: 'সরবরাহকারী অগ্রিম প্রদান',
  });
  assert.ok(supAdv.deliveryNoteLines.some((l) => l.includes('Current Supplier Advance') && l.includes('৳5,000.00')));

  const supRefund = rules.buildPartyCreditRefundReceiptProps({
    role: 'Supplier',
    receiptId: 'SRF-0002',
    date: '30 Dec 2026',
    partyName: 'Bismillah Steel House',
    amount: 2000,
    previousCredit: 5000,
    remainingCredit: 3000,
    method: 'Cash',
  });
  assert.deepEqual(supRefund.documentTitle, {
    en: 'Supplier Advance Refund',
    bn: 'সরবরাহকারী অগ্রিম ফেরত',
  });
  assert.ok(supRefund.deliveryNoteLines.some((l) => l.includes('Remaining Supplier Advance') && l.includes('৳3,000.00')));

  // Purchase Return Slip with remaining Supplier Payable reminder
  const purRet = purRules.buildPurchaseReturnReceiptProps({
    returnId: 'PR-000099',
    purchaseRef: 'PUR-V2-000101',
    date: '30 Dec 2026',
    supplier: 'Bismillah Steel House',
    items: 'PVC Pipe × 2 Pcs',
    amount: 900,
    dueReduction: 900,
    proratedLandedCostReversal: 120,
    currentSupplierPayable: 1600,
    method: 'Supplier credit',
  });
  assert.ok(
    purRet.deliveryNoteLines.some((l) => l.includes('Current Supplier Payable') && l.includes('৳1,600.00')),
    'Purchase Return Slip must show Current Supplier Payable reminder when provided',
  );
});

// ===========================================================================
// T07 (R04): Borrower Transaction Receipt (Loan Given vs Repayment Received)
// ===========================================================================

test('SB-RECEIPT-02-T07 (R04): buildFinanceTransactionReceiptProps builds Borrower Loan Given & Repayment receipts with Current Borrower Receivable reminder', async () => {
  const rules = await loadReceiptRules();

  const loanGiven = rules.buildFinanceTransactionReceiptProps({
    role: 'Borrower',
    txType: 'Borrower Debit',
    receiptId: 'FIN-B-0010',
    date: '30 Dec 2026',
    partyName: 'Jamal Uddin',
    partyPhone: '01799000111',
    amount: 15000,
    previousBalance: 5000,
    currentBalance: 20000,
    method: 'Cash',
    account: 'Cash counter',
    note: 'Short-term personal loan',
  });
  assert.deepEqual(loanGiven.documentTitle, {
    en: 'Borrower Loan Receipt',
    bn: 'ঋণগ্রহীতা লেনদেন রসিদ',
  });
  assert.deepEqual(loanGiven.partyLabel, { en: 'Borrower', bn: 'ঋণগ্রহীতা' });
  assert.equal(loanGiven.hideDue, true);
  assert.ok(loanGiven.lines[0].name.includes('Loan Given'));
  assert.ok(loanGiven.deliveryNoteLines.some((l) => l.includes('Previous Receivable') && l.includes('৳5,000.00')));
  assert.ok(loanGiven.deliveryNoteLines.some((l) => l.includes('Current Borrower Receivable') && l.includes('৳20,000.00')));

  const repaid = rules.buildFinanceTransactionReceiptProps({
    role: 'Borrower',
    txType: 'Borrower Credit',
    receiptId: 'FIN-B-0011',
    date: '30 Dec 2026',
    partyName: 'Jamal Uddin',
    amount: 8000,
    previousBalance: 20000,
    currentBalance: 12000,
    method: 'bKash',
    account: 'bKash Personal',
  });
  assert.ok(repaid.lines[0].name.includes('Loan Repayment Received'));
  assert.ok(repaid.deliveryNoteLines.some((l) => l.includes('Current Borrower Receivable') && l.includes('৳12,000.00')));
});

// ===========================================================================
// T08 (R05): Lender Transaction Receipt (Loan Taken vs Repaid)
// ===========================================================================

test('SB-RECEIPT-02-T08 (R05): buildFinanceTransactionReceiptProps builds Lender Loan Received & Repaid receipts with Current Lender Payable reminder', async () => {
  const rules = await loadReceiptRules();

  const loanTaken = rules.buildFinanceTransactionReceiptProps({
    role: 'Lender',
    txType: 'Lender Credit',
    receiptId: 'FIN-L-0005',
    date: '30 Dec 2026',
    partyName: 'Haji Abdul Karim',
    amount: 50000,
    previousBalance: 10000,
    currentBalance: 60000,
    method: 'Bank',
    account: 'City Bank',
  });
  assert.deepEqual(loanTaken.documentTitle, {
    en: 'Lender Loan Receipt',
    bn: 'ঋণদাতা লেনদেন রসিদ',
  });
  assert.deepEqual(loanTaken.partyLabel, { en: 'Lender', bn: 'ঋণদাতা' });
  assert.equal(loanTaken.hideDue, true);
  assert.ok(loanTaken.lines[0].name.includes('Loan Received'));
  assert.ok(loanTaken.deliveryNoteLines.some((l) => l.includes('Current Lender Payable') && l.includes('৳60,000.00')));

  const loanRepaid = rules.buildFinanceTransactionReceiptProps({
    role: 'Lender',
    txType: 'Lender Debit',
    receiptId: 'FIN-L-0006',
    date: '30 Dec 2026',
    partyName: 'Haji Abdul Karim',
    amount: 20000,
    previousBalance: 60000,
    currentBalance: 40000,
    method: 'Bank',
  });
  assert.ok(loanRepaid.lines[0].name.includes('Loan Repaid'));
  assert.ok(loanRepaid.deliveryNoteLines.some((l) => l.includes('Current Lender Payable') && l.includes('৳40,000.00')));
});

// ===========================================================================
// T09 (R06): Payee / Expense Voucher, Owner Capital/Drawing & Vendor Receipts
// ===========================================================================

test('SB-RECEIPT-02-T09 (R06): Expense/Payee Voucher, Owner Capital/Drawing & Vendor Transaction receipts render exact role balances without netting', async () => {
  const rules = await loadReceiptRules();

  const exp = rules.buildExpenseVoucherReceiptProps({
    voucherId: 'EXP-0088',
    date: '30 Dec 2026',
    payeeName: 'Rahim Transport',
    payeePhone: '01733000444',
    category: 'Delivery & Van',
    description: 'Monthly delivery van contract',
    amount: 4500,
    method: 'Cash',
    account: 'Cash counter',
    payeePayable: 1500,
  });
  assert.deepEqual(exp.documentTitle, { en: 'Expense Voucher', bn: 'খরচের ভাউচার' });
  assert.deepEqual(exp.partyLabel, { en: 'Payee', bn: 'প্রাপক' });
  assert.equal(exp.hideDue, true);
  assert.ok(exp.deliveryNoteLines.some((l) => l.includes('Current Payee Payable') && l.includes('৳1,500.00')));

  const ownerCap = rules.buildFinanceTransactionReceiptProps({
    role: 'Owner',
    txType: 'Owner Credit',
    receiptId: 'FIN-O-0001',
    date: '30 Dec 2026',
    partyName: 'Shoaib Hossain',
    amount: 100000,
    currentBalance: 250000,
    method: 'Bank',
  });
  assert.deepEqual(ownerCap.partyLabel, { en: 'Owner', bn: 'মালিক' });
  assert.ok(ownerCap.deliveryNoteLines.some((l) => l.includes('Current Owner Capital') && l.includes('৳250,000.00')));

  const vendor = rules.buildVendorTransactionReceiptProps({
    receiptId: 'VND-0014',
    date: '30 Dec 2026',
    vendorName: 'Natore Ceramic Depot',
    txLabel: 'Vendor Settlement',
    amount: 6000,
    method: 'Cash',
    vendorPayable: 4000,
    vendorReceivable: 1200,
  });
  assert.deepEqual(vendor.partyLabel, { en: 'Vendor', bn: 'ভেন্ডর' });
  assert.equal(vendor.hideDue, true);
  assert.ok(vendor.deliveryNoteLines.some((l) => l.includes('Vendor Payable (Taken)') && l.includes('৳4,000.00')));
  assert.ok(vendor.deliveryNoteLines.some((l) => l.includes('Vendor Receivable (Given)') && l.includes('৳1,200.00')));
});

// ===========================================================================
// T10 (R07): Opt-In Multi-Role Balance Summary (ADR-007 Compliant — Zero Auto-Netting)
// ===========================================================================

test('SB-RECEIPT-02-T10 (R07): Opt-in Multi-Role Balance Summary defaults OFF, prints independent gross role balances & separate Receivable/Payable totals when ON, and never auto-nets', async () => {
  const rules = await loadReceiptRules();

  assert.equal(rules.SHOW_MULTI_ROLE_BALANCE_SETTING_KEY, 'Show Multi-Role Balance On Receipts');

  const multiRoleBalances = [
    { role: 'Customer', receivable: 5000, payable: 0 },
    { role: 'Borrower', receivable: 10000, payable: 0 },
    { role: 'Supplier', receivable: 0, payable: 3000 },
    { role: 'Lender', receivable: 0, payable: 4000 },
  ];

  // Default OFF: zero multi-role lines emitted
  const offLines = rules.formatMultiRoleBalanceLines(multiRoleBalances, false);
  assert.deepEqual(offLines, []);

  // Opt-in ON: emits independent gross lines + separate Total Receivable (৳15,000.00) & Total Payable (৳7,000.00)
  const onLines = rules.formatMultiRoleBalanceLines(multiRoleBalances, true);
  assert.ok(onLines.some((l) => l.includes('All Role Balances')));
  assert.ok(onLines.some((l) => l.includes('Customer Receivable') && l.includes('৳5,000.00')));
  assert.ok(onLines.some((l) => l.includes('Borrower Receivable') && l.includes('৳10,000.00')));
  assert.ok(onLines.some((l) => l.includes('Supplier Payable') && l.includes('৳3,000.00')));
  assert.ok(onLines.some((l) => l.includes('Lender Payable') && l.includes('৳4,000.00')));
  assert.ok(onLines.some((l) => l.includes('Total Receivable') && l.includes('৳15,000.00')));
  assert.ok(onLines.some((l) => l.includes('Total Payable') && l.includes('৳7,000.00')));

  // ADR-007 Hard Rule: MUST NEVER auto-net 15,000 - 7,000 = 8,000!
  assert.equal(
    onLines.some((l) => l.includes('8,000') || /net due|net balance/i.test(l)),
    false,
    'Multi-Role Balance Summary must NEVER auto-net receivables and payables per ADR-007',
  );

  // Wired directly into a Customer Payment Receipt when showMultiRoleBalance=true
  const receiptWithMulti = rules.buildPartyPaymentReceiptProps({
    role: 'Customer',
    kind: 'payment',
    receiptId: 'PAY-C-0099',
    date: '30 Dec 2026',
    partyName: 'Multi-Role Partner',
    amount: 2000,
    previousDue: 7000,
    remainingDue: 5000,
    method: 'Cash',
    showMultiRoleBalance: true,
    multiRoleBalances,
  });
  assert.ok(
    receiptWithMulti.deliveryNoteLines.some((l) => l.includes('Total Receivable') && l.includes('৳15,000.00')),
    'Multi-role summary must attach cleanly to receipt deliveryNoteLines when opted in',
  );
});


// ===========================================================================
// T11 (SB-RECEIPT-02b UI Wiring & Settings Parity): Default-OFF Multi-Role
// Setting, POS/Sales/Parties/Finance/Expenses Branded A4/80mm/58mm Wiring
// ===========================================================================

test('SB-RECEIPT-02-T11 (R01–R08): showMultiRoleBalanceOnReceipts defaults OFF and POS, Sales, Parties, Finance & Expenses wire branded A4/80mm/58mm printReceipt', async () => {
  const { readFileSync } = await import('node:fs');
  const { defaults } = await import('../frontend/hisabiq-ui/src/settings/model.ts');

  const d = defaults();
  assert.equal(
    d.sections.invoices.showMultiRoleBalanceOnReceipts,
    false,
    'showMultiRoleBalanceOnReceipts must default to false',
  );

  const UI = join(REPO_ROOT, 'frontend/hisabiq-ui/src');
  assert.ok(readFileSync(join(UI, 'settings/fields.ts'), 'utf8').includes('"showMultiRoleBalanceOnReceipts"'));
  assert.ok(readFileSync(join(UI, 'settings/TenantSettingsProvider.tsx'), 'utf8').includes('showMultiRoleBalanceOnReceipts'));
  assert.ok(readFileSync(join(UI, 'integration/shererp-live-store.ts'), 'utf8').includes('Show Multi-Role Balance On Receipts'));

  const posSrc = readFileSync(join(UI, 'pages/Pos.tsx'), 'utf8');
  assert.ok(posSrc.includes('appendCustomerDueReminderToReceipt'), 'Pos.tsx must append Customer Due reminder');

  const salesSrc = readFileSync(join(UI, 'pages/Sales.tsx'), 'utf8');
  assert.ok(salesSrc.includes('appendCustomerDueReminderToReceipt'), 'Sales.tsx must append Customer Due reminder on invoices');
  assert.ok(salesSrc.includes('data-print-sales-return-80mm') && salesSrc.includes('data-print-sales-return-58mm'), 'Sales.tsx Return History must expose 80mm/58mm buttons');

  const partyRespSrc = readFileSync(join(UI, 'components/parties/PartyDetailResponsive.tsx'), 'utf8');
  assert.ok(partyRespSrc.includes('PartyTransactionReceiptBar'), 'PartyDetailResponsive must render post-transaction receipt bar');
  assert.ok(partyRespSrc.includes('buildPartyCreditRefundReceiptProps'), 'PartyDetailResponsive must support Customer/Supplier Credit Refund receipts');
  assert.ok(partyRespSrc.includes('buildFinanceTransactionReceiptProps'), 'PartyDetailResponsive must support Borrower/Lender/Owner finance receipts');
  assert.ok(partyRespSrc.includes('onPrint={printLedgerRow}'), 'PartyDetailResponsive must pass onPrint to PartySourceQuickPreview');

  const partyDeskSrc = readFileSync(join(UI, 'components/parties/PartyDetail.tsx'), 'utf8');
  assert.ok(partyDeskSrc.includes('PartyTransactionReceiptBar'), 'PartyDetail must render post-transaction receipt bar');
  assert.ok(partyDeskSrc.includes('onPrint={printLedgerRow}'), 'PartyDetail must pass onPrint to PartySourceQuickPreview');

  const finSrc = readFileSync(join(UI, 'components/finance/FinanceRecordDialogs.tsx'), 'utf8');
  assert.ok(finSrc.includes('buildFinanceTransactionReceiptProps'), 'FinanceTransactionActionDialog must use branded finance receipt builder');
  assert.ok(finSrc.includes('data-finance-tx-print="80 mm"') && finSrc.includes('data-finance-tx-print="58 mm"'));

  const billDialogSrc = readFileSync(join(UI, 'components/purchases/BillDetailDialog.tsx'), 'utf8');
  assert.ok(billDialogSrc.includes('buildExpenseVoucherReceiptProps'), 'BillDetailDialog must build Expense Voucher receipts when billKind === expense');
  const expSrc = readFileSync(join(UI, 'pages/Expenses.tsx'), 'utf8');
  assert.ok(expSrc.includes("billKind: 'expense'"), 'Expenses.tsx must set billKind: expense on BillDetail');
});
