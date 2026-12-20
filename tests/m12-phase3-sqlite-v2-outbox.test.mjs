import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import {
  LOCAL_SQLITE_RPC_METHODS,
  LOCAL_SQLITE_SCHEMA_VERSION,
  SUPPORTED_LOCAL_SQLITE_RPC_VERSIONS,
  createWorkerRpcRequest,
  isSupportedLocalSqliteRpcVersion,
} from '../frontend/hisabiq-ui/src/integration/local-sqlite-protocol.ts';
import { createLocalSqliteAdapter } from '../frontend/hisabiq-ui/src/integration/local-sqlite-adapter.ts';
import { createLocalSqliteWorkerHandler } from '../frontend/hisabiq-ui/src/integration/local-sqlite-worker-runtime.ts';
import { createLocalSqliteWorkerClient } from '../frontend/hisabiq-ui/src/integration/local-sqlite-worker-client.ts';

const SHOP_ID = '14b0d3af-fa43-4018-8882-62b7efa90276';
const OTHER_SHOP_ID = '29c1e4bf-0b54-4129-9993-73c8fba01387';
const OP_1 = '11111111-1111-4111-8111-111111111111';
const OP_2 = '22222222-2222-4222-8222-222222222222';
const OP_3 = '33333333-3333-4333-8333-333333333333';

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

test('P3-T2 RED/GREEN: protocol upgrades to schema v2 while remaining backward-compatible with v1 RPC envelopes and allowlisting Phase 3 RPCs', () => {
  assert.equal(LOCAL_SQLITE_SCHEMA_VERSION, 2);
  assert.deepEqual(Array.from(SUPPORTED_LOCAL_SQLITE_RPC_VERSIONS), [1, 2]);
  assert.equal(isSupportedLocalSqliteRpcVersion(1), true);
  assert.equal(isSupportedLocalSqliteRpcVersion(2), true);
  assert.equal(isSupportedLocalSqliteRpcVersion(0), false);
  assert.equal(isSupportedLocalSqliteRpcVersion(3), false);
  assert.equal(isSupportedLocalSqliteRpcVersion('2'), false);

  for (const method of [
    'enqueueOutboxWrite',
    'listPendingOutbox',
    'markOutboxResult',
    'getSyncCursors',
    'applyDeltaBatch',
    'listLocalIdMappings',
  ]) {
    assert.ok(LOCAL_SQLITE_RPC_METHODS.includes(method), `Missing allowlisted Phase 3 RPC: ${method}`);
    const req = createWorkerRpcRequest(`req-${method}`, SHOP_ID, method, {});
    assert.equal(req.schemaVersion, 2);
  }
});

test('P3-T2 RED/GREEN: non-destructive v1 -> v2 migration preserves existing v1 rows and creates m12_outbox, m12_sync_cursors & m12_local_id_map', async (t) => {
  const sqlite = new DatabaseSync(':memory:');
  t.after(() => sqlite.close());

  // Seed a legacy v1 Local SQLite database with existing mirrored products
  sqlite.exec(`
    CREATE TABLE m12_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE m12_products (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, sku TEXT NOT NULL, category TEXT NOT NULL,
      unit TEXT NOT NULL, stock REAL NOT NULL, reorder_level REAL NOT NULL,
      purchase_price REAL NOT NULL, selling_price REAL NOT NULL, status TEXT NOT NULL, is_active INTEGER NOT NULL
    );
    INSERT INTO m12_meta(key, value) VALUES ('schema_version', '1'), ('shop_id', '${SHOP_ID}');
    INSERT INTO m12_products VALUES ('PROD-V1', 'Existing Tile', 'T-1', 'Tiles', 'Box', 12, 5, 600, 850, 'active', 1);
  `);

  const adapter = createLocalSqliteAdapter({ shopId: SHOP_ID, driver: createNodeSqliteDriver(sqlite) });
  await adapter.init();
  await adapter.init(); // idempotent

  // Existing v1 row must survive migration intact
  const products = await adapter.queryProducts({});
  assert.equal(products.length, 1);
  assert.equal(products[0].id, 'PROD-V1');

  // Meta schema_version upgraded to '2'
  const metaRow = sqlite.prepare('SELECT value FROM m12_meta WHERE key = ?').get('schema_version');
  assert.equal(metaRow?.value, '2');

  // All three v2 tables exist
  const tables = new Set(
    sqlite.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((r) => r.name),
  );
  assert.equal(tables.has('m12_outbox'), true);
  assert.equal(tables.has('m12_sync_cursors'), true);
  assert.equal(tables.has('m12_local_id_map'), true);
});

