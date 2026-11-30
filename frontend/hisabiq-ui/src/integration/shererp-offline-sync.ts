/**
 * SherERP Offline Sync Engine & Safety Guardrails.
 * - Blocks irreversible/accounting-critical writes while offline (Delete Engine, Edit Engine,
 *   Close Cash Session, Settings, Roles, Users).
 * - Enqueues safe day-to-day writes in strict FIFO order with client operationId idempotency.
 * - Replays FIFO on reconnect: removes on 200/201, pauses on 401 without dropping,
 *   marks 409/4xx conflicts explicitly for user review, retries on network/5xx errors.
 */
import {
  getBrowserOfflineDb,
  type OutboxRecord,
  type SherErpOfflineDb,
} from './shererp-offline-db.ts';

const OFFLINE_BLOCKED_PREFIXES = [
  '/api/owner/delete-engine/',
  '/api/owner/edit-engine/',
  '/api/owner/cash-session/close',
  '/api/owner/settings',
  '/api/owner/invoice-profile',
  '/api/owner/roles',
  '/api/owner/users',
  '/api/owner/returns/delete',
  '/api/owner/returns/update',
  '/api/owner/sales/update',
  '/api/owner/purchases/update',
  '/api/owner/customers/delete',
  '/api/owner/bank/ledger/reverse',
] as const;

export function isOfflineBlockedEndpoint(endpoint: string): boolean {
  if (typeof endpoint !== 'string' || !endpoint.startsWith('/api/owner/')) return true;
  if (endpoint.includes('?')) return true;
  return OFFLINE_BLOCKED_PREFIXES.some(prefix => endpoint === prefix || endpoint.startsWith(prefix));
}

export interface OfflineSyncSnapshot {
  readonly isOnline: boolean;
  readonly syncing: boolean;
  readonly pausedForAuth: boolean;
  readonly pendingCount: number;
  readonly conflictCount: number;
  readonly lastSyncedAtMs: number | null;
  readonly lastError: string | null;
  readonly items: readonly OutboxRecord[];
}

export interface EnqueueWriteInput {
  readonly operationId?: string;
  readonly endpoint: `/api/owner/${string}`;
  readonly method: 'POST';
  readonly payload: Record<string, unknown>;
}

export interface SyncRunResult {
  readonly syncedCount: number;
  readonly conflictCount: number;
  readonly failedCount: number;
  readonly pausedForAuth: boolean;
}

export interface SherErpOfflineSyncOptions {
  readonly db?: SherErpOfflineDb;
  readonly fetchImpl?: typeof fetch;
  readonly isOnline?: () => boolean;
}

function generateOperationId(): string {
  const ts = Date.now().toString(36);
  const rand = typeof globalThis.crypto?.randomUUID === 'function'
    ? globalThis.crypto.randomUUID().replace(/-/g, '').slice(0, 12)
    : Math.random().toString(36).slice(2, 14);
  return `op-${ts}-${rand}`;
}

async function readErrorMessage(res: Response): Promise<string> {
  try {
    const body = await res.json() as Record<string, unknown>;
    if (typeof body?.message === 'string' && body.message.trim()) return body.message.trim();
    if (typeof body?.error === 'string' && body.error.trim()) return body.error.trim();
  } catch {
    // Ignore non-JSON error payloads
  }
  return `Server rejected request (HTTP ${res.status})`;
}

export class SherErpOfflineSyncEngine {
  private readonly db: SherErpOfflineDb;
  private readonly fetchImpl: typeof fetch;
  private readonly checkOnline: () => boolean;
  private readonly listeners = new Set<() => void>();
  private syncPromise: Promise<SyncRunResult> | null = null;
  private snapshot: OfflineSyncSnapshot;

