import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import {
  LOCAL_SQLITE_SHADOW_FLAG_KEY,
  createLocalSqliteShadowCoordinator,
} from '../frontend/hisabiq-ui/src/integration/local-sqlite-shadow-coordinator.ts';
import {
  createOpfsSahPoolDriver,
} from '../frontend/hisabiq-ui/src/integration/local-sqlite-opfs-driver.ts';
import {
  createLocalSqliteWorkerHandler,
} from '../frontend/hisabiq-ui/src/integration/local-sqlite-worker-runtime.ts';
import {
  createLocalSqliteWorkerClient,
} from '../frontend/hisabiq-ui/src/integration/local-sqlite-worker-client.ts';

function createMemoryStorage() {
  const map = new Map();
  return {
    getItem(key) {
      return map.has(key) ? map.get(key) : null;
    },
    setItem(key, value) {
      map.set(String(key), String(value));
    },
    removeItem(key) {
      map.delete(String(key));
    },
  };
}

function createMockSqliteWasm() {
  const dbs = new Map();

  class MockDb {
    constructor(filename) {
      this.filename = filename;
      this.closed = false;
      this._changes = 0;
      if (!dbs.has(filename)) {
        dbs.set(filename, new DatabaseSync(':memory:'));
      }
      this._sqlite = dbs.get(filename);
    }

    exec(sqlOrOpts) {
      if (this.closed) throw new Error('Database handle is closed');
      if (typeof sqlOrOpts === 'string') {
        this._sqlite.exec(sqlOrOpts);
        this._changes = 0;
        return;
      }
      const { sql, bind, returnValue } = sqlOrOpts;
      const params = Array.isArray(bind) ? bind : [];
      if (returnValue === 'resultRows') {
        return this._sqlite.prepare(sql).all(...params);
      }
      if (params.length > 0) {
        const res = this._sqlite.prepare(sql).run(...params);
        this._changes = Number(res?.changes ?? 0);
        return;
      }
      this._sqlite.exec(sql);
      this._changes = 0;
    }

    changes() {
      return this._changes;
    }

    close() {
      this.closed = true;
    }
  }

  return {
    async sqlite3InitModule() {
      return {
        async installOpfsSAHPoolVFS() {
          return { OpfsSAHPoolDb: MockDb };
        },
      };
    },
    cleanup() {
      for (const db of dbs.values()) {
        try {
          db.close();
        } catch {
          // ignore
        }
      }
      dbs.clear();
    },
  };
}

function createInMemoryWorkerClientFactory(wasm, { supported = true } = {}) {
  const created = [];
  const factory = ({ shopId }) => {
    const handler = createLocalSqliteWorkerHandler({
      openDriver: ({ shopId: target }) =>
        createOpfsSahPoolDriver({ shopId: target, sqlite3InitModule: wasm.sqlite3InitModule }),
    });
    const listeners = new Set();
    let terminated = false;

    const transport = {
      postMessage(msg) {
        if (terminated) throw new Error('Worker terminated');
        const cloned = structuredClone(msg);
        queueMicrotask(() => {
          if (terminated) return;
          void handler.handleMessage(cloned, (reply) => {
            if (terminated) return;
            queueMicrotask(() => {
              if (terminated) return;
              for (const fn of listeners) fn({ data: structuredClone(reply) });
            });
          });
        });
      },
      addEventListener(type, fn) {
        if (type === 'message') listeners.add(fn);
      },
      removeEventListener(type, fn) {
        if (type === 'message') listeners.delete(fn);
      },
      terminate() {
        terminated = true;
        listeners.clear();
        handler.dispose();
      },
    };

    const client = createLocalSqliteWorkerClient({
      shopId,
      workerFactory: () => transport,
      capabilityProbe: {
        hasWorker: true,
        hasStorageGetDirectory: supported,
        hasWebAssembly: true,
        crossOriginIsolated: false,
        isSecureContext: true,
      },
      timeoutMs: 2000,
    });

    const record = { shopId, client, isTerminated: () => terminated };
    created.push(record);
    return client;
  };
  return { factory, created };
}

