import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerOwnerAnalyticsRoutes } from '../src/modules/m09-owner-analytics-routes.js';

function emptyShopDb() {
  return {
    prepare(sql) {
      return {
        bind() {
          return {
            async first() {
              if (sql.includes('sqlite_master')) return null;
              return null;
            },
          };
        },
        async all() {
          return { success: true, results: [] };
        },
      };
    },
  };
}

function createHarness({ enabled = true, authed = true } = {}) {
  const routes = new Map();
  const app = {
    get(path, ...handlers) { routes.set('GET ' + path, handlers); },
    post(path, ...handlers) { routes.set('POST ' + path, handlers); },
  };
  const env = enabled
    ? { OWNER_ANALYTICS_ENABLED: 'true', OWNER_CATALOG_ENABLED: 'true', OWNER_MVP_PURCHASE_ENABLED: 'true' }
    : {};
  const protectLogin = async (c, next) => { c.env = env; return next(); };
  const limitBody = async (_c, next) => next();
  const currentOwnerContext = async () => authed ? { scope: { shopId: 'SHP-1', shopDb: emptyShopDb() } } : null;
  registerOwnerAnalyticsRoutes(app, { protectLogin, limitBody, currentOwnerContext });

  return async function invoke(method, path, body = undefined) {
    const handlers = routes.get(method + ' ' + path);
    assert.ok(handlers, 'Route not registered: ' + method + ' ' + path);
    const c = {
      env,
      req: {
        header(name) {
          return name.toLowerCase() === 'content-type' && body !== undefined ? 'application/json' : undefined;
        },
        async json() { return body; },
      },
      json(payload, status = 200) { return { status, body: payload }; },
      notFound() { return { status: 404, body: null }; },
    };
    let idx = 0;
    const next = async () => {
      const fn = handlers[idx++];
      return fn ? fn(c, next) : undefined;
    };
    return next();
  };
}

test('analytics routes fail closed with 404 when OWNER_ANALYTICS_ENABLED is off', async () => {
  const invoke = createHarness({ enabled: false });
  const res = await invoke('GET', '/api/owner/dashboard');
  assert.equal(res.status, 404);
});

test('analytics routes return 401 when Owner session context is missing', async () => {
  const invoke = createHarness({ enabled: true, authed: false });
  const res = await invoke('GET', '/api/owner/dashboard');
  assert.equal(res.status, 401);
});

test('analytics routes serve Dashboard, DayBook, and Reports on clean Shop D1', async () => {
  const invoke = createHarness({ enabled: true, authed: true });

  const dash = await invoke('GET', '/api/owner/dashboard');
  assert.equal(dash.status, 200);
  assert.equal(dash.body.success, true);
  assert.equal(dash.body.data.currencySymbol, '৳');

  const dbBoot = await invoke('GET', '/api/owner/daybook/bootstrap');
  assert.equal(dbBoot.status, 200);
  assert.equal(dbBoot.body.success, true);
  assert.ok(Array.isArray(dbBoot.body.data.modules));

  const rptBoot = await invoke('GET', '/api/owner/reports/bootstrap');
  assert.equal(rptBoot.status, 200);
  assert.equal(rptBoot.body.success, true);
  assert.equal(rptBoot.body.data.reportTypes.length, 6);

  const stock = await invoke('GET', '/api/owner/reports/stock');
  assert.equal(stock.status, 200);
  assert.equal(stock.body.success, true);

  for (const path of [
    '/api/owner/daybook/transactions',
    '/api/owner/reports/sales',
    '/api/owner/reports/purchase',
    '/api/owner/reports/cash-bank',
    '/api/owner/reports/profit',
    '/api/owner/reports/balance-sheet',
  ]) {
    const res = await invoke('POST', path, {});
    assert.equal(res.status, 200, 'Expected 200 for ' + path);
    assert.equal(res.body.success, true, 'Expected success=true for ' + path);
  }
});

test('Owner Worker registers analytics routes and frontend maps all 10 RPCs', () => {
  const worker = readFileSync(new URL('../src/m03-owner-redemption-worker.js', import.meta.url), 'utf8');
  assert.match(worker, /registerOwnerAnalyticsRoutes/);
  const builder = readFileSync(new URL('../scripts/build-owner-frontend.mjs', import.meta.url), 'utf8');
  for (const rpc of [
    'getDashboardStats', 'getDayBookBootstrap', 'getDayBookTransactions',
    'getReportsBootstrap', 'getStockReport', 'getSalesReport',
    'getPurchaseReport', 'getCashBankReport', 'getProfitReport', 'getBalanceSheetReport',
  ]) {
    assert.ok(builder.includes("'" + rpc + "'"), 'Missing frontend RPC mapping: ' + rpc);
  }
});

test('analytics snapshot queries canonical 0013 products columns', async () => {
  const seenSql = [];
  const db = {
    prepare(sql) {
      seenSql.push(sql);
      return {
        bind(tableName) {
          return {
            async first() {
              if (sql.includes('sqlite_master') && (tableName === 'products' || tableName === 'owner_mvp_product_stock')) {
                return { ok: 1 };
              }
              return null;
            },
          };
        },
        async all() {
          if (sql.includes('FROM products')) {
            return {
              success: true,
              results: [{
                product_id: 'PRD-000001',
                product_name: 'Cement Bag',
                category_name: 'Building',
                base_unit_name: 'Bag',
                purchase_price_text: '450',
                selling_price_text: '520',
                minimum_stock_text: '10',
                status: 'Active',
                qty_micro: 25_000_000,
              }],
            };
          }
          return { success: true, results: [] };
        },
      };
    },
  };
  const { loadOwnerOperationalSnapshot } = await import('../src/db/m03-owner-analytics-snapshot.js');
  const snap = await loadOwnerOperationalSnapshot(db, { today: '2026-11-27' });
  const prodSql = seenSql.find(q => q.includes('FROM products'));
  assert.ok(prodSql, 'Expected products query');
  assert.match(prodSql, /category_name/);
  assert.match(prodSql, /base_unit_name/);
  assert.match(prodSql, /purchase_price_text/);
  assert.match(prodSql, /selling_price_text/);
  assert.match(prodSql, /minimum_stock_text/);
  assert.match(prodSql, /is_deleted\s*=\s*0/);
  assert.equal(snap.activeProducts.length, 1);
  assert.equal(snap.activeProducts[0]['Category'], 'Building');
  assert.equal(snap.activeProducts[0]['Unit'], 'Bag');
  assert.equal(snap.activeProducts[0]['Current Stock'], 25);
});
