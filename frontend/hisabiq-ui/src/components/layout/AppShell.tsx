import '../../styles/erp-table-wave7.css';
import '../../styles/theme-presets.css';
import {ModuleSettingsEntry} from '../../settings/ModuleSettingsEntry';
import { useEffect } from "react";
import { motion, useReducedMotion } from 'framer-motion';
import { Outlet, useLocation } from "react-router-dom";
import { PageBoundary } from './PageBoundary';
import { Sidebar } from "./Sidebar";
import { TopBar } from "./TopBar";
import { CashSessionDialog } from "./CashSessionDialog";
import { CashSessionProvider } from "../../contexts/CashSessionContext";
import {
  TenantSettingsProvider,
  useTenantSettings,
} from "../../settings/TenantSettingsProvider";
import { UserPreferencesProvider } from "../../contexts/UserPreferencesContext";
import { useUiCopy } from '../../i18n/useUiCopy';
import { sababModuleEntry } from '../../motion/sababMotion';
import { reconcileBodyScrollLock } from '../../utils/bodyScrollLock';
import { useSummaryCardStyle } from '../../utils/useSummaryCardStyle';
import { useThemePalette } from '../../utils/useThemePalette';
import { SubscriptionLifecycleBanner, TenantPortalProvider } from '../../tenant-portal';

function Workspace() {
  const { personal, warning } = useTenantSettings();
  const { text, language } = useUiCopy();
  const { pathname } = useLocation();
  const reducedMotion = useReducedMotion();
  const [summaryCardStyle] = useSummaryCardStyle();
  const [themePalette] = useThemePalette();
  // Match Sabab SIS: one entrance on module changes, not on tab/query changes.
  const moduleKey = pathname.split('/').filter(Boolean)[1] ?? 'dashboard';
  // Screen readers need the actual document language, not just translated labels.
  // The ERP owns this while mounted; the SaaS shell retains English on exit.
  useEffect(() => {
    document.documentElement.lang = language === "Bangla" ? "bn" : "en";
    return () => { document.documentElement.lang = "en"; };
  }, [language]);
  // Guard against stuck scroll/pointer locks after route changes, viewport resizes, or interrupted modal exits.
  useEffect(() => {
    reconcileBodyScrollLock();
    const timer = window.setTimeout(() => { reconcileBodyScrollLock(); }, 320);
    return () => window.clearTimeout(timer);
  }, [pathname]);
  useEffect(() => {
    const heal = () => { reconcileBodyScrollLock(); };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') reconcileBodyScrollLock();
    };
    window.addEventListener('resize', heal);
    window.addEventListener('focus', heal);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('resize', heal);
      window.removeEventListener('focus', heal);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, []);
  return (
    <UserPreferencesProvider>
      <CashSessionProvider>
        <div
          data-density={personal.density}
          data-card-style={summaryCardStyle}
          data-palette={themePalette}
          data-clarity-mask="true"
          className="erp-workspace flex min-h-screen w-full bg-background"
        >
          <a href="#erp-main" data-clarity-unmask="true" onClick={event=>{event.preventDefault();document.getElementById('erp-main')?.focus();}} className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-[200] focus:rounded-md focus:bg-card focus:p-3 focus:text-ink">{text('Skip to workspace','কাজের জায়গায় যান')}</a>
          <Sidebar />
          <div className="flex min-w-0 flex-1 flex-col">
            <TopBar />
            <main id="erp-main" tabIndex={-1} data-clarity-mask="true" className="min-w-0 flex-1 px-3 py-4 sm:px-4 sm:py-5 lg:px-6">
              {warning && (
                <p
                  role="alert"
                  className="mb-4 rounded-lg bg-warning-bg p-3 text-sm text-warning"
                >
                  {warning}
                </p>
              )}
              <SubscriptionLifecycleBanner />
              <ModuleSettingsEntry>
                <motion.div
                  key={moduleKey}
                  data-erp-module-motion=""
                  data-motion-module={moduleKey}
                  initial={reducedMotion ? false : sababModuleEntry.initial}
                  animate={sababModuleEntry.animate}
                  transition={reducedMotion ? { duration: 0 } : sababModuleEntry.transition}
                >
                  <PageBoundary><Outlet /></PageBoundary>
                </motion.div>
              </ModuleSettingsEntry>
            </main>
          </div>
        </div>
        <CashSessionDialog />
      </CashSessionProvider>
    </UserPreferencesProvider>
  );
}

export function AppShell() {
  return (
    <TenantSettingsProvider>
      <TenantPortalProvider>
        <Workspace />
      </TenantPortalProvider>
    </TenantSettingsProvider>
  );
}
