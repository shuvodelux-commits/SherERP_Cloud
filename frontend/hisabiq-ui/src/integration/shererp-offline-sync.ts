/**
 * SherERP Offline Sync Engine & Safety Guardrails (M12 Phase 3 & Phase 4 Hardened).
 * - Blocks irreversible/accounting-critical writes while offline (Delete Engine, Edit Engine,
 *   Close Cash Session, Settings, Roles, Users).
 * - Generates strict RFC 4122 lowercase UUID-v4 `operationId`s (36 chars) compatible with
 *   every strict D1 receipt table and V2 endpoint.
 * - Scopes outbox reads, writes, conflicts, and recovery per `shopId` with canonical
 *   `payloadSha256` intent digests and duplicate-ID conflict detection.
 * - Supports opt-in dependency-inverted delegation to the Local SQLite OPFS write-path
 *   (`sqliteEnqueue` / `setSqliteEnqueueDelegate`) with automatic fallback to IndexedDB
 *   when default-OFF or unavailable, without circular imports or duplicate writes.
 * - Recovers outbox records interrupted mid-flight in `'syncing'` back to `'queued'` while
 *   preserving the exact `operationId`, and holds dependent child writes behind unresolved parents
 *   (including multi-pass topological replay when parent & child share the same timestamp).
 * - Replays FIFO on reconnect: removes on 200/201, pauses on 401 without dropping,
 *   marks 409/4xx conflicts explicitly for user review, retries on network/5xx errors.
 */
import {
  getBrowserOfflineDb,
  type OutboxRecord,
  type SherErpOfflineDb,
} from './shererp-offline-db.ts';

export const STRICT_UUID_V4_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

const OUTBOX_SHOP_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{1,63}$/;
const UNSAFE_OP_ID_CHAR_RE = /[\s\u0000-\u001f\u007f]/;
const MAX_CANONICAL_DEPTH = 32;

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

export function isStrictUuidV4(value: unknown): value is string {
  return typeof value === 'string' && STRICT_UUID_V4_RE.test(value);
}

export function isValidOutboxShopId(shopId: unknown): shopId is string {
  return typeof shopId === 'string' && OUTBOX_SHOP_ID_RE.test(shopId);
}

export function isOfflineBlockedEndpoint(endpoint: string): boolean {
  if (typeof endpoint !== 'string' || !endpoint.startsWith('/api/owner/')) return true;
  if (endpoint.includes('?')) return true;
  return OFFLINE_BLOCKED_PREFIXES.some(prefix => endpoint === prefix || endpoint.startsWith(prefix));
}

export function generateOperationId(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    const candidate = globalThis.crypto.randomUUID().toLowerCase();
    if (STRICT_UUID_V4_RE.test(candidate)) return candidate;
  }
  if (typeof globalThis.crypto?.getRandomValues !== 'function') {
    throw new Error('Cryptographically secure UUID generation is unavailable.');
  }
  const bytes = new Uint8Array(16);
  globalThis.crypto.getRandomValues(bytes);
  bytes[6] = (bytes[6] & 0x0f) | 0x40; // RFC 4122 version 4
  bytes[8] = (bytes[8] & 0x3f) | 0x80; // RFC 4122 variant 10xx
  const hex = Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function canonicalizeForHash(value: unknown, depth: number, seen: WeakSet<object>): unknown {
  if (depth > MAX_CANONICAL_DEPTH) {
    throw new Error('Offline outbox payload exceeds maximum nesting depth.');
  }
  if (value === null || value === undefined) return null;
  if (typeof value === 'bigint') return value.toString();
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value !== 'object') return value;

  if (seen.has(value)) {
    throw new Error('Offline outbox payload must not contain cyclic references.');
  }
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      return value.map(item => (item === undefined ? null : canonicalizeForHash(item, depth + 1, seen)));
    }
    const record = value as Record<string, unknown>;
    const sortedKeys = Object.keys(record).sort();
    const out: Record<string, unknown> = {};
    for (const key of sortedKeys) {
      const val = record[key];
      if (val === undefined) continue;
      out[key] = canonicalizeForHash(val, depth + 1, seen);
    }
    return out;
  } finally {
    seen.delete(value);
  }
}

