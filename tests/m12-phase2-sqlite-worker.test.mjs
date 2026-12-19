import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import {
  DEFAULT_OPFS_SAHPOOL_DIRECTORY,
  createOpfsSahPoolDriver,
} from '../frontend/hisabiq-ui/src/integration/local-sqlite-opfs-driver.ts';
import {
  createLocalSqliteWorkerHandler,
} from '../frontend/hisabiq-ui/src/integration/local-sqlite-worker-runtime.ts';
import {
  createLocalSqliteWorkerClient,
  LocalSqliteWorkerTimeoutError,
} from '../frontend/hisabiq-ui/src/integration/local-sqlite-worker-client.ts';

/**
 * Simulates `@sqlite.org/sqlite-wasm`'s `installOpfsSAHPoolVfs()` + `OpfsSAHPoolDb`
 * backed by real `node:sqlite` so P2-T2 tests execute real SQL statements through
 * the exact `sqlite-wasm` object-mode `exec()` / `changes()` / `close()` / `unlink()` API.
 */
function createMockSqliteWasmModule() {
  const persistedDbs = new Map();
  const openedFiles = [];
  const unlinkedFiles = [];
  let installOptions = null;

  class MockOpfsSahPoolDb {
    constructor(filename) {
      this.filename = filename;
      this.closed = false;
      this._lastChanges = 0;
      openedFiles.push(filename);
      if (!persistedDbs.has(filename)) {
        persistedDbs.set(filename, new DatabaseSync(':memory:'));
      }
      this._sqlite = persistedDbs.get(filename);
    }

    exec(sqlOrOpts) {
      if (this.closed) throw new Error('Database handle is closed');
      if (typeof sqlOrOpts === 'string') {
        this._sqlite.exec(sqlOrOpts);
        this._lastChanges = 0;
        return;
      }
      const { sql, bind, returnValue } = sqlOrOpts;
      const params = Array.isArray(bind) ? bind : [];
      if (returnValue === 'resultRows') {
        const stmt = this._sqlite.prepare(sql);
        return stmt.all(...params);
      }
      if (params.length > 0) {
        const stmt = this._sqlite.prepare(sql);
        const res = stmt.run(...params);
        this._lastChanges = Number(res?.changes ?? 0);
        return;
      }
      this._sqlite.exec(sql);
      this._lastChanges = 0;
    }

    changes() {
      return this._lastChanges;
    }

    close() {
      this.closed = true;
    }
  }

  async function sqlite3InitModule() {
    return {
      async installOpfsSAHPoolVfs(opts) {
        installOptions = opts;
        return {
          OpfsSAHPoolDb: MockOpfsSahPoolDb,
          unlink(filename) {
            unlinkedFiles.push(filename);
            const existing = persistedDbs.get(filename);
            if (existing) {
              try {
                existing.close();
              } catch {
                // ignore
              }
              persistedDbs.delete(filename);
            }
            return true;
          },
        };
      },
    };
  }

  return {
    sqlite3InitModule,
    getInstallOptions: () => installOptions,
    openedFiles,
    unlinkedFiles,
    cleanup() {
      for (const db of persistedDbs.values()) {
        try {
          db.close();
        } catch {
          // ignore
        }
      }
      persistedDbs.clear();
    },
  };
}

/**
 * In-memory paired Worker <-> Main-Thread transport for testing Dedicated Worker RPC
 * without requiring browser globals.
 */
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

  const clientSideWorker = {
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
    emitCrash(message) {
      for (const fn of errorListeners) {
        fn({ message });
      }
    },
    isTerminated: () => terminated,
  };

  return clientSideWorker;
}

