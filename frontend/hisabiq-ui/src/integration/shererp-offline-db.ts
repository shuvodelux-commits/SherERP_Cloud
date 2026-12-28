/**
 * SherERP Offline IndexedDB Store (`shererp-offline-v1`).
 * Stores ONLY non-secret verified session metadata, read snapshots, and
 * shop-scoped FIFO idempotent outbox operations. HttpOnly auth cookies stay in the browser jar.
 */

export interface VerifiedOfflineSession {
  readonly shopId: string;
  readonly userId: string;
  readonly username: string;
  readonly displayName: string;
  readonly roleName: string;
  readonly businessName: string;
  readonly timezone: string;
  readonly currencySymbol: string;
  readonly permissions: readonly string[];
  readonly features: readonly string[];
  readonly isStaffSession?: boolean;
  readonly staffPermissions?: Record<string, unknown>;
  readonly staffUserOverrides?: Record<string, unknown>;
  readonly verifiedAtMs: number;
}

export interface OfflineSnapshotRecord<T = unknown> {
  readonly key: string;
  readonly data: T;
  readonly updatedAtMs: number;
}

export type OutboxItemStatus = 'queued' | 'syncing' | 'conflict' | 'failed';

export interface OutboxRecord {
  readonly operationId: string;
  readonly shopId?: string;
  readonly endpoint: `/api/owner/${string}`;
  readonly method: 'POST';
  readonly payload: Record<string, unknown>;
  readonly payloadSha256?: string;
  readonly dependsOnOperationId?: string;
  readonly createdAtMs: number;
  readonly updatedAtMs?: number;
  readonly status: OutboxItemStatus;
  readonly retryCount: number;
  readonly interruptedRecoveryCount?: number;
  readonly lastError?: string;
}

export interface ListOutboxOptions {
  readonly shopId?: string;
}

export interface SherErpOfflineDb {
  saveVerifiedSession(session: VerifiedOfflineSession): Promise<void>;
  loadVerifiedSession(): Promise<VerifiedOfflineSession | null>;
  putSnapshot<T>(key: string, data: T): Promise<OfflineSnapshotRecord<T>>;
  getSnapshot<T = unknown>(key: string): Promise<OfflineSnapshotRecord<T> | null>;
  enqueueOutbox(record: OutboxRecord): Promise<void>;
  listOutbox(options?: ListOutboxOptions): Promise<OutboxRecord[]>;
  updateOutboxItem(
    operationId: string,
    patch: Partial<Omit<OutboxRecord, 'operationId' | 'shopId'>>,
  ): Promise<void>;
  removeOutboxItem(operationId: string): Promise<void>;
  clearAllOfflineData(): Promise<void>;
}

const DB_NAME = 'shererp-offline-v1';
const DB_VERSION = 1;
const STORE_META = 'meta';
const STORE_SNAPSHOTS = 'snapshots';
const STORE_OUTBOX = 'outbox';
const SESSION_KEY = 'verified_session';

function normalizeOutboxShopFilter(options?: ListOutboxOptions): string | null {
  return typeof options?.shopId === 'string' && options.shopId.trim().length > 0
    ? options.shopId.trim()
    : null;
}

export function createMemoryOfflineDb(): SherErpOfflineDb {
  let session: VerifiedOfflineSession | null = null;
  const snapshots = new Map<string, OfflineSnapshotRecord<unknown>>();
  const outbox = new Map<string, OutboxRecord>();

  return {
    async saveVerifiedSession(next) {
      session = structuredClone(next);
    },
    async loadVerifiedSession() {
      return session ? structuredClone(session) : null;
    },
    async putSnapshot<T>(key: string, data: T) {
      const rec: OfflineSnapshotRecord<T> = { key, data: structuredClone(data), updatedAtMs: Date.now() };
      snapshots.set(key, rec);
      return rec;
    },
    async getSnapshot<T = unknown>(key: string) {
      const found = snapshots.get(key);
      return found ? (structuredClone(found) as OfflineSnapshotRecord<T>) : null;
    },
    async enqueueOutbox(record) {
      outbox.set(record.operationId, structuredClone(record));
    },
    async listOutbox(options?: ListOutboxOptions) {
      const targetShopId = normalizeOutboxShopFilter(options);
      return Array.from(outbox.values())
        .filter(r => (targetShopId ? r.shopId === targetShopId : true))
        .sort((a, b) => a.createdAtMs - b.createdAtMs || a.operationId.localeCompare(b.operationId))
        .map(r => structuredClone(r));
    },
    async updateOutboxItem(operationId, patch) {
      const existing = outbox.get(operationId);
      if (!existing) return;
      outbox.set(
        operationId,
        structuredClone({
          ...existing,
          ...patch,
          operationId,
          ...(existing.shopId !== undefined ? { shopId: existing.shopId } : {}),
        }),
      );
    },
    async removeOutboxItem(operationId) {
      outbox.delete(operationId);
    },
    async clearAllOfflineData() {
      session = null;
      snapshots.clear();
      outbox.clear();
    },
  };
}

