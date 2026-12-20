/**
 * M12 Phase 2 & Phase 3 (P2-T5 / P3-T5): Single-Call Live Store & Session Integration Bridge.
 *
 * Provides thin, non-throwing lifecycle hooks designed to drop into:
 * - `shererp-live-store.ts` (`notifyLiveBundlePersisted`, `hydrateOffline*`)
 * - `shererp-session-bridge.ts` (`wipeLocalSqliteOnSessionLogout`)
 *
 * Guarantees:
 * - Strictly no-op when default-OFF flags are unset (zero Worker startup cost).
 * - Initializes the single shop-scoped OPFS-SAHPool Worker via `shadowCoordinator`
 *   first so Phase 3 `writeBridge` shares it without dual-Worker lock contention.
 * - Coalesces duplicate `(shopId, syncedAtMs)` mirror requests when already verified.
 * - Never throws into live ERP hydration or blocks user sign-out.
 */
import type {
  ShadowDashboardSummary,
  ShadowPartyRow,
  ShadowProductRow,
  ShadowReportsSummary,
} from './local-sqlite-adapter.ts';
import { isValidLocalSqliteShopId } from './local-sqlite-protocol.ts';
import {
  getBrowserLocalSqliteReadHydrator,
  type HydratedReadResult,
  type LocalSqliteReadHydrator,
} from './local-sqlite-read-hydrator.ts';
import {
  getBrowserLocalSqliteShadowCoordinator,
  type LocalSqliteShadowCoordinator,
  type ShadowReadDiagnosticsSnapshot,
  type ShadowReadDiagnosticsStatus,
} from './local-sqlite-shadow-coordinator.ts';
import {
  bindLocalSqliteWritePathShop,
  resetLocalSqliteWritePathOnLogout,
} from './local-sqlite-write-bridge.ts';

export interface LiveBundlePersistedInput {
  readonly shopId: string;
  readonly bundle: unknown;
  readonly syncedAtMs?: number;
}

export interface LiveBundleMirrorOutcome {
  readonly status: ShadowReadDiagnosticsStatus;
  readonly deduped: boolean;
  readonly snapshot: ShadowReadDiagnosticsSnapshot;
}

export interface CreateLocalSqliteLiveBridgeOptions {
  readonly coordinator?: LocalSqliteShadowCoordinator;
  readonly hydrator?: LocalSqliteReadHydrator;
}

export interface LocalSqliteLiveBridge {
  onLiveBundlePersisted(input: LiveBundlePersistedInput): Promise<LiveBundleMirrorOutcome>;
  hydrateOfflineDashboardSummary<TFallback = ShadowDashboardSummary>(
    shopId: string,
    fallbackReader: () => Promise<TFallback> | TFallback,
  ): Promise<HydratedReadResult<ShadowDashboardSummary | TFallback>>;
  hydrateOfflineProducts<TFallback = readonly ShadowProductRow[]>(
    shopId: string,
    filters: {
      readonly search?: string;
      readonly category?: string;
      readonly lowStockOnly?: boolean;
      readonly limit?: number;
    },
    fallbackReader: () => Promise<TFallback> | TFallback,
  ): Promise<HydratedReadResult<readonly ShadowProductRow[] | TFallback>>;
  hydrateOfflineParties<TFallback = readonly ShadowPartyRow[]>(
    shopId: string,
    filters: {
      readonly role?: string;
      readonly search?: string;
      readonly dueOnly?: boolean;
      readonly limit?: number;
    },
    fallbackReader: () => Promise<TFallback> | TFallback,
  ): Promise<HydratedReadResult<readonly ShadowPartyRow[] | TFallback>>;
  hydrateOfflineReportsSummary<TFallback = ShadowReportsSummary>(
    shopId: string,
    filters: { readonly fromDate?: string; readonly toDate?: string },
    fallbackReader: () => Promise<TFallback> | TFallback,
  ): Promise<HydratedReadResult<ShadowReportsSummary | TFallback>>;
  onSessionLogout(): Promise<void>;
}

