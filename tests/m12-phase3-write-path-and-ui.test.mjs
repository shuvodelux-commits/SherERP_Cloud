import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { createLocalSqliteWorkerHandler } from '../frontend/hisabiq-ui/src/integration/local-sqlite-worker-runtime.ts';
import { createLocalSqliteWorkerClient } from '../frontend/hisabiq-ui/src/integration/local-sqlite-worker-client.ts';
import {
  LOCAL_SQLITE_WRITE_PATH_FLAG_KEY,
  createLocalSqliteWriteBridge,
  describeOfflineOperation,
} from '../frontend/hisabiq-ui/src/integration/local-sqlite-write-bridge.ts';

const SHOP_ID = '14b0d3af-fa43-4018-8882-62b7efa90276';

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

test('P3-T5 RED/GREEN: describeOfflineOperation produces clean bilingual human-readable labels with zero developer jargon', () => {
  const sale = describeOfflineOperation('/api/owner/v2/sales', {
    customerName: 'Karim Traders',
    total: 4500,
  });
  assert.equal(sale.titleEn, 'POS Sale');
  assert.equal(sale.titleBn, 'পস বিক্রি');
  assert.match(sale.summaryEn, /Karim Traders/);
  assert.match(sale.summaryEn, /4,500/);
  assert.equal(sale.titleEn.includes('/api/'), false);

  const party = describeOfflineOperation('/api/owner/parties', { name: 'Bogura Tiles' });
  assert.equal(party.titleEn, 'Party Record');
  assert.equal(party.titleBn, 'পার্টি তথ্য');
  assert.match(party.summaryEn, /Bogura Tiles/);

  const expense = describeOfflineOperation('/api/owner/expenses', {
    category: 'Transport',
    amount: 1200,
  });
  assert.equal(expense.titleEn, 'Expense Entry');
  assert.equal(expense.titleBn, 'খরচ এন্ট্রি');
  assert.match(expense.summaryEn, /Transport/);

  const unknown = describeOfflineOperation('/api/owner/custom-record', {});
  assert.equal(unknown.titleEn, 'Saved Record');
  assert.equal(unknown.titleEn.includes('/api/'), false);
});

test('P3-T5 RED/GREEN: LocalSqliteWriteBridge stays default-OFF with zero Worker startup, falls back cleanly when disabled or OPFS unavailable, and reuses shared OPFS Worker without closing it', async (t) => {
  const storage = createMemoryStorage();
  let clientSpawned = 0;

  const bridge = createLocalSqliteWriteBridge({
    storage,
    sharedClientResolver: () => null,
    clientFactory: () => {
      clientSpawned += 1;
      throw new Error('Must not spawn Worker while write-path flag is default-OFF');
    },
  });

  assert.equal(bridge.isEnabled(), false);
  assert.equal(storage.getItem(LOCAL_SQLITE_WRITE_PATH_FLAG_KEY), null);
  assert.equal(bridge.getSnapshot().writePathEnabled, false);
  assert.equal(bridge.getSnapshot().active, false);

  // Binding shop or enqueueing while default-OFF must be a strict no-op fallback
  await bridge.bindShop(SHOP_ID);
  const offEnqueue = await bridge.enqueueOfflineWrite({
    endpoint: '/api/owner/v2/sales',
    payload: { total: 500 },
  });
  assert.equal(offEnqueue.backend, 'fallback-indexeddb');
  assert.equal(offEnqueue.enqueued, false);
  assert.equal(clientSpawned, 0);

  // Shared OPFS-SAHPool client reuse: avoids spawning a second Worker and never closes borrowed client on detach/disable
  const sqlite = new DatabaseSync(':memory:');
  const handler = createLocalSqliteWorkerHandler({
    openDriver: () => createNodeSqliteDriver(sqlite),
  });
  t.after(() => handler.dispose());
  const sharedTransport = createMockWorkerTransport(handler);
  const sharedClient = createLocalSqliteWorkerClient({
    shopId: SHOP_ID,
    workerFactory: () => sharedTransport,
    capabilityProbe: {
      hasWorker: true,
      hasStorageGetDirectory: true,
      hasWebAssembly: true,
      crossOriginIsolated: false,
      isSecureContext: true,
    },
  });
  t.after(() => sharedClient.close());

  let closeCalls = 0;
  const origClose = sharedClient.close.bind(sharedClient);
  const wrappedSharedClient = {
    ...sharedClient,
    close() {
      closeCalls += 1;
      origClose();
    },
  };

  let extraFactoryCalls = 0;
  const sharedBridge = createLocalSqliteWriteBridge({
    storage: createMemoryStorage(),
    sharedClientResolver: (sid) => (sid === SHOP_ID ? wrappedSharedClient : null),
    clientFactory: () => {
      extraFactoryCalls += 1;
      throw new Error('Must reuse shared Worker client instead of opening a second OPFS-SAHPool Worker');
    },
  });
  sharedBridge.setEnabled(true);
  await sharedBridge.bindShop(SHOP_ID);
  assert.equal(extraFactoryCalls, 0);
  assert.equal(sharedBridge.getSnapshot().active, true);
  sharedBridge.detachClient();
  sharedBridge.setEnabled(false);
  assert.equal(closeCalls, 0, 'Detaching/disabling writeBridge must NEVER close a borrowed shadow Worker');

  // Enabling flag with unavailable OPFS degrades gracefully without throwing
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
  await unavailableBridge.bindShop(SHOP_ID);
  assert.equal(unavailableBridge.getSnapshot().active, false);
  const fallbackRes = await unavailableBridge.enqueueOfflineWrite({
    endpoint: '/api/owner/v2/sales',
    payload: { total: 500 },
  });
  assert.equal(fallbackRes.backend, 'fallback-indexeddb');
  assert.equal(fallbackRes.enqueued, false);
});

