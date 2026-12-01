import { lazy, Suspense, useCallback, useEffect, useState } from 'react';
import { Navigate, useLocation, useNavigate } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowDownLeft,
  ArrowUpRight,
  Banknote,
  Building2,
  CloudOff,
  Package,
  ReceiptText,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  TrendingUp,
  Users,
  Wallet,
  Wifi,
  WifiOff,
} from 'lucide-react';
import { Sidebar } from '../components/layout/Sidebar';
import { TopBar } from '../components/layout/TopBar';
import { PageBoundary } from '../components/layout/PageBoundary';
import { Button } from '../components/Button';
import { TenantSettingsProvider, useTenantSettings } from '../settings/TenantSettingsProvider';
import { UserPreferencesProvider } from '../contexts/UserPreferencesContext';
import { CashSessionProvider } from '../contexts/CashSessionContext';
import { useUiCopy } from '../i18n/useUiCopy';
import { SherErpConnectedModeScope, useSession } from './SessionProvider.tsx';
import { resolveSherErpModule, SHERERP_GATED_FEATURES } from './moduleRegistry.ts';
import { installSherErpFetchBridge } from './shererp-api-bridge.ts';
import { registerSherErpProductsBridge } from './shererp-products-bridge.ts';
import { registerSherErpPartiesPurchasesBridge } from './shererp-parties-purchases-bridge.ts';
import { registerSherErpPosSalesBridge } from './shererp-pos-sales-bridge.ts';
import { registerSherErpFinanceSettingsBridge } from './shererp-finance-settings-bridge.ts';
import {
  fetchSherErpDashboard,
  type SherErpDashboardResult,
} from './shererp-dashboard-adapter.ts';

const ConnectedProductsWorkspace = lazy(() =>
  import('./ConnectedProductsWorkspace.tsx').then(m => ({ default: m.ConnectedProductsWorkspace })),
);
const ConnectedPosWorkspace = lazy(() =>
  import('./ConnectedPosWorkspace.tsx').then(m => ({ default: m.ConnectedPosWorkspace })),
);
const ConnectedSalesWorkspace = lazy(() =>
  import('./ConnectedSalesWorkspace.tsx').then(m => ({ default: m.ConnectedSalesWorkspace })),
);
const ConnectedPartiesWorkspace = lazy(() =>
  import('./ConnectedPartiesWorkspace.tsx').then(m => ({ default: m.ConnectedPartiesWorkspace })),
);
const ConnectedPurchasesWorkspace = lazy(() =>
  import('./ConnectedPurchasesWorkspace.tsx').then(m => ({ default: m.ConnectedPurchasesWorkspace })),
);
const ConnectedPurchaseEditorWorkspace = lazy(() =>
  import('./ConnectedPurchaseEditorWorkspace.tsx').then(m => ({ default: m.ConnectedPurchaseEditorWorkspace })),
);
const ConnectedFinanceWorkspace = lazy(() =>
  import('./ConnectedFinanceWorkspace.tsx').then(m => ({ default: m.ConnectedFinanceWorkspace })),
);
const ConnectedSettingsWorkspace = lazy(() =>
  import('./ConnectedSettingsWorkspace.tsx').then(m => ({ default: m.ConnectedSettingsWorkspace })),
);

function formatMoney(amount: number, symbol: string): string {
  const formatted = new Intl.NumberFormat('en-IN', {
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  }).format(Number.isFinite(amount) ? amount : 0);
  return `${symbol}${formatted}`;
}

function formatDhakaTime(ms: number | null): string {
  if (!ms) return '';
  try {
    return new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Dhaka',
      hour: '2-digit',
      minute: '2-digit',
      day: '2-digit',
      month: 'short',
    }).format(new Date(ms));
  } catch {
    return '';
  }
}