function asPlainBundle(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

export function createLocalSqliteLiveBridge(
  options: CreateLocalSqliteLiveBridgeOptions = {},
): LocalSqliteLiveBridge {
  const coordinator = options.coordinator ?? getBrowserLocalSqliteShadowCoordinator();
  const hydrator = options.hydrator ?? getBrowserLocalSqliteReadHydrator();

  async function onLiveBundlePersisted(
    input: LiveBundlePersistedInput,
  ): Promise<LiveBundleMirrorOutcome> {
    const currentSnap = coordinator.getSnapshot();
    const shopId = typeof input?.shopId === 'string' ? input.shopId : '';

    if (!coordinator.isEnabled()) {
      if (isValidLocalSqliteShopId(shopId)) {
        void bindLocalSqliteWritePathShop(shopId).catch(() => undefined);
      }
      return { status: 'disabled', deduped: false, snapshot: currentSnap };
    }

    const bundle = asPlainBundle(input?.bundle);
    const syncedAtMs =
      typeof input?.syncedAtMs === 'number' && Number.isFinite(input.syncedAtMs) && input.syncedAtMs > 0
        ? Math.trunc(input.syncedAtMs)
        : undefined;

    if (!isValidLocalSqliteShopId(shopId) || !bundle) {
      return {
        status: 'error',
        deduped: false,
        snapshot: currentSnap,
      };
    }

    if (
      syncedAtMs !== undefined &&
      currentSnap.status === 'ready' &&
      currentSnap.parityMatched === true &&
      currentSnap.shopId === shopId &&
      currentSnap.lastSyncedAtMs === syncedAtMs
    ) {
      void bindLocalSqliteWritePathShop(shopId).catch(() => undefined);
      return {
        status: currentSnap.status,
        deduped: true,
        snapshot: currentSnap,
      };
    }

    try {
      const nextSnap = await coordinator.mirrorAndVerifyBundle(
        shopId,
        bundle,
        syncedAtMs !== undefined ? { syncedAtMs } : {},
      );
      // Bind Phase 3 write-path AFTER shadowCoordinator initialized the single OPFS-SAHPool Worker
      void bindLocalSqliteWritePathShop(shopId).catch(() => undefined);
      return {
        status: nextSnap.status,
        deduped: false,
        snapshot: nextSnap,
      };
    } catch {
      return {
        status: 'error',
        deduped: false,
        snapshot: coordinator.getSnapshot(),
      };
    }
  }

  async function onSessionLogout(): Promise<void> {
    try {
      resetLocalSqliteWritePathOnLogout();
    } catch {
      // Never block logout
    }
    try {
      hydrator.resetCircuit();
    } catch {
      // Never block logout
    }
    try {
      await coordinator.wipeOnLogout();
    } catch {
      // Never block logout
    }
  }

  return {
    onLiveBundlePersisted,
    hydrateOfflineDashboardSummary(shopId, fallbackReader) {
      return hydrator.readDashboardSummaryOfflineFirst(shopId, fallbackReader);
    },
    hydrateOfflineProducts(shopId, filters, fallbackReader) {
      return hydrator.readProductsOfflineFirst(shopId, filters, fallbackReader);
    },
    hydrateOfflineParties(shopId, filters, fallbackReader) {
      return hydrator.readPartiesOfflineFirst(shopId, filters, fallbackReader);
    },
    hydrateOfflineReportsSummary(shopId, filters, fallbackReader) {
      return hydrator.readReportsSummaryOfflineFirst(shopId, filters, fallbackReader);
    },
    onSessionLogout,
  };
}

let browserBridge: LocalSqliteLiveBridge | null = null;

export function getBrowserLocalSqliteLiveBridge(): LocalSqliteLiveBridge {
  if (!browserBridge) {
    browserBridge = createLocalSqliteLiveBridge();
  }
  return browserBridge;
}

export function notifyLiveBundlePersisted(
  input: LiveBundlePersistedInput,
): Promise<LiveBundleMirrorOutcome> {
  return getBrowserLocalSqliteLiveBridge().onLiveBundlePersisted(input);
}

export function hydrateOfflineDashboardSummary<TFallback = ShadowDashboardSummary>(
  shopId: string,
  fallbackReader: () => Promise<TFallback> | TFallback,
): Promise<HydratedReadResult<ShadowDashboardSummary | TFallback>> {
  return getBrowserLocalSqliteLiveBridge().hydrateOfflineDashboardSummary(shopId, fallbackReader);
}

export function hydrateOfflineProducts<TFallback = readonly ShadowProductRow[]>(
  shopId: string,
  filters: {
    readonly search?: string;
    readonly category?: string;
    readonly lowStockOnly?: boolean;
    readonly limit?: number;
  },
  fallbackReader: () => Promise<TFallback> | TFallback,
): Promise<HydratedReadResult<readonly ShadowProductRow[] | TFallback>> {
  return getBrowserLocalSqliteLiveBridge().hydrateOfflineProducts(shopId, filters, fallbackReader);
}

export function hydrateOfflineParties<TFallback = readonly ShadowPartyRow[]>(
  shopId: string,
  filters: {
    readonly role?: string;
    readonly search?: string;
    readonly dueOnly?: boolean;
    readonly limit?: number;
  },
  fallbackReader: () => Promise<TFallback> | TFallback,
): Promise<HydratedReadResult<readonly ShadowPartyRow[] | TFallback>> {
  return getBrowserLocalSqliteLiveBridge().hydrateOfflineParties(shopId, filters, fallbackReader);
}

export function hydrateOfflineReportsSummary<TFallback = ShadowReportsSummary>(
  shopId: string,
  filters: { readonly fromDate?: string; readonly toDate?: string },
  fallbackReader: () => Promise<TFallback> | TFallback,
): Promise<HydratedReadResult<ShadowReportsSummary | TFallback>> {
  return getBrowserLocalSqliteLiveBridge().hydrateOfflineReportsSummary(shopId, filters, fallbackReader);
}

export function wipeLocalSqliteOnSessionLogout(): Promise<void> {
  return getBrowserLocalSqliteLiveBridge().onSessionLogout();
}
