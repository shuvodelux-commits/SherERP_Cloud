/**
 * M12 Phase 2, Phase 3 & Phase 4 (P2-T3 / P2-T4 / P3-T5 / P4-T2): Flag-Gated Local SQLite Shadow-Read Coordinator & Logout Wipe.
 *
 * - Default-OFF (`hisabiq_local_sqlite_shadow_v1` unset) so live UI behavior
 *   is 100% unchanged unless explicitly opted in.
 * - Strictly isolates each shop to its own Worker client and tears down the
 *   previous shop's Worker on shop switch, explicit clear, or logout.
 * - Uses an operation epoch counter so in-flight mirrors cancelled by logout,
 *   clear, disable, or shop switch never overwrite newer state.
 * - Exposes `getVerifiedReadClient(shopId)` for P2-T4 read-first offline
 *   hydration strictly gated on matching shopId and verified parity, plus
 *   `getActiveClient(shopId)` and `ensureActiveClient(shopId)` so Phase 3/4
 *   write-path shares the single OPFS-SAHPool Worker per shop regardless of
 *   whether SessionProvider or live hydration initializes first.
 * - Completely non-throwing: shadow-read mirror, parity check, clear, and
 *   logout wipe never break live ERP hydration or block sign-out.
 */
import {
  isValidLocalSqliteShopId,
  type OpfsSahPoolSupportResult,
} from './local-sqlite-protocol.ts';
import { DEFAULT_OPFS_SAHPOOL_DIRECTORY } from './local-sqlite-opfs-driver.ts';
import {
  createLocalSqliteWorkerClient,
  type LocalSqliteWorkerClient,
} from './local-sqlite-worker-client.ts';

export const LOCAL_SQLITE_SHADOW_FLAG_KEY = 'hisabiq_local_sqlite_shadow_v1';

export type ShadowReadDiagnosticsStatus =
  | 'disabled'
  | 'idle'
  | 'syncing'
  | 'ready'
  | 'drift'
  | 'fallback'
  | 'error';

export interface ShadowReadCountsSummary {
  readonly products: number;
  readonly parties: number;
  readonly sales: number;
  readonly purchases: number;
}

export interface ShadowReadDiagnosticsSnapshot {
  readonly enabled: boolean;
  readonly status: ShadowReadDiagnosticsStatus;
  readonly vfs: OpfsSahPoolSupportResult['vfs'];
  readonly shopId: string | null;
  readonly lastSyncedAtMs: number | null;
  readonly parityMatched: boolean | null;
  readonly mismatchCount: number;
  readonly latencyMs: number | null;
  readonly counts: ShadowReadCountsSummary | null;
  readonly lastError: string | null;
}

export interface ShadowStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export type ShadowWorkerClientFactory = (args: {
  readonly shopId: string;
}) => LocalSqliteWorkerClient;

export interface CreateShadowCoordinatorOptions {
  readonly storage?: ShadowStorageLike | null;
  readonly clientFactory?: ShadowWorkerClientFactory;
  readonly purgeOpfsStorage?: () => Promise<void>;
}

export interface LocalSqliteShadowCoordinator {
  isEnabled(): boolean;
  setEnabled(enabled: boolean): void;
  getSnapshot(): ShadowReadDiagnosticsSnapshot;
  subscribe(listener: () => void): () => void;
  mirrorAndVerifyBundle(
    shopId: string,
    bundle: Record<string, unknown>,
    options?: { readonly syncedAtMs?: number },
  ): Promise<ShadowReadDiagnosticsSnapshot>;
  getActiveClient(shopId: string): LocalSqliteWorkerClient | null;
  ensureActiveClient(shopId: string): LocalSqliteWorkerClient | null;
  getVerifiedReadClient(shopId: string): LocalSqliteWorkerClient | null;
  clearMirror(): Promise<void>;
  wipeOnLogout(): Promise<void>;
}

function resolveDefaultStorage(): ShadowStorageLike | null {
  try {
    const g = globalThis as Record<string, unknown>;
    const ls = g.localStorage as ShadowStorageLike | undefined;
    if (
      ls &&
      typeof ls.getItem === 'function' &&
      typeof ls.setItem === 'function' &&
      typeof ls.removeItem === 'function'
    ) {
      return ls;
    }
    return null;
  } catch {
    return null;
  }
}

function readFlag(storage: ShadowStorageLike | null): boolean {
  if (!storage) return false;
  try {
    return storage.getItem(LOCAL_SQLITE_SHADOW_FLAG_KEY) === '1';
  } catch {
    return false;
  }
}

function writeFlag(storage: ShadowStorageLike | null, enabled: boolean): void {
  if (!storage) return;
  try {
    if (enabled) {
      storage.setItem(LOCAL_SQLITE_SHADOW_FLAG_KEY, '1');
    } else {
      storage.removeItem(LOCAL_SQLITE_SHADOW_FLAG_KEY);
    }
  } catch {
    // Ignore storage quota or private-mode restrictions
  }
}

