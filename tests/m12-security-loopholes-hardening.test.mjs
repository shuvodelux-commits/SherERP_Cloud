import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import {
  EXCLUDED_BACKUP_TABLES,
  buildShopR2Keys,
  buildSnapshotId,
  decryptSnapshotEnvelope,
  encryptSnapshotEnvelope,
  exportShopD1Snapshot,
  readEncryptedShopSnapshotFromR2,
  writeEncryptedShopSnapshotToR2,
} from '../src/backup/r2-encrypted-backup.ts';
import { pruneExpiredDailySnapshotsFromR2 } from '../src/backup/r2-scheduled-backup.ts';
import { registerOwnerR2BackupRoutes } from '../src/modules/m12-owner-r2-backup-routes.ts';
import { restoreSnapshotToLocalSqlite } from '../scripts/m12-decrypt-r2-backup.mjs';
import { createOpfsSahPoolDriver } from '../frontend/hisabiq-ui/src/integration/local-sqlite-opfs-driver.ts';
import { createLocalSqliteWorkerHandler } from '../frontend/hisabiq-ui/src/integration/local-sqlite-worker-runtime.ts';
import { createLocalSqliteShadowCoordinator } from '../frontend/hisabiq-ui/src/integration/local-sqlite-shadow-coordinator.ts';
import { createRealD1Adapter } from './fixtures/m03-owner-real-sqlite-harness.mjs';

const MASTER_KEY = 'm12-hardening-test-master-key-0123456789abcdef0123456789abcdef';

function createPaginatedMockR2Bucket(pageSize = 2) {
  const store = new Map();
  return {
    _store: store,
    async put(key, value, options = {}) {
      const bytes = value instanceof Uint8Array
        ? new Uint8Array(value)
        : value instanceof ArrayBuffer
          ? new Uint8Array(value)
          : new TextEncoder().encode(String(value));
      store.set(key, {
        key,
        bytes,
        httpMetadata: options.httpMetadata || {},
        customMetadata: options.customMetadata || {},
      });
      return { key, size: bytes.length };
    },
    async get(key) {
      const entry = store.get(key);
      if (!entry) return null;
      return {
        key: entry.key,
        size: entry.bytes.length,
        httpMetadata: entry.httpMetadata,
        customMetadata: entry.customMetadata,
        async arrayBuffer() { return entry.bytes.slice().buffer; },
        async text() { return new TextDecoder().decode(entry.bytes); },
      };
    },
    async delete(keys) {
      if (Array.isArray(keys)) {
        for (const k of keys) store.delete(k);
      } else {
        store.delete(keys);
      }
    },
    async list({ prefix = '', cursor = undefined, limit = 1000 } = {}) {
      const all = Array.from(store.entries())
        .filter(([k]) => k.startsWith(prefix))
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([k, v]) => ({ key: k, size: v.bytes.length, customMetadata: v.customMetadata }));
      const start = cursor ? Number.parseInt(cursor, 10) : 0;
      const effLimit = Math.min(pageSize, Number(limit) || pageSize);
      const slice = all.slice(start, start + effLimit);
      const nextIndex = start + slice.length;
      const truncated = nextIndex < all.length;
      return {
        objects: slice,
        truncated,
        ...(truncated ? { cursor: String(nextIndex) } : {}),
      };
    },
  };
}

