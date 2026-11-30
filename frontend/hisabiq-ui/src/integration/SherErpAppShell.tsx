import { useEffect } from 'react';
import { Navigate, useLocation, useNavigate } from 'react-router-dom';
import {
  AlertTriangle,
  Building2,
  CloudOff,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Wifi,
  WifiOff,
} from 'lucide-react';
import { Sidebar } from '../components/layout/Sidebar';
import { TopBar } from '../components/layout/TopBar';
import { PageBoundary } from '../components/layout/PageBoundary';
import { Button } from '../components/Button';
import { TenantSettingsProvider, useTenantSettings } from '../settings/TenantSettingsProvider';
import { UserPreferencesProvider } from '../contexts/UserPreferencesContext';
import { useUiCopy } from '../i18n/useUiCopy';
import { useSession } from './SessionProvider.tsx';
import { resolveSherErpModule, SHERERP_GATED_FEATURES } from './moduleRegistry.ts';

/**
 * Phase 1 SherERP_Cloud Shell for HisabIQ React UI:
 * - Preserves the exact HisabIQ Sidebar, TopBar, Tailwind tokens, Bangla/English i18n, and responsiveness.
 * - Uses HttpOnly `__Host-shererp-owner-session` cookie auth via SessionProvider (`mode === 'shererp'`).
 * - Surfaces real online/offline + FIFO outbox status bar without ever mounting preview demo stores.
 * - Gates the 14 approved unavailable backend modules with honest bilingual notices.
 */
export function SherErpAppShell() {
  const { mode, snapshot } = useSession();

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
        <SherErpShellFrame />
      </UserPreferencesProvider>
    </TenantSettingsProvider>
  );
}

