import { createContext, useContext, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import type { IntegrationMode } from './config.ts';
import { SESSION_STORAGE_KEY, SessionStore, type SessionSnapshot } from './session.ts';
import {
  bootstrapSherErpSession,
  logoutSherErpSession,
  registerHisabiqServiceWorker,
} from './shererp-session-bridge.ts';
import { getBrowserOfflineDb } from './shererp-offline-db.ts';
import {
  getBrowserOfflineSyncEngine,
  type OfflineSyncSnapshot,
  type SherErpOfflineSyncEngine,
} from './shererp-offline-sync.ts';

export interface SessionContextValue {
  mode: IntegrationMode;
  snapshot: SessionSnapshot;
  store: SessionStore;
  offlineMode: boolean;
  offlineSync: OfflineSyncSnapshot | null;
  syncEngine: SherErpOfflineSyncEngine | null;
}

const Context = createContext<SessionContextValue | null>(null);

function hasStoredTabSession(mode: IntegrationMode): boolean {
  if (mode !== 'connected') return false;
  try {
    return typeof window !== 'undefined' && Boolean(window.sessionStorage.getItem(SESSION_STORAGE_KEY));
  } catch {
    return false;
  }
}

export function SessionProvider({ mode, children }: { mode: IntegrationMode; children: ReactNode }) {
  const storeRef = useRef<SessionStore | null>(null);
  if (storeRef.current === null) {
    storeRef.current = new SessionStore({ mode: mode === 'connected' ? 'connected' : 'preview' });
  }
  const store = storeRef.current;
  const rawSnapshot = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
  const [bootstrapDone, setBootstrapDone] = useState(() => (mode === 'shererp' ? false : !hasStoredTabSession(mode)));
  const [shererpSnapshot, setShererpSnapshot] = useState<SessionSnapshot>({ status: 'authenticating', epoch: 0 });
  const [offlineMode, setOfflineMode] = useState(false);

  const syncEngine = mode === 'shererp' ? getBrowserOfflineSyncEngine() : null;
  const offlineSync = useSyncExternalStore(
    syncEngine ? syncEngine.subscribe : () => () => undefined,
    syncEngine ? syncEngine.getSnapshot : () => null,
    () => null,
  );

  useEffect(() => {
    if (mode !== 'connected') return;
    let active = true;
    void store.restore().finally(() => {
      if (active) setBootstrapDone(true);
    });
    const activity = () => store.recordActivity();
    const onUnload = () => store.suspendForUnload();
    window.addEventListener('keydown', activity, { passive: true });
    window.addEventListener('pointerdown', activity, { passive: true });
    window.addEventListener('touchstart', activity, { passive: true });
    window.addEventListener('beforeunload', onUnload);
    window.addEventListener('pagehide', onUnload);
    return () => {
      active = false;
      window.removeEventListener('keydown', activity);
      window.removeEventListener('pointerdown', activity);
      window.removeEventListener('touchstart', activity);
      window.removeEventListener('beforeunload', onUnload);
      window.removeEventListener('pagehide', onUnload);
      store.dispose();
    };
  }, [mode, store]);

  useEffect(() => {
    if (mode !== 'connected' || rawSnapshot.status !== 'authenticated') return;
    let lastRefreshAt = Date.now();
    const maybeRefresh = () => {
      if (document.hidden || !navigator.onLine) return;
      if (Date.now() - lastRefreshAt < 11 * 60_000) return;
      lastRefreshAt = Date.now();
      void store.refresh().catch(() => undefined);
    };
    const timer = window.setInterval(maybeRefresh, 60_000);
    const onVisibility = () => {
      if (!document.hidden) maybeRefresh();
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [mode, rawSnapshot.status, rawSnapshot.epoch, store]);

  // SherERP HttpOnly cookie-session + offline PWA lifecycle
  useEffect(() => {
    if (mode !== 'shererp' || !syncEngine) return;
    let active = true;
    registerHisabiqServiceWorker();
    void syncEngine.init();

    store.logout = async () => {
      await logoutSherErpSession();
      setShererpSnapshot({ status: 'signed-out', epoch: Date.now() });
      window.location.replace('/');
    };

    const runBootstrap = async () => {
      // Instant cache-first session paint so returning users never wait on a blank screen
      const cachedSession = await getBrowserOfflineDb().loadVerifiedSession().catch(() => null);
      if (active && cachedSession) {
        setShererpSnapshot({
          status: 'authenticated',
          epoch: cachedSession.verifiedAtMs || Date.now(),
          accessToken: 'cookie-session',
          userId: cachedSession.userId,
          username: cachedSession.username,
          displayName: cachedSession.displayName,
          tenantId: cachedSession.shopId,
          businessName: cachedSession.businessName,
          roleName: cachedSession.roleName,
          timezone: cachedSession.timezone,
          permissions: [...cachedSession.permissions],
          features: [...cachedSession.features],
        });
        setBootstrapDone(true);
      }

      // Live HttpOnly cookie verification in background (fails closed on 401/signed-out)
      const boot = await bootstrapSherErpSession();
      if (!active) return;
      setOfflineMode(boot.offlineMode);
      if (boot.status === 'authenticated') {
        setShererpSnapshot({
          status: 'authenticated',
          epoch: boot.verifiedAtMs || Date.now(),
          accessToken: 'cookie-session',
          userId: boot.userId,
          username: boot.username,
          displayName: boot.displayName,
          tenantId: boot.tenantId,
          businessName: boot.businessName,
          roleName: boot.roleName,
          timezone: boot.timezone,
          permissions: [...boot.permissions],
          features: [...boot.features],
        });
      } else {
        setShererpSnapshot({ status: 'signed-out', epoch: Date.now() });
      }
      setBootstrapDone(true);
    };
    void runBootstrap();

    const onOnline = () => {
      setOfflineMode(false);
      syncEngine.setOnlineState(true);
    };
    const onOffline = () => {
      setOfflineMode(true);
      syncEngine.setOnlineState(false);
    };
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      active = false;
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, [mode, store, syncEngine]);

  const snapshot: SessionSnapshot =
    mode === 'shererp'
      ? bootstrapDone
        ? shererpSnapshot
        : { status: 'authenticating', epoch: 0 }
      : mode === 'connected' && !bootstrapDone && rawSnapshot.status === 'signed-out'
        ? { status: 'authenticating', epoch: rawSnapshot.epoch }
        : rawSnapshot;

  return (
    <Context.Provider value={{ mode, snapshot, store, offlineMode, offlineSync, syncEngine }}>
      {children}
    </Context.Provider>
  );
}

export function useSession(): SessionContextValue {
  const context = useContext(Context);
  if (context === null) throw new Error('SessionProvider is required for authenticated routes');
  return context;
}
