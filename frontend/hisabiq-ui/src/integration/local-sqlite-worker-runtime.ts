/**
 * M12 Phase 2, Phase 3 & Phase 4 (P2-T2 / P3-T2 / P4-T3): Dedicated Web Worker RPC Runtime for Local SQLite.
 *
 * - Strictly validates incoming RPC envelopes against allowlisted methods and
 *   binds each Worker session to a single verified `shopId` (fail-closed on
 *   cross-shop requests until explicit `close`).
 * - Accepts supported RPC schema versions (v1 & v2) while rejecting unknown versions.
 * - Serializes all requests through an internal FIFO promise chain so OPFS
 *   transactions (`BEGIN IMMEDIATE` ... `COMMIT`) never interleave or race.
 * - Closes newly opened drivers if `adapter.init()` fails (preventing OPFS
 *   SyncAccessHandle leaks), unlinks physical OPFS files on `wipeShopData`,
 *   and sanitizes RPC errors.
 */
import {
  createLocalSqliteAdapter,
  type ApplyDeltaBatchInput,
  type EnqueueSqliteOutboxWriteInput,
  type ListLocalIdMappingsOptions,
  type ListPendingOutboxOptions,
  type LocalSqliteAdapter,
  type MarkSqliteOutboxResultInput,
  type PruneLocalIdMappingsOptions,
  type SqliteStatementDriver,
} from './local-sqlite-adapter.ts';
import {
  LOCAL_SQLITE_RPC_METHODS,
  LOCAL_SQLITE_SCHEMA_VERSION,
  isSupportedLocalSqliteRpcVersion,
  isValidLocalSqliteShopId,
  type LocalSqliteRpcMethod,
  type LocalSqliteRpcResponse,
} from './local-sqlite-protocol.ts';

const ALLOWED_METHODS: ReadonlySet<string> = new Set(LOCAL_SQLITE_RPC_METHODS);

export type WorkerReplyFn = (response: LocalSqliteRpcResponse) => void;

export interface CreateLocalSqliteWorkerHandlerOptions {
  readonly openDriver: (args: {
    readonly shopId: string;
  }) => Promise<SqliteStatementDriver & { unlink?(): boolean }> | (SqliteStatementDriver & { unlink?(): boolean });
}

export interface LocalSqliteWorkerHandler {
  handleMessage(rawMessage: unknown, reply: WorkerReplyFn): Promise<void>;
  dispose(): void;
}