function buildSampleBundle() {
  return {
    catalog: [
      {
        id: 'PROD-101',
        name: 'Mirpur Ceramic 16x16 · মিরপুর সিরামিক',
        sku: 'MC-1616',
        category: 'Tiles',
        unit: 'Box',
        stock: 6,
        reorderLevel: 10,
        purchasePrice: 750,
        sellingPrice: 980,
        status: 'active',
      },
    ],
    parties: [
      {
        id: 'PTY-101',
        name: 'Karim Traders · করিম ট্রেডার্স',
        phone: '01722000111',
        role: 'Customer',
        roles: ['Customer'],
        receivable: 9200,
        payable: 0,
        status: 'active',
      },
    ],
    sales: [
      {
        invoiceId: 'INV-101',
        date: '2026-12-19',
        partyId: 'PTY-101',
        partyName: 'Karim Traders · করিম ট্রেডার্স',
        total: 14200,
        paid: 5000,
        due: 9200,
        status: 'posted',
      },
    ],
    purchases: [
      {
        purchaseId: 'PUR-101',
        date: '2026-12-18',
        supplierId: 'SUP-1',
        supplierName: 'Dhaka Sanitary Depot',
        total: 30000,
        paid: 30000,
        due: 0,
        status: 'posted',
      },
    ],
    bankAccounts: [
      { id: 'CASH-1', name: 'Counter Cash', type: 'cash', balance: 15000, status: 'active' },
    ],
    expenses: {
      expenses: [
        { expenseId: 'EXP-1', date: '2026-12-19', category: 'Rent', amount: 1200, status: 'active' },
      ],
    },
    settings: {
      businessName: 'Shermohammad Sanitary',
      sessionToken: 'SHOULD_BE_STRIPPED',
    },
  };
}

test('P2-T2 RED/GREEN: createOpfsSahPoolDriver opens shop-scoped OPFS-SAHPool filename, runs parameterized SQL, normalizes plain rows, validates poolDirectory, and unlinks cleanly', async (t) => {
  const shopId = '14b0d3af-fa43-4018-8882-62b7efa90276';
  const wasm = createMockSqliteWasmModule();
  t.after(() => wasm.cleanup());

  const driver = await createOpfsSahPoolDriver({
    shopId,
    sqlite3InitModule: wasm.sqlite3InitModule,
  });

  assert.equal(wasm.getInstallOptions().directory, DEFAULT_OPFS_SAHPOOL_DIRECTORY);
  assert.equal(wasm.getInstallOptions().clearOnInit, false);
  assert.deepEqual(wasm.openedFiles, [`/hisabiq-shop-${shopId}.sqlite3`]);

  driver.exec('CREATE TABLE t_items (id TEXT PRIMARY KEY, qty INTEGER NOT NULL)');
  const inserted = driver.run('INSERT INTO t_items(id, qty) VALUES (?, ?)', ['A', 7]);
  assert.equal(inserted.changes, 1);

  // CI-01: rows normalized to plain Object.prototype even when underlying SQLite emits null-prototype rows
  const row = driver.get('SELECT id, qty FROM t_items WHERE id = ?', ['A']);
  assert.equal(Object.getPrototypeOf(row), Object.prototype);
  assert.deepEqual(row, { id: 'A', qty: 7 });

  const missing = driver.get('SELECT id, qty FROM t_items WHERE id = ?', ['MISSING']);
  assert.equal(missing, null);

  const all = driver.all('SELECT id, qty FROM t_items ORDER BY id ASC');
  assert.equal(all.length, 1);
  assert.equal(Object.getPrototypeOf(all[0]), Object.prototype);

  driver.close();
  assert.equal(driver.unlink(), true);
  assert.deepEqual(wasm.unlinkedFiles, [`/hisabiq-shop-${shopId}.sqlite3`]);

  await assert.rejects(
    createOpfsSahPoolDriver({ shopId: '../escape', sqlite3InitModule: wasm.sqlite3InitModule }),
    /Invalid shopId/,
  );

  // SEC-02: invalid poolDirectory values fail closed
  for (const badDir of ['', 'no-leading-slash', '/../escape', '/nested/path', '/bad space']) {
    await assert.rejects(
      createOpfsSahPoolDriver({
        shopId,
        poolDirectory: badDir,
        sqlite3InitModule: wasm.sqlite3InitModule,
      }),
      /Invalid OPFS pool directory/,
    );
  }
});

