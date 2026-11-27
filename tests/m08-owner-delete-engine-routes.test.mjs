import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerOwnerDeleteEngineRoutes } from '../src/modules/m08-owner-delete-engine-routes.js';
import { EDITABLE_KINDS } from '../src/db/m03-owner-delete-engine.js';

function createDeDb({ allowed = true } = {}) {
  return {
    prepare(sql) {
      return {
        bind(...args) {
          return {
            async first() {
              if (sql.includes('sqlite_master')) return { ok: 1 };
              if (sql.includes('FROM owner_customer_ledger')) return { entry_id: args[0], customer_id: 'CUS-000001', entry_date: '2026-11-27', entry_type: 'Payment', credit_paisa: 50000, discount_paisa: 0, payment_method: 'Cash', notes_text: '' };
              if (sql.includes('FROM owner_mvp_supplier_cash_payment_receipts')) return { sequence: 1, supplier_id: 'SUP-000001', paid_paisa: 40000, note_text: '', paid_date: '2026-11-27' };
              if (sql.includes('FROM owner_finance_transactions')) return { finance_id: args[0], tx_date: '2026-11-27', person_id: 'FINP-000001', role_type: 'Lender', tx_type: 'Loan Taken', amount_paisa: 100000, payment_method: 'Cash', reference_text: '', notes_text: '' };
              if (sql.includes('FROM owner_vendor_ledger')) return { entry_id: args[0], vendor_id: 'VND-000001', entry_date: '2026-11-27', entry_type: 'Vendor Pay', amount_paisa: 30000, payment_method: 'Cash', items_json: '[]', notes_text: '' };
              return null;
            },
            _sql: sql,
            _args: args,
          };
        },
      };
    },
    async batch(statements) {
      return statements.map(stmt => {
        if (stmt._sql.includes('AS allowed')) return { success: true, results: [{ allowed: allowed ? 1 : 0 }] };
        if (!allowed) return { success: true, results: [] };
        return { success: true, results: [{ audit_id: stmt._args[0] }] };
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
  const db = createDeDb({ allowed });
  const env = enabled
    ? { OWNER_DELETE_ENGINE_ENABLED: 'true', OWNER_WRITE_GRANTS_ENABLED: 'true' }
    : {};
  const protectLogin = async (c, next) => { c.env = env; return next(); };
  const limitBody = async (_c, next) => next();
  const currentOwnerContext = async () => authed
    ? { token: '3'.repeat(64), ownerSubject: 'owner-1', scope: { shopId: 'SHP-1', databaseId: 'DB-1', databaseMarker: 'MK-1', shopDb: db } }
    : null;
  registerOwnerDeleteEngineRoutes(app, { protectLogin, limitBody, currentOwnerContext });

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

test('delete-engine routes fail closed with 404 when off and 401 when unauthenticated', async () => {
  const off = createHarness({ enabled: false });
  assert.equal((await off('GET', '/api/owner/edit-engine/:kind/:recordId', undefined, { kind: 'customer-payment', recordId: 'CPY-000001' })).status, 404);
  const unauth = createHarness({ enabled: true, authed: false });
  assert.equal((await unauth('GET', '/api/owner/edit-engine/:kind/:recordId', undefined, { kind: 'customer-payment', recordId: 'CPY-000001' })).status, 401);
});

test('all 10 DeleteEngine kinds support read-for-edit and audited update end-to-end', async () => {
  const invoke = createHarness({ enabled: true, authed: true, allowed: true });
  const sampleIds = {
    'customer-payment': 'CPY-000001',
    'supplier-payment': 'SPY-000001',
    'finance-transaction': 'FIN-000001',
    'vendor-payment': 'VLE-000001',
    'vendor-receipt': 'VLE-000002',
    'vendor-return': 'VLE-000003',
    'vendor-return-received': 'VLE-000004',
    'vendor-issue': 'VLE-000005',
    'vendor-issue-memo': 'VLE-000006',
    'vendor-sourcing': 'VLE-000007',
  };

  for (const kind of EDITABLE_KINDS) {
    const recordId = sampleIds[kind];
    const getRes = await invoke('GET', '/api/owner/edit-engine/:kind/:recordId', undefined, { kind, recordId });
    assert.equal(getRes.status, 200, 'Expected 200 GET for ' + kind);
    assert.equal(getRes.body.data.recordId, recordId);

    const updRes = await invoke('POST', '/api/owner/edit-engine/:kind/update', {
      recordId, payload: { amount: 250, reason: 'Verified correction' },
    }, { kind });
    assert.equal(updRes.status, 200, 'Expected 200 UPDATE for ' + kind);
    assert.equal(updRes.body.data.recordId, recordId);
  }
});

test('delete-engine writes return 403 when Shop write grant is denied', async () => {
  const invoke = createHarness({ enabled: true, authed: true, allowed: false });
  const res = await invoke('POST', '/api/owner/edit-engine/:kind/update', {
    recordId: 'CPY-000001', payload: { amount: 100, reason: 'Denied' },
  }, { kind: 'customer-payment' });
  assert.equal(res.status, 403);
});

test('100% legacy RPC parity: all 169 business RPCs from owner-mvp-rpc-matrix are wired in Owner frontend', () => {
  const worker = readFileSync(new URL('../src/m03-owner-redemption-worker.js', import.meta.url), 'utf8');
  assert.match(worker, /registerOwnerDeleteEngineRoutes/);
  assert.match(worker, /deleteEngineEnabled:true/);

  const builder = readFileSync(new URL('../scripts/build-owner-frontend.mjs', import.meta.url), 'utf8');
  const matrix = readFileSync(new URL('../docs/owner-mvp-rpc-matrix.md', import.meta.url), 'utf8');
  const rpcs = Array.from(matrix.matchAll(/^\|\s*`([a-zA-Z0-9_]+)`\s*\|/gm), m => m[1]);
  assert.equal(rpcs.length, 171);

  const oauthReplaced = new Set(['login', 'validateSession']);
  const missing = rpcs.filter(rpc => !oauthReplaced.has(rpc) && !builder.includes(rpc));
  assert.deepEqual(missing, [], 'Unmapped legacy RPCs remaining: ' + missing.join(', '));
});
