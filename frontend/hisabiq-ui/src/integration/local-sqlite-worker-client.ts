/**
 * M12 Phase 2, Phase 3 & Phase 4 (P2-T2 / P2-T4 / P3-T2 / P4-T3): Main-Thread RPC Client for the Local SQLite OPFS-SAHPool Worker.
 *
 * - Implements the exact `LocalSqliteAdapter` interface (v1 shadow reads + v2 outbox/cursors/id-map) over `postMessage`.
 * - Probes `detectOpfsSahPoolSupport()` before spawning any Worker; degrades
 *   gracefully to `vfs: 'fallback-indexeddb'` without throwing into UI flows.
 * - Enforces bounded per-request timeouts (`LocalSqliteWorkerTimeoutError`),
 *   recycles wedged Workers on timeout so subsequent calls spawn a fresh Worker,
 *   and fails closed on Worker crash (`error` event) or `close()`.
 */
import type {
  ApplyDeltaBatchInput,
  ApplyDeltaBatchResult,
  EnqueueSqliteOutboxWriteInput,
  EnqueueSqliteOutboxWriteResult,
  ListLocalIdMappingsOptions,
  ListPendingOutboxOptions,
  LocalSqliteAdapter,
  MarkSqliteOutboxResultInput,
  MarkSqliteOutboxResultOutput,
  PruneLocalIdMappingsOptions,
  PruneLocalIdMappingsResult,
  ShadowDashboardSummary,
  ShadowMirrorResult,
  ShadowParityResult,
  ShadowPartyRow,
  ShadowProductRow,
  ShadowReportsSummary,
  SqliteLocalIdMappingRecord,
  SqliteOutboxRecord,
  SqliteSyncCursor,
} from './local-sqlite-adapter.ts';
import {
  buildShopSqliteFilename,
  createWorkerRpcRequest,
  detectOpfsSahPoolSupport,
  isValidLocalSqliteShopId,
  isWorkerRpcResponse,
  type LocalSqliteRpcMethod,
  type OpfsCapabilityProbe,
  type OpfsSahPoolSupportResult,
} from './local-sqlite-protocol.ts';

export const DEFAULT_WORKER_RPC_TIMEOUT_MS = 5000;
export const MAX_WORKER_RPC_TIMEOUT_MS = 60_000;

export class LocalSqliteWorkerTimeoutError extends Error {
  readonly method: LocalSqliteRpcMethod;
  readonly timeoutMs: number;

  constructor(method: LocalSqliteRpcMethod, timeoutMs: number) {
    super(`Local SQLite Worker timed out after ${timeoutMs}ms on ${method}`);
    this.name = 'LocalSqliteWorkerTimeoutError';
    this.method = method;
    this.timeoutMs = timeoutMs;
  }
}

export interface WorkerTransportLike {
  postMessage(message: unknown): void;
  addEventListener(type: 'message', listener: (event: { readonly data: unknown }) => void): void;
  addEventListener(type: 'error', listener: (event: { readonly message?: string }) => void): void;
  removeEventListener(type: 'message', listener: (event: { readonly data: unknown }) => void): void;
  removeEventListener(type: 'error', listener: (event: { readonly message?: string }) => void): void;
  terminate(): void;
}

export interface CreateLocalSqliteWorkerClientOptions {
  readonly shopId: string;
  readonly workerFactory?: () => WorkerTransportLike;
  readonly capabilityProbe?: OpfsCapabilityProbe;
  readonly timeoutMs?: number;
}

export interface LocalSqliteWorkerClient extends LocalSqliteAdapter {
  readonly available: boolean;
  readonly vfs: OpfsSahPoolSupportResult['vfs'];
  readonly unavailableReason: OpfsSahPoolSupportResult['reason'];
}

interface PendingRpc {
  readonly resolve: (value: unknown) => void;
  readonly reject: (err: Error) => void;
  readonly timer: ReturnType<typeof setTimeout>;
}

