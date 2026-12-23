import { useEffect, useRef, useState, type FormEvent } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import {
  Bell,
  Building2,
  Calculator as CalculatorIcon,
  ChevronDown,
  KeyRound,
  Lock,
  LogOut,
  Plus,
  Settings,
  User,
  Wallet,
  Languages,
  Menu,
  X } from
'lucide-react';
import { ThemePicker } from './ThemePicker';
import { Button } from '../Button';
import { Input } from '../Input';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '../Dialog';
import { FloatingPanel } from './FloatingPanel';
import { Calculator } from './Calculator';
import { ErpNavMenu } from './ErpNavMenu';
import { SababTopNavStrip } from './SababTopNavStrip';
import { GlobalSearchBox } from './GlobalSearchBox';
import { LogoMark } from '../brand/Logo';
import { useTenantSettings } from '../../settings/TenantSettingsProvider';
import { useOptionalCashSession } from '../../contexts/CashSessionContext';
import { notifications } from '../../data/dashboard';
import { persistSherErpAlertAcknowledge } from '../../integration/shererp-live-store.ts';
import { taka } from '../../utils/currency';
import { useUiCopy } from '../../i18n/useUiCopy';
import { lockBodyScroll } from '../../utils/bodyScrollLock';
import { useSession } from '../../integration/SessionProvider.tsx';
import { configurePin, listMyTenants, type TenantMembershipSummary } from '../../integration/auth.ts';
import { ApiError } from '../../integration/errors.ts';
import { MultiShopMenuSection } from '../../tenant-portal';

const normalizeDigits = (value: string) =>
  value.replace(/[০-৯]/g, digit => String('০১২৩৪৫৬৭৮৯'.indexOf(digit))).replace(/\D/g, '').slice(0, 6);

const ROLE_BANGLA: Record<string, string> = {
  owner: 'মালিক',
  cashier: 'ক্যাশিয়ার',
  manager: 'ম্যানেজার',
  administrator: 'অ্যাডমিনিস্ট্রেটর',
  admin: 'অ্যাডমিন',
  staff: 'কর্মী',
};

const QUICK_LANGUAGE_OPTIONS = [
  { value: 'English', shortLabel: 'EN', ariaLabel: 'English' },
  { value: 'English + Bangla', shortLabel: 'EN + বাং', ariaLabel: 'English + বাংলা' },
  { value: 'Bangla', shortLabel: 'বাংলা', ariaLabel: 'বাংলা' },
] as const;

function formatRoleLabel(role: string, text: (en: string, bn: string) => string): string {
  const trimmed = role.trim();
  if (!trimmed) return text('Owner', 'মালিক');
  const bn = ROLE_BANGLA[trimmed.toLowerCase()];
  return bn ? text(trimmed, bn) : trimmed;
}

/** Presentation copy for static, preview-only notification fixtures. */
const notificationBangla: Record<string, { title: string; body: string; time: string }> = {
  n1: { title: 'Gate Valve ¾" এর স্টক কম', body: '4 পিস আছে · সর্বনিম্ন 10', time: '12 মিনিট আগে' },
  n2: { title: 'bKash পেমেন্ট পাওয়া গেছে', body: 'Nur Enterprise INV-000239 এর জন্য ৳6,000 দিয়েছে', time: '1 ঘণ্টা আগে' },
  n3: { title: 'সরবরাহকারীর বিল আগামীকাল দিতে হবে', body: 'Karim Traders · PUR-000118 · ৳58,600', time: '3 ঘণ্টা আগে' },
  n4: { title: 'ক্যাশ সেশন খোলা হয়েছে', body: 'Anis শুরুর ক্যাশ ৳5,000 রেখেছেন', time: '9:02 AM' }
};

const toneDot = {
  warning: 'bg-warning',
  success: 'bg-success',
  danger: 'bg-danger',
  info: 'bg-info'
};

