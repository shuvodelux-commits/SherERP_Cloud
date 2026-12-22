import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import ownerWorker from '../src/m03-owner-redemption-worker.js';
import { issueOwnerSession } from '../src/auth/platform-owner-sessions.js';
import { openRealOwnerShopDb } from './fixtures/m03-owner-real-sqlite-harness.mjs';
import { createOwnerProductWithMetadata } from '../src/db/m03-owner-products-master.ts';
import { addOwnerBankAccount } from '../src/db/m03-owner-bank-cash.ts';

function makeD1Wrapper(sqlite) {
  return {
    prepare(sql) {
      return {
        _sql: sql,
        _args: [],
        bind(...args) { this._args = args; return this; },
        async first() {
          const row = sqlite.prepare(this._sql).get(...this._args);
          return row === undefined ? null : row;
        },
        async all() {
          return { success: true, results: sqlite.prepare(this._sql).all(...this._args) };
        },
        async run() {
          const r = sqlite.prepare(this._sql).run(...this._args);
          return { success: true, meta: { changes: r.changes } };
        },
      };
    },
    async batch(stmts) {
      return stmts.map(st => {
        const s = sqlite.prepare(st._sql);
        const isQuery = /^\s*(SELECT|PRAGMA|WITH)\b/i.test(st._sql) || /\bRETURNING\b/i.test(st._sql);
        if (isQuery) return { success: true, results: s.all(...st._args) };
        const r = s.run(...st._args);
        return { success: true, results: [], meta: { changes: r.changes } };
      });
    },
  };
}