function defaultBrowserWorkerFactory(): WorkerTransportLike {
  return new Worker(new URL('./local-sqlite.worker.ts', import.meta.url), {
    type: 'module',
  }) as unknown as WorkerTransportLike;
}

function nextRequestId(seq: number): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return `m12-${globalThis.crypto.randomUUID()}`;
  }
  return `m12-${Date.now()}-${seq}`;
}

export function createLocalSqliteWorkerClient(
  options: CreateLocalSqliteWorkerClientOptions,
): LocalSqliteWorkerClient {
  const { shopId } = options;
  if (!isValidLocalSqliteShopId(shopId)) {
    throw new Error('Invalid shopId for LocalSqliteWorkerClient');
  }

  const filename = buildShopSqliteFilename(shopId);
  const support = detectOpfsSahPoolSupport(options.capabilityProbe);
  const timeoutMs =
    typeof options.timeoutMs === 'number' && Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
      ? Math.min(Math.trunc(options.timeoutMs), MAX_WORKER_RPC_TIMEOUT_MS)
      : DEFAULT_WORKER_RPC_TIMEOUT_MS;
  const workerFactory = options.workerFactory ?? defaultBrowserWorkerFactory;

  let worker: WorkerTransportLike | null = null;
  let closed = false;
  let reqSeq = 0;
  const pending = new Map<string, PendingRpc>();

  function rejectAllPending(err: Error): void {
    for (const [id, entry] of pending.entries()) {
      globalThis.clearTimeout(entry.timer);
      pending.delete(id);
      entry.reject(err);
    }
  }

  const onMessage = (event: { readonly data: unknown }) => {
    const data = event?.data;
    if (!isWorkerRpcResponse(data)) return;
    const entry = pending.get(data.id);
    if (!entry) return;
    globalThis.clearTimeout(entry.timer);
    pending.delete(data.id);
    if (data.ok) {
      entry.resolve(data.result);
    } else {
      entry.reject(new Error(data.error || 'Local SQLite Worker rejected request'));
    }
  };

  const onError = (event: { readonly message?: string }) => {
    const detail = typeof event?.message === 'string' && event.message.trim()
      ? event.message.trim()
      : 'unexpected worker failure';
    const err = new Error(`Local SQLite Worker error: ${detail}`);
    teardownWorker(err);
  };

  function teardownWorker(reasonErr: Error): void {
    if (worker) {
      try {
        worker.removeEventListener('message', onMessage);
        worker.removeEventListener('error', onError);
        worker.terminate();
      } catch {
        // ignore termination errors
      }
      worker = null;
    }
    rejectAllPending(reasonErr);
  }

  function ensureWorker(): WorkerTransportLike {
    if (!support.supported) {
      throw new Error(`Local SQLite unavailable (${support.reason ?? 'unsupported'})`);
    }
    if (closed) {
      throw new Error('Local SQLite Worker client is closed');
    }
    if (!worker) {
      const instance = workerFactory();
      instance.addEventListener('message', onMessage);
      instance.addEventListener('error', onError);
      worker = instance;
    }
    return worker;
  }

  function invoke<TResult>(
    method: LocalSqliteRpcMethod,
    params: Record<string, unknown> = {},
  ): Promise<TResult> {
    let activeWorker: WorkerTransportLike;
    try {
      activeWorker = ensureWorker();
    } catch (err) {
      return Promise.reject(err instanceof Error ? err : new Error('Local SQLite unavailable'));
    }

    reqSeq += 1;
    const id = nextRequestId(reqSeq);
    const req = createWorkerRpcRequest(id, shopId, method, params);

    return new Promise<TResult>((resolve, reject) => {
      const timer = globalThis.setTimeout(() => {
        if (!pending.has(id)) return;
        teardownWorker(new LocalSqliteWorkerTimeoutError(method, timeoutMs));
      }, timeoutMs);

      pending.set(id, {
        resolve: resolve as (value: unknown) => void,
        reject,
        timer,
      });

      try {
        activeWorker.postMessage(req);
      } catch (err) {
        globalThis.clearTimeout(timer);
        pending.delete(id);
        reject(err instanceof Error ? err : new Error('Failed to post message to Local SQLite Worker'));
      }
    });
  }

  return {
    shopId,
    filename,
    available: support.supported,
    vfs: support.vfs,
    unavailableReason: support.reason,

    async init(): Promise<void> {
      await invoke('init');
    },

    mirrorRawBundle(
      bundle: Record<string, unknown>,
      opts: { readonly syncedAtMs?: number } = {},
    ): Promise<ShadowMirrorResult> {
      return invoke<ShadowMirrorResult>('mirrorRawBundle', {
        bundle,
        ...(opts.syncedAtMs !== undefined ? { syncedAtMs: opts.syncedAtMs } : {}),
      });
    },

    queryDashboardSummary(): Promise<ShadowDashboardSummary> {
      return invoke<ShadowDashboardSummary>('queryDashboardSummary');
    },

    queryProducts(filters = {}): Promise<readonly ShadowProductRow[]> {
      return invoke<readonly ShadowProductRow[]>('queryProducts', { filters });
    },

    queryParties(filters = {}): Promise<readonly ShadowPartyRow[]> {
      return invoke<readonly ShadowPartyRow[]>('queryParties', { filters });
    },

    queryReportsSummary(filters = {}): Promise<ShadowReportsSummary> {
      return invoke<ShadowReportsSummary>('queryReportsSummary', { filters });
    },

    async compareShadowReadParity(bundle: Record<string, unknown>): Promise<ShadowParityResult> {
      const startedAt = Date.now();
      if (!support.supported) {
        return {
          status: 'error',
          matched: false,
          mismatches: [],
          latencyMs: 0,
          counts: null,
          error: `Local SQLite unavailable (${support.reason ?? 'unsupported'})`,
        };
      }
      try {
        return await invoke<ShadowParityResult>('compareShadowReadParity', { bundle });
      } catch (err) {
        return {
          status: 'error',
          matched: false,
          mismatches: [],
          latencyMs: Math.max(0, Date.now() - startedAt),
          counts: null,
          error: err instanceof Error ? err.message : 'Local SQLite Worker parity check failed',
        };
      }
    },

    enqueueOutboxWrite(
      input: EnqueueSqliteOutboxWriteInput,
    ): Promise<EnqueueSqliteOutboxWriteResult> {
      return invoke<EnqueueSqliteOutboxWriteResult>('enqueueOutboxWrite', { input });
    },

    listPendingOutbox(
      opts: ListPendingOutboxOptions = {},
    ): Promise<readonly SqliteOutboxRecord[]> {
      return invoke<readonly SqliteOutboxRecord[]>('listPendingOutbox', { options: opts });
    },

    markOutboxResult(
      input: MarkSqliteOutboxResultInput,
    ): Promise<MarkSqliteOutboxResultOutput> {
      return invoke<MarkSqliteOutboxResultOutput>('markOutboxResult', { input });
    },

    listLocalIdMappings(
      opts: ListLocalIdMappingsOptions = {},
    ): Promise<readonly SqliteLocalIdMappingRecord[]> {
      return invoke<readonly SqliteLocalIdMappingRecord[]>('listLocalIdMappings', { options: opts });
    },

    pruneLocalIdMappings(
      opts: PruneLocalIdMappingsOptions = {},
    ): Promise<PruneLocalIdMappingsResult> {
      return invoke<PruneLocalIdMappingsResult>('pruneLocalIdMappings', { options: opts });
    },

    getSyncCursors(): Promise<Record<string, SqliteSyncCursor>> {
      return invoke<Record<string, SqliteSyncCursor>>('getSyncCursors');
    },

    applyDeltaBatch(input: ApplyDeltaBatchInput): Promise<ApplyDeltaBatchResult> {
      return invoke<ApplyDeltaBatchResult>('applyDeltaBatch', { input });
    },

    async wipeShopData(): Promise<void> {
      await invoke('wipeShopData');
    },

    close(): void {
      if (closed) return;
      closed = true;
      teardownWorker(new Error('Local SQLite Worker client closed'));
    },
  };
}