function sampleBundle(total = 12500) {
  return {
    catalog: [
      {
        id: 'P-1',
        name: 'Mirror Cabinet · মিরর ক্যাবিনেট',
        sku: 'MC-1',
        category: 'Sanitary',
        unit: 'Pcs',
        stock: 8,
        reorderLevel: 5,
        purchasePrice: 1500,
        sellingPrice: 2200,
        status: 'active',
      },
    ],
    parties: [
      {
        id: 'PTY-1',
        name: 'Dhaka Builders',
        phone: '01711112222',
        role: 'Customer',
        roles: ['Customer'],
        receivable: 2500,
        payable: 0,
        status: 'active',
      },
    ],
    sales: [
      {
        invoiceId: 'INV-1',
        date: '2026-12-19',
        partyId: 'PTY-1',
        partyName: 'Dhaka Builders',
        total,
        paid: total - 2500,
        due: 2500,
        status: 'posted',
      },
    ],
    purchases: [],
    bankAccounts: [{ id: 'CASH-1', name: 'Cash', type: 'cash', balance: 10000, status: 'active' }],
    expenses: { expenses: [] },
    settings: { businessName: 'Shermohammad Sanitary', sessionToken: 'STRIP_ME' },
  };
}

test('P2-T3 RED/GREEN: shadow-read coordinator is default-OFF and spawns zero Workers until opted in', async (t) => {
  const storage = createMemoryStorage();
  const wasm = createMockSqliteWasm();
  const { factory, created } = createInMemoryWorkerClientFactory(wasm);
  t.after(() => wasm.cleanup());

  const coordinator = createLocalSqliteShadowCoordinator({ storage, clientFactory: factory });
  assert.equal(coordinator.isEnabled(), false);

  const initialSnap = coordinator.getSnapshot();
  assert.equal(initialSnap.enabled, false);
  assert.equal(initialSnap.status, 'disabled');
  // useSyncExternalStore requires referential stability when state has not changed
  assert.equal(coordinator.getSnapshot(), initialSnap);

  const res = await coordinator.mirrorAndVerifyBundle(
    '14b0d3af-fa43-4018-8882-62b7efa90276',
    sampleBundle(),
  );
  assert.equal(res.status, 'disabled');
  assert.equal(created.length, 0, 'Must never spawn Worker while default-OFF');
});

test('P2-T3 RED/GREEN: opt-in shadow-read mirrors & verifies parity, rotates cleanly on shop switch, and wipes atomically on logout', async (t) => {
  const shopA = '11111111-1111-4111-8111-111111111111';
  const shopB = '22222222-2222-4222-8222-222222222222';
  const storage = createMemoryStorage();
  const wasm = createMockSqliteWasm();
  const { factory, created } = createInMemoryWorkerClientFactory(wasm);
  t.after(() => wasm.cleanup());

  const coordinator = createLocalSqliteShadowCoordinator({ storage, clientFactory: factory });
  const events = [];
  const unsubscribe = coordinator.subscribe(() => {
    events.push(coordinator.getSnapshot());
  });
  t.after(() => unsubscribe());

  // 1. Enable shadow-read mode (persisted in storage)
  coordinator.setEnabled(true);
  assert.equal(coordinator.isEnabled(), true);
  assert.equal(storage.getItem(LOCAL_SQLITE_SHADOW_FLAG_KEY), '1');
  assert.equal(coordinator.getSnapshot().status, 'idle');

  // 2. Mirror + parity check for Shop A
  const snapA = await coordinator.mirrorAndVerifyBundle(shopA, sampleBundle(12500), {
    syncedAtMs: 1797660000000,
  });
  assert.equal(snapA.status, 'ready');
  assert.equal(snapA.shopId, shopA);
  assert.equal(snapA.vfs, 'opfs-sahpool');
  assert.equal(snapA.parityMatched, true);
  assert.equal(snapA.mismatchCount, 0);
  assert.equal(snapA.lastSyncedAtMs, 1797660000000);
  assert.equal(snapA.counts?.products, 1);
  assert.equal(snapA.counts?.sales, 1);
  assert.equal(created.length, 1);

  // 3. Switching to Shop B closes Shop A's Worker before opening Shop B's isolated Worker
  const snapB = await coordinator.mirrorAndVerifyBundle(shopB, sampleBundle(18000), {
    syncedAtMs: 1797660060000,
  });
  assert.equal(snapB.status, 'ready');
  assert.equal(snapB.shopId, shopB);
  assert.equal(snapB.parityMatched, true);
  assert.equal(created.length, 2);
  assert.equal(created[0].isTerminated(), true, 'Shop A Worker must terminate on shop switch');
  assert.equal(created[1].isTerminated(), false);

  // 4. Logout wipes Shop B data, terminates Worker, and resets diagnostics
  await coordinator.wipeOnLogout();
  assert.equal(created[1].isTerminated(), true, 'Active Worker must terminate on logout');
  const afterLogout = coordinator.getSnapshot();
  assert.equal(afterLogout.status, 'idle');
  assert.equal(afterLogout.shopId, null);
  assert.equal(afterLogout.lastSyncedAtMs, null);
  assert.equal(afterLogout.counts, null);
  assert.ok(events.length >= 3);

  // 5. Disabling clears flag cleanly
  coordinator.setEnabled(false);
  assert.equal(storage.getItem(LOCAL_SQLITE_SHADOW_FLAG_KEY), null);
  assert.equal(coordinator.getSnapshot().status, 'disabled');
});