test('M12-SEC-01 RED/GREEN: R2 backup excludes all password-hash, activation-ticket, legacy-credential, auth-session & support-permit tables', async (t) => {
  const sqlite = new DatabaseSync(':memory:');
  t.after(() => sqlite.close());

  sqlite.exec(`
    CREATE TABLE shop_identity (singleton INTEGER PRIMARY KEY, shop_id TEXT NOT NULL);
    CREATE TABLE owner_staff_users (user_id TEXT PRIMARY KEY, password_hash TEXT NOT NULL);
    CREATE TABLE owner_staff_activation_tickets (token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL);
    CREATE TABLE shop_support_product_permits (permit_id TEXT PRIMARY KEY, intent_hash TEXT NOT NULL);
    CREATE TABLE auth_users (user_id TEXT PRIMARY KEY, password_hash TEXT NOT NULL, password_salt TEXT NOT NULL);
    CREATE TABLE auth_legacy_credentials (user_id TEXT PRIMARY KEY, legacy_hash TEXT NOT NULL, legacy_salt TEXT NOT NULL);
    CREATE TABLE auth_sessions (token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL);
    CREATE TABLE auth_login_throttle (login_hash TEXT PRIMARY KEY, failures INTEGER NOT NULL);
    CREATE TABLE auth_google_links (user_id TEXT PRIMARY KEY, sub TEXT NOT NULL);
    CREATE TABLE auth_google_challenges (challenge_hash TEXT PRIMARY KEY, nonce TEXT NOT NULL);
    CREATE TABLE auth_google_sessions (token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL);
  `);

  const shopId = '14b0d3af-fa43-4018-8882-62b7efa90276';
  sqlite.prepare('INSERT INTO shop_identity VALUES (1, ?)').run(shopId);
  sqlite.prepare('INSERT INTO owner_staff_users VALUES (?, ?)').run('USR-1', 'a'.repeat(64));
  sqlite.prepare('INSERT INTO owner_staff_activation_tickets VALUES (?, ?)').run('b'.repeat(64), 'USR-1');
  sqlite.prepare('INSERT INTO shop_support_product_permits VALUES (?, ?)').run('PRM-1', 'c'.repeat(64));
  sqlite.prepare('INSERT INTO auth_users VALUES (?, ?, ?)').run('U1', 'd'.repeat(64), 'e'.repeat(48));
  sqlite.prepare('INSERT INTO auth_legacy_credentials VALUES (?, ?, ?)').run('U1', 'f'.repeat(64), 'salt');
  sqlite.prepare('INSERT INTO auth_sessions VALUES (?, ?)').run('1'.repeat(64), 'U1');
  sqlite.prepare('INSERT INTO auth_login_throttle VALUES (?, ?)').run('2'.repeat(64), 3);
  sqlite.prepare('INSERT INTO auth_google_links VALUES (?, ?)').run('U1', 'sub-1');
  sqlite.prepare('INSERT INTO auth_google_challenges VALUES (?, ?)').run('3'.repeat(64), 'nonce');
  sqlite.prepare('INSERT INTO auth_google_sessions VALUES (?, ?)').run('4'.repeat(64), 'U1');

  const snapshot = await exportShopD1Snapshot(createRealD1Adapter(sqlite), {
    shopId,
    nowMs: Date.UTC(2026, 11, 19, 12, 0, 0),
  });

  for (const sensitiveTable of [
    'owner_staff_users',
    'owner_staff_activation_tickets',
    'shop_support_product_permits',
    'auth_users',
    'auth_legacy_credentials',
    'auth_sessions',
    'auth_login_throttle',
    'auth_google_links',
    'auth_google_challenges',
    'auth_google_sessions',
  ]) {
    assert.equal(EXCLUDED_BACKUP_TABLES.has(sensitiveTable), true, `${sensitiveTable} must be in EXCLUDED_BACKUP_TABLES`);
    assert.equal(Object.hasOwn(snapshot.tables, sensitiveTable), false, `${sensitiveTable} must NEVER be exported`);
  }
  assert.equal(Object.hasOwn(snapshot.tables, 'shop_identity'), true);
});

