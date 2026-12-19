import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import {
  createLocalSqliteLiveBridge,
} from '../frontend/hisabiq-ui/src/integration/local-sqlite-live-bridge.ts';
import {
  createLocalSqliteReadHydrator,
} from '../frontend/hisabiq-ui/src/integration/local-sqlite-read-hydrator.ts';
import {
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

function createInMemoryWorkerClientFactory(wasm) {
  const created = [];
  let mirrorCalls = 0;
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
        if (msg?.method === 'mirrorRawBundle') {
          mirrorCalls += 1;
        }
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
        hasStorageGetDirectory: true,
        hasWebAssembly: true,
        crossOriginIsolated: false,
        isSecureContext: true,
      },
      timeoutMs: 2000,
    });

    created.push({ shopId, client, isTerminated: () => terminated });
    return client;
  };
  return { factory, created, getMirrorCalls: () => mirrorCalls };
}

function sampleBundle() {
  return {
    catalog: [
      {
        id: 'PROD-501',
        name: 'Star Ceramic 12x12 · স্টার সিরামিক',
        sku: 'ST-1212',
        category: 'Tiles',
        unit: 'Box',
        stock: 5,
        reorderLevel: 8,
        purchasePrice: 600,
        sellingPrice: 820,
        status: 'active',
      },
    ],
    parties: [
      {
        id: 'PTY-501',
        name: 'Padma Sanitary · পদ্মা স্যানিটারি',
        phone: '01733000999',
        role: 'Customer',
        roles: ['Customer'],
        receivable: 4500,
        payable: 0,
        status: 'active',
      },
    ],
    sales: [
      {
        invoiceId: 'INV-501',
        date: '2026-12-19',
        partyId: 'PTY-501',
        partyName: 'Padma Sanitary · পদ্মা স্যানিটারি',
        total: 16400,
        paid: 11900,
        due: 4500,
        status: 'posted',
      },
    ],
    purchases: [
      {
        purchaseId: 'PUR-501',
        date: '2026-12-19',
        supplierId: 'SUP-501',
        supplierName: 'Padma Ceramics',
        total: 20000,
        paid: 20000,
        due: 0,
        status: 'posted',
      },
    ],
    bankAccounts: [
      { id: 'CASH-501', name: 'Shop Cash', type: 'cash', balance: 28000, status: 'active' },
    ],
    expenses: {
      expenses: [
        { expenseId: 'EXP-501', date: '2026-12-19', category: 'Delivery', amount: 800, status: 'active' },
      ],
    },
    settings: { businessName: 'Shermohammad Sanitary', sessionToken: 'NEVER_STORE' },
  };
}

test('P2-T5 RED/GREEN: LocalSqliteReadHydrator exposes referentially stable snapshot & subscribe for useSyncExternalStore', (t) => {
  const storage = createMemoryStorage();
  const coordinator = createLocalSqliteShadowCoordinator({ storage });
  const hydrator = createLocalSqliteReadHydrator({ coordinator, storage });
  t.after(() => hydrator.dispose());

  const snap0 = hydrator.getSnapshot();
  assert.deepEqual(snap0, { cutoverEnabled: false, circuitOpen: false });
  assert.equal(hydrator.getSnapshot(), snap0, 'Snapshot must be referentially stable when unchanged');

  const updates = [];
  const unsub = hydrator.subscribe(() => {
    updates.push(hydrator.getSnapshot());
  });
  t.after(() => unsub());

  hydrator.setCutoverEnabled(true);
  assert.equal(updates.length, 1);
  assert.deepEqual(hydrator.getSnapshot(), { cutoverEnabled: true, circuitOpen: false });

  // No-op write does not emit duplicate notification
  hydrator.setCutoverEnabled(true);
  assert.equal(updates.length, 1);

  hydrator.setCutoverEnabled(false);
  assert.equal(updates.length, 2);
  assert.deepEqual(hydrator.getSnapshot(), { cutoverEnabled: false, circuitOpen: false });
});

