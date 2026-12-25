import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link, NavLink, Outlet, useLocation } from 'react-router-dom';
import {
  BadgeCheck, BarChart3, BookOpen, Building2, DatabaseBackup, FileText,
  History, Inbox, KeyRound, Layers, LifeBuoy, LogOut, Megaphone, Menu,
  MessageSquareText, Moon, PackagePlus, PanelLeftClose, PanelLeftOpen,
  RefreshCw, Settings, ShieldCheck, Sun, Tag, Undo2, UserPlus, UsersRound, Wrench, X,
} from 'lucide-react';
import { LogoMark } from '../magic-saas/components/brand/Logo';
import { saasNav } from '../magic-saas/data/saasNav';
import { useAdminTheme } from './AdminTheme';
import { NotificationBell } from './components/NotificationBell';
import {
  fetchAdminSession,
  fetchSaasInbox,
  logoutAdminSession,
  type PlatformAdminSession,
  type SaasInboxCounts,
} from './adminApi';

const icons: Record<string, React.ElementType> = {
  Building2, UserPlus, RefreshCw, FileText, BadgeCheck, Undo2, Layers, PackagePlus, Tag,
  LifeBuoy, KeyRound, Wrench, MessageSquareText, DatabaseBackup, BookOpen,
  UsersRound, Megaphone, BarChart3, History, Settings,
};

const COLLAPSED_KEY = 'hisabiq:admin-control-sidebar-collapsed';

export interface AdminShellContextValue {
  readonly session: PlatformAdminSession | null;
  readonly counts: SaasInboxCounts;
  readonly refreshShell: () => Promise<void>;
}

const DEFAULT_COUNTS: SaasInboxCounts = {
  pendingSignups: 0,
  pendingPayments: 0,
  pendingRefunds: 0,
  expiringSubscriptions: 0,
  pendingSupportRequests: 0,
  activeSupportSessions: 0,
};

const AdminShellCtx = createContext<AdminShellContextValue>({
  session: null,
  counts: DEFAULT_COUNTS,
  refreshShell: async () => {},
});

export function useAdminShell(): AdminShellContextValue {
  return useContext(AdminShellCtx);
}

function initialCollapsed(): boolean {
  try {
    return window.localStorage.getItem(COLLAPSED_KEY) === 'true';
  } catch {
    return false;
  }
}

type NavGroup = (typeof saasNav)[number];