async function createLiveWorkerEnv() {
  const h = await openRealOwnerShopDb();
  const origin = 'https://owner.example.test';
  const clientId = ['934256910839-fixture', 'apps', 'googleusercontent', 'com'].join('.');

  const ctrlSqlite = new DatabaseSync(':memory:');
  ctrlSqlite.exec('PRAGMA foreign_keys = ON;');
  for (const file of [
    'staging-migrations/platform-onboarding/0001_shop_reservations.sql',
    'staging-migrations/platform-onboarding/0002_shop_bindings.sql',
    'staging-migrations/platform-onboarding/0003_owner_invitations.sql',
    'staging-migrations/platform-onboarding/0004_first_shop_owner.sql',
    'staging-migrations/platform-onboarding/0005_owner_sessions.sql',
    'staging-migrations/platform-onboarding/0006_owner_login_challenges.sql',
    'staging-migrations/platform-owner-write/0009_owner_session_generation.sql',
    'staging-migrations/platform-owner-write/0010_owner_grant_claim.sql',
  ]) {
    const sql = readFileSync(file, 'utf8');
    for (const stmt of sql.split('-- next statement').map(s => s.trim()).filter(Boolean)) {
      ctrlSqlite.exec(stmt);
    }
  }

  const now = Date.now();
  const inv = '1'.repeat(64);
  ctrlSqlite.prepare('INSERT INTO platform_shop_reservations VALUES (?,?,?,?,?)').run(
    h.scope.shopId, crypto.randomUUID(), 'HisabIQ Live Contract Shop', 'admin', now
  );
  ctrlSqlite.prepare('INSERT INTO platform_shop_bindings VALUES (?,?,?,?,?)').run(
    h.scope.shopId, h.scope.databaseId, h.scope.databaseMarker, 'admin', now
  );
  ctrlSqlite.prepare('INSERT INTO platform_owner_invitations VALUES (?,?,?,?,?,?,?)').run(
    inv, h.scope.shopId, 'https://accounts.google.com', h.ownerSubject, 'admin', now, now + 600_000
  );
  ctrlSqlite.prepare('INSERT INTO platform_first_shop_owners VALUES (?,?,?,?,?)').run(
    h.scope.shopId, inv, 'https://accounts.google.com', h.ownerSubject, now
  );
  // openRealOwnerShopDb already seeded shop_owner_write_grant at generation=1; start Control generation at 1 so issueOwnerSession advances cleanly to 2.
  ctrlSqlite.prepare('INSERT INTO platform_owner_session_generation(shop_id, generation) VALUES (?, 1)').run(h.scope.shopId);

  const env = {
    OWNER_AUTH_ORIGIN: origin,
    PLATFORM_AUTH_ORIGIN: 'https://admin.example.test',
    PLATFORM_OWNER_CLIENT_ID: clientId,
    PLATFORM_PILOT_SHOP_ID: h.scope.shopId,
    PLATFORM_PILOT_D1_ID: h.scope.databaseId,
    PLATFORM_PILOT_MARKER: h.scope.databaseMarker,
    PLATFORM_PILOT_DB: h.shopDb,
    CONTROL_DB: makeD1Wrapper(ctrlSqlite),
    OWNER_INGRESS: { limit: async () => ({ success: true }) },
    ASSETS: { fetch: async () => new Response('<html><body>ERP</body></html>') },
    OWNER_LOGIN_ENABLED: 'true',
    OWNER_DASHBOARD_BOOTSTRAP_ENABLED: 'true',
    OWNER_CATALOG_ENABLED: 'true',
    OWNER_CLEAN_PRODUCTS_ENABLED: 'true',
    OWNER_WRITE_GRANTS_ENABLED: 'true',
    OWNER_PRODUCTS_MASTER_ENABLED: 'true',
    OWNER_CUSTOMERS_ENABLED: 'true',
    OWNER_PARTIES_ENABLED: 'true',
    OWNER_MVP_PURCHASE_ENABLED: 'true',
    OWNER_MVP_POS_CASH_ENABLED: 'true',
    OWNER_MVP_CASH_RETURN_ENABLED: 'true',
    OWNER_MVP_SUPPLIER_CASH_PAY_ENABLED: 'true',
    OWNER_ANALYTICS_ENABLED: 'true',
    OWNER_SETTINGS_ENABLED: 'true',
    OWNER_POS_DRAFTS_ENABLED: 'true',
    OWNER_BANK_ENABLED: 'true',
    OWNER_EXPENSE_FINANCE_ENABLED: 'true',
    OWNER_PARTY_COUNTER_ENABLED: 'true',
    OWNER_RETURNS_EDITS_ENABLED: 'true',
    OWNER_STAFF_VENDORS_ENABLED: 'true',
    OWNER_DELETE_ENGINE_ENABLED: 'true',
  };

  const token = await issueOwnerSession(env, { issuer: 'https://accounts.google.com', subject: h.ownerSubject });
  assert.equal(typeof token, 'string');

  async function req(method, path, body) {
    const headers = { Cookie: '__Host-shererp-owner-session=' + token };
    if (method === 'POST') {
      headers.Origin = origin;
      headers['Content-Type'] = 'application/json';
    }
    const res = await ownerWorker.fetch(new Request(origin + path, {
      method,
      headers,
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    }), env);
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* non-json html */ }
    return { status: res.status, text, json };
  }

  return {
    h,
    token,
    env,
    req,
    close() {
      h.close();
      ctrlSqlite.close();
    },
  };
}

