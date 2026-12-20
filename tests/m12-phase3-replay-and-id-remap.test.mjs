import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { createLocalSqliteAdapter } from '../frontend/hisabiq-ui/src/integration/local-sqlite-adapter.ts';
import { createLocalSqliteWorkerHandler } from '../frontend/hisabiq-ui/src/integration/local-sqlite-worker-runtime.ts';
import { createLocalSqliteWorkerClient } from '../frontend/hisabiq-ui/src/integration/local-sqlite-worker-client.ts';
import { isStrictUuidV4 } from '../frontend/hisabiq-ui/src/integration/shererp-offline-sync.ts';
import {
  createLocalSqliteSyncCoordinator,
  extractAuthoritativeServerIds,
  inferEntityTypeFromEndpoint,
  isLocalTempId,
  remapPayloadTempIds,
  stripInternalOutboxMeta,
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

test('P3-T3 RED/GREEN: pure helpers validate temp IDs, infer entity types, extract authoritative server IDs, strip internal meta, and remap only allowlisted ID reference fields', () => {
  assert.equal(isLocalTempId('TMP-PTY-001'), true);
  assert.equal(isLocalTempId('local-prod-42'), true);
  assert.equal(isLocalTempId('PTY-000123'), false);
  assert.equal(isLocalTempId('../TMP-BAD'), false);

  assert.equal(inferEntityTypeFromEndpoint('/api/owner/parties'), 'party');
  assert.equal(inferEntityTypeFromEndpoint('/api/owner/customers'), 'party');
  assert.equal(inferEntityTypeFromEndpoint('/api/owner/suppliers'), 'party');
  assert.equal(inferEntityTypeFromEndpoint('/api/owner/products'), 'product');
  assert.equal(inferEntityTypeFromEndpoint('/api/owner/v2/sales'), 'sale');
  assert.equal(inferEntityTypeFromEndpoint('/api/owner/v2/purchases'), 'purchase');
  assert.equal(inferEntityTypeFromEndpoint('/api/owner/expenses'), 'expense');
  assert.equal(inferEntityTypeFromEndpoint('/api/owner/bank/accounts'), 'bank_account');
  assert.equal(inferEntityTypeFromEndpoint('/api/owner/unknown-route'), null);

  // Extract authoritative IDs across top-level & nested SherERP response shapes
  const partyMappings = extractAuthoritativeServerIds({
    endpoint: '/api/owner/parties',
    outboxPayload: {
      name: 'Natore Hardware',
      __m12LocalRef: { localId: 'TMP-PTY-100', entityType: 'party' },
    },
    responseBody: { success: true, party: { partyId: 'PTY-000501' } },
  });
  assert.deepEqual(partyMappings, [
    { localId: 'TMP-PTY-100', entityType: 'party', serverId: 'PTY-000501' },
  ]);

  const saleMappings = extractAuthoritativeServerIds({
    endpoint: '/api/owner/v2/sales',
    outboxPayload: { invoiceId: 'TMP-INV-9', total: 2000 },
    responseBody: { success: true, data: { invoiceId: 'INV-2026-0042' } },
  });
  assert.deepEqual(saleMappings, [
    { localId: 'TMP-INV-9', entityType: 'sale', serverId: 'INV-2026-0042' },
  ]);

  // stripInternalOutboxMeta strips __m12* envelope keys without mutating caller payload
  const stripped = stripInternalOutboxMeta({
    name: 'Basin Tap',
    __m12LocalRef: { localId: 'TMP-PRD-1', entityType: 'product' },
    __m12Extra: true,
    nested: { ok: 1 },
  });
  assert.deepEqual(stripped, { name: 'Basin Tap', nested: { ok: 1 } });

  // remapPayloadTempIds rewrites allowlisted ID fields (including nested arrays) while leaving free text untouched
  const idMap = new Map([
    ['TMP-PTY-100', 'PTY-000501'],
    ['TMP-PRD-200', 'PRD-000802'],
    ['TMP-ACC-300', 'ACC-000010'],
  ]);
  const remapped = remapPayloadTempIds(
    {
      customerId: 'TMP-PTY-100',
      notes: 'Created offline for TMP-PTY-100 and TMP-PRD-200',
      items: [
        { productId: 'TMP-PRD-200', name: 'Tile TMP-PRD-200', qty: 3 },
      ],
      payments: [
        { bankAccountId: 'TMP-ACC-300', amount: 1500 },
      ],
    },
    idMap,
  );
  assert.equal(remapped.remappedCount, 3);
  assert.deepEqual(remapped.unresolvedTempIds, []);
  assert.equal(remapped.payload.customerId, 'PTY-000501');
  assert.equal(remapped.payload.notes, 'Created offline for TMP-PTY-100 and TMP-PRD-200');
  assert.equal(remapped.payload.items[0].productId, 'PRD-000802');
  assert.equal(remapped.payload.items[0].name, 'Tile TMP-PRD-200');
  assert.equal(remapped.payload.payments[0].bankAccountId, 'ACC-000010');

  // Detects unresolved local temp IDs on ID reference fields
  const unresolved = remapPayloadTempIds(
    { customerId: 'TMP-PTY-MISSING', items: [{ productId: 'TMP-PRD-200', qty: 1 }] },
    idMap,
  );
  assert.equal(unresolved.remappedCount, 1);
  assert.deepEqual(unresolved.unresolvedTempIds, ['TMP-PTY-MISSING']);
});

test('P3-T3 RED/GREEN: chained offline Party + Product -> Sale replay captures server IDs into m12_local_id_map, remaps child wire payload, strips __m12 meta, and handles same-ms reverse UUID ordering via Worker RPC', async (t) => {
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
    timeoutMs: 3000,
  });
  t.after(() => {
    client.close();
    handler.dispose();
  });

  await client.init();

  let online = false;
  const dispatched = [];
  const coordinator = createLocalSqliteSyncCoordinator({
    adapter: client,
    isOnline: () => online,
    fetchImpl: async (url, init) => {
      const body = JSON.parse(String(init?.body || '{}'));
      dispatched.push({ url: String(url), body });
      if (url === '/api/owner/parties') {
        return new Response(
          JSON.stringify({ success: true, partyId: 'PTY-000501' }),
          { status: 201, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url === '/api/owner/products') {
        return new Response(
          JSON.stringify({ success: true, product: { id: 'PRD-000802' } }),
          { status: 201, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url === '/api/owner/v2/sales') {
        return new Response(
          JSON.stringify({ success: true, invoiceId: 'INV-2026-0900' }),
          { status: 201, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(JSON.stringify({ message: 'Unexpected endpoint' }), { status: 404 });
    },
  });

  // Force child UUID < parent UUID on the exact same millisecond timestamp
  const partyOpId = 'ffffffff-ffff-4fff-8fff-fffffffffff1';
  const productOpId = 'ffffffff-ffff-4fff-8fff-fffffffffff2';
  const saleOpId = '00000000-0000-4000-8000-000000000001';

  const partyRes = await coordinator.enqueueWrite({
    operationId: partyOpId,
    endpoint: '/api/owner/parties',
    payload: { name: 'Bogura Tiles House', phone: '01711009988' },
    localEntityRef: { localId: 'TMP-PTY-100', entityType: 'party' },
    createdAtMs: 1797710000000,
    optimisticProjection: {
      kind: 'party',
      row: { id: 'TMP-PTY-100', name: 'Bogura Tiles House', phone: '01711009988', role: 'Customer', roles: ['Customer'], receivable: 0, payable: 0, status: 'active' },
    },
  });
  assert.equal(partyRes.duplicate, false);

  await coordinator.enqueueWrite({
    operationId: productOpId,
    endpoint: '/api/owner/products',
    payload: { name: 'RAK 16x16 Floor Tile', unit: 'Box' },
    localEntityRef: { localId: 'TMP-PRD-200', entityType: 'product' },
    createdAtMs: 1797710000000,
  });

  await coordinator.enqueueWrite({
    operationId: saleOpId,
    dependsOnOperationId: partyOpId,
    endpoint: '/api/owner/v2/sales',
    payload: {
      customerId: 'TMP-PTY-100',
      notes: 'Offline bill for TMP-PTY-100',
      items: [{ productId: 'TMP-PRD-200', qty: 4, unitPrice: 950 }],
    },
    localEntityRef: { localId: 'TMP-INV-300', entityType: 'sale' },
    createdAtMs: 1797710000000,
  });

  // Also test auto-generated strict UUID-v4 operationId when omitted
  const autoSnap = coordinator.getSnapshot();
  assert.equal(autoSnap.pendingCount, 3);
  assert.equal(autoSnap.blockedCount, 1);
  assert.deepEqual(autoSnap.blockedOperationIds, [saleOpId]);

  // Reconnect & run single-flight sync (concurrent calls must coalesce without double-dispatching)
  online = true;
  const [syncA, syncB] = await Promise.all([coordinator.syncNow(), coordinator.syncNow()]);
  assert.equal(syncA.syncedCount, 3);
  assert.equal(syncB.syncedCount, 3);
  assert.equal(syncA.remappedOperationCount, 1);
  assert.equal(syncA.mappingsRecorded, 3);
  assert.equal(dispatched.length, 3);

  // Wire payloads MUST NOT leak __m12LocalRef
  for (const call of dispatched) {
    assert.equal('__m12LocalRef' in call.body, false, 'Internal __m12 metadata must never be sent over HTTP');
  }

  // Sale was dispatched LAST with BOTH partyId & productId remapped, while free-text notes remained intact
  assert.equal(dispatched[2].url, '/api/owner/v2/sales');
  assert.equal(dispatched[2].body.operationId, saleOpId);
  assert.equal(dispatched[2].body.customerId, 'PTY-000501');
  assert.equal(dispatched[2].body.items[0].productId, 'PRD-000802');
  assert.equal(dispatched[2].body.notes, 'Offline bill for TMP-PTY-100');

  // Outbox drained and all 3 mappings persisted in m12_local_id_map
  assert.equal((await client.listPendingOutbox()).length, 0);
  const allMappings = await client.listLocalIdMappings();
  assert.equal(allMappings.length, 3);
  assert.equal(allMappings.find((m) => m.localId === 'TMP-PTY-100')?.serverId, 'PTY-000501');
  assert.equal(allMappings.find((m) => m.localId === 'TMP-PRD-200')?.serverId, 'PRD-000802');
  assert.equal(allMappings.find((m) => m.localId === 'TMP-INV-300')?.serverId, 'INV-2026-0900');
});

test('P3-T3 RED/GREEN: parent conflict blocks dependent children while independent ops proceed, retryConflict unblocks & remaps, dismissConflict protects dependents unless cascaded, and unresolved temp IDs fail closed locally', async (t) => {
  const sqlite = new DatabaseSync(':memory:');
  const adapter = createLocalSqliteAdapter({ shopId: SHOP_ID, driver: createNodeSqliteDriver(sqlite) });
  t.after(() => adapter.close());
  await adapter.init();

  let failParty = true;
  const dispatched = [];
  const coordinator = createLocalSqliteSyncCoordinator({
    adapter,
    isOnline: () => true,
    fetchImpl: async (url, init) => {
      const body = JSON.parse(String(init?.body || '{}'));
      dispatched.push({ url: String(url), body });
      if (url === '/api/owner/parties' && failParty) {
        return new Response(JSON.stringify({ message: 'Duplicate customer phone number' }), {
          status: 409,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url === '/api/owner/parties') {
        return new Response(JSON.stringify({ success: true, partyId: 'PTY-000909' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ success: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    },
  });

  const parent = await coordinator.enqueueWrite({
    endpoint: '/api/owner/parties',
    payload: { name: 'Shanto Sanitary', phone: '01755001122' },
    localEntityRef: { localId: 'TMP-PTY-900', entityType: 'party' },
    createdAtMs: 1797720001000,
  });
  assert.equal(isStrictUuidV4(parent.record.operationId), true);

  const childSale = await coordinator.enqueueWrite({
    dependsOnOperationId: parent.record.operationId,
    endpoint: '/api/owner/v2/sales',
    payload: { partyId: 'TMP-PTY-900', total: 7500 },
    createdAtMs: 1797720002000,
  });

  const independentExpense = await coordinator.enqueueWrite({
    endpoint: '/api/owner/expenses',
    payload: { category: 'Tea', amount: 120 },
    createdAtMs: 1797720003000,
  });

  // 1. Parent hits 409 conflict -> childSale stays held, independentExpense still syncs!
  const firstRun = await coordinator.syncNow();
  assert.equal(firstRun.conflictCount, 1);
  assert.equal(firstRun.syncedCount, 1);
  assert.equal(firstRun.blockedCount, 1);
  assert.deepEqual(
    dispatched.map((d) => d.body.operationId),
    [parent.record.operationId, independentExpense.record.operationId],
  );

  // 2. dismissConflict without cascadeDependents MUST fail closed when a child depends on it
  await assert.rejects(
    () => coordinator.dismissConflict(parent.record.operationId),
    /dependent/i,
  );

  // 3. retryConflict succeeds on parent -> childSale automatically unblocks, remaps TMP-PTY-900 -> PTY-000909, and syncs
  failParty = false;
  await coordinator.retryConflict(parent.record.operationId);
  const childCall = dispatched.find((d) => d.body.operationId === childSale.record.operationId);
  assert.ok(childCall, 'Child sale must be dispatched once parent conflict resolves');
  assert.equal(childCall.body.partyId, 'PTY-000909');
  assert.equal((await adapter.listPendingOutbox()).length, 0);

  // 4. Transitive cascade dismiss removes parent + child + grandchild cleanly
  failParty = true;
  const p2 = await coordinator.enqueueWrite({
    endpoint: '/api/owner/parties',
    payload: { name: 'Bad Party' },
    localEntityRef: { localId: 'TMP-PTY-BAD', entityType: 'party' },
    createdAtMs: 1797720010000,
  });
  const c2 = await coordinator.enqueueWrite({
    dependsOnOperationId: p2.record.operationId,
    endpoint: '/api/owner/v2/sales',
    payload: { partyId: 'TMP-PTY-BAD', total: 500 },
    createdAtMs: 1797720011000,
  });
  await coordinator.enqueueWrite({
    dependsOnOperationId: c2.record.operationId,
    endpoint: '/api/owner/payments',
    payload: { partyId: 'TMP-PTY-BAD', amount: 500 },
    createdAtMs: 1797720012000,
  });
  await coordinator.syncNow();
  const dismissed = await coordinator.dismissConflict(p2.record.operationId, { cascadeDependents: true });
  assert.equal(dismissed.removedCount, 3);
  assert.equal((await adapter.listPendingOutbox()).length, 0);

  // 5. Orphaned unmapped temp ID (no parent in outbox, no mapping in m12_local_id_map) fails closed to conflict WITHOUT HTTP dispatch
  const beforeCount = dispatched.length;
  const orphanSale = await coordinator.enqueueWrite({
    endpoint: '/api/owner/v2/sales',
    payload: { partyId: 'TMP-PTY-GHOST', total: 1000 },
    createdAtMs: 1797720020000,
  });
  const orphanRun = await coordinator.syncNow();
  assert.equal(orphanRun.conflictCount, 1);
  assert.equal(dispatched.length, beforeCount, 'Unmapped local temp ID must NEVER be sent over HTTP');
  const conflicts = await adapter.listPendingOutbox({ includeStatuses: ['conflict'] });
  assert.equal(conflicts.length, 1);
  assert.equal(conflicts[0].operationId, orphanSale.record.operationId);
  assert.match(conflicts[0].lastError || '', /TMP-PTY-GHOST/);
});

test('P3-T3 RED/GREEN: recovers interrupted syncing rows with idempotent replay, pauses on 401 without dropping, and halts FIFO on 5xx', async (t) => {
  const sqlite = new DatabaseSync(':memory:');
  const adapter = createLocalSqliteAdapter({ shopId: SHOP_ID, driver: createNodeSqliteDriver(sqlite) });
  t.after(() => adapter.close());
  await adapter.init();

  const opRecovered = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1';
  const opSecond = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2';
  const opThird = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa3';

  await adapter.enqueueOutboxWrite({
    operationId: opRecovered,
    endpoint: '/api/owner/parties',
    payload: {
      operationId: opRecovered,
      name: 'Recovered Party',
      __m12LocalRef: { localId: 'TMP-PTY-REC', entityType: 'party' },
    },
    createdAtMs: 1797730001000,
  });
  await adapter.markOutboxResult({ operationId: opRecovered, status: 'syncing' });

  await adapter.enqueueOutboxWrite({
    operationId: opSecond,
    endpoint: '/api/owner/expenses',
    payload: { operationId: opSecond, amount: 300 },
    createdAtMs: 1797730002000,
  });
  await adapter.enqueueOutboxWrite({
    operationId: opThird,
    endpoint: '/api/owner/expenses',
    payload: { operationId: opThird, amount: 400 },
    createdAtMs: 1797730003000,
  });

  let mode = 'auth-pause';
  const calls = [];
  const coordinator = createLocalSqliteSyncCoordinator({
    adapter,
    isOnline: () => true,
    fetchImpl: async (_url, init) => {
      const body = JSON.parse(String(init?.body || '{}'));
      calls.push(body.operationId);
      if (body.operationId === opRecovered) {
        // Simulate server confirming idempotent replay on 409 with explicit replayed: true
        return new Response(
          JSON.stringify({ replayed: true, partyId: 'PTY-000777' }),
          { status: 409, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (mode === 'auth-pause') {
        return new Response(JSON.stringify({ message: 'Session expired' }), { status: 401 });
      }
      if (mode === 'server-500') {
        return new Response(JSON.stringify({ message: 'D1 busy' }), { status: 503 });
      }
      return new Response(JSON.stringify({ success: true }), { status: 200 });
    },
  });

  // 1. opRecovered recovers & succeeds via idempotent replay (mapping recorded!), then opSecond hits 401 -> pausedForAuth without dropping opSecond/opThird
  const run1 = await coordinator.syncNow();
  assert.equal(run1.syncedCount, 1);
  assert.equal(run1.pausedForAuth, true);
  assert.deepEqual(calls, [opRecovered, opSecond]);
  assert.equal((await adapter.listLocalIdMappings({ localId: 'TMP-PTY-REC' }))[0]?.serverId, 'PTY-000777');
  const afterAuthPause = await adapter.listPendingOutbox();
  assert.equal(afterAuthPause.length, 2);
  assert.equal(afterAuthPause[0].status, 'queued');
  assert.equal(afterAuthPause[0].retryCount, 0, '401 auth pause must not burn retryCount');

  // 2. 503 on opSecond marks failed & stops FIFO replay so opThird is NOT dispatched out of order
  mode = 'server-500';
  const run2 = await coordinator.syncNow();
  assert.equal(run2.failedCount, 1);
  assert.equal(run2.syncedCount, 0);
  assert.deepEqual(calls, [opRecovered, opSecond, opSecond]);
  const after503 = await adapter.listPendingOutbox();
  assert.equal(after503[0].status, 'failed');
  assert.equal(after503[0].retryCount, 1);
  assert.equal(after503[1].status, 'queued');

  // 3. Recovery on server -> both opSecond & opThird drain cleanly in FIFO order
  mode = 'ok';
  const run3 = await coordinator.syncNow();
  assert.equal(run3.syncedCount, 2);
  assert.deepEqual(calls, [opRecovered, opSecond, opSecond, opSecond, opThird]);
  assert.equal((await adapter.listPendingOutbox()).length, 0);
});