test('P2-T5 RED/GREEN: Live bridge is default-OFF, deduplicates rapid identical mirrors, serves offline-first reads, and cleans up safely on logout', async (t) => {
  const shopId = '14b0d3af-fa43-4018-8882-62b7efa90276';
  const storage = createMemoryStorage();
  const wasm = createMockSqliteWasm();
  const { factory, created, getMirrorCalls } = createInMemoryWorkerClientFactory(wasm);
  t.after(() => wasm.cleanup());

  const coordinator = createLocalSqliteShadowCoordinator({ storage, clientFactory: factory });
  const hydrator = createLocalSqliteReadHydrator({ coordinator, storage });
  const bridge = createLocalSqliteLiveBridge({ coordinator, hydrator });
  t.after(() => hydrator.dispose());

  // 1. Default-OFF spawns zero Workers
  const offMirror = await bridge.onLiveBundlePersisted({
    shopId,
    bundle: sampleBundle(),
    syncedAtMs: 1797680000000,
  });
  assert.equal(offMirror.status, 'disabled');
  assert.equal(offMirror.deduped, false);
  assert.equal(created.length, 0);

  // 2. Enable shadow mirror + cutover
  coordinator.setEnabled(true);
  hydrator.setCutoverEnabled(true);

  const first = await bridge.onLiveBundlePersisted({
    shopId,
    bundle: sampleBundle(),
    syncedAtMs: 1797680000000,
  });
  assert.equal(first.status, 'ready');
  assert.equal(first.deduped, false);
  assert.equal(getMirrorCalls(), 1);

  // 3. Duplicate notification with exact same (shopId, syncedAtMs) is coalesced without redundant Worker write
  const dup = await bridge.onLiveBundlePersisted({
    shopId,
    bundle: sampleBundle(),
    syncedAtMs: 1797680000000,
  });
  assert.equal(dup.status, 'ready');
  assert.equal(dup.deduped, true);
  assert.equal(getMirrorCalls(), 1);

  // 4. All 4 offline-first bridge readers serve directly from Local SQLite
  const dash = await bridge.hydrateOfflineDashboardSummary(shopId, () => {
    throw new Error('Should not hit fallback');
  });
  assert.equal(dash.source, 'local-sqlite');
  assert.equal(dash.data.totalSalesAmount, 16400);
  assert.equal(dash.data.totalBankBalance, 28000);

  const prods = await bridge.hydrateOfflineProducts(shopId, { search: 'স্টার' }, () => {
    throw new Error('Should not hit fallback');
  });
  assert.equal(prods.source, 'local-sqlite');
  assert.equal(prods.data.length, 1);
  assert.equal(prods.data[0].id, 'PROD-501');

  const parties = await bridge.hydrateOfflineParties(shopId, { search: 'পদ্মা', dueOnly: true }, () => {
    throw new Error('Should not hit fallback');
  });
  assert.equal(parties.source, 'local-sqlite');
  assert.equal(parties.data.length, 1);
  assert.equal(parties.data[0].id, 'PTY-501');

  const report = await bridge.hydrateOfflineReportsSummary(
    shopId,
    { fromDate: '2026-12-19', toDate: '2026-12-19' },
    () => {
      throw new Error('Should not hit fallback');
    },
  );
  assert.equal(report.source, 'local-sqlite');
  assert.equal(report.data.salesTotal, 16400);
  assert.equal(report.data.expensesTotal, 800);

  // 5. Invalid payload / shopId never throws into live store callers
  const malformed = await bridge.onLiveBundlePersisted({
    shopId: '../bad',
    bundle: null,
    syncedAtMs: 1797680001000,
  });
  assert.equal(malformed.status, 'error');

  // 6. Logout wipes local SQLite data, terminates Worker, clears dedup token, and never throws
  await bridge.onSessionLogout();
  assert.equal(created[0].isTerminated(), true);
  assert.equal(coordinator.getSnapshot().shopId, null);

  const afterLogout = await bridge.hydrateOfflineDashboardSummary(shopId, async () => ({
    fromFallback: true,
  }));
  assert.equal(afterLogout.source, 'indexeddb-fallback');
  assert.equal(afterLogout.data.fromFallback, true);

  // Re-persisting the same syncedAtMs after logout is NOT deduped (fresh mirror runs)
  const freshAfterLogout = await bridge.onLiveBundlePersisted({
    shopId,
    bundle: sampleBundle(),
    syncedAtMs: 1797680000000,
  });
  assert.equal(freshAfterLogout.status, 'ready');
  assert.equal(freshAfterLogout.deduped, false);
  assert.equal(getMirrorCalls(), 2);
});

test('P2-T5 UI contract: LocalStorageShadowCard exposes opt-in fast offline read toggle cleanly without developer jargon', () => {
  const cardSrc = readFileSync(
    new URL('../frontend/hisabiq-ui/src/settings/LocalStorageShadowCard.tsx', import.meta.url),
    'utf8',
  );

  assert.match(cardSrc, /getLocalSqliteReadCutoverSnapshot/);
  assert.match(cardSrc, /subscribeLocalSqliteReadCutover/);
  assert.match(cardSrc, /setLocalSqliteReadCutoverFlag/);
  assert.match(cardSrc, /data-local-storage-cutover-toggle/);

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