test('All 12 Owner modules respond 200 through real protectLogin middleware without query-param 400s', async () => {
  const ctx = await createLiveWorkerEnv();
  try {
    const { h, token, req } = ctx;
    const cs = h.seedOpenCashSession();
    const supId = h.seedSupplier({ name: 'Contract Supplier' });
    const bank = await addOwnerBankAccount(h.scope, {
      token,
      payload: { accountName: 'DBBL Contract', bankName: 'DBBL', accountType: 'Bank', openingBalance: '1000' },
    });
    assert.equal(bank.status, 'created');
    const p = await createOwnerProductWithMetadata(h.scope, {
      token,
      ownerSubject: h.ownerSubject,
      input: {
        operationId: '99999999-9999-4999-8999-999999999001',
        name: 'Contract Tile',
        nameBn: 'কন্ট্রাক্ট টাইলস',
        unit: 'Piece',
        purchasePrice: '30',
        sellingPrice: '40',
        stock: '15',
        minStock: '5',
        productType: 'Standard',
        components: [],
      },
    });
    assert.equal(p.status, 'created');
    h.seedCreditPurchase({
      supplierId: supId,
      cashSequence: cs,
      items: [{
        productId: p.id,
        productName: 'Contract Tile',
        unit: 'Piece',
        qtyMicro: 10_000_000,
        unitPricePaisa: 3000,
        sellPricePaisa: 4000,
        unitRevision: 0,
      }],
    });

    // Every single GET & POST read/query endpoint across all 12 Owner modules
    const checks = [
      ['GET', '/app'],
      ['GET', '/api/owner/auth/session'],
      ['GET', '/api/owner/app-shell'],
      ['GET', '/api/owner/catalog'],
      ['GET', '/api/owner/customers'],
      ['GET', '/api/owner/suppliers'],
      ['GET', '/api/owner/parties'],
      ['GET', '/api/owner/purchase/bootstrap'],
      ['GET', '/api/owner/purchases'],
      ['GET', '/api/owner/cash-session'],
      ['GET', '/api/owner/cash-session/next-opening'],
      ['GET', '/api/owner/cash-book'],
      ['GET', '/api/owner/sales'],
      ['GET', '/api/owner/sales/bank-accounts'],
      ['GET', '/api/owner/pos/bootstrap'],
      ['GET', '/api/owner/pos/drafts'],
      ['GET', '/api/owner/dashboard'],
      ['GET', '/api/owner/daybook/bootstrap'],
      ['GET', '/api/owner/reports/bootstrap'],
      ['GET', '/api/owner/reports/stock'],
      ['GET', '/api/owner/settings'],
      ['GET', '/api/owner/settings/invoice-design'],
      ['GET', '/api/owner/products/lots'],
      ['GET', '/api/owner/products/history'],
      ['GET', '/api/owner/products/lots/unpriced'],
      ['POST', '/api/owner/products/lots/query', {}],
      ['POST', '/api/owner/products/lots/query', { productId: p.id }],
      ['POST', '/api/owner/products/history/query', {}],
      ['POST', '/api/owner/products/history/query', { productId: p.id }],
      ['POST', '/api/owner/products/history/query', { productId: p.id, type: 'Opening' }],
      ['GET', '/api/owner/bank/accounts'],
      ['GET', '/api/owner/bank/transfers'],
      ['GET', '/api/owner/bank/ledger/bootstrap'],
      ['GET', '/api/owner/expenses/settings'],
      ['GET', '/api/owner/expenses/payees'],
      ['GET', '/api/owner/expenses/bootstrap'],
      ['GET', '/api/owner/finance/bootstrap'],
      ['GET', '/api/owner/counter/bootstrap'],
      ['GET', '/api/owner/counter/customers'],
      ['GET', '/api/owner/counter/suppliers'],
      ['GET', '/api/owner/purchase-returns'],
      ['GET', '/api/owner/returns/history'],
      ['GET', '/api/owner/roles'],
      ['GET', '/api/owner/users'],
      ['GET', '/api/owner/vendors'],
      ['GET', '/api/owner/delete-engine/modules'],
      ['GET', '/api/owner/delete-engine/deleted'],
      ['POST', '/api/owner/delete-engine/deleted/query', {}],
      ['POST', '/api/owner/delete-engine/deleted/query', { module: 'products' }],
      ['POST', '/api/owner/daybook/transactions', {}],
      ['POST', '/api/owner/reports/sales', {}],
      ['POST', '/api/owner/reports/purchase', {}],
      ['POST', '/api/owner/reports/cash-bank', {}],
      ['POST', '/api/owner/reports/profit', {}],
      ['POST', '/api/owner/reports/balance-sheet', {}],
      ['POST', '/api/owner/bank/ledger', { bankAccountId: bank.id }],
      ['POST', '/api/owner/cash-reconciliation/rows', {}],
      ['POST', '/api/owner/expenses/ledger', {}],
      ['POST', '/api/owner/finance/ledger', {}],
      ['POST', '/api/owner/purchase-returns/search', { query: 'PUR' }],
      ['POST', '/api/owner/returns/search-customers', { query: 'test' }],
      ['POST', '/api/owner/parties/matches', { name: 'Contract', phone: '017' }],
      ['GET', '/api/owner/returns/search/INV-000001'],
    ];

    for (const [method, path, body] of checks) {
      const out = await req(method, path, body);
      assert.equal(out.status, 200, `Expected 200 for ${method} ${path}, got ${out.status}: ${out.text.slice(0, 200)}`);
    }

    // Verify filtered POST query payloads return exact data
    const lotsFiltered = await req('POST', '/api/owner/products/lots/query', { productId: p.id });
    assert.equal(lotsFiltered.json.success, true);
    assert.equal(lotsFiltered.json.data.lots.length, 1);
    assert.equal(lotsFiltered.json.data.lots[0].lotId, 'LOT-000001');

    const histOpening = await req('POST', '/api/owner/products/history/query', { productId: p.id, type: 'Opening' });
    assert.equal(histOpening.json.success, true);
    assert.equal(histOpening.json.data.movements.length, 1);
    assert.equal(histOpening.json.data.movements[0].qtyDelta, 15);

    const delFiltered = await req('POST', '/api/owner/delete-engine/deleted/query', { module: 'products' });
    assert.equal(delFiltered.json.success, true);
    assert.ok(Array.isArray(delFiltered.json.data));

    // Confirm protectLogin still rejects URL query strings fail-closed
    const badQuery = await req('GET', '/api/owner/products/lots?productId=' + p.id);
    assert.equal(badQuery.status, 400);
    assert.equal(badQuery.json.error, 'Query parameters are unsupported');

    h.assertIntegrity();
  } finally {
    ctx.close();
  }
});

