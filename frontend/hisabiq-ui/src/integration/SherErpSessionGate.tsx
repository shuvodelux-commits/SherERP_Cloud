import { useEffect, useState, type ReactNode } from 'react';
import { useSession } from './SessionProvider.tsx';
import { hydrateSherErpLiveStores } from './shererp-live-store.ts';

/**
 * Invisible SherERP session & live-store hydration gate.
 *
 * ZERO visual footprint: renders the exact untouched HisabIQ_ui `<AppShell />`
 * and `src/pages/*` directly once the Owner HttpOnly cookie session is verified
 * and live `/api/owner/*` data has hydrated the stores.
 */
export function SherErpSessionGate({ children }: { children: ReactNode }) {
  const { mode, snapshot, syncEngine } = useSession();
  const [hydratedKey, setHydratedKey] = useState<string | null>(null);
  const [unauthorized, setUnauthorized] = useState(false);

  const authKey =
    mode === 'shererp' && snapshot.status === 'authenticated'
      ? `${snapshot.tenantId}:${snapshot.userId}:${snapshot.epoch}`
      : null;

  useEffect(() => {
    if (mode !== 'shererp' || !authKey || snapshot.status !== 'authenticated') return;
    let active = true;
    setUnauthorized(false);
    void hydrateSherErpLiveStores({
      syncEngine,
      businessName: snapshot.businessName,
      displayName: snapshot.displayName,
      isStaffSession: snapshot.features.includes('staff-rbac'),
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
  }, [mode, authKey, snapshot, syncEngine]);

  if (mode !== 'shererp') {
    return <>{children}</>;
  }

  if (snapshot.status === 'authenticating' || (snapshot.status === 'authenticated' && hydratedKey !== authKey && !unauthorized)) {
    return (
      <main
        role="status"
        aria-live="polite"
        className="flex min-h-screen items-center justify-center bg-background p-6 text-sm text-ink-600"
      >
        Verifying your session… · আপনার সেশন যাচাই হচ্ছে…
      </main>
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
