import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { createMemoryOfflineDb } from '../frontend/hisabiq-ui/src/integration/shererp-offline-db.ts';
import {
  SherErpOfflineSyncEngine,
  isStrictUuidV4,
} from '../frontend/hisabiq-ui/src/integration/shererp-offline-sync.ts';
import { createLocalSqliteWorkerHandler } from '../frontend/hisabiq-ui/src/integration/local-sqlite-worker-runtime.ts';
import { createLocalSqliteWorkerClient } from '../frontend/hisabiq-ui/src/integration/local-sqlite-worker-client.ts';
import { createLocalSqliteShadowCoordinator } from '../frontend/hisabiq-ui/src/integration/local-sqlite-shadow-coordinator.ts';
import { createLocalSqliteWriteBridge } from '../frontend/hisabiq-ui/src/integration/local-sqlite-write-bridge.ts';

const SHOP_A = '14b0d3af-fa43-4018-8882-62b7efa90276';
const SHOP_B = '29c1e4bf-0b54-4129-9993-73c8fba01387';

function createMemoryStorage() {
  const map = new Map();
  return {
    getItem(key) {
      return map.has(key) ? map.get(key) : null;
    },
    setItem(key, value) {
      map.set(key, String(value));
    },
    removeItem(key) {
      map.delete(key);
    },
  };
}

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

test('P4-T2 RED/GREEN: SherErpOfflineSyncEngine stays IndexedDB-first when write-path is default-OFF (0 Worker spawns) and falls back cleanly when OPFS is unavailable or throws storage errors', async () => {
  const db = createMemoryOfflineDb();
  let workerSpawns = 0;
  const offBridge = createLocalSqliteWriteBridge({
    storage: createMemoryStorage(),
    sharedClientResolver: () => null,
    clientFactory: () => {
      workerSpawns += 1;
      throw new Error('Must not spawn Worker while write-path is default-OFF');
    },
  });

  const engine = new SherErpOfflineSyncEngine({
    db,
    shopId: SHOP_A,
    isOnline: () => false,
    sqliteEnqueue: (input) => offBridge.enqueueOfflineWrite(input),
  });

  const rec1 = await engine.enqueue({
    endpoint: '/api/owner/v2/sales',
    method: 'POST',
    payload: { customerName: 'Rahim Traders', total: 1500 },
  });
  assert.equal(isStrictUuidV4(rec1.operationId), true);
  assert.equal(workerSpawns, 0, 'Zero Worker startup while write-path flag is default-OFF');
  assert.equal((await db.listOutbox({ shopId: SHOP_A })).length, 1);

  // Storage/OPFS runtime error from delegate falls back seamlessly to IndexedDB without losing the write
  engine.setSqliteEnqueueDelegate(async () => {
    throw new Error('QuotaExceededError: OPFS storage full');
  });
  const rec2 = await engine.enqueue({
    endpoint: '/api/owner/expenses',
    method: 'POST',
    payload: { category: 'Transport', amount: 400 },
  });
  assert.equal(isStrictUuidV4(rec2.operationId), true);
  assert.equal((await db.listOutbox({ shopId: SHOP_A })).length, 2);

  // Opted-in bridge with unavailable OPFS also falls back cleanly to IndexedDB
  const unavailableBridge = createLocalSqliteWriteBridge({
    storage: createMemoryStorage(),
    sharedClientResolver: () => null,
    clientFactory: ({ shopId }) =>
      createLocalSqliteWorkerClient({
        shopId,
        capabilityProbe: {
          hasWorker: true,
          hasStorageGetDirectory: false,
          hasWebAssembly: true,
          crossOriginIsolated: false,
          isSecureContext: true,
        },
      }),
  });
  unavailableBridge.setEnabled(true);
  engine.setSqliteEnqueueDelegate((input) => unavailableBridge.enqueueOfflineWrite(input));

  const rec3 = await engine.enqueue({
    endpoint: '/api/owner/v2/sales',
    method: 'POST',
    payload: { customerName: 'Karim Store', total: 800 },
  });
  assert.equal(isStrictUuidV4(rec3.operationId), true);
  assert.equal((await db.listOutbox({ shopId: SHOP_A })).length, 3);
});