/**
 * SherERP_Cloud Shell for HisabIQ React UI:
 * - Preserves the exact HisabIQ Sidebar, TopBar, Tailwind tokens, Bangla/English i18n, and responsiveness.
 * - Uses HttpOnly `__Host-shererp-owner-session` cookie auth via SessionProvider (`mode === 'shererp'`).
 * - Installs the `/api/v1/*` & `/api/v2/*` -> `/api/owner/*` bridge and mounts untouched HisabIQ_ui workspaces.
 * - Surfaces real online/offline + FIFO outbox status bar with queue inspector without ever mounting preview demo stores.
 * - Shows a clean bilingual "Coming Soon" notice for features not yet in SherERP_Cloud backend.
 */
export function SherErpAppShell() {
  const { mode, snapshot, syncEngine } = useSession();

  useEffect(() => {
    if (mode !== 'shererp') return;
    const uninstallProducts = registerSherErpProductsBridge();
    const uninstallPartiesPurchases = registerSherErpPartiesPurchasesBridge();
    const uninstallPosSales = registerSherErpPosSalesBridge();
    const uninstallFinanceSettings = registerSherErpFinanceSettingsBridge();
    const uninstallFetch = installSherErpFetchBridge({ syncEngine });
    return () => {
      uninstallFetch();
      uninstallFinanceSettings();
      uninstallPosSales();
      uninstallPartiesPurchases();
      uninstallProducts();
    };
  }, [mode, syncEngine]);

  if (mode !== 'shererp') {
    return <Navigate to="/app/dashboard" replace />;
  }
  if (snapshot.status === 'authenticating') {
    return (
      <main role="status" aria-live="polite" className="flex min-h-screen items-center justify-center bg-background p-6 text-sm text-ink-600">
        Verifying your SherERP session… · আপনার সেশন যাচাই হচ্ছে…
      </main>
    );
  }
  if (snapshot.status !== 'authenticated') {
    return (
      <main role="status" className="flex min-h-screen flex-col items-center justify-center gap-4 bg-background p-6 text-center">
        <p className="text-sm font-medium text-ink">
          Owner sign-in required · মালিকের সাইন-ইন প্রয়োজন
        </p>
        <p className="max-w-md text-xs text-ink-500">
          Your SherERP session is not active. Sign in with Google at the Owner portal to continue.
        </p>
        <Button type="button" size="sm" onClick={() => { window.location.assign('/'); }}>
          Go to Owner Sign-in
        </Button>
      </main>
    );
  }

  return (
    <TenantSettingsProvider pollAuthority={false}>
      <UserPreferencesProvider>
        <CashSessionProvider>
          <SherErpShellFrame />
        </CashSessionProvider>
      </UserPreferencesProvider>
    </TenantSettingsProvider>
  );
}

