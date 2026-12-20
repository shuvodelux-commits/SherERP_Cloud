/**
 * M12 Phase 3 & Phase 4 (P3-T3 / P4-T3): Dependency-Aware FIFO Replay & Temp-ID Remapping Coordinator.
 *
 * - Pure Web/ES2022 TypeScript module (zero Node imports, safe for Vite & Node 22 strip-types).
 * - Runs over any `LocalSqliteAdapter` (direct `node:sqlite` in CI or Dedicated OPFS-SAHPool
 *   Worker client in the browser).
 * - Enqueues writes with strict RFC 4122 UUID-v4 `operationId`s and optional local temp-ID
 *   references (`__m12LocalRef`, stripped strictly before HTTP dispatch so backend strict
 *   field allowlists never see unknown keys).
 * - Recovers crash-stranded `'syncing'` rows, replays in multi-pass topological FIFO order,
 *   captures authoritative server IDs into `m12_local_id_map`, loads newest mappings first
 *   (DESC) so long-lived sessions past 500 records never miss recent temp IDs, rewrites
 *   dependent child payloads on allowlisted ID reference fields only, holds dependent children
 *   behind conflicted parents, fails closed locally on orphaned unmapped temp IDs, and safely
 *   prunes settled `m12_local_id_map` entries once `m12_outbox` is completely drained.
 */
import type {
  EnqueueSqliteOutboxWriteResult,
  LocalSqliteAdapter,
  PruneLocalIdMappingsOptions,
  PruneLocalIdMappingsResult,
  SqliteEntityType,
  SqliteLocalIdMappingInput,
  SqliteOptimisticProjection,
  SqliteOutboxRecord,
} from './local-sqlite-adapter.ts';
import {
  generateOperationId,
  isOfflineBlockedEndpoint,
} from './shererp-offline-sync.ts';

export const DEFAULT_MAX_RETAINED_ID_MAPPINGS = 200;
export const DEFAULT_ID_MAPPING_MAX_AGE_MS = 24 * 60 * 60 * 1000;

const LOCAL_TEMP_ID_RE = /^(?:TMP|tmp|LOCAL|local)-[A-Za-z0-9_-]{1,58}$/;
const SAFE_SERVER_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/;
const FORBIDDEN_KEYS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype']);
const MAX_REMAP_DEPTH = 32;

const VALID_ENTITY_TYPES: ReadonlySet<string> = new Set([
  'product',
  'party',
  'sale',
  'purchase',
  'expense',
  'bank_account',
]);

const ID_REFERENCE_KEYS: ReadonlySet<string> = new Set([
  'id',
  'partyId',
  'customerId',
  'supplierId',
  'productId',
  'invoiceId',
  'saleId',
  'purchaseId',
  'expenseId',
  'bankAccountId',
  'accountId',
  'referenceId',
  'parentId',
  'itemId',
  'party_id',
  'customer_id',
  'supplier_id',
  'product_id',
  'invoice_id',
  'sale_id',
  'purchase_id',
  'expense_id',
  'bank_account_id',
  'account_id',
]);

const ENTITY_ID_FIELDS: Readonly<Record<SqliteEntityType, readonly string[]>> = Object.freeze({
  party: ['partyId', 'customerId', 'supplierId', 'id'],
  product: ['productId', 'id'],
  sale: ['invoiceId', 'saleId', 'id'],
  purchase: ['purchaseId', 'id'],
  expense: ['expenseId', 'id'],
  bank_account: ['bankAccountId', 'accountId', 'id'],
});

const ENTITY_RESPONSE_CONTAINERS: Readonly<Record<SqliteEntityType, readonly string[]>> = Object.freeze({
  party: ['party', 'customer', 'supplier', 'data', 'record', 'result'],
  product: ['product', 'item', 'data', 'record', 'result'],
  sale: ['sale', 'invoice', 'data', 'record', 'result'],
  purchase: ['purchase', 'data', 'record', 'result'],
  expense: ['expense', 'data', 'record', 'result'],
  bank_account: ['bankAccount', 'account', 'data', 'record', 'result'],
});

