import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerOwnerProductsMasterRoutes } from '../src/modules/m05-owner-products-master-routes.js';

function createProductsDb({ allowed = true, stockMicro = 5_000_000 } = {}) {
  let currentStock = stockMicro;
  return {
    prepare(sql) {
      return {
        bind(...args) {
          return {
            async all() {
              if (sql.includes('unit_cost_paisa = 0')) {
                return {
                  success: true,
                  results: [{
                    sequence: 2, purchase_sequence: 1, product_id: 'PRD-000001',
                    product_name: 'Cement', received_micro: 10_000_000, qty_micro: 5_000_000,
                    unit_cost_paisa: 0, purchased_on: '2026-11-27',
                  }],
                };
              }
              return {
                success: true,
                results: [{
                  sequence: 1, purchase_sequence: 1, product_id: 'PRD-000001',
                  received_micro: 10_000_000, qty_micro: 5_000_000,
                  unit_cost_paisa: 50000, purchased_on: '2026-11-27',
                }],
              };
            },
            _sql: sql,
            _args: args,
          };
        },
        async all() {
          return {
            success: true,
            results: [{
              sequence: 2, purchase_sequence: 1, product_id: 'PRD-000001',
              product_name: 'Cement', received_micro: 10_000_000, qty_micro: 5_000_000,
              unit_cost_paisa: 0, purchased_on: '2026-11-27',
            }],
          };
        },
      };
    },
    async batch(statements) {
      return statements.map(stmt => {
        if (stmt._sql.includes('AS allowed')) {
          return { success: true, results: [{ allowed: allowed ? 1 : 0 }] };
        }
        if (!allowed) return { success: true, results: [] };
        if (stmt._sql.includes('owner_mvp_product_stock')) {
          const delta = stmt._args[1];
          if (currentStock + delta < 0) return { success: true, results: [] };
          currentStock += delta;
          return { success: true, results: [{ quantity_micro: currentStock }] };
        }
        return { success: true, results: [{ ok: 1 }] };
      });
    },
  };
}

function createHarness({ enabled = true, authed = true, allowed = true } = {}) {
  const routes = new Map();
  const app = {
    get(path, ...handlers) { routes.set('GET ' + path, handlers); },
    post(path, ...handlers) { routes.set('POST ' + path, handlers); },
  };
  const db = createProductsDb({ allowed });
  const env = enabled
    ? { OWNER_PRODUCTS_MASTER_ENABLED: 'true', OWNER_CLEAN_PRODUCTS_ENABLED: 'true', OWNER_WRITE_GRANTS_ENABLED: 'true' }
    : {};
  const protectLogin = async (c, next) => { c.env = env; return next(); };
  const limitBody = async (_c, next) => next();
  const currentOwnerContext = async () => authed
    ? { token: 'b'.repeat(64), scope: { shopId: 'SHP-1', databaseId: 'DB-1', databaseMarker: 'MK-1', shopDb: db } }
    : null;
  registerOwnerProductsMasterRoutes(app, { protectLogin, limitBody, currentOwnerContext });

  return async function invoke(method, path, body = undefined, params = {}) {
    const handlers = routes.get(method + ' ' + path);
    assert.ok(handlers, 'Route not registered: ' + method + ' ' + path);
    const c = {
      env,
      req: {
        header(name) {
          return name.toLowerCase() === 'content-type' && body !== undefined ? 'application/json' : undefined;
        },
        param(name) { return params[name]; },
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

test('products master routes fail closed with 404 when flag is off and 401 when unauthenticated', async () => {
  const off = createHarness({ enabled: false });
  assert.equal((await off('POST', '/api/owner/products/update', { productId: 'PRD-000001', payload: { name: 'X' } })).status, 404);
  const unauth = createHarness({ enabled: true, authed: false });
  assert.equal((await unauth('GET', '/api/owner/products/lots/unpriced')).status, 401);
});

test('products update, status, stock adjust, categories, units, and lot cost corrections work end-to-end', async () => {
  const invoke = createHarness({ enabled: true, authed: true, allowed: true });

  assert.equal((await invoke('POST', '/api/owner/products/update', {
    productId: 'PRD-000001',
    payload: { name: 'Cement 50kg', sellingPrice: '560', purchasePrice: '510', minStock: '5' },
  })).status, 200);

  assert.equal((await invoke('POST', '/api/owner/products/status', { productId: 'PRD-000001', status: 'Inactive' })).status, 200);

  const adjOk = await invoke('POST', '/api/owner/products/adjust-stock', { productId: 'PRD-000001', delta: 3, note: 'Audit' });
  assert.equal(adjOk.status, 200);
  assert.equal(adjOk.body.data.stock, 8);

  const adjNeg = await invoke('POST', '/api/owner/products/adjust-stock', { productId: 'PRD-000001', delta: -50, note: 'Too much' });
  assert.equal(adjNeg.status, 409);

  assert.equal((await invoke('POST', '/api/owner/products/categories', { name: 'Hardware' })).status, 201);
  assert.equal((await invoke('POST', '/api/owner/products/categories/status', { categoryId: 'CAT-001', status: 'Inactive' })).status, 200);
  assert.equal((await invoke('POST', '/api/owner/products/units', { name: 'Bag' })).status, 201);
  assert.equal((await invoke('POST', '/api/owner/products/units/status', { unitId: 'UNT-001', status: 'Inactive' })).status, 200);

  const lots = await invoke('GET', '/api/owner/products/:productId/lots', undefined, { productId: 'PRD-000001' });
  assert.equal(lots.status, 200);
  assert.equal(lots.body.data[0].lotId, 'LOT-000001');

  const unpriced = await invoke('GET', '/api/owner/products/lots/unpriced');
  assert.equal(unpriced.status, 200);
  assert.equal(unpriced.body.data.count, 1);

  const corr = await invoke('POST', '/api/owner/products/lots/correct-cost', {
    lotId: 'LOT-000002', newPurchasePrice: '495.50', reason: 'Supplier invoice verified',
  });
  assert.equal(corr.status, 200);
  assert.equal(corr.body.data.correctedCount, 1);

  const bulk = await invoke('POST', '/api/owner/products/lots/correct-costs', {
    entries: [{ lotId: 'LOT-000002', newPurchasePrice: '495.50', reason: 'Batch verify' }],
  });
  assert.equal(bulk.status, 200);
});

test('products master writes return 403 when Shop write grant is denied', async () => {
  const invoke = createHarness({ enabled: true, authed: true, allowed: false });
  assert.equal((await invoke('POST', '/api/owner/products/status', { productId: 'PRD-000001', status: 'Active' })).status, 403);
});

test('Owner Worker registers products master routes and frontend gates all 11 RPCs', () => {
  const worker = readFileSync(new URL('../src/m03-owner-redemption-worker.js', import.meta.url), 'utf8');
  assert.match(worker, /registerOwnerProductsMasterRoutes/);
  assert.match(worker, /productsMasterEnabled:true/);
  const builder = readFileSync(new URL('../scripts/build-owner-frontend.mjs', import.meta.url), 'utf8');
  assert.match(builder, /__ownerProductsMasterEnabled/);
  for (const rpc of [
    'updateProduct', 'setProductStatus', 'adjustStock',
    'addProductCategory', 'setProductCategoryStatus',
    'addProductUnit', 'setProductUnitStatus',
    'getProductLots', 'getUnpricedInternalStockLots',
    'correctInternalStockLotCost', 'correctInternalStockLotCosts',
  ]) {
    assert.ok(builder.includes("'" + rpc + "'"), 'Missing frontend RPC mapping: ' + rpc);
  }
});