export async function computeOutboxPayloadSha256(payload: unknown): Promise<string> {
  const canonicalJson = JSON.stringify(canonicalizeForHash(payload, 0, new WeakSet<object>()));
  const subtle = globalThis.crypto?.subtle;
  if (!subtle || typeof subtle.digest !== 'function') {
    throw new Error('Web Crypto SHA-256 unavailable');
  }
  const digest = await subtle.digest('SHA-256', new TextEncoder().encode(canonicalJson));
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
}

function validateExplicitOperationId(raw: string, fieldName: string): string {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 64 || UNSAFE_OP_ID_CHAR_RE.test(trimmed)) {
    throw new Error(`Invalid ${fieldName} for offline outbox write.`);
  }
  return trimmed;
}

function isNonFallbackOutboxError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  return /(?:conflicting|conflict|cross-shop|online connection|blocked|invalid\s+(?:operationid|dependsonoperationid|shopid))/i.test(
    err.message,
  );
}

export interface SqliteOutboxEnqueueInput {
  readonly operationId: string;
  readonly shopId?: string;
  readonly endpoint: `/api/owner/${string}`;
  readonly payload: Record<string, unknown>;
  readonly dependsOnOperationId?: string | null;
  readonly createdAtMs?: number;
}

export interface SqliteOutboxEnqueueResult {
  readonly backend: 'sqlite-opfs' | 'fallback-indexeddb';
  readonly enqueued: boolean;
  readonly duplicate?: boolean;
  readonly operationId?: string;
}

