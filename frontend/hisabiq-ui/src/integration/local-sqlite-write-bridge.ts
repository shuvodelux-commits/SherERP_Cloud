/**
 * M12 Phase 3 & Phase 4 (P3-T5 / P4-T2): Opt-In Local SQLite Write-Path & Read-Only Delta Sync Bridge.
 *
 * - Strictly default-OFF (`hisabiq_local_sqlite_write_path_v1` unset) with zero
 *   Worker startup cost until explicitly opted in.
 * - Shares the single shop-scoped OPFS-SAHPool Worker client with
 *   `local-sqlite-shadow-coordinator.ts` (`ensureActiveClient`) whenever shadow
 *   mirror is enabled so two Workers never contend on `/hisabiq-opfs-sahpool`
 *   SyncAccessHandles regardless of boot order.
 * - Lazily binds `shopId` on first opted-in offline write, deduplicates concurrent
 *   same-shop `bindShop()` calls, fails closed on cross-shop/conflict/blocked-endpoint
 *   errors, and falls back to IndexedDB (`SherErpOfflineSyncEngine`) whenever disabled
 *   or `opfs-sahpool` is unavailable.
 * - Deduplicates concurrent `syncNow()` / reconnect passes so outbox replay and
 *   `POST /api/owner/sync/delta` never double-dispatch.
 * - Wraps `createLocalSqliteSyncCoordinator` + `POST /api/owner/sync/delta` into a
 *   reactive `useSyncExternalStore`-ready singleton with human-friendly bilingual
 *   operation labels (zero developer jargon).
 * - Guards conflict Retry/Dismiss actions from interleaving with an active sync pass.
 */
import type {
  ApplyDeltaBatchInput,
  SqliteOptimisticProjection,
  SqliteOutboxRecord,
} from './local-sqlite-adapter.ts';
import { isValidLocalSqliteShopId } from './local-sqlite-protocol.ts';
import { getBrowserLocalSqliteShadowCoordinator } from './local-sqlite-shadow-coordinator.ts';
import {
  createLocalSqliteSyncCoordinator,
  type CoordinatorSyncRunResult,
  type DismissConflictResult,
  type LocalEntityRef,
  type LocalSqliteSyncCoordinator,
} from './local-sqlite-sync-coordinator.ts';
import {
  createLocalSqliteWorkerClient,
  type LocalSqliteWorkerClient,
} from './local-sqlite-worker-client.ts';

export const LOCAL_SQLITE_WRITE_PATH_FLAG_KEY = 'hisabiq_local_sqlite_write_path_v1';

export type DeltaSyncOutcomeMode =
  | 'idle'
  | 'incremental'
  | 'full-refresh-fallback'
  | 'disabled'
  | 'error';

export interface WritePathStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface LocalSqliteWritePathSnapshot {
  readonly writePathEnabled: boolean;
  readonly active: boolean;
  readonly shopId: string | null;
  readonly syncing: boolean;
  readonly pausedForAuth: boolean;
  readonly pendingCount: number;
  readonly blockedCount: number;
  readonly conflictCount: number;
  readonly idMappingCount: number;
  readonly blockedOperationIds: readonly string[];
  readonly items: readonly SqliteOutboxRecord[];
  readonly lastSyncedAtMs: number | null;
  readonly lastDeltaAtMs: number | null;
  readonly lastDeltaMode: DeltaSyncOutcomeMode;
  readonly lastError: string | null;
}

export interface BridgeEnqueueWriteInput {
  readonly operationId?: string;
  readonly shopId?: string;
  readonly endpoint: `/api/owner/${string}`;
  readonly payload: Record<string, unknown>;
  readonly dependsOnOperationId?: string | null;
  readonly localEntityRef?: LocalEntityRef;
  readonly createdAtMs?: number;
  readonly optimisticProjection?: SqliteOptimisticProjection;
}

export interface BridgeEnqueueWriteResult {
  readonly backend: 'sqlite-opfs' | 'fallback-indexeddb';
  readonly enqueued: boolean;
  readonly duplicate?: boolean;
  readonly operationId?: string;
}