test('P2-T2 RED/GREEN: Dedicated Worker handler + main-thread RPC client execute full shadow-read lifecycle with FIFO serialization', async (t) => {
  const shopId = '14b0d3af-fa43-4018-8882-62b7efa90276';
  const wasm = createMockSqliteWasmModule();
  const handler = createLocalSqliteWorkerHandler({
    openDriver: ({ shopId: targetShop }) =>
      createOpfsSahPoolDriver({ shopId: targetShop, sqlite3InitModule: wasm.sqlite3InitModule }),
  });
  const transport = createMockWorkerTransport(handler);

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
  t.after(() => {
    client.close();
    wasm.cleanup();
  });

  assert.equal(client.vfs, 'opfs-sahpool');
  assert.equal(client.available, true);

  await client.init();
  const bundle = buildSampleBundle();

  // Fire concurrent mirror + queries to verify FIFO transaction serialization (no race/overlap)
  const [mirrorRes, dash, products, parties, report, parity] = await Promise.all([
    client.mirrorRawBundle(bundle, { syncedAtMs: 1797650000000 }),
    client.queryDashboardSummary(),
    client.queryProducts({ search: 'মিরপুর', lowStockOnly: true }),
    client.queryParties({ role: 'Customer', dueOnly: true }),
    client.queryReportsSummary({ fromDate: '2026-12-19', toDate: '2026-12-19' }),
    client.compareShadowReadParity(bundle),
  ]);

  assert.equal(mirrorRes.counts.products, 1);
  assert.equal(dash.productCount, 1);
  assert.equal(dash.lowStockCount, 1);
  assert.equal(dash.totalSalesAmount, 14200);
  assert.equal(dash.totalBankBalance, 15000);
  assert.equal(products.length, 1);
  assert.equal(products[0].id, 'PROD-101');
  assert.equal(parties.length, 1);
  assert.equal(parties[0].id, 'PTY-101');
  assert.equal(report.salesTotal, 14200);
  assert.equal(report.expensesTotal, 1200);
  assert.equal(report.netOperatingFlow, 13000);
  assert.equal(parity.status, 'ok');
  assert.equal(parity.matched, true);

  await client.wipeShopData();
  const afterWipe = await client.queryDashboardSummary();
  assert.equal(afterWipe.productCount, 0);
  assert.equal(afterWipe.salesCount, 0);

  client.close();
  assert.equal(transport.isTerminated(), true);
});

test('P2-T2 RED/GREEN: Worker handler enforces strict single-shop isolation, closes leaked driver on init failure, validates RPC payloads, and never leaks internal stacks', async (t) => {
  const shopA = '11111111-1111-4111-8111-111111111111';
  const shopB = '22222222-2222-4222-8222-222222222222';
  const wasm = createMockSqliteWasmModule();
  t.after(() => wasm.cleanup());

  const handler = createLocalSqliteWorkerHandler({
    openDriver: ({ shopId }) =>
      createOpfsSahPoolDriver({ shopId, sqlite3InitModule: wasm.sqlite3InitModule }),
  });

  const replies = [];
  const capture = (msg) => replies.push(msg);

  // 1. Malformed message is safely rejected
  await handler.handleMessage({ bad: true }, capture);
  assert.equal(replies.at(-1).ok, false);

  // 2. Oversized request ID is rejected cleanly
  await handler.handleMessage(
    { id: 'x'.repeat(200), shopId: shopA, method: 'init', params: {}, schemaVersion: 1 },
    capture,
  );
  assert.equal(replies.at(-1).ok, false);
  assert.equal(replies.at(-1).id, 'invalid');

  // 3. Unknown method is rejected fail-closed
  await handler.handleMessage(
    { id: 'r-bad-method', shopId: shopA, method: 'dropAllTables', params: {}, schemaVersion: 1 },
    capture,
  );
  assert.equal(replies.at(-1).id, 'r-bad-method');
  assert.equal(replies.at(-1).ok, false);

  // 4. Init Shop A succeeds
  await handler.handleMessage(
    { id: 'r-init-a', shopId: shopA, method: 'init', params: {}, schemaVersion: 1 },
    capture,
  );
  assert.equal(replies.at(-1).ok, true);

  // 5. Cross-shop request to Shop B on Shop A's active Worker fails closed!
  await handler.handleMessage(
    { id: 'r-cross-b', shopId: shopB, method: 'queryDashboardSummary', params: {}, schemaVersion: 1 },
    capture,
  );
  assert.equal(replies.at(-1).id, 'r-cross-b');
  assert.equal(replies.at(-1).ok, false);
  assert.match(replies.at(-1).error, /shop scope mismatch/i);

  // 6. Non-object bundle in mirrorRawBundle is rejected cleanly
  await handler.handleMessage(
    { id: 'r-bad-bundle', shopId: shopA, method: 'mirrorRawBundle', params: { bundle: 'not-an-object' }, schemaVersion: 1 },
    capture,
  );
  assert.equal(replies.at(-1).ok, false);
  assert.match(replies.at(-1).error, /Invalid bundle payload/i);

  // 7. Close resets shop binding cleanly
  await handler.handleMessage(
    { id: 'r-close-a', shopId: shopA, method: 'close', params: {}, schemaVersion: 1 },
    capture,
  );
  assert.equal(replies.at(-1).ok, true);

  // 8. QA-03: If adapter.init() fails after openDriver succeeds, driver.close() must be called to release OPFS handle
  let closedOnInitError = false;
  const leakyHandler = createLocalSqliteWorkerHandler({
    openDriver: () => ({
      exec() {
        throw new Error('Disk quota exceeded during schema init');
      },
      run() {
        return { changes: 0 };
      },
      all() {
        return [];
      },
      get() {
        return null;
      },
      close() {
        closedOnInitError = true;
      },
    }),
  });
  const leakyReplies = [];
  await leakyHandler.handleMessage(
    { id: 'r-init-fail', shopId: shopA, method: 'init', params: {}, schemaVersion: 1 },
    (msg) => leakyReplies.push(msg),
  );
  assert.equal(leakyReplies[0].ok, false);
  assert.match(leakyReplies[0].error, /Disk quota exceeded/);
  assert.equal(closedOnInitError, true, 'Driver must be closed when adapter.init() fails');
});