function SherErpOfflineBar() {
  const { offlineMode, offlineSync, syncEngine } = useSession();
  const { text } = useUiCopy();
  const isOnline = offlineSync ? offlineSync.isOnline && !offlineMode : !offlineMode;
  const pendingCount = offlineSync?.pendingCount ?? 0;
  const conflictCount = offlineSync?.conflictCount ?? 0;
  const syncing = offlineSync?.syncing ?? false;
  const pausedForAuth = offlineSync?.pausedForAuth ?? false;

  return (
    <div
      role="status"
      aria-live="polite"
      data-shererp-offline-bar=""
      data-online={isOnline ? 'true' : 'false'}
      className={
        'flex flex-wrap items-center justify-between gap-2 border-b px-3 py-1.5 text-xs sm:px-4 lg:px-6 ' +
        (!isOnline
          ? 'border-amber-300/70 bg-amber-50/90 text-amber-950 dark:border-amber-700/60 dark:bg-amber-950/50 dark:text-amber-100'
          : conflictCount > 0 || pausedForAuth
            ? 'border-red-300/70 bg-red-50/90 text-red-950 dark:border-red-700/60 dark:bg-red-950/50 dark:text-red-100'
            : 'border-border bg-card/80 text-ink-600')
      }
    >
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
              'Offline mode · Cached workspace active (Delete/Edit/Close Day/Settings locked)',
              'অফলাইন মোড · ক্যাশড ডেটা চালু (ডিলিট/এডিট/ক্লোজ ডে/সেটিংস বন্ধ)',
            )}
          </span>
        )}
        {pendingCount > 0 && (
          <span className="inline-flex items-center gap-1 rounded-full bg-amber-200/80 px-2 py-0.5 font-medium text-amber-950 dark:bg-amber-900/70 dark:text-amber-100">
            <CloudOff className="size-3" aria-hidden="true" />
            {text(`Pending sync: ${pendingCount}`, `সিঙ্ক বাকি: ${pendingCount}`)}
          </span>
        )}
        {conflictCount > 0 && (
          <span className="inline-flex items-center gap-1 rounded-full bg-red-200/80 px-2 py-0.5 font-medium text-red-950 dark:bg-red-900/70 dark:text-red-100">
            <AlertTriangle className="size-3" aria-hidden="true" />
            {text(`Conflicts: ${conflictCount}`, `সমস্যা: ${conflictCount}`)}
          </span>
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
            {moduleInfo.id === 'dashboard' ? (
              <SherErpDashboardOverview />
            ) : moduleInfo.status === 'unavailable' ? (
              <SherErpGatedModulePanel
                label={moduleInfo.label}
                bn={moduleInfo.bn}
                reason={moduleInfo.reason || 'This feature is not available in SherERP_Cloud backend yet.'}
                reasonBn={moduleInfo.reasonBn || 'এই সুবিধাটি এখনো SherERP_Cloud ব্যাকএন্ডে যুক্ত হয়নি।'}
              />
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
  if (snapshot.status !== 'authenticated') return null;

  return (
    <section
      aria-label={text('SherERP Cloud Workspace', 'SherERP ক্লাউড ওয়ার্কস্পেস')}
      data-shererp-dashboard=""
      className="mx-auto max-w-4xl space-y-5"
    >
      <header className="rounded-xl border border-border bg-card p-5 shadow-card">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0 space-y-1">
            <p className="inline-flex items-center gap-1.5 text-xs font-medium text-teal-700 dark:text-teal-300">
              <ShieldCheck className="size-4" aria-hidden="true" />
              {offlineMode
                ? text('SherERP Cloud · Offline Cached Session Active', 'SherERP ক্লাউড · অফলাইন সেশন চালু')
                : text('SherERP Cloud · Authenticated Owner Session', 'SherERP ক্লাউড · যাচাইকৃত মালিকের সেশন')}
            </p>
            <h1 className="text-xl font-semibold text-ink">{snapshot.businessName}</h1>
            <p className="text-[13px] text-ink-500">
              {snapshot.displayName} · {snapshot.roleName} · {snapshot.timezone}
            </p>
          </div>
          <a
            href="/app"
            className="inline-flex h-9 items-center rounded-lg border border-border bg-background px-3 text-xs font-medium text-ink transition-colors hover:bg-ink-50"
          >
            {text('Open Classic ERP (/app)', 'পুরোনো ইআরপি খুলুন (/app)')}
          </a>
        </div>
      </header>

      <div className="grid gap-4 sm:grid-cols-2">
        <div className="rounded-xl border border-border bg-card p-4 shadow-card">
          <div className="flex items-center gap-2 text-xs font-medium text-ink-500">
            <Building2 className="size-4 text-teal-600" aria-hidden="true" />
            {text('Phase 1 Foundation Status', 'ফেজ ১ ফাউন্ডেশন স্ট্যাটাস')}
          </div>
          <dl className="mt-3 space-y-2 text-[13px]">
            <div className="flex justify-between gap-2">
              <dt className="text-ink-500">{text('Auth Bridge', 'অথ ব্রিজ')}</dt>
              <dd className="font-medium text-ink">HttpOnly Cookie</dd>
            </div>
            <div className="flex justify-between gap-2">
              <dt className="text-ink-500">{text('Offline PWA', 'অফলাইন পিডব্লিউএ')}</dt>
              <dd className="font-medium text-ink">IndexedDB + SW</dd>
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
            {text('Gated Backend Capabilities', 'বন্ধ রাখা ব্যাকএন্ড সুবিধাসমূহ')}
          </div>
          <p className="mt-2 text-xs text-ink-500">
            {text(
              `${SHERERP_GATED_FEATURES.length} features present in HisabIQ UI are explicitly gated until built in SherERP_Cloud D1 backend. Demo data is disabled so no fake numbers appear.`,
              `ব্যাকএন্ডে না থাকা ${SHERERP_GATED_FEATURES.length}টি সুবিধা স্পষ্টভাবে বন্ধ রাখা হয়েছে। ভুল হিসাব এড়াতে নমুনা তথ্য বন্ধ আছে।`,
            )}
          </p>
        </div>
      </div>
    </section>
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
        {text('Not Available in Backend', 'ব্যাকএন্ডে অনুপলব্ধ')}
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
        {text('API Adapter Wiring — Phases 2–4', 'এপিআই সংযোগ — ফেজ ২–৪')}
      </p>
      <h1 className="mt-1 text-lg font-semibold text-ink">
        {label} <span className="font-bn text-sm font-normal text-ink-500">{bn}</span>
      </h1>
      <p className="mt-2 text-[13px] text-ink-600">
        {text(
          'Your SherERP_Cloud D1 backend API for this module is live, and the React adapter will connect in Phases 2–4. Until then, use Classic ERP (/app) for live writes.',
          'এই মডিউলের D1 ব্যাকএন্ড চালু আছে; রিঅ্যাক্ট অ্যাডাপ্টার ফেজ ২–৪-এ যুক্ত হবে। এর আগ পর্যন্ত লাইভ কাজের জন্য পুরোনো ইআরপি (/app) ব্যবহার করুন।',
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