function NavigationTree({
  groups,
  countsByRoute,
  myQueue,
  collapsed = false,
  onNavigate,
  title,
}: {
  groups: NavGroup[];
  countsByRoute: Record<string, number>;
  myQueue: number;
  collapsed?: boolean;
  onNavigate?: () => void;
  title: string;
}) {
  const base =
    'group relative flex min-h-9 w-full min-w-0 items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-[13px] outline-none transition-colors focus-visible:ring-2 focus-visible:ring-sidebar-ring';
  const visual = (active: boolean) =>
    active
      ? 'bg-sidebar-accent font-medium text-sidebar-accent-foreground'
      : 'text-sidebar-foreground hover:bg-sidebar-accent hover:text-sidebar-foreground';
  const indicator = (
    <span
      aria-hidden="true"
      className="admin-nav-indicator pointer-events-none absolute inset-y-1.5 left-0 w-[3px] rounded-full bg-sidebar-primary"
    />
  );

  return (
    <nav
      aria-label={title}
      className="min-h-0 flex-1 space-y-3 overflow-x-hidden overflow-y-auto px-2.5 py-2 scrollbar-thin"
    >
      <ul className="space-y-0.5">
        <li>
          <NavLink
            end
            to="/saas/home"
            onClick={onNavigate}
            aria-label={collapsed ? 'My work' : undefined}
            title={collapsed ? 'My work' : undefined}
            className={({ isActive }) =>
              `${base} ${collapsed ? 'mx-auto size-10 justify-center px-0 ' : ''}${visual(isActive)}`
            }
          >
            {({ isActive }) => (
              <>
                {isActive && indicator}
                <Inbox
                  aria-hidden="true"
                  className={`relative size-[18px] shrink-0 ${isActive ? 'text-sidebar-primary' : 'text-ink-400'}`}
                />
                {!collapsed && (
                  <span className="relative min-w-0 flex-1 truncate">
                    My work <span className="font-bn text-[10.5px] font-normal text-ink-400">আজকের কাজ</span>
                  </span>
                )}
                {!collapsed && myQueue > 0 && (
                  <span className="relative rounded-md bg-teal-600 px-1.5 text-[11px] font-medium text-white">
                    {myQueue}
                  </span>
                )}
              </>
            )}
          </NavLink>
        </li>
      </ul>

      {groups.map((group) => (
        <section key={group.label} aria-label={group.label}>
          {!collapsed && (
            <p className="px-2.5 pb-1 text-[10px] font-semibold uppercase tracking-[0.1em] text-ink-400">
              {group.label} <span className="font-bn font-normal normal-case tracking-normal">· {group.bn}</span>
            </p>
          )}
          <ul className="space-y-0.5">
            {group.items.map((n) => {
              const Icon = icons[n.icon] ?? Building2;
              const count = countsByRoute[n.to] ?? 0;
              return (
                <li key={n.to}>
                  <NavLink
                    to={n.to}
                    onClick={onNavigate}
                    aria-label={collapsed ? `${n.label}${count ? `, ${count} pending` : ''}` : undefined}
                    title={collapsed ? n.label : undefined}
                    className={({ isActive }) =>
                      `${base} ${collapsed ? 'mx-auto size-10 justify-center px-0 ' : ''}${visual(isActive)}`
                    }
                  >
                    {({ isActive }) => (
                      <>
                        {isActive && indicator}
                        <Icon
                          aria-hidden="true"
                          className={`relative size-[18px] shrink-0 ${isActive ? 'text-sidebar-primary' : 'text-ink-400'}`}
                        />
                        {!collapsed && <span className="relative min-w-0 flex-1 truncate">{n.label}</span>}
                        {!collapsed && count > 0 && (
                          <span className="relative rounded-md bg-warning-bg px-1.5 text-[11px] font-medium text-warning">
                            {count}
                          </span>
                        )}
                      </>
                    )}
                  </NavLink>
                </li>
              );
            })}
          </ul>
        </section>
      ))}
    </nav>
  );
}

function MobileModuleStrip({
  groups,
  countsByRoute,
  myQueue,
}: {
  groups: NavGroup[];
  countsByRoute: Record<string, number>;
  myQueue: number;
}) {
  const location = useLocation();
  const entry =
    'relative inline-flex h-8 shrink-0 items-center gap-1.5 rounded-md px-2.5 text-[13px] font-medium whitespace-nowrap transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring';
  const activeCls = (active: boolean) =>
    active ? 'bg-sidebar-accent text-sidebar-accent-foreground' : 'text-ink-500 hover:bg-sidebar-accent hover:text-ink';
  const tabs = [{ to: '/saas/home', label: 'My work', icon: 'Inbox', count: myQueue }].concat(
    groups.flatMap((g) =>
      g.items.map((i) => ({
        to: i.to,
        label: i.label,
        icon: i.icon,
        count: countsByRoute[i.to] ?? 0,
      })),
    ),
  );

  return (
    <nav
      aria-label="Control Center"
      data-saas-top-nav=""
      className="erp-scroll-rail flex gap-1 overflow-x-auto border-t border-border bg-card px-2 py-1.5 lg:hidden"
    >
      {tabs.map((tab) => {
        const Icon = tab.icon === 'Inbox' ? Inbox : (icons[tab.icon] ?? Building2);
        return (
          <NavLink key={tab.to} to={tab.to} className={({ isActive }) => `${entry} ${activeCls(isActive)}`}>
            {({ isActive }) => (
              <>
                <Icon
                  aria-hidden="true"
                  className={`size-4 shrink-0 ${isActive ? 'text-sidebar-primary' : 'text-ink-400'}`}
                />
                <span>{tab.label}</span>
                {tab.count > 0 && (
                  <span className="rounded-md bg-teal-50 px-1.5 text-[11px] font-medium text-teal-800 dark:bg-teal-950/70 dark:text-teal-200">
                    {tab.count}
                  </span>
                )}
              </>
            )}
          </NavLink>
        );
      })}
    </nav>
  );
}

/**
 * Live Super Admin Control Center Shell reusing the exact `magic-saas`
 * sidebar, mobile rail, Light + Dark tokens, and zero inline styles (`style-src 'self'`).
 */