export interface LocalEntityRef {
  readonly localId: string;
  readonly entityType: SqliteEntityType;
}

export interface RemapPayloadResult {
  readonly payload: Record<string, unknown>;
  readonly remappedCount: number;
  readonly unresolvedTempIds: readonly string[];
}

export interface LocalSqliteSyncSnapshot {
  readonly isOnline: boolean;
  readonly syncing: boolean;
  readonly pausedForAuth: boolean;
  readonly pendingCount: number;
  readonly blockedCount: number;
  readonly conflictCount: number;
  readonly idMappingCount: number;
  readonly blockedOperationIds: readonly string[];
  readonly lastSyncedAtMs: number | null;
  readonly lastError: string | null;
  readonly items: readonly SqliteOutboxRecord[];
}

export interface CoordinatorEnqueueWriteInput {
  readonly operationId?: string;
  readonly endpoint: `/api/owner/${string}`;
  readonly payload: Record<string, unknown>;
  readonly dependsOnOperationId?: string | null;
  readonly localEntityRef?: LocalEntityRef;
  readonly createdAtMs?: number;
  readonly optimisticProjection?: SqliteOptimisticProjection;
}

export interface CoordinatorSyncRunResult {
  readonly syncedCount: number;
  readonly conflictCount: number;
  readonly failedCount: number;
  readonly blockedCount: number;
  readonly remappedOperationCount: number;
  readonly mappingsRecorded: number;
  readonly pausedForAuth: boolean;
}

export interface DismissConflictResult {
  readonly dismissed: boolean;
  readonly removedCount: number;
  readonly removedOperationIds: readonly string[];
}

export interface CreateLocalSqliteSyncCoordinatorOptions {
  readonly adapter: LocalSqliteAdapter;
  readonly fetchImpl?: typeof fetch;
  readonly isOnline?: () => boolean;
  readonly maxRetainedIdMappings?: number;
  readonly idMappingMaxAgeMs?: number;
  readonly now?: () => number;
}

export interface LocalSqliteSyncCoordinator {
  subscribe(listener: () => void): () => void;
  getSnapshot(): LocalSqliteSyncSnapshot;
  init(): Promise<LocalSqliteSyncSnapshot>;
  refreshFromAdapter(): Promise<LocalSqliteSyncSnapshot>;
  setOnlineState(online: boolean): void;
  enqueueWrite(input: CoordinatorEnqueueWriteInput): Promise<EnqueueSqliteOutboxWriteResult>;
  syncNow(): Promise<CoordinatorSyncRunResult>;
  retryConflict(operationId: string): Promise<CoordinatorSyncRunResult | null>;
  dismissConflict(
    operationId: string,
    options?: { readonly cascadeDependents?: boolean },
  ): Promise<DismissConflictResult>;
  pruneSettledIdMappings(
    options?: PruneLocalIdMappingsOptions,
  ): Promise<PruneLocalIdMappingsResult>;
}

