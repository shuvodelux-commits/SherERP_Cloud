import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerOwnerPosDraftsRoutes } from '../src/modules/m06-owner-pos-drafts-routes.js';

function createDraftsDb({ allowed = true } = {}) {
  const drafts = new Map();
  return {
    drafts,
    prepare(sql) {
      return {
        bind(...args) {
          return {
            async first() {
              if (sql.includes('sqlite_master')) return { ok: 1 };
              if (sql.includes('FROM owner_sales_drafts')) {
                const d = drafts.get(args[0]);
                return d && d.status === 'Active' ? d : null;
              }
              return null;
            },
            _sql: sql,
            _args: args,
          };
        },
        async all() {
          if (sql.includes('owner_mvp_sale_receipts')) {
            return {
              success: true,
              results: [{
                sequence: 7, product_name: 'Cement', quantity_micro: 2_000_000,
                subtotal_paisa: 112000, customer_name: 'Karim', customer_phone: '01711-223344',
                created_at_ms: Date.UTC(2026, 10, 27),
              }],
            };
          }
          if (sql.includes('owner_mvp_stock_lots')) {
            return {
              success: true,
              results: [{ product_id: 'PRD-000001', qty_micro: 10_000_000, unit_cost_paisa: 50000 }],
            };
          }
          return { success: true, results: [] };
        },
      };
    },
    async batch(statements) {
      return statements.map(stmt => {
        if (stmt._sql.includes('AS allowed')) {
          return { success: true, results: [{ allowed: allowed ? 1 : 0 }] };
        }
        if (!allowed) return { success: true, results: [] };
        if (stmt._sql.includes('INSERT INTO owner_sales_drafts')) {
          const [draft_id, draft_no, actor_id, customer_name, customer_phone, item_count, grand_total_paisa, payload_json, created_at_ms, updated_at_ms] = stmt._args;
          const row = { draft_id, draft_no, version: 1, actor_id, customer_name, customer_phone, item_count, grand_total_paisa, payload_json, status: 'Active', created_at_ms, updated_at_ms };
          drafts.set(draft_id, row);
          return { success: true, results: [{ draft_id, draft_no, version: 1 }] };
        }
        if (stmt._sql.includes('SET version = version + 1')) {
          const [customer_name, customer_phone, item_count, grand_total_paisa, payload_json, updated_at_ms, draft_id, ver] = stmt._args;
          const cur = drafts.get(draft_id);
          if (!cur || cur.status !== 'Active' || cur.version !== ver) return { success: true, results: [] };
          cur.version += 1;
          Object.assign(cur, { customer_name, customer_phone, item_count, grand_total_paisa, payload_json, updated_at_ms });
          return { success: true, results: [{ draft_id, draft_no: cur.draft_no, version: cur.version }] };
        }
        if (stmt._sql.includes("SET status = 'Deleted'")) {
          const [_reason, _now, draft_id, ver] = stmt._args;
          const cur = drafts.get(draft_id);
          if (!cur || cur.status !== 'Active' || cur.version !== ver) return { success: true, results: [] };
          cur.status = 'Deleted';
          return { success: true, results: [{ draft_id }] };
        }
        return { success: true, results: [] };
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
  const db = createDraftsDb({ allowed });
  const env = enabled
    ? { OWNER_POS_DRAFTS_ENABLED: 'true', OWNER_MVP_POS_CASH_ENABLED: 'true', OWNER_WRITE_GRANTS_ENABLED: 'true' }
    : {};
  const protectLogin = async (c, next) => { c.env = env; return next(); };
  const limitBody = async (_c, next) => next();
  const currentOwnerContext = async () => authed
    ? { token: 'c'.repeat(64), ownerSubject: 'owner-1', scope: { shopId: 'SHP-1', databaseId: 'DB-1', databaseMarker: 'MK-1', shopDb: db } }
    : null;
  registerOwnerPosDraftsRoutes(app, { protectLogin, limitBody, currentOwnerContext });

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

test('POS drafts routes fail closed with 404 when flag is off and 401 when unauthenticated', async () => {
  const off = createHarness({ enabled: false });
  assert.equal((await off('POST', '/api/owner/pos/drafts', { items: [{ productId: 'PRD-000001', qty: 1, price: 100 }] })).status, 404);
  const unauth = createHarness({ enabled: true, authed: false });
  assert.equal((await unauth('POST', '/api/owner/pos/profit-preview', { items: [] })).status, 401);
});

test('POS draft save, read, preview, CAS update, version conflict, delete, phone history, and profit preview work end-to-end', async () => {
  const invoke = createHarness({ enabled: true, authed: true, allowed: true });

  const saved = await invoke('POST', '/api/owner/pos/drafts', {
    customerName: 'Karim',
    customerPhone: '01711223344',
    items: [{ productId: 'PRD-000001', quantity: 2, unitPrice: 560 }],
  });
  assert.equal(saved.status, 201);
  const { draftId, version } = saved.body.data;
  assert.equal(version, 1);

  const fetched = await invoke('GET', '/api/owner/pos/drafts/:draftId', undefined, { draftId });
  assert.equal(fetched.status, 200);
  assert.equal(fetched.body.data.grandTotal, 1120);

  const preview = await invoke('GET', '/api/owner/pos/drafts/:draftId/preview', undefined, { draftId });
  assert.equal(preview.status, 200);
  assert.equal(preview.body.data.items.length, 1);

  const updated = await invoke('POST', '/api/owner/pos/drafts/update', {
    draftId, version: 1, payload: { customerName: 'Karim', items: [{ productId: 'PRD-000001', quantity: 3, unitPrice: 560 }] },
  });
  assert.equal(updated.status, 200);
  assert.equal(updated.body.data.version, 2);

  // Stale version rejected with 409
  const stale = await invoke('POST', '/api/owner/pos/drafts/update', {
    draftId, version: 1, payload: { items: [{ productId: 'PRD-000001', quantity: 1, unitPrice: 560 }] },
  });
  assert.equal(stale.status, 409);

  const del = await invoke('POST', '/api/owner/pos/drafts/delete', { draftId, version: 2, reason: 'Cancelled' });
  assert.equal(del.status, 200);

  const phone = await invoke('POST', '/api/owner/pos/phone-history', { phone: '01711223344' });
  assert.equal(phone.status, 200);
  assert.equal(phone.body.data.length, 1);
  assert.equal(phone.body.data[0].invoiceId, 'INV-000007');

  const profit = await invoke('POST', '/api/owner/pos/profit-preview', {
    items: [{ productId: 'PRD-000001', quantity: 2, unitPrice: 560 }],
  });
  assert.equal(profit.status, 200);
  assert.equal(profit.body.data.totalRevenue, 1120);
  assert.equal(profit.body.data.totalCost, 1000);
  assert.equal(profit.body.data.grossProfit, 120);
});

test('POS drafts writes return 403 when Shop write grant is denied', async () => {
  const invoke = createHarness({ enabled: true, authed: true, allowed: false });
  const res = await invoke('POST', '/api/owner/pos/drafts', { items: [{ productId: 'PRD-000001', qty: 1, price: 100 }] });
  assert.equal(res.status, 403);
});

test('Owner Worker registers POS drafts routes and frontend gates all 7 RPCs', () => {
  const worker = readFileSync(new URL('../src/m03-owner-redemption-worker.js', import.meta.url), 'utf8');
  assert.match(worker, /registerOwnerPosDraftsRoutes/);
  assert.match(worker, /posDraftsEnabled:true/);
  const builder = readFileSync(new URL('../scripts/build-owner-frontend.mjs', import.meta.url), 'utf8');
  assert.match(builder, /__ownerPosDraftsEnabled/);
  for (const rpc of [
    'saveSalesDraft', 'updateSalesDraft', 'getSalesDraft',
    'getSalesDraftPreview', 'deleteSalesDraft',
    'findSalesByPhone', 'previewPosInvoiceProfit',
  ]) {
    assert.ok(builder.includes("'" + rpc + "'"), 'Missing frontend RPC mapping: ' + rpc);
  }
});
