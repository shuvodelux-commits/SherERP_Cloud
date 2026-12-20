import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { LOCAL_SQLITE_RPC_METHODS } from '../frontend/hisabiq-ui/src/integration/local-sqlite-protocol.ts';
import { createLocalSqliteAdapter } from '../frontend/hisabiq-ui/src/integration/local-sqlite-adapter.ts';
import { createLocalSqliteWorkerHandler } from '../frontend/hisabiq-ui/src/integration/local-sqlite-worker-runtime.ts';
import { createLocalSqliteWorkerClient } from '../frontend/hisabiq-ui/src/integration/local-sqlite-worker-client.ts';
import {
  DEFAULT_ID_MAPPING_MAX_AGE_MS,
  DEFAULT_MAX_RETAINED_ID_MAPPINGS,
  createLocalSqliteSyncCoordinator,
} from '../frontend/hisabiq-ui/src/integration/local-sqlite-sync-coordinator.ts';

const SHOP_ID = '14b0d3af-fa43-4018-8882-62b7efa90276';

function createNodeSqliteDriver(sqlite) {
  return {
    exec(sql) {
      sqlite.exec(sql);
    },
    run(sql, params = []) {
      const stmt = sqlite.prepare(sql);
      const res = stmt.run(...params);
      return { changes: Number(res?.changes ?? 0) };
    },
    all(sql, params = []) {
      const stmt = sqlite.prepare(sql);
      return stmt.all(...params);
    },
    get(sql, params = []) {
      const stmt = sqlite.prepare(sql);
      return stmt.get(...params) ?? null;
    },
    close() {
      sqlite.close();
    },
  };
}

function createMockWorkerTransport(handler) {
  const clientListeners = new Set();
  const errorListeners = new Set();
  let terminated = false;

  const workerSidePort = {
    postMessage(msg) {
      if (terminated) return;
      queueMicrotask(() => {
        if (terminated) return;
        for (const fn of clientListeners) {
          fn({ data: structuredClone(msg) });
        }
      });
    },
  };

  return {
    postMessage(msg) {
      if (terminated) throw new Error('Worker has been terminated');
      const cloned = structuredClone(msg);
      queueMicrotask(() => {
        if (terminated) return;
        void handler.handleMessage(cloned, (reply) => workerSidePort.postMessage(reply));
      });
    },
    addEventListener(type, fn) {
      if (type === 'message') clientListeners.add(fn);
      if (type === 'error') errorListeners.add(fn);
    },
    removeEventListener(type, fn) {
      if (type === 'message') clientListeners.delete(fn);
      if (type === 'error') errorListeners.delete(fn);
    },
    terminate() {
      terminated = true;
      clientListeners.clear();
      errorListeners.clear();
    },
  };
}

test('P4-T3 RED/GREEN: listLocalIdMappings defaults to newest-first (DESC) so >500 mappings always include latest entries, while explicit order="asc" stays supported', async (t) => {
  assert.ok(
    LOCAL_SQLITE_RPC_METHODS.includes('pruneLocalIdMappings'),
    'pruneLocalIdMappings must be allowlisted in LOCAL_SQLITE_RPC_METHODS',
  );
  assert.equal(DEFAULT_MAX_RETAINED_ID_MAPPINGS, 200);
  assert.equal(DEFAULT_ID_MAPPING_MAX_AGE_MS, 24 * 60 * 60 * 1000);

  const sqlite = new DatabaseSync(':memory:');
  const adapter = createLocalSqliteAdapter({
    shopId: SHOP_ID,
    driver: createNodeSqliteDriver(sqlite),
  });
  t.after(() => adapter.close());
  await adapter.init();

  // Seed 520 historical mappings (oldest 1..520) directly into m12_local_id_map
  const baseMs = 1797700000000;
  sqlite.exec('BEGIN IMMEDIATE');
  const insert = sqlite.prepare(
    `INSERT INTO m12_local_id_map (local_id, entity_type, server_id, operation_id, mapped_at_ms)
     VALUES (?, 'party', ?, ?, ?)`,
  );
  for (let i = 1; i <= 520; i += 1) {
    const padded = String(i).padStart(4, '0');
    insert.run(`TMP-PTY-${padded}`, `PTY-${padded}`, `op-${padded}`, baseMs + i * 1000);
  }
  sqlite.exec('COMMIT');

  // Default (DESC) returns newest 500 -> includes TMP-PTY-0520 first and drops 0001..0020
  const newest = await adapter.listLocalIdMappings({ limit: 500 });
  assert.equal(newest.length, 500);
  assert.equal(newest[0].localId, 'TMP-PTY-0520');
  assert.equal(newest[499].localId, 'TMP-PTY-0021');
  assert.equal(newest.some((m) => m.localId === 'TMP-PTY-0001'), false);

  // Explicit ASC returns oldest first
  const oldest = await adapter.listLocalIdMappings({ limit: 5, order: 'asc' });
  assert.deepEqual(
    oldest.map((m) => m.localId),
    ['TMP-PTY-0001', 'TMP-PTY-0002', 'TMP-PTY-0003', 'TMP-PTY-0004', 'TMP-PTY-0005'],
  );
});

