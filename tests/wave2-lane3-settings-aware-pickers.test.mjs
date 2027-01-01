/**
 * Wave 2 · Stage A · Lane 3 (`W2-U07`..`W2-U12`):
 * Strict RED -> GREEN unit & component contract suite for:
 * - Settings-aware `enabledPaymentMethods` filtering + historical method preservation (`W2-U07`)
 * - `defaultBankId` auto-selection + graceful fallback on Bank/Card pickers (`W2-U08`)
 * - `defaultMobileId` auto-selection + graceful fallback on Mobile Banking/bKash/Nagad pickers (`W2-U09`)
 * - 100% balance-free dropdown labels, zero-account `/app/finance` disable hint, and
 *   multi-line `EXP-` voucher UX in `BillDialog.tsx` with optional Payee, per-line Due,
 *   and opt-in hidden-by-default `+ Payment` split override (`W2-U10`)
 * - Post-dated cheque confirmation UX (`EARLY_CHEQUE_CLEAR_CONFIRM_REQUIRED` / `confirmEarlyClear: true`)
 *   in `ChequeDialogs.tsx` (`W2-U11`)
 * - English-only empty-state suppression of `titleBn` in `Reconciliation.tsx` (`W2-U12`)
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
  CASH_DRAWER_ID,
  formatMoneyAccountOptionLabel,
  getPaymentMethodAvailability,
  hydrateMoneyAccounts,
  resetMoneyAccountsStore,
} = await import('../frontend/hisabiq-ui/src/data/moneyAccountsStore.ts');

const {
  filterPaymentMethodsBySettings,
  isPostDatedCheque,
  resolveDefaultAccountForMethod,
} = await import('../frontend/hisabiq-ui/src/utils/wave2WorkflowHelpers.ts');

function seedSampleAccounts() {
  resetMoneyAccountsStore('shererp');
  return hydrateMoneyAccounts({
    mode: 'shererp',
    cashDrawerBalance: 12500,
    rawBankAccounts: [
      {
        bankAccountId: 'BNK-000001',
        accountName: 'DBBL Main',
        bankName: 'Dutch-Bangla Bank',
        accountType: 'Bank',
        accountNumber: '101-4582',
        currentBalance: 85000,
        status: 'Active',
      },
      {
        bankAccountId: 'BNK-000002',
        accountName: 'City Bank Ops',
        bankName: 'City Bank',
        accountType: 'Bank',
        accountNumber: '202-9911',
        currentBalance: 42000,
        status: 'Active',
      },
      {
        bankAccountId: 'BNK-000003',
        accountName: 'BRAC Inactive',
        bankName: 'BRAC Bank',
        accountType: 'Bank',
        accountNumber: '303-1122',
        currentBalance: 15000,
        status: 'Inactive',
      },
      {
        bankAccountId: 'BNK-000010',
        accountName: 'bKash Merchant',
        bankName: 'bKash',
        accountType: 'MFS',
        accountNumber: '01711000412',
        currentBalance: 18500,
        status: 'Active',
      },
      {
        bankAccountId: 'BNK-000011',
        accountName: 'Nagad Personal',
        bankName: 'Nagad',
        accountType: 'MFS',
        accountNumber: '01819000771',
        currentBalance: 9200,
        status: 'Active',
      },
      {
        bankAccountId: 'BNK-000012',
        accountName: 'Rocket Old',
        bankName: 'Rocket',
        accountType: 'MFS',
        accountNumber: '01611000888',
        currentBalance: 3000,
        status: 'Inactive',
      },
    ],
  }).accounts;
}

test('W2-U07: enabledPaymentMethods hides disabled methods on new transactions across all 5 pickers, keeps Cash ON, and preserves historical disabled methods on edit', () => {
  // 1. Behavioral contract via pure helper
  const allPos = ['Cash', 'Bank', 'bKash', 'Nagad', 'Card'];
  assert.deepEqual(
    filterPaymentMethodsBySettings(allPos, ['Cash', 'Bank']),
    ['Cash', 'Bank'],
    'Card, bKash, and Nagad must be hidden when enabledPaymentMethods is [Cash, Bank]',
  );
  assert.deepEqual(
    filterPaymentMethodsBySettings(allPos, []),
    ['Cash'],
    'Cash must stay permanently ON even if settings omit it',
  );
  assert.deepEqual(
    filterPaymentMethodsBySettings(allPos, ['Cash', 'Bank'], ['bKash', 'Card']),
    ['Cash', 'Bank', 'bKash', 'Card'],
    'Editing an existing record must preserve its historical disabled methods safely',
  );

  // 2. Wiring contract across all 5 Lane 3 picker components
  const pickerFiles = [
    'components/common/MoneyAccountPicker.tsx',
    'components/pos/CheckoutPanel.tsx',
    'components/purchases/PurchasePaymentPanel.tsx',
    'components/purchases/BillDialog.tsx',
    'components/finance/FinancePaymentSplitEditor.tsx',
  ];
  for (const rel of pickerFiles) {
    const src = readUi(rel);
    assert.match(
      src,
      /useTenantSettings/,
      `${rel} must consume TenantSettingsProvider money settings`,
    );
    assert.match(
      src,
      /enabledPaymentMethods/,
      `${rel} must read sections.money.enabledPaymentMethods`,
    );
    assert.match(
      src,
      /filterPaymentMethodsBySettings/,
      `${rel} must filter payment methods via filterPaymentMethodsBySettings`,
    );
  }
});

test('W2-U08: defaultBankId auto-selects matching active Bank account on Bank/Card pickers and falls back gracefully when deactivated or missing', () => {
  const accounts = seedSampleAccounts();

  // Active defaultBankId -> selects City Bank Ops (BNK-000002), not first alphabetical DBBL
  assert.equal(
    resolveDefaultAccountForMethod('Bank', accounts, { defaultBankId: 'BNK-000002' }),
    'BNK-000002',
  );
  assert.equal(
    resolveDefaultAccountForMethod('Card', accounts, { defaultBankId: 'BNK-000002' }),
    'BNK-000002',
  );

  // Deactivated defaultBankId (BNK-000003) -> falls back to first active Bank (BNK-000001)
  assert.equal(
    resolveDefaultAccountForMethod('Bank', accounts, { defaultBankId: 'BNK-000003' }),
    'BNK-000001',
  );
  // Missing/unknown defaultBankId -> falls back cleanly to first active Bank
  assert.equal(
    resolveDefaultAccountForMethod('Card', accounts, { defaultBankId: 'BNK-MISSING' }),
    'BNK-000001',
  );

  // All picker components must wire resolveDefaultAccountForMethod with defaultBank
  for (const rel of [
    'components/common/MoneyAccountPicker.tsx',
    'components/pos/CheckoutPanel.tsx',
    'components/purchases/PurchasePaymentPanel.tsx',
    'components/purchases/BillDialog.tsx',
    'components/finance/FinancePaymentSplitEditor.tsx',
  ]) {
    const src = readUi(rel);
    assert.match(
      src,
      /resolveDefaultAccountForMethod/,
      `${rel} must use resolveDefaultAccountForMethod`,
    );
    assert.match(
      src,
      /defaultBank/,
      `${rel} must pass money.defaultBank / defaultBankId`,
    );
  }
});

test('W2-U09: defaultMobileId auto-selects matching active MFS account on Mobile Banking/bKash/Nagad pickers and falls back gracefully when deactivated or missing', () => {
  const accounts = seedSampleAccounts();

  // Active defaultMobileId -> selects Nagad Personal (BNK-000011)
  assert.equal(
    resolveDefaultAccountForMethod('Mobile Banking', accounts, { defaultMobileId: 'BNK-000011' }),
    'BNK-000011',
  );
  assert.equal(
    resolveDefaultAccountForMethod('bKash', accounts, { defaultMobileId: 'BNK-000011' }),
    'BNK-000011',
  );
  assert.equal(
    resolveDefaultAccountForMethod('Nagad', accounts, { defaultMobileId: 'BNK-000011' }),
    'BNK-000011',
  );

  // Deactivated defaultMobileId (BNK-000012) -> falls back to active MFS sorted by provider
  assert.equal(
    resolveDefaultAccountForMethod('bKash', accounts, { defaultMobileId: 'BNK-000012' }),
    'BNK-000010',
  );
  assert.equal(
    resolveDefaultAccountForMethod('Nagad', accounts, { defaultMobileId: 'BNK-MISSING' }),
    'BNK-000011',
  );
  assert.equal(
    resolveDefaultAccountForMethod('Cash', accounts, { defaultMobileId: 'BNK-000011' }),
    CASH_DRAWER_ID,
  );

  // All picker components must wire defaultMobile
  for (const rel of [
    'components/common/MoneyAccountPicker.tsx',
    'components/pos/CheckoutPanel.tsx',
    'components/purchases/PurchasePaymentPanel.tsx',
    'components/purchases/BillDialog.tsx',
    'components/finance/FinancePaymentSplitEditor.tsx',
  ]) {
    const src = readUi(rel);
    assert.match(
      src,
      /defaultMobile/,
      `${rel} must pass money.defaultMobile / defaultMobileId`,
    );
  }
});

test('W2-U10: Dropdown labels stay 100% balance-free with /app/finance zero-account link, and BillDialog supports multi-line EXP- voucher with optional Payee, per-line Due & opt-in hidden + Payment', () => {
  const accounts = seedSampleAccounts();

  // 1. Dropdown labels never expose currency symbols or balance numbers
  for (const acc of accounts) {
    const label = formatMoneyAccountOptionLabel(acc, accounts);
    assert.doesNotMatch(label, /৳|85000|42000|18500|9200|12500/);
  }
  const emptyAvail = getPaymentMethodAvailability(accounts.filter((a) => a.id === CASH_DRAWER_ID));
  assert.equal(emptyAvail.Cash.enabled, true);
  assert.equal(emptyAvail.Bank.enabled, false);
  assert.equal(emptyAvail['Mobile Banking'].enabled, false);

  // 2. Zero-account /app/finance link present across all 5 pickers
  for (const rel of [
    'components/common/MoneyAccountPicker.tsx',
    'components/pos/CheckoutPanel.tsx',
    'components/purchases/PurchasePaymentPanel.tsx',
    'components/purchases/BillDialog.tsx',
    'components/finance/FinancePaymentSplitEditor.tsx',
  ]) {
    const src = readUi(rel);
    assert.match(src, /\/app\/finance/, `${rel} must link to /app/finance when 0 active accounts`);
    assert.match(src, /formatMoneyAccountOptionLabel/, `${rel} must use balance-free option labels`);
  }

  // 3. BillDialog multi-line EXP- voucher contract (Rules #10, #11, #24, #29-#32)
  const bill = readUi('components/purchases/BillDialog.tsx');
  assert.match(bill, /data-testid="expense-add-line-btn"/, 'BillDialog must expose + Add another expense button');
  assert.match(bill, /Add another expense/, 'BillDialog must render "+ Add another expense" copy');
  assert.match(bill, /data-testid="expense-line-payment-toggle"/, 'BillDialog must expose opt-in per-line + Payment toggle');
  assert.match(bill, /showLinePayment:\s*false/, 'Per-line payment split override must stay hidden by default');
  assert.match(bill, /data-testid="expense-line-due-input"|data-testid="expense-line-paid-input"/, 'BillDialog must support optional per-line partial/Due paid input');
  assert.match(bill, /data-testid="expense-edit-reversal-warning"/, 'BillDialog must show explicit reversal warning when editing an existing expense');
  assert.match(bill, /onSaveExpenseVoucher/, 'BillDialog must support structured multi-line voucher submit callback');
  assert.doesNotMatch(
    bill,
    /if\s*\(\s*!party\.trim\(\)\s*\|\|\s*!category\.trim\(\)\s*\)/,
    'Payee must be optional for expenses (cannot hard-require party on expense save)',
  );
});

test('W2-U11: ChequeDialogs surfaces explicit post-dated confirmation UX (chequeDate > Dhaka today / EARLY_CHEQUE_CLEAR_CONFIRM_REQUIRED) before confirmEarlyClear: true', () => {
  assert.equal(isPostDatedCheque('2027-01-10', '2027-01-01'), true);
  assert.equal(isPostDatedCheque('2027-01-01', '2027-01-01'), false);
  assert.equal(isPostDatedCheque('2026-12-31', '2027-01-01'), false);

  const src = readUi('components/finance/ChequeDialogs.tsx');
  assert.match(src, /isPostDatedCheque/, 'ChequeDialogs must use isPostDatedCheque');
  assert.match(src, /ChequeEarlyClearConfirmDialog/, 'ChequeDialogs must export ChequeEarlyClearConfirmDialog');
  assert.match(src, /EARLY_CHEQUE_CLEAR_CONFIRM_REQUIRED/, 'ChequeDialogs must reference EARLY_CHEQUE_CLEAR_CONFIRM_REQUIRED');
  assert.match(src, /confirmEarlyClear/, 'ChequeDialogs must send/confirm confirmEarlyClear: true only after explicit confirmation');
  assert.match(src, /data-testid="cheque-early-clear-dialog"/, 'ChequeDialogs must expose testable early-clear confirm dialog');
  assert.match(src, /data-testid="cheque-early-clear-confirm-btn"/, 'ChequeDialogs must expose explicit confirm button');
  assert.match(src, /data-testid="cheque-postdated-hint"/, 'ChequeDialog must indicate post-dated cheques when future chequeDate is entered');
});

test('W2-U12: Reconciliation suppresses Bangla empty-state helper text (titleBn) when English-only language is selected', () => {
  const src = readUi('pages/Reconciliation.tsx');
  assert.match(src, /showHelper/, 'Reconciliation must destructure showHelper from useUiCopy()');
  // Neither FeedbackState may pass an unconditional hardcoded Bangla titleBn string
  assert.doesNotMatch(
    src,
    /<FeedbackState[^>]*titleBn="[^"]*[অ-হ]/,
    'Reconciliation FeedbackState must NOT pass unconditional Bangla titleBn string (must gate with showHelper so English-only stays 100% English)',
  );
  assert.match(
    src,
    /titleBn=\{showHelper\s*\?/,
    'Reconciliation FeedbackState empty states must gate titleBn on showHelper',
  );
});