export interface DeltaSyncPullResult {
  readonly mode: DeltaSyncOutcomeMode;
  readonly fullRefreshRequired: boolean;
  readonly upsertedCount: number;
  readonly deletedCount: number;
  readonly cursorsUpdated: number;
}

export interface BridgeSyncRunResult extends CoordinatorSyncRunResult {
  readonly delta: DeltaSyncPullResult | null;
}

export interface OfflineOperationDescription {
  readonly titleEn: string;
  readonly titleBn: string;
  readonly summaryEn: string;
  readonly summaryBn: string;
}

export interface CreateLocalSqliteWriteBridgeOptions {
  readonly storage?: WritePathStorageLike | null;
  readonly sharedClientResolver?: (shopId: string) => LocalSqliteWorkerClient | null;
  readonly clientFactory?: (args: { readonly shopId: string }) => LocalSqliteWorkerClient;
  readonly fetchImpl?: typeof fetch;
  readonly isOnline?: () => boolean;
}

export interface LocalSqliteWriteBridge {
  isEnabled(): boolean;
  setEnabled(enabled: boolean): void;
  getSnapshot(): LocalSqliteWritePathSnapshot;
  subscribe(listener: () => void): () => void;
  bindShop(shopId: string): Promise<void>;
  enqueueOfflineWrite(input: BridgeEnqueueWriteInput): Promise<BridgeEnqueueWriteResult>;
  syncNow(options?: { readonly pullDelta?: boolean }): Promise<BridgeSyncRunResult>;
  pullDeltaSync(): Promise<DeltaSyncPullResult>;
  retryConflict(operationId: string): Promise<BridgeSyncRunResult | null>;
  dismissConflict(
    operationId: string,
    options?: { readonly cascadeDependents?: boolean },
  ): Promise<DismissConflictResult>;
  detachClient(): void;
  resetOnLogout(): void;
}