test('P4-T3 RED/GREEN: pruneLocalIdMappings over Dedicated Worker RPC skips when outbox is non-empty, prunes stale/excess rows when outbox is empty, and fails closed on invalid bounds', async (t) => {
  const sqlite = new DatabaseSync(':memory:');
  const handler = createLocalSqliteWorkerHandler({
    openDriver: () => createNodeSqliteDriver(sqlite),
  });
  t.after(() => handler.dispose());

  const client = createLocalSqliteWorkerClient({
    shopId: SHOP_ID,
    workerFactory: () => createMockWorkerTransport(handler),
    capabilityProbe: {
      hasWorker: true,
      hasStorageGetDirectory: true,
      hasWebAssembly: true,
      crossOriginIsolated: false,
      isSecureContext: true,
    },
    timeoutMs: 3000,
  });
  t.after(() => client.close());
  await client.init();

  // Seed 6 mappings across timestamps 1000..6000
  const insert = sqlite.prepare(
    `INSERT INTO m12_local_id_map (local_id, entity_type, server_id, operation_id, mapped_at_ms)
     VALUES (?, 'party', ?, ?, ?)`,
  );
  for (let i = 1; i <= 6; i += 1) {
    insert.run(`TMP-PTY-0${i}`, `PTY-0${i}`, `op-0${i}`, i * 1000);
  }

  // Invalid bounds fail closed
  await assert.rejects(() => client.pruneLocalIdMappings({ maxEntries: -1 }), /Invalid maxEntries/i);
  await assert.rejects(() => client.pruneLocalIdMappings({ olderThanMs: -5 }), /Invalid olderThanMs/i);

  // Enqueue a pending outbox row -> prune MUST skip when requireEmptyOutbox is true (default)
  const pendingOpId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  await client.enqueueOutboxWrite({
    operationId: pendingOpId,
    endpoint: '/api/owner/v2/sales',
    payload: { customerId: 'TMP-PTY-06', total: 1000 },
    createdAtMs: 7000,
  });

  const skippedRes = await client.pruneLocalIdMappings({ maxEntries: 2, olderThanMs: 4000 });
  assert.equal(skippedRes.skippedBecauseOutboxNotEmpty, true);
  assert.equal(skippedRes.prunedCount, 0);
  assert.equal(skippedRes.remainingCount, 6);

  // Clear pending outbox row -> prune removes olderThanMs (< 3000 => 01, 02) AND trims beyond maxEntries (2 => keeps 06, 05)
  await client.markOutboxResult({ operationId: pendingOpId, status: 'synced', updatedAtMs: 8000 });
  const prunedRes = await client.pruneLocalIdMappings({ maxEntries: 2, olderThanMs: 3000 });
  assert.equal(prunedRes.skippedBecauseOutboxNotEmpty, false);
  assert.equal(prunedRes.prunedCount, 4);
  assert.equal(prunedRes.remainingCount, 2);

  const kept = await client.listLocalIdMappings();
  assert.deepEqual(
    kept.map((m) => m.localId),
    ['TMP-PTY-06', 'TMP-PTY-05'],
  );

  // maxEntries: 0 clears all settled mappings when outbox is empty
  const clearAll = await client.pruneLocalIdMappings({ maxEntries: 0 });
  assert.equal(clearAll.prunedCount, 2);
  assert.equal(clearAll.remainingCount, 0);
});