function asPlainObject(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

export function isLocalTempId(value: unknown): value is string {
  return typeof value === 'string' && LOCAL_TEMP_ID_RE.test(value);
}

export function inferEntityTypeFromEndpoint(endpoint: string): SqliteEntityType | null {
  if (typeof endpoint !== 'string') return null;
  if (
    endpoint.startsWith('/api/owner/parties') ||
    endpoint.startsWith('/api/owner/customers') ||
    endpoint.startsWith('/api/owner/suppliers')
  ) {
    return 'party';
  }
  if (endpoint.startsWith('/api/owner/products')) return 'product';
  if (
    endpoint.startsWith('/api/owner/v2/sales') ||
    endpoint.startsWith('/api/owner/pos/sales') ||
    endpoint.startsWith('/api/owner/sales')
  ) {
    return 'sale';
  }
  if (
    endpoint.startsWith('/api/owner/v2/purchases') ||
    endpoint.startsWith('/api/owner/purchases')
  ) {
    return 'purchase';
  }
  if (endpoint.startsWith('/api/owner/expenses')) return 'expense';
  if (endpoint.startsWith('/api/owner/bank')) return 'bank_account';
  return null;
}

function readLocalEntityRefFromPayload(
  endpoint: string,
  payload: Record<string, unknown>,
): LocalEntityRef | null {
  const explicit = asPlainObject(payload.__m12LocalRef);
  if (
    explicit &&
    typeof explicit.localId === 'string' &&
    explicit.localId.trim().length > 0 &&
    typeof explicit.entityType === 'string' &&
    VALID_ENTITY_TYPES.has(explicit.entityType)
  ) {
    return {
      localId: explicit.localId.trim(),
      entityType: explicit.entityType as SqliteEntityType,
    };
  }

  const inferredType = inferEntityTypeFromEndpoint(endpoint);
  if (!inferredType) return null;

  const candidateFields = ['localId', 'tempId', 'clientTempId', ...ENTITY_ID_FIELDS[inferredType]];
  for (const field of candidateFields) {
    const val = payload[field];
    if (isLocalTempId(val)) {
      return { localId: val, entityType: inferredType };
    }
  }
  return null;
}

function findServerIdInObject(
  obj: Record<string, unknown>,
  fields: readonly string[],
): string | null {
  for (const field of fields) {
    const val = obj[field];
    if (typeof val === 'string') {
      const trimmed = val.trim();
      if (trimmed && SAFE_SERVER_ID_RE.test(trimmed) && !isLocalTempId(trimmed)) {
        return trimmed;
      }
    }
  }
  return null;
}

export function extractAuthoritativeServerIds(args: {
  readonly endpoint: string;
  readonly outboxPayload: Record<string, unknown>;
  readonly responseBody: unknown;
}): readonly SqliteLocalIdMappingInput[] {
  const ref = readLocalEntityRefFromPayload(args.endpoint, args.outboxPayload);
  if (!ref) return [];

  const body = asPlainObject(args.responseBody);
  if (!body) return [];

  const fields = ENTITY_ID_FIELDS[ref.entityType];
  let serverId = findServerIdInObject(body, fields);

  if (!serverId) {
    for (const containerKey of ENTITY_RESPONSE_CONTAINERS[ref.entityType]) {
      const nested = asPlainObject(body[containerKey]);
      if (!nested) continue;
      serverId = findServerIdInObject(nested, fields);
      if (serverId) break;
    }
  }

  if (!serverId || serverId === ref.localId) {
    return [];
  }

  return [
    {
      localId: ref.localId,
      entityType: ref.entityType,
      serverId,
    },
  ];
}

export function stripInternalOutboxMeta(
  payload: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(payload)) {
    if (FORBIDDEN_KEYS.has(key) || key.startsWith('__m12')) continue;
    out[key] = value;
  }
  return out;
}

export function remapPayloadTempIds(
  payload: Record<string, unknown>,
  idMap: ReadonlyMap<string, string>,
  options: { readonly ownLocalIds?: ReadonlySet<string> } = {},
): RemapPayloadResult {
  const ownLocalIds = options.ownLocalIds;
  let remappedCount = 0;
  const unresolvedSet = new Set<string>();

  function walk(value: unknown, depth: number, seen: WeakSet<object>): unknown {
    if (depth > MAX_REMAP_DEPTH) {
      throw new Error('Offline payload exceeds maximum remapping depth');
    }
    if (Array.isArray(value)) {
      if (seen.has(value)) {
        throw new Error('Offline payload must not contain cyclic references');
      }
      seen.add(value);
      try {
        return value.map((item) => walk(item, depth + 1, seen));
      } finally {
        seen.delete(value);
      }
    }
    const rec = asPlainObject(value);
    if (!rec) return value;
    if (seen.has(rec)) {
      throw new Error('Offline payload must not contain cyclic references');
    }
    seen.add(rec);
    try {
      const out: Record<string, unknown> = {};
      for (const [key, val] of Object.entries(rec)) {
        if (FORBIDDEN_KEYS.has(key)) continue;
        if (typeof val === 'string' && ID_REFERENCE_KEYS.has(key)) {
          const mapped = idMap.get(val);
          if (mapped !== undefined) {
            out[key] = mapped;
            remappedCount += 1;
            continue;
          }
          if (isLocalTempId(val) && (!ownLocalIds || !ownLocalIds.has(val))) {
            unresolvedSet.add(val);
          }
          out[key] = val;
          continue;
        }
        out[key] = walk(val, depth + 1, seen);
      }
      return out;
    } finally {
      seen.delete(rec);
    }
  }

  const nextPayload = walk(payload, 0, new WeakSet<object>()) as Record<string, unknown>;
  return {
    payload: nextPayload,
    remappedCount,
    unresolvedTempIds: Array.from(unresolvedSet),
  };
}

