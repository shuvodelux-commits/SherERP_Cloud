import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

test('PR #995 live-store persists flat Business and Invoice settings keys and exports Quick-PIN device setup', () => {
  const storeSrc = readFileSync(
    new URL('../frontend/hisabiq-ui/src/integration/shererp-live-store.ts', import.meta.url),
    'utf8',
  );
  assert.match(storeSrc, /'Shop Name Bangla'/);
  assert.match(storeSrc, /'Phone 1'/);
  assert.match(storeSrc, /'Receipt Size'/);
  assert.match(storeSrc, /'Invoice Footer'/);
  assert.match(storeSrc, /export async function setupSherErpTrustedDevicePin/);
  assert.match(storeSrc, /\/api\/owner\/trusted-device\/setup/);
});

test('PR #995 AccountSecuritySettings and TenantSettingsPage gate live mode without raw preview walkthrough lock-in', () => {
  const secSrc = readFileSync(
    new URL('../frontend/hisabiq-ui/src/settings/AccountSecuritySettings.tsx', import.meta.url),
    'utf8',
  );
  const pageSrc = readFileSync(
    new URL('../frontend/hisabiq-ui/src/settings/TenantSettingsPage.tsx', import.meta.url),
    'utf8',
  );
  assert.match(secSrc, /isSherErpLiveModeActive/);
  assert.match(secSrc, /setupSherErpTrustedDevicePin/);
  assert.match(secSrc, /revokeSherErpTrustedDevice/);
  assert.match(pageSrc, /isSherErpLiveModeActive/);
});

test('PR #996 live-store wires all D1-supported Business, Invoice, Sales, Products & Money keys and audit/offline helpers', () => {
  const storeSrc = readFileSync(
    new URL('../frontend/hisabiq-ui/src/integration/shererp-live-store.ts', import.meta.url),
    'utf8',
  );
  for (const key of [
    'Shop Name Bangla',
    'Phone 1',
    'Phone 2',
    'Email',
    'Shop Description',
    'Address',
    'Currency Symbol',
    'Currency Code',
    'Timezone',
    'Tax Percent',
    'Receipt Size',
    'Invoice Footer',
    'Invoice Title',
    'Invoice Terms',
    'Invoice Payment Terms Text',
    'Invoice Show Bismillah',
    'Invoice Show Signature',
    'Invoice Proprietor Name',
    'Default Discount',
    'POS Show Purchase Price',
    'Low Stock Threshold',
    'Default Bank Account',
    'Day Book Editable Days',
  ]) {
    assert.ok(storeSrc.includes(`'${key}'`), `Expected D1 key '${key}' in shererp-live-store.ts`);
  }
  assert.match(storeSrc, /export function getHydratedSherErpAuditEvents/);
  assert.match(storeSrc, /export function getSherErpOfflineSyncEngine/);
  assert.match(storeSrc, /export async function fetchSherErpAuditLedger/);
});

test('PR #996 ActivityPage connects to live /api/owner/audit/ledger and OfflinePage connects to live IndexedDB sync engine', () => {
  const actSrc = readFileSync(
    new URL('../frontend/hisabiq-ui/src/settings/magic/security/ActivityPage.tsx', import.meta.url),
    'utf8',
  );
  const offSrc = readFileSync(
    new URL('../frontend/hisabiq-ui/src/settings/magic/security/OfflinePage.tsx', import.meta.url),
    'utf8',
  );
  assert.match(actSrc, /fetchSherErpAuditLedger/);
  assert.match(actSrc, /getHydratedSherErpAuditEvents/);
  assert.match(actSrc, /isSherErpLiveModeActive/);

  assert.match(offSrc, /getSherErpOfflineSyncEngine/);
  assert.match(offSrc, /getBrowserOfflineDb/);
  assert.match(offSrc, /LiveOfflinePage/);
  assert.match(offSrc, /data-settings-live-offline/);
});