test('P4-T3 RED/GREEN: sync coordinator loads newest mappings past 500-row cap for child remapping and auto-prunes settled id-map only after outbox drains', async (t) => {
  const sqlite = new DatabaseSync(':memory:');
  const adapter = createLocalSqliteAdapter({
    shopId: SHOP_ID,
    driver: createNodeSqliteDriver(sqlite),
  });
  t.after(() => adapter.close());
  await adapter.init();

  const nowMs = 1797800000000;
  // Seed 510 historical mappings (all older than 48h except 505..510 which are recent)
  sqlite.exec('BEGIN IMMEDIATE');
  const insert = sqlite.prepare(
    `INSERT INTO m12_local_id_map (local_id, entity_type, server_id, operation_id, mapped_at_ms)
     VALUES (?, 'party', ?, ?, ?)`,
  );
  for (let i = 1; i <= 510; i += 1) {
    const padded = String(i).padStart(4, '0');
    const mappedAt = i <= 504
      ? nowMs - 48 * 60 * 60 * 1000 + i * 1000
      : nowMs - 60_000 + i * 100;
    insert.run(`TMP-PTY-${padded}`, `PTY-${padded}`, `op-${padded}`, mappedAt);
  }
  sqlite.exec('COMMIT');

  let failSecondSale = true;
  const dispatched = [];
  const coordinator = createLocalSqliteSyncCoordinator({
    adapter,
    isOnline: () => true,
    maxRetainedIdMappings: 10,
    idMappingMaxAgeMs: 24 * 60 * 60 * 1000,
    now: () => nowMs,
    fetchImpl: async (url, init) => {
      const body = JSON.parse(String(init?.body || '{}'));
      dispatched.push({ url: String(url), body });
      if (body.note === 'conflict-sale' && failSecondSale) {
        return new Response(JSON.stringify({ message: 'Stock conflict' }), {
          status: 409,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ success: true, invoiceId: 'INV-2026-0510' }), {
        status: 201,
        headers: { 'Content-Type': 'application/json' },
      });
    },
  });

  // Queue two sales referencing TMP-PTY-0510 (which is beyond row #500 in ASC order!)
  const sale1 = await coordinator.enqueueWrite({
    endpoint: '/api/owner/v2/sales',
    payload: { customerId: 'TMP-PTY-0510', total: 2100, note: 'ok-sale' },
    createdAtMs: nowMs + 1,
  });
  const sale2 = await coordinator.enqueueWrite({
    endpoint: '/api/owner/v2/sales',
    payload: { customerId: 'TMP-PTY-0510', total: 1100, note: 'conflict-sale' },
    createdAtMs: nowMs + 2,
  });

  // 1. First sync: sale1 remaps TMP-PTY-0510 -> PTY-0510 and succeeds; sale2 hits 409 conflict.
  // Because outbox is NOT empty (sale2 still conflicted), NO id-map pruning occurs yet!
  const run1 = await coordinator.syncNow();
  assert.equal(run1.syncedCount, 1);
  assert.equal(run1.conflictCount, 1);
  assert.equal(run1.remappedOperationCount, 1);
  assert.equal(dispatched[0].body.operationId, sale1.record.operationId);
  assert.equal(dispatched[0].body.customerId, 'PTY-0510', 'loadIdMap must see newest mapping #510');
  const countWhileConflicted = sqlite.prepare('SELECT COUNT(*) AS cnt FROM m12_local_id_map').get().cnt;
  assert.equal(countWhileConflicted, 510, 'Must NOT prune m12_local_id_map while outbox has unresolved conflict');

  // 2. Retry sale2 -> outbox drains completely -> automatic pruning drops all >24h rows and trims to <= 10 newest!
  failSecondSale = false;
  const run2 = await coordinator.retryConflict(sale2.record.operationId);
  assert.equal(run2?.syncedCount, 1);
  assert.equal(coordinator.getSnapshot().pendingCount, 0);
  assert.equal(coordinator.getSnapshot().conflictCount, 0);

  const remainingAfterDrain = await adapter.listLocalIdMappings();
  assert.equal(remainingAfterDrain.length, 6, 'All 504 stale (>24h) mappings pruned; 6 recent mappings kept');
  assert.equal(remainingAfterDrain[0].localId, 'TMP-PTY-0510');
  assert.equal(coordinator.getSnapshot().idMappingCount, 6);
});
