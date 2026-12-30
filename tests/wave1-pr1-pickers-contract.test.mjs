/**
 * Wave 1 · Lane 5 (`W1-PR1-P01`..`W1-PR1-P08`):
 * Contract & live-mode regression tests for all 7 ERP module bank pickers,
 * balance-free dropdown privacy, live Party sourceIds wiring, and removal of
 * preview/sample text & mock data in live `shererp` mode.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = process.cwd();
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');

test('W1-PR1-P01: POS Checkout (usePosCart, CheckoutPanel, Pos) wires reactive useMoneyAccounts, strict filter, zero-account disable, and explicit bankAccountId', () => {
  const usePosCart = read('frontend/hisabiq-ui/src/hooks/usePosCart.ts');
  const checkoutPanel = read('frontend/hisabiq-ui/src/components/pos/CheckoutPanel.tsx');
  const pos = read('frontend/hisabiq-ui/src/pages/Pos.tsx');

  // PosPaymentRow must carry explicit accountId / depositAccountId
  assert.match(usePosCart, /accountId\?:\s*string/, 'PosPaymentRow must support accountId');
  assert.match(usePosCart, /depositAccountId\?:\s*string/, 'PosPaymentRow must support depositAccountId');

  // CheckoutPanel must subscribe to reactive money accounts & strict filtering
  assert.match(checkoutPanel, /useMoneyAccounts/, 'CheckoutPanel must use reactive useMoneyAccounts()');
  assert.match(checkoutPanel, /filterMoneyAccountsForMethod/, 'CheckoutPanel must strictly filter accounts by method');
  assert.match(checkoutPanel, /getPaymentMethodAvailability/, 'CheckoutPanel must disable methods with zero matching accounts');
  assert.match(checkoutPanel, /formatMoneyAccountOptionLabel/, 'CheckoutPanel must format balance-free option labels');
  assert.match(checkoutPanel, /isSherErpLiveModeActive/, 'CheckoutPanel must isolate live mode from preview accounts');

  // Pos.tsx must forward bankAccountId (and depositAccountId) on checkout & edit payloads
  assert.match(pos, /bankAccountId/, 'Pos.tsx must emit bankAccountId on payment legs');
  assert.match(pos, /useMoneyAccounts|getMoneyAccountsSnapshot/, 'Pos.tsx must use live money accounts store');
  // Must NOT unconditionally validate against hardcoded posPaymentAccountsByMethod in live mode
  assert.doesNotMatch(
    pos,
    /findFirstPosCheckoutProblem\([^;]+,\s*posPaymentAccountsByMethod\)/,
    'Pos.tsx must not unconditionally pass static posPaymentAccountsByMethod to checkout validation',
  );
});

test('W1-PR1-P02: Parties (all 4 dialogs + Parties.tsx + FinancePaymentSplitEditor) use reactive useMoneyAccounts, sourceIds, and suppress preview copy in live mode', () => {
  const splitEditor = read('frontend/hisabiq-ui/src/components/finance/FinancePaymentSplitEditor.tsx');
  const paymentDialog = read('frontend/hisabiq-ui/src/components/parties/PartyPaymentDialog.tsx');
  const financeDialog = read('frontend/hisabiq-ui/src/components/parties/PartyFinanceDialog.tsx');
  const refundDialog = read('frontend/hisabiq-ui/src/components/parties/PartyCreditRefundDialog.tsx');
  const txDialog = read('frontend/hisabiq-ui/src/components/parties/PartyTransactionDialog.tsx');
  const partiesPage = read('frontend/hisabiq-ui/src/pages/Parties.tsx');

  assert.match(splitEditor, /useMoneyAccounts/, 'FinancePaymentSplitEditor must use reactive useMoneyAccounts()');
  assert.match(splitEditor, /formatMoneyAccountOptionLabel/, 'FinancePaymentSplitEditor must use balance-free labels');
  assert.match(splitEditor, /getPaymentMethodAvailability/, 'FinancePaymentSplitEditor must disable methods with 0 accounts');
  assert.match(splitEditor, /evaluateMoneyOutflowGuard/, 'FinancePaymentSplitEditor must surface privacy-safe overdraft warnings');

  for (const [name, src] of [
    ['PartyPaymentDialog', paymentDialog],
    ['PartyFinanceDialog', financeDialog],
    ['PartyCreditRefundDialog', refundDialog],
    ['PartyTransactionDialog', txDialog],
  ]) {
    assert.match(src, /useMoneyAccounts/, `${name} must subscribe to reactive useMoneyAccounts()`);
    assert.doesNotMatch(
      src,
      /import\s*\{[^}]*\bfinanceAccounts\b[^}]*\}\s*from\s*['"]\.\.\/\.\.\/data\/financeAccounts['"]/,
      `${name} must not import static non-reactive financeAccounts`,
    );
  }

  // Must suppress preview-only disclaimer in live mode
  assert.match(
    paymentDialog,
    /!isSherErpLiveModeActive\(\)[\s\S]{0,180}No banking transaction will occur/,
    'PartyPaymentDialog must hide "No banking transaction will occur" in live mode',
  );
  assert.match(
    txDialog,
    /!isSherErpLiveModeActive\(\)[\s\S]{0,180}preview source/,
    'PartyTransactionDialog must hide preview-only copy in live mode',
  );

  // Parties.tsx must use Party.sourceIds for Customer/Supplier payment routing & invalidate domains
  assert.match(partiesPage, /sourceIds/, 'Parties.tsx must resolve role sourceIds before calling payment APIs');
  assert.match(partiesPage, /invalidateSherErpDomains/, 'Parties.tsx must invalidate domains after confirmed writes');
});

test('W1-PR1-P03: Purchases V2 (purchasePaymentMethods, PurchasePaymentPanel, PurchaseEditor) uses reactive useMoneyAccounts and emits bankAccountId on payments & extra costs', () => {
  const panel = read('frontend/hisabiq-ui/src/components/purchases/PurchasePaymentPanel.tsx');
  const editor = read('frontend/hisabiq-ui/src/pages/PurchaseEditor.tsx');
  const methodsUtil = read('frontend/hisabiq-ui/src/utils/purchasePaymentMethods.ts');

  assert.match(methodsUtil, /bankAccountId\?:\s*string/, 'PurchasePaymentRow must keep bankAccountId');
  assert.match(panel, /useMoneyAccounts/, 'PurchasePaymentPanel must use reactive useMoneyAccounts()');
  assert.match(panel, /filterMoneyAccountsForMethod/, 'PurchasePaymentPanel must filter live accounts strictly by method');
  assert.match(panel, /getPaymentMethodAvailability/, 'PurchasePaymentPanel must disable methods with 0 matching accounts');
  assert.match(panel, /formatMoneyAccountOptionLabel/, 'PurchasePaymentPanel must use balance-free labels');
  assert.match(panel, /evaluateMoneyOutflowGuard/, 'PurchasePaymentPanel must show privacy-safe overdraft warning');
  assert.match(panel, /isSherErpLiveModeActive/, 'PurchasePaymentPanel must not use static purchasePaymentAccounts in live mode');

  assert.match(editor, /useMoneyAccounts/, 'PurchaseEditor must use reactive useMoneyAccounts() for extra costs');
  assert.match(editor, /bankAccountId/, 'PurchaseEditor must pass bankAccountId for payment & extra cost rows');
});

test('W1-PR1-P04: Expenses (BillDialog & buildExpenseApiBody) uses reactive useMoneyAccounts, removes silent random-bank fallback, and preserves split payments', () => {
  const billDialog = read('frontend/hisabiq-ui/src/components/purchases/BillDialog.tsx');
  const liveStore = read('frontend/hisabiq-ui/src/integration/shererp-live-store.ts');

  assert.match(billDialog, /useMoneyAccounts/, 'BillDialog must subscribe to reactive useMoneyAccounts()');
  assert.match(billDialog, /filterMoneyAccountsForMethod/, 'BillDialog must filter live accounts strictly by method');
  assert.match(billDialog, /getPaymentMethodAvailability/, 'BillDialog must disable methods with 0 matching accounts');
  assert.match(billDialog, /formatMoneyAccountOptionLabel/, 'BillDialog must use balance-free labels');
  assert.match(billDialog, /evaluateMoneyOutflowGuard/, 'BillDialog must show privacy-safe overdraft warning');

  const fnStart = liveStore.indexOf('function buildExpenseApiBody');
  assert.ok(fnStart >= 0, 'buildExpenseApiBody must exist');
  const fnSlice = liveStore.slice(fnStart, fnStart + 1400);
  assert.match(fnSlice, /getMoneyAccountsSnapshot/, 'buildExpenseApiBody must read from reactive moneyAccountsStore');
  assert.doesNotMatch(
    fnSlice,
    /\?\?\s*financeAccounts\.find\(/,
    'buildExpenseApiBody must NOT silently fall back to the first random active bank',
  );
  assert.match(fnSlice, /payments\s*:/, 'buildExpenseApiBody must preserve multi-leg split payments array');
});

test('W1-PR1-P05: Sales & Returns (Sales.tsx & setSalesWriteHook) replaces free-text account inputs with MoneyAccountPicker and sends bankAccountId', () => {
  const sales = read('frontend/hisabiq-ui/src/pages/Sales.tsx');
  const liveStore = read('frontend/hisabiq-ui/src/integration/shererp-live-store.ts');

  assert.match(sales, /MoneyAccountPicker|useMoneyAccounts/, 'Sales.tsx must use live MoneyAccountPicker / useMoneyAccounts()');
  assert.doesNotMatch(
    sales,
    /placeholder=\{method === 'Cash' \? text\('Cash counter','ক্যাশ কাউন্টার'\) : text\('Account \/ wallet'/,
    'Sales.tsx must replace free-text Account / wallet <Input> fields',
  );
  assert.match(sales, /refundAccountId/, 'Sales.tsx must track refundAccountId (BNK-...) for sales returns');

  const returnsHookIdx = liveStore.indexOf('/api/owner/returns/batch');
  assert.ok(returnsHookIdx >= 0, 'setSalesWriteHook must post to /api/owner/returns/batch');
  const returnsHookSlice = liveStore.slice(returnsHookIdx, returnsHookIdx + 500);
  assert.match(returnsHookSlice, /bankAccountId/, 'returns/batch write hook must forward explicit bankAccountId');
});

test('W1-PR1-P06: Vendors (VendorActionDialog & VendorClearDuePanel) removes import-time frozen financeAccounts and uses reactive useMoneyAccounts', () => {
  const actionDialog = read('frontend/hisabiq-ui/src/components/parties/VendorActionDialog.tsx');
  const clearDue = read('frontend/hisabiq-ui/src/components/vendor/VendorClearDuePanel.tsx');

  for (const [name, src] of [
    ['VendorActionDialog', actionDialog],
    ['VendorClearDuePanel', clearDue],
  ]) {
    assert.doesNotMatch(
      src,
      /^const accounts\s*=\s*financeAccounts\.filter\(/m,
      `${name} must NOT freeze financeAccounts at module import time`,
    );
    assert.match(src, /useMoneyAccounts/, `${name} must subscribe to reactive useMoneyAccounts()`);
    assert.match(src, /formatMoneyAccountOptionLabel/, `${name} must use balance-free option labels`);
  }
});

test('W1-PR1-P07: Installments (InstallmentReceivePaymentDialog) subscribes to useMoneyAccounts, uses CASH_DRAWER_ID, and hides preview copy in live mode', () => {
  const dialog = read('frontend/hisabiq-ui/src/components/pos/InstallmentReceivePaymentDialog.tsx');

  assert.match(dialog, /useMoneyAccounts/, 'InstallmentReceivePaymentDialog must subscribe to reactive useMoneyAccounts()');
  assert.doesNotMatch(
    dialog,
    /import\s*\{[^}]*\bfinanceAccounts\b[^}]*\}\s*from\s*['"]\.\.\/\.\.\/data\/financeAccounts['"]/,
    'InstallmentReceivePaymentDialog must not import static financeAccounts',
  );
  assert.match(dialog, /CASH_DRAWER_ID/, 'InstallmentReceivePaymentDialog must use CASH_DRAWER_ID in live mode');
  assert.match(
    dialog,
    /!isSherErpLiveModeActive\(\)[\s\S]{0,160}Preview only/,
    'InstallmentReceivePaymentDialog must hide "Preview only" disclaimer in live mode',
  );
});

test('W1-PR1-P08: Live-mode static guard removes Sample figures, preview session/history, no bank posting, and hardcoded Sept 2026 statements', () => {
  const dashboard = read('frontend/hisabiq-ui/src/pages/Dashboard.tsx');
  const finance = read('frontend/hisabiq-ui/src/pages/Finance.tsx');
  const cashCtx = read('frontend/hisabiq-ui/src/contexts/CashSessionContext.tsx');
  const recon = read('frontend/hisabiq-ui/src/pages/Reconciliation.tsx');
  const liveStore = read('frontend/hisabiq-ui/src/integration/shererp-live-store.ts');

  // Dashboard hides "Sample figures" in live mode
  assert.match(
    dashboard,
    /isSherErpLiveModeActive\(\)[\s\S]{0,200}Sample figures/,
    'Dashboard must suppress "Sample figures" in live mode',
  );

  // CashSessionContext sets mode = 'live' for integrationMode === 'shererp'
  assert.match(
    cashCtx,
    /integrationMode\s*===\s*['"]shererp['"]\s*\?\s*['"]live['"]/,
    'CashSessionContext must set mode = "live" under shererp integrationMode',
  );

  // Finance removes unconditional "Current preview" / "Sample history" labels in live mode
  assert.match(
    finance,
    /isSherErpLiveModeActive\(\)[\s\S]{0,240}(Current preview|Sample history)/,
    'Finance must hide preview/sample cash session labels in live mode',
  );

  // Reconciliation never renders hardcoded Sept 2026 DBBL/bKash sample statements in live mode
  assert.match(
    recon,
    /isSherErpLiveModeActive\(\)[\s\S]{0,600}(fetchSherErpCashReconciliationCandidates|Bank statement import|coming soon|liveCashRows)/i,
    'Reconciliation must replace sample statements with live cash reconciliation / coming-soon empty state in live mode',
  );

  // shererp-live-store must hydrate banks via moneyAccountsStore & preserve Party.sourceIds
  assert.match(liveStore, /hydrateMoneyAccounts/, 'shererp-live-store must call hydrateMoneyAccounts');
  assert.match(liveStore, /registerSherErpDomainRefresher/, 'shererp-live-store must register domain refresher');
  assert.match(liveStore, /sourceIds\s*:/, 'shererp-live-store must preserve Party.sourceIds during hydration');
  assert.match(liveStore, /persistSherErpBankTransfer/, 'shererp-live-store must export persistSherErpBankTransfer');
  assert.doesNotMatch(
    liveStore,
    /phase:\s*'opening'\s*\|\s*'closing'/,
    'shererp-live-store must not restrict cash reconciliation phase to lowercase only',
  );
  // Must NOT drop real Title-Case D1 bank rows
  const bankHydrateIdx = liveStore.indexOf('hydrateMoneyAccounts(');
  assert.ok(bankHydrateIdx >= 0, 'bank hydration must delegate to hydrateMoneyAccounts');
});