test('PR #996 hides unbuilt demo settings tabs (notifications, support, subscription) and fixes live header copy', () => {
  const secList = readFileSync(
    new URL('../frontend/hisabiq-ui/src/settings/magic/settingsSections.ts', import.meta.url),
    'utf8',
  );
  const navSrc = readFileSync(
    new URL('../frontend/hisabiq-ui/src/settings/magic/SettingsNav.tsx', import.meta.url),
    'utf8',
  );
  const homeSrc = readFileSync(
    new URL('../frontend/hisabiq-ui/src/settings/magic/SettingsHome.tsx', import.meta.url),
    'utf8',
  );
  const pageSrc = readFileSync(
    new URL('../frontend/hisabiq-ui/src/settings/TenantSettingsPage.tsx', import.meta.url),
    'utf8',
  );
  assert.match(secList, /export const LIVE_HIDDEN_SETTINGS_SECTIONS/);
  assert.match(secList, /'notifications'/);
  assert.match(secList, /'support'/);
  assert.match(secList, /'subscription'/);
  assert.match(navSrc, /LIVE_HIDDEN_SETTINGS_SECTIONS/);
  assert.match(homeSrc, /LIVE_HIDDEN_SETTINGS_SECTIONS/);
  assert.match(pageSrc, /LIVE_HIDDEN_SETTINGS_SECTIONS/);
  assert.match(pageSrc, /Live business settings synced with your HisabIQ cloud workspace/);
});

