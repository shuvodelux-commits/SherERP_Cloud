import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import {
  buildShopR2Keys,
  readEncryptedShopSnapshotFromR2,
  readShopManifestFromR2,
} from '../src/backup/r2-encrypted-backup.ts';
import {
  DEFAULT_R2_BACKUP_CRON,
  DEFAULT_R2_BACKUP_RETENTION_DAYS,
  discoverBoundBackupShops,
  pruneExpiredDailySnapshotsFromR2,
  resolveBackupRetentionDays,
  runScheduledDailyR2Backups,
} from '../src/backup/r2-scheduled-backup.ts';
import multiShopWorker from '../src/m03-owner-multi-shop-worker.js';
import ownerRedemptionWorker from '../src/m03-owner-redemption-worker.js';
import { createRealD1Adapter } from './fixtures/m03-owner-real-sqlite-harness.mjs';

const MASTER_KEY = 'scheduled-backup-test-master-key-0123456789abcdef0123456789abcdef';

function createMockR2Bucket() {
  const store = new Map();
  return {
    _store: store,
    async put(key, value, options = {}) {
      let bytes;
      if (value instanceof Uint8Array) bytes = new Uint8Array(value);
      else if (value instanceof ArrayBuffer) bytes = new Uint8Array(value);
      else if (typeof value === 'string') bytes = new TextEncoder().encode(value);
      else throw new TypeError('Unsupported mock R2 value');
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
    async delete(key) {
      store.delete(key);
    },
    async list({ prefix = '' } = {}) {
      const objects = [];
      for (const [k, v] of store.entries()) {
        if (k.startsWith(prefix)) {
          objects.push({ key: k, size: v.bytes.length, customMetadata: v.customMetadata });
        }
      }
      return { objects, truncated: false };
    },
  };
}

function createShopSqlite({ shopId, databaseId, databaseMarker, shopName }) {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(`
    CREATE TABLE shop_identity (
      singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
      shop_id TEXT NOT NULL,
      database_id TEXT NOT NULL,
      database_marker TEXT NOT NULL
    ) STRICT;
    CREATE TABLE settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    ) STRICT;
  `);
  sqlite.prepare(
    'INSERT INTO shop_identity(singleton, shop_id, database_id, database_marker) VALUES (1, ?, ?, ?)',
  ).run(shopId, databaseId, databaseMarker);
  sqlite.prepare('INSERT INTO settings(key, value) VALUES (?, ?)').run('shop_name', shopName);
  return { sqlite, d1: createRealD1Adapter(sqlite) };
}

function createControlSqlite(bindings) {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(`
    CREATE TABLE platform_shop_bindings (
      shop_id TEXT PRIMARY KEY,
      database_id TEXT NOT NULL,
      database_marker TEXT NOT NULL,
      verified_at_ms INTEGER NOT NULL
    ) STRICT;
    CREATE TABLE platform_shop_provisioning (
      shop_id TEXT PRIMARY KEY,
      binding_key TEXT
    ) STRICT;
  `);
  for (const b of bindings) {
    sqlite.prepare(
      'INSERT INTO platform_shop_bindings(shop_id, database_id, database_marker, verified_at_ms) VALUES (?, ?, ?, ?)',
    ).run(b.shopId, b.databaseId, b.databaseMarker, b.verifiedAtMs);
    if (b.bindingKey) {
      sqlite.prepare(
        'INSERT INTO platform_shop_provisioning(shop_id, binding_key) VALUES (?, ?)',
      ).run(b.shopId, b.bindingKey);
    }
  }
  return { sqlite, d1: createRealD1Adapter(sqlite) };
}

test('M12 Step 2: resolveBackupRetentionDays clamps bounds and defaults safely', () => {
  assert.equal(resolveBackupRetentionDays(undefined), DEFAULT_R2_BACKUP_RETENTION_DAYS);
  assert.equal(resolveBackupRetentionDays(''), 30);
  assert.equal(resolveBackupRetentionDays('45'), 45);
  assert.equal(resolveBackupRetentionDays(2), 7);
  assert.equal(resolveBackupRetentionDays(999), 365);
  assert.equal(resolveBackupRetentionDays('invalid'), 30);
  assert.equal(DEFAULT_R2_BACKUP_CRON, '0 21 * * *');
});

test('M12 Step 2: runScheduledDailyR2Backups fails closed and no-ops when flag, bucket, or master key is missing', async () => {
  const r2 = createMockR2Bucket();

  const offRes = await runScheduledDailyR2Backups({}, { nowMs: Date.UTC(2026, 11, 19, 21, 0, 0) });
  assert.equal(offRes.status, 'skipped');
  assert.equal(offRes.reason, 'flag-disabled');

  const noBucketRes = await runScheduledDailyR2Backups({
    OWNER_R2_BACKUP_ENABLED: 'true',
    OWNER_WRITE_GRANTS_ENABLED: 'true',
    R2_BACKUP_MASTER_KEY: MASTER_KEY,
  });
  assert.equal(noBucketRes.status, 'skipped');
  assert.equal(noBucketRes.reason, 'bucket-unbound');

  const noKeyRes = await runScheduledDailyR2Backups({
    OWNER_R2_BACKUP_ENABLED: 'true',
    OWNER_WRITE_GRANTS_ENABLED: 'true',
    HISABIQ_SYNC_R2: r2,
  });
  assert.equal(noKeyRes.status, 'skipped');
  assert.equal(noKeyRes.reason, 'master-key-missing');
  assert.equal(r2._store.size, 0);
});

test('M12 Step 2: multi-shop discovery verifies shop_identity, backs up all valid shops idempotently, and isolates failures', async (t) => {
  const pilotId = {
    shopId: '11111111-1111-4111-8111-111111111111',
    databaseId: '22222222-2222-4222-8222-222222222221',
    databaseMarker: '33333333-3333-4333-8333-333333333331',
  };
  const pool1Id = {
    shopId: '11111111-1111-4111-8111-111111111112',
    databaseId: '22222222-2222-4222-8222-222222222222',
    databaseMarker: '33333333-3333-4333-8333-333333333332',
  };
  const mismatchedPool2Id = {
    shopId: '11111111-1111-4111-8111-111111111113',
    databaseId: '22222222-2222-4222-8222-222222222223',
    databaseMarker: '33333333-3333-4333-8333-333333333333',
  };

  const pilotShop = createShopSqlite({ ...pilotId, shopName: 'Shermohammad Sanitary' });
  const pool1Shop = createShopSqlite({ ...pool1Id, shopName: 'Nobabi Sweets' });
  // Pool 2 physical identity does NOT match Control D1 -> must be skipped fail-closed
  const badPool2Shop = createShopSqlite({
    shopId: '99999999-9999-4999-8999-999999999999',
    databaseId: mismatchedPool2Id.databaseId,
    databaseMarker: mismatchedPool2Id.databaseMarker,
    shopName: 'Wrong Tenant',
  });
  const control = createControlSqlite([
    { ...pilotId, bindingKey: null, verifiedAtMs: 1000 },
    { ...pool1Id, bindingKey: 'SHOP_POOL_01', verifiedAtMs: 2000 },
    { ...mismatchedPool2Id, bindingKey: 'SHOP_POOL_02', verifiedAtMs: 3000 },
  ]);

  t.after(() => {
    pilotShop.sqlite.close();
    pool1Shop.sqlite.close();
    badPool2Shop.sqlite.close();
    control.sqlite.close();
  });

  const r2 = createMockR2Bucket();
  const env = {
    OWNER_R2_BACKUP_ENABLED: 'true',
    OWNER_WRITE_GRANTS_ENABLED: 'true',
    R2_BACKUP_MASTER_KEY: MASTER_KEY,
    HISABIQ_SYNC_R2: r2,
    CONTROL_DB: control.d1,
    PLATFORM_PILOT_DB: pilotShop.d1,
    PLATFORM_PILOT_SHOP_ID: pilotId.shopId,
    PLATFORM_PILOT_D1_ID: pilotId.databaseId,
    PLATFORM_PILOT_MARKER: pilotId.databaseMarker,
    SHOP_POOL_01: pool1Shop.d1,
    SHOP_POOL_02: badPool2Shop.d1,
  };

  const discovered = await discoverBoundBackupShops(env);
  assert.deepEqual(discovered.map((s) => s.shopId), [pilotId.shopId, pool1Id.shopId]);

  const runTime = Date.UTC(2026, 11, 19, 21, 0, 0);
  const firstRun = await runScheduledDailyR2Backups(env, { nowMs: runTime });
  assert.equal(firstRun.status, 'completed');
  assert.equal(firstRun.utcDate, '2026-12-19');
  assert.equal(firstRun.totalShops, 2);
  assert.equal(firstRun.backedUpCount, 2);
  assert.equal(firstRun.skippedCount, 0);
  assert.equal(firstRun.failedCount, 0);

  // Verify both encrypted snapshots decrypt cleanly with exact shop isolation
  const decPilot = await readEncryptedShopSnapshotFromR2(r2, {
    shopId: pilotId.shopId,
    snapshotId: 'latest',
    masterKey: MASTER_KEY,
    decrypt: true,
  });
  const decPool1 = await readEncryptedShopSnapshotFromR2(r2, {
    shopId: pool1Id.shopId,
    snapshotId: 'latest',
    masterKey: MASTER_KEY,
    decrypt: true,
  });
  assert.equal(decPilot.payload.exportedBy, 'scheduled-daily-cron');
  assert.equal(decPilot.payload.tables.settings.rows[0].value, 'Shermohammad Sanitary');
  assert.equal(decPool1.payload.tables.settings.rows[0].value, 'Nobabi Sweets');

  // Same-day cron retry is idempotent (skips creating duplicate snapshots)
  const retryRun = await runScheduledDailyR2Backups(env, { nowMs: runTime + 15 * 60_000 });
  assert.equal(retryRun.status, 'completed');
  assert.equal(retryRun.backedUpCount, 0);
  assert.equal(retryRun.skippedCount, 2);
  assert.equal(retryRun.results.every((r) => r.status === 'already-backed-up'), true);

  // Fault isolation: if one shop throws during export, the other shop still succeeds on the next day
  const brokenPool1D1 = {
    prepare(sql) {
      if (sql.includes('shop_identity')) return pool1Shop.d1.prepare(sql);
      return {
        bind() { return { async all() { throw new Error('Simulated D1 outage'); } }; },
        async all() { throw new Error('Simulated D1 outage'); },
      };
    },
  };
  const day2 = Date.UTC(2026, 11, 20, 21, 0, 0);
  const partialRun = await runScheduledDailyR2Backups(
    { ...env, SHOP_POOL_01: brokenPool1D1 },
    { nowMs: day2 },
  );
  assert.equal(partialRun.status, 'completed');
  assert.equal(partialRun.backedUpCount, 1);
  assert.equal(partialRun.failedCount, 1);
  assert.equal(partialRun.results.find((r) => r.shopId === pilotId.shopId)?.status, 'backed-up');
  assert.equal(partialRun.results.find((r) => r.shopId === pool1Id.shopId)?.status, 'failed');
});

test('M12 Step 2: retention pruning deletes only expired daily archives and NEVER deletes latestSnapshotId, latest.json.gz.enc, or manifest.json', async (t) => {
  const shopId = '11111111-1111-4111-8111-111111111199';
  const dbId = '22222222-2222-4222-8222-222222222299';
  const marker = '33333333-3333-4333-8333-333333333399';
  const shop = createShopSqlite({ shopId, databaseId: dbId, databaseMarker: marker, shopName: 'Retention Test Shop' });
  t.after(() => shop.sqlite.close());

  const r2 = createMockR2Bucket();
  const env = {
    OWNER_R2_BACKUP_ENABLED: 'true',
    OWNER_WRITE_GRANTS_ENABLED: 'true',
    OWNER_R2_BACKUP_RETENTION_DAYS: '30',
    R2_BACKUP_MASTER_KEY: MASTER_KEY,
    HISABIQ_SYNC_R2: r2,
    PLATFORM_PILOT_DB: shop.d1,
    PLATFORM_PILOT_SHOP_ID: shopId,
    PLATFORM_PILOT_D1_ID: dbId,
    PLATFORM_PILOT_MARKER: marker,
  };

  // Day 1 (45 days before Dec 19 -> Nov 4)
  const dayOld = Date.UTC(2026, 10, 4, 21, 0, 0);
  const runOld = await runScheduledDailyR2Backups(env, { nowMs: dayOld });
  const oldSnapId = runOld.results[0].snapshotId;
  const oldKeys = buildShopR2Keys(shopId, { snapshotId: oldSnapId });

  // Even if 60 days pass with NO newer backup, pruning must NEVER delete the only (latest) snapshot
  const safePrune = await pruneExpiredDailySnapshotsFromR2(r2, {
    shopId,
    nowMs: Date.UTC(2027, 0, 10, 21, 0, 0),
    retentionDays: 30,
  });
  assert.equal(safePrune.prunedCount, 0);
  assert.ok(r2._store.has(oldKeys.dailyKey), 'latestSnapshotId daily file must be protected');
  assert.ok(r2._store.has(oldKeys.latestKey), 'latest.json.gz.enc must be protected');
  assert.ok(r2._store.has(oldKeys.manifestKey), 'manifest.json must be protected');

  // Day 2 (5 days before Dec 19 -> Dec 14)
  const dayRecent = Date.UTC(2026, 11, 14, 21, 0, 0);
  const runRecent = await runScheduledDailyR2Backups(env, { nowMs: dayRecent });
  const recentSnapId = runRecent.results[0].snapshotId;
  assert.equal(runRecent.prunedCount, 1);

  // Old snapshot was deleted; recent snapshot, latest.json.gz.enc, and manifest.json remain
  const recentKeys = buildShopR2Keys(shopId, { snapshotId: recentSnapId });
  assert.equal(r2._store.has(oldKeys.dailyKey), false, 'Expired daily snapshot should be deleted from R2');
  assert.equal(r2._store.has(recentKeys.dailyKey), true, 'Recent snapshot must be preserved');
  assert.equal(r2._store.has(recentKeys.latestKey), true, 'latest.json.gz.enc must be preserved');
  assert.equal(r2._store.has(recentKeys.manifestKey), true, 'manifest.json must be preserved');

  const manifest = await readShopManifestFromR2(r2, { shopId });
  assert.equal(manifest.latestSnapshotId, recentSnapId);
  assert.deepEqual(manifest.snapshots.map((s) => s.snapshotId), [recentSnapId]);
});

test('M12 Step 2: Owner multi-shop and single-shop Workers expose scheduled() handler while preview/demo stay trigger-free', async (t) => {
  const shopId = '11111111-1111-4111-8111-111111111188';
  const dbId = '22222222-2222-4222-8222-222222222288';
  const marker = '33333333-3333-4333-8333-333333333388';
  const shop = createShopSqlite({ shopId, databaseId: dbId, databaseMarker: marker, shopName: 'Cron Worker Shop' });
  t.after(() => shop.sqlite.close());

  const r2 = createMockR2Bucket();
  const env = {
    OWNER_R2_BACKUP_ENABLED: 'true',
    OWNER_WRITE_GRANTS_ENABLED: 'true',
    R2_BACKUP_MASTER_KEY: MASTER_KEY,
    HISABIQ_SYNC_R2: r2,
    PLATFORM_PILOT_DB: shop.d1,
    PLATFORM_PILOT_SHOP_ID: shopId,
    PLATFORM_PILOT_D1_ID: dbId,
    PLATFORM_PILOT_MARKER: marker,
  };

  assert.equal(typeof multiShopWorker.scheduled, 'function');
  assert.equal(typeof ownerRedemptionWorker.scheduled, 'function');

  const waited = [];
  const ctx = { waitUntil(promise) { waited.push(promise); } };
  const result = await multiShopWorker.scheduled(
    { scheduledTime: Date.UTC(2026, 11, 19, 21, 0, 0), cron: DEFAULT_R2_BACKUP_CRON },
    env,
    ctx,
  );
  assert.equal(waited.length, 1);
  assert.equal(result.status, 'completed');
  assert.equal(result.backedUpCount, 1);

  // Single-shop Worker scheduled() is also idempotent on the same day
  const singleRes = await ownerRedemptionWorker.scheduled(
    { scheduledTime: Date.UTC(2026, 11, 19, 21, 5, 0), cron: DEFAULT_R2_BACKUP_CRON },
    env,
    ctx,
  );
  assert.equal(singleRes.status, 'completed');
  assert.equal(singleRes.skippedCount, 1);

  const previewCfg = JSON.parse(readFileSync(new URL('../wrangler.preview.jsonc', import.meta.url), 'utf8'));
  const demoCfg = JSON.parse(readFileSync(new URL('../wrangler.demo.jsonc', import.meta.url), 'utf8'));
  assert.equal(previewCfg.triggers, undefined);
  assert.equal(demoCfg.triggers, undefined);
});