test('P3-T2 RED/GREEN: transactional enqueueOutboxWrite applies optimistic projection, strips secrets, guards conflicts/forged hashes/blocked endpoints, rolls back on error, and survives mirrorRawBundle', async (t) => {
  const sqlite = new DatabaseSync(':memory:');
  const adapter = createLocalSqliteAdapter({ shopId: SHOP_ID, driver: createNodeSqliteDriver(sqlite) });
  t.after(() => adapter.close());
  await adapter.init();

  // 1. Atomic outbox enqueue + optimistic sale projection + secret stripping
  const enqueued = await adapter.enqueueOutboxWrite({
    operationId: OP_1,
    endpoint: '/api/owner/v2/sales',
    payload: {
      operationId: OP_1,
      total: 4200,
      paid: 3000,
      due: 1200,
      sessionToken: 'MUST_NEVER_PERSIST_IN_OUTBOX',
      passwordHash: 'SECRET_HASH_CANARY',
    },
    createdAtMs: 1797700001000,
    optimisticProjection: {
      kind: 'sale',
      row: {
        invoiceId: 'TMP-INV-001',
        date: '2026-12-20',
        partyId: 'PTY-1',
        partyName: 'Karim Traders',
        total: 4200,
        paid: 3000,
        due: 1200,
        status: 'posted',
      },
    },
  });

  assert.equal(enqueued.duplicate, false);
  assert.equal(enqueued.record.operationId, OP_1);
  assert.equal(enqueued.record.shopId, SHOP_ID);
  assert.equal(enqueued.record.status, 'queued');
  assert.match(enqueued.record.payloadSha256, /^[0-9a-f]{64}$/);
  assert.equal('sessionToken' in enqueued.record.payload, false);
  assert.equal('passwordHash' in enqueued.record.payload, false);

  const rawOutboxJson = JSON.stringify(sqlite.prepare('SELECT * FROM m12_outbox').all());
  assert.equal(rawOutboxJson.includes('MUST_NEVER_PERSIST_IN_OUTBOX'), false);
  assert.equal(rawOutboxJson.includes('SECRET_HASH_CANARY'), false);

  // Optimistic sale projection is immediately visible in Dashboard/Reports queries
  const dashAfterOptimistic = await adapter.queryDashboardSummary();
  assert.equal(dashAfterOptimistic.salesCount, 1);
  assert.equal(dashAfterOptimistic.totalSalesAmount, 4200);
  assert.equal(dashAfterOptimistic.totalSalesDue, 1200);

  // 2. Idempotent re-enqueue returns duplicate: true without throwing or duplicating
  const dup = await adapter.enqueueOutboxWrite({
    operationId: OP_1,
    endpoint: '/api/owner/v2/sales',
    payload: {
      due: 1200,
      paid: 3000,
      total: 4200,
      operationId: OP_1,
    },
  });
  assert.equal(dup.duplicate, true);
  assert.equal((await adapter.listPendingOutbox()).length, 1);

  // 3. Conflicting payload or forged payloadSha256 fails closed
  await assert.rejects(
    () => adapter.enqueueOutboxWrite({
      operationId: OP_1,
      endpoint: '/api/owner/v2/sales',
      payload: { operationId: OP_1, total: 9999 },
    }),
    /Conflicting/i,
  );
  await assert.rejects(
    () => adapter.enqueueOutboxWrite({
      operationId: OP_1,
      endpoint: '/api/owner/v2/sales',
      payload: { operationId: OP_1, total: 9999 },
      payloadSha256: enqueued.record.payloadSha256,
    }),
    /SHA-256 mismatch/i,
  );

  // 4. Blocked offline endpoints and self-dependency fail closed
  await assert.rejects(
    () => adapter.enqueueOutboxWrite({
      operationId: OP_2,
      endpoint: '/api/owner/delete-engine/sale',
      payload: { operationId: OP_2, invoiceId: 'INV-1' },
    }),
    /online connection/i,
  );
  await assert.rejects(
    () => adapter.enqueueOutboxWrite({
      operationId: OP_2,
      dependsOnOperationId: OP_2,
      endpoint: '/api/owner/v2/sales',
      payload: { operationId: OP_2, total: 100 },
    }),
    /dependsOnOperationId/i,
  );

  // 5. Invalid optimisticProjection rolls back the entire transaction (zero orphaned outbox row!)
  await assert.rejects(
    () => adapter.enqueueOutboxWrite({
      operationId: OP_3,
      endpoint: '/api/owner/v2/sales',
      payload: { operationId: OP_3, total: 500 },
      optimisticProjection: { kind: 'unsupported_table', row: {} },
    }),
    /Unsupported optimistic projection/i,
  );
  const outboxAfterRollback = await adapter.listPendingOutbox();
  assert.equal(outboxAfterRollback.length, 1);
  assert.equal(outboxAfterRollback[0].operationId, OP_1);

  // 6. mirrorRawBundle MUST NOT wipe queued m12_outbox, m12_sync_cursors, or m12_local_id_map
  await adapter.applyDeltaBatch({
    cursors: [{ slice: 'products', cursor: 'seq-10', watermarkMs: 1797700002000 }],
  });
  await adapter.mirrorRawBundle({
    catalog: [{ id: 'P-1', name: 'Pipe', sku: 'P1', category: 'Plumbing', unit: 'Pcs', stock: 10, reorderLevel: 2, purchasePrice: 100, sellingPrice: 150, status: 'active' }],
  });
  assert.equal((await adapter.listPendingOutbox()).length, 1);
  const cursorsAfterMirror = await adapter.getSyncCursors();
  assert.equal(cursorsAfterMirror.products?.cursor, 'seq-10');
});