test('Static guard: frontend never sends URL query strings to /api/owner/* and Parties never mutates location.search', () => {
  const builder = readFileSync('scripts/build-owner-frontend.mjs', 'utf8');
  // Every /api/owner/ path in build-owner-frontend.mjs must never append a URL '?' query parameter
  assert.doesNotMatch(
    builder,
    /\/api\/owner\/[^\n;]*\?[A-Za-z0-9_]+=/,
    'scripts/build-owner-frontend.mjs must never send URL query strings to /api/owner/* (blocked by protectLogin)'
  );
  assert.ok(builder.includes('/api/owner/products/lots/query'));
  assert.ok(builder.includes('/api/owner/products/history/query'));
  assert.ok(builder.includes('/api/owner/delete-engine/deleted/query'));

  // Scan all UI modules under src/ui/ for /api/owner/* query strings
  const uiFiles = [];
  const walk = dir => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith('.js') || entry.name.endsWith('.mjs')) uiFiles.push(full);
    }
  };
  walk('src/ui');
  for (const file of uiFiles) {
    const src = readFileSync(file, 'utf8');
    assert.doesNotMatch(
      src,
      /\/api\/owner\/[^\n;]*\?[A-Za-z0-9_]+=/,
      `${file} must never send URL query strings to /api/owner/*`
    );
  }

  // Party workspace must use hash navigation (#party=...) instead of mutating location.search (?id=...)
  const partyUi = readFileSync('src/ui/hisabiq/party-workspace.mjs', 'utf8');
  assert.doesNotMatch(
    partyUi,
    /url\.searchParams\.set\(/,
    'party-workspace.mjs must not set URL searchParams on /app (reloading /app?id=... triggers protectLogin 400)'
  );
  assert.match(partyUi, /hashParams\.set\('party'/);
});

test('T8 RED/GREEN: owner_delete_log unfiltered read uses idx_owner_delete_log_time (no temp B-tree sort) and src/modules has zero dead c.req.query calls', async () => {
  const h = await openRealOwnerShopDb();
  try {
    const plan = h.sqlite.prepare(`
      EXPLAIN QUERY PLAN
      SELECT delete_id, module_key, record_id, record_date, amount_paisa,
             display_name, reason_text, actor_id, created_at_ms
      FROM owner_delete_log
      ORDER BY created_at_ms DESC, sequence DESC LIMIT 500
    `).all();
    const details = plan.map(r => String(r.detail || '')).join(' | ');
    assert.match(details, /idx_owner_delete_log_time/, `Expected idx_owner_delete_log_time in plan, got: ${details}`);
    assert.doesNotMatch(details, /TEMP B-TREE/i, `Unfiltered owner_delete_log read must not use TEMP B-TREE sort: ${details}`);
    h.assertIntegrity();
  } finally {
    h.close();
  }

  for (const entry of readdirSync('src/modules', { withFileTypes: true })) {
    if (!entry.isFile() || entry.name.endsWith('.d.ts') || (!entry.name.endsWith('.js') && !entry.name.endsWith('.ts'))) continue;
    const src = readFileSync(join('src/modules', entry.name), 'utf8');
    assert.doesNotMatch(
      src,
      /\bc\.req\.query\b/,
      `src/modules/${entry.name} must not call c.req.query (protectLogin rejects URL query strings fail-closed)`
    );
  }
});
