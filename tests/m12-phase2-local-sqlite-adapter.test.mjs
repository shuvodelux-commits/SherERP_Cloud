import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import {
  LOCAL_SQLITE_RPC_METHODS,
  LOCAL_SQLITE_SCHEMA_VERSION,
  buildShopSqliteFilename,
  createWorkerRpcRequest,
  detectOpfsSahPoolSupport,
  isValidLocalSqliteShopId,
  isWorkerRpcResponse,
} from '../frontend/hisabiq-ui/src/integration/local-sqlite-protocol.ts';
import {
  createLocalSqliteAdapter,
  stripSensitiveFields,
} from '../frontend/hisabiq-ui/src/integration/local-sqlite-adapter.ts';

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

function buildSampleRawBundle() {
  return {
    catalog: [
      {
        id: 'PROD-001',
        name: 'RAK Wall Tile 12x24 · আরএকে ওয়াল টাইলস',
        sku: 'RAK-1224',
        category: 'Tiles',
        unit: 'Box',
        stock: 4,
        reorderLevel: 10,
        purchasePrice: 800,
        sellingPrice: 1050,
        status: 'active',
      },
      {
        id: 'PROD-002',
        name: 'Basin Mixer Tap',
        sku: 'TAP-200',
        category: 'Sanitary',
        unit: 'Pcs',
        stock: 25,
        reorderLevel: 5,
        purchasePrice: 1200,
        sellingPrice: 1650,
        status: 'active',
      },
      {
        id: 'PROD-003',
        name: 'Discontinued Elbow',
        sku: 'ELB-99',
        category: 'Fittings',
        unit: 'Pcs',
        stock: 0,
        reorderLevel: 5,
        purchasePrice: 50,
        sellingPrice: 70,
        status: 'inactive',
      },
    ],
    parties: [
      {
        id: 'PTY-001',
        name: 'Rahim Hardware · রহিম হার্ডওয়্যার',
        phone: '01711000001',
        role: 'Customer',
        roles: ['Customer'],
        receivable: 15500,
        payable: 0,
        status: 'active',
      },
      {
        id: 'PTY-002',
        name: 'Bengal Ceramics Ltd',
        phone: '01811000002',
        role: 'Supplier',
        roles: ['Supplier', 'Customer'],
        receivable: 1200,
        payable: 42000,
        status: 'active',
      },
    ],
    sales: [
      {
        invoiceId: 'INV-2026-001',
        date: '2026-12-18',
        partyId: 'PTY-001',
        partyName: 'Rahim Hardware · রহিম হার্ডওয়্যার',
        total: 21000,
        paid: 15000,
        due: 6000,
        status: 'posted',
      },
      {
        invoiceId: 'INV-2026-002',
        date: '2026-12-19',
        partyId: 'PTY-001',
        partyName: 'Rahim Hardware · রহিম হার্ডওয়্যার',
        total: 10500,
        paid: 10500,
        due: 0,
        status: 'posted',
      },
      {
        invoiceId: 'INV-2026-003',
        date: '2026-12-19',
        partyId: 'PTY-001',
        partyName: 'Rahim Hardware · রহিম হার্ডওয়্যার',
        total: 9999,
        paid: 0,
        due: 9999,
        status: 'voided',
      },
    ],
    purchases: [
      {
        purchaseId: 'PUR-2026-001',
        date: '2026-12-18',
        supplierId: 'PTY-002',
        supplierName: 'Bengal Ceramics Ltd',
        total: 50000,
        paid: 8000,
        due: 42000,
        status: 'posted',
      },
    ],
    bankAccounts: [
      {
        id: 'ACC-CASH',
        name: 'Main Cash Counter',
        type: 'cash',
        balance: 32500,
        status: 'active',
      },
      {
        id: 'ACC-BKASH',
        name: 'bKash Merchant',
        type: 'mobile_banking',
        balance: 18750,
        status: 'active',
      },
    ],
    expenses: {
      expenses: [
        {
          expenseId: 'EXP-001',
          date: '2026-12-18',
          category: 'Transport',
          amount: 1400,
          status: 'active',
        },
        {
          expenseId: 'EXP-002',
          date: '2026-12-19',
          category: 'Utilities',
          amount: 2100,
          status: 'active',
        },
      ],
    },
    settings: {
      businessName: 'Shermohammad Sanitary',
      currencySymbol: '৳',
      passwordHash: 'MUST_NOT_BE_STORED',
      pinHash: 'MUST_NOT_BE_STORED',
      sessionToken: 'SECRET_SESSION_CANARY',
      nested: {
        token_hash: 'SECRET_NESTED_CANARY',
        theme: 'corporate-blue',
      },
    },
  };
}

