/**
 * Wave 2 · Stage B · Lane 4 (`W2-U13`..`W2-U18`):
 * Strict RED -> GREEN unit & component contract suite for Secondary Workflows UI:
 * - `W2-U13`: `Finance.tsx` MFS transfer fee auto-prefill (`computeDefaultMfsFee`),
 *   Staff `backdateDays` guardrail hint (`evaluateStaffBackdateGuard`), and
 *   `ChequeEarlyClearConfirmDialog` (`EARLY_CHEQUE_CLEAR_CONFIRM_REQUIRED` -> `confirmEarlyClear: true`).
 * - `W2-U14`: `Pos.tsx` `requireCustomerForDue` enforcement when due > 0 (allowing full-paid walk-in)
 *   and forwarding `requireCustomerForDue` on live checkout payload.
 * - `W2-U15`: `Pos.tsx` explicit confirmation prompts for `NON_CASH_OVERPAYMENT_CONFIRM_REQUIRED`
 *   (Keep as Advance vs Confirm Cash Change) and `CLOSED_SESSION_EDIT_REASON_REQUIRED` (mandatory reason).
 * - `W2-U16`: `Parties.tsx` explicit human confirmation for `PARTY_DUPLICATE_PHONE_EXISTS`
 *   (`confirmAttachToPartyId`, zero silent auto-merge) + `PartyBalanceCard.tsx` deduplicating
 *   Bangla subtitle under `"ক্রেতার কাছে পাওনা"`.
 * - `W2-U17`: `Sales.tsx` & `Purchases.tsx` wiring multi-leg `FinancePaymentSplitEditor` onto
 *   Sales Return refunds, Customer Credit refunds, and Purchase Return receipts, plus dynamic
 *   KPI period label in `Sales.tsx` (zero hardcoded `"Oct"`).
 * - `W2-U18`: `Expenses.tsx` wiring Server-First multi-line `EXP-` voucher creation (`persistSherErpExpense`),
 *   Due filter + row-level `Pay Due` (`persistSherErpExpensePayDue`), delete linked-`Pay Due` warning,
 *   and `invalidateSherErpDomains(['bank', 'cash', 'expenses', 'parties', 'dashboard'])`.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      (specifier.startsWith('./') || specifier.startsWith('../')) &&
      !/\.[a-z0-9]+$/i.test(specifier) &&
      context.parentURL?.startsWith('file:')
    ) {
      const base = resolve(dirname(fileURLToPath(context.parentURL)), specifier);
      for (const ext of ['.ts', '.tsx', '.js', '.mjs']) {
        if (existsSync(base + ext)) {
          return nextResolve(pathToFileURL(base + ext).href, context);
        }
      }
    }
    return nextResolve(specifier, context);
  },
});

const REPO_ROOT = process.cwd();
const readUi = (relPath) =>
  readFileSync(join(REPO_ROOT, 'frontend/hisabiq-ui/src', relPath), 'utf8');

const {
  computeDefaultMfsFee,
  evaluateStaffBackdateGuard,
} = await import('../frontend/hisabiq-ui/src/utils/wave2WorkflowHelpers.ts');

test('W2-U13: Finance.tsx TransferDialog auto-prefills editable MFS transfer fee (1.85% on 10,000 -> 185), displays Staff backdateDays hint, and wires ChequeEarlyClearConfirmDialog', () => {
  // Behavioral math & backdate guard
  assert.equal(computeDefaultMfsFee(10000, 1.85), 185);
  assert.equal(computeDefaultMfsFee(5000, 0), 0);
  const blocked = evaluateStaffBackdateGuard({
    targetDate: '2026-12-20',
    todayIso: '2027-01-01',
    backdateDays: 3,
    isOwnerOrAdmin: false,
  });
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.code, 'STAFF_BACKDATE_LIMIT_EXCEEDED');
  const ownerOk = evaluateStaffBackdateGuard({
    targetDate: '2026-12-20',
    todayIso: '2027-01-01',
    backdateDays: 3,
    isOwnerOrAdmin: true,
  });
  assert.equal(ownerOk.allowed, true);

  // Finance.tsx wiring contract
  const finance = readUi('pages/Finance.tsx');
  assert.match(finance, /computeDefaultMfsFee/, 'Finance.tsx must import and use computeDefaultMfsFee');
  assert.match(finance, /defaultMfsFeePercent/, 'Finance.tsx TransferDialog must read money.defaultMfsFeePercent');
  assert.match(finance, /data-testid="transfer-mfs-fee-hint"/, 'TransferDialog must render MFS auto-fee hint');
  assert.match(finance, /evaluateStaffBackdateGuard/, 'Finance.tsx must evaluate Staff backdateDays guardrail');
  assert.match(finance, /data-testid="transfer-backdate-guard-hint"/, 'TransferDialog must render Staff backdateDays hint');
  assert.match(finance, /ChequeEarlyClearConfirmDialog/, 'Finance.tsx must mount ChequeEarlyClearConfirmDialog');
  assert.match(finance, /EARLY_CHEQUE_CLEAR_CONFIRM_REQUIRED|EARLY_CHEQUE_CLEAR_CONFIRM_CODE/, 'Finance.tsx must handle EARLY_CHEQUE_CLEAR_CONFIRM_REQUIRED');
  assert.match(finance, /confirmEarlyClear/, 'Finance.tsx must pass confirmEarlyClear: true on explicit confirmation');
});

test('W2-U14: Pos.tsx enforces requireCustomerForDue when due > 0 (allowing full-paid walk-in) and forwards requireCustomerForDue on checkout payload', () => {
  const pos = readUi('pages/Pos.tsx');
  assert.match(pos, /settingsState\.sections\.money\.requireCustomerForDue|moneySettings\.requireCustomerForDue/, 'Pos.tsx must read sections.money.requireCustomerForDue');
  assert.match(pos, /requireCustomerForDue:\s*requireCustomerForDue|requireCustomerForDue:\s*Boolean\(/, 'Pos.tsx must forward settings-driven requireCustomerForDue on live checkout payload');
  assert.match(pos, /CUSTOMER_REQUIRED_FOR_DUE/, 'Pos.tsx must handle CUSTOMER_REQUIRED_FOR_DUE server refusal clearly');
});

test('W2-U15: Pos.tsx renders explicit confirmation prompts for NON_CASH_OVERPAYMENT_CONFIRM_REQUIRED and CLOSED_SESSION_EDIT_REASON_REQUIRED', () => {
  const pos = readUi('pages/Pos.tsx');
  assert.match(pos, /NON_CASH_OVERPAYMENT_CONFIRM_REQUIRED/, 'Pos.tsx must handle NON_CASH_OVERPAYMENT_CONFIRM_REQUIRED');
  assert.match(pos, /data-testid="pos-noncash-overpayment-dialog"/, 'Pos.tsx must render non-cash overpayment confirmation dialog');
  assert.match(pos, /data-testid="pos-noncash-keep-advance-btn"/, 'Non-cash overpayment dialog must offer Keep as Advance button');
  assert.match(pos, /data-testid="pos-noncash-confirm-change-btn"/, 'Non-cash overpayment dialog must offer Confirm Cash Change button');
  assert.match(pos, /confirmNonCashOverpaymentCashChange|allowCashChangeOnNonCash/, 'Pos.tsx must send explicit cash-change confirmation flag on retry');

  assert.match(pos, /CLOSED_SESSION_EDIT_REASON_REQUIRED/, 'Pos.tsx must handle CLOSED_SESSION_EDIT_REASON_REQUIRED');
  assert.match(pos, /data-testid="pos-closed-session-edit-dialog"/, 'Pos.tsx must render closed-session edit reason dialog');
  assert.match(pos, /data-testid="pos-closed-session-edit-reason-input"/, 'Closed-session edit dialog must have mandatory reason input');
  assert.match(pos, /closedSessionEditReason/, 'Pos.tsx must forward closedSessionEditReason on retry');
});

test('W2-U16: Parties.tsx handles PARTY_DUPLICATE_PHONE_EXISTS with explicit confirmAttachToPartyId (zero silent auto-merge) and PartyBalanceCard removes duplicate Bangla subtitle', () => {
  const parties = readUi('pages/Parties.tsx');
  assert.match(parties, /PARTY_DUPLICATE_PHONE_EXISTS/, 'Parties.tsx must handle 409 PARTY_DUPLICATE_PHONE_EXISTS');
  assert.match(parties, /confirmAttachToPartyId/, 'Parties.tsx must retry with explicit confirmAttachToPartyId after human confirmation');
  assert.match(parties, /data-testid="party-duplicate-phone-dialog"/, 'Parties.tsx must render duplicate phone confirmation dialog');
  assert.match(parties, /data-testid="party-duplicate-phone-confirm-btn"/, 'Duplicate phone dialog must expose explicit confirm attach button');
  assert.match(parties, /refundSherErpPartyAdvanceByRelationship/, 'Parties.tsx must route live advance refunds via refundSherErpPartyAdvanceByRelationship');

  const card = readUi('components/parties/PartyBalanceCard.tsx');
  assert.match(
    card,
    /helper\s*!==\s*titleText|titleText\s*!==\s*helper|isDuplicateSubtitle/,
    'PartyBalanceCard.tsx must suppress duplicate Bangla subtitle when helper matches title (e.g. "ক্রেতার কাছে পাওনা")',
  );
});

test('W2-U17: Sales.tsx & Purchases.tsx wire multi-leg FinancePaymentSplitEditor onto returns/credit refunds and Sales.tsx renders dynamic KPI period label (zero hardcoded Oct)', () => {
  const sales = readUi('pages/Sales.tsx');
  assert.doesNotMatch(sales, /Sales · Oct|Received · Oct|অক্টোবরে বিক্রি|অক্টোবরে জমা/, 'Sales.tsx must NOT hardcode "Oct" / "অক্টোবরে" in KPI period headers');
  assert.match(sales, /FinancePaymentSplitEditor/, 'Sales.tsx must import and render FinancePaymentSplitEditor for multi-leg returns & credit refunds');
  assert.match(sales, /persistSherErpSalesReturn/, 'Sales.tsx must wire Server-First persistSherErpSalesReturn with multi-leg payments[]');
  assert.match(sales, /data-testid="sales-return-split-editor"/, 'Sales.tsx must expose multi-leg return split editor');
  assert.match(sales, /data-testid="customer-credit-refund-split-editor"/, 'Sales.tsx must expose multi-leg customer credit refund split editor');

  const purchases = readUi('pages/Purchases.tsx');
  const purchaseDialog = readUi('components/purchases/PurchaseSourceDialog.tsx');
  assert.match(purchases, /PurchaseSourceDialog/, 'Purchases.tsx must mount PurchaseSourceDialog for return workflows');
  assert.match(purchaseDialog, /persistSherErpPurchaseReturn/, 'PurchaseSourceDialog.tsx must wire Server-First persistSherErpPurchaseReturn with multi-leg payments[]');
  assert.match(purchaseDialog, /FinancePaymentSplitEditor/, 'PurchaseSourceDialog.tsx must render FinancePaymentSplitEditor for multi-leg purchase return refund receipts');
  assert.match(purchaseDialog, /data-testid="purchase-return-split-editor"/, 'PurchaseSourceDialog.tsx must expose multi-leg purchase return split editor');
});

test('W2-U18: Expenses.tsx wires Server-First multi-line EXP- voucher, Due filter + row-level Pay Due, delete linked-Pay Due warning, and 5-domain invalidation', () => {
  const expenses = readUi('pages/Expenses.tsx');
  assert.match(expenses, /persistSherErpExpense\b/, 'Expenses.tsx must wire Server-First persistSherErpExpense for multi-line EXP- vouchers');
  assert.match(expenses, /onSaveExpenseVoucher/, 'Expenses.tsx must pass onSaveExpenseVoucher to BillDialog');
  assert.match(expenses, /persistSherErpExpensePayDue/, 'Expenses.tsx must wire Server-First persistSherErpExpensePayDue');
  assert.match(expenses, /'Due'/, 'Expenses.tsx status filter must include Due filter');
  assert.match(expenses, /data-testid="expense-row-pay-due-btn"/, 'Expenses.tsx due rows must expose direct Pay Due action');
  assert.match(expenses, /data-testid="expense-pay-due-dialog"/, 'Expenses.tsx must render multi-leg Pay Due dialog');
  assert.match(expenses, /FinancePaymentSplitEditor/, 'Expenses.tsx Pay Due dialog must use multi-leg FinancePaymentSplitEditor');
  assert.match(expenses, /data-testid="expense-delete-linked-paydue-warning"/, 'Expenses.tsx delete confirmation must display linked Pay Due reversal warning');
  assert.match(
    expenses,
    /invalidateSherErpDomains\(\[\s*'bank',\s*'cash',\s*'expenses',\s*'parties',\s*'dashboard'\s*\]\)/,
    'Expenses.tsx must invalidate [bank, cash, expenses, parties, dashboard] on create/edit/delete/Pay Due',
  );
});