test('P3-T5 RED/GREEN: opted-in LocalSqliteWriteBridge runs chained offline enqueue -> conflict hold -> retry remap -> read-only delta sync pull -> fail-closed fallback -> logout reset', async (t) => {
  const sqlite = new DatabaseSync(':memory:');
  const handler = createLocalSqliteWorkerHandler({
    openDriver: () => createNodeSqliteDriver(sqlite),
  });
  t.after(() => handler.dispose());

  let online = false;
  let failPartyConflict = true;
  let deltaMode = 'ok';
  const calls = [];

  const storage = createMemoryStorage();
  const bridge = createLocalSqliteWriteBridge({
    storage,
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
      calls.push({ url: String(url), body });
      if (url === '/api/owner/parties' && failPartyConflict) {
        return new Response(JSON.stringify({ message: 'Duplicate customer phone number' }), {
          status: 409,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url === '/api/owner/parties') {
        return new Response(JSON.stringify({ success: true, partyId: 'PTY-000888' }), {
          status: 201,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url === '/api/owner/v2/sales') {
        return new Response(JSON.stringify({ success: true, invoiceId: 'INV-2026-0888' }), {
          status: 201,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url === '/api/owner/sync/delta') {
        if (deltaMode === 'disabled-404') {
          return new Response(JSON.stringify({ message: 'Not found' }), { status: 404 });
        }
        return new Response(
          JSON.stringify({
            success: true,
            data: {
              format: 'hisabiq-delta-sync-v1',
              shopId: SHOP_ID,
              generatedAtMs: 1797760010000,
              fullRefreshRequired: false,
              slices: {
                sales: {
                  mode: 'incremental',
                  cursor: 'v1:1797760010000:1',
                  watermarkMs: 1797760010000,
                  fullRefreshRequired: false,
                  upserts: [
                    {
                      invoiceId: 'INV-2026-0888',
                      date: '2026-12-20',
                      partyId: 'PTY-000888',
                      partyName: 'Natore Sanitary',
                      total: 6400,
                      paid: 6400,
                      due: 0,
                      status: 'Posted',
                    },
                  ],
                  deletes: [],
                },
              },
              cursors: [
                { slice: 'sales', cursor: 'v1:1797760010000:1', watermarkMs: 1797760010000 },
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

  // 1. Opt in and bind shop
  bridge.setEnabled(true);
  assert.equal(storage.getItem(LOCAL_SQLITE_WRITE_PATH_FLAG_KEY), '1');
  await bridge.bindShop(SHOP_ID);
  assert.equal(bridge.getSnapshot().active, true);

  // 2. Enqueue chained Party + Sale while offline
  const partyEnq = await bridge.enqueueOfflineWrite({
    endpoint: '/api/owner/parties',
    payload: { name: 'Natore Sanitary', phone: '01711888999' },
    localEntityRef: { localId: 'TMP-PTY-888', entityType: 'party' },
    createdAtMs: 1797760001000,
  });
  assert.equal(partyEnq.backend, 'sqlite-opfs');
  assert.equal(partyEnq.enqueued, true);

  const saleEnq = await bridge.enqueueOfflineWrite({
    dependsOnOperationId: partyEnq.operationId,
    endpoint: '/api/owner/v2/sales',
    payload: { customerId: 'TMP-PTY-888', customerName: 'Natore Sanitary', total: 6400 },
    createdAtMs: 1797760002000,
  });
  assert.equal(saleEnq.backend, 'sqlite-opfs');
  assert.equal(bridge.getSnapshot().pendingCount, 2);
  assert.equal(bridge.getSnapshot().blockedCount, 1);

  // 3. Reconnect -> parent hits 409 conflict; child stays blocked (not dispatched)
  online = true;
  const firstSync = await bridge.syncNow();
  assert.equal(firstSync.conflictCount, 1);
  assert.equal(firstSync.blockedCount, 1);
  assert.equal(calls.length, 1);
  assert.equal(bridge.getSnapshot().conflictCount, 1);

  // 4. Retry conflict -> parent succeeds with PTY-000888, child remaps to PTY-000888, delta sync pulls & stores cursor
  failPartyConflict = false;
  const retryRes = await bridge.retryConflict(partyEnq.operationId);
  assert.equal(retryRes?.syncedCount, 2);
  assert.equal(retryRes?.remappedOperationCount, 1);
  assert.equal(retryRes?.delta?.mode, 'incremental');

  const saleDispatch = calls.find((c) => c.url === '/api/owner/v2/sales');
  assert.equal(saleDispatch?.body?.customerId, 'PTY-000888');
  assert.equal(bridge.getSnapshot().pendingCount, 0);
  assert.equal(bridge.getSnapshot().conflictCount, 0);
  assert.equal(bridge.getSnapshot().lastDeltaMode, 'incremental');

  // 5. Delta endpoint returning 404 fails closed to full-refresh-fallback without throwing
  deltaMode = 'disabled-404';
  const deltaFallback = await bridge.pullDeltaSync();
  assert.equal(deltaFallback.mode, 'full-refresh-fallback');
  assert.equal(deltaFallback.fullRefreshRequired, true);
  assert.equal(bridge.getSnapshot().lastDeltaMode, 'full-refresh-fallback');

  // 6. Logout resets active bridge state cleanly
  bridge.resetOnLogout();
  assert.equal(bridge.getSnapshot().active, false);
  assert.equal(bridge.getSnapshot().pendingCount, 0);
});

test('P3-T5 RED/GREEN: OfflinePage, LocalStorageShadowCard, session bridge & live bridge wire Phase 3 toggles, bilingual conflict inspector & logout cleanup', () => {
  const shadowCardSrc = readFileSync(
    new URL('../frontend/hisabiq-ui/src/settings/LocalStorageShadowCard.tsx', import.meta.url),
    'utf8',
  );
  const offlinePageSrc = readFileSync(
    new URL('../frontend/hisabiq-ui/src/settings/magic/security/OfflinePage.tsx', import.meta.url),
    'utf8',
  );
  const sessionBridgeSrc = readFileSync(
    new URL('../frontend/hisabiq-ui/src/integration/shererp-session-bridge.ts', import.meta.url),
    'utf8',
  );
  const liveBridgeSrc = readFileSync(
    new URL('../frontend/hisabiq-ui/src/integration/local-sqlite-live-bridge.ts', import.meta.url),
    'utf8',
  );

  assert.match(shadowCardSrc, /data-local-storage-write-path-toggle/);
  assert.match(shadowCardSrc, /setLocalSqliteWritePathFlag/);
  assert.match(offlinePageSrc, /data-offline-conflict-inspector/);
  assert.match(offlinePageSrc, /describeOfflineOperation/);
  assert.match(offlinePageSrc, /subscribeLocalSqliteWritePath/);
  assert.match(offlinePageSrc, /cascadeDependents/);
  assert.match(sessionBridgeSrc, /\['deltaSyncEnabled',\s*'delta-sync'\]/);
  assert.match(liveBridgeSrc, /bindLocalSqliteWritePathShop/);
  assert.match(liveBridgeSrc, /resetLocalSqliteWritePathOnLogout/);
});