function sanitizeErrorMessage(err: unknown): string {
  const msg = err instanceof Error ? err.message : 'Local shadow storage sync failed';
  return msg.replace(/\s+/g, ' ').trim().slice(0, 200) || 'Local shadow storage sync failed';
}

function buildResetSnapshot(enabled: boolean): ShadowReadDiagnosticsSnapshot {
  return Object.freeze({
    enabled,
    status: enabled ? 'idle' : 'disabled',
    vfs: 'fallback-indexeddb',
    shopId: null,
    lastSyncedAtMs: null,
    parityMatched: null,
    mismatchCount: 0,
    latencyMs: null,
    counts: null,
    lastError: null,
  });
}

async function purgeDefaultOpfsDirectory(): Promise<void> {
  try {
    const nav = (globalThis as Record<string, unknown>).navigator as
      | {
          storage?: {
            getDirectory?: () => Promise<{
              removeEntry?: (name: string, options?: { recursive?: boolean }) => Promise<void>;
            }>;
          };
        }
      | undefined;
    if (typeof nav?.storage?.getDirectory !== 'function') return;
    const root = await nav.storage.getDirectory();
    const dirName = DEFAULT_OPFS_SAHPOOL_DIRECTORY.replace(/^\/+/, '');
    if (dirName && typeof root?.removeEntry === 'function') {
      await root.removeEntry(dirName, { recursive: true });
    }
  } catch {
    // Ignore NotFoundError or restricted storage environments
  }
}

export function createLocalSqliteShadowCoordinator(
  options: CreateShadowCoordinatorOptions = {},
): LocalSqliteShadowCoordinator {
  const storage = options.storage !== undefined ? options.storage : resolveDefaultStorage();
  const clientFactory: ShadowWorkerClientFactory =
    options.clientFactory ?? (({ shopId }) => createLocalSqliteWorkerClient({ shopId }));
  const purgeOpfsStorage = options.purgeOpfsStorage ?? purgeDefaultOpfsDirectory;

  let enabled = readFlag(storage);
  let snapshot: ShadowReadDiagnosticsSnapshot = buildResetSnapshot(enabled);
  let activeShopId: string | null = null;
  let activeClient: LocalSqliteWorkerClient | null = null;
  let initializedShopId: string | null = null;
  let opEpoch = 0;
  const listeners = new Set<() => void>();

  function emit(next: ShadowReadDiagnosticsSnapshot): ShadowReadDiagnosticsSnapshot {
    snapshot = Object.freeze(next);
    for (const fn of listeners) {
      try {
        fn();
      } catch {
        // Isolate subscriber errors
      }
    }
    return snapshot;
  }

  function closeActiveClient(): void {
    if (activeClient) {
      try {
        activeClient.close();
      } catch {
        // Ignore teardown errors
      }
    }
    activeClient = null;
    activeShopId = null;
    initializedShopId = null;
  }

  function isEnabled(): boolean {
    return enabled;
  }

  function setEnabled(nextEnabled: boolean): void {
    const flag = Boolean(nextEnabled);
    if (flag === enabled) return;
    opEpoch += 1;
    enabled = flag;
    writeFlag(storage, flag);
    if (!flag) {
      closeActiveClient();
      emit(buildResetSnapshot(false));
      void Promise.resolve().then(() => purgeOpfsStorage()).catch(() => undefined);
    } else {
      emit(buildResetSnapshot(true));
    }
  }

  function getSnapshot(): ShadowReadDiagnosticsSnapshot {
    return snapshot;
  }

  function subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }

  async function mirrorAndVerifyBundle(
    shopId: string,
    bundle: Record<string, unknown>,
    opts: { readonly syncedAtMs?: number } = {},
  ): Promise<ShadowReadDiagnosticsSnapshot> {
    if (!enabled) {
      return snapshot;
    }

    const myEpoch = ++opEpoch;

    if (!isValidLocalSqliteShopId(shopId)) {
      return emit({
        ...snapshot,
        enabled: true,
        status: 'error',
        lastError: 'Invalid shopId for shadow mirror',
      });
    }

    try {
      if (activeClient && activeShopId !== shopId) {
        closeActiveClient();
      }

      if (!activeClient) {
        activeClient = clientFactory({ shopId });
        activeShopId = shopId;
        initializedShopId = null;
      }

      const client = activeClient;

      if (!client.available) {
        const vfs = client.vfs;
        const reason = client.unavailableReason;
        closeActiveClient();
        if (!enabled || myEpoch !== opEpoch) return snapshot;
        return emit({
          enabled: true,
          status: 'fallback',
          vfs,
          shopId,
          lastSyncedAtMs: null,
          parityMatched: null,
          mismatchCount: 0,
          latencyMs: null,
          counts: null,
          lastError: reason,
        });
      }

      emit({
        ...snapshot,
        enabled: true,
        status: 'syncing',
        vfs: client.vfs,
        shopId,
        lastError: null,
      });

      if (initializedShopId !== shopId) {
        await client.init();
        if (!enabled || myEpoch !== opEpoch) return snapshot;
        initializedShopId = shopId;
      }

      const mirrorRes = await client.mirrorRawBundle(bundle, opts);
      if (!enabled || myEpoch !== opEpoch) return snapshot;

      const parity = await client.compareShadowReadParity(bundle);
      if (!enabled || myEpoch !== opEpoch) return snapshot;

      const status: ShadowReadDiagnosticsStatus =
        parity.status === 'error' ? 'error' : parity.matched ? 'ready' : 'drift';

      return emit({
        enabled: true,
        status,
        vfs: client.vfs,
        shopId,
        lastSyncedAtMs: mirrorRes.syncedAtMs,
        parityMatched: parity.status === 'ok' ? parity.matched : false,
        mismatchCount: parity.mismatches.length,
        latencyMs: parity.latencyMs,
        counts: parity.counts ?? {
          products: mirrorRes.counts.products,
          parties: mirrorRes.counts.parties,
          sales: mirrorRes.counts.sales,
          purchases: mirrorRes.counts.purchases,
        },
        lastError: parity.error ?? null,
      });
    } catch (err) {
      if (!enabled || myEpoch !== opEpoch) {
        return snapshot;
      }
      return emit({
        ...snapshot,
        enabled: true,
        status: 'error',
        shopId,
        parityMatched: false,
        lastError: sanitizeErrorMessage(err),
      });
    }
  }

  function getActiveClient(shopId: string): LocalSqliteWorkerClient | null {
    if (!enabled) return null;
    if (!isValidLocalSqliteShopId(shopId)) return null;
    if (activeShopId !== shopId || !activeClient || !activeClient.available) return null;
    return activeClient;
  }

  function ensureActiveClient(shopId: string): LocalSqliteWorkerClient | null {
    if (!enabled) return null;
    if (!isValidLocalSqliteShopId(shopId)) return null;
    if (activeClient && activeShopId !== shopId) {
      closeActiveClient();
    }
    if (!activeClient) {
      const created = clientFactory({ shopId });
      if (!created.available) {
        try {
          created.close();
        } catch {
          // ignore
        }
        return null;
      }
      activeClient = created;
      activeShopId = shopId;
      initializedShopId = null;
    }
    return activeClient.available ? activeClient : null;
  }

  function getVerifiedReadClient(shopId: string): LocalSqliteWorkerClient | null {
    if (!enabled) return null;
    if (!isValidLocalSqliteShopId(shopId)) return null;
    if (snapshot.status !== 'ready' || snapshot.parityMatched !== true) return null;
    if (snapshot.shopId !== shopId || activeShopId !== shopId) return null;
    if (!activeClient || !activeClient.available) return null;
    return activeClient;
  }

  async function wipeAndReset(): Promise<void> {
    opEpoch += 1;
    const client = activeClient;
    if (client) {
      try {
        if (client.available) {
          await client.wipeShopData();
        }
      } catch {
        // Logout / clear must never be blocked by local storage cleanup errors
      } finally {
        closeActiveClient();
      }
    }
    try {
      await purgeOpfsStorage();
    } catch {
      // Logout / clear must never be blocked by OPFS directory removal errors
    }
    emit(buildResetSnapshot(enabled));
  }

  return {
    isEnabled,
    setEnabled,
    getSnapshot,
    subscribe,
    mirrorAndVerifyBundle,
    getActiveClient,
    ensureActiveClient,
    getVerifiedReadClient,
    clearMirror: wipeAndReset,
    wipeOnLogout: wipeAndReset,
  };
}