function asPlainObject(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function sanitizeWorkerError(err: unknown): string {
  const msg = err instanceof Error ? err.message : 'Local SQLite Worker operation failed';
  return msg.replace(/\s+/g, ' ').trim().slice(0, 200) || 'Local SQLite Worker operation failed';
}

export function createLocalSqliteWorkerHandler(
  options: CreateLocalSqliteWorkerHandlerOptions,
): LocalSqliteWorkerHandler {
  let activeShopId: string | null = null;
  let activeAdapter: LocalSqliteAdapter | null = null;
  let activeDriver: (SqliteStatementDriver & { unlink?(): boolean }) | null = null;
  let queue: Promise<void> = Promise.resolve();

  async function ensureAdapter(shopId: string): Promise<LocalSqliteAdapter> {
    if (activeShopId !== null && activeShopId !== shopId) {
      throw new Error('Local SQLite Worker shop scope mismatch');
    }
    if (!activeAdapter) {
      const driver = await options.openDriver({ shopId });
      const adapter = createLocalSqliteAdapter({ shopId, driver });
      try {
        await adapter.init();
      } catch (err) {
        try {
          adapter.close();
        } catch {
          // ignore close errors during failed initialization cleanup
        }
        throw err;
      }
      activeShopId = shopId;
      activeAdapter = adapter;
      activeDriver = driver;
    }
    return activeAdapter;
  }

  function closeActiveAdapter(): void {
    if (activeAdapter) {
      try {
        activeAdapter.close();
      } catch {
        // ignore close errors during teardown
      }
    }
    activeAdapter = null;
    activeDriver = null;
    activeShopId = null;
  }

  async function dispatch(
    shopId: string,
    method: LocalSqliteRpcMethod,
    params: Record<string, unknown>,
  ): Promise<unknown> {
    if (method === 'close') {
      if (activeShopId !== null && activeShopId !== shopId) {
        throw new Error('Local SQLite Worker shop scope mismatch');
      }
      closeActiveAdapter();
      return { closed: true };
    }

    const adapter = await ensureAdapter(shopId);

    switch (method) {
      case 'init': {
        await adapter.init();
        return {
          shopId: adapter.shopId,
          filename: adapter.filename,
          schemaVersion: LOCAL_SQLITE_SCHEMA_VERSION,
        };
      }
      case 'mirrorRawBundle': {
        const bundle = asPlainObject(params.bundle);
        if (!bundle) {
          throw new Error('Invalid bundle payload for mirrorRawBundle');
        }
        const syncedAtMs =
          typeof params.syncedAtMs === 'number' && Number.isFinite(params.syncedAtMs)
            ? params.syncedAtMs
            : undefined;
        return adapter.mirrorRawBundle(bundle, syncedAtMs !== undefined ? { syncedAtMs } : {});
      }
      case 'queryDashboardSummary': {
        return adapter.queryDashboardSummary();
      }
      case 'queryProducts': {
        const filters = asPlainObject(params.filters) ?? {};
        return adapter.queryProducts({
          search: typeof filters.search === 'string' ? filters.search : undefined,
          category: typeof filters.category === 'string' ? filters.category : undefined,
          lowStockOnly: filters.lowStockOnly === true,
          limit: typeof filters.limit === 'number' ? filters.limit : undefined,
        });
      }
      case 'queryParties': {
        const filters = asPlainObject(params.filters) ?? {};
        return adapter.queryParties({
          role: typeof filters.role === 'string' ? filters.role : undefined,
          search: typeof filters.search === 'string' ? filters.search : undefined,
          dueOnly: filters.dueOnly === true,
          limit: typeof filters.limit === 'number' ? filters.limit : undefined,
        });
      }
      case 'queryReportsSummary': {
        const filters = asPlainObject(params.filters) ?? {};
        return adapter.queryReportsSummary({
          fromDate: typeof filters.fromDate === 'string' ? filters.fromDate : undefined,
          toDate: typeof filters.toDate === 'string' ? filters.toDate : undefined,
        });
      }
      case 'compareShadowReadParity': {
        const bundle = asPlainObject(params.bundle);
        if (!bundle) {
          throw new Error('Invalid bundle payload for compareShadowReadParity');
        }
        return adapter.compareShadowReadParity(bundle);
      }
      case 'enqueueOutboxWrite': {
        const input = asPlainObject(params.input) ?? params;
        return adapter.enqueueOutboxWrite(input as unknown as EnqueueSqliteOutboxWriteInput);
      }
      case 'listPendingOutbox': {
        const opts = asPlainObject(params.options) ?? {};
        return adapter.listPendingOutbox(opts as unknown as ListPendingOutboxOptions);
      }
      case 'markOutboxResult': {
        const input = asPlainObject(params.input) ?? params;
        return adapter.markOutboxResult(input as unknown as MarkSqliteOutboxResultInput);
      }
      case 'listLocalIdMappings': {
        const opts = asPlainObject(params.options) ?? {};
        return adapter.listLocalIdMappings(opts as unknown as ListLocalIdMappingsOptions);
      }
      case 'pruneLocalIdMappings': {
        const opts = asPlainObject(params.options) ?? {};
        return adapter.pruneLocalIdMappings(opts as unknown as PruneLocalIdMappingsOptions);
      }
      case 'getSyncCursors': {
        return adapter.getSyncCursors();
      }
      case 'applyDeltaBatch': {
        const input = asPlainObject(params.input) ?? params;
        return adapter.applyDeltaBatch(input as unknown as ApplyDeltaBatchInput);
      }
      case 'wipeShopData': {
        await adapter.wipeShopData();
        const driverToUnlink = activeDriver;
        if (driverToUnlink && typeof driverToUnlink.unlink === 'function') {
          try {
            driverToUnlink.unlink();
          } finally {
            activeAdapter = null;
            activeDriver = null;
            activeShopId = null;
          }
        }
        return { wiped: true };
      }
      default: {
        throw new Error(`Unsupported Local SQLite RPC method: ${String(method)}`);
      }
    }
  }

  function handleMessage(rawMessage: unknown, reply: WorkerReplyFn): Promise<void> {
    const task = async () => {
      const msg = asPlainObject(rawMessage);
      const rawId = typeof msg?.id === 'string' ? msg.id : '';
      const validId = rawId.trim().length > 0 && rawId.length <= 128;
      const reqId = validId ? rawId : 'invalid';

      if (!msg || !validId) {
        reply({ id: reqId, ok: false, error: 'Malformed Local SQLite RPC message' });
        return;
      }
      if (!isSupportedLocalSqliteRpcVersion(msg.schemaVersion)) {
        reply({ id: reqId, ok: false, error: 'Unsupported Local SQLite RPC schema version' });
        return;
      }
      if (!isValidLocalSqliteShopId(msg.shopId)) {
        reply({ id: reqId, ok: false, error: 'Invalid shopId in Local SQLite RPC request' });
        return;
      }
      if (typeof msg.method !== 'string' || !ALLOWED_METHODS.has(msg.method)) {
        reply({ id: reqId, ok: false, error: 'Unsupported Local SQLite RPC method' });
        return;
      }

      const params = asPlainObject(msg.params) ?? {};
      try {
        const result = await dispatch(msg.shopId, msg.method as LocalSqliteRpcMethod, params);
        reply({ id: reqId, ok: true, result });
      } catch (err) {
        reply({ id: reqId, ok: false, error: sanitizeWorkerError(err) });
      }
    };

    const next = queue.then(task, task);
    queue = next.catch(() => undefined);
    return next;
  }

  function dispose(): void {
    closeActiveAdapter();
  }

  return {
    handleMessage,
    dispose,
  };
}