test('M12-SEC-02 RED/GREEN: R2 verify checks internal per-table checksums, enforces utcDate consistency, caps gzip decompression, and rejects unknown route fields', async () => {
  const shopId = '14b0d3af-fa43-4018-8882-62b7efa90276';
  const snapId = buildSnapshotId(Date.UTC(2026, 11, 19, 12, 0, 0), new Uint8Array([1, 2, 3, 4]));

  // 1. buildShopR2Keys rejects mismatched utcDate vs snapshotId embedded UTC date
  assert.throws(
    () => buildShopR2Keys(shopId, { snapshotId: snapId, utcDate: '2026-12-18' }),
    /UTC date mismatch/i,
  );

  // 2. Forged inner table checksum inside an otherwise validly encrypted envelope MUST fail readEncryptedShopSnapshotFromR2(decrypt: true)
  const r2 = createPaginatedMockR2Bucket(10);
  const forgedPayload = {
    format: 'hisabiq-d1-snapshot-v1',
    formatVersion: 1,
    shopId,
    snapshotId: snapId,
    createdAtMs: Date.UTC(2026, 11, 19, 12, 0, 0),
    utcDate: '2026-12-19',
    exportedBy: 'owner',
    tableCount: 1,
    totalRows: 1,
    tableChecksums: { settings: { rowCount: 1, sha256: '0'.repeat(64) } },
    tables: {
      settings: {
        ddl: 'CREATE TABLE settings(key TEXT PRIMARY KEY, value TEXT)',
        rowCount: 1,
        sha256: '0'.repeat(64),
        rows: [{ key: 'shop_name', value: 'Tampered Row' }],
      },
    },
  };
  await writeEncryptedShopSnapshotToR2(r2, {
    masterKey: MASTER_KEY,
    shopId,
    snapshotPayload: forgedPayload,
    nowMs: Date.UTC(2026, 11, 19, 12, 0, 0),
  });

  await assert.rejects(
    readEncryptedShopSnapshotFromR2(r2, {
      shopId,
      snapshotId: snapId,
      masterKey: MASTER_KEY,
      decrypt: true,
    }),
    /checksum mismatch/i,
  );

  // 3. Bounded gzip decompression cap rejects payloads exceeding maxDecompressedBytes
  const bigEnvelope = await encryptSnapshotEnvelope(forgedPayload, {
    masterKey: MASTER_KEY,
    shopId,
    snapshotId: snapId,
  });
  await assert.rejects(
    decryptSnapshotEnvelope(bigEnvelope.bytes, {
      masterKey: MASTER_KEY,
      shopId,
      snapshotId: snapId,
      maxDecompressedBytes: 64,
    }),
    /decompressed size limit/i,
  );

  // 4. HTTP routes reject unknown fields on /verify and /download and non-string/oversized note on /snapshot
  const app = new Hono();
  registerOwnerR2BackupRoutes(app, {
    protectLogin: async (_c, next) => next(),
    limitBody: async (_c, next) => next(),
    currentOwnerContext: async () => ({
      token: 'tok',
      isStaff: false,
      ownerSubject: 'owner',
      scope: { shopId, shopDb: { prepare() { throw new Error('unused'); } } },
    }),
  });
  const env = {
    OWNER_R2_BACKUP_ENABLED: 'true',
    OWNER_WRITE_GRANTS_ENABLED: 'true',
    HISABIQ_SYNC_R2: r2,
    R2_BACKUP_MASTER_KEY: MASTER_KEY,
  };

  const badVerifyField = await app.request('https://erp.test/api/owner/backup/r2/verify', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ snapshotId: 'latest', shopId: 'other-shop' }),
  }, env);
  assert.equal(badVerifyField.status, 400);

  const badDownloadField = await app.request('https://erp.test/api/owner/backup/r2/download', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ snapshotId: 'latest', extra: true }),
  }, env);
  assert.equal(badDownloadField.status, 400);

  const badNoteType = await app.request('https://erp.test/api/owner/backup/r2/snapshot', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ note: { nested: 'bad' } }),
  }, env);
  assert.equal(badNoteType.status, 400);
});