test('PR #997 TenantSettingsPage imports isSherErpLiveModeActive and TopBar/Provider preserve live Owner identity', () => {
  const pageSrc = readFileSync(
    new URL('../frontend/hisabiq-ui/src/settings/TenantSettingsPage.tsx', import.meta.url),
    'utf8',
  );
  const topBarSrc = readFileSync(
    new URL('../frontend/hisabiq-ui/src/components/layout/TopBar.tsx', import.meta.url),
    'utf8',
  );
  const provSrc = readFileSync(
    new URL('../frontend/hisabiq-ui/src/settings/TenantSettingsProvider.tsx', import.meta.url),
    'utf8',
  );

  // Must explicitly import isSherErpLiveModeActive so Settings never throws ReferenceError at runtime
  assert.match(pageSrc, /import\s*\{[^}]*\bisSherErpLiveModeActive\b[^}]*\}\s*from\s*['"]\.\.\/integration\/shererp-live-store(?:\.ts)?['"]/);

  // TopBar must resolve authenticated shererp Owner/Staff name, role, and business subtitle without requiring staff-rbac
  assert.doesNotMatch(topBarSrc, /shererpAuth && shererpAuth\.features\.includes\('staff-rbac'\)/);
  assert.match(topBarSrc, /shererpAuth\.businessName \|\| shererpAuth\.username/);

  // TenantSettingsProvider must preserve active Owner slot at employees[0] when staff users are hydrated
  assert.match(provSrc, /const ownerEntry = \{/);
  assert.match(provSrc, /next\.sections\.team\.employees = \[ownerEntry, \.\.\.staffEntries\]/);
});

test('PR #998 BillDialog handles empty live parties/products safely, Expenses gates preview copy, and Settings matches ERP 1440px layout', () => {
  const billSrc = readFileSync(
    new URL('../frontend/hisabiq-ui/src/components/purchases/BillDialog.tsx', import.meta.url),
    'utf8',
  );
  const expSrc = readFileSync(
    new URL('../frontend/hisabiq-ui/src/pages/Expenses.tsx', import.meta.url),
    'utf8',
  );
  const setPageSrc = readFileSync(
    new URL('../frontend/hisabiq-ui/src/settings/TenantSettingsPage.tsx', import.meta.url),
    'utf8',
  );

  // BillDialog must never throw TypeError on empty live parties or products
  assert.doesNotMatch(billSrc, /suppliers\[0\]\.name/);
  assert.doesNotMatch(billSrc, /payees\[0\]\.name/);
  assert.match(billSrc, /function currentStockProducts/);

  // Expenses gates preview banner in live mode
  assert.match(expSrc, /!isSherErpLiveModeActive\(\) && <p className="text-xs text-ink-500">/);

  // Settings uses standard 1440px ERP container, PageHeader compact, and consistent grid gap/sidebar width
  assert.match(setPageSrc, /max-w-\[1440px\] space-y-3 sm:space-y-4/);
  assert.match(setPageSrc, /<PageHeader/);
  assert.match(setPageSrc, /gap-3 sm:gap-4 lg:grid-cols-\[260px_minmax\(0,1fr\)\] xl:grid-cols-\[280px_minmax\(0,1fr\)\]/);

  // AuditLedger defaults date range to all dates ('') rather than hardcoded stale 2026-10 demo dates
  const auditPageSrc = readFileSync(
    new URL('../frontend/hisabiq-ui/src/pages/AuditLedger.tsx', import.meta.url),
    'utf8',
  );
  assert.doesNotMatch(auditPageSrc, /from:\s*'2026-10-01'/);
  assert.doesNotMatch(auditPageSrc, /to:\s*'2026-10-07'/);
  assert.match(auditPageSrc, /from:\s*''/);
  assert.match(auditPageSrc, /to:\s*''/);
});

test('Live HisabIQ pages avoid hardcoded demo dates and demo supplier/return fixtures in live mode', () => {
  const readPage = (name) => readFileSync(
    new URL(`../frontend/hisabiq-ui/src/pages/${name}`, import.meta.url),
    'utf8',
  );

  const daybook = readPage('Daybook.tsx');
  assert.doesNotMatch(daybook, /from:\s*'2026-10-07'/);
  assert.doesNotMatch(daybook, /to:\s*'2026-10-07'/);
  assert.match(daybook, /businessToday\(\)/);

  const accounts = readPage('Accounts.tsx');
  assert.doesNotMatch(accounts, /'2026-09-01'|'2026-10-31'|'2026-10-07T16:25:00\+06:00'/);
  assert.match(accounts, /datePreset\('This month'\)/);
  assert.match(accounts, /balanceSheet\(postings,\s*businessToday\(\)\)/);

  const finance = readPage('Finance.tsx');
  assert.doesNotMatch(finance, /'06 Oct 2026'|'2026-10-07'/);
  assert.match(finance, /formatDay\(businessToday\(\)\)/);

  const expenses = readPage('Expenses.tsx');
  assert.doesNotMatch(expenses, /'2026-09-01'|'2026-09-30'/);
  assert.match(expenses, /datePreset\('This month'\)/);

  const sales = readPage('Sales.tsx');
  assert.doesNotMatch(sales, /'01 Oct 2026'/);
  assert.match(sales, /formatDay\(businessToday\(\)\)/);

  const purchases = readPage('Purchases.tsx');
  assert.match(purchases, /isSherErpLiveModeActive\(\)\s*\?\s*\[\]\s*:\s*sampleReturnHistory/);

  const warranty = readPage('Warranty.tsx');
  assert.doesNotMatch(warranty, /'06 Oct 2026'|'06 Oct, 09:25 PM'|'Padma Electric Supply'/);
  assert.match(warranty, /getPartyPreviewSnapshot/);
  assert.match(warranty, /formatDay\(businessToday\(\)\)/);
});

test('AuditLedger, Parties, Vendors, and VendorV2 gate preview labels and resolve live session permissions', async () => {
  const { resolveGrantedPermissions, demoPermissions } = await import(
    '../frontend/hisabiq-ui/src/utils/permissions.ts'
  );

  // Preview mode returns demoPermissions
  assert.equal(resolveGrantedPermissions(null, false), demoPermissions);

  // Live mode unauthenticated fails closed
  assert.equal(resolveGrantedPermissions({ status: 'signed-out' }, true).size, 0);

  // Live Owner gets full permissions including parties.*
  const ownerPerms = resolveGrantedPermissions({ status: 'authenticated', roleName: 'Owner', permissions: [] }, true);
  assert.equal(ownerPerms.has('audit.view'), true);
  assert.equal(ownerPerms.has('audit.delete'), true);
  assert.equal(ownerPerms.has('parties.edit'), true);

  // Live Staff gets only mapped module permissions
  const staffPerms = resolveGrantedPermissions(
    { status: 'authenticated', roleName: 'Cashier', permissions: ['sale.invoice.view', 'sale.payment.record', 'party.customer.view'] },
    true,
  );
  assert.equal(staffPerms.has('sales.view'), true);
  assert.equal(staffPerms.has('sales.edit'), true);
  assert.equal(staffPerms.has('sales.delete'), false);
  assert.equal(staffPerms.has('parties.view'), true);
  assert.equal(staffPerms.has('purchases.view'), false);

  const readPage = (name) => readFileSync(
    new URL(`../frontend/hisabiq-ui/src/pages/${name}`, import.meta.url),
    'utf8',
  );

  const auditPage = readPage('AuditLedger.tsx');
  assert.doesNotMatch(auditPage, /demoPermissions/);
  assert.doesNotMatch(auditPage, /user:\s*'Shuvo'/);
  assert.match(auditPage, /resolveGrantedPermissions/);
  assert.match(auditPage, /isSherErpLiveModeActive/);

  const partiesPage = readPage('Parties.tsx');
  assert.doesNotMatch(partiesPage, /demoPermissions/);
  assert.match(partiesPage, /resolveGrantedPermissions/);
  assert.match(partiesPage, /isSherErpLiveModeActive/);

  const vendorsPage = readPage('Vendors.tsx');
  assert.match(vendorsPage, /isSherErpLiveModeActive/);
  assert.match(vendorsPage, /liveMode\s*\?\s*"Goods taken and given, purchases, settlement and ledger"/);

  const vendorV2Page = readPage('VendorV2.tsx');
  assert.match(vendorV2Page, /isSherErpLiveModeActive/);
  assert.match(vendorV2Page, /liveMode\s*\?\s*"Goods taken, given and settled"/);
});

test('Priority 1 operational components avoid hardcoded demo dates, demoPermissions, and Shuvo actor', () => {
  const readComp = (rel) => readFileSync(
    new URL(`../frontend/hisabiq-ui/src/components/${rel}`, import.meta.url),
    'utf8',
  );

  for (const rel of [
    'accounts/LedgerView.tsx',
    'accounts/StatementsView.tsx',
    'accounts/TrialBalanceView.tsx',
    'accounts/OpeningBalanceDialog.tsx',
    'accounts/VoucherDialog.tsx',
    'accounts/VoucherActionDialog.tsx',
    'audit/AuditEditDialog.tsx',
    'finance/ChequeDialogs.tsx',
    'products/ProductInventoryDialogs.tsx',
    'brand/ReceiptPreview.tsx',
  ]) {
    const src = readComp(rel);
    assert.doesNotMatch(src, /'2026-09-01'|'2026-10-01'|'2026-10-07'|'2026-10-31'|'2026-10-07T|'2026-10-14T|'01 Oct 2026, 11:58 AM'/, `${rel} should not contain hardcoded demo dates`);
    assert.doesNotMatch(src, /'Shuvo'/, `${rel} should not hardcode Shuvo actor`);
  }

  for (const rel of [
    'audit/AuditDetailsDialog.tsx',
    'daybook/DaybookActions.tsx',
    'daybook/TransactionDetailsDialog.tsx',
  ]) {
    const src = readComp(rel);
    assert.doesNotMatch(src, /demoPermissions/, `${rel} should not use demoPermissions`);
    assert.match(src, /resolveGrantedPermissions/, `${rel} should use resolveGrantedPermissions`);
  }

  const voucherAction = readComp('accounts/VoucherActionDialog.tsx');
  assert.match(voucherAction, /isSherErpLiveModeActive/);
});

test('Medium Priority operational components gate preview and Demo data copy behind isSherErpLiveModeActive', () => {
  const readComp = (rel) => readFileSync(
    new URL(`../frontend/hisabiq-ui/src/components/${rel}`, import.meta.url),
    'utf8',
  );

  for (const rel of [
    'layout/CashSessionDialog.tsx',
    'reports/ReportSalesTrend.tsx',
    'reports/ReportAnalysis.tsx',
    'reports/ReportOverview.tsx',
    'purchases/BillDialog.tsx',
    'purchases/PurchaseSourceDialog.tsx',
    'finance/CashSessionDetailsDialog.tsx',
    'finance/CounterWorkspace.tsx',
    'finance/FinanceRecordDialogs.tsx',
    'products/BundleEditor.tsx',
    'parties/PartyExcelImportDialog.tsx',
    'parties/VendorQuickSettlementDialog.tsx',
    'import/ImportWizard.tsx',
    'import/ImportFinishStep.tsx',
    'pos/CheckoutPanel.tsx',
    'vendor/VendorTabs.tsx',
    'vendor/VendorClearDuePanel.tsx',
    'vendor/VendorV2Cart.tsx',
  ]) {
    const src = readComp(rel);
    assert.match(src, /isSherErpLiveModeActive/, `${rel} should gate preview/demo copy behind isSherErpLiveModeActive`);
  }

  for (const rel of [
    'reports/ReportSalesTrend.tsx',
    'reports/ReportAnalysis.tsx',
    'reports/ReportOverview.tsx',
  ]) {
    const src = readComp(rel);
    assert.match(src, /Live data/, `${rel} should emit Live data status in live mode`);
  }
});

test('Settings UI removes hidden Advanced toggles and provides Bangla SettingInfoTooltip explanations', () => {
  const readSettings = (rel) => readFileSync(
    new URL(`../frontend/hisabiq-ui/src/settings/${rel}`, import.meta.url),
    'utf8',
  );

  const uiSrc = readSettings('ui.tsx');
  assert.match(uiSrc, /export function SettingInfoTooltip/);
  assert.match(uiSrc, /data-settings-info-tooltip/);
  assert.match(uiSrc, /role="tooltip"/);

  const fieldsSrc = readSettings('fields.ts');
  assert.match(fieldsSrc, /hintBn\?:/);
  assert.match(fieldsSrc, /বিল ও রসিদের উপরে/);

  for (const rel of [
    'TenantSettingsPage.tsx',
    'magic/LiveSettingsSection.tsx',
    'magic/GeneralSettingsSection.tsx',
    'magic/interface/InterfaceSettings.tsx',
  ]) {
    const src = readSettings(rel);
    assert.doesNotMatch(src, /Show advanced options/, `${rel} should not hide fields behind Show advanced options`);
    assert.doesNotMatch(src, /More options/, `${rel} should not hide fields behind More options`);
    assert.doesNotMatch(src, /showNumberingAndReports/, `${rel} should keep document numbering always visible`);
  }

  for (const rel of [
    'magic/LiveSettingsSection.tsx',
    'magic/GeneralSettingsSection.tsx',
    'magic/interface/CapabilityRow.tsx',
  ]) {
    const src = readSettings(rel);
    assert.match(src, /SettingInfoTooltip/, `${rel} should render Bangla info tooltips`);
  }
});

test('PR1: Parties opening edit/delete, mobile bottom action sheet, slim mobile TopBar, and module FeedbackState empty states', () => {
  const readUi = (rel) => readFileSync(
    new URL(`../frontend/hisabiq-ui/src/${rel}`, import.meta.url),
    'utf8',
  );

  // Opening balance supports view, edit, and delete/reverse
  const partyActions = readUi('utils/partyActions.ts');
  assert.match(partyActions, /opening:\s*\{group:'accounts',actions:\['view','edit','delete'\]\}/);

  const partyStore = readUi('data/partyPreviewStore.ts');
  assert.match(partyStore, /isOpeningRecord/);

  const liveStore = readUi('integration/shererp-live-store.ts');
  assert.match(liveStore, /command\.type === 'reverse-source'/);

  // Mobile bottom action sheet for Party Ledger rows & slim mobile TopBar
  const rowActions = readUi('components/parties/PartyLedgerRowActions.tsx');
  assert.match(rowActions, /data-mobile-action-sheet/);
  assert.match(rowActions, /PartyActionSheet/);

  const topBar = readUi('components/layout/TopBar.tsx');
  assert.match(topBar, /hidden md:block[\s\S]*?<SababTopNavStrip \/>/);

  // Upgraded bilingual FeedbackState wired across active modules
  const feedback = readUi('components/FeedbackState.tsx');
  assert.match(feedback, /titleBn\?:/);
  assert.match(feedback, /secondaryAction\?:/);

  for (const rel of [
    'pages/Parties.tsx',
    'pages/Products.tsx',
    'pages/Purchases.tsx',
    'pages/Expenses.tsx',
    'pages/Daybook.tsx',
    'pages/Vendors.tsx',
    'pages/Quotations.tsx',
  ]) {
    const src = readUi(rel);
    assert.match(src, /<FeedbackState/, `${rel} should render bilingual FeedbackState for empty/no-results states`);
  }
});

test('PR2: Sales & Returns wire live return deletion, mobile bottom sheet, scrollbar-free tabs, and FeedbackState empty states', () => {
  const readUi = (rel) => readFileSync(
    new URL(`../frontend/hisabiq-ui/src/${rel}`, import.meta.url),
    'utf8',
  );

  const liveStore = readUi('integration/shererp-live-store.ts');
  assert.match(liveStore, /export function persistSherErpReturnDelete/);
  assert.match(liveStore, /\/api\/owner\/returns\/delete/);

  const salesSrc = readUi('pages/Sales.tsx');
  assert.match(salesSrc, /persistSherErpReturnDelete/);
  assert.match(salesSrc, /data-mobile-sales-sheet/);
  assert.match(salesSrc, /Delete \/ reverse return/);
  assert.doesNotMatch(salesSrc, /Return reversal is not connected/);
  assert.match(salesSrc, /\[scrollbar-width:none\]/);
  assert.match(salesSrc, /<FeedbackState/);
});

test('PR3: Purchases & Products wire live purchase delete, mobile action sheets, scrollbar-free tabs, and bilingual empty states', () => {
  const readUi = (rel) => readFileSync(
    new URL(`../frontend/hisabiq-ui/src/${rel}`, import.meta.url),
    'utf8',
  );

  const purchasesSrc = readUi('pages/Purchases.tsx');
  assert.match(purchasesSrc, /deleteSherErpRecordByModule/);
  assert.match(purchasesSrc, /moduleKey:\s*'purchase'/);
  assert.match(purchasesSrc, /data-mobile-purchase-sheet/);
  assert.doesNotMatch(purchasesSrc, /Purchase cancellation is not connected/);
  assert.match(purchasesSrc, /\[scrollbar-width:none\]/);
  assert.match(purchasesSrc, /No purchase returns yet/);

  const productsSrc = readUi('pages/Products.tsx');
  assert.match(productsSrc, /data-mobile-product-sheet/);
  assert.match(productsSrc, /\[scrollbar-width:none\]/);

  const inventoryViews = readUi('components/products/ProductInventoryViews.tsx');
  assert.match(inventoryViews, /<FeedbackState/);
  assert.match(inventoryViews, /isSherErpLiveModeActive/);

  const productSettings = readUi('components/products/ProductSettings.tsx');
  assert.match(productSettings, /\[scrollbar-width:none\]/);
  assert.match(productSettings, /isSherErpLiveModeActive/);
});

test('PR4: Finance, Daybook & Expenses wire live delete/cancel actions, mobile action sheets, scrollbar-free tabs, and bilingual empty states', () => {
  const readUi = (rel) => readFileSync(
    new URL(`../frontend/hisabiq-ui/src/${rel}`, import.meta.url),
    'utf8',
  );

  const daybookActions = readUi('components/daybook/DaybookActions.tsx');
  assert.match(daybookActions, /data-mobile-daybook-sheet/);
  assert.match(daybookActions, /canLiveDelete/);
  assert.match(daybookActions, /onDelete\(transaction\)/);

  const expensesSrc = readUi('pages/Expenses.tsx');
  assert.match(expensesSrc, /deleteSherErpRecordByModule/);
  assert.match(expensesSrc, /moduleKey:\s*'expense'/);
  assert.match(expensesSrc, /data-mobile-expense-sheet/);
  assert.match(expensesSrc, /\[scrollbar-width:none\]/);

  const financeSrc = readUi('pages/Finance.tsx');
  assert.match(financeSrc, /\[scrollbar-width:none\]/);
  assert.match(financeSrc, /<FeedbackState/);
  assert.match(financeSrc, /No transfers yet/);
  assert.match(financeSrc, /No cheques yet/);
});

test('Instant boot & zero-flash navigation: cache-first session/store boot, branded boot shell, route preloading, and delayed fallback', () => {
  const readUi = (rel) => readFileSync(
    new URL(`../frontend/hisabiq-ui/src/${rel}`, import.meta.url),
    'utf8',
  );

  const preloaders = readUi('navigation/routePreloaders.ts');
  assert.match(preloaders, /export function preloadRoute/);
  assert.match(preloaders, /export function preloadCoreRoutesOnIdle/);

  const navMenu = readUi('components/layout/ErpNavMenu.tsx');
  assert.match(navMenu, /preloadCoreRoutesOnIdle/);
  assert.match(navMenu, /preloadRoute\(/);

  const pageBoundary = readUi('components/layout/PageBoundary.tsx');
  assert.match(pageBoundary, /DelayedRouteFallback/);
  assert.doesNotMatch(pageBoundary, /Loading page…/);

  const liveStore = readUi('integration/shererp-live-store.ts');
  assert.match(liveStore, /export async function hydrateSherErpFromOfflineCache/);

  const sessionGate = readUi('integration/SherErpSessionGate.tsx');
  assert.match(sessionGate, /hydrateSherErpFromOfflineCache/);
  assert.match(sessionGate, /data-shererp-boot-shell/);
  assert.doesNotMatch(sessionGate, /Verifying your session/);

  const sessionProvider = readUi('integration/SessionProvider.tsx');
  assert.match(sessionProvider, /loadVerifiedSession/);
});

test('Two-phase live hydration: SherErpSessionGate wires onCriticalReady and live-store splits Phase 1 (6 critical) before Phase 2', () => {
  const sessionGate = readFileSync(
    new URL('../frontend/hisabiq-ui/src/integration/SherErpSessionGate.tsx', import.meta.url),
    'utf8',
  );
  assert.match(sessionGate, /onCriticalReady:/);

  const liveStore = readFileSync(
    new URL('../frontend/hisabiq-ui/src/integration/shererp-live-store.ts', import.meta.url),
    'utf8',
  );
  assert.match(liveStore, /Phase 1 \(Critical\)/);
  assert.match(liveStore, /Phase 2 \(Secondary\)/);
  assert.match(liveStore, /options\.onCriticalReady/);
});

test('PR5: Accounts, Warranty, Reconciliation, Quotations & VendorV2 gate live preview clutter, use scrollbar-free tabs, mobile warranty sheet, and FeedbackState', () => {
  const readUi = (rel) => readFileSync(
    new URL(`../frontend/hisabiq-ui/src/${rel}`, import.meta.url),
    'utf8',
  );

  const accounts = readUi('pages/Accounts.tsx');
  assert.match(accounts, /isSherErpLiveModeActive/);
  assert.match(accounts, /\[scrollbar-width:none\]/);
  assert.match(accounts, /<FeedbackState/);

  const warranty = readUi('pages/Warranty.tsx');
  assert.match(warranty, /data-mobile-warranty-sheet/);
  assert.match(warranty, /isSherErpLiveModeActive/);
  assert.match(warranty, /\[scrollbar-width:none\]/);
  assert.match(warranty, /<FeedbackState/);

  const reconciliation = readUi('pages/Reconciliation.tsx');
  assert.match(reconciliation, /\[scrollbar-width:none\]/);
  assert.match(reconciliation, /<FeedbackState/);
  assert.match(reconciliation, /!isSherErpLiveModeActive\(\) && <SourceDeleteAction/);

  const quotations = readUi('pages/Quotations.tsx');
  assert.match(quotations, /\(!liveMode \|\| quote\.status === 'Draft'\)/);

  const vendorV2 = readUi('pages/VendorV2.tsx');
  assert.match(vendorV2, /<FeedbackState/);
});

test('Live persistence fixes: tenant-safe sourceDeleteAuthority, desktop PartyDetail opening edit/delete, Product/Party operationId & stock adjust, and Daybook canonical filters', () => {
  const readUi = (rel) => readFileSync(
    new URL(`../frontend/hisabiq-ui/src/${rel}`, import.meta.url),
    'utf8',
  );

  const authority = readUi('deletion/authority.ts');
  assert.match(authority, /sourceTenantId\s*\?\?\s*state\.tenantId/);

  const partyDetail = readUi('components/parties/PartyDetail.tsx');
  assert.match(partyDetail, /row\.source==='opening'/);

  const liveStore = readUi('integration/shererp-live-store.ts');
  assert.match(liveStore, /export function persistSherErpStockAdjustment/);
  assert.match(liveStore, /sellingPrice:\s*cleanPrice\(product\.sellPrice\)/);
  assert.match(liveStore, /purchasePrice:\s*cleanPrice\(product\.purchasePrice\)/);
  assert.match(liveStore, /invalidateOfflineSnapshot\(\)/);
  assert.match(liveStore, /customerId:\s*sale\.customerId \|\| ''/);
  assert.match(liveStore, /if \(dateFrom\) payload\.dateFrom = dateFrom/);
  assert.match(liveStore, /if \(dateTo\) payload\.dateTo = dateTo/);
  assert.match(liveStore, /if \(query\) payload\.query = query/);

  const products = readUi('pages/Products.tsx');
  assert.match(products, /persistSherErpStockAdjustment/);

  const daybook = readUi('pages/Daybook.tsx');
  assert.match(daybook, /r\.referenceNo/);
  assert.match(daybook, /r\.bankIn/);
  assert.match(daybook, /r\.bankOut/);
});

test('Wave 3 UI refine loop: POS Tiles CartTable/TileQuantityControl avoid overflow and live review/checkout dialogs hide preview copy', () => {
  const readUi = (rel) => readFileSync(
    new URL(`../frontend/hisabiq-ui/src/${rel}`, import.meta.url),
    'utf8',
  );

  const tileCtrl = readUi('components/pos/TileQuantityControl.tsx');
  assert.doesNotMatch(tileCtrl, /min-w-\[205px\]/, 'TileQuantityControl must not use rigid 205px min-width that overflows CartTable');
  assert.match(tileCtrl, /w-full min-w-0/);

  const cartTable = readUi('components/pos/CartTable.tsx');
  assert.match(cartTable, /tileGrid/);
  assert.match(cartTable, /224px/);

  const checkout = readUi('components/pos/CheckoutPanel.tsx');
  assert.match(checkout, /isSherErpLiveModeActive\(\)\s*\?\s*''\s*:\s*` · \$\{text\('POS preview'/);

  const reviewDlg = readUi('components/TransactionReviewDialog.tsx');
  assert.match(reviewDlg, /isSherErpLiveModeActive/);
  assert.match(reviewDlg, /\(note \|\| !isSherErpLiveModeActive\(\)\)/);

  const purchaseEditor = readUi('pages/PurchaseEditor.tsx');
  assert.match(purchaseEditor, /isSherErpLiveModeActive/);
  assert.match(purchaseEditor, /'Confirm purchase'/);

  const purchaseSource = readUi('components/purchases/PurchaseSourceDialog.tsx');
  assert.match(purchaseSource, /liveMode\?text\('Confirm purchase'/);
});

test('Wave 6 ERP table 3-dot action polish: horizontal always-visible ActionMenuTrigger and sticky right action column across all [data-erp-table] tables', () => {
  const readUi = (rel) => readFileSync(
    new URL(`../frontend/hisabiq-ui/src/${rel}`, import.meta.url),
    'utf8',
  );

  const actionMenu = readUi('components/layout/ActionMenu.tsx');
  assert.doesNotMatch(actionMenu, /rotate-90/, 'ActionMenuTrigger must render clean horizontal 3-dots (···) without rotate-90');
  assert.match(actionMenu, /opacity-100/, 'ActionMenuTrigger must stay always visible');

  const tableComp = readUi('components/Table.tsx');
  assert.match(tableComp, /tableScrollRight/, 'Table wrapper must track horizontal scroll state for sticky right action divider');
  assert.match(tableComp, /addEventListener\('scroll'/);

  const css = readUi('index.css');
  assert.match(css, /\[data-erp-table\]:has\(/, 'index.css must style sticky right action column globally for all [data-erp-table] tables');
  assert.match(css, /position:\s*sticky/);
  assert.match(css, /right:\s*0/);
  assert.match(css, /data-table-scroll-right="true"/);
});