function openIdb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = globalThis.indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_META)) db.createObjectStore(STORE_META, { keyPath: 'key' });
      if (!db.objectStoreNames.contains(STORE_SNAPSHOTS)) db.createObjectStore(STORE_SNAPSHOTS, { keyPath: 'key' });
      if (!db.objectStoreNames.contains(STORE_OUTBOX)) db.createObjectStore(STORE_OUTBOX, { keyPath: 'operationId' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('Failed to open SherERP offline database'));
  });
}

function txRun<T>(storeName: string, mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return openIdb().then(db => new Promise<T>((resolve, reject) => {
    const tx = db.transaction(storeName, mode);
    const req = run(tx.objectStore(storeName));
    let value: T;
    req.onsuccess = () => { value = req.result; };
    req.onerror = () => reject(req.error ?? new Error('Offline store request failed'));
    tx.oncomplete = () => { db.close(); resolve(value); };
    tx.onerror = () => { db.close(); reject(tx.error ?? new Error('Offline transaction failed')); };
    tx.onabort = () => { db.close(); reject(tx.error ?? new Error('Offline transaction aborted')); };
  }));
}

let browserDbSingleton: SherErpOfflineDb | null = null;

export function getBrowserOfflineDb(): SherErpOfflineDb {
  if (browserDbSingleton) return browserDbSingleton;
  if (typeof globalThis.indexedDB === 'undefined') {
    browserDbSingleton = createMemoryOfflineDb();
    return browserDbSingleton;
  }
  browserDbSingleton = {
    async saveVerifiedSession(session) {
      await txRun(STORE_META, 'readwrite', store => store.put({ key: SESSION_KEY, value: session }));
    },
    async loadVerifiedSession() {
      const row = await txRun<{ key: string; value: VerifiedOfflineSession } | undefined>(
        STORE_META, 'readonly', store => store.get(SESSION_KEY),
      );
      return row?.value ?? null;
    },
    async putSnapshot<T>(key: string, data: T) {
      const rec: OfflineSnapshotRecord<T> = { key, data, updatedAtMs: Date.now() };
      await txRun(STORE_SNAPSHOTS, 'readwrite', store => store.put(rec));
      return rec;
    },
    async getSnapshot<T = unknown>(key: string) {
      const row = await txRun<OfflineSnapshotRecord<T> | undefined>(
        STORE_SNAPSHOTS, 'readonly', store => store.get(key),
      );
      return row ?? null;
    },
    async enqueueOutbox(record) {
      await txRun(STORE_OUTBOX, 'readwrite', store => store.put(record));
    },
    async listOutbox(options?: ListOutboxOptions) {
      const rows = await txRun<OutboxRecord[]>(STORE_OUTBOX, 'readonly', store => store.getAll());
      const targetShopId = normalizeOutboxShopFilter(options);
      return (rows ?? [])
        .filter(r => (targetShopId ? r.shopId === targetShopId : true))
        .sort((a, b) => a.createdAtMs - b.createdAtMs || a.operationId.localeCompare(b.operationId));
    },
    async updateOutboxItem(operationId, patch) {
      const existing = await txRun<OutboxRecord | undefined>(STORE_OUTBOX, 'readonly', store => store.get(operationId));
      if (!existing) return;
      await txRun(STORE_OUTBOX, 'readwrite', store => store.put({
        ...existing,
        ...patch,
        operationId,
        ...(existing.shopId !== undefined ? { shopId: existing.shopId } : {}),
      }));
    },
    async removeOutboxItem(operationId) {
      await txRun(STORE_OUTBOX, 'readwrite', store => store.delete(operationId));
    },
    async clearAllOfflineData() {
      const db = await openIdb();
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction([STORE_META, STORE_SNAPSHOTS, STORE_OUTBOX], 'readwrite');
        tx.objectStore(STORE_META).clear();
        tx.objectStore(STORE_SNAPSHOTS).clear();
        tx.objectStore(STORE_OUTBOX).clear();
        tx.oncomplete = () => { db.close(); resolve(); };
        tx.onerror = () => { db.close(); reject(tx.error ?? new Error('Failed to clear offline data')); };
      });
    },
  };
  return browserDbSingleton;
}
