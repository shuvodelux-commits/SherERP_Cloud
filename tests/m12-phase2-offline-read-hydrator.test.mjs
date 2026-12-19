import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import {
  LOCAL_SQLITE_READ_CUTOVER_FLAG_KEY,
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
  LocalSqliteWorkerTimeoutError,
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
        async installOpfsSAHPoolVfs() {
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
  return { factory, created };
}

function buildSampleBundle() {
  return {
    catalog: [
      {
        id: 'PROD-1',
        name: 'RAK Glossy Tile · আরএকে গ্লসি টাইলস',
        sku: 'RAK-100',
        category: 'Tiles',
        unit: 'Box',
        stock: 3,
        reorderLevel: 10,
        purchasePrice: 900,
        sellingPrice: 1200,
        status: 'active',
      },
      {
        id: 'PROD-2',
        name: 'Concealed Shower Mixer',
        sku: 'SHW-200',
        category: 'Sanitary',
        unit: 'Pcs',
        stock: 20,
        reorderLevel: 4,
        purchasePrice: 1500,
        sellingPrice: 2100,
        status: 'active',
      },
    ],
    parties: [
      {
        id: 'PTY-1',
        name: 'Jamuna Sanitary · যমুনা স্যানিটারি',
        phone: '01711998877',
        role: 'Customer',
        roles: ['Customer', 'Supplier'],
        receivable: 12000,
        payable: 5000,
        status: 'active',
      },
    ],
    sales: [
      {
        invoiceId: 'INV-1',
        date: '2026-12-19',
        partyId: 'PTY-1',
        partyName: 'Jamuna Sanitary · যমুনা স্যানিটারি',
        total: 18000,
        paid: 6000,
        due: 12000,
        status: 'posted',
      },
    ],
    purchases: [
      {
        purchaseId: 'PUR-1',
        date: '2026-12-18',
        supplierId: 'PTY-1',
        supplierName: 'Jamuna Sanitary · যমুনা স্যানিটারি',
        total: 25000,
        paid: 20000,
        due: 5000,
        status: 'posted',
      },
    ],
    bankAccounts: [
      { id: 'ACC-1', name: 'Main Cash', type: 'cash', balance: 44000, status: 'active' },
    ],
    expenses: {
      expenses: [
        { expenseId: 'EXP-1', date: '2026-12-19', category: 'Transport', amount: 1500, status: 'active' },
      ],
    },
    settings: { businessName: 'Shermohammad Sanitary' },
  };
}

test('P2-T4 RED/GREEN: read-first hydrator is default-OFF and serves Dashboard, Products, Parties & Reports from local SQLite when opted in and parity-verified', async (t) => {
  const shopId = '14b0d3af-fa43-4018-8882-62b7efa90276';
  const storage = createMemoryStorage();
  const wasm = createMockSqliteWasm();
  const { factory } = createInMemoryWorkerClientFactory(wasm);
  t.after(() => wasm.cleanup());

  const coordinator = createLocalSqliteShadowCoordinator({ storage, clientFactory: factory });
  const hydrator = createLocalSqliteReadHydrator({ coordinator, storage });

  // 1. Default-OFF cutover flag always uses IndexedDB fallback
  assert.equal(hydrator.isCutoverEnabled(), false);
  let fallbackCalls = 0;
  const offDash = await hydrator.readDashboardSummaryOfflineFirst(shopId, async () => {
    fallbackCalls += 1;
    return { sourceTag: 'from-idb', productCount: 2 };
  });
  assert.equal(offDash.source, 'indexeddb-fallback');
  assert.equal(offDash.fallbackReason, 'cutover-disabled');
  assert.equal(offDash.data.sourceTag, 'from-idb');
  assert.equal(fallbackCalls, 1);

  // 2. Enable shadow mirror + cutover flag, mirror & verify bundle
  coordinator.setEnabled(true);
  hydrator.setCutoverEnabled(true);
  assert.equal(storage.getItem(LOCAL_SQLITE_READ_CUTOVER_FLAG_KEY), '1');

  // Before mirror completes, falls back cleanly
  const beforeMirror = await hydrator.readDashboardSummaryOfflineFirst(shopId, async () => ({
    productCount: 99,
  }));
  assert.equal(beforeMirror.source, 'indexeddb-fallback');
  assert.equal(beforeMirror.fallbackReason, 'mirror-not-ready');

  const mirrored = await coordinator.mirrorAndVerifyBundle(shopId, buildSampleBundle(), {
    syncedAtMs: 1797670000000,
  });
  assert.equal(mirrored.status, 'ready');
  assert.equal(mirrored.parityMatched, true);

  // 3. All 4 read paths now serve directly from Local SQLite (fallback NOT called)
  let unexpectedFallback = false;
  const failIfFallback = async () => {
    unexpectedFallback = true;
    throw new Error('Fallback should not run when SQLite is verified & ready');
  };

  const dash = await hydrator.readDashboardSummaryOfflineFirst(shopId, failIfFallback);
  assert.equal(dash.source, 'local-sqlite');
  assert.equal(dash.fallbackReason, null);
  assert.equal(dash.data.productCount, 2);
  assert.equal(dash.data.lowStockCount, 1);
  assert.equal(dash.data.totalSalesAmount, 18000);
  assert.equal(dash.data.totalBankBalance, 44000);

  const products = await hydrator.readProductsOfflineFirst(
    shopId,
    { search: 'গ্লসি', lowStockOnly: true },
    failIfFallback,
  );
  assert.equal(products.source, 'local-sqlite');
  assert.equal(products.data.length, 1);
  assert.equal(products.data[0].id, 'PROD-1');

  const parties = await hydrator.readPartiesOfflineFirst(
    shopId,
    { role: 'Supplier', search: 'যমুনা', dueOnly: true },
    failIfFallback,
  );
  assert.equal(parties.source, 'local-sqlite');
  assert.equal(parties.data.length, 1);
  assert.equal(parties.data[0].id, 'PTY-1');

  const report = await hydrator.readReportsSummaryOfflineFirst(
    shopId,
    { fromDate: '2026-12-19', toDate: '2026-12-19' },
    failIfFallback,
  );
  assert.equal(report.source, 'local-sqlite');
  assert.equal(report.data.salesTotal, 18000);
  assert.equal(report.data.expensesTotal, 1500);
  assert.equal(report.data.netOperatingFlow, 16500);
  assert.equal(unexpectedFallback, false);

  // 4. Cross-shop read immediately falls back (never leaks Shop A data to Shop B)
  const otherShop = '22222222-2222-4222-8222-222222222222';
  const crossShop = await hydrator.readDashboardSummaryOfflineFirst(otherShop, async () => ({
    productCount: 0,
  }));
  assert.equal(crossShop.source, 'indexeddb-fallback');
  assert.equal(crossShop.fallbackReason, 'shop-mismatch');

  // 5. Explicit clearMirror() wipes local SQLite data, terminates Worker, keeps toggle enabled, and routes reads to fallback
  await coordinator.clearMirror();
  assert.equal(coordinator.isEnabled(), true);
  assert.equal(coordinator.getSnapshot().status, 'idle');
  assert.equal(coordinator.getSnapshot().lastSyncedAtMs, null);
  const afterClear = await hydrator.readDashboardSummaryOfflineFirst(shopId, async () => ({
    productCount: 2,
  }));
  assert.equal(afterClear.source, 'indexeddb-fallback');
  assert.equal(afterClear.fallbackReason, 'mirror-not-ready');
});

test('P2-T4 RED/GREEN: circuit breaker auto-demotes on SQLite error/drift and recovers on next verified mirror', async () => {
  const shopId = '14b0d3af-fa43-4018-8882-62b7efa90276';
  const storage = createMemoryStorage();
  let shouldThrowRead = false;
  let queryCalls = 0;

  const coordinator = createLocalSqliteShadowCoordinator({
    storage,
    clientFactory: ({ shopId: id }) => ({
      shopId: id,
      filename: `hisabiq-shop-${id}.sqlite3`,
      available: true,
      vfs: 'opfs-sahpool',
      unavailableReason: null,
      async init() {},
      async mirrorRawBundle(_b, opts = {}) {
        return {
          shopId: id,
          filename: `hisabiq-shop-${id}.sqlite3`,
          schemaVersion: 1,
          syncedAtMs: opts.syncedAtMs ?? Date.now(),
          counts: { products: 1, parties: 1, sales: 1, purchases: 0, bankAccounts: 1, expenses: 0, settings: 1 },
        };
      },
      async queryDashboardSummary() {
        queryCalls += 1;
        if (shouldThrowRead) {
          throw new Error('OPFS read failed');
        }
        return {
          productCount: 1,
          activeProductCount: 1,
          lowStockCount: 0,
          totalStockValue: 900,
          partyCount: 1,
          totalReceivable: 0,
          totalPayable: 0,
          salesCount: 1,
          totalSalesAmount: 1000,
          totalSalesDue: 0,
          purchaseCount: 0,
          totalPurchaseAmount: 0,
          totalExpenseAmount: 0,
          totalBankBalance: 1000,
        };
      },
      async queryProducts() { return []; },
      async queryParties() { return []; },
      async queryReportsSummary() {
        return {
          fromDate: null,
          toDate: null,
          salesCount: 0,
          salesTotal: 0,
          purchasesCount: 0,
          purchasesTotal: 0,
          expensesCount: 0,
          expensesTotal: 0,
          netOperatingFlow: 0,
        };
      },
      async compareShadowReadParity() {
        return {
          status: 'ok',
          matched: true,
          mismatches: [],
          latencyMs: 1,
          counts: { products: 1, parties: 1, sales: 1, purchases: 0 },
        };
      },
      async wipeShopData() {},
      close() {},
    }),
  });

  const hydrator = createLocalSqliteReadHydrator({ coordinator, storage });
  coordinator.setEnabled(true);
  hydrator.setCutoverEnabled(true);
  await coordinator.mirrorAndVerifyBundle(shopId, buildSampleBundle(), { syncedAtMs: 1797671000000 });

  // Inject read failure -> falls back cleanly AND trips circuit breaker
  shouldThrowRead = true;
  const firstFail = await hydrator.readDashboardSummaryOfflineFirst(shopId, async () => ({ fallback: true }));
  assert.equal(firstFail.source, 'indexeddb-fallback');
  assert.equal(firstFail.fallbackReason, 'sqlite-read-error');
  assert.equal(queryCalls, 1);

  // Subsequent read skips SQLite immediately while circuit is open
  const secondRead = await hydrator.readDashboardSummaryOfflineFirst(shopId, async () => ({ fallback: true }));
  assert.equal(secondRead.source, 'indexeddb-fallback');
  assert.equal(secondRead.fallbackReason, 'circuit-open');
  assert.equal(queryCalls, 1, 'Circuit breaker must avoid hammering a failing Worker');

  // Fresh verified mirror resets circuit breaker and restores SQLite reads
  shouldThrowRead = false;
  await coordinator.mirrorAndVerifyBundle(shopId, buildSampleBundle(), { syncedAtMs: 1797672000000 });
  const recovered = await hydrator.readDashboardSummaryOfflineFirst(shopId, async () => ({ fallback: true }));
  assert.equal(recovered.source, 'local-sqlite');
  assert.equal(recovered.data.totalSalesAmount, 1000);
  assert.equal(queryCalls, 2);
});

test('P2-T4 RED/GREEN: LocalSqliteWorkerClient recycles wedged Worker on timeout so next call spawns a fresh Worker', async () => {
  const shopId = '14b0d3af-fa43-4018-8882-62b7efa90276';
  let spawnCount = 0;
  let firstTerminated = false;

  const client = createLocalSqliteWorkerClient({
    shopId,
    workerFactory: () => {
      spawnCount += 1;
      const mySpawn = spawnCount;
      const listeners = new Set();
      return {
        postMessage(msg) {
          if (mySpawn === 1) {
            // First Worker is wedged and never replies
            return;
          }
          queueMicrotask(() => {
            for (const fn of listeners) {
              fn({
                data: {
                  id: msg.id,
                  ok: true,
                  result: { productCount: 5 },
                },
              });
            }
          });
        },
        addEventListener(type, fn) {
          if (type === 'message') listeners.add(fn);
        },
        removeEventListener(type, fn) {
          if (type === 'message') listeners.delete(fn);
        },
        terminate() {
          if (mySpawn === 1) firstTerminated = true;
          listeners.clear();
        },
      };
    },
    capabilityProbe: {
      hasWorker: true,
      hasStorageGetDirectory: true,
      hasWebAssembly: true,
      crossOriginIsolated: false,
      isSecureContext: true,
    },
    timeoutMs: 25,
  });

  await assert.rejects(
    client.queryDashboardSummary(),
    (err) => err instanceof LocalSqliteWorkerTimeoutError,
  );
  assert.equal(firstTerminated, true, 'Wedged Worker must be terminated on timeout');

  // Next call automatically spawns Worker #2 and succeeds
  const recovered = await client.queryDashboardSummary();
  assert.equal(spawnCount, 2);
  assert.equal(recovered.productCount, 5);
  client.close();
});

test('P2-T4 UI contract: LocalStorageShadowCard exposes clear-mirror button without any internal developer jargon', () => {
  const cardSrc = readFileSync(
    new URL('../frontend/hisabiq-ui/src/settings/LocalStorageShadowCard.tsx', import.meta.url),
    'utf8',
  );
  assert.match(cardSrc, /clearLocalSqliteShadowMirror/);
  assert.match(cardSrc, /data-local-storage-shadow-clear/);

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
    assert.doesNotMatch(bodyWithoutImports, forbidden);
  }
});