async function readResponseJsonSafe(res: Response): Promise<Record<string, unknown> | null> {
  try {
    const parsed = await res.json();
    return asPlainObject(parsed);
  } catch {
    return null;
  }
}

function readErrorFromBodyOrStatus(body: Record<string, unknown> | null, status: number): string {
  if (body) {
    if (typeof body.message === 'string' && body.message.trim()) return body.message.trim();
    if (typeof body.error === 'string' && body.error.trim()) return body.error.trim();
  }
  return `Server rejected request (HTTP ${status})`;
}

function isIdempotentReplayResponse(status: number, body: Record<string, unknown> | null): boolean {
  if (status >= 200 && status < 300) return true;
  if (status === 409 && body !== null) {
    return (
      body.replayed === true ||
      body.alreadyProcessed === true ||
      body.duplicate === true ||
      body.status === 'REPLAY'
    );
  }
  return false;
}

function buildPendingLocalIdProducers(
  items: readonly SqliteOutboxRecord[],
): Map<string, string> {
  const producers = new Map<string, string>();
  for (const item of items) {
    const ref = readLocalEntityRefFromPayload(item.endpoint, item.payload);
    if (ref && !producers.has(ref.localId)) {
      producers.set(ref.localId, item.operationId);
    }
  }
  return producers;
}

function computeBlockedOperationIds(
  items: readonly SqliteOutboxRecord[],
  idMap: ReadonlyMap<string, string>,
): readonly string[] {
  const unresolvedIds = new Set(items.map((i) => i.operationId));
  const producers = buildPendingLocalIdProducers(items);
  const blocked: string[] = [];

  for (const item of items) {
    if (item.status !== 'queued' && item.status !== 'failed') continue;
    if (item.dependsOnOperationId && unresolvedIds.has(item.dependsOnOperationId)) {
      blocked.push(item.operationId);
      continue;
    }
    const ownRef = readLocalEntityRefFromPayload(item.endpoint, item.payload);
    const ownLocalIds = ownRef ? new Set([ownRef.localId]) : undefined;
    const wire = stripInternalOutboxMeta(item.payload);
    const probe = remapPayloadTempIds(wire, idMap, { ownLocalIds });
    const blockedByProducer = probe.unresolvedTempIds.some((tmpId) => {
      const producerOp = producers.get(tmpId);
      return producerOp !== undefined && producerOp !== item.operationId && unresolvedIds.has(producerOp);
    });
    if (blockedByProducer) {
      blocked.push(item.operationId);
    }
  }
  return blocked;
}