test('P2-T1 RED/GREEN: shop-scoped OPFS filename guard rejects traversal and invalid shopIds', () => {
  const validShop = '14b0d3af-fa43-4018-8882-62b7efa90276';
  assert.equal(isValidLocalSqliteShopId(validShop), true);
  assert.equal(buildShopSqliteFilename(validShop), `hisabiq-shop-${validShop}.sqlite3`);

  for (const bad of [
    '',
    ' ',
    '../escape',
    'shop/nested',
    'shop\\win',
    'shop with spaces',
    'a',
    'x'.repeat(65),
    'shop\0null',
  ]) {
    assert.equal(isValidLocalSqliteShopId(bad), false, `Expected invalid shopId: ${JSON.stringify(bad)}`);
    assert.throws(() => buildShopSqliteFilename(bad), /Invalid shopId/);
  }
});

test('P2-T1 RED/GREEN: detectOpfsSahPoolSupport works without crossOriginIsolated/COEP and falls back cleanly', () => {
  // Google Sign-In requires COOP: same-origin-allow-popups (crossOriginIsolated = false)
  const supported = detectOpfsSahPoolSupport({
    hasWorker: true,
    hasStorageGetDirectory: true,
    hasWebAssembly: true,
    crossOriginIsolated: false,
    isSecureContext: true,
  });
  assert.deepEqual(supported, {
    supported: true,
    vfs: 'opfs-sahpool',
    requiresCoep: false,
    reason: null,
  });

  const insecure = detectOpfsSahPoolSupport({
    hasWorker: true,
    hasStorageGetDirectory: true,
    hasWebAssembly: true,
    crossOriginIsolated: false,
    isSecureContext: false,
  });
  assert.equal(insecure.supported, false);
  assert.equal(insecure.vfs, 'fallback-indexeddb');
  assert.equal(insecure.reason, 'insecure-context');

  const noOpfs = detectOpfsSahPoolSupport({
    hasWorker: true,
    hasStorageGetDirectory: false,
    hasWebAssembly: true,
    crossOriginIsolated: false,
    isSecureContext: true,
  });
  assert.equal(noOpfs.supported, false);
  assert.equal(noOpfs.vfs, 'fallback-indexeddb');
  assert.equal(noOpfs.reason, 'opfs-unavailable');

  const noWorker = detectOpfsSahPoolSupport({
    hasWorker: false,
    hasStorageGetDirectory: true,
    hasWebAssembly: true,
    crossOriginIsolated: false,
    isSecureContext: true,
  });
  assert.equal(noWorker.supported, false);
  assert.equal(noWorker.reason, 'worker-unavailable');
});

test('P2-T1 RED/GREEN: Worker RPC protocol validates allowlisted methods and response envelopes', () => {
  assert.ok(LOCAL_SQLITE_RPC_METHODS.includes('mirrorRawBundle'));
  assert.ok(LOCAL_SQLITE_RPC_METHODS.includes('queryDashboardSummary'));
  assert.ok(LOCAL_SQLITE_RPC_METHODS.includes('compareShadowReadParity'));
  assert.ok(LOCAL_SQLITE_RPC_METHODS.includes('wipeShopData'));

  const req = createWorkerRpcRequest('req-1', '14b0d3af-fa43-4018-8882-62b7efa90276', 'queryDashboardSummary', {});
  assert.equal(req.id, 'req-1');
  assert.equal(req.method, 'queryDashboardSummary');
  assert.equal(req.schemaVersion, LOCAL_SQLITE_SCHEMA_VERSION);

  assert.throws(
    () => createWorkerRpcRequest('req-2', '../evil', 'queryDashboardSummary', {}),
    /Invalid shopId/,
  );
  assert.throws(
    () => createWorkerRpcRequest('req-3', 'shop-001', 'execRawArbitrarySql', {}),
    /Unsupported Local SQLite RPC method/,
  );

  assert.equal(isWorkerRpcResponse({ id: 'req-1', ok: true, result: { productCount: 2 } }), true);
  assert.equal(isWorkerRpcResponse({ id: 'req-1', ok: false, error: 'db locked' }), true);
  assert.equal(isWorkerRpcResponse({ ok: true }), false);
  assert.equal(isWorkerRpcResponse(null), false);
});