test('P3-T2 RED/GREEN: listPendingOutbox recovery, markOutboxResult + idMappings, applyDeltaBatch cursors, and full wipeShopData work via Dedicated Worker RPC client', async (t) => {
  const sqlite = new DatabaseSync(':memory:');
  const handler = createLocalSqliteWorkerHandler({
    openDriver: () => createNodeSqliteDriver(sqlite),
  });
  const transport = createMockWorkerTransport(handler);
  const client = createLocalSqliteWorkerClient({
    shopId: SHOP_ID,
    workerFactory: () => transport,
    capabilityProbe: {
      hasWorker: true,
      hasStorageGetDirectory: true,
      hasWebAssembly: true,
      crossOriginIsolated: false,
      isSecureContext: true,
    },
    timeoutMs: 2000,
  });
  t.after(() => {
    client.close();
    handler.dispose();
  });

  await client.init();

  // 1. Enqueue parent party + child sale via Worker RPC
  await client.enqueueOutboxWrite({
    operationId: OP_1,
    endpoint: '/api/owner/parties',
    payload: { operationId: OP_1, name: 'Natore Hardware', phone: '01711223344' },
    createdAtMs: 1797700010000,
    optimisticProjection: {
      kind: 'party',
      row: {
        id: 'TMP-PTY-1',
        name: 'Natore Hardware',
        phone: '01711223344',
        role: 'Customer',
        roles: ['Customer'],
        receivable: 0,
        payable: 0,
        status: 'active',
      },
    },
  });
  await client.enqueueOutboxWrite({
    operationId: OP_2,
    dependsOnOperationId: OP_1,
    endpoint: '/api/owner/v2/sales',
    payload: { operationId: OP_2, partyId: 'TMP-PTY-1', total: 6500 },
    createdAtMs: 1797700011000,
  });

  // 2. Simulate interrupted 'syncing' state and recover via listPendingOutbox({ recoverInterruptedSyncing: true })
  const syncingMark = await client.markOutboxResult({
    operationId: OP_1,
    status: 'syncing',
    updatedAtMs: 1797700012000,
  });
  assert.equal(syncingMark.updated, true);

  const recovered = await client.listPendingOutbox({ recoverInterruptedSyncing: true });
  assert.equal(recovered.length, 2);
  assert.equal(recovered[0].operationId, OP_1);
  assert.equal(recovered[0].status, 'queued');
  assert.equal(recovered[0].interruptedRecoveryCount, 1);
  assert.equal(recovered[1].dependsOnOperationId, OP_1);

  // 3. Unknown operationId must NOT record orphan idMappings; real parent 'synced' records atomically
  const orphanMark = await client.markOutboxResult({
    operationId: OP_3,
    status: 'synced',
    idMappings: [{ localId: 'TMP-ORPHAN', entityType: 'party', serverId: 'PTY-999' }],
  });
  assert.equal(orphanMark.removed, false);
  assert.equal(orphanMark.mappingsRecorded, 0);

  const syncedMark = await client.markOutboxResult({
    operationId: OP_1,
    status: 'synced',
    updatedAtMs: 1797700013000,
    idMappings: [
      { localId: 'TMP-PTY-1', entityType: 'party', serverId: 'PTY-000088' },
    ],
  });
  assert.equal(syncedMark.removed, true);
  assert.equal(syncedMark.mappingsRecorded, 1);

  const mappings = await client.listLocalIdMappings({ entityType: 'party' });
  assert.equal(mappings.length, 1);
  assert.equal(mappings[0].localId, 'TMP-PTY-1');
  assert.equal(mappings[0].serverId, 'PTY-000088');
  assert.equal(mappings[0].operationId, OP_1);

  // 4. Mark child as conflict with retry increment & error
  const conflictMark = await client.markOutboxResult({
    operationId: OP_2,
    status: 'conflict',
    incrementRetry: true,
    lastError: 'Stock changed on server',
    updatedAtMs: 1797700014000,
  });
  assert.equal(conflictMark.updated, true);
  const conflictsOnly = await client.listPendingOutbox({ includeStatuses: ['conflict'] });
  assert.equal(conflictsOnly.length, 1);
  assert.equal(conflictsOnly[0].retryCount, 1);
  assert.equal(conflictsOnly[0].lastError, 'Stock changed on server');

  // 5. applyDeltaBatch upserts + deletes + cursor advancement + secret stripping
  const deltaRes = await client.applyDeltaBatch({
    slices: {
      products: {
        upserts: [
          { id: 'PRD-1', name: 'Basin Tap', sku: 'BT-1', category: 'Sanitary', unit: 'Pcs', stock: 15, reorderLevel: 5, purchasePrice: 900, sellingPrice: 1200, status: 'active' },
          { id: 'PRD-2', name: 'Old Pipe', sku: 'OP-1', category: 'Plumbing', unit: 'Pcs', stock: 3, reorderLevel: 2, purchasePrice: 200, sellingPrice: 260, status: 'active' },
        ],
        deletes: ['PRD-2'],
      },
      parties: {
        upserts: [
          { id: 'PTY-000088', name: 'Natore Hardware', phone: '01711223344', role: 'Customer', roles: ['Customer'], receivable: 6500, payable: 0, status: 'active' },
        ],
        deletes: ['TMP-PTY-1'],
      },
      settings: {
        upserts: { currencySymbol: '৳', apiKey: 'SECRET_DELTA_KEY' },
      },
    },
    cursors: [
      { slice: 'products', cursor: 'seq-50', watermarkMs: 1797700020000 },
      { slice: 'parties', cursor: 'seq-88', watermarkMs: 1797700020000 },
    ],
  });

  assert.equal(deltaRes.upsertedCount, 4); // 2 products + 1 party + 1 sanitized setting
  assert.equal(deltaRes.deletedCount, 2); // PRD-2 + TMP-PTY-1
  assert.equal(deltaRes.cursorsUpdated, 2);

  const prods = await client.queryProducts({});
  assert.deepEqual(prods.map((p) => p.id), ['PRD-1']);
  const parties = await client.queryParties({});
  assert.deepEqual(parties.map((p) => p.id), ['PTY-000088']);
  const cursors = await client.getSyncCursors();
  assert.equal(cursors.products?.cursor, 'seq-50');
  assert.equal(cursors.parties?.cursor, 'seq-88');

  const dumpedSettings = JSON.stringify(sqlite.prepare('SELECT * FROM m12_settings').all());
  assert.equal(dumpedSettings.includes('SECRET_DELTA_KEY'), false);

  // 6. Worker handler backward-compatibility with v1 RPC schemaVersion + rejection of unsupported version/shop
  const rawReplies = [];
  await handler.handleMessage(
    { id: 'v1-compat', schemaVersion: 1, shopId: SHOP_ID, method: 'getSyncCursors', params: {} },
    (r) => rawReplies.push(r),
  );
  assert.equal(rawReplies[0].ok, true);
  assert.equal(rawReplies[0].result.products.cursor, 'seq-50');

  await handler.handleMessage(
    { id: 'bad-ver', schemaVersion: 99, shopId: SHOP_ID, method: 'getSyncCursors', params: {} },
    (r) => rawReplies.push(r),
  );
  assert.equal(rawReplies[1].ok, false);

  await handler.handleMessage(
    { id: 'cross-shop', schemaVersion: 2, shopId: OTHER_SHOP_ID, method: 'listPendingOutbox', params: {} },
    (r) => rawReplies.push(r),
  );
  assert.equal(rawReplies[2].ok, false);

  // 7. wipeShopData clears all v1 AND v2 tables cleanly
  await client.wipeShopData();
  assert.deepEqual(await client.listPendingOutbox(), []);
  assert.deepEqual(await client.getSyncCursors(), {});
  assert.deepEqual(await client.listLocalIdMappings(), []);
});