test('P4-T2 RED/GREEN: opted-in SherErpOfflineSyncEngine lazily binds SQLite write-path without duplicating in IndexedDB, fails closed on conflicts/cross-shop/blocked endpoints, and deduplicates concurrent reconnect syncNow + delta pulls', async (t) => {
  const sqlite = new DatabaseSync(':memory:');
  const handler = createLocalSqliteWorkerHandler({
    openDriver: () => createNodeSqliteDriver(sqlite),
  });
  t.after(() => handler.dispose());

  let online = false;
  const httpCalls = [];
  const bridge = createLocalSqliteWriteBridge({
    storage: createMemoryStorage(),
    sharedClientResolver: () => null,
    isOnline: () => online,
    clientFactory: ({ shopId }) =>
      createLocalSqliteWorkerClient({
        shopId,
        workerFactory: () => createMockWorkerTransport(handler),
        capabilityProbe: {
          hasWorker: true,
          hasStorageGetDirectory: true,
          hasWebAssembly: true,
          crossOriginIsolated: false,
          isSecureContext: true,
        },
        timeoutMs: 3000,
      }),
    fetchImpl: async (url, init) => {
      const body = JSON.parse(String(init?.body || '{}'));
      httpCalls.push({ url: String(url), body });
      // Small async yield so concurrent syncNow() calls overlap realistically
      await new Promise((resolveDelay) => setTimeout(resolveDelay, 15));
      if (url === '/api/owner/v2/sales') {
        return new Response(JSON.stringify({ success: true, invoiceId: 'INV-2026-0701' }), {
          status: 201,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url === '/api/owner/expenses') {
        return new Response(JSON.stringify({ success: true, expenseId: 'EXP-2026-0701' }), {
          status: 201,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url === '/api/owner/sync/delta') {
        return new Response(
          JSON.stringify({
            success: true,
            data: {
              format: 'hisabiq-delta-sync-v1',
              shopId: SHOP_A,
              generatedAtMs: 1797780005000,
              fullRefreshRequired: false,
              slices: {
                sales: {
                  mode: 'incremental',
                  cursor: 'v1:1797780005000:1',
                  watermarkMs: 1797780005000,
                  fullRefreshRequired: false,
                  upserts: [
                    {
                      invoiceId: 'INV-2026-0701',
                      date: '2026-12-20',
                      partyId: 'PTY-1',
                      partyName: 'Bogura Hardware',
                      total: 3200,
                      paid: 3200,
                      due: 0,
                      status: 'Posted',
                    },
                  ],
                  deletes: [],
                },
              },
              cursors: [
                { slice: 'sales', cursor: 'v1:1797780005000:1', watermarkMs: 1797780005000 },
              ],
              deniedSlices: [],
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(JSON.stringify({ success: true }), { status: 200 });
    },
  });
  t.after(() => bridge.resetOnLogout());

  // Opt in WITHOUT pre-calling bindShop() — first offline enqueue must lazily bind SHOP_A
  bridge.setEnabled(true);
  assert.equal(bridge.getSnapshot().active, false);

  const db = createMemoryOfflineDb();
  const engine = new SherErpOfflineSyncEngine({
    db,
    shopId: SHOP_A,
    isOnline: () => online,
  });
  engine.setSqliteEnqueueDelegate((input) => bridge.enqueueOfflineWrite(input));

  // 1. Live offline POS sale + expense enqueue directly into SQLite m12_outbox (ZERO IndexedDB duplication)
  const saleRec = await engine.enqueue({
    endpoint: '/api/owner/v2/sales',
    method: 'POST',
    payload: { customerName: 'Bogura Hardware', total: 3200, paid: 3200 },
  });
  const expRec = await engine.enqueue({
    endpoint: '/api/owner/expenses',
    method: 'POST',
    payload: { category: 'Delivery', amount: 250 },
  });

  assert.equal(isStrictUuidV4(saleRec.operationId), true);
  assert.equal(isStrictUuidV4(expRec.operationId), true);
  assert.equal(bridge.getSnapshot().active, true);
  assert.equal(bridge.getSnapshot().shopId, SHOP_A);
  assert.equal(bridge.getSnapshot().pendingCount, 2);
  assert.equal((await db.listOutbox()).length, 0, 'Must not duplicate SQLite-enqueued writes into IndexedDB');

  // 2. Domain/security failures MUST fail closed (never silently fall back to IndexedDB!)
  await assert.rejects(
    () => engine.enqueue({
      operationId: saleRec.operationId,
      endpoint: '/api/owner/v2/sales',
      method: 'POST',
      payload: { customerName: 'Tampered Payload', total: 99999 },
    }),
    /conflict/i,
  );
  await assert.rejects(
    () => bridge.enqueueOfflineWrite({
      shopId: SHOP_B,
      endpoint: '/api/owner/v2/sales',
      payload: { total: 500 },
    }),
    /cross-shop/i,
  );
  await assert.rejects(
    () => engine.enqueue({
      endpoint: '/api/owner/delete-engine/sale',
      method: 'POST',
      payload: { invoiceId: 'INV-1' },
    }),
    /online connection/i,
  );
  assert.equal((await db.listOutbox()).length, 0, 'Failed security/conflict writes must never leak into IndexedDB');

  // 3. Reconnect online: concurrent syncNow({ pullDelta: true }) calls deduplicate to ONE replay + ONE delta sync
  online = true;
  const [res1, res2] = await Promise.all([
    bridge.syncNow({ pullDelta: true }),
    bridge.syncNow({ pullDelta: true }),
  ]);

  assert.equal(res1.syncedCount, 2);
  assert.equal(res2.syncedCount, 2);
  assert.equal(res1.delta?.mode, 'incremental');
  assert.equal(bridge.getSnapshot().pendingCount, 0);
  assert.equal(bridge.getSnapshot().lastDeltaMode, 'incremental');

  const saleDispatches = httpCalls.filter((c) => c.url === '/api/owner/v2/sales');
  const expDispatches = httpCalls.filter((c) => c.url === '/api/owner/expenses');
  const deltaDispatches = httpCalls.filter((c) => c.url === '/api/owner/sync/delta');
  assert.equal(saleDispatches.length, 1, 'Concurrent syncNow must not double-POST POS sale');
  assert.equal(expDispatches.length, 1, 'Concurrent syncNow must not double-POST expense');
  assert.equal(deltaDispatches.length, 1, 'Concurrent syncNow must not double-POST delta sync');
  assert.equal(saleDispatches[0].body.operationId, saleRec.operationId);
});

test('P4-T2-QA-01 regression: writeBridge binding BEFORE shadowCoordinator.mirrorAndVerifyBundle shares ONE OPFS-SAHPool Worker via ensureActiveClient with zero lock contention', async (t) => {
  const sqlite = new DatabaseSync(':memory:');
  const handler = createLocalSqliteWorkerHandler({
    openDriver: () => createNodeSqliteDriver(sqlite),
  });
  t.after(() => handler.dispose());

  let shadowFactoryCalls = 0;
  let writeFactoryCalls = 0;
  const shadowStorage = createMemoryStorage();
  const shadowCoordinator = createLocalSqliteShadowCoordinator({
    storage: shadowStorage,
    purgeOpfsStorage: async () => undefined,
    clientFactory: ({ shopId }) => {
      shadowFactoryCalls += 1;
      return createLocalSqliteWorkerClient({
        shopId,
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
    },
  });
  t.after(() => shadowCoordinator.wipeOnLogout());

  const writeBridge = createLocalSqliteWriteBridge({
    storage: createMemoryStorage(),
    sharedClientResolver: (shopId) => shadowCoordinator.ensureActiveClient(shopId),
    clientFactory: () => {
      writeFactoryCalls += 1;
      throw new Error('Write bridge must borrow shadowCoordinator client via ensureActiveClient');
    },
  });
  t.after(() => writeBridge.resetOnLogout());

  shadowCoordinator.setEnabled(true);
  writeBridge.setEnabled(true);

  // Reproduces SessionProvider cold-reload order: two overlapping bindShop calls BEFORE mirrorAndVerifyBundle
  await Promise.all([
    writeBridge.bindShop(SHOP_A),
    writeBridge.bindShop(SHOP_A),
  ]);
  assert.equal(shadowFactoryCalls, 1, 'Only ONE shared OPFS-SAHPool Worker may be created');
  assert.equal(writeFactoryCalls, 0, 'Write bridge must not spawn a competing Worker');
  assert.equal(writeBridge.getSnapshot().active, true);

  // Subsequent shadow mirror reuses the exact same active client and verifies parity cleanly
  const snap = await shadowCoordinator.mirrorAndVerifyBundle(SHOP_A, {
    catalog: [
      { productId: 'PRD-1', name: 'Cement', stock: 10, listedPrice: 500 },
    ],
    parties: [
      { partyId: 'PTY-1', displayName: 'Karim Traders', roles: ['Customer'] },
    ],
    sales: [],
    purchases: [],
    bankAccounts: [],
    expenses: { expenses: [] },
    settings: { settings: { 'Shop Name': 'Test Shop' } },
  });
  assert.equal(shadowFactoryCalls, 1, 'Shadow mirror must reuse the already-created Worker');
  assert.equal(snap.status, 'ready');
  assert.equal(snap.parityMatched, true);
});

test('P4-T2 RED/GREEN: SessionProvider wires SQLite enqueue delegate, shopId scoping, and guarded auto-reconnect sync while shererp-offline-sync stays free of circular imports', () => {
  const providerSrc = readFileSync(
    new URL('../frontend/hisabiq-ui/src/integration/SessionProvider.tsx', import.meta.url),
    'utf8',
  );
  const offlineSyncSrc = readFileSync(
    new URL('../frontend/hisabiq-ui/src/integration/shererp-offline-sync.ts', import.meta.url),
    'utf8',
  );
  const writeBridgeSrc = readFileSync(
    new URL('../frontend/hisabiq-ui/src/integration/local-sqlite-write-bridge.ts', import.meta.url),
    'utf8',
  );
  const shadowCoordSrc = readFileSync(
    new URL('../frontend/hisabiq-ui/src/integration/local-sqlite-shadow-coordinator.ts', import.meta.url),
    'utf8',
  );

  // SessionProvider wires delegate, shopId scoping, offline bind, and guarded onOnline sync
  assert.match(providerSrc, /tryEnqueueLocalSqliteOfflineWrite/);
  assert.match(providerSrc, /setSqliteEnqueueDelegate/);
  assert.match(providerSrc, /isLocalSqliteWritePathEnabled/);
  assert.match(providerSrc, /bindLocalSqliteWritePathShop/);
  assert.match(providerSrc, /syncLocalSqliteWritePathNow\(\{\s*pullDelta:\s*true\s*\}\)/);
  assert.match(providerSrc, /syncEngine\.setShopId/);

  // shererp-offline-sync exposes delegate hook WITHOUT circular import of local-sqlite-write-bridge
  assert.match(offlineSyncSrc, /setSqliteEnqueueDelegate/);
  assert.equal(
    offlineSyncSrc.includes('local-sqlite-write-bridge'),
    false,
    'shererp-offline-sync.ts must not statically import local-sqlite-write-bridge.ts (circular import)',
  );

  // local-sqlite-write-bridge & shadow coordinator share ONE OPFS Worker via ensureActiveClient
  assert.match(writeBridgeSrc, /readonly\s+shopId\?:\s*string/);
  assert.match(writeBridgeSrc, /ensureActiveClient/);
  assert.match(shadowCoordSrc, /ensureActiveClient\(shopId:\s*string\)/);
});