test('P2-T2 RED/GREEN: Worker client fails closed on timeout/crash and degrades gracefully when OPFS-SAHPool is unavailable', async () => {
  const shopId = '14b0d3af-fa43-4018-8882-62b7efa90276';

  // 1. Unavailable OPFS falls back cleanly without creating a Worker
  let workerCreated = false;
  const fallbackClient = createLocalSqliteWorkerClient({
    shopId,
    workerFactory: () => {
      workerCreated = true;
      throw new Error('Should not spawn Worker when OPFS unavailable');
    },
    capabilityProbe: {
      hasWorker: true,
      hasStorageGetDirectory: false,
      hasWebAssembly: true,
      crossOriginIsolated: false,
      isSecureContext: true,
    },
  });
  assert.equal(fallbackClient.available, false);
  assert.equal(fallbackClient.vfs, 'fallback-indexeddb');
  assert.equal(workerCreated, false);

  const fallbackParity = await fallbackClient.compareShadowReadParity(buildSampleBundle());
  assert.equal(fallbackParity.status, 'error');
  assert.equal(fallbackParity.matched, false);
  assert.match(fallbackParity.error || '', /opfs-unavailable/i);

  // 2. Unresponsive Worker triggers LocalSqliteWorkerTimeoutError
  const silentWorker = {
    postMessage() {},
    addEventListener() {},
    removeEventListener() {},
    terminate() {},
  };
  const timeoutClient = createLocalSqliteWorkerClient({
    shopId,
    workerFactory: () => silentWorker,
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
    timeoutClient.queryDashboardSummary(),
    (err) => err instanceof LocalSqliteWorkerTimeoutError,
  );
  timeoutClient.close();

  // 3. Worker crash rejects all pending requests immediately
  let crashHandler = null;
  const crashingWorker = {
    postMessage() {
      queueMicrotask(() => {
        if (crashHandler) crashHandler({ message: 'WASM OOM' });
      });
    },
    addEventListener(type, fn) {
      if (type === 'error') crashHandler = fn;
    },
    removeEventListener() {},
    terminate() {},
  };
  const crashClient = createLocalSqliteWorkerClient({
    shopId,
    workerFactory: () => crashingWorker,
    capabilityProbe: {
      hasWorker: true,
      hasStorageGetDirectory: true,
      hasWebAssembly: true,
      crossOriginIsolated: false,
      isSecureContext: true,
    },
    timeoutMs: 2000,
  });
  await assert.rejects(crashClient.queryDashboardSummary(), /Worker error/i);
  crashClient.close();
});