test('P2-T3 RED/GREEN: coordinator degrades gracefully on unsupported OPFS, drift, invalid shopId, or throwing client without blocking UI/logout', async (t) => {
  const storage = createMemoryStorage();
  const wasm = createMockSqliteWasm();
  const { factory: fallbackFactory } = createInMemoryWorkerClientFactory(wasm, { supported: false });
  t.after(() => wasm.cleanup());

  // 1. Unsupported OPFS degrades cleanly to status='fallback'
  const fallbackCoord = createLocalSqliteShadowCoordinator({
    storage,
    clientFactory: fallbackFactory,
  });
  fallbackCoord.setEnabled(true);
  const fb = await fallbackCoord.mirrorAndVerifyBundle(
    '14b0d3af-fa43-4018-8882-62b7efa90276',
    sampleBundle(),
  );
  assert.equal(fb.status, 'fallback');
  assert.equal(fb.vfs, 'fallback-indexeddb');

  // 2. Invalid shopId fails closed without throwing
  const badShop = await fallbackCoord.mirrorAndVerifyBundle('../evil', sampleBundle());
  assert.equal(badShop.status, 'error');
  assert.match(badShop.lastError || '', /Invalid shopId/i);

  // 3. Parity drift is surfaced cleanly as status='drift'
  let wipedAttempted = false;
  let closedCalled = false;
  const driftCoord = createLocalSqliteShadowCoordinator({
    storage,
    clientFactory: ({ shopId }) => ({
      shopId,
      filename: `hisabiq-shop-${shopId}.sqlite3`,
      available: true,
      vfs: 'opfs-sahpool',
      unavailableReason: null,
      async init() {},
      async mirrorRawBundle() {
        return {
          shopId,
          filename: `hisabiq-shop-${shopId}.sqlite3`,
          schemaVersion: 1,
          syncedAtMs: 1797661000000,
          counts: { products: 1, parties: 1, sales: 1, purchases: 0, bankAccounts: 1, expenses: 0, settings: 1 },
        };
      },
      async queryDashboardSummary() { throw new Error('unused'); },
      async queryProducts() { return []; },
      async queryParties() { return []; },
      async queryReportsSummary() { throw new Error('unused'); },
      async compareShadowReadParity() {
        return {
          status: 'ok',
          matched: false,
          mismatches: [{ field: 'totalSalesAmount', expected: 12500, actual: 12000 }],
          latencyMs: 4,
          counts: { products: 1, parties: 1, sales: 1, purchases: 0 },
        };
      },
      async wipeShopData() {
        wipedAttempted = true;
        throw new Error('Simulated OPFS wipe failure');
      },
      close() {
        closedCalled = true;
      },
    }),
  });
  driftCoord.setEnabled(true);
  const driftSnap = await driftCoord.mirrorAndVerifyBundle(
    '14b0d3af-fa43-4018-8882-62b7efa90276',
    sampleBundle(),
  );
  assert.equal(driftSnap.status, 'drift');
  assert.equal(driftSnap.parityMatched, false);
  assert.equal(driftSnap.mismatchCount, 1);

  // 4. Logout wipe never throws even when wipeShopData rejects, and still closes the client
  await driftCoord.wipeOnLogout();
  assert.equal(wipedAttempted, true);
  assert.equal(closedCalled, true);
  assert.equal(driftCoord.getSnapshot().shopId, null);
});