let browserCoordinator: LocalSqliteShadowCoordinator | null = null;

export function getBrowserLocalSqliteShadowCoordinator(): LocalSqliteShadowCoordinator {
  if (!browserCoordinator) {
    browserCoordinator = createLocalSqliteShadowCoordinator();
  }
  return browserCoordinator;
}

export function isLocalSqliteShadowEnabled(): boolean {
  return getBrowserLocalSqliteShadowCoordinator().isEnabled();
}

export function setLocalSqliteShadowFlag(enabled: boolean): void {
  getBrowserLocalSqliteShadowCoordinator().setEnabled(enabled);
}

export function getShadowReadDiagnostics(): ShadowReadDiagnosticsSnapshot {
  return getBrowserLocalSqliteShadowCoordinator().getSnapshot();
}

export function subscribeShadowReadDiagnostics(listener: () => void): () => void {
  return getBrowserLocalSqliteShadowCoordinator().subscribe(listener);
}

export function mirrorBundleToLocalSqliteShadow(
  shopId: string,
  bundle: Record<string, unknown>,
  options: { readonly syncedAtMs?: number } = {},
): Promise<ShadowReadDiagnosticsSnapshot> {
  return getBrowserLocalSqliteShadowCoordinator().mirrorAndVerifyBundle(shopId, bundle, options);
}

export function clearLocalSqliteShadowMirror(): Promise<void> {
  return getBrowserLocalSqliteShadowCoordinator().clearMirror();
}

export function wipeLocalSqliteShadowOnLogout(): Promise<void> {
  return getBrowserLocalSqliteShadowCoordinator().wipeOnLogout();
}
