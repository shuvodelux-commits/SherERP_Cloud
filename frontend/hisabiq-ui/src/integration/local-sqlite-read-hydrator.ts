/**
 * M12 Phase 2 (P2-T4 / P2-T5): Read-First Offline Hydration Cutover with Automatic IndexedDB Fallback.
 *
 * - Default-OFF (`hisabiq_local_sqlite_read_cutover_v1` unset) so live UI reads
 *   stay on the existing IndexedDB path until explicitly opted in.
 * - Serves Dashboard, Products, Parties, and Reports from the verified per-shop
 *   Local SQLite OPFS Worker when cutover is enabled, parity is verified, and
 *   the requested `shopId` matches the mirrored shop.
 * - Automatically falls back to the caller-supplied IndexedDB reader on any
 *   mismatch, drift, unavailable OPFS, or runtime SQLite error, and trips a
 *   session circuit breaker until the next fresh verified mirror succeeds.
 * - Exposes referentially stable `getSnapshot()` + `subscribe()` for React
 *   `useSyncExternalStore`.
 */
import type {
  ShadowDashboardSummary,
  ShadowPartyRow,
  ShadowProductRow,
  ShadowReportsSummary,
} from './local-sqlite-adapter.ts';
import { isValidLocalSqliteShopId } from './local-sqlite-protocol.ts';
import {
  getBrowserLocalSqliteShadowCoordinator,
  type LocalSqliteShadowCoordinator,
  type ShadowStorageLike,
} from './local-sqlite-shadow-coordinator.ts';
import type { LocalSqliteWorkerClient } from './local-sqlite-worker-client.ts';

export const LOCAL_SQLITE_READ_CUTOVER_FLAG_KEY = 'hisabiq_local_sqlite_read_cutover_v1';

export type OfflineHydrationSource = 'local-sqlite' | 'indexeddb-fallback';

export type OfflineHydrationFallbackReason =
  | null
  | 'cutover-disabled'
  | 'invalid-shop-id'
  | 'circuit-open'
  | 'parity-not-verified'
  | 'mirror-not-ready'
  | 'shop-mismatch'
  | 'sqlite-read-error';

export interface HydratedReadResult<TData> {
  readonly source: OfflineHydrationSource;
  readonly fallbackReason: OfflineHydrationFallbackReason;
  readonly latencyMs: number;
  readonly data: TData;
}

export interface ReadCutoverSnapshot {
  readonly cutoverEnabled: boolean;
  readonly circuitOpen: boolean;
}

export interface CreateLocalSqliteReadHydratorOptions {
  readonly coordinator?: LocalSqliteShadowCoordinator;
  readonly storage?: ShadowStorageLike | null;
}

export interface LocalSqliteReadHydrator {
  isCutoverEnabled(): boolean;
  setCutoverEnabled(enabled: boolean): void;
  isCircuitOpen(): boolean;
  resetCircuit(): void;
  getSnapshot(): ReadCutoverSnapshot;
  subscribe(listener: () => void): () => void;
  readDashboardSummaryOfflineFirst<TFallback = ShadowDashboardSummary>(
    shopId: string,
    fallbackReader: () => Promise<TFallback> | TFallback,
  ): Promise<HydratedReadResult<ShadowDashboardSummary | TFallback>>;
  readProductsOfflineFirst<TFallback = readonly ShadowProductRow[]>(
    shopId: string,
    filters: {
      readonly search?: string;
      readonly category?: string;
      readonly lowStockOnly?: boolean;
      readonly limit?: number;
    },
    fallbackReader: () => Promise<TFallback> | TFallback,
  ): Promise<HydratedReadResult<readonly ShadowProductRow[] | TFallback>>;
  readPartiesOfflineFirst<TFallback = readonly ShadowPartyRow[]>(
    shopId: string,
    filters: {
      readonly role?: string;
      readonly search?: string;
      readonly dueOnly?: boolean;
      readonly limit?: number;
    },
    fallbackReader: () => Promise<TFallback> | TFallback,
  ): Promise<HydratedReadResult<readonly ShadowPartyRow[] | TFallback>>;
  readReportsSummaryOfflineFirst<TFallback = ShadowReportsSummary>(
    shopId: string,
    filters: { readonly fromDate?: string; readonly toDate?: string },
    fallbackReader: () => Promise<TFallback> | TFallback,
  ): Promise<HydratedReadResult<ShadowReportsSummary | TFallback>>;
  dispose(): void;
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

function readCutoverFlag(storage: ShadowStorageLike | null): boolean {
  if (!storage) return false;
  try {
    return storage.getItem(LOCAL_SQLITE_READ_CUTOVER_FLAG_KEY) === '1';
  } catch {
    return false;
  }
}

function writeCutoverFlag(storage: ShadowStorageLike | null, enabled: boolean): void {
  if (!storage) return;
  try {
    if (enabled) {
      storage.setItem(LOCAL_SQLITE_READ_CUTOVER_FLAG_KEY, '1');
    } else {
      storage.removeItem(LOCAL_SQLITE_READ_CUTOVER_FLAG_KEY);
    }
  } catch {
    // Ignore storage quota or private-mode restrictions
  }
}

export function createLocalSqliteReadHydrator(
  options: CreateLocalSqliteReadHydratorOptions = {},
): LocalSqliteReadHydrator {
  const coordinator = options.coordinator ?? getBrowserLocalSqliteShadowCoordinator();
  const storage = options.storage !== undefined ? options.storage : resolveDefaultStorage();

  let cutoverEnabled = readCutoverFlag(storage);
  let circuitOpen = false;
  let snapshot: ReadCutoverSnapshot = Object.freeze({ cutoverEnabled, circuitOpen });
  const listeners = new Set<() => void>();

  function emitIfChanged(): void {
    if (snapshot.cutoverEnabled === cutoverEnabled && snapshot.circuitOpen === circuitOpen) {
      return;
    }
    snapshot = Object.freeze({ cutoverEnabled, circuitOpen });
    for (const fn of listeners) {
      try {
        fn();
      } catch {
        // Isolate subscriber errors
      }
    }
  }

  const unsubscribe = coordinator.subscribe(() => {
    const snap = coordinator.getSnapshot();
    if (snap.status === 'ready' && snap.parityMatched === true && circuitOpen) {
      circuitOpen = false;
      emitIfChanged();
    }
  });

  function isCutoverEnabled(): boolean {
    return cutoverEnabled;
  }

  function setCutoverEnabled(enabled: boolean): void {
    const next = Boolean(enabled);
    if (next === cutoverEnabled && !circuitOpen) return;
    cutoverEnabled = next;
    circuitOpen = false;
    writeCutoverFlag(storage, cutoverEnabled);
    emitIfChanged();
  }

  function isCircuitOpen(): boolean {
    return circuitOpen;
  }

  function resetCircuit(): void {
    if (!circuitOpen) return;
    circuitOpen = false;
    emitIfChanged();
  }

  function getSnapshot(): ReadCutoverSnapshot {
    return snapshot;
  }

  function subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }

  function resolveClientOrFallbackReason(shopId: string): {
    readonly client: LocalSqliteWorkerClient | null;
    readonly reason: OfflineHydrationFallbackReason;
  } {
    if (!cutoverEnabled) {
      return { client: null, reason: 'cutover-disabled' };
    }
    if (!isValidLocalSqliteShopId(shopId)) {
      return { client: null, reason: 'invalid-shop-id' };
    }
    if (circuitOpen) {
      return { client: null, reason: 'circuit-open' };
    }

    const snap = coordinator.getSnapshot();
    if (snap.status === 'drift') {
      return { client: null, reason: 'parity-not-verified' };
    }
    if (snap.status !== 'ready' || snap.parityMatched !== true) {
      return { client: null, reason: 'mirror-not-ready' };
    }
    if (snap.shopId !== shopId) {
      return { client: null, reason: 'shop-mismatch' };
    }

    const client = coordinator.getVerifiedReadClient(shopId);
    if (!client) {
      return { client: null, reason: 'mirror-not-ready' };
    }
    return { client, reason: null };
  }

  async function executeOfflineFirst<TSqlite, TFallback>(
    shopId: string,
    readFromSqlite: (client: LocalSqliteWorkerClient) => Promise<TSqlite>,
    fallbackReader: () => Promise<TFallback> | TFallback,
  ): Promise<HydratedReadResult<TSqlite | TFallback>> {
    const startedAt = Date.now();
    const resolved = resolveClientOrFallbackReason(shopId);

    if (!resolved.client) {
      const data = await fallbackReader();
      return {
        source: 'indexeddb-fallback',
        fallbackReason: resolved.reason,
        latencyMs: Math.max(0, Date.now() - startedAt),
        data,
      };
    }

    try {
      const data = await readFromSqlite(resolved.client);
      return {
        source: 'local-sqlite',
        fallbackReason: null,
        latencyMs: Math.max(0, Date.now() - startedAt),
        data,
      };
    } catch {
      circuitOpen = true;
      emitIfChanged();
      const data = await fallbackReader();
      return {
        source: 'indexeddb-fallback',
        fallbackReason: 'sqlite-read-error',
        latencyMs: Math.max(0, Date.now() - startedAt),
        data,
      };
    }
  }

  return {
    isCutoverEnabled,
    setCutoverEnabled,
    isCircuitOpen,
    resetCircuit,
    getSnapshot,
    subscribe,

    readDashboardSummaryOfflineFirst(shopId, fallbackReader) {
      return executeOfflineFirst(
        shopId,
        (client) => client.queryDashboardSummary(),
        fallbackReader,
      );
    },

    readProductsOfflineFirst(shopId, filters, fallbackReader) {
      return executeOfflineFirst(
        shopId,
        (client) => client.queryProducts(filters),
        fallbackReader,
      );
    },

    readPartiesOfflineFirst(shopId, filters, fallbackReader) {
      return executeOfflineFirst(
        shopId,
        (client) => client.queryParties(filters),
        fallbackReader,
      );
    },

    readReportsSummaryOfflineFirst(shopId, filters, fallbackReader) {
      return executeOfflineFirst(
        shopId,
        (client) => client.queryReportsSummary(filters),
        fallbackReader,
      );
    },

    dispose(): void {
      unsubscribe();
      listeners.clear();
    },
  };
}

let browserHydrator: LocalSqliteReadHydrator | null = null;

export function getBrowserLocalSqliteReadHydrator(): LocalSqliteReadHydrator {
  if (!browserHydrator) {
    browserHydrator = createLocalSqliteReadHydrator();
  }
  return browserHydrator;
}

export function isLocalSqliteReadCutoverEnabled(): boolean {
  return getBrowserLocalSqliteReadHydrator().isCutoverEnabled();
}

export function setLocalSqliteReadCutoverFlag(enabled: boolean): void {
  getBrowserLocalSqliteReadHydrator().setCutoverEnabled(enabled);
}

export function getLocalSqliteReadCutoverSnapshot(): ReadCutoverSnapshot {
  return getBrowserLocalSqliteReadHydrator().getSnapshot();
}

export function subscribeLocalSqliteReadCutover(listener: () => void): () => void {
  return getBrowserLocalSqliteReadHydrator().subscribe(listener);
}