test('P2-T3 QA-05 concurrency: in-flight mirror cancelled by logout or disable never overwrites reset state', async () => {
  const storage = createMemoryStorage();
  const shopId = '14b0d3af-fa43-4018-8882-62b7efa90276';
  let releaseInit = null;

  const coord = createLocalSqliteShadowCoordinator({
    storage,
    clientFactory: ({ shopId: id }) => ({
      shopId: id,
      filename: `hisabiq-shop-${id}.sqlite3`,
      available: true,
      vfs: 'opfs-sahpool',
      unavailableReason: null,
      init() {
        return new Promise((resolve) => {
          releaseInit = resolve;
        });
      },
      async mirrorRawBundle() {
        return {
          shopId: id,
          filename: `hisabiq-shop-${id}.sqlite3`,
          schemaVersion: 1,
          syncedAtMs: 1797662000000,
          counts: { products: 1, parties: 1, sales: 1, purchases: 0, bankAccounts: 1, expenses: 0, settings: 1 },
        };
      },
      async queryDashboardSummary() { throw new Error('unused'); },
      async queryProducts() { return []; },
      async queryParties() { return []; },
      async queryReportsSummary() { throw new Error('unused'); },
      async compareShadowReadParity() {
        return {
          status: 'ok',
          matched: true,
          mismatches: [],
          latencyMs: 2,
          counts: { products: 1, parties: 1, sales: 1, purchases: 0 },
        };
      },
      async wipeShopData() {},
      close() {},
    }),
  });

  coord.setEnabled(true);
  const inFlight = coord.mirrorAndVerifyBundle(shopId, sampleBundle());
  assert.equal(coord.getSnapshot().status, 'syncing');

  // User disables shadow mirror while init() is still awaiting
  coord.setEnabled(false);
  assert.equal(coord.getSnapshot().status, 'disabled');
  assert.equal(coord.getSnapshot().enabled, false);

  // Stale init resolves after disable -> must NOT emit 'ready' or 'error'
  releaseInit();
  await inFlight;
  assert.equal(coord.getSnapshot().status, 'disabled');
  assert.equal(coord.getSnapshot().enabled, false);
  assert.equal(coord.getSnapshot().shopId, null);

  // Same race during wipeOnLogout() while enabled
  coord.setEnabled(true);
  const inFlightLogout = coord.mirrorAndVerifyBundle(shopId, sampleBundle());
  await coord.wipeOnLogout();
  releaseInit();
  await inFlightLogout;
  assert.equal(coord.getSnapshot().status, 'idle');
  assert.equal(coord.getSnapshot().shopId, null);
});

test('P2-T3 UI contract: LocalStorageShadowCard uses shared SettingCard/Switch/StatusBadge and exposes zero developer jargon', () => {
  const cardSrc = readFileSync(
    new URL('../frontend/hisabiq-ui/src/settings/LocalStorageShadowCard.tsx', import.meta.url),
    'utf8',
  );

  assert.match(cardSrc, /useSyncExternalStore/);
  assert.match(cardSrc, /SettingCard/);
  assert.match(cardSrc, /StatusBadge/);
  assert.match(cardSrc, /Switch/);
  assert.match(cardSrc, /setLocalSqliteShadowFlag/);
  assert.match(cardSrc, /data-local-storage-shadow-card/);

  // Strip full single-line and multi-line ES import statements before scanning user-facing JSX/body
  const bodyWithoutImports = cardSrc.replace(/^import[\s\S]*?from\s+['"][^'"]+['"];?\s*$/gm, '');

  for (const forbidden of [
    /Cloudflare/i,
    /\bWorker\b/,
    /\bR2\b/,
    /\bD1\b/,
    /\bIndexedDB\b/i,
    /\bOPFS\b/,
    /\bSAHPool\b/i,
    /\bSQLite\b/i,
    /\bSherERP\b/,
    /\bHBR2\b/,
  ]) {
    assert.doesNotMatch(
      bodyWithoutImports,
      forbidden,
      `LocalStorageShadowCard must not expose internal jargon matching ${forbidden}`,
    );
  }
});