export function TopBar() {
  const { text, language } = useUiCopy();
  const { mode, snapshot, store } = useSession();
  const connectedAuth = mode === 'connected' && snapshot.status === 'authenticated' ? snapshot : null;
  const cashSession = useOptionalCashSession();
  const setOpen = cashSession?.setOpen ?? (() => undefined);
  const sessionOpen = cashSession?.sessionOpen ?? false;
  const expectedCash = cashSession?.expectedCash ?? 0;
  const canView = cashSession?.canView ?? false;
  const canStart = cashSession?.canStart ?? false;
  const startBlocked = cashSession?.startBlocked ?? false;
  const sessionDate = cashSession?.sessionDate ?? null;
  const businessDate = cashSession?.businessDate ?? '';
  const cashEnabled = cashSession?.enabled ?? false;
  const canReopenToday =
    cashSession?.mode === 'connected' &&
    cashSession.dayStatus?.todaySession?.status === 'CLOSED' &&
    Boolean(cashSession.dayStatus.canReopenToday);
  const { state, actorId, updatePersonal } = useTenantSettings();
  const activeEmployee=state.sections.team.employees.find(employee=>employee.id===actorId&&employee.active);
  const shererpAuth = mode === 'shererp' && snapshot.status === 'authenticated' ? snapshot : null;
  const userName = connectedAuth
    ? connectedAuth.displayName.trim() || connectedAuth.username
    : shererpAuth
      ? shererpAuth.displayName.trim() || shererpAuth.username || activeEmployee?.name.trim() || text('Owner','মালিক')
      : activeEmployee?.name.trim() || text('User','ব্যবহারকারী');
  const initials = (userName.split(/\s+/).slice(0,2).map(part=>part[0]||'').join('').toUpperCase()) || 'U';
  const firstRole=activeEmployee?.roleIds[0];
  const rawRoleName = connectedAuth
    ? connectedAuth.roleName
    : shererpAuth
      ? shererpAuth.roleName || 'Owner'
      : firstRole==='owner' ? 'Owner'
        : state.sections.team.roles.find(role=>role.id===firstRole)?.name ?? 'Staff';
  const roleName = formatRoleLabel(rawRoleName, text);
  const shererpSubtitle = shererpAuth
    ? (shererpAuth.businessName || shererpAuth.username || activeEmployee?.email || '')
    : (activeEmployee?.email || '');
  const showShererpSubtitle = Boolean(
    shererpSubtitle && shererpSubtitle.trim().toLowerCase() !== userName.trim().toLowerCase()
  );
  const [dismissedAlertIds, setDismissedAlertIds] = useState<string[]>([]);
  const visibleNotifications = mode === 'shererp'
    ? notifications.filter(n => !dismissedAlertIds.includes(n.id))
    : notifications;
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const headerRef = useRef<HTMLElement>(null);
  const currentPinRef = useRef<HTMLInputElement>(null);
  const newPinRef = useRef<HTMLInputElement>(null);

  const [pinDialogOpen, setPinDialogOpen] = useState(false);
  const [newPin, setNewPin] = useState('');
  const [currentPin, setCurrentPin] = useState('');
  const [needCurrentPin, setNeedCurrentPin] = useState(false);
  const [pinBusy, setPinBusy] = useState(false);
  const [pinError, setPinError] = useState('');
  const [pinSuccess, setPinSuccess] = useState('');
  const [tenants, setTenants] = useState<TenantMembershipSummary[]>([]);
  const [tenantsLoading, setTenantsLoading] = useState(false);
  const [tenantsLoaded, setTenantsLoaded] = useState(false);
  const [tenantsLoadError, setTenantsLoadError] = useState(false);
  const [switchingTenantId, setSwitchingTenantId] = useState<string | null>(null);
  const [tenantError, setTenantError] = useState('');
  const connectedIdentityKey = connectedAuth ? `${connectedAuth.tenantId}:${connectedAuth.userId}:${connectedAuth.epoch}` : '';
  const identityKeyRef = useRef(connectedIdentityKey);
  identityKeyRef.current = connectedIdentityKey;
  const tenantsAbortRef = useRef<AbortController | null>(null);
  const pinAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    tenantsAbortRef.current?.abort();
    tenantsAbortRef.current = null;
    pinAbortRef.current?.abort();
    pinAbortRef.current = null;
    setTenants([]);
    setTenantsLoading(false);
    setTenantsLoaded(false);
    setTenantsLoadError(false);
    setTenantError('');
    setSwitchingTenantId(null);
    setPinDialogOpen(false);
    setNewPin('');
    setCurrentPin('');
    setNeedCurrentPin(false);
    setPinError('');
    setPinSuccess('');
    setPinBusy(false);
    return () => {
      tenantsAbortRef.current?.abort();
      pinAbortRef.current?.abort();
    };
  }, [connectedIdentityKey]);

  const loadTenants = (force = false) => {
    if (!connectedAuth) return;
    if (!force && (tenantsLoaded || tenantsLoading)) return;
    tenantsAbortRef.current?.abort();
    const controller = new AbortController();
    tenantsAbortRef.current = controller;
    const expectedKey = connectedIdentityKey;
    setTenantsLoading(true);
    setTenantsLoadError(false);
    setTenantError('');
    void listMyTenants(connectedAuth.accessToken, controller.signal)
      .then((res) => {
        if (controller.signal.aborted || identityKeyRef.current !== expectedKey) return;
        setTenants(res.data.tenants);
        setTenantsLoaded(true);
        setTenantsLoadError(false);
      })
      .catch(() => {
        if (controller.signal.aborted || identityKeyRef.current !== expectedKey) return;
        setTenantsLoaded(false);
        setTenantsLoadError(true);
      })
      .finally(() => {
        if (tenantsAbortRef.current === controller) tenantsAbortRef.current = null;
        if (identityKeyRef.current === expectedKey) setTenantsLoading(false);
      });
  };

  const resetPinDialog = () => {
    pinAbortRef.current?.abort();
    pinAbortRef.current = null;
    setNewPin('');
    setCurrentPin('');
    setPinError('');
    setPinSuccess('');
    setPinBusy(false);
  };

  const handlePinSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (!connectedAuth || pinBusy) return;
    setPinError('');
    setPinSuccess('');
    if (needCurrentPin && !/^\d{6}$/.test(currentPin)) {
      setPinError(text('Enter your current 6-digit PIN.', 'আপনার বর্তমান ৬ সংখ্যার পিন দিন।'));
      currentPinRef.current?.focus();
      return;
    }
    if (!/^\d{6}$/.test(newPin)) {
      setPinError(text('Enter a 6-digit numeric PIN.', '৬ সংখ্যার পিন দিন।'));
      newPinRef.current?.focus();
      return;
    }
    pinAbortRef.current?.abort();
    const controller = new AbortController();
    pinAbortRef.current = controller;
    const expectedKey = connectedIdentityKey;
    setPinBusy(true);
    try {
      await configurePin(
        connectedAuth.accessToken,
        newPin,
        needCurrentPin ? currentPin : undefined,
        controller.signal,
      );
      if (controller.signal.aborted || identityKeyRef.current !== expectedKey) return;
      setNewPin('');
      setCurrentPin('');
      setNeedCurrentPin(true);
      setPinSuccess(text('Quick PIN saved. You can now unlock this tab with your 6-digit PIN.', 'কুইক পিন সংরক্ষিত হয়েছে। এখন ৬ সংখ্যার পিন দিয়ে আনলক করা যাবে।'));
    } catch (error) {
      if (controller.signal.aborted || identityKeyRef.current !== expectedKey) return;
      if (error instanceof ApiError && error.code === 'CURRENT_PIN_REQUIRED') {
        setNeedCurrentPin(true);
        setPinError(text('A PIN is already set. Enter your current 6-digit PIN to change it.', 'আগে থেকেই পিন সেট করা আছে। বদলাতে বর্তমান ৬ সংখ্যার পিন দিন।'));
        window.setTimeout(() => currentPinRef.current?.focus(), 0);
      } else if (error instanceof ApiError && error.code === 'INVALID_CREDENTIALS') {
        setPinError(text('Current PIN is incorrect.', 'বর্তমান পিন সঠিক নয়।'));
        currentPinRef.current?.focus();
      } else if (error instanceof ApiError && error.code === 'ACCOUNT_LOCKED') {
        setPinError(text('Too many wrong PIN attempts. Try again shortly.', 'অনেকবার ভুল পিন দেওয়া হয়েছে। কিছুক্ষণ পরে চেষ্টা করুন।'));
      } else if (error instanceof ApiError && error.kind === 'http' && (error.status === 401 || error.status === 403)) {
        setPinError(text('Your session expired. Please sign in again.', 'আপনার সেশনের মেয়াদ শেষ হয়েছে। আবার সাইন ইন করুন।'));
      } else {
        setPinError(text('Could not save PIN. Check your connection and try again.', 'পিন সংরক্ষণ করা যায়নি। সংযোগ পরীক্ষা করে আবার চেষ্টা করুন।'));
      }
    } finally {
      if (pinAbortRef.current === controller) pinAbortRef.current = null;
      if (identityKeyRef.current === expectedKey) setPinBusy(false);
    }
  };

  const handleSwitchTenant = async (tenantId: string, close: () => void) => {
    if (!connectedAuth || switchingTenantId || tenantId === connectedAuth.tenantId) return;
    setSwitchingTenantId(tenantId);
    setTenantError('');
    try {
      await store.switchTenant(tenantId);
      close();
      navigate('/app/dashboard', { replace: true });
    } catch {
      setTenantError(text('Could not switch business right now.', 'এই মুহূর্তে ব্যবসা পরিবর্তন করা যায়নি।'));
    } finally {
      setSwitchingTenantId(null);
    }
  };

  const handleLock = (close: () => void) => {
    close();
    store.lock();
    navigate('/login/pin', { replace: true });
  };

  const handleLogout = async (close: () => void) => {
    close();
    await store.logout();
    navigate('/login', { replace: true });
  };

  // Native focus/scrollIntoView must leave controls below the sticky header.
  useEffect(() => {
    const header = headerRef.current;
    if (!header) return;
    const root = document.documentElement;
    const previous = root.style.scrollPaddingTop;
    const measure = () => { root.style.scrollPaddingTop = (header.getBoundingClientRect().height + 8) + 'px'; };
    const observer = new ResizeObserver(measure);
    observer.observe(header);
    measure();
    return () => { observer.disconnect(); root.style.scrollPaddingTop = previous; };
  }, []);

  const [navOpen,setNavOpen] = useState(false);
  const reducedMotion = useReducedMotion();
  const navTrigger = useRef<HTMLButtonElement>(null);
  const navDialog = useRef<HTMLDivElement>(null);
  const closeMobileNav = () => {
    setNavOpen(false);
    navTrigger.current?.focus({ preventScroll: true });
  };

  // A modal sidebar must lock background scrolling and keep keyboard focus inside it.
  useEffect(() => {
    if (!navOpen) return;
    const releaseScrollLock = lockBodyScroll();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        closeMobileNav();
        return;
      }
      if (event.key !== 'Tab' || !navDialog.current) return;
      const controls = Array.from(navDialog.current.querySelectorAll<HTMLElement>(
        'button:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])'
      )).filter(el => el.getClientRects().length > 0);
      if (!controls.length) return;
      const first = controls[0], last = controls[controls.length - 1];
      if (event.shiftKey && (document.activeElement === first || !navDialog.current.contains(document.activeElement))) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (document.activeElement === last || !navDialog.current.contains(document.activeElement))) {
        event.preventDefault();
        first.focus();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      releaseScrollLock();
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [navOpen]);

  // Never leave the mobile modal open after navigation or expanding to desktop.
  useEffect(() => setNavOpen(false), [pathname]);
  useEffect(() => {
    const media = window.matchMedia('(min-width: 1024px)');
    const onChange = () => { if (media.matches) setNavOpen(false); };
    media.addEventListener('change', onChange);
    return () => media.removeEventListener('change', onChange);
  }, []);

  const quickLanguageControl = (
    <div className="px-2.5 py-1.5" data-topbar-quick-language="">
      <div className="mb-1.5 flex items-center gap-2 text-xs font-medium text-ink-600">
        <Languages className="size-3.5 text-ink-400" aria-hidden="true" />
        <span className="font-bn">{text('Language', 'ভাষা')}</span>
      </div>
      <div
        role="radiogroup"
        aria-label={text('Quick language switcher', 'দ্রুত ভাষা পরিবর্তন')}
        className="grid grid-cols-3 gap-1 rounded-lg border border-border bg-ink-50/70 p-0.5"
      >
        {QUICK_LANGUAGE_OPTIONS.map((opt) => {
          const active = language === opt.value;
          return (
            <button
              key={opt.value}
              type="button"
              role="radio"
              aria-checked={active}
              aria-label={opt.ariaLabel}
              data-topbar-language-option={opt.value}
              onClick={() => updatePersonal({ language: opt.value })}
              className={`h-7 rounded-md px-1.5 text-[11px] font-medium transition-colors duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                active
                  ? 'bg-card text-primary shadow-xs'
                  : 'text-ink-600 hover:bg-card/60 hover:text-ink'
              } ${opt.value !== 'English' ? 'font-bn' : ''}`}
            >
              {opt.shortLabel}
            </button>
          );
        })}
      </div>
    </div>
  );

  return (
    <>
    <header ref={headerRef} data-print-hide className="sticky top-0 z-30 border-b border-border bg-card/95 backdrop-blur">
      <div className="flex min-h-14 flex-wrap items-center gap-2 px-3 py-2 sm:h-14 sm:flex-nowrap sm:gap-3 sm:px-4 sm:py-0 lg:px-6">
        <button ref={navTrigger} type="button" aria-label={text("Open ERP navigation","ERP মেনু খুলুন")} aria-expanded={navOpen}
          aria-controls="erp-mobile-drawer" onClick={()=>setNavOpen(true)}
          className="flex size-9 shrink-0 items-center justify-center rounded-lg text-ink-600 hover:bg-ink-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-teal-500 lg:hidden">
          <Menu className="size-5"/>
        </button>
        <Link to="/app/dashboard" className="shrink-0 lg:hidden" aria-label="HisabIQ">
          <LogoMark size={28} />
        </Link>

        <GlobalSearchBox />

        <div className="ml-auto flex shrink-0 items-center gap-1 sm:gap-1.5">
          <ThemePicker language={language} />
          {pathname !== '/app/pos' && (
            <Button size="sm" className="inline-flex shrink-0 items-center gap-1.5" onClick={() => navigate('/app/pos')}
              aria-label={text("New sale","নতুন বিক্রি")} title={text("New sale","নতুন বিক্রি")}>
              <Plus className="size-4" aria-hidden="true" />
              <span className="hidden md:inline">{text("New sale","নতুন বিক্রি")}</span>
            </Button>
          )}

          {cashEnabled && canView && <button
            onClick={() => setOpen(true)}
            disabled={!sessionOpen && !canReopenToday && (!canStart || startBlocked)}
            aria-label={sessionOpen ? text("Count / close cash session","ক্যাশ গুনুন / সেশন বন্ধ করুন") : canReopenToday ? text("Reopen cash day","ক্যাশের দিন পুনরায় খুলুন") : text("Start cash session","ক্যাশ সেশন শুরু করুন")}
            className="flex h-9 items-center gap-2 rounded-lg border border-border px-2.5 text-[13px] text-ink-700 transition-colors hover:bg-ink-50 disabled:opacity-50">
            
            <span className={`size-2 rounded-full ${sessionOpen ? 'bg-success' : 'bg-ink-300'}`} aria-hidden="true" />
            <Wallet className="size-3.5 text-ink-400" aria-hidden="true" />
            {sessionOpen ?
            <>
                <span className="hidden md:inline">{sessionDate!==businessDate?text('Earlier day open','আগের দিন চালু'):text('Cash','ক্যাশ')}</span>
                <span className="hidden md:inline font-medium text-ink">{taka(expectedCash)}</span>
              </> :
            <span className="hidden md:inline">{canReopenToday ? text('Reopen cash day','ক্যাশের দিন খুলুন') : text('Start cash session','ক্যাশ সেশন শুরু করুন')}</span>
            }
          </button>}

          <FloatingPanel
            label={text("Calculator","ক্যালকুলেটর")}
            width={310}
            panelClassName="overflow-hidden"
            trigger={({ open, toggle }) =>
            <button
              onClick={toggle}
              aria-label={text("Calculator","ক্যালকুলেটর")}
              aria-expanded={open}
              className={`flex size-9 items-center justify-center rounded-lg text-ink-500 transition-colors hover:bg-ink-50 hover:text-ink ${open ? 'bg-ink-50 text-ink' : ''}`}>
              
                <CalculatorIcon className="size-4" />
              </button>
            }>
            
            {() => <Calculator />}
          </FloatingPanel>

          <FloatingPanel
            label={text("Notifications","নোটিফিকেশন")}
            width={340}
            trigger={({ open, toggle }) =>
            <button
              onClick={toggle}
              aria-label={text("Notifications","নোটিফিকেশন")}
              aria-expanded={open}
              className={`relative flex size-9 items-center justify-center rounded-lg text-ink-500 transition-colors hover:bg-ink-50 hover:text-ink ${open ? 'bg-ink-50 text-ink' : ''}`}>
              
                <Bell className="size-4" />
                {/* Preview notices have no read-state tracking: do not imply unread messages. */}
              </button>
            }>
            
            {(close) =>
            <div>
                <div className="flex items-center justify-between border-b border-border px-4 py-2.5">
                  <p className="text-sm font-semibold">{text("Notifications","নোটিফিকেশন")}</p>
                  <button onClick={close} className="text-xs font-medium text-teal-700 hover:underline">
                    {text("Close","বন্ধ করুন")}
                  </button>
                </div>
                {connectedAuth ? (
                  <div className="px-4 py-6 text-center" data-connected-notifications-empty="">
                    <p className="text-[13px] font-medium text-ink">
                      {text('No live notifications yet', 'এখনো কোনো লাইভ নোটিফিকেশন নেই')}
                    </p>
                    <p className="mt-1 text-xs text-ink-500">
                      {text('Operational alerts appear here as modules connect.', 'মডিউল সংযুক্ত হলে লাইভ অ্যালার্ট এখানে দেখা যাবে।')}
                    </p>
                  </div>
                ) : mode === 'shererp' ? (
                  visibleNotifications.length === 0 ? (
                    <div className="px-4 py-6 text-center" data-shererp-notifications-empty="">
                      <p className="text-[13px] font-medium text-ink">
                        {text('All caught up', 'কোনো বকেয়া অ্যালার্ট নেই')}
                      </p>
                      <p className="mt-1 text-xs text-ink-500">
                        {text('Live low-stock and warranty alerts appear here.', 'স্টক কম ও ওয়ারেন্টি অ্যালার্ট এখানে দেখা যাবে।')}
                      </p>
                    </div>
                  ) : (
                    <ul className="max-h-80 divide-y divide-border overflow-auto" data-shererp-notifications-list="">
                      {visibleNotifications.map((n) => (
                        <li key={n.id} className="flex items-start gap-3 px-4 py-3 hover:bg-ink-50">
                          <span className={`mt-1.5 size-2 shrink-0 rounded-full ${toneDot[n.tone]}`} aria-hidden="true" />
                          <div className="min-w-0 flex-1">
                            <p className="text-[13px] font-medium text-ink">{text(n.title, notificationBangla[n.id]?.title ?? n.title)}</p>
                            <p className="text-xs text-ink-500">{text(n.body, notificationBangla[n.id]?.body ?? n.body)}</p>
                          </div>
                          <button
                            type="button"
                            data-shererp-alert-ack={n.id}
                            onClick={() => {
                              setDismissedAlertIds(prev => [...prev, n.id]);
                              persistSherErpAlertAcknowledge(n.id, 1440);
                            }}
                            className="shrink-0 rounded px-2 py-0.5 text-[11px] font-medium text-teal-700 hover:bg-teal-50"
                          >
                            {text('Dismiss', 'বুঝেছি')}
                          </button>
                        </li>
                      ))}
                    </ul>
                  )
                ) : (
                  <>
                    <p className="px-4 py-1.5 text-[11px] text-ink-500">{text("Sample notifications · UI preview only","নমুনা নোটিফিকেশন · শুধু UI প্রিভিউ")}</p>
                    <ul className="max-h-80 divide-y divide-border overflow-auto">
                      {notifications.map((n) =>
                    <li key={n.id} className="flex gap-3 px-4 py-3 hover:bg-ink-50">
                          <span className={`mt-1.5 size-2 shrink-0 rounded-full ${toneDot[n.tone]}`} aria-hidden="true" />
                          <div className="min-w-0 flex-1">
                            <p className="text-[13px] font-medium text-ink">{text(n.title, notificationBangla[n.id]?.title ?? n.title)}</p>
                            <p className="text-xs text-ink-500">{text(n.body, notificationBangla[n.id]?.body ?? n.body)}</p>
                          </div>
                          <span className="shrink-0 text-[11px] text-ink-400">{text(n.time, notificationBangla[n.id]?.time ?? n.time)}</span>
                        </li>
                    )}
                    </ul>
                  </>
                )}
              </div>
            }
          </FloatingPanel>

          <FloatingPanel
            label={text("User menu","ব্যবহারকারীর মেনু")}
            width={256}
            trigger={({ open, toggle }) =>
            <button
              type="button"
              onClick={() => {
                if (!open && connectedAuth) loadTenants();
                toggle();
              }}
              aria-expanded={open}
              aria-label={text("User menu","ব্যবহারকারীর মেনু")+" "+initials+" "+userName+" "+roleName}
              data-topbar-user-menu-trigger=""
              className="flex items-center gap-2 rounded-lg py-1 pl-1 pr-1.5 hover:bg-ink-50">
              
                <span className="flex size-7 items-center justify-center rounded-full bg-inverse text-[11px] font-semibold text-white">{initials}</span>{' '}
                <span className="hidden text-left leading-tight xl:block">
                  <span className="block text-[13px] font-medium text-ink">{userName}</span>{' '}
                  <span className="block text-[11px] text-ink-500">{roleName}</span>
                </span>
                <ChevronDown className="hidden size-3.5 text-ink-400 sm:block" aria-hidden="true" />
              </button>
            }>
            
            {(close) => connectedAuth ? (
              <div className="p-1.5 text-[13px]" data-connected-user-menu="">
                <div className="px-2.5 py-2" data-topbar-user-identity="">
                  <p className="font-medium text-ink">{userName}</p>
                  <div className="mt-1 flex flex-wrap items-center gap-1.5">
                    <span
                      data-topbar-user-role=""
                      className="inline-flex items-center rounded-md bg-teal-50 px-1.5 py-0.5 text-[11px] font-medium text-teal-800"
                    >
                      {roleName}
                    </span>
                    {connectedAuth.username && connectedAuth.username.trim().toLowerCase() !== userName.trim().toLowerCase() && (
                      <span className="truncate text-xs text-ink-500">{connectedAuth.username}</span>
                    )}
                  </div>
                  {connectedAuth.businessName && connectedAuth.businessName.trim().toLowerCase() !== userName.trim().toLowerCase() && (
                    <p className="mt-0.5 truncate text-[11px] font-medium text-teal-700">{connectedAuth.businessName}</p>
                  )}
                </div>
                <div className="my-1 h-px bg-ink-100" />
                {quickLanguageControl}
                <div className="my-1 h-px bg-ink-100" />
                <button
                  type="button"
                  onClick={() => { close(); navigate('/app/settings/business'); }}
                  className="flex h-9 w-full items-center gap-2 rounded-md px-2.5 py-1 text-ink-700 hover:bg-ink-50"
                >
                  <Settings className="size-4 text-ink-400" aria-hidden="true" />
                  <span className="font-bn">{text('Business settings', 'ব্যবসার সেটিংস')}</span>
                </button>
                <button
                  type="button"
                  data-connected-pin-trigger=""
                  onClick={() => {
                    close();
                    resetPinDialog();
                    setPinDialogOpen(true);
                  }}
                  className="flex h-9 w-full items-center gap-2 rounded-md px-2.5 py-1 text-ink-700 hover:bg-ink-50"
                >
                  <KeyRound className="size-4 text-ink-400" aria-hidden="true" />
                  <span className="font-bn">{text('Set / Change 6-digit PIN', '৬ সংখ্যার পিন সেট / বদলান')}</span>
                </button>
                {tenantsLoading && (
                  <p className="px-2.5 py-1 text-[11px] text-ink-500" role="status">
                    {text('Loading businesses…', 'ব্যবসার তালিকা লোড হচ্ছে…')}
                  </p>
                )}
                {tenantsLoadError && !tenantsLoading && (
                  <div className="px-2.5 py-1 text-[11px] text-ink-500">
                    <span>{text('Could not load businesses.', 'ব্যবসার তালিকা লোড হয়নি।')}</span>{' '}
                    <button
                      type="button"
                      onClick={() => loadTenants(true)}
                      className="font-medium text-teal-700 hover:underline"
                    >
                      {text('Retry', 'আবার চেষ্টা')}
                    </button>
                  </div>
                )}
                {tenants.length > 1 && (
                  <>
                    <div className="my-1 h-px bg-ink-100" />
                    <p className="px-2.5 py-1 text-[11px] font-medium text-ink-500">
                      {text('Switch business', 'ব্যবসা বদলান')}
                    </p>
                    <div className="space-y-0.5" data-connected-tenant-switcher="">
                      {tenants.map((item) => {
                        const isCurrent = item.tenantId === connectedAuth.tenantId;
                        const isSwitching = switchingTenantId === item.tenantId;
                        return (
                          <button
                            key={item.tenantId}
                            type="button"
                            disabled={isCurrent || switchingTenantId !== null}
                            onClick={() => { void handleSwitchTenant(item.tenantId, close); }}
                            className={`flex h-9 w-full items-center justify-between gap-2 rounded-md px-2.5 py-1 text-left ${
                              isCurrent
                                ? 'bg-accent font-medium text-ink'
                                : 'text-ink-700 hover:bg-ink-50 disabled:opacity-60'
                            }`}
                          >
                            <span className="flex min-w-0 items-center gap-2">
                              <Building2 className="size-4 shrink-0 text-ink-400" aria-hidden="true" />
                              <span className="truncate">{item.businessName}</span>
                            </span>
                            {isCurrent && (
                              <span className="shrink-0 text-[11px] text-teal-700">
                                {text('Active', 'চালু')}
                              </span>
                            )}
                            {isSwitching && (
                              <span className="shrink-0 text-[11px] text-ink-500">…</span>
                            )}
                          </button>
                        );
                      })}
                    </div>
                    {tenantError && (
                      <p role="alert" className="px-2.5 py-1 text-[11px] text-danger">{tenantError}</p>
                    )}
                  </>
                )}
                <div className="my-1 h-px bg-ink-100" />
                <button
                  type="button"
                  data-connected-lock-button=""
                  onClick={() => handleLock(close)}
                  className="flex h-9 w-full items-center gap-2 rounded-md px-2.5 py-1 text-ink-700 hover:bg-ink-50"
                >
                  <Lock className="size-4 text-ink-400" aria-hidden="true" />
                  <span className="font-bn">{text('Lock screen', 'স্ক্রিন লক করুন')}</span>
                </button>
                <button
                  type="button"
                  data-connected-logout-button=""
                  onClick={() => { void handleLogout(close); }}
                  className="flex h-9 w-full items-center gap-2 rounded-md px-2.5 py-1 text-danger hover:bg-ink-50"
                >
                  <LogOut className="size-4" aria-hidden="true" />
                  <span className="font-bn">{text('Sign out', 'সাইন আউট')}</span>
                </button>
              </div>
            ) : (
            <div className="p-1.5 text-[13px]">
                <div className="px-2.5 py-2" data-topbar-user-identity="">
                  <p className="font-medium text-ink">{userName}</p>
                  <div className="mt-1 flex flex-wrap items-center gap-1.5">
                    <span
                      data-topbar-user-role=""
                      className="inline-flex items-center rounded-md bg-teal-50 px-1.5 py-0.5 text-[11px] font-medium text-teal-800"
                    >
                      {roleName}
                    </span>
                    {showShererpSubtitle && (
                      <span className="truncate text-xs text-ink-500">{shererpSubtitle}</span>
                    )}
                  </div>
                </div>
                <div className="my-1 h-px bg-ink-100" />
                {quickLanguageControl}
                <div className="my-1 h-px bg-ink-100" />
                {[
              { icon: User, label: text('Profile','প্রোফাইল'), route: '/app/settings/personal' },
              { icon: Settings, label: text('Business settings','ব্যবসার সেটিংস'), route: '/app/settings/business' },
              ...(mode === 'shererp' && rawRoleName.trim().toLowerCase() === 'owner'
                ? [{ icon: Wallet, label: text('Subscription & Billing','সাবস্ক্রিপশন ও বিলিং'), route: '/app/subscription' }]
                : [])].
              map(({ icon: Icon, label, route }) =>
              <button key={route + label} onClick={() => { close(); navigate(route); }} className="flex h-9 w-full items-center gap-2 rounded-md px-2.5 py-1 text-ink-700 hover:bg-ink-50">
                    <Icon className="size-4 text-ink-400" /> <span className="font-bn">{label}</span>
                  </button>
              )}
                {mode === 'shererp' && (
                  <MultiShopMenuSection
                    activeShopId={shererpAuth?.tenantId}
                    onCloseMenu={close}
                  />
                )}
                <div className="my-1 h-px bg-ink-100" />
                {mode === 'shererp' ? (
                  <button type="button"
                    data-shererp-logout-button=""
                    onClick={() => { close(); void store.logout(); }}
                    className="flex h-9 w-full items-center gap-2 rounded-md px-2.5 py-1 text-danger hover:bg-ink-50">
                    <LogOut className="size-4" /> <span className="font-bn">{text('Sign out', 'সাইন আউট')}</span>
                  </button>
                ) : (
                  <button type="button" disabled aria-disabled="true"
                    title={text("Sign out is not available in the UI preview","UI প্রিভিউতে সাইন আউট চালু নেই")}
                    className="flex h-9 w-full cursor-not-allowed items-center gap-2 rounded-md px-2.5 py-1 text-ink-400 opacity-70">
                    <LogOut className="size-4" /> {text("Sign out (preview only)","সাইন আউট (শুধু প্রিভিউ)")}
                  </button>
                )}
              </div>
            )}
          </FloatingPanel>
        </div>
      </div>

      <div className="hidden md:block">
        <SababTopNavStrip />
      </div>
    </header>
    {connectedAuth && (
      <Dialog
        open={pinDialogOpen}
        onOpenChange={(open) => {
          setPinDialogOpen(open);
          if (!open) resetPinDialog();
        }}
      >
        <DialogContent className="max-w-sm">
          <DialogTitle>{text('Quick 6-digit PIN', '৬ সংখ্যার কুইক পিন')}</DialogTitle>
          <DialogDescription className="mt-1">
            {text(
              'Use a 6-digit PIN to unlock this tab quickly after locking the screen.',
              'স্ক্রিন লক করার পর দ্রুত এই ট্যাব আনলক করতে ৬ সংখ্যার পিন সেট করুন।',
            )}
          </DialogDescription>
          <form onSubmit={handlePinSubmit} noValidate className="mt-4 space-y-3" data-connected-pin-form="">
            {needCurrentPin && (
              <div className="space-y-1">
                <label htmlFor="topbar-current-pin" className="block text-xs font-medium text-ink">
                  {text('Current 6-digit PIN', 'বর্তমান ৬ সংখ্যার পিন')}
                </label>
                <Input
                  ref={currentPinRef}
                  id="topbar-current-pin"
                  type="password"
                  inputMode="numeric"
                  autoComplete="off"
                  maxLength={6}
                  placeholder="••••••"
                  value={currentPin}
                  aria-invalid={!!pinError}
                  aria-describedby={pinError ? 'topbar-pin-error' : undefined}
                  onChange={(event) => {
                    setCurrentPin(normalizeDigits(event.target.value));
                    setPinError('');
                  }}
                />
              </div>
            )}
            <div className="space-y-1">
              <label htmlFor="topbar-new-pin" className="block text-xs font-medium text-ink">
                {text('New 6-digit PIN', 'নতুন ৬ সংখ্যার পিন')}
              </label>
              <Input
                ref={newPinRef}
                id="topbar-new-pin"
                type="password"
                inputMode="numeric"
                autoComplete="off"
                maxLength={6}
                placeholder="••••••"
                value={newPin}
                aria-invalid={!!pinError}
                aria-describedby={pinError ? 'topbar-pin-error' : undefined}
                onChange={(event) => {
                  setNewPin(normalizeDigits(event.target.value));
                  setPinError('');
                }}
              />
            </div>
            {!needCurrentPin && (
              <button
                type="button"
                onClick={() => {
                  setNeedCurrentPin(true);
                  window.setTimeout(() => currentPinRef.current?.focus(), 0);
                }}
                className="text-xs font-medium text-teal-700 hover:underline"
              >
                {text('Already have a PIN? Enter current PIN', 'আগে থেকেই পিন আছে? বর্তমান পিন দিন')}
              </button>
            )}
            {pinError && (
              <p id="topbar-pin-error" role="alert" className="text-xs font-medium text-danger">{pinError}</p>
            )}
            {pinSuccess && (
              <p role="status" className="text-xs font-medium text-teal-700">{pinSuccess}</p>
            )}
            <div className="flex justify-end gap-2 pt-1">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  setPinDialogOpen(false);
                  resetPinDialog();
                }}
              >
                {text('Close', 'বন্ধ করুন')}
              </Button>
              <Button type="submit" size="sm" disabled={pinBusy}>
                {pinBusy ? text('Saving…', 'সংরক্ষণ হচ্ছে…') : text('Save PIN', 'পিন সংরক্ষণ করুন')}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    )}
    {createPortal(
      <AnimatePresence>
        {navOpen && (
          <motion.div
            key="erp-mobile-nav-overlay"
            data-print-hide
            className="fixed inset-0 z-[80] lg:hidden"
            aria-label={text("Mobile navigation overlay","মোবাইল মেনু")}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0, pointerEvents: 'none' }}
            transition={{ duration: reducedMotion ? 0 : 0.18, ease: 'easeOut' }}
          >
            <div aria-hidden="true" className="absolute inset-0 bg-inverse/45 backdrop-blur-[1px]"
              onClick={closeMobileNav} />
            <motion.aside
              ref={navDialog}
              id="erp-mobile-drawer"
              data-sabab-drawer=""
              role="dialog"
              aria-modal="true"
              aria-label={text("ERP navigation","ERP মেনু")}
              className="absolute inset-y-0 left-0 flex w-[min(86vw,300px)] max-w-full flex-col border-r border-sidebar-border bg-sidebar text-sidebar-foreground shadow-2xl will-change-transform"
              style={{ backgroundColor: 'var(--sidebar)' }}
              initial={{ x: '-100%' }}
              animate={{ x: 0 }}
              exit={{ x: '-100%' }}
              transition={reducedMotion ? { duration: 0 } :
                { type: 'spring', stiffness: 380, damping: 40, mass: 0.9 }}
              drag={reducedMotion ? false : 'x'}
              dragConstraints={{ left: 0, right: 0 }}
              dragElastic={{ left: 0.4, right: 0 }}
              onDragEnd={(_, info) => {
                if (info.offset.x < -80 || info.velocity.x < -400) closeMobileNav();
              }}
            >
              <div className="flex h-14 shrink-0 items-center justify-between border-b border-sidebar-border px-3.5">
                <Link to="/app/dashboard" onClick={() => setNavOpen(false)} aria-label="HisabIQ dashboard">
                  <LogoMark size={28} />
                </Link>
                <button type="button" autoFocus aria-label={text("Close navigation","মেনু বন্ধ করুন")}
                  onClick={closeMobileNav}
                  className="inline-flex size-8 items-center justify-center rounded-md text-ink-500 hover:bg-sidebar-accent hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-sidebar-ring">
                  <X className="size-4" />
                </button>
              </div>
              <ErpNavMenu mode="mobile" onNavigate={() => setNavOpen(false)} />
              <Link to="/app/support" onClick={() => setNavOpen(false)}
                className="shrink-0 border-t border-sidebar-border px-3.5 py-2.5 text-[12px] text-sidebar-foreground">
                {text("Help & Support","সাহায্য ও সাপোর্ট")}
              </Link>
            </motion.aside>
          </motion.div>
        )}
      </AnimatePresence>,
      document.body
    )}
    </>);

}