test('M12-OPS-01 RED/GREEN: R2 retention pruning paginates with truncated/cursor and deletes expired orphaned snapshots missing from manifest.json', async () => {
  const shopId = '14b0d3af-fa43-4018-8882-62b7efa90276';
  const r2 = createPaginatedMockR2Bucket(2); // force multi-page truncated=true listing

  // Seed 4 old orphaned daily objects NOT listed in manifest.json (> 30 days old)
  const orphanIds = [
    buildSnapshotId(Date.UTC(2026, 9, 1, 21, 0, 0), new Uint8Array([0x01, 0x01, 0x01, 0x01])),
    buildSnapshotId(Date.UTC(2026, 9, 2, 21, 0, 0), new Uint8Array([0x02, 0x02, 0x02, 0x02])),
    buildSnapshotId(Date.UTC(2026, 9, 3, 21, 0, 0), new Uint8Array([0x03, 0x03, 0x03, 0x03])),
    buildSnapshotId(Date.UTC(2026, 9, 4, 21, 0, 0), new Uint8Array([0x04, 0x04, 0x04, 0x04])),
  ];
  for (const id of orphanIds) {
    const k = buildShopR2Keys(shopId, { snapshotId: id });
    await r2.put(k.dailyKey, new Uint8Array([1, 2, 3]));
  }

  // Seed 1 recent snapshot inside manifest.json
  const recentMs = Date.UTC(2026, 11, 18, 21, 0, 0);
  const recentId = buildSnapshotId(recentMs, new Uint8Array([0xaa, 0xbb, 0xcc, 0xdd]));
  const recentKeys = buildShopR2Keys(shopId, { snapshotId: recentId });
  await r2.put(recentKeys.dailyKey, new Uint8Array([4, 5, 6]));
  await r2.put(recentKeys.latestKey, new Uint8Array([4, 5, 6]));
  await r2.put(recentKeys.manifestKey, JSON.stringify({
    format: 'hisabiq-r2-manifest-v1',
    shopId,
    latestSnapshotId: recentId,
    latestKey: recentKeys.dailyKey,
    latestSha256: 'a'.repeat(64),
    updatedAtMs: recentMs,
    snapshots: [{ snapshotId: recentId, key: recentKeys.dailyKey, createdAtMs: recentMs }],
  }));

  const pruneRes = await pruneExpiredDailySnapshotsFromR2(r2, {
    shopId,
    nowMs: Date.UTC(2026, 11, 19, 21, 0, 0),
    retentionDays: 30,
  });

  assert.equal(pruneRes.prunedCount, 4, 'All 4 expired orphaned R2 objects across paginated list() must be pruned');
  for (const id of orphanIds) {
    const k = buildShopR2Keys(shopId, { snapshotId: id });
    assert.equal(r2._store.has(k.dailyKey), false, `Orphaned expired key ${k.dailyKey} must be deleted`);
  }
  assert.equal(r2._store.has(recentKeys.dailyKey), true);
  assert.equal(r2._store.has(recentKeys.latestKey), true);
  assert.equal(r2._store.has(recentKeys.manifestKey), true);
});

test('M12-SEC-03 RED/GREEN: local SQLite restore refuses CREATE TEMP TABLE, CREATE VIRTUAL TABLE, and CREATE TABLE AS SELECT', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'hisabiq-m12-ddl-sec-'));
  t.after(() => rm(dir, { recursive: true, force: true }));

  for (const badDdl of [
    'CREATE TEMP TABLE evil (id INTEGER)',
    'CREATE TEMPORARY TABLE evil (id INTEGER)',
    'CREATE VIRTUAL TABLE evil USING fts5(content)',
    'CREATE TABLE evil AS SELECT 1 AS id',
  ]) {
    const outPath = join(dir, `bad-${Math.random().toString(16).slice(2)}.sqlite`);
    await assert.rejects(
      restoreSnapshotToLocalSqlite({
        tables: {
          evil: { ddl: badDdl, rowCount: 0, sha256: '0'.repeat(64), rows: [] },
        },
      }, outPath),
      /Refusing/i,
      `Must reject unsafe DDL: ${badDdl}`,
    );
    await assert.rejects(stat(outPath), { code: 'ENOENT' });
  }
});