function SherErpOfflineBar() {
  const { offlineMode, offlineSync, syncEngine } = useSession();
  const { text } = useUiCopy();
  const [showOutbox, setShowOutbox] = useState(false);
  const isOnline = offlineSync ? offlineSync.isOnline && !offlineMode : !offlineMode;
  const pendingCount = offlineSync?.pendingCount ?? 0;
  const conflictCount = offlineSync?.conflictCount ?? 0;
  const syncing = offlineSync?.syncing ?? false;
  const pausedForAuth = offlineSync?.pausedForAuth ?? false;
  const items = offlineSync?.items ?? [];

  return (
    <div
      role="status"
      aria-live="polite"
      data-shererp-offline-bar=""
      data-online={isOnline ? 'true' : 'false'}
      data-pending-count={String(pendingCount)}
      className={
        'border-b text-xs ' +
        (!isOnline
          ? 'border-amber-300/70 bg-amber-50/90 text-amber-950 dark:border-amber-700/60 dark:bg-amber-950/50 dark:text-amber-100'
          : conflictCount > 0 || pausedForAuth
            ? 'border-red-300/70 bg-red-50/90 text-red-950 dark:border-red-700/60 dark:bg-red-950/50 dark:text-red-100'
            : 'border-border bg-card/80 text-ink-600')
      }
    >
      <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5 sm:px-4 lg:px-6">
        <div className="flex flex-wrap items-center gap-2">
          {isOnline ? (
            <span className="inline-flex items-center gap-1.5 font-medium text-teal-700 dark:text-teal-300">
              <Wifi className="size-3.5" aria-hidden="true" />
              {text('Online · Cloudflare D1 connected', 'অনলাইন · ক্লাউডফ্লেয়ার ডি১ সংযুক্ত')}
            </span>
          ) : (
            <span className="inline-flex items-center gap-1.5 font-medium">
              <WifiOff className="size-3.5" aria-hidden="true" />
              {text(
                'Offline mode · Main Counter local-first ledger active (Close Day/Settings locked)',
                'অফলাইন মোড · মেইন কাউন্টার লোকাল লেজার চালু (ক্লোজ ডে/সেটিংস বন্ধ)',
              )}
            </span>
          )}
          {pendingCount > 0 && (
            <button
              type="button"
              onClick={() => setShowOutbox(v => !v)}
              data-shererp-pending-badge=""
              className="inline-flex items-center gap-1 rounded-full bg-amber-200/80 px-2 py-0.5 font-medium text-amber-950 hover:bg-amber-300/80 dark:bg-amber-900/70 dark:text-amber-100"
            >
              <CloudOff className="size-3" aria-hidden="true" />
              {text(`Pending sync: ${pendingCount}`, `সিঙ্ক বাকি: ${pendingCount}`)}
            </button>
          )}
          {conflictCount > 0 && (
            <button
              type="button"
              onClick={() => setShowOutbox(v => !v)}
              className="inline-flex items-center gap-1 rounded-full bg-red-200/80 px-2 py-0.5 font-medium text-red-950 dark:bg-red-900/70 dark:text-red-100"
            >
              <AlertTriangle className="size-3" aria-hidden="true" />
              {text(`Conflicts: ${conflictCount}`, `সমস্যা: ${conflictCount}`)}
            </button>
          )}
          {pausedForAuth && (
            <span className="font-medium">
              {text('Sign in again to resume sync', 'সিঙ্ক চালু করতে পুনরায় সাইন-ইন করুন')}
            </span>
          )}
        </div>
        <div className="flex items-center gap-2">
          {isOnline && syncEngine && (pendingCount > 0 || syncing) && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={syncing}
              className="h-7 gap-1 px-2 text-xs"
              onClick={() => { void syncEngine.syncNow(); }}
            >
              <RefreshCw className={'size-3 ' + (syncing ? 'animate-spin' : '')} aria-hidden="true" />
              {syncing ? text('Syncing…', 'সিঙ্ক হচ্ছে…') : text('Sync now', 'এখনই সিঙ্ক করুন')}
            </Button>
          )}
          <a
            href="/app"
            className="text-xs font-medium text-teal-700 underline-offset-2 hover:underline dark:text-teal-300"
          >
            {text('Classic ERP (/app)', 'পুরোনো ইআরপি (/app)')}
          </a>
        </div>
      </div>

      {showOutbox && items.length > 0 && (
        <div data-shererp-outbox-drawer="" className="border-t border-border bg-background/90 px-3 py-2 sm:px-4 lg:px-6">
          <p className="mb-1.5 text-[11px] font-semibold text-ink">
            {text('FIFO Offline Sync Outbox', 'অফলাইন সিঙ্ক তালিকা (FIFO)')}
          </p>
          <ul className="space-y-1 text-[11px]">
            {items.map(item => (
              <li key={item.operationId} className="flex flex-wrap items-center justify-between gap-2 rounded border border-border bg-card px-2 py-1">
                <span className="font-mono text-ink">{item.endpoint}</span>
                <span className="text-ink-500">
                  {item.status}
                  {item.lastError ? ` · ${item.lastError}` : ''}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

function SherErpShellFrame() {
  const { pathname, search } = useLocation();
  const { snapshot } = useSession();
  const { personal } = useTenantSettings();
  const { text, language } = useUiCopy();

  useEffect(() => {
    document.documentElement.lang = language === 'Bangla' ? 'bn' : 'en';
    return () => {
      document.documentElement.lang = 'en';
    };
  }, [language]);

  if (snapshot.status !== 'authenticated') return null;

  if (pathname === '/app' || pathname === '/app/') {
    return <Navigate to="/app/dashboard" replace />;
  }

  const moduleInfo = resolveSherErpModule(pathname, search);
  const principalKey = `shererp:${snapshot.tenantId}:${snapshot.userId}`;

  return (
    <div
      data-density={personal.density}
      data-shererp-app-shell=""
      data-connected-tenant={snapshot.tenantId}
      className="erp-workspace flex min-h-screen w-full bg-background"
    >
      <a
        href="#erp-main"
        onClick={(event) => {
          event.preventDefault();
          document.getElementById('erp-main')?.focus();
        }}
        className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-[200] focus:rounded-md focus:bg-card focus:p-3 focus:text-ink"
      >
        {text('Skip to workspace', 'কাজের জায়গায় যান')}
      </a>
      <Sidebar />
      <div className="flex min-w-0 flex-1 flex-col">
        <TopBar />
        <SherErpOfflineBar />
        <main id="erp-main" tabIndex={-1} className="min-w-0 flex-1 px-3 py-4 sm:px-4 sm:py-5 lg:px-6">
          <PageBoundary key={principalKey}>
            {moduleInfo.status === 'unavailable' ? (
              <SherErpGatedModulePanel
                label={moduleInfo.label}
                bn={moduleInfo.bn}
                reason={moduleInfo.reason || 'This feature is coming soon to SherERP_Cloud.'}
                reasonBn={moduleInfo.reasonBn || 'এই সুবিধাটি শীঘ্রই SherERP_Cloud-এ যুক্ত হচ্ছে।'}
              />
            ) : moduleInfo.id === 'dashboard' ? (
              <SherErpDashboardOverview />
            ) : moduleInfo.id === 'products' ? (
              <SherErpConnectedModeScope>
                <Suspense fallback={<div className="p-6 text-xs text-ink-500">{text('Loading Products…', 'পণ্য লোড হচ্ছে…')}</div>}>
                  <ConnectedProductsWorkspace />
                </Suspense>
              </SherErpConnectedModeScope>
            ) : moduleInfo.id === 'pos' ? (
              <SherErpConnectedModeScope>
                <Suspense fallback={<div className="p-6 text-xs text-ink-500">{text('Loading POS…', 'পিওএস লোড হচ্ছে…')}</div>}>
                  <ConnectedPosWorkspace />
                </Suspense>
              </SherErpConnectedModeScope>
            ) : moduleInfo.id === 'sales' ? (
              <SherErpConnectedModeScope>
                <Suspense fallback={<div className="p-6 text-xs text-ink-500">{text('Loading Sales…', 'বিক্রি লোড হচ্ছে…')}</div>}>
                  <ConnectedSalesWorkspace />
                </Suspense>
              </SherErpConnectedModeScope>
            ) : moduleInfo.id === 'parties' ? (
              <SherErpConnectedModeScope>
                <Suspense fallback={<div className="p-6 text-xs text-ink-500">{text('Loading Parties…', 'পার্টি লোড হচ্ছে…')}</div>}>
                  <ConnectedPartiesWorkspace />
                </Suspense>
              </SherErpConnectedModeScope>
            ) : moduleInfo.id === 'purchases' ? (
              <SherErpConnectedModeScope>
                <Suspense fallback={<div className="p-6 text-xs text-ink-500">{text('Loading Purchases…', 'ক্রয় লোড হচ্ছে…')}</div>}>
                  {pathname === '/app/purchases/new' || pathname === '/app/purchases/new/' ? (
                    <ConnectedPurchaseEditorWorkspace />
                  ) : (
                    <ConnectedPurchasesWorkspace />
                  )}
                </Suspense>
              </SherErpConnectedModeScope>
            ) : moduleInfo.id === 'finance' || moduleInfo.id === 'counter' || moduleInfo.id === 'accounts' ? (
              <SherErpConnectedModeScope>
                <Suspense fallback={<div className="p-6 text-xs text-ink-500">{text('Loading Finance…', 'ফাইন্যান্স লোড হচ্ছে…')}</div>}>
                  <ConnectedFinanceWorkspace
                    initialSection={moduleInfo.id === 'counter' ? 'counter' : 'accounts'}
                  />
                </Suspense>
              </SherErpConnectedModeScope>
            ) : moduleInfo.id === 'settings' ? (
              <SherErpConnectedModeScope>
                <Suspense fallback={<div className="p-6 text-xs text-ink-500">{text('Loading Settings…', 'সেটিংস লোড হচ্ছে…')}</div>}>
                  <ConnectedSettingsWorkspace embedded />
                </Suspense>
              </SherErpConnectedModeScope>
            ) : (
              <SherErpWiringPendingPanel
                label={moduleInfo.label}
                bn={moduleInfo.bn}
              />
            )}
          </PageBoundary>
        </main>
      </div>
    </div>
  );
}

function SherErpDashboardOverview() {
  const { snapshot, offlineMode } = useSession();
  const { text } = useUiCopy();
  const [loading, setLoading] = useState(true);
  const [result, setResult] = useState<SherErpDashboardResult | null>(null);

  const loadDashboard = useCallback(async () => {
    setLoading(true);
    const next = await fetchSherErpDashboard({
      isOnline: () => !offlineMode && (typeof navigator === 'undefined' ? true : navigator.onLine !== false),
    });
    setResult(next);
    setLoading(false);
  }, [offlineMode]);

  useEffect(() => {
    void loadDashboard();
  }, [loadDashboard]);

  if (snapshot.status !== 'authenticated') return null;

  const stats = result?.data ?? null;
  const currency = stats?.currencySymbol || '৳';
  const source = result?.source ?? (loading ? 'loading' : 'empty-offline');
  const savedStamp = formatDhakaTime(result?.updatedAtMs ?? null);

  return (
    <section
      aria-label={text('SherERP Cloud Workspace', 'SherERP ক্লাউড ওয়ার্কস্পেস')}
      data-shererp-dashboard=""
      data-shererp-dashboard-source={source}
      className="mx-auto max-w-6xl space-y-5"
    >
      <header className="rounded-xl border border-border bg-card p-5 shadow-card">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0 space-y-1">
            <p className="inline-flex items-center gap-1.5 text-xs font-medium text-teal-700 dark:text-teal-300">
              <ShieldCheck className="size-4" aria-hidden="true" />
              {offlineMode || source === 'offline-cache'
                ? text('SherERP Cloud · Offline Cached Session Active', 'SherERP ক্লাউড · অফলাইন সেশন চালু')
                : text('SherERP Cloud · Authenticated Owner Session', 'SherERP ক্লাউড · যাচাইকৃত মালিকের সেশন')}
            </p>
            <h1 className="text-xl font-semibold text-ink">{snapshot.businessName}</h1>
            <p className="text-[13px] text-ink-500">
              {snapshot.displayName} · {snapshot.roleName} · {snapshot.timezone}
              {savedStamp ? ` · ${text('Updated', 'আপডেট')}: ${savedStamp}` : ''}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {!offlineMode && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={loading}
                className="gap-1.5"
                onClick={() => { void loadDashboard(); }}
              >
                <RefreshCw className={'size-3.5 ' + (loading ? 'animate-spin' : '')} aria-hidden="true" />
                {text('Refresh', 'রিফ্রেশ')}
              </Button>
            )}
            <a
              href="/app"
              className="inline-flex h-9 items-center rounded-lg border border-border bg-background px-3 text-xs font-medium text-ink transition-colors hover:bg-ink-50"
            >
              {text('Open Classic ERP (/app)', 'পুরোনো ইআরপি খুলুন (/app)')}
            </a>
          </div>
        </div>
      </header>

      {loading && !stats ? (
        <div role="status" className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {[0, 1, 2, 3].map(idx => (
            <div key={idx} className="h-24 animate-pulse rounded-xl border border-border bg-card p-4 shadow-card" />
          ))}
        </div>
      ) : stats ? (
        <>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4" data-shererp-kpi-grid="daily">
            <KpiTile
              testId="today-sales"
              icon={<TrendingUp className="size-4 text-teal-600" aria-hidden="true" />}
              label={text("Today's Sales", 'আজকের বিক্রি')}
              value={formatMoney(stats.todaySalesTotal, currency)}
              sub={text('Net of returns', 'ফেরত বাদে নিট')}
            />
            <KpiTile
              testId="today-collection"
              icon={<ArrowDownLeft className="size-4 text-emerald-600" aria-hidden="true" />}
              label={text("Today's Collection", 'আজকের আদায়')}
              value={formatMoney(stats.todayCollectionTotal, currency)}
              sub={text('Cash sales + customer receipts', 'নগদ বিক্রি + ক্রেতা আদায়')}
            />
            <KpiTile
              testId="today-purchase"
              icon={<ReceiptText className="size-4 text-sky-600" aria-hidden="true" />}
              label={text("Today's Purchases", 'আজকের ক্রয়')}
              value={formatMoney(stats.todayPurchaseTotal, currency)}
              sub={text('Supplier bills today', 'আজকের সরবরাহকারী বিল')}
            />
            <KpiTile
              testId="today-expense"
              icon={<ArrowUpRight className="size-4 text-amber-600" aria-hidden="true" />}
              label={text("Today's Expenses", 'আজকের খরচ')}
              value={formatMoney(stats.todayExpenseTotal, currency)}
              sub={text('Cash & bank expenses', 'নগদ ও ব্যাংক খরচ')}
            />
          </div>

          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3" data-shererp-kpi-grid="balances">
            <KpiTile
              testId="cash-balance"
              icon={<Banknote className="size-4 text-teal-600" aria-hidden="true" />}
              label={text('Cash Balance', 'নগদ স্থিতি')}
              value={formatMoney(stats.cashBalance, currency)}
              sub={text('Active drawer / cash book', 'সক্রিয় ক্যাশ বুক')}
            />
            <KpiTile
              testId="due-receivable"
              icon={<Users className="size-4 text-indigo-600" aria-hidden="true" />}
              label={text('Customer Receivable', 'ক্রেতার বকেয়া')}
              value={formatMoney(stats.dueReceivable, currency)}
              sub={text('Customer accounts only', 'শুধুমাত্র ক্রেতা হিসাব')}
            />
            <KpiTile
              testId="supplier-payable"
              icon={<Wallet className="size-4 text-rose-600" aria-hidden="true" />}
              label={text('Supplier Payable', 'সরবরাহকারীর পাওনা')}
              value={formatMoney(stats.supplierPayable, currency)}
              sub={text('Supplier accounts only', 'শুধুমাত্র সরবরাহকারী হিসাব')}
            />
            <KpiTile
              testId="borrower-receivable"
              icon={<ArrowDownLeft className="size-4 text-cyan-600" aria-hidden="true" />}
              label={text('Borrower Receivable', 'ঋণগ্রহীতার পাওনা')}
              value={formatMoney(stats.borrowerReceivable, currency)}
              sub={text('Finance borrowers (distinct role)', 'ফাইন্যান্স ঋণগ্রহীতা')}
            />
            <KpiTile
              testId="outstanding-loan"
              icon={<ArrowUpRight className="size-4 text-orange-600" aria-hidden="true" />}
              label={text('Outstanding Loan', 'বকেয়া ঋণ')}
              value={formatMoney(stats.outstandingLoan, currency)}
              sub={text('Finance lenders (distinct role)', 'ফাইন্যান্স ঋণদাতা')}
            />
            <KpiTile
              testId="low-stock-count"
              icon={<Package className="size-4 text-amber-600" aria-hidden="true" />}
              label={text('Low Stock Items', 'কম স্টকের পণ্য')}
              value={String(stats.lowStockCount)}
              sub={text('Products at or below threshold', 'সর্বনিম্ন সীমার নিচে')}
            />
          </div>
        </>
      ) : (
        <div role="status" className="rounded-xl border border-border bg-card p-5 text-[13px] text-ink-600 shadow-card">
          {source === 'unauthorized'
            ? text('Your Owner session expired. Sign in again to load live dashboard metrics.', 'আপনার সেশনের মেয়াদ শেষ হয়েছে। লাইভ ডেটা দেখতে আবার সাইন-ইন করুন।')
            : source === 'empty-offline'
              ? text('No offline dashboard snapshot has been cached on this device yet. Connect once to sync.', 'এই ডিভাইসে এখনো অফলাইন ড্যাশবোর্ড স্ন্যাপশট সেভ হয়নি। একবার অনলাইনে সংযুক্ত হন।')
              : (result?.error || text('Could not load dashboard metrics right now.', 'ড্যাশবোর্ডের তথ্য লোড করা যায়নি।'))}
        </div>
      )}

      <div className="grid gap-4 sm:grid-cols-2">
        <div className="rounded-xl border border-border bg-card p-4 shadow-card">
          <div className="flex items-center gap-2 text-xs font-medium text-ink-500">
            <Building2 className="size-4 text-teal-600" aria-hidden="true" />
            {text('Live Foundation & Offline Cache', 'লাইভ ফাউন্ডেশন ও অফলাইন ক্যাশ')}
          </div>
          <dl className="mt-3 space-y-2 text-[13px]">
            <div className="flex justify-between gap-2">
              <dt className="text-ink-500">{text('Data Source', 'ডেটা উৎস')}</dt>
              <dd className="font-medium text-ink">
                {source === 'live'
                  ? text('Live Cloudflare D1', 'লাইভ ক্লাউডফ্লেয়ার ডি১')
                  : source === 'offline-cache'
                    ? text('IndexedDB Offline Snapshot', 'অফলাইন স্ন্যাপশট (IndexedDB)')
                    : text('Awaiting sync', 'সিঙ্কের অপেক্ষায়')}
              </dd>
            </div>
            <div className="flex justify-between gap-2">
              <dt className="text-ink-500">{text('Auth & PWA', 'অথ ও পিডব্লিউএ')}</dt>
              <dd className="font-medium text-ink">HttpOnly Cookie · IndexedDB + SW</dd>
            </div>
            <div className="flex justify-between gap-2">
              <dt className="text-ink-500">{text('Enabled Backend Modules', 'সক্রিয় ব্যাকএন্ড মডিউল')}</dt>
              <dd className="font-medium text-ink">{snapshot.features.length}</dd>
            </div>
          </dl>
        </div>

        <div className="rounded-xl border border-border bg-card p-4 shadow-card">
          <div className="flex items-center gap-2 text-xs font-medium text-ink-500">
            <ShieldAlert className="size-4 text-amber-600" aria-hidden="true" />
            {text('Coming Soon Modules', 'শীঘ্রই আসছে')}
          </div>
          <p className="mt-2 text-xs text-ink-500">
            {text(
              `${SHERERP_GATED_FEATURES.length} features present in HisabIQ UI are marked Coming Soon until built in SherERP_Cloud D1 backend. Demo data is disabled so no fake numbers appear.`,
              `ব্যাকএন্ডে এখনো যুক্ত না হওয়া ${SHERERP_GATED_FEATURES.length}টি সুবিধা "শীঘ্রই আসছে" হিসেবে রাখা হয়েছে। ভুল হিসাব এড়াতে নমুনা তথ্য বন্ধ আছে।`,
            )}
          </p>
        </div>
      </div>
    </section>
  );
}

function KpiTile({
  testId,
  icon,
  label,
  value,
  sub,
}: {
  testId: string;
  icon: JSX.Element;
  label: string;
  value: string;
  sub: string;
}) {
  return (
    <div
      data-shererp-kpi={testId}
      className="rounded-xl border border-border bg-card p-4 shadow-card"
    >
      <div className="flex items-center justify-between gap-2 text-xs font-medium text-ink-500">
        <span className="truncate">{label}</span>
        {icon}
      </div>
      <p className="mt-2 text-xl font-semibold tabular-nums text-ink">{value}</p>
      <p className="mt-1 truncate text-[11px] text-ink-500">{sub}</p>
    </div>
  );
}

function SherErpGatedModulePanel({
  label,
  bn,
  reason,
  reasonBn,
}: {
  label: string;
  bn: string;
  reason: string;
  reasonBn: string;
}) {
  const { text } = useUiCopy();
  const navigate = useNavigate();
  return (
    <section
      role="status"
      data-shererp-gated-module=""
      className="mx-auto max-w-xl rounded-xl border border-border bg-card p-6 text-center shadow-card"
    >
      <p className="text-xs font-medium uppercase tracking-wider text-amber-700 dark:text-amber-300">
        {text('Coming Soon', 'শীঘ্রই আসছে')}
      </p>
      <h1 className="mt-1 text-lg font-semibold text-ink">
        {label} <span className="font-bn text-sm font-normal text-ink-500">{bn}</span>
      </h1>
      <p className="mt-2 text-[13px] text-ink-600">
        {text(reason, reasonBn)}
      </p>
      <div className="mt-5 flex flex-wrap justify-center gap-2">
        <Button type="button" size="sm" onClick={() => navigate('/app/dashboard')}>
          {text('Back to Dashboard', 'ড্যাশবোর্ডে ফিরুন')}
        </Button>
      </div>
    </section>
  );
}

function SherErpWiringPendingPanel({ label, bn }: { label: string; bn: string }) {
  const { text } = useUiCopy();
  const navigate = useNavigate();
  return (
    <section
      role="status"
      data-shererp-pending-adapter=""
      className="mx-auto max-w-xl rounded-xl border border-border bg-card p-6 text-center shadow-card"
    >
      <p className="text-xs font-medium uppercase tracking-wider text-teal-700 dark:text-teal-300">
        {text('Coming Soon · Connecting Live API', 'শীঘ্রই আসছে · লাইভ এপিআই সংযোগ')}
      </p>
      <h1 className="mt-1 text-lg font-semibold text-ink">
        {label} <span className="font-bn text-sm font-normal text-ink-500">{bn}</span>
      </h1>
      <p className="mt-2 text-[13px] text-ink-600">
        {text(
          'Your SherERP_Cloud D1 backend API for this module is live, and the exact HisabIQ UI workspace is being connected next.',
          'এই মডিউলের D1 ব্যাকএন্ড চালু আছে; HisabIQ-এর মূল ইউআই পরবর্তী ধাপে সংযুক্ত হচ্ছে।',
        )}
      </p>
      <div className="mt-5 flex flex-wrap justify-center gap-2">
        <Button type="button" size="sm" onClick={() => navigate('/app/dashboard')}>
          {text('Back to Dashboard', 'ড্যাশবোর্ডে ফিরুন')}
        </Button>
        <a
          href="/app"
          className="inline-flex h-9 items-center rounded-lg border border-border bg-background px-3 text-xs font-medium text-ink transition-colors hover:bg-ink-50"
        >
          {text('Open Classic ERP (/app)', 'পুরোনো ইআরপি খুলুন (/app)')}
        </a>
      </div>
    </section>
  );
}