export function createLocalSqliteSyncCoordinator(
  options: CreateLocalSqliteSyncCoordinatorOptions,
): LocalSqliteSyncCoordinator {
  const adapter = options.adapter;
  const fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
  const checkOnline =
    options.isOnline ?? (() => (typeof navigator === 'undefined' ? true : navigator.onLine !== false));
  const maxRetainedIdMappings =
    typeof options.maxRetainedIdMappings === 'number' &&
    Number.isInteger(options.maxRetainedIdMappings) &&
    options.maxRetainedIdMappings >= 0
      ? options.maxRetainedIdMappings
      : DEFAULT_MAX_RETAINED_ID_MAPPINGS;
  const idMappingMaxAgeMs =
    typeof options.idMappingMaxAgeMs === 'number' &&
    Number.isFinite(options.idMappingMaxAgeMs) &&
    options.idMappingMaxAgeMs >= 0
      ? Math.trunc(options.idMappingMaxAgeMs)
      : DEFAULT_ID_MAPPING_MAX_AGE_MS;
  const nowFn = options.now ?? (() => Date.now());

  const listeners = new Set<() => void>();
  let syncPromise: Promise<CoordinatorSyncRunResult> | null = null;
  let snapshot: LocalSqliteSyncSnapshot = {
    isOnline: checkOnline(),
    syncing: false,
    pausedForAuth: false,
    pendingCount: 0,
    blockedCount: 0,
    conflictCount: 0,
    idMappingCount: 0,
    blockedOperationIds: [],
    lastSyncedAtMs: null,
    lastError: null,
    items: [],
  };

  function emit(patch: Partial<LocalSqliteSyncSnapshot>): void {
    snapshot = { ...snapshot, ...patch };
    for (const fn of listeners) {
      fn();
    }
  }

  async function loadIdMap(): Promise<Map<string, string>> {
    const rows = await adapter.listLocalIdMappings({ limit: 500, order: 'desc' });
    const map = new Map<string, string>();
    for (const row of rows) {
      map.set(row.localId, row.serverId);
    }
    return map;
  }

  async function refreshFromAdapter(): Promise<LocalSqliteSyncSnapshot> {
    const [items, idMap] = await Promise.all([
      adapter.listPendingOutbox({ limit: 500 }),
      loadIdMap(),
    ]);
    const pendingCount = items.filter(
      (i) => i.status === 'queued' || i.status === 'syncing' || i.status === 'failed',
    ).length;
    const conflictCount = items.filter((i) => i.status === 'conflict').length;
    const blockedOperationIds = computeBlockedOperationIds(items, idMap);
    emit({
      isOnline: checkOnline(),
      pendingCount,
      blockedCount: blockedOperationIds.length,
      conflictCount,
      idMappingCount: idMap.size,
      blockedOperationIds,
      items,
    });
    return snapshot;
  }

  async function init(): Promise<LocalSqliteSyncSnapshot> {
    await adapter.listPendingOutbox({ recoverInterruptedSyncing: true, limit: 500 });
    return refreshFromAdapter();
  }

  function setOnlineState(online: boolean): void {
    const wasOnline = snapshot.isOnline;
    emit({ isOnline: online });
    if (online && !wasOnline && snapshot.pendingCount > 0) {
      void syncNow();
    }
  }

  async function enqueueWrite(
    input: CoordinatorEnqueueWriteInput,
  ): Promise<EnqueueSqliteOutboxWriteResult> {
    if (isOfflineBlockedEndpoint(input.endpoint)) {
      throw new Error(
        'This action requires an active online connection. এই কাজটি করতে ইন্টারনেট সংযোগ প্রয়োজন।',
      );
    }

    const operationId =
      typeof input.operationId === 'string' && input.operationId.trim().length > 0
        ? input.operationId.trim()
        : generateOperationId();

    const payload: Record<string, unknown> = { ...input.payload, operationId };
    if (input.localEntityRef !== undefined) {
      if (!isLocalTempId(input.localEntityRef.localId)) {
        throw new Error('Invalid localEntityRef.localId: must use a local temporary ID prefix');
      }
      if (!VALID_ENTITY_TYPES.has(input.localEntityRef.entityType)) {
        throw new Error(`Invalid localEntityRef.entityType: ${String(input.localEntityRef.entityType)}`);
      }
      payload.__m12LocalRef = {
        localId: input.localEntityRef.localId,
        entityType: input.localEntityRef.entityType,
      };
    }

    const result = await adapter.enqueueOutboxWrite({
      operationId,
      endpoint: input.endpoint,
      payload,
      ...(input.dependsOnOperationId !== undefined
        ? { dependsOnOperationId: input.dependsOnOperationId }
        : {}),
      ...(input.createdAtMs !== undefined ? { createdAtMs: input.createdAtMs } : {}),
      ...(input.optimisticProjection !== undefined
        ? { optimisticProjection: input.optimisticProjection }
        : {}),
    });

    await refreshFromAdapter();
    return result;
  }

  async function runSync(): Promise<CoordinatorSyncRunResult> {
    const online = checkOnline();
    emit({ isOnline: online });
    if (!online) {
      await refreshFromAdapter();
      return {
        syncedCount: 0,
        conflictCount: snapshot.conflictCount,
        failedCount: 0,
        blockedCount: snapshot.blockedCount,
        remappedOperationCount: 0,
        mappingsRecorded: 0,
        pausedForAuth: false,
      };
    }

    const [items, idMap] = await Promise.all([
      adapter.listPendingOutbox({ recoverInterruptedSyncing: true, limit: 500 }),
      loadIdMap(),
    ]);
    const queue = items.filter((i) => i.status === 'queued' || i.status === 'failed');
    if (queue.length === 0) {
      await refreshFromAdapter();
      return {
        syncedCount: 0,
        conflictCount: snapshot.conflictCount,
        failedCount: 0,
        blockedCount: snapshot.blockedCount,
        remappedOperationCount: 0,
        mappingsRecorded: 0,
        pausedForAuth: false,
      };
    }

    emit({ syncing: true, pausedForAuth: false, lastError: null });

    const unresolvedIds = new Set(items.map((i) => i.operationId));
    const producers = buildPendingLocalIdProducers(items);
    const attemptedIds = new Set<string>();

    let syncedCount = 0;
    let conflictCount = 0;
    let failedCount = 0;
    let remappedOperationCount = 0;
    let mappingsRecorded = 0;
    let pausedForAuth = false;
    let stopped = false;

    while (!stopped && checkOnline()) {
      let progressed = false;

      for (const item of queue) {
        if (!checkOnline()) {
          stopped = true;
          break;
        }
        if (attemptedIds.has(item.operationId)) {
          continue;
        }
        if (item.dependsOnOperationId && unresolvedIds.has(item.dependsOnOperationId)) {
          continue;
        }

        const ownRef = readLocalEntityRefFromPayload(item.endpoint, item.payload);
        const ownLocalIds = ownRef ? new Set([ownRef.localId]) : undefined;
        const wireBase = stripInternalOutboxMeta(item.payload);
        const remap = remapPayloadTempIds(wireBase, idMap, { ownLocalIds });

        // If any unresolved temp ID is still being produced by another pending op in this queue, hold for a later pass
        const waitingOnPendingProducer = remap.unresolvedTempIds.some((tmpId) => {
          const producerOp = producers.get(tmpId);
          return (
            producerOp !== undefined &&
            producerOp !== item.operationId &&
            unresolvedIds.has(producerOp)
          );
        });
        if (waitingOnPendingProducer) {
          continue;
        }

        attemptedIds.add(item.operationId);
        progressed = true;

        // Fail closed locally if a temp ID has NO mapping AND NO pending producer in the outbox
        if (remap.unresolvedTempIds.length > 0) {
          const missingList = remap.unresolvedTempIds.join(', ');
          await adapter.markOutboxResult({
            operationId: item.operationId,
            status: 'conflict',
            incrementRetry: true,
            lastError: `Unresolved local reference (${missingList}); parent record must sync before this entry can be sent.`,
            updatedAtMs: nowFn(),
          });
          conflictCount += 1;
          continue;
        }

        await adapter.markOutboxResult({
          operationId: item.operationId,
          status: 'syncing',
          updatedAtMs: nowFn(),
        });

        let res: Response;
        try {
          res = await fetchImpl(item.endpoint, {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(remap.payload),
          });
        } catch (err) {
          const message = err instanceof Error ? err.message : 'Network unavailable';
          await adapter.markOutboxResult({
            operationId: item.operationId,
            status: 'queued',
            incrementRetry: true,
            lastError: message,
            updatedAtMs: nowFn(),
          });
          failedCount += 1;
          emit({ isOnline: false, lastError: message });
          stopped = true;
          break;
        }

        if (res.status === 401 || res.status === 403) {
          const message = 'Session expired. Sign in again to resume syncing.';
          await adapter.markOutboxResult({
            operationId: item.operationId,
            status: 'queued',
            incrementRetry: false,
            lastError: message,
            updatedAtMs: nowFn(),
          });
          pausedForAuth = true;
          emit({ pausedForAuth: true, lastError: message });
          stopped = true;
          break;
        }

        const responseBody = await readResponseJsonSafe(res);

        if (isIdempotentReplayResponse(res.status, responseBody)) {
          const idMappings = extractAuthoritativeServerIds({
            endpoint: item.endpoint,
            outboxPayload: item.payload,
            responseBody,
          });
          const marked = await adapter.markOutboxResult({
            operationId: item.operationId,
            status: 'synced',
            updatedAtMs: nowFn(),
            idMappings,
          });
          for (const mapping of idMappings) {
            idMap.set(mapping.localId, mapping.serverId);
          }
          mappingsRecorded += marked.mappingsRecorded;
          if (remap.remappedCount > 0) {
            remappedOperationCount += 1;
          }
          unresolvedIds.delete(item.operationId);
          syncedCount += 1;
          continue;
        }

        if (res.status === 409 || (res.status >= 400 && res.status < 500)) {
          const reason = readErrorFromBodyOrStatus(responseBody, res.status);
          await adapter.markOutboxResult({
            operationId: item.operationId,
            status: 'conflict',
            incrementRetry: true,
            lastError: reason,
            updatedAtMs: nowFn(),
          });
          conflictCount += 1;
          continue;
        }

        // 5xx transient server failure: mark failed and halt FIFO replay to preserve order
        const reason = readErrorFromBodyOrStatus(responseBody, res.status);
        await adapter.markOutboxResult({
          operationId: item.operationId,
          status: 'failed',
          incrementRetry: true,
          lastError: reason,
          updatedAtMs: nowFn(),
        });
        failedCount += 1;
        emit({ lastError: reason });
        stopped = true;
        break;
      }

      if (!progressed) break;
    }

    if (syncedCount > 0 && typeof adapter.pruneLocalIdMappings === 'function') {
      const olderThanMs = Math.max(0, nowFn() - idMappingMaxAgeMs);
      try {
        await adapter.pruneLocalIdMappings({
          maxEntries: maxRetainedIdMappings,
          olderThanMs,
          requireEmptyOutbox: true,
        });
      } catch {
        // Non-fatal: outbox already synced; pruning will retry after next drain
      }
    }

    const latestSnap = await refreshFromAdapter();
    emit({
      syncing: false,
      pausedForAuth,
      lastSyncedAtMs: syncedCount > 0 ? nowFn() : latestSnap.lastSyncedAtMs,
    });

    return {
      syncedCount,
      conflictCount,
      failedCount,
      blockedCount: snapshot.blockedCount,
      remappedOperationCount,
      mappingsRecorded,
      pausedForAuth,
    };
  }

  async function syncNow(): Promise<CoordinatorSyncRunResult> {
    if (syncPromise) return syncPromise;
    syncPromise = runSync().finally(() => {
      syncPromise = null;
    });
    return syncPromise;
  }

  async function retryConflict(operationId: string): Promise<CoordinatorSyncRunResult | null> {
    const items = await adapter.listPendingOutbox({ limit: 500 });
    if (!items.some((i) => i.operationId === operationId)) {
      return null;
    }
    await adapter.markOutboxResult({
      operationId,
      status: 'queued',
      incrementRetry: false,
      lastError: null,
      updatedAtMs: nowFn(),
    });
    await refreshFromAdapter();
    if (checkOnline()) {
      return syncNow();
    }
    return null;
  }

  async function dismissConflict(
    operationId: string,
    opts: { readonly cascadeDependents?: boolean } = {},
  ): Promise<DismissConflictResult> {
    const [items, idMap] = await Promise.all([
      adapter.listPendingOutbox({ limit: 500 }),
      loadIdMap(),
    ]);
    const target = items.find((i) => i.operationId === operationId);
    if (!target) {
      return { dismissed: false, removedCount: 0, removedOperationIds: [] };
    }

    const producers = buildPendingLocalIdProducers(items);
    const removalSet = new Set<string>([operationId]);
    const removalOrder: string[] = [operationId];

    // Transitive closure over both explicit dependsOnOperationId and temp-ID producer links
    let expanded = true;
    while (expanded) {
      expanded = false;
      for (const candidate of items) {
        if (removalSet.has(candidate.operationId)) continue;
        if (candidate.dependsOnOperationId && removalSet.has(candidate.dependsOnOperationId)) {
          removalSet.add(candidate.operationId);
          removalOrder.push(candidate.operationId);
          expanded = true;
          continue;
        }
        const ownRef = readLocalEntityRefFromPayload(candidate.endpoint, candidate.payload);
        const ownLocalIds = ownRef ? new Set([ownRef.localId]) : undefined;
        const probe = remapPayloadTempIds(stripInternalOutboxMeta(candidate.payload), idMap, {
          ownLocalIds,
        });
        const refsRemovedProducer = probe.unresolvedTempIds.some((tmpId) => {
          const producerOp = producers.get(tmpId);
          return producerOp !== undefined && removalSet.has(producerOp);
        });
        if (refsRemovedProducer) {
          removalSet.add(candidate.operationId);
          removalOrder.push(candidate.operationId);
          expanded = true;
        }
      }
    }

    const dependentCount = removalOrder.length - 1;
    if (dependentCount > 0 && opts.cascadeDependents !== true) {
      throw new Error(
        `Cannot dismiss operation ${operationId} while ${dependentCount} dependent queued operation(s) reference it; pass cascadeDependents: true to remove them together.`,
      );
    }

    // Remove children first, then parent
    const toRemove = [...removalOrder].reverse();
    const removedOperationIds: string[] = [];
    for (const id of toRemove) {
      const res = await adapter.markOutboxResult({
        operationId: id,
        status: 'synced',
        updatedAtMs: nowFn(),
      });
      if (res.removed) {
        removedOperationIds.push(id);
      }
    }

    await refreshFromAdapter();
    return {
      dismissed: removedOperationIds.length > 0,
      removedCount: removedOperationIds.length,
      removedOperationIds,
    };
  }

  async function pruneSettledIdMappings(
    opts: PruneLocalIdMappingsOptions = {},
  ): Promise<PruneLocalIdMappingsResult> {
    if (typeof adapter.pruneLocalIdMappings !== 'function') {
      return {
        prunedCount: 0,
        remainingCount: snapshot.idMappingCount,
        skippedBecauseOutboxNotEmpty: false,
      };
    }
    const res = await adapter.pruneLocalIdMappings({
      maxEntries: opts.maxEntries ?? maxRetainedIdMappings,
      olderThanMs: opts.olderThanMs ?? Math.max(0, nowFn() - idMappingMaxAgeMs),
      requireEmptyOutbox: opts.requireEmptyOutbox !== false,
    });
    await refreshFromAdapter();
    return res;
  }

  return {
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getSnapshot(): LocalSqliteSyncSnapshot {
      return snapshot;
    },
    init,
    refreshFromAdapter,
    setOnlineState,
    enqueueWrite,
    syncNow,
    retryConflict,
    dismissConflict,
    pruneSettledIdMappings,
  };
}