test('M12-SEC-04 RED/GREEN: OPFS-SAHPool sets preserveOnInitFailure=true, calls pauseVfs on close, unlinks on wipeShopData, and purges OPFS on logout even when no Worker was spawned', async (t) => {
  const shopId = '14b0d3af-fa43-4018-8882-62b7efa90276';
  let capturedInstallOpts = null;
  let pausedCount = 0;
  let unlinkedPaths = [];
  const memDbs = new Map();
  t.after(() => {
    for (const d of memDbs.values()) { try { d.close(); } catch { /* ignore */ } }
  });

  class MockDb {
    constructor(filename) {
      this.filename = filename;
      this.closed = false;
      this._changes = 0;
      if (!memDbs.has(filename)) memDbs.set(filename, new DatabaseSync(':memory:'));
      this._sqlite = memDbs.get(filename);
    }
    exec(sqlOrOpts) {
      if (this.closed) throw new Error('closed');
      if (typeof sqlOrOpts === 'string') { this._sqlite.exec(sqlOrOpts); return; }
      const { sql, bind, returnValue } = sqlOrOpts;
      const params = Array.isArray(bind) ? bind : [];
      if (returnValue === 'resultRows') return this._sqlite.prepare(sql).all(...params);
      if (params.length > 0) {
        this._changes = Number(this._sqlite.prepare(sql).run(...params)?.changes ?? 0);
        return;
      }
      this._sqlite.exec(sql);
    }
    changes() { return this._changes; }
    close() { this.closed = true; }
  }

  const sqlite3InitModule = async () => ({
    async installOpfsSAHPoolVfs(opts) {
      capturedInstallOpts = opts;
      return {
        OpfsSAHPoolDb: MockDb,
        unlink(path) {
          unlinkedPaths.push(path);
          return true;
        },
        pauseVfs() {
          pausedCount += 1;
          return this;
        },
      };
    },
  });

  // 1. Driver passes preserveOnInitFailure: true and pauses VFS on close()
  const driver = await createOpfsSahPoolDriver({ shopId, sqlite3InitModule });
  assert.equal(capturedInstallOpts?.preserveOnInitFailure, true, 'Must set preserveOnInitFailure: true for multi-tab safety');
  driver.close();
  assert.equal(pausedCount, 1, 'close() must call pauseVfs() to release OPFS sync access handles');

  // 2. Worker runtime calls driver.unlink() on wipeShopData so OPFS file & B-tree pages are physically removed
  const handler = createLocalSqliteWorkerHandler({
    openDriver: ({ shopId: target }) => createOpfsSahPoolDriver({ shopId: target, sqlite3InitModule }),
  });
  const replies = [];
  await handler.handleMessage(
    { id: '1', schemaVersion: 1, shopId, method: 'init', params: {} },
    (r) => replies.push(r),
  );
  await handler.handleMessage(
    { id: '2', schemaVersion: 1, shopId, method: 'wipeShopData', params: {} },
    (r) => replies.push(r),
  );
  assert.equal(replies[1]?.ok, true);
  assert.ok(
    unlinkedPaths.includes(`/hisabiq-shop-${shopId}.sqlite3`),
    'Worker wipeShopData must unlink the physical OPFS SQLite file',
  );
  handler.dispose();

  // 3. Coordinator wipeOnLogout() and setEnabled(false) purge OPFS directory even when activeClient is null (post-reload logout)
  const storageMap = new Map();
  const storage = {
    getItem: (k) => (storageMap.has(k) ? storageMap.get(k) : null),
    setItem: (k, v) => { storageMap.set(k, String(v)); },
    removeItem: (k) => { storageMap.delete(k); },
  };
  let purgeCalls = 0;
  const coordinator = createLocalSqliteShadowCoordinator({
    storage,
    purgeOpfsStorage: async () => {
      purgeCalls += 1;
    },
  });

  // Never mirrored (activeClient === null) -> logout MUST still purge OPFS!
  await coordinator.wipeOnLogout();
  assert.equal(purgeCalls, 1, 'wipeOnLogout() must purge OPFS even when no Worker was spawned in this tab');

  // Enabling then disabling must also purge OPFS so stale shop data never stays on disk
  coordinator.setEnabled(true);
  coordinator.setEnabled(false);
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(purgeCalls, 2, 'setEnabled(false) must trigger OPFS purge');
});