export type SqliteOutboxEnqueueDelegate = (
  input: SqliteOutboxEnqueueInput,
) => Promise<SqliteOutboxEnqueueResult>;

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
  readonly shopId?: string;
  readonly dependsOnOperationId?: string;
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
  readonly shopId?: string;
  readonly sqliteEnqueue?: SqliteOutboxEnqueueDelegate | null;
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
  private activeShopId: string | null;
  private sqliteEnqueueDelegate: SqliteOutboxEnqueueDelegate | null;
  private syncPromise: Promise<SyncRunResult> | null = null;
  private snapshot: OfflineSyncSnapshot;

  constructor(options: SherErpOfflineSyncOptions = {}) {
    if (options.shopId !== undefined && !isValidOutboxShopId(options.shopId)) {
      throw new Error('Invalid shopId for SherErpOfflineSyncEngine.');
    }
    this.db = options.db ?? getBrowserOfflineDb();
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
    this.checkOnline = options.isOnline ?? (() => (typeof navigator === 'undefined' ? true : navigator.onLine !== false));
    this.activeShopId = options.shopId ?? null;
    this.sqliteEnqueueDelegate = options.sqliteEnqueue ?? null;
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

  setShopId(shopId: string | null): void {
    if (shopId !== null && !isValidOutboxShopId(shopId)) {
      throw new Error('Invalid shopId for SherErpOfflineSyncEngine.');
    }
    this.activeShopId = shopId;
  }

  setSqliteEnqueueDelegate(delegate: SqliteOutboxEnqueueDelegate | null): void {
    this.sqliteEnqueueDelegate = delegate;
  }

  private async resolveShopId(explicitShopId?: string): Promise<string | undefined> {
    if (explicitShopId !== undefined) {
      if (!isValidOutboxShopId(explicitShopId)) {
        throw new Error('Invalid shopId for offline outbox write.');
      }
      if (this.activeShopId !== null && this.activeShopId !== explicitShopId) {
        throw new Error('Cross-shop offline outbox write blocked.');
      }
      return explicitShopId;
    }
    if (this.activeShopId !== null) {
      return this.activeShopId;
    }
    const session = await this.db.loadVerifiedSession().catch(() => null);
    if (session && isValidOutboxShopId(session.shopId)) {
      return session.shopId;
    }
    return undefined;
  }

  private emit(patch: Partial<OfflineSyncSnapshot>): void {
    this.snapshot = { ...this.snapshot, ...patch };
    for (const listener of this.listeners) {
      listener();
    }
  }

  private async recoverInterruptedSyncingItemsForShop(scopedShopId?: string): Promise<number> {
    const items = await this.db.listOutbox(scopedShopId ? { shopId: scopedShopId } : undefined);
    let recovered = 0;
    const nowMs = Date.now();
    for (const item of items) {
      if (item.status !== 'syncing') continue;
      await this.db.updateOutboxItem(item.operationId, {
        status: 'queued',
        updatedAtMs: nowMs,
        interruptedRecoveryCount: (item.interruptedRecoveryCount ?? 0) + 1,
        lastError: 'Previous sync was interrupted before confirmation; queued for safe idempotent replay.',
      });
      recovered += 1;
    }
    return recovered;
  }

  async recoverInterruptedSyncingItems(): Promise<number> {
    const scopedShopId = await this.resolveShopId();
    const recovered = await this.recoverInterruptedSyncingItemsForShop(scopedShopId);
    if (recovered > 0) {
      await this.refreshFromDb();
    }
    return recovered;
  }

  async refreshFromDb(): Promise<OfflineSyncSnapshot> {
    const scopedShopId = await this.resolveShopId();
    const items = await this.db.listOutbox(scopedShopId ? { shopId: scopedShopId } : undefined);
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
    const scopedShopId = await this.resolveShopId();
    await this.recoverInterruptedSyncingItemsForShop(scopedShopId);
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
    const shopId = await this.resolveShopId(input.shopId);
    const operationId =
      input.operationId !== undefined && input.operationId !== ''
        ? validateExplicitOperationId(input.operationId, 'operationId')
        : generateOperationId();

    let dependsOnOperationId: string | undefined;
    if (input.dependsOnOperationId !== undefined && input.dependsOnOperationId !== '') {
      dependsOnOperationId = validateExplicitOperationId(input.dependsOnOperationId, 'dependsOnOperationId');
      if (dependsOnOperationId === operationId) {
        throw new Error('Invalid dependsOnOperationId: operation cannot depend on itself.');
      }
    }

    const payloadWithOp: Record<string, unknown> = { ...input.payload, operationId };
    let payloadSha256: string | undefined;
    try {
      payloadSha256 = await computeOutboxPayloadSha256(payloadWithOp);
    } catch (err) {
      if (err instanceof Error && err.message === 'Web Crypto SHA-256 unavailable') {
        payloadSha256 = undefined;
      } else {
        throw err;
      }
    }

    const existingAll = await this.db.listOutbox();
    const existing = existingAll.find(item => item.operationId === operationId);
    if (existing) {
      const existingHash = existing.payloadSha256
        ?? (await computeOutboxPayloadSha256(existing.payload).catch(() => undefined));
      if (
        existing.shopId === shopId &&
        existing.endpoint === input.endpoint &&
        existingHash !== undefined &&
        existingHash === payloadSha256
      ) {
        await this.refreshFromDb();
        return existing;
      }
      throw new Error('Conflicting payload or shop scope for existing operationId.');
    }

    const nowMs = Date.now();
    const record: OutboxRecord = {
      operationId,
      ...(shopId ? { shopId } : {}),
      endpoint: input.endpoint,
      method: 'POST',
      payload: payloadWithOp,
      ...(payloadSha256 ? { payloadSha256 } : {}),
      ...(dependsOnOperationId ? { dependsOnOperationId } : {}),
      createdAtMs: nowMs,
      updatedAtMs: nowMs,
      status: 'queued',
      retryCount: 0,
    };

    if (this.sqliteEnqueueDelegate) {
      try {
        const sqliteRes = await this.sqliteEnqueueDelegate({
          operationId,
          ...(shopId ? { shopId } : {}),
          endpoint: input.endpoint,
          payload: payloadWithOp,
          ...(dependsOnOperationId ? { dependsOnOperationId } : {}),
          createdAtMs: nowMs,
        });
        if (sqliteRes?.backend === 'sqlite-opfs' && sqliteRes.enqueued === true) {
          return record;
        }
      } catch (err) {
        if (isNonFallbackOutboxError(err)) {
          throw err;
        }
      }
    }

    await this.db.enqueueOutbox(record);
    await this.refreshFromDb();
    return record;
  }

  async dismissConflict(operationId: string): Promise<void> {
    const scopedShopId = await this.resolveShopId();
    const scopedItems = await this.db.listOutbox(scopedShopId ? { shopId: scopedShopId } : undefined);
    if (!scopedItems.some(item => item.operationId === operationId)) return;
    await this.db.removeOutboxItem(operationId);
    await this.refreshFromDb();
  }

  async retryConflict(operationId: string): Promise<void> {
    const scopedShopId = await this.resolveShopId();
    const scopedItems = await this.db.listOutbox(scopedShopId ? { shopId: scopedShopId } : undefined);
    if (!scopedItems.some(item => item.operationId === operationId)) return;
    await this.db.updateOutboxItem(operationId, {
      status: 'queued',
      updatedAtMs: Date.now(),
      lastError: undefined,
    });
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

    const scopedShopId = await this.resolveShopId();
    await this.recoverInterruptedSyncingItemsForShop(scopedShopId);

    const items = await this.db.listOutbox(scopedShopId ? { shopId: scopedShopId } : undefined);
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

    const unresolvedIds = new Set(items.map(i => i.operationId));
    const attemptedIds = new Set<string>();
    let stopped = false;

    while (!stopped && this.checkOnline()) {
      let progressed = false;

      for (const item of queue) {
        if (!this.checkOnline()) {
          stopped = true;
          break;
        }
        if (attemptedIds.has(item.operationId)) {
          continue;
        }
        if (item.dependsOnOperationId && unresolvedIds.has(item.dependsOnOperationId)) {
          continue;
        }

        attemptedIds.add(item.operationId);
        progressed = true;

        await this.db.updateOutboxItem(item.operationId, {
          status: 'syncing',
          updatedAtMs: Date.now(),
        });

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
            updatedAtMs: Date.now(),
            lastError: message,
          });
          failedCount += 1;
          this.emit({ isOnline: false, lastError: message });
          stopped = true;
          break;
        }

        if (res.status === 401 || res.status === 403) {
          const message = 'Session expired. Sign in again to resume syncing.';
          await this.db.updateOutboxItem(item.operationId, {
            status: 'queued',
            updatedAtMs: Date.now(),
            lastError: message,
          });
          pausedForAuth = true;
          this.emit({ pausedForAuth: true, lastError: message });
          stopped = true;
          break;
        }

        if (res.ok) {
          await this.db.removeOutboxItem(item.operationId);
          unresolvedIds.delete(item.operationId);
          syncedCount += 1;
          continue;
        }

        if (res.status === 409 || (res.status >= 400 && res.status < 500)) {
          const reason = await readErrorMessage(res);
          await this.db.updateOutboxItem(item.operationId, {
            status: 'conflict',
            retryCount: item.retryCount + 1,
            updatedAtMs: Date.now(),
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
          updatedAtMs: Date.now(),
          lastError: reason,
        });
        failedCount += 1;
        this.emit({ lastError: reason });
        stopped = true;
        break;
      }

      if (!progressed) break;
    }

    const latest = await this.db.listOutbox(scopedShopId ? { shopId: scopedShopId } : undefined);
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
