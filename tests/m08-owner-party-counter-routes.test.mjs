import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerOwnerPartyCounterRoutes } from '../src/modules/m08-owner-party-counter-routes.js';

function createPcDb({ allowed = true } = {}) {
  const customers = new Map([
    ['CUS-000001', { customer_id: 'CUS-000001', display_name: 'Hasan', phone: '01711111111', address: 'Rajshahi', father_name: 'Ali', relation_type: 'Father', notes: '', status: 'Active', opening_paisa: 0, current_due_paisa: 0 }],
  ]);
  const suppliers = new Map([
    ['SUP-000001', { supplier_id: 'SUP-000001', display_name: 'Padma Cement', phone: '01722222222', address: 'Dhaka', current_due_paisa: 150000, status: 'Active' }],
  ]);
  const cusLedger = [];
  return {
    prepare(sql) {
      return {
        bind(...args) {
          return {
            async first() {
              if (sql.includes('sqlite_master')) return { ok: 1 };
              if (sql.includes('FROM owner_customer_master')) return customers.get(args[0]) || null;
              if (sql.includes('FROM owner_supplier_master')) return suppliers.get(args[0]) || null;
              if (sql.includes('FROM owner_mvp_sale_receipts')) return { sequence: 1, subtotal_paisa: 50000, customer_name: 'Hasan', customer_phone: '01711111111' };
              return null;
            },
            async all() {
              if (sql.includes('FROM owner_customer_ledger')) return { success: true, results: cusLedger };
              if (sql.includes('FROM owner_mvp_supplier_ledger')) {
                return { success: true, results: [{ purchase_sequence: 1, debit_paisa: 150000, credit_paisa: 0, entry_type: 'Purchase', purchase_date: '2026-11-27' }] };
              }
              return { success: true, results: [] };
            },
            _sql: sql,
            _args: args,
          };
        },
        async all() {
          if (sql.includes('FROM owner_customer_master')) return { success: true, results: Array.from(customers.values()) };
          if (sql.includes('FROM owner_supplier_master')) return { success: true, results: Array.from(suppliers.values()) };
          return { success: true, results: [] };
        },
      };
    },
    async batch(statements) {
      return statements.map(stmt => {
        if (stmt._sql.includes('AS allowed')) return { success: true, results: [{ allowed: allowed ? 1 : 0 }] };
        if (!allowed) return { success: true, results: [] };
        if (stmt._sql.includes('INSERT INTO owner_customer_ledger')) {
          cusLedger.push({
            entry_id: stmt._args[0], entry_date: stmt._args[2], entry_type: stmt._sql.includes('Advance Refund') ? 'Advance Refund' : 'Payment',
            debit_paisa: stmt._sql.includes('Advance Refund') ? stmt._args[3] : 0,
            credit_paisa: stmt._sql.includes('Advance Refund') ? 0 : stmt._args[3],
            discount_paisa: 0, payment_method: 'Cash', invoice_id: '', notes_text: '',
          });
          return { success: true, results: [{ entry_id: stmt._args[0] }] };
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
  const db = createPcDb({ allowed });
  const env = enabled
    ? { OWNER_PARTY_COUNTER_ENABLED: 'true', OWNER_WRITE_GRANTS_ENABLED: 'true' }
    : {};
  const protectLogin = async (c, next) => { c.env = env; return next(); };
  const limitBody = async (_c, next) => next();
  const currentOwnerContext = async () => authed
    ? { token: 'f'.repeat(64), ownerSubject: 'owner-1', scope: { shopId: 'SHP-1', databaseId: 'DB-1', databaseMarker: 'MK-1', shopDb: db } }
    : null;
  registerOwnerPartyCounterRoutes(app, { protectLogin, limitBody, currentOwnerContext });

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

test('party/counter routes fail closed with 404 when off and 401 when unauthenticated', async () => {
  const off = createHarness({ enabled: false });
  assert.equal((await off('GET', '/api/owner/counter/bootstrap')).status, 404);
  const unauth = createHarness({ enabled: true, authed: false });
  assert.equal((await unauth('GET', '/api/owner/counter/bootstrap')).status, 401);
});

test('all 18 Customer, Supplier, Counter, Settlement, and PartyLedger routes work end-to-end', async () => {
  const invoke = createHarness({ enabled: true, authed: true, allowed: true });

  assert.equal((await invoke('GET', '/api/owner/customers/:customerId', undefined, { customerId: 'CUS-000001' })).status, 200);
  assert.equal((await invoke('POST', '/api/owner/customers/update', { customerId: 'CUS-000001', payload: { name: 'Hasan Hardware' } })).status, 200);
  assert.equal((await invoke('POST', '/api/owner/customers/receive-payment', { customerId: 'CUS-000001', amount: '500', method: 'Cash' })).status, 201);
  assert.equal((await invoke('POST', '/api/owner/customers/refund-advance', { customerId: 'CUS-000001', amount: '100', method: 'Cash' })).status, 201);
  assert.equal((await invoke('GET', '/api/owner/customers/:customerId/payment-context', undefined, { customerId: 'CUS-000001' })).status, 200);
  assert.equal((await invoke('GET', '/api/owner/sales/:invoiceId/payment-context', undefined, { invoiceId: 'INV-000001' })).status, 200);
  assert.equal((await invoke('POST', '/api/owner/customers/delete', { customerId: 'CUS-000001' })).status, 200);

  assert.equal((await invoke('POST', '/api/owner/suppliers/update', { supplierId: 'SUP-000001', payload: { name: 'Padma Cement Ltd' } })).status, 200);
  assert.equal((await invoke('POST', '/api/owner/suppliers/status', { supplierId: 'SUP-000001', status: 'Active' })).status, 200);

  assert.equal((await invoke('GET', '/api/owner/counter/bootstrap')).status, 200);
  assert.equal((await invoke('GET', '/api/owner/counter/customers')).status, 200);
  assert.equal((await invoke('GET', '/api/owner/counter/suppliers')).status, 200);

  assert.equal((await invoke('POST', '/api/owner/ledger/customer/workspace', { partyId: 'CUS-000001' })).status, 200);
  assert.equal((await invoke('POST', '/api/owner/ledger/customer/page', { partyId: 'CUS-000001', pageSize: 25 })).status, 200);
  assert.equal((await invoke('POST', '/api/owner/ledger/customer/statement', { partyId: 'CUS-000001' })).status, 200);
  assert.equal((await invoke('POST', '/api/owner/ledger/supplier/workspace', { partyId: 'SUP-000001' })).status, 200);
  assert.equal((await invoke('POST', '/api/owner/ledger/supplier/page', { partyId: 'SUP-000001', pageSize: 25 })).status, 200);
  assert.equal((await invoke('POST', '/api/owner/ledger/supplier/statement', { partyId: 'SUP-000001' })).status, 200);
});

test('party/counter writes return 403 when Shop write grant is denied', async () => {
  const invoke = createHarness({ enabled: true, authed: true, allowed: false });
  assert.equal((await invoke('POST', '/api/owner/customers/receive-payment', { customerId: 'CUS-000001', amount: '100' })).status, 403);
});

test('Owner Worker registers party/counter routes and frontend gates all 18 RPCs', () => {
  const worker = readFileSync(new URL('../src/m03-owner-redemption-worker.js', import.meta.url), 'utf8');
  assert.match(worker, /registerOwnerPartyCounterRoutes/);
  assert.match(worker, /partyCounterEnabled:true/);
  const builder = readFileSync(new URL('../scripts/build-owner-frontend.mjs', import.meta.url), 'utf8');
  assert.match(builder, /__ownerPartyCounterEnabled/);
  for (const rpc of [
    'getCustomerDetail', 'updateCustomer', 'deleteCustomer', 'receivePayment', 'refundCustomerAdvance',
    'getCustomerPaymentContext', 'getInvoicePaymentContext',
    'updateSupplier', 'setSupplierStatus',
    'getCounterBootstrap', 'getCounterCustomers', 'getCounterSuppliers',
    'getCustomerLedgerWorkspaceBootstrap', 'getCustomerLedgerPage', 'getCustomerLedgerStatement',
    'getSupplierLedgerWorkspaceBootstrap', 'getSupplierLedgerPage', 'getSupplierLedgerStatement',
  ]) {
    assert.ok(builder.includes("'" + rpc + "'"), 'Missing frontend RPC mapping: ' + rpc);
  }
});