  constructor(options: SherErpOfflineSyncOptions = {}) {
    this.db = options.db ?? getBrowserOfflineDb();
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
    this.checkOnline = options.isOnline ?? (() => (typeof navigator === 'undefined' ? true : navigator.onLine !== false));
    this.snapshot = {
      isOnline: this.checkOnline(),
      syncing: false,
      pausedForAuth: false,
      pendingCount: 0,
      conflictCount: 0,
      lastSyncedAtMs: null,
      lastError: null,
      items: [],
    };
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getSnapshot = (): OfflineSyncSnapshot => this.snapshot;

  private emit(patch: Partial<OfflineSyncSnapshot>): void {
    this.snapshot = { ...this.snapshot, ...patch };
    for (const listener of this.listeners) {
      listener();
    }
  }

  async refreshFromDb(): Promise<OfflineSyncSnapshot> {
    const items = await this.db.listOutbox();
    const pendingCount = items.filter(i => i.status === 'queued' || i.status === 'syncing' || i.status === 'failed').length;
    const conflictCount = items.filter(i => i.status === 'conflict').length;
    this.emit({
      isOnline: this.checkOnline(),
      pendingCount,
      conflictCount,
      items,
    });
    return this.snapshot;
  }

  async init(): Promise<OfflineSyncSnapshot> {
    return this.refreshFromDb();
  }

  setOnlineState(online: boolean): void {
    const wasOnline = this.snapshot.isOnline;
    this.emit({ isOnline: online });
    if (online && !wasOnline && this.snapshot.pendingCount > 0) {
      void this.syncNow();
    }
  }

  async enqueue(input: EnqueueWriteInput): Promise<OutboxRecord> {
    if (isOfflineBlockedEndpoint(input.endpoint)) {
      throw new Error('This action requires an active online connection. এই কাজটি করতে ইন্টারনেট সংযোগ প্রয়োজন।');
    }
    const operationId = (input.operationId && input.operationId.trim()) || generateOperationId();
    const record: OutboxRecord = {
      operationId,
      endpoint: input.endpoint,
      method: 'POST',
      payload: { ...input.payload, operationId },
      createdAtMs: Date.now(),
      status: 'queued',
      retryCount: 0,
    };
    await this.db.enqueueOutbox(record);
    await this.refreshFromDb();
    return record;
  }

  async dismissConflict(operationId: string): Promise<void> {
    await this.db.removeOutboxItem(operationId);
    await this.refreshFromDb();
  }

  async retryConflict(operationId: string): Promise<void> {
    await this.db.updateOutboxItem(operationId, { status: 'queued', lastError: undefined });
    await this.refreshFromDb();
    if (this.checkOnline()) {
      await this.syncNow();
    }
  }

  async syncNow(): Promise<SyncRunResult> {
    if (this.syncPromise) return this.syncPromise;
    this.syncPromise = this.runSync().finally(() => {
      this.syncPromise = null;
    });
    return this.syncPromise;
  }

  private async runSync(): Promise<SyncRunResult> {
    const online = this.checkOnline();
    this.emit({ isOnline: online });
    if (!online) {
      return { syncedCount: 0, conflictCount: this.snapshot.conflictCount, failedCount: 0, pausedForAuth: false };
    }

    const items = await this.db.listOutbox();
    const queue = items.filter(i => i.status === 'queued' || i.status === 'failed');
    if (queue.length === 0) {
      await this.refreshFromDb();
      return { syncedCount: 0, conflictCount: this.snapshot.conflictCount, failedCount: 0, pausedForAuth: false };
    }

    this.emit({ syncing: true, pausedForAuth: false, lastError: null });
    let syncedCount = 0;
    let conflictCount = 0;
    let failedCount = 0;
    let pausedForAuth = false;

    for (const item of queue) {
      if (!this.checkOnline()) break;
      await this.db.updateOutboxItem(item.operationId, { status: 'syncing' });

      let res: Response;
      try {
        res = await this.fetchImpl(item.endpoint, {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(item.payload),
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Network unavailable';
        await this.db.updateOutboxItem(item.operationId, {
          status: 'queued',
          retryCount: item.retryCount + 1,
          lastError: message,
        });
        failedCount += 1;
        this.emit({ isOnline: false, lastError: message });
        break;
      }

      if (res.status === 401 || res.status === 403) {
        const message = 'Session expired. Sign in again to resume syncing.';
        await this.db.updateOutboxItem(item.operationId, {
          status: 'queued',
          lastError: message,
        });
        pausedForAuth = true;
        this.emit({ pausedForAuth: true, lastError: message });
        break;
      }

      if (res.ok) {
        await this.db.removeOutboxItem(item.operationId);
        syncedCount += 1;
        continue;
      }

      if (res.status === 409 || (res.status >= 400 && res.status < 500)) {
        const reason = await readErrorMessage(res);
        await this.db.updateOutboxItem(item.operationId, {
          status: 'conflict',
          retryCount: item.retryCount + 1,
          lastError: reason,
        });
        conflictCount += 1;
        continue;
      }

      // 5xx transient server failure: keep queued and stop FIFO replay to preserve order
      const reason = await readErrorMessage(res);
      await this.db.updateOutboxItem(item.operationId, {
        status: 'failed',
        retryCount: item.retryCount + 1,
        lastError: reason,
      });
      failedCount += 1;
      this.emit({ lastError: reason });
      break;
    }

    const latest = await this.db.listOutbox();
    const pendingCount = latest.filter(i => i.status === 'queued' || i.status === 'syncing' || i.status === 'failed').length;
    const totalConflicts = latest.filter(i => i.status === 'conflict').length;
    this.emit({
      syncing: false,
      pausedForAuth,
      pendingCount,
      conflictCount: totalConflicts,
      lastSyncedAtMs: syncedCount > 0 ? Date.now() : this.snapshot.lastSyncedAtMs,
      items: latest,
    });

    return { syncedCount, conflictCount, failedCount, pausedForAuth };
  }
}

let browserEngineSingleton: SherErpOfflineSyncEngine | null = null;

export function getBrowserOfflineSyncEngine(): SherErpOfflineSyncEngine {
  if (!browserEngineSingleton) {
    browserEngineSingleton = new SherErpOfflineSyncEngine();
  }
  return browserEngineSingleton;
}