test('P2-T1 RED/GREEN: LocalSqliteAdapter mirrors RawBundle into real SQLite, strips secrets, runs indexed shadow queries, checks parity, and wipes on logout', async (t) => {
  const shopId = '14b0d3af-fa43-4018-8882-62b7efa90276';
  const sqlite = new DatabaseSync(':memory:');
  const driver = createNodeSqliteDriver(sqlite);
  const adapter = createLocalSqliteAdapter({ shopId, driver });
  t.after(() => adapter.close());

  await adapter.init();
  // Idempotent second init
  await adapter.init();

  const bundle = buildSampleRawBundle();
  const mirrorResult = await adapter.mirrorRawBundle(bundle, { syncedAtMs: 1797645000000 });
  assert.equal(mirrorResult.shopId, shopId);
  assert.equal(mirrorResult.schemaVersion, LOCAL_SQLITE_SCHEMA_VERSION);
  assert.equal(mirrorResult.counts.products, 3);
  assert.equal(mirrorResult.counts.parties, 2);
  assert.equal(mirrorResult.counts.sales, 3);
  assert.equal(mirrorResult.counts.purchases, 1);
  assert.equal(mirrorResult.counts.bankAccounts, 2);
  assert.equal(mirrorResult.counts.expenses, 2);

  // Confirm sensitive keys were stripped before persistence
  const cleanedSettings = stripSensitiveFields(bundle.settings);
  assert.equal('passwordHash' in cleanedSettings, false);
  assert.equal('pinHash' in cleanedSettings, false);
  assert.equal('sessionToken' in cleanedSettings, false);
  assert.equal('token_hash' in cleanedSettings.nested, false);
  assert.equal(cleanedSettings.nested.theme, 'corporate-blue');

  const storedSettingsRows = sqlite.prepare('SELECT key, value_json FROM m12_settings').all();
  const dumpedSettings = JSON.stringify(storedSettingsRows);
  assert.equal(dumpedSettings.includes('MUST_NOT_BE_STORED'), false);
  assert.equal(dumpedSettings.includes('SECRET_SESSION_CANARY'), false);
  assert.equal(dumpedSettings.includes('SECRET_NESTED_CANARY'), false);

  // 1. Dashboard summary (excludes voided sales & inactive products from low-stock count)
  const dashboard = await adapter.queryDashboardSummary();
  assert.equal(dashboard.productCount, 3);
  assert.equal(dashboard.activeProductCount, 2);
  assert.equal(dashboard.lowStockCount, 1); // PROD-001 (4 <= 10); PROD-003 is inactive
  assert.equal(dashboard.totalStockValue, 4 * 800 + 25 * 1200); // 33,200
  assert.equal(dashboard.partyCount, 2);
  assert.equal(dashboard.totalReceivable, 16700);
  assert.equal(dashboard.totalPayable, 42000);
  assert.equal(dashboard.salesCount, 2); // excludes voided INV-2026-003
  assert.equal(dashboard.totalSalesAmount, 31500);
  assert.equal(dashboard.totalSalesDue, 6000);
  assert.equal(dashboard.purchaseCount, 1);
  assert.equal(dashboard.totalPurchaseAmount, 50000);
  assert.equal(dashboard.totalExpenseAmount, 3500);
  assert.equal(dashboard.totalBankBalance, 51250);

  // 2. Indexed Products queries (Bangla search + category + low-stock)
  const banglaHits = await adapter.queryProducts({ search: 'ওয়াল টাইলস' });
  assert.equal(banglaHits.length, 1);
  assert.equal(banglaHits[0].id, 'PROD-001');

  const lowStockHits = await adapter.queryProducts({ lowStockOnly: true });
  assert.equal(lowStockHits.length, 1);
  assert.equal(lowStockHits[0].id, 'PROD-001');

  const sanitaryHits = await adapter.queryProducts({ category: 'Sanitary' });
  assert.equal(sanitaryHits.length, 1);
  assert.equal(sanitaryHits[0].id, 'PROD-002');

  // 3. Indexed Parties queries (multi-role + dueOnly)
  const suppliers = await adapter.queryParties({ role: 'Supplier' });
  assert.equal(suppliers.length, 1);
  assert.equal(suppliers[0].id, 'PTY-002');

  const customers = await adapter.queryParties({ role: 'Customer' });
  assert.equal(customers.length, 2); // PTY-001 + multi-role PTY-002

  const rahimHits = await adapter.queryParties({ search: 'রহিম', dueOnly: true });
  assert.equal(rahimHits.length, 1);
  assert.equal(rahimHits[0].id, 'PTY-001');

  // 4. Date-bounded Reports summary
  const dec19Report = await adapter.queryReportsSummary({ fromDate: '2026-12-19', toDate: '2026-12-19' });
  assert.equal(dec19Report.salesCount, 1);
  assert.equal(dec19Report.salesTotal, 10500);
  assert.equal(dec19Report.purchasesTotal, 0);
  assert.equal(dec19Report.expensesTotal, 2100);
  assert.equal(dec19Report.netOperatingFlow, 8400);

  // 5. Shadow-read parity check passes 100% on mirrored bundle
  const parityOk = await adapter.compareShadowReadParity(bundle);
  assert.equal(parityOk.status, 'ok');
  assert.equal(parityOk.matched, true);
  assert.deepEqual(parityOk.mismatches, []);
  assert.ok(parityOk.latencyMs >= 0);

  // 6. Shadow-read parity catches real SQLite drift
  sqlite.prepare('UPDATE m12_parties SET receivable = 99999 WHERE id = ?').run('PTY-001');
  const parityDrift = await adapter.compareShadowReadParity(bundle);
  assert.equal(parityDrift.status, 'ok');
  assert.equal(parityDrift.matched, false);
  assert.ok(parityDrift.mismatches.some((m) => m.field === 'totalReceivable'));

  // 7. Logout wipe removes all shop rows cleanly
  await adapter.wipeShopData();
  const afterWipe = await adapter.queryDashboardSummary();
  assert.equal(afterWipe.productCount, 0);
  assert.equal(afterWipe.partyCount, 0);
  assert.equal(afterWipe.salesCount, 0);
  assert.equal(afterWipe.totalBankBalance, 0);
});

