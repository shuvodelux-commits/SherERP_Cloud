import { useEffect, useState, type ReactNode } from 'react';
import { toast } from 'sonner';
import { useSession } from './SessionProvider.tsx';
import { hydrateSherErpFromOfflineCache, hydrateSherErpLiveStores, setSherErpWriteErrorHandler } from './shererp-live-store.ts';
import { LogoMark } from '../components/brand/Logo';

/**
 * Production-grade SherERP session & live-store hydration gate.
 *
 * Uses stale-while-revalidate boot:
 * - Returning visits hydrate immediately from IndexedDB (< 20ms) and render
 *   `<AppShell />` with zero blank screen while live D1 data refreshes silently.
 * - First-time cold loads render a calm branded workspace skeleton instead of a
 *   blank white screen, and fail closed to `/` on 401/unauthorized.
 */
export function SherErpSessionGate({ children }: { children: ReactNode }) {
  const { mode, snapshot, syncEngine } = useSession();
  const [hydratedKey, setHydratedKey] = useState<string | null>(null);
  const [unauthorized, setUnauthorized] = useState(false);

  const isAuthenticated = mode === 'shererp' && snapshot.status === 'authenticated';
  const shopId = isAuthenticated ? snapshot.tenantId : '';
  const authKey = isAuthenticated ? `${snapshot.tenantId}:${snapshot.userId}` : null;
  const businessName = isAuthenticated ? snapshot.businessName : '';
  const displayName = isAuthenticated ? snapshot.displayName : '';
  const isStaffSession = isAuthenticated ? snapshot.features.includes('staff-rbac') : false;

  useEffect(() => {
    if (!isAuthenticated || !authKey) return;
    let active = true;
    setUnauthorized(false);
    setSherErpWriteErrorHandler((_endpoint, message) => {
      if (active) toast.error(message);
    });

    const hydrateOptions = {
      shopId,
      syncEngine,
      businessName,
      displayName,
      isStaffSession,
    };

    // 1. Instant cache-first hydration so returning users see the live app immediately
    void hydrateSherErpFromOfflineCache(hydrateOptions).then(hadCache => {
      if (active && hadCache) {
        setHydratedKey(authKey);
      }
    });

    // 2. Two-phase live D1 refresh: Phase 1 (6 critical endpoints) unblocks cold loads early,
    //    Phase 2 hydrates remaining modules in the background; still fails closed on 401.
    void hydrateSherErpLiveStores({
      ...hydrateOptions,
      onCriticalReady: () => {
        if (active) setHydratedKey(authKey);
      },
    }).then(result => {
      if (!active) return;
      if (result.status === 'unauthorized') {
        setUnauthorized(true);
        return;
      }
      setHydratedKey(authKey);
    });
    return () => {
      active = false;
    };
  }, [isAuthenticated, authKey, shopId, businessName, displayName, isStaffSession, syncEngine]);

  if (mode !== 'shererp') {
    return <>{children}</>;
  }

  if (snapshot.status === 'authenticating' || (snapshot.status === 'authenticated' && hydratedKey !== authKey && !unauthorized)) {
    return (
      <div
        role="status"
        aria-live="polite"
        aria-label="Opening workspace"
        data-shererp-boot-shell="true"
        className="flex min-h-screen bg-background"
      >
        <div className="fixed inset-x-0 top-0 z-50 h-0.5 overflow-hidden bg-teal-500/15" aria-hidden="true">
          <div className="h-full w-1/3 animate-pulse rounded-full bg-teal-600" />
        </div>
        <aside aria-hidden="true" className="hidden w-64 shrink-0 flex-col border-r border-sidebar-border bg-sidebar p-3 lg:flex">
          <div className="flex h-10 items-center gap-2.5 px-2">
            <LogoMark size={26} />
            <div className="h-4 w-20 animate-pulse rounded bg-ink-100" />
          </div>
          <div className="mt-4 h-12 animate-pulse rounded-lg border border-sidebar-border bg-card" />
          <div className="mt-5 space-y-2.5 px-1">
            <div className="h-8 animate-pulse rounded-lg bg-ink-100/70" />
            <div className="h-8 animate-pulse rounded-lg bg-ink-100/60" />
            <div className="h-8 animate-pulse rounded-lg bg-ink-100/50" />
            <div className="h-8 animate-pulse rounded-lg bg-ink-100/40" />
          </div>
        </aside>
        <div className="flex min-w-0 flex-1 flex-col">
          <header aria-hidden="true" className="flex h-14 items-center justify-between border-b border-border bg-card px-4">
            <div className="flex items-center gap-2 lg:hidden">
              <LogoMark size={26} />
            </div>
            <div className="h-9 w-full max-w-md animate-pulse rounded-lg bg-ink-50" />
            <div className="ml-3 flex items-center gap-2">
              <div className="size-9 animate-pulse rounded-lg bg-ink-50" />
              <div className="size-9 animate-pulse rounded-full bg-ink-100" />
            </div>
          </header>
          <main className="mx-auto w-full max-w-[1440px] flex-1 space-y-4 p-4 lg:p-6">
            <div aria-hidden="true" className="grid grid-cols-2 gap-3 lg:grid-cols-4">
              <div className="h-24 animate-pulse rounded-xl border border-border bg-card" />
              <div className="h-24 animate-pulse rounded-xl border border-border bg-card" />
              <div className="h-24 animate-pulse rounded-xl border border-border bg-card" />
              <div className="h-24 animate-pulse rounded-xl border border-border bg-card" />
            </div>
            <div aria-hidden="true" className="h-72 animate-pulse rounded-xl border border-border bg-card" />
          </main>
        </div>
      </div>
    );
  }

  if (snapshot.status !== 'authenticated' || unauthorized) {
    if (typeof window !== 'undefined' && window.location.pathname !== '/') {
      window.location.replace('/');
    }
    return null;
  }

  return <>{children}</>;
}
