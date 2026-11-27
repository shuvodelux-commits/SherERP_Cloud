import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerOwnerReturnsEditsRoutes } from '../src/modules/m07-owner-returns-edits-routes.js';

function createReDb({ allowed = true } = {}) {
  const purReturns = new Map();
  const retBatches = new Map();
  return {
    prepare(sql) {
      return {
        bind(...args) {
          return {
            async first() {
              if (sql.includes('sqlite_master')) return { ok: 1 };
              if (sql.includes('FROM owner_mvp_purchase_receipts')) return { sequence: 1, supplier_id: 'SUP-000001', purchase_date: '2026-11-27', subtotal_paisa: 100000, payload: '{}', created_at_ms: Date.UTC(2026, 10, 27) };
              if (sql.includes('FROM owner_mvp_sale_receipts')) return { sequence: 1, product_id: 'PRD-000001', product_name: 'Cement', unit_name: 'Bag', quantity_micro: 2_000_000, unit_price_paisa: 56000, subtotal_paisa: 112000, customer_name: 'Hasan', customer_phone: '01711111111', created_at_ms: Date.UTC(2026, 10, 27) };
              if (sql.includes('FROM owner_customer_master')) return { phone: '01711111111' };
              if (sql.includes('FROM owner_purchase_returns')) return purReturns.get(args[0]) || null;
              if (sql.includes('FROM owner_return_batches')) return retBatches.get(args[0]) || null;
              if (sql.includes('FROM owner_mvp_sale_return_receipts')) return { sequence: 1, sale_sequence: 1, product_id: 'PRD-000001', quantity_micro: 1_000_000, unit_refund_paisa: 56000, total_paisa: 56000, return_date: '2026-11-27', reason_text: 'Damaged', notes_text: '' };
              return null;
            },
            async all() {
              if (sql.includes('FROM owner_mvp_purchase_lines')) {
                return { success: true, results: [{ line_number: 1, product_id: 'PRD-000001', product_name: 'Cement', unit_name: 'Bag', quantity_micro: 2_000_000, unit_cost_paisa: 50000, unit_sell_paisa: 56000, line_total_paisa: 100000 }] };
              }
              return { success: true, results: [] };
            },
            _sql: sql,
            _args: args,
          };
        },
        async all() {
          if (sql.includes('FROM owner_mvp_purchase_receipts')) return { success: true, results: [{ sequence: 1, supplier_id: 'SUP-000001', purchase_date: '2026-11-27', subtotal_paisa: 100000 }] };
          if (sql.includes('FROM owner_purchase_returns')) return { success: true, results: Array.from(purReturns.values()) };
          if (sql.includes('FROM owner_return_batches')) return { success: true, results: Array.from(retBatches.values()) };
          if (sql.includes('FROM owner_customer_master')) return { success: true, results: [{ customer_id: 'CUS-000001', display_name: 'Hasan', phone: '01711111111' }] };
          if (sql.includes('FROM owner_mvp_sale_receipts')) return { success: true, results: [{ sequence: 1, subtotal_paisa: 112000, customer_name: 'Hasan', customer_phone: '01711111111', created_at_ms: Date.UTC(2026, 10, 27) }] };
          if (sql.includes('FROM owner_mvp_sale_return_receipts')) return { success: true, results: [{ sequence: 1, sale_sequence: 1, product_id: 'PRD-000001', quantity_micro: 1_000_000, total_paisa: 56000, return_date: '2026-11-27', reason_text: 'Damaged' }] };
          return { success: true, results: [] };
        },
      };
    },
    async batch(statements) {
      return statements.map(stmt => {
        if (stmt._sql.includes('AS allowed')) return { success: true, results: [{ allowed: allowed ? 1 : 0 }] };
        if (!allowed) return { success: true, results: [] };
        if (stmt._sql.includes('INSERT INTO owner_purchase_returns')) {
          const [return_id, return_date, refund_method, total_paisa, items_json, reason_text, notes_text] = stmt._args;
          purReturns.set(return_id, { return_id, purchase_sequence: 1, supplier_id: 'SUP-000001', return_date, refund_method, total_paisa, items_json, reason_text, notes_text, status: 'Active' });
          return { success: true, results: [{ return_id }] };
        }
        if (stmt._sql.includes('INSERT INTO owner_return_batches')) {
          const [batch_id, invoice_id, return_date, refund_method, total_paisa, items_json, reason_text] = stmt._args;
          retBatches.set(batch_id, { batch_id, invoice_id, return_date, refund_method, total_paisa, items_json, reason_text, status: 'Active' });
          return { success: true, results: [{ batch_id }] };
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
  const db = createReDb({ allowed });
  const env = enabled
    ? { OWNER_RETURNS_EDITS_ENABLED: 'true', OWNER_WRITE_GRANTS_ENABLED: 'true' }
    : {};
  const protectLogin = async (c, next) => { c.env = env; return next(); };
  const limitBody = async (_c, next) => next();
  const currentOwnerContext = async () => authed
    ? { token: '1'.repeat(64), ownerSubject: 'owner-1', scope: { shopId: 'SHP-1', databaseId: 'DB-1', databaseMarker: 'MK-1', shopDb: db } }
    : null;
  registerOwnerReturnsEditsRoutes(app, { protectLogin, limitBody, currentOwnerContext });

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

test('returns/edits routes fail closed with 404 when off and 401 when unauthenticated', async () => {
  const off = createHarness({ enabled: false });
  assert.equal((await off('GET', '/api/owner/returns/history')).status, 404);
  const unauth = createHarness({ enabled: true, authed: false });
  assert.equal((await unauth('GET', '/api/owner/purchase-returns')).status, 401);
});

test('all 18 Purchase/Sale Edit and Return routes work end-to-end', async () => {
  const invoke = createHarness({ enabled: true, authed: true, allowed: true });

  assert.equal((await invoke('GET', '/api/owner/purchases/:purchaseId/for-update', undefined, { purchaseId: 'PUR-000001' })).status, 200);
  assert.equal((await invoke('POST', '/api/owner/purchases/update', { purchaseId: 'PUR-000001', payload: { reason: 'Note fix' } })).status, 200);

  assert.equal((await invoke('POST', '/api/owner/purchase-returns/search', { query: 'PUR' })).status, 200);
  assert.equal((await invoke('GET', '/api/owner/purchase-returns/purchase/:purchaseId', undefined, { purchaseId: 'PUR-000001' })).status, 200);
  const prt = await invoke('POST', '/api/owner/purchase-returns', { purchaseId: 'PUR-000001', items: [{ productId: 'PRD-000001', quantity: 1, unitCost: 500 }], reason: 'Damaged' });
  assert.equal(prt.status, 201);
  assert.equal((await invoke('GET', '/api/owner/purchase-returns')).status, 200);
  assert.equal((await invoke('GET', '/api/owner/purchase-returns/:returnId', undefined, { returnId: prt.body.data.returnId })).status, 200);

  assert.equal((await invoke('GET', '/api/owner/sales/:invoiceId/for-update', undefined, { invoiceId: 'INV-000001' })).status, 200);
  assert.equal((await invoke('POST', '/api/owner/sales/update', { invoiceId: 'INV-000001', payload: { reason: 'Customer phone fix' } })).status, 200);

  assert.equal((await invoke('POST', '/api/owner/returns/search-customers', { query: 'Hasan' })).status, 200);
  assert.equal((await invoke('GET', '/api/owner/returns/customers/:customerId/invoices', undefined, { customerId: 'CUS-000001' })).status, 200);
  const srb = await invoke('POST', '/api/owner/returns/batch', { invoiceId: 'INV-000001', items: [{ productId: 'PRD-000001', quantity: 1, unitRefund: 560 }], reason: 'Batch return' });
  assert.equal(srb.status, 201);
  const batchId = srb.body.data.batchId;

  assert.equal((await invoke('GET', '/api/owner/returns/history')).status, 200);
  assert.equal((await invoke('GET', '/api/owner/returns/batches/:batchId', undefined, { batchId })).status, 200);
  assert.equal((await invoke('GET', '/api/owner/returns/:returnId', undefined, { returnId: 'RET-000001' })).status, 200);
  assert.equal((await invoke('GET', '/api/owner/returns/:returnId/for-edit', undefined, { returnId: 'RET-000001' })).status, 200);
  assert.equal((await invoke('POST', '/api/owner/returns/update', { returnId: 'RET-000001', reason: 'Updated note' })).status, 200);
  assert.equal((await invoke('POST', '/api/owner/returns/delete', { returnId: batchId, reason: 'Mistake' })).status, 200);
});

test('returns/edits writes return 403 when Shop write grant is denied', async () => {
  const invoke = createHarness({ enabled: true, authed: true, allowed: false });
  assert.equal((await invoke('POST', '/api/owner/sales/update', { invoiceId: 'INV-000001', payload: { reason: 'Denied' } })).status, 403);
});

test('Owner Worker registers returns/edits routes and frontend gates all 18 RPCs', () => {
  const worker = readFileSync(new URL('../src/m03-owner-redemption-worker.js', import.meta.url), 'utf8');
  assert.match(worker, /registerOwnerReturnsEditsRoutes/);
  assert.match(worker, /returnsEditsEnabled:true/);
  const builder = readFileSync(new URL('../scripts/build-owner-frontend.mjs', import.meta.url), 'utf8');
  assert.match(builder, /__ownerReturnsEditsEnabled/);
  for (const rpc of [
    'getPurchaseForUpdate', 'updatePurchase',
    'searchPurchasesForReturn', 'getPurchaseForReturn', 'completePurchaseReturn',
    'getPurchaseReturnHistory', 'getPurchaseReturnDetail',
    'getSaleForUpdate', 'updateSale',
    'searchCustomersForReturn', 'getCustomerInvoicesForReturn', 'completeReturnBatch',
    'getReturnHistory', 'getReturnDetail', 'getReturnBatchDetail',
    'getReturnForEdit', 'updateSalesReturn', 'deleteSalesReturn',
  ]) {
    assert.ok(builder.includes("'" + rpc + "'"), 'Missing frontend RPC mapping: ' + rpc);
  }
});