export function AdminShell() {
  const location = useLocation();
  const { resolvedTheme, setTheme } = useAdminTheme();
  const [session, setSession] = useState<PlatformAdminSession | null>(null);
  const [counts, setCounts] = useState<SaasInboxCounts>(DEFAULT_COUNTS);
  const [collapsed, setCollapsed] = useState(initialCollapsed);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const drawerTrigger = useRef<HTMLButtonElement>(null);
  const drawerPanel = useRef<HTMLDivElement>(null);

  const refreshShell = useCallback(async () => {
    const [sessRes, inboxRes] = await Promise.all([fetchAdminSession(), fetchSaasInbox()]);
    if (sessRes.ok && sessRes.data) {
      setSession(sessRes.data);
    }
    if (inboxRes.ok && inboxRes.data?.counts) {
      setCounts(inboxRes.data.counts);
    }
  }, []);

  useEffect(() => {
    void refreshShell();
  }, [refreshShell]);

  const toggleCollapsed = () => setCollapsed((prev) => !prev);
  const closeDrawer = (restoreFocus = true) => {
    setDrawerOpen(false);
    if (restoreFocus) drawerTrigger.current?.focus({ preventScroll: true });
  };

  useEffect(() => {
    try {
      window.localStorage.setItem(COLLAPSED_KEY, String(collapsed));
    } catch {
      // ignore storage errors
    }
  }, [collapsed]);

  useEffect(() => {
    setDrawerOpen(false);
  }, [location.pathname]);

  useEffect(() => {
    if (!drawerOpen) return;
    drawerPanel.current?.querySelector<HTMLElement>('button')?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        closeDrawer();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [drawerOpen]);

  const myQueue =
    counts.pendingSignups +
    counts.pendingPayments +
    counts.pendingRefunds +
    counts.expiringSubscriptions +
    counts.pendingSupportRequests;

  const routePermission: Record<string, string> = {
    '/saas/tenants': 'shops.read',
    '/saas/crm': 'crm.read',
    '/saas/subscriptions': 'saas.read',
    '/saas/invoices': 'billing.read',
    '/saas/payments': 'billing.read',
    '/saas/refunds': 'billing.read',
    '/saas/plans': 'catalog.read',
    '/saas/addons': 'catalog.read',
    '/saas/offers': 'catalog.read',
    '/saas/tickets': 'tickets.read',
    '/saas/support': 'support.read',
    '/saas/services': 'services.read',
    '/saas/sms': 'sms.read',
    '/saas/data-requests': 'ops.read',
    '/saas/knowledge': 'kb.read',
    '/saas/team': 'team.manage',
    '/saas/announcements': 'ops.read',
    '/saas/reports': 'reports.read',
    '/saas/audit': 'audit.read',
    '/saas/settings': 'settings.read',
  };

  const visibleNav = (() => {
    const perms = session?.permissions;
    if (!perms || perms.includes('*') || session?.isRootSuperAdmin) {
      return saasNav;
    }
    const permSet = new Set(perms);
    return saasNav
      .map((g) => ({
        ...g,
        items: g.items.filter((item) => {
          const req = routePermission[item.to];
          return !req || permSet.has(req);
        }),
      }))
      .filter((g) => g.items.length > 0);
  })();

  const roleBadgeLabel =
    session?.isRootSuperAdmin
      ? 'Root Super Admin · TOTP'
      : session?.role
        ? `${session.role} · TOTP`
        : 'TOTP Verified';

  const countsByRoute: Record<string, number> = {
    '/saas/crm': (counts.newDemoLeads ?? 0) + (counts.dueFollowups ?? 0),
    '/saas/payments': counts.pendingPayments,
    '/saas/refunds': counts.pendingRefunds,
    '/saas/subscriptions': counts.expiringSubscriptions,
    '/saas/support': counts.pendingSupportRequests + counts.activeSupportSessions,
  };

  const onSignOut = async () => {
    await logoutAdminSession();
    window.location.replace('/');
  };

  return (
    <AdminShellCtx.Provider value={{ session, counts, refreshShell }}>
      <div className="hisabiq-design-preview hisabiq-app flex min-h-screen w-full bg-background font-sans text-ink">
        <aside
          data-saas-sidebar=""
          className={`group/sidebar sticky top-0 z-20 hidden h-screen shrink-0 flex-col overflow-hidden border-r border-sidebar-border bg-sidebar transition-[width] duration-200 lg:flex ${
            collapsed ? 'w-16' : 'w-64'
          }`}
        >
          <div className={`flex h-14 shrink-0 items-center ${collapsed ? 'justify-center px-1' : 'justify-between gap-2 px-3'}`}>
            <Link
              to="/saas/home"
              aria-label="Control Center home"
              className="flex min-w-0 items-center gap-2 rounded-md focus-visible:ring-2 focus-visible:ring-sidebar-ring"
            >
              <LogoMark size={28} />
              {!collapsed && <span className="truncate text-[13px] font-semibold text-sidebar-foreground">Control Center</span>}
            </Link>
            {!collapsed && (
              <button
                type="button"
                onClick={toggleCollapsed}
                aria-label="Collapse Control Center sidebar"
                title="Collapse sidebar"
                className="grid size-9 shrink-0 place-items-center rounded-md text-ink-500 hover:bg-sidebar-accent focus-visible:ring-2 focus-visible:ring-sidebar-ring"
              >
                <PanelLeftClose className="size-[18px]" aria-hidden="true" />
              </button>
            )}
          </div>
          {collapsed && (
            <button
              type="button"
              onClick={toggleCollapsed}
              aria-label="Expand Control Center sidebar"
              title="Expand sidebar"
              className="mx-auto mb-2 grid size-9 shrink-0 place-items-center rounded-md text-ink-500 hover:bg-sidebar-accent focus-visible:ring-2 focus-visible:ring-sidebar-ring"
            >
              <PanelLeftOpen className="size-[18px]" aria-hidden="true" />
            </button>
          )}
          <NavigationTree
            groups={visibleNav}
            countsByRoute={countsByRoute}
            myQueue={myQueue}
            collapsed={collapsed}
            title="Control Center"
          />
          <div className="shrink-0 border-t border-sidebar-border p-2.5">
            <button
              type="button"
              onClick={() => void onSignOut()}
              aria-label={collapsed ? 'Sign out' : undefined}
              title={collapsed ? 'Sign out' : undefined}
              className={`flex min-h-9 w-full items-center gap-2.5 rounded-lg px-2.5 text-[13px] text-sidebar-foreground hover:bg-sidebar-accent focus-visible:ring-2 focus-visible:ring-sidebar-ring ${collapsed ? 'justify-center' : ''}`}
            >
              <LogOut aria-hidden="true" className="size-[18px] shrink-0" />
              {!collapsed && <span>Sign out</span>}
            </button>
            {!collapsed && (
              <p className="mt-1 px-2.5 text-[11px] leading-snug text-ink-500">
                Live Control D1 · Google + TOTP
              </p>
            )}
          </div>
        </aside>

        <div className="flex min-w-0 flex-1 flex-col">
          <header className="sticky top-0 z-30 border-b border-border bg-card/95 backdrop-blur">
            <div className="flex min-h-14 items-center gap-2 px-3 sm:gap-3 sm:px-4 lg:px-6">
              <button
                ref={drawerTrigger}
                type="button"
                aria-label="Open Control Center navigation"
                aria-controls="saas-mobile-drawer"
                aria-expanded={drawerOpen}
                onClick={() => setDrawerOpen(true)}
                className="hisabiq-button hisabiq-btn-tactile grid size-9 shrink-0 place-items-center rounded-md text-ink-600 hover:bg-sidebar-accent focus-visible:ring-2 focus-visible:ring-sidebar-ring lg:hidden"
              >
                <Menu aria-hidden="true" className="size-5" />
              </button>
              <Link
                to="/saas/home"
                aria-label="Control Center home"
                className="shrink-0 rounded-md focus-visible:ring-2 focus-visible:ring-sidebar-ring lg:hidden"
              >
                <LogoMark size={28} />
              </Link>
              <div className="flex min-w-0 flex-1 items-center gap-2">
                <span className="block truncate text-[13px] font-semibold text-ink">HisabIQ Control Center</span>
                <span className="hidden shrink-0 rounded-md bg-teal-50 px-1.5 py-0.5 text-[11px] font-medium text-teal-800 dark:bg-teal-950/70 dark:text-teal-200 sm:inline-flex">
                  Control D1 Live
                </span>
              </div>
              <NotificationBell initialUnreadCount={counts.unreadNotifications ?? 0} />
              <button
                type="button"
                onClick={() => setTheme(resolvedTheme === 'dark' ? 'light' : 'dark')}
                aria-label={resolvedTheme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
                title={resolvedTheme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
                data-admin-theme-toggle=""
                className="hisabiq-button hisabiq-btn-tactile grid size-9 shrink-0 place-items-center rounded-md border border-border bg-card text-ink-600 hover:bg-sidebar-accent focus-visible:ring-2 focus-visible:ring-sidebar-ring"
              >
                {resolvedTheme === 'dark' ? (
                  <Sun aria-hidden="true" className="size-4" />
                ) : (
                  <Moon aria-hidden="true" className="size-4" />
                )}
              </button>
              <div className="hidden items-center gap-2 rounded-lg border border-border bg-card px-2.5 py-1 sm:flex">
                <ShieldCheck aria-hidden="true" className="size-4 shrink-0 text-teal-600" />
                <div className="min-w-0 leading-tight">
                  <p className="max-w-[160px] truncate text-xs font-medium text-ink">
                    {session?.displayName || session?.email || session?.subject || 'Super Admin'}
                  </p>
                  <p className="text-[10px] text-ink-500">{roleBadgeLabel}</p>
                </div>
              </div>
              <a
                href="/"
                title="Platform Auth Home"
                className="hisabiq-button hisabiq-btn-tactile ref-action hidden h-9 shrink-0 items-center gap-1.5 rounded-md border border-border bg-card px-3 text-[13px] font-medium text-ink hover:bg-sidebar-accent focus-visible:ring-2 focus-visible:ring-sidebar-ring md:inline-flex"
              >
                Auth Home
              </a>
            </div>
            <MobileModuleStrip groups={visibleNav} countsByRoute={countsByRoute} myQueue={myQueue} />
          </header>

          <main id="saas-main" tabIndex={-1} className="min-w-0 flex-1 px-3 py-4 sm:px-4 sm:py-5 lg:px-6">
            <div key={location.pathname} data-admin-page-motion="" className="admin-page-enter">
              <Outlet />
            </div>
          </main>
        </div>

        {createPortal(
          drawerOpen ? (
            <div
              className="admin-modal-backdrop fixed inset-0 z-[100] bg-ink/50 lg:hidden"
              onMouseDown={(event) => {
                if (event.target === event.currentTarget) closeDrawer();
              }}
            >
              <div
                ref={drawerPanel}
                role="dialog"
                aria-modal="true"
                aria-label="Control Center navigation"
                id="saas-mobile-drawer"
                className="admin-drawer-left flex h-full w-[min(320px,calc(100vw-40px))] flex-col overflow-hidden border-r border-sidebar-border bg-sidebar shadow-pop"
              >
                <div className="flex h-14 shrink-0 items-center justify-between border-b border-sidebar-border px-3">
                  <Link
                    to="/saas/home"
                    onClick={() => closeDrawer(false)}
                    className="flex items-center gap-2 text-[13px] font-semibold text-sidebar-foreground"
                  >
                    <LogoMark size={28} /> Control Center
                  </Link>
                  <button
                    type="button"
                    onClick={() => closeDrawer()}
                    aria-label="Close Control Center navigation"
                    className="grid size-9 place-items-center rounded-md text-ink-600 hover:bg-sidebar-accent focus-visible:ring-2 focus-visible:ring-sidebar-ring"
                  >
                    <X className="size-5" aria-hidden="true" />
                  </button>
                </div>
                <NavigationTree
                  groups={visibleNav}
                  countsByRoute={countsByRoute}
                  myQueue={myQueue}
                  title="Control Center drawer"
                  onNavigate={() => closeDrawer(false)}
                />
                <button
                  type="button"
                  onClick={() => void onSignOut()}
                  className="flex min-h-12 items-center gap-2 border-t border-sidebar-border px-5 text-[13px] text-sidebar-foreground hover:bg-sidebar-accent"
                >
                  <LogOut aria-hidden="true" className="size-4" /> Sign out
                </button>
              </div>
            </div>
          ) : null,
          document.body,
        )}
      </div>
    </AdminShellCtx.Provider>
  );
}