function resolveDefaultStorage(): WritePathStorageLike | null {
  try {
    const g = globalThis as Record<string, unknown>;
    const ls = g.localStorage as WritePathStorageLike | undefined;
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

function readFlag(storage: WritePathStorageLike | null): boolean {
  if (!storage) return false;
  try {
    return storage.getItem(LOCAL_SQLITE_WRITE_PATH_FLAG_KEY) === '1';
  } catch {
    return false;
  }
}

function writeFlag(storage: WritePathStorageLike | null, enabled: boolean): void {
  if (!storage) return;
  try {
    if (enabled) {
      storage.setItem(LOCAL_SQLITE_WRITE_PATH_FLAG_KEY, '1');
    } else {
      storage.removeItem(LOCAL_SQLITE_WRITE_PATH_FLAG_KEY);
    }
  } catch {
    // Ignore storage quota or private-mode restrictions
  }
}

function asPlainObject(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function isNonFallbackBridgeError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  return /(?:conflicting|conflict|cross-shop|online connection|blocked|invalid\s+(?:operationid|dependsonoperationid|shopid))/i.test(
    err.message,
  );
}

function pickDisplayText(payload: Record<string, unknown> | null, keys: readonly string[]): string {
  if (!payload) return '';
  for (const key of keys) {
    const val = payload[key];
    if (typeof val === 'string' && val.trim().length > 0) {
      return val.trim().slice(0, 80);
    }
  }
  return '';
}

function pickDisplayAmount(payload: Record<string, unknown> | null, keys: readonly string[]): number | null {
  if (!payload) return null;
  for (const key of keys) {
    const n = Number(payload[key]);
    if (Number.isFinite(n) && n > 0) return n;
  }
  return null;
}

/**
 * Produces calm, human-readable bilingual labels for offline queued entries and
 * conflicts without exposing raw `/api/owner/...` URLs or technical jargon.
 */
export function describeOfflineOperation(
  endpoint: string,
  rawPayload?: Record<string, unknown> | null,
): OfflineOperationDescription {
  const payload = asPlainObject(rawPayload);
  const path = typeof endpoint === 'string' ? endpoint.trim() : '';

  let titleEn = 'Saved Record';
  let titleBn = 'সংরক্ষিত এন্ট্রি';
  let subject = '';
  let amount: number | null = null;

  if (path.includes('/sales') || path.includes('/pos/')) {
    titleEn = 'POS Sale';
    titleBn = 'পস বিক্রি';
    subject = pickDisplayText(payload, ['customerName', 'partyName', 'customer', 'invoiceId', 'invoice']);
    amount = pickDisplayAmount(payload, ['total', 'grandTotal', 'netTotal', 'paidAmount', 'paid']);
  } else if (path.includes('/purchase-returns') || path.includes('/returns')) {
    titleEn = 'Return Entry';
    titleBn = 'রিটার্ন এন্ট্রি';
    subject = pickDisplayText(payload, ['invoiceId', 'customerName', 'supplierName', 'reason']);
    amount = pickDisplayAmount(payload, ['refundAmount', 'total', 'amount']);
  } else if (path.includes('/purchases')) {
    titleEn = 'Purchase Entry';
    titleBn = 'ক্রয় এন্ট্রি';
    subject = pickDisplayText(payload, ['supplierName', 'partyName', 'supplier', 'purchaseId']);
    amount = pickDisplayAmount(payload, ['total', 'grandTotal', 'paidAmount', 'paid']);
  } else if (path.includes('/parties') || path.includes('/customers') || path.includes('/suppliers') || path.includes('/vendors')) {
    titleEn = 'Party Record';
    titleBn = 'পার্টি তথ্য';
    subject = pickDisplayText(payload, ['name', 'displayName', 'partyName', 'phone']);
  } else if (path.includes('/products') || path.includes('/catalog')) {
    titleEn = 'Product';
    titleBn = 'পণ্য';
    subject = pickDisplayText(payload, ['name', 'productName', 'sku', 'barcode']);
  } else if (path.includes('/expenses')) {
    titleEn = 'Expense Entry';
    titleBn = 'খরচ এন্ট্রি';
    subject = pickDisplayText(payload, ['category', 'categoryName', 'payeeName', 'notes']);
    amount = pickDisplayAmount(payload, ['amount', 'total']);
  } else if (path.includes('/payments') || path.includes('/bank') || path.includes('/finance') || path.includes('/cash')) {
    titleEn = 'Payment Entry';
    titleBn = 'পেমেন্ট এন্ট্রি';
    subject = pickDisplayText(payload, ['partyName', 'customerName', 'supplierName', 'accountName', 'notes']);
    amount = pickDisplayAmount(payload, ['amount', 'paidAmount', 'total']);
  } else if (path.includes('/quotations')) {
    titleEn = 'Quotation';
    titleBn = 'কোটেশন';
    subject = pickDisplayText(payload, ['customerName', 'partyName']);
    amount = pickDisplayAmount(payload, ['total', 'grandTotal']);
  } else if (path.includes('/cheques')) {
    titleEn = 'Cheque Entry';
    titleBn = 'চেক এন্ট্রি';
    subject = pickDisplayText(payload, ['chequeNumber', 'bankName', 'partyName']);
    amount = pickDisplayAmount(payload, ['amount']);
  }

  const amountStr = amount !== null ? `৳${amount.toLocaleString('en-US')}` : '';
  const summaryParts = [subject, amountStr].filter(Boolean);
  const summaryEn = summaryParts.length > 0 ? summaryParts.join(' · ') : 'Queued offline entry';
  const summaryBn = summaryParts.length > 0 ? summaryParts.join(' · ') : 'অফলাইনে সংরক্ষিত এন্ট্রি';

  return { titleEn, titleBn, summaryEn, summaryBn };
}

function buildResetSnapshot(writePathEnabled: boolean): LocalSqliteWritePathSnapshot {
  return Object.freeze({
    writePathEnabled,
    active: false,
    shopId: null,
    syncing: false,
    pausedForAuth: false,
    pendingCount: 0,
    blockedCount: 0,
    conflictCount: 0,
    idMappingCount: 0,
    blockedOperationIds: [],
    items: [],
    lastSyncedAtMs: null,
    lastDeltaAtMs: null,
    lastDeltaMode: writePathEnabled ? 'idle' : 'disabled',
    lastError: null,
  });
}

export function createLocalSqliteWriteBridge(
  options: CreateLocalSqliteWriteBridgeOptions = {},
): LocalSqliteWriteBridge {
  const storage = options.storage !== undefined ? options.storage : resolveDefaultStorage();
  const sharedClientResolver =
    options.sharedClientResolver ??
    ((shopId: string) => getBrowserLocalSqliteShadowCoordinator().ensureActiveClient(shopId));
  const clientFactory =
    options.clientFactory ?? (({ shopId }) => createLocalSqliteWorkerClient({ shopId }));
  const fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
  const checkOnline =
    options.isOnline ?? (() => (typeof navigator === 'undefined' ? true : navigator.onLine !== false));

  let enabled = readFlag(storage);
  let snapshot: LocalSqliteWritePathSnapshot = buildResetSnapshot(enabled);
  let activeShopId: string | null = null;
  let activeClient: LocalSqliteWorkerClient | null = null;
  let ownsActiveClient = false;
  let activeCoordinator: LocalSqliteSyncCoordinator | null = null;
  let unsubCoordinator: (() => void) | null = null;
  let lastBoundShopId: string | null = null;
  let inFlightBindShopId: string | null = null;
  let inFlightBindPromise: Promise<void> | null = null;
  let syncNowPromise: Promise<BridgeSyncRunResult> | null = null;
  let bindEpoch = 0;
  const listeners = new Set<() => void>();

  function emit(patch: Partial<LocalSqliteWritePathSnapshot>): LocalSqliteWritePathSnapshot {
    snapshot = Object.freeze({ ...snapshot, ...patch });
    for (const fn of listeners) {
      try {
        fn();
      } catch {
        // Isolate subscriber errors
      }
    }
    return snapshot;
  }

  function syncSnapshotFromCoordinator(): void {
    if (!activeCoordinator) return;
    const cs = activeCoordinator.getSnapshot();
    emit({
      writePathEnabled: enabled,
      active: Boolean(enabled && activeClient?.available && activeShopId),
      shopId: activeShopId,
      syncing: cs.syncing,
      pausedForAuth: cs.pausedForAuth,
      pendingCount: cs.pendingCount,
      blockedCount: cs.blockedCount,
      conflictCount: cs.conflictCount,
      idMappingCount: cs.idMappingCount,
      blockedOperationIds: cs.blockedOperationIds,
      items: cs.items,
      lastSyncedAtMs: cs.lastSyncedAtMs,
      lastError: cs.lastError,
    });
  }

  function teardownActive(): void {
    if (unsubCoordinator) {
      try {
        unsubCoordinator();
      } catch {
        // ignore
      }
      unsubCoordinator = null;
    }
    activeCoordinator = null;
    if (activeClient && ownsActiveClient) {
      try {
        activeClient.close();
      } catch {
        // ignore
      }
    }
    activeClient = null;
    ownsActiveClient = false;
    activeShopId = null;
  }

  function isEnabled(): boolean {
    return enabled;
  }

  function setEnabled(nextEnabled: boolean): void {
    const flag = Boolean(nextEnabled);
    if (flag === enabled) return;
    bindEpoch += 1;
    inFlightBindShopId = null;
    inFlightBindPromise = null;
    enabled = flag;
    writeFlag(storage, flag);
    if (!flag) {
      syncNowPromise = null;
      teardownActive();
      snapshot = buildResetSnapshot(false);
      for (const fn of listeners) {
        try {
          fn();
        } catch {
          // ignore
        }
      }
    } else {
      emit({
        writePathEnabled: true,
        lastDeltaMode: 'idle',
      });
      if (lastBoundShopId) {
        void bindShop(lastBoundShopId);
      }
    }
  }

  async function runBindShop(shopId: string): Promise<void> {
    if (!isValidLocalSqliteShopId(shopId)) return;
    lastBoundShopId = shopId;
    if (!enabled) return;

    const sharedClient = sharedClientResolver(shopId);
    if (
      activeShopId === shopId &&
      activeClient &&
      activeCoordinator &&
      (!sharedClient || activeClient === sharedClient)
    ) {
      await activeCoordinator.refreshFromAdapter().catch(() => undefined);
      syncSnapshotFromCoordinator();
      return;
    }

    const myEpoch = ++bindEpoch;
    teardownActive();

    const borrowed = Boolean(sharedClient && sharedClient.available);
    const client = borrowed ? sharedClient! : clientFactory({ shopId });
    if (!client.available) {
      if (!borrowed) {
        try {
          client.close();
        } catch {
          // ignore
        }
      }
      emit({
        writePathEnabled: enabled,
        active: false,
        shopId,
        lastDeltaMode: 'disabled',
      });
      return;
    }

    try {
      await client.init();
      if (!enabled || myEpoch !== bindEpoch) {
        if (!borrowed) client.close();
        return;
      }
      const coordinator = createLocalSqliteSyncCoordinator({
        adapter: client,
        fetchImpl,
        isOnline: checkOnline,
      });
      activeShopId = shopId;
      activeClient = client;
      ownsActiveClient = !borrowed;
      activeCoordinator = coordinator;
      unsubCoordinator = coordinator.subscribe(() => syncSnapshotFromCoordinator());
      await coordinator.init();
      if (!enabled || myEpoch !== bindEpoch) {
        teardownActive();
        return;
      }
      syncSnapshotFromCoordinator();
    } catch {
      if (!borrowed) {
        try {
          client.close();
        } catch {
          // ignore
        }
      }
      if (myEpoch === bindEpoch) {
        teardownActive();
        emit({
          writePathEnabled: enabled,
          active: false,
          shopId,
          lastDeltaMode: 'error',
        });
      }
    }
  }

  function bindShop(shopId: string): Promise<void> {
    if (!isValidLocalSqliteShopId(shopId)) return Promise.resolve();
    lastBoundShopId = shopId;
    if (!enabled) return Promise.resolve();
    if (inFlightBindPromise && inFlightBindShopId === shopId) {
      return inFlightBindPromise;
    }
    const current = runBindShop(shopId).finally(() => {
      if (inFlightBindPromise === current) {
        inFlightBindPromise = null;
        inFlightBindShopId = null;
      }
    });
    inFlightBindShopId = shopId;
    inFlightBindPromise = current;
    return current;
  }

  async function enqueueOfflineWrite(
    input: BridgeEnqueueWriteInput,
  ): Promise<BridgeEnqueueWriteResult> {
    if (!enabled) {
      return { backend: 'fallback-indexeddb', enqueued: false };
    }
    if (input.shopId !== undefined) {
      if (!isValidLocalSqliteShopId(input.shopId)) {
        throw new Error('Invalid shopId for offline outbox write.');
      }
      if (activeShopId !== null && activeShopId !== input.shopId) {
        throw new Error('Cross-shop offline outbox write blocked.');
      }
      if (!activeCoordinator || !activeClient?.available) {
        await bindShop(input.shopId);
      }
    } else if ((!activeCoordinator || !activeClient?.available) && lastBoundShopId) {
      await bindShop(lastBoundShopId);
    }
    if (!activeCoordinator || !activeClient?.available) {
      return { backend: 'fallback-indexeddb', enqueued: false };
    }
    try {
      const res = await activeCoordinator.enqueueWrite(input);
      syncSnapshotFromCoordinator();
      return {
        backend: 'sqlite-opfs',
        enqueued: true,
        duplicate: res.duplicate,
        operationId: res.record.operationId,
      };
    } catch (err) {
      if (isNonFallbackBridgeError(err)) {
        throw err;
      }
      return { backend: 'fallback-indexeddb', enqueued: false };
    }
  }

  async function pullDeltaSync(): Promise<DeltaSyncPullResult> {
    if (!enabled || !checkOnline()) {
      return {
        mode: enabled ? 'idle' : 'disabled',
        fullRefreshRequired: false,
        upsertedCount: 0,
        deletedCount: 0,
        cursorsUpdated: 0,
      };
    }
    if (!activeClient?.available && lastBoundShopId) {
      await bindShop(lastBoundShopId);
    }
    if (!activeClient?.available) {
      return {
        mode: 'idle',
        fullRefreshRequired: false,
        upsertedCount: 0,
        deletedCount: 0,
        cursorsUpdated: 0,
      };
    }

    const client = activeClient;
    try {
      const storedCursors = await client.getSyncCursors();
      const cursorPayload: Record<string, string> = {};
      for (const [slice, rec] of Object.entries(storedCursors)) {
        if (rec?.cursor) cursorPayload[slice] = rec.cursor;
      }

      const res = await fetchImpl('/api/owner/sync/delta', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(
          Object.keys(cursorPayload).length > 0 ? { cursors: cursorPayload } : {},
        ),
      });

      if (!res.ok) {
        emit({ lastDeltaMode: 'full-refresh-fallback' });
        return {
          mode: 'full-refresh-fallback',
          fullRefreshRequired: true,
          upsertedCount: 0,
          deletedCount: 0,
          cursorsUpdated: 0,
        };
      }

      const body = asPlainObject(await res.json().catch(() => null));
      const data = asPlainObject(body?.data);
      if (!body || body.success !== true || !data) {
        emit({ lastDeltaMode: 'full-refresh-fallback' });
        return {
          mode: 'full-refresh-fallback',
          fullRefreshRequired: true,
          upsertedCount: 0,
          deletedCount: 0,
          cursorsUpdated: 0,
        };
      }

      if (data.fullRefreshRequired === true) {
        emit({ lastDeltaMode: 'full-refresh-fallback' });
        return {
          mode: 'full-refresh-fallback',
          fullRefreshRequired: true,
          upsertedCount: 0,
          deletedCount: 0,
          cursorsUpdated: 0,
        };
      }

      const applied = await client.applyDeltaBatch({
        slices: (asPlainObject(data.slices) ?? {}) as ApplyDeltaBatchInput['slices'],
        cursors: Array.isArray(data.cursors)
          ? (data.cursors as ApplyDeltaBatchInput['cursors'])
          : [],
        appliedAtMs:
          typeof data.generatedAtMs === 'number' && Number.isFinite(data.generatedAtMs)
            ? data.generatedAtMs
            : Date.now(),
      });

      emit({
        lastDeltaAtMs: applied.appliedAtMs,
        lastDeltaMode: 'incremental',
      });
      return {
        mode: 'incremental',
        fullRefreshRequired: false,
        upsertedCount: applied.upsertedCount,
        deletedCount: applied.deletedCount,
        cursorsUpdated: applied.cursorsUpdated,
      };
    } catch {
      emit({ lastDeltaMode: 'full-refresh-fallback' });
      return {
        mode: 'full-refresh-fallback',
        fullRefreshRequired: true,
        upsertedCount: 0,
        deletedCount: 0,
        cursorsUpdated: 0,
      };
    }
  }

  async function runSyncNow(
    opts: { readonly pullDelta?: boolean } = {},
  ): Promise<BridgeSyncRunResult> {
    if (!enabled) {
      return {
        syncedCount: 0,
        conflictCount: 0,
        failedCount: 0,
        blockedCount: 0,
        remappedOperationCount: 0,
        mappingsRecorded: 0,
        pausedForAuth: false,
        delta: null,
      };
    }
    if ((!activeCoordinator || !activeClient?.available) && lastBoundShopId) {
      await bindShop(lastBoundShopId);
    }
    if (!activeCoordinator || !activeClient?.available) {
      return {
        syncedCount: 0,
        conflictCount: 0,
        failedCount: 0,
        blockedCount: 0,
        remappedOperationCount: 0,
        mappingsRecorded: 0,
        pausedForAuth: false,
        delta: null,
      };
    }

    const syncRes = await activeCoordinator.syncNow();
    syncSnapshotFromCoordinator();

    let delta: DeltaSyncPullResult | null = null;
    if (
      opts.pullDelta !== false &&
      !syncRes.pausedForAuth &&
      checkOnline() &&
      (syncRes.syncedCount > 0 || opts.pullDelta === true)
    ) {
      delta = await pullDeltaSync();
    }

    return { ...syncRes, delta };
  }

  function syncNow(
    opts: { readonly pullDelta?: boolean } = {},
  ): Promise<BridgeSyncRunResult> {
    if (syncNowPromise) return syncNowPromise;
    const current = runSyncNow(opts).finally(() => {
      if (syncNowPromise === current) {
        syncNowPromise = null;
      }
    });
    syncNowPromise = current;
    return current;
  }

  async function retryConflict(operationId: string): Promise<BridgeSyncRunResult | null> {
    if (!enabled || !activeCoordinator || snapshot.syncing) return null;
    const syncRes = await activeCoordinator.retryConflict(operationId);
    syncSnapshotFromCoordinator();
    if (!syncRes) return null;
    let delta: DeltaSyncPullResult | null = null;
    if (!syncRes.pausedForAuth && checkOnline() && syncRes.syncedCount > 0) {
      delta = await pullDeltaSync();
    }
    return { ...syncRes, delta };
  }

  async function dismissConflict(
    operationId: string,
    opts: { readonly cascadeDependents?: boolean } = {},
  ): Promise<DismissConflictResult> {
    if (!enabled || !activeCoordinator || snapshot.syncing) {
      return { dismissed: false, removedCount: 0, removedOperationIds: [] };
    }
    const res = await activeCoordinator.dismissConflict(operationId, opts);
    syncSnapshotFromCoordinator();
    return res;
  }

  function detachClient(): void {
    bindEpoch += 1;
    inFlightBindShopId = null;
    inFlightBindPromise = null;
    syncNowPromise = null;
    teardownActive();
    snapshot = buildResetSnapshot(enabled);
    for (const fn of listeners) {
      try {
        fn();
      } catch {
        // ignore
      }
    }
  }

  function resetOnLogout(): void {
    bindEpoch += 1;
    inFlightBindShopId = null;
    inFlightBindPromise = null;
    syncNowPromise = null;
    lastBoundShopId = null;
    teardownActive();
    snapshot = buildResetSnapshot(enabled);
    for (const fn of listeners) {
      try {
        fn();
      } catch {
        // ignore
      }
    }
  }

  return {
    isEnabled,
    setEnabled,
    getSnapshot: () => snapshot,
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    bindShop,
    enqueueOfflineWrite,
    syncNow,
    pullDeltaSync,
    retryConflict,
    dismissConflict,
    detachClient,
    resetOnLogout,
  };
}

let browserWriteBridge: LocalSqliteWriteBridge | null = null;

export function getBrowserLocalSqliteWriteBridge(): LocalSqliteWriteBridge {
  if (!browserWriteBridge) {
    browserWriteBridge = createLocalSqliteWriteBridge();
  }
  return browserWriteBridge;
}

export function isLocalSqliteWritePathEnabled(): boolean {
  return getBrowserLocalSqliteWriteBridge().isEnabled();
}

export function setLocalSqliteWritePathFlag(enabled: boolean): void {
  getBrowserLocalSqliteWriteBridge().setEnabled(enabled);
}

export function getLocalSqliteWritePathSnapshot(): LocalSqliteWritePathSnapshot {
  return getBrowserLocalSqliteWriteBridge().getSnapshot();
}

export function subscribeLocalSqliteWritePath(listener: () => void): () => void {
  return getBrowserLocalSqliteWriteBridge().subscribe(listener);
}

export function bindLocalSqliteWritePathShop(shopId: string): Promise<void> {
  return getBrowserLocalSqliteWriteBridge().bindShop(shopId);
}

export function tryEnqueueLocalSqliteOfflineWrite(
  input: BridgeEnqueueWriteInput,
): Promise<BridgeEnqueueWriteResult> {
  return getBrowserLocalSqliteWriteBridge().enqueueOfflineWrite(input);
}

export function syncLocalSqliteWritePathNow(
  options?: { readonly pullDelta?: boolean },
): Promise<BridgeSyncRunResult> {
  return getBrowserLocalSqliteWriteBridge().syncNow(options);
}

export function pullLocalSqliteDeltaSync(): Promise<DeltaSyncPullResult> {
  return getBrowserLocalSqliteWriteBridge().pullDeltaSync();
}

export function retryLocalSqliteConflict(
  operationId: string,
): Promise<BridgeSyncRunResult | null> {
  return getBrowserLocalSqliteWriteBridge().retryConflict(operationId);
}

export function dismissLocalSqliteConflict(
  operationId: string,
  options?: { readonly cascadeDependents?: boolean },
): Promise<DismissConflictResult> {
  return getBrowserLocalSqliteWriteBridge().dismissConflict(operationId, options);
}

export function detachLocalSqliteWritePathClient(): void {
  getBrowserLocalSqliteWriteBridge().detachClient();
}

export function resetLocalSqliteWritePathOnLogout(): void {
  getBrowserLocalSqliteWriteBridge().resetOnLogout();
}