test('P2-T1 RED/GREEN: shadow-read parity never throws into UI when SQLite driver errors', async () => {
  const brokenDriver = {
    exec() { throw new Error('Simulated OPFS lock contention'); },
    run() { throw new Error('Simulated OPFS lock contention'); },
    all() { throw new Error('Simulated OPFS lock contention'); },
    get() { throw new Error('Simulated OPFS lock contention'); },
    close() {},
  };
  const adapter = createLocalSqliteAdapter({
    shopId: '14b0d3af-fa43-4018-8882-62b7efa90276',
    driver: brokenDriver,
  });

  const parity = await adapter.compareShadowReadParity(buildSampleRawBundle());
  assert.equal(parity.status, 'error');
  assert.equal(parity.matched, false);
  assert.match(parity.error || '', /Simulated OPFS lock contention/);
});

test('P2-T1 QA-01 / SEC-01 / QA-02 hardening: deduplicates duplicate IDs, blocks cyclic/prototype/auth keys, isolates role delimiter, and guards syncedAtMs', async (t) => {
  // SEC-01: cyclic object + deep nesting + prototype keys + expanded secret key patterns
  const cyclic = {
    shopName: 'Safe Shop',
    authorization: 'Bearer SECRET_AUTH_CANARY',
    bearer: 'SECRET_BEARER_CANARY',
    jwt: 'SECRET_JWT_CANARY',
    otp: '123456',
    passcode: '9999',
    recoveryCode: 'RC-SECRET-CANARY',
    masterKey: 'MK-SECRET-CANARY',
    backup_key: 'BK-SECRET-CANARY',
  };
  cyclic.self = cyclic;
  const protoPayload = JSON.parse('{"__proto__":{"polluted":true},"constructor":{"bad":true},"prototype":{"bad":true},"theme":"clean"}');

  const sanitizedCyclic = stripSensitiveFields(cyclic);
  assert.equal(sanitizedCyclic.shopName, 'Safe Shop');
  assert.equal(sanitizedCyclic.self, null);
  for (const forbidden of [
    'authorization',
    'bearer',
    'jwt',
    'otp',
    'passcode',
    'recoveryCode',
    'masterKey',
    'backup_key',
  ]) {
    assert.equal(forbidden in sanitizedCyclic, false, `Expected stripped key: ${forbidden}`);
  }

  const sanitizedProto = stripSensitiveFields(protoPayload);
  assert.equal(sanitizedProto.theme, 'clean');
  assert.equal(Object.hasOwn(sanitizedProto, '__proto__'), false);
  assert.equal(Object.hasOwn(sanitizedProto, 'constructor'), false);
  assert.equal(Object.hasOwn(sanitizedProto, 'prototype'), false);
  assert.equal(({}).polluted, undefined);

  // Deep nesting terminates cleanly at max depth without stack overflow
  let deep = { leaf: 'ok' };
  for (let i = 0; i < 60; i += 1) {
    deep = { child: deep };
  }
  const sanitizedDeep = stripSensitiveFields(deep);
  assert.equal(typeof sanitizedDeep, 'object');

  // QA-01 & QA-02: duplicate IDs in RawBundle + pipe delimiter injection + non-finite syncedAtMs
  const shopId = '14b0d3af-fa43-4018-8882-62b7efa90276';
  const sqlite = new DatabaseSync(':memory:');
  const driver = createNodeSqliteDriver(sqlite);
  const adapter = createLocalSqliteAdapter({ shopId, driver });
  t.after(() => adapter.close());
  await adapter.init();

  const dupBundle = buildSampleRawBundle();
  // Duplicate product ID PROD-001 (last-write-wins: stock=12, purchasePrice=900 -> no longer low stock)
  dupBundle.catalog.push({
    id: 'PROD-001',
    name: 'RAK Wall Tile 12x24 Updated',
    sku: 'RAK-1224',
    category: 'Tiles',
    unit: 'Box',
    stock: 12,
    reorderLevel: 10,
    purchasePrice: 900,
    sellingPrice: 1100,
    status: 'active',
  });
  // Duplicate sale INV-2026-001 (last-write-wins: total=25000, paid=20000, due=5000)
  dupBundle.sales.push({
    invoiceId: 'INV-2026-001',
    date: '2026-12-18',
    partyId: 'PTY-001',
    partyName: 'Rahim Hardware · রহিম হার্ডওয়্যার',
    total: 25000,
    paid: 20000,
    due: 5000,
    status: 'posted',
  });

  // QA-02: non-finite syncedAtMs must fall back to a valid positive integer
  const mirrorRes = await adapter.mirrorRawBundle(dupBundle, { syncedAtMs: Number.NaN });
  assert.equal(Number.isSafeInteger(mirrorRes.syncedAtMs) && mirrorRes.syncedAtMs > 0, true);
  const metaSynced = sqlite.prepare('SELECT value FROM m12_meta WHERE key = ?').get('synced_at_ms');
  assert.notEqual(metaSynced?.value, 'NaN');
  assert.equal(Number(metaSynced?.value), mirrorRes.syncedAtMs);

  // QA-01: counts & shadow-read parity must reflect deduplicated last-write-wins records
  assert.equal(mirrorRes.counts.products, 3);
  assert.equal(mirrorRes.counts.sales, 3);
  const parity = await adapter.compareShadowReadParity(dupBundle);
  assert.equal(parity.status, 'ok');
  assert.equal(parity.matched, true, `Unexpected parity mismatches: ${JSON.stringify(parity.mismatches)}`);

  const dash = await adapter.queryDashboardSummary();
  assert.equal(dash.lowStockCount, 0);
  assert.equal(dash.totalSalesAmount, 35500); // 25000 + 10500

  // QA-02: pipe-containing role filter must NEVER match across adjacent multi-roles
  const pipeInjected = await adapter.queryParties({ role: 'Supplier|Customer' });
  assert.equal(pipeInjected.length, 0);
});
