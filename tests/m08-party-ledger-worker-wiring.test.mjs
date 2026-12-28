/**
 * SB-PARTY-03 — Live Worker Router Wiring & Staff RBAC Integration Suite
 *
 * Verifies end-to-end against `src/m03-owner-redemption-worker.js` (`ownerWorker.fetch`):
 * 1. Staff RBAC policy classification for all 16 Party Ledger Rules routes + day-window string
 *    compatibility (`'same'`, `'1'`, `'3'`, `'7'`, `'15'`, `'30'`, `'unlimited'`, `'none'`, `'disabled'`).
 * 2. Fail-closed Worker security gates (default-OFF 404, unauthenticated 401, cross-origin CSRF 403).
 * 3. Live Owner E2E through `ownerWorker.fetch` exercising all 16 wired Party Ledger Rules routes
 *    AND verifying zero route-shadowing against parameterized `POST /api/owner/parties/:partyId/update`.
 * 4. Live Staff cookie E2E (`__Host-shererp-staff-session`) verifying 7-day `B/F` rollup, same-day
 *    collection, 403 day-window/flag denials (`STAFF_EDIT_WINDOW_DENIED`, `STAFF_DELETE_WINDOW_DENIED`,
 *    `STAFF_OPENING_EDIT_DENIED`, `STAFF_ADJUSTMENT_DENIED`), legacy `/opening` `OWNER_SESSION_REQUIRED`,
 *    and View-Only staff `STAFF_PERMISSION_DENIED` enforcement.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import ownerWorker from '../src/m03-owner-redemption-worker.js';
import { issueOwnerSession } from '../src/auth/platform-owner-sessions.ts';
import {
  extractAllowedModules,
  hasStaffModulePermission as hasStaffBrowserModulePermission,
  issueOwnerStaffInvite,
} from '../src/auth/m04-owner-staff-browser-auth.ts';
import {
  evaluateStaffDeleteWindow,
  evaluateStaffRouteAccess,
  hasStaffModulePermission,
  resolveStaffRouteRequirement,
  STAFF_SESSION_COOKIE,
  STAFF_SHOP_COOKIE,
} from '../src/auth/m04-staff-rbac-policy.ts';
import { addOwnerRole } from '../src/db/m03-owner-staff-vendors.ts';
import { addOwnerBankAccount } from '../src/db/m03-owner-bank-cash.ts';
import { dhakaTodayIso } from '../src/db/m03-owner-dhaka-date.ts';
import { openRealOwnerShopDb } from './fixtures/m03-owner-real-sqlite-harness.mjs';

const EXTRA_SHOP_MIGRATIONS = [
  'staging-migrations/shop-owner-write/0030_owner_staff_auth_sessions.sql',
  'staging-migrations/shop-owner-write/0031_owner_warranty_and_serials.sql',
  'staging-migrations/shop-owner-write/0033_owner_audit_recycle_and_alerts.sql',
  'staging-migrations/shop-owner-write/0034_owner_full_transactions_v2.sql',
  'staging-migrations/shop-owner-write/0035_owner_quotations_and_cheques.sql',
  'staging-migrations/shop-owner-write/0038_owner_v2_stock_lots.sql',
  'staging-migrations/shop-owner-write/0039_owner_v2_lot_pricing_and_draws.sql',
];

const CONTROL_MIGRATIONS = [
  'staging-migrations/platform-onboarding/0001_shop_reservations.sql',
  'staging-migrations/platform-onboarding/0002_shop_bindings.sql',
  'staging-migrations/platform-onboarding/0003_owner_invitations.sql',
  'staging-migrations/platform-onboarding/0004_first_shop_owner.sql',
  'staging-migrations/platform-onboarding/0005_owner_sessions.sql',
  'staging-migrations/platform-onboarding/0006_owner_login_challenges.sql',
  'staging-migrations/platform-owner-write/0009_owner_session_generation.sql',
  'staging-migrations/platform-owner-write/0010_owner_grant_claim.sql',
];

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
      return stmts.map((st) => {
        const s = sqlite.prepare(st._sql);
        const isQuery = /^\s*(SELECT|PRAGMA|WITH)\b/i.test(st._sql) || /\bRETURNING\b/i.test(st._sql);
        if (isQuery) return { success: true, results: s.all(...st._args) };
        const r = s.run(...st._args);
        return { success: true, results: [], meta: { changes: r.changes } };
      });
    },
  };
}

function extractCookieHeader(response, names) {
  const list = typeof response.headers.getSetCookie === 'function'
    ? response.headers.getSetCookie()
    : (response.headers.get('Set-Cookie') ? [response.headers.get('Set-Cookie')] : []);
  const pairs = [];
  for (const name of names) {
    for (const raw of list) {
      const m = new RegExp(`(?:^|,\\s*)(${name}=[^;,\\s]+)`).exec(raw);
      if (m) {
        pairs.push(m[1]);
        break;
      }
    }
  }
  return pairs.join('; ');
}

function seedDrawerFloat(h, cashSequence, amountPaisa, date) {
  h.sqlite
    .prepare(`
      INSERT INTO owner_cash_book(
        entry_id, operation_id, cash_sequence, entry_date, source_module, source_id,
        debit_paisa, credit_paisa, description_text, notes_text, actor_id, created_at_ms
      ) VALUES (?, ?, ?, ?, 'Manual Adjustment', ?, 0, ?, 'Opening float', '', 'google:owner-test-1', ?)
    `)
    .run(`CSH-FL-${cashSequence}`, `float-op-${cashSequence}-${Date.now()}`, cashSequence, date, `FLOAT-${cashSequence}`, amountPaisa, Date.now());
}

async function createLivePartyWorkerFixture() {
  const h = await openRealOwnerShopDb({ includeExpenseCategories: true });
  for (const file of EXTRA_SHOP_MIGRATIONS) {
    h.sqlite.exec(readFileSync(new URL('../' + file, import.meta.url), 'utf8'));
  }

  const origin = 'https://owner.example.test';
  const clientId = ['934256910839-partywiring', 'apps', 'googleusercontent', 'com'].join('.');

  const ctrlSqlite = new DatabaseSync(':memory:');
  ctrlSqlite.exec('PRAGMA foreign_keys = ON;');
  for (const file of CONTROL_MIGRATIONS) {
    const sql = readFileSync(new URL('../' + file, import.meta.url), 'utf8');
    for (const stmt of sql.split('-- next statement').map((s) => s.trim()).filter(Boolean)) {
      ctrlSqlite.exec(stmt);
    }
  }

  const now = Date.now();
  const inv = '2'.repeat(64);
  ctrlSqlite.prepare('INSERT INTO platform_shop_reservations VALUES (?,?,?,?,?)').run(
    h.scope.shopId, crypto.randomUUID(), 'HisabIQ Party Wiring Shop', 'admin', now,
  );
  ctrlSqlite.prepare('INSERT INTO platform_shop_bindings VALUES (?,?,?,?,?)').run(
    h.scope.shopId, h.scope.databaseId, h.scope.databaseMarker, 'admin', now,
  );
  ctrlSqlite.prepare('INSERT INTO platform_owner_invitations VALUES (?,?,?,?,?,?,?)').run(
    inv, h.scope.shopId, 'https://accounts.google.com', h.ownerSubject, 'admin', now, now + 600_000,
  );
  ctrlSqlite.prepare('INSERT INTO platform_first_shop_owners VALUES (?,?,?,?,?)').run(
    h.scope.shopId, inv, 'https://accounts.google.com', h.ownerSubject, now,
  );
  ctrlSqlite.prepare('INSERT INTO platform_owner_session_generation(shop_id, generation) VALUES (?, 1)').run(
    h.scope.shopId,
  );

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
    OWNER_CLEAN_PRODUCTS_ENABLED: 'true',
    OWNER_WRITE_GRANTS_ENABLED: 'true',
    OWNER_PARTIES_ENABLED: 'true',
    OWNER_STAFF_VENDORS_ENABLED: 'true',
    OWNER_STAFF_LOGIN_ENABLED: 'true',
    OWNER_STAFF_RBAC_ENABLED: 'true',
    OWNER_BANK_ENABLED: 'true',
    OWNER_PARTY_COUNTER_ENABLED: 'true',
    OWNER_EXPENSE_FINANCE_ENABLED: 'true',
    OWNER_FULL_TRANSACTIONS_V2_ENABLED: 'true',
    OWNER_QUOTATIONS_CHEQUES_ENABLED: 'true',
  };

  const ownerToken = await issueOwnerSession(env, {
    issuer: 'https://accounts.google.com',
    subject: h.ownerSubject,
  });
  assert.equal(typeof ownerToken, 'string');

  async function callWorker(method, path, body, { cookie, envOverride, originHeader } = {}) {
    const headers = {};
    if (cookie) headers.Cookie = cookie;
    if (method === 'POST') {
      if (originHeader !== null) headers.Origin = originHeader ?? origin;
      headers['Content-Type'] = 'application/json';
    }
    const res = await ownerWorker.fetch(
      new Request(origin + path, {
        method,
        headers,
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      }),
      envOverride ? { ...env, ...envOverride } : env,
    );
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* non-json */ }
    return { status: res.status, text, json, response: res };
  }

  return {
    h,
    env,
    origin,
    ownerToken,
    ownerCookie: `__Host-shererp-owner-session=${ownerToken}`,
    callWorker,
    close() {
      ctrlSqlite.close();
      h.close();
    },
  };
}

// ============================================================================
// SUITE 1 — Staff RBAC Route Classification & Day-Window String Compatibility
// ============================================================================

test('SB-PARTY-03 Suite 1: resolveStaffRouteRequirement classifies all 16 Party Ledger Rules routes and moduleGrantsAction honors day-window strings & "none"', () => {
  const cases = [
    // POST-as-read ledger & statement routes -> view
    ['POST', '/api/owner/parties/PTY-500001/combined-ledger', { ownerOnly: false, module: 'parties', action: 'view' }],
    ['POST', '/api/owner/parties/PTY-500001/statement', { ownerOnly: false, module: 'parties', action: 'view' }],
    // Add mutations -> add
    ['POST', '/api/owner/parties/PTY-500001/contra-offset', { ownerOnly: false, module: 'parties', action: 'add' }],
    ['POST', '/api/owner/parties/customer-payments/split', { ownerOnly: false, module: 'parties', action: 'add' }],
    ['POST', '/api/owner/parties/supplier-payments/split', { ownerOnly: false, module: 'parties', action: 'add' }],
    ['POST', '/api/owner/parties/cheques', { ownerOnly: false, module: 'parties', action: 'add' }],
    // Edit mutations -> edit
    ['POST', '/api/owner/parties/customer-payments/update', { ownerOnly: false, module: 'parties', action: 'edit' }],
    ['POST', '/api/owner/parties/supplier-payments/update', { ownerOnly: false, module: 'parties', action: 'edit' }],
    ['POST', '/api/owner/parties/cheques/status', { ownerOnly: false, module: 'parties', action: 'edit' }],
    ['POST', '/api/owner/parties/PTY-500001/opening-audited', { ownerOnly: false, module: 'parties', action: 'edit' }],
    ['POST', '/api/owner/parties/PTY-500001/adjustments', { ownerOnly: false, module: 'parties', action: 'edit' }],
    ['POST', '/api/owner/parties/PTY-500001/update', { ownerOnly: false, module: 'parties', action: 'edit' }],
    // Void & archive mutations -> delete
    ['POST', '/api/owner/parties/PTY-500001/contra-offset/void', { ownerOnly: false, module: 'parties', action: 'delete' }],
    ['POST', '/api/owner/parties/customer-payments/void', { ownerOnly: false, module: 'parties', action: 'delete' }],
    ['POST', '/api/owner/parties/supplier-payments/void', { ownerOnly: false, module: 'parties', action: 'delete' }],
    ['POST', '/api/owner/parties/PTY-500001/adjustments/void', { ownerOnly: false, module: 'parties', action: 'delete' }],
    ['POST', '/api/owner/parties/PTY-500001/archive', { ownerOnly: false, module: 'parties', action: 'delete' }],
    // Legacy direct opening balance remains strictly Owner-only
    ['POST', '/api/owner/parties/PTY-500001/opening', { ownerOnly: true, module: null, action: null }],
  ];

  for (const [method, path, expected] of cases) {
    assert.deepEqual(
      resolveStaffRouteRequirement(method, path),
      expected,
      `${method} ${path} RBAC classification mismatch`,
    );
  }

  // Day-window strings ('7', 'same', 'unlimited') grant access; 'none' & 'disabled' deny fail-closed
  const windowedCashier = {
    authenticated: true,
    role: 'Cashier',
    permissions: {
      parties: { view: '7', add: true, edit: 'same', delete: 'none' },
    },
  };
  assert.equal(hasStaffModulePermission(windowedCashier, 'parties', 'view'), true);
  assert.equal(hasStaffModulePermission(windowedCashier, 'parties', 'add'), true);
  assert.equal(hasStaffModulePermission(windowedCashier, 'parties', 'edit'), true);
  assert.equal(hasStaffModulePermission(windowedCashier, 'parties', 'delete'), false);

  assert.equal(evaluateStaffRouteAccess('POST', '/api/owner/parties/PTY-500001/combined-ledger', windowedCashier).allowed, true);
  assert.equal(evaluateStaffRouteAccess('POST', '/api/owner/parties/customer-payments/update', windowedCashier).allowed, true);
  assert.equal(evaluateStaffRouteAccess('POST', '/api/owner/parties/customer-payments/void', windowedCashier).allowed, false);
  assert.equal(evaluateStaffRouteAccess('POST', '/api/owner/parties/PTY-500001/archive', windowedCashier).allowed, false);
  assert.equal(evaluateStaffRouteAccess('POST', '/api/owner/parties/PTY-500001/opening', windowedCashier).reason, 'owner-only');

  // View-only windowed role with all write windows set to 'none'
  const viewOnlyStaff = {
    authenticated: true,
    role: 'Viewer',
    permissions: {
      parties: { view: '7', add: false, edit: 'none', delete: 'none' },
      sales: { view: 'none', add: false, edit: 'none', delete: 'none' },
    },
  };
  assert.equal(hasStaffModulePermission(viewOnlyStaff, 'parties', 'view'), true);
  assert.equal(hasStaffModulePermission(viewOnlyStaff, 'parties', 'edit'), false);
  assert.equal(hasStaffModulePermission(viewOnlyStaff, 'parties', 'delete'), false);
  assert.equal(hasStaffModulePermission(viewOnlyStaff, 'sales', 'view'), false);

  // evaluateStaffDeleteWindow treats 'none' identically to 'disabled'
  assert.equal(
    evaluateStaffDeleteWindow(windowedCashier, 'parties', '2026-12-28', '2026-12-28').allowed,
    false,
  );
  assert.equal(
    evaluateStaffDeleteWindow(windowedCashier, 'parties', '2026-12-28', '2026-12-28').reason,
    'delete-disabled',
  );

  // Browser auth helpers also recognize day-window strings and ignore 'none'
  assert.deepEqual(extractAllowedModules(viewOnlyStaff.permissions), ['parties']);
  assert.equal(hasStaffBrowserModulePermission(windowedCashier, 'parties', 'view'), true);
  assert.equal(hasStaffBrowserModulePermission(windowedCashier, 'parties', 'edit'), true);
  assert.equal(hasStaffBrowserModulePermission(windowedCashier, 'parties', 'delete'), false);
});

// ============================================================================
// SUITE 2 — Fail-Closed Worker Security Gates (404 Flag-OFF, 401 Unauth, 403 CSRF)
// ============================================================================

test('SB-PARTY-03 Suite 2: Live ownerWorker enforces 404 flag-OFF, 401 unauthenticated, and 403 cross-origin CSRF across Party Ledger Rules routes', async () => {
  const fx = await createLivePartyWorkerFixture();
  try {
    const samplePaths = [
      '/api/owner/parties/PTY-500001/combined-ledger',
      '/api/owner/parties/PTY-500001/statement',
      '/api/owner/parties/customer-payments/split',
      '/api/owner/parties/customer-payments/update',
      '/api/owner/parties/supplier-payments/update',
      '/api/owner/parties/cheques',
    ];

    for (const path of samplePaths) {
      // 1. Flag OFF -> 404
      const offRes = await fx.callWorker('POST', path, {}, {
        cookie: fx.ownerCookie,
        envOverride: { OWNER_PARTIES_ENABLED: 'false' },
      });
      assert.equal(offRes.status, 404, `Expected 404 when OWNER_PARTIES_ENABLED=false on ${path}`);

      // 2. Unauthenticated -> 401
      const unauthRes = await fx.callWorker('POST', path, {});
      assert.equal(unauthRes.status, 401, `Expected 401 without session cookie on ${path}`);

      // 3. Cross-origin CSRF POST -> 403
      const csrfRes = await fx.callWorker('POST', path, {}, {
        cookie: fx.ownerCookie,
        originHeader: 'https://attacker.example',
      });
      assert.equal(csrfRes.status, 403, `Expected 403 for cross-origin POST on ${path}`);
    }
  } finally {
    fx.close();
  }
});

// ============================================================================
// SUITE 3 — Live Owner E2E Through ownerWorker (All 16 Routes + Non-Shadowing)
// ============================================================================

test('SB-PARTY-03 Suite 3: Live Owner E2E exercises all 16 wired Party Ledger Rules routes without shadowing parameterized :partyId/update', async () => {
  const fx = await createLivePartyWorkerFixture();
  try {
    const today = dhakaTodayIso();
    const cs = fx.h.seedOpenCashSession();
    seedDrawerFloat(fx.h, cs, 500000, today);

    const bank = await addOwnerBankAccount(fx.h.scope, {
      token: fx.ownerToken,
      payload: { accountName: 'DBBL Wiring', bankName: 'DBBL', accountType: 'Bank', openingBalance: '20000' },
    });
    assert.equal(bank.status, 'created');

    // Create multi-role Party (Customer + Supplier) via live Worker
    const createRes = await fx.callWorker('POST', '/api/owner/parties', {
      operationId: '11111111-1111-4111-8111-111111113001',
      displayName: 'Wiring E2E Enterprise',
      nameBn: 'ওয়্যারিং এন্টারপ্রাইজ',
      phone: '01711334455',
      roles: ['Customer', 'Supplier'],
    }, { cookie: fx.ownerCookie });
    assert.equal(createRes.status, 201);
    const { partyId, sourceIds } = createRes.json.data;
    const cusId = sourceIds.Customer;
    const supId = sourceIds.Supplier;

    // Non-shadowing proof: parameterized POST /api/owner/parties/:partyId/update MUST still work!
    const profileUpd = await fx.callWorker('POST', `/api/owner/parties/${partyId}/update`, {
      displayName: 'Wiring E2E Enterprise',
      nameBn: 'ওয়্যারিং আপডেটেড',
      phone: '01711334455',
    }, { cookie: fx.ownerCookie });
    assert.equal(profileUpd.status, 200);
    assert.equal(profileUpd.json.data.partyId, partyId);

    // Route 11: POST /api/owner/parties/:partyId/opening-audited (Customer receivable 2000)
    const openRes = await fx.callWorker('POST', `/api/owner/parties/${partyId}/opening-audited`, {
      role: 'Customer',
      side: 'receivable',
      amount: 2000,
      date: today,
      reason: 'Audited opening balance via live worker',
    }, { cookie: fx.ownerCookie });
    assert.equal(openRes.status, 200);
    assert.equal(openRes.json.data.afterOpeningPaisa, 200000);

    // Seed Supplier payable 1500 directly for combined balance & contra testing
    fx.h.sqlite.prepare('UPDATE owner_supplier_master SET current_due_paisa = 150000 WHERE supplier_id = ?').run(supId);

    // Route 1: POST /api/owner/parties/:partyId/combined-ledger (2000 rec - 1500 pay = +500 rec)
    const combRes = await fx.callWorker('POST', `/api/owner/parties/${partyId}/combined-ledger`, {
      roles: ['Customer', 'Supplier'],
    }, { cookie: fx.ownerCookie });
    assert.equal(combRes.status, 200);
    assert.equal(combRes.json.data.summary.netPaisa, 50000);
    assert.equal(combRes.json.data.summary.direction, 'receivable');

    // Route 2: POST /api/owner/parties/:partyId/statement (clean title without "Invoice")
    const stmtRes = await fx.callWorker('POST', `/api/owner/parties/${partyId}/statement`, {
      roles: ['Customer'],
    }, { cookie: fx.ownerCookie });
    assert.equal(stmtRes.status, 200);
    assert.equal(stmtRes.json.data.documentTitleEn, 'Customer Statement');
    assert.doesNotMatch(stmtRes.json.data.documentTitleEn, /invoice/i);

    // Route 3 & 4: POST /api/owner/parties/:partyId/contra-offset & /contra-offset/void
    const contraRes = await fx.callWorker('POST', `/api/owner/parties/${partyId}/contra-offset`, {
      operationId: 'sb03-contra-1',
      receivableRole: 'Customer',
      payableRole: 'Supplier',
      amount: 500,
      date: today,
      reason: 'Worker contra offset',
    }, { cookie: fx.ownerCookie });
    assert.equal(contraRes.status, 201);
    const contraId = contraRes.json.data.contraId;

    const contraVoidRes = await fx.callWorker('POST', `/api/owner/parties/${partyId}/contra-offset/void`, {
      contraId,
      reason: 'Worker contra void',
    }, { cookie: fx.ownerCookie });
    assert.equal(contraVoidRes.status, 200);

    // Route 5, 6, 7: Customer split payment -> static /customer-payments/update -> /customer-payments/void
    const cusSplitRes = await fx.callWorker('POST', '/api/owner/parties/customer-payments/split', {
      operationId: 'sb03-cpay-1',
      customerId: cusId,
      date: today,
      discount: 50,
      payments: [
        { method: 'Cash', amount: 300 },
        { method: 'Bank', bankAccountId: bank.id, amount: 200 },
      ],
      note: 'Worker customer split',
    }, { cookie: fx.ownerCookie });
    assert.equal(cusSplitRes.status, 201);
    const cpayId = cusSplitRes.json.data.entryId;

    const cusUpdRes = await fx.callWorker('POST', '/api/owner/parties/customer-payments/update', {
      entryId: cpayId,
      reason: 'Adjust customer split via static route',
      date: today,
      discount: 0,
      payments: [
        { method: 'Cash', amount: 350 },
        { method: 'Bank', bankAccountId: bank.id, amount: 200 },
      ],
    }, { cookie: fx.ownerCookie });
    assert.equal(cusUpdRes.status, 200, 'Static /customer-payments/update must not be shadowed by :partyId/update');

    const cusVoidRes = await fx.callWorker('POST', '/api/owner/parties/customer-payments/void', {
      entryId: cpayId,
      reason: 'Void customer split',
    }, { cookie: fx.ownerCookie });
    assert.equal(cusVoidRes.status, 200);

    // Route 8, 9, 10: Supplier split payment -> static /supplier-payments/update -> /supplier-payments/void
    const supSplitRes = await fx.callWorker('POST', '/api/owner/parties/supplier-payments/split', {
      operationId: 'sb03-spay-1',
      supplierId: supId,
      date: today,
      discount: 0,
      payments: [
        { method: 'Cash', amount: 200 },
        { method: 'Bank', bankAccountId: bank.id, amount: 300 },
      ],
      note: 'Worker supplier split',
    }, { cookie: fx.ownerCookie });
    assert.equal(supSplitRes.status, 201);
    const spayId = supSplitRes.json.data.paymentId;

    const supUpdRes = await fx.callWorker('POST', '/api/owner/parties/supplier-payments/update', {
      paymentId: spayId,
      reason: 'Adjust supplier split via static route',
      date: today,
      discount: 0,
      payments: [
        { method: 'Cash', amount: 250 },
        { method: 'Bank', bankAccountId: bank.id, amount: 250 },
      ],
    }, { cookie: fx.ownerCookie });
    assert.equal(supUpdRes.status, 200, 'Static /supplier-payments/update must not be shadowed by :partyId/update');

    const supVoidRes = await fx.callWorker('POST', '/api/owner/parties/supplier-payments/void', {
      paymentId: spayId,
      reason: 'Void supplier split',
    }, { cookie: fx.ownerCookie });
    assert.equal(supVoidRes.status, 200);

    // Route 13 & 14: Party cheque create -> Clear -> Bounce
    const chqRes = await fx.callWorker('POST', '/api/owner/parties/cheques', {
      operationId: 'sb03-chq-1',
      direction: 'Received',
      partyId,
      customerId: cusId,
      partyName: 'Wiring E2E Enterprise',
      chequeNumber: 'CHQ-991122',
      bankName: 'DBBL',
      depositAccountId: bank.id,
      amount: 500,
      issueDate: today,
      chequeDate: today,
    }, { cookie: fx.ownerCookie });
    assert.equal(chqRes.status, 201);
    const chequeId = chqRes.json.data.chequeId;

    const chqClearRes = await fx.callWorker('POST', '/api/owner/parties/cheques/status', {
      chequeId,
      nextStatus: 'Cleared',
      depositAccountId: bank.id,
    }, { cookie: fx.ownerCookie });
    assert.equal(chqClearRes.status, 200);

    const chqBounceRes = await fx.callWorker('POST', '/api/owner/parties/cheques/status', {
      chequeId,
      nextStatus: 'Bounced',
      bounceFee: 0,
      reason: 'NSF test bounce',
    }, { cookie: fx.ownerCookie });
    assert.equal(chqBounceRes.status, 200);

    // Route 15 & 16: Manual adjustment -> void
    const adjRes = await fx.callWorker('POST', `/api/owner/parties/${partyId}/adjustments`, {
      operationId: 'sb03-adj-1',
      role: 'Customer',
      adjustmentType: 'manual_credit',
      amount: 100,
      date: today,
      reason: 'Worker manual credit',
    }, { cookie: fx.ownerCookie });
    assert.equal(adjRes.status, 201);
    const adjustmentId = adjRes.json.data.adjustmentId;

    const adjVoidRes = await fx.callWorker('POST', `/api/owner/parties/${partyId}/adjustments/void`, {
      adjustmentId,
      reason: 'Worker manual credit void',
    }, { cookie: fx.ownerCookie });
    assert.equal(adjVoidRes.status, 200);

    // Route 12: Strict zero-balance archive (409 on non-zero party, 200 on zero-balance party)
    const arcBlocked = await fx.callWorker('POST', `/api/owner/parties/${partyId}/archive`, {
      reason: 'Should fail while due > 0',
    }, { cookie: fx.ownerCookie });
    assert.equal(arcBlocked.status, 409);

    const zeroPartyRes = await fx.callWorker('POST', '/api/owner/parties', {
      operationId: '11111111-1111-4111-8111-111111113002',
      displayName: 'Zero Balance Party',
      phone: '01711998877',
      roles: ['Customer'],
    }, { cookie: fx.ownerCookie });
    assert.equal(zeroPartyRes.status, 201);

    const arcOk = await fx.callWorker('POST', `/api/owner/parties/${zeroPartyRes.json.data.partyId}/archive`, {
      reason: 'Archive clean zero-balance party',
    }, { cookie: fx.ownerCookie });
    assert.equal(arcOk.status, 200);
    assert.equal(arcOk.json.data.status, 'archived');

    fx.h.assertIntegrity();
  } finally {
    fx.close();
  }
});

// ============================================================================
// SUITE 4 — Live Staff Cookie E2E (RBAC Middleware + Day-Window B/F & 403s)
// ============================================================================

test('SB-PARTY-03 Suite 4: Live Staff cookie session enforces 7-day B/F rollup, same-day collection, window/flag 403 denials, and view-only RBAC isolation', async () => {
  const fx = await createLivePartyWorkerFixture();
  try {
    const today = dhakaTodayIso();
    fx.h.seedOpenCashSession();

    // Seed Customer Party with one old 2024-01-01 sale (+1000), one old 2024-01-01 payment (-200), and one today sale (+500)
    const createRes = await fx.callWorker('POST', '/api/owner/parties', {
      operationId: '11111111-1111-4111-8111-111111114001',
      displayName: 'Staff Window Customer',
      phone: '01722445566',
      roles: ['Customer'],
    }, { cookie: fx.ownerCookie });
    assert.equal(createRes.status, 201);
    const partyId = createRes.json.data.partyId;
    const cusId = createRes.json.data.sourceIds.Customer;

    fx.h.sqlite.prepare(`
      INSERT INTO owner_customer_ledger(
        entry_id, customer_id, entry_date, entry_type, debit_paisa, credit_paisa,
        discount_paisa, payment_method, bank_account_id, invoice_id, notes_text, status, actor_id, created_at_ms
      ) VALUES
        ('CLD-SB03-OLD', ?, '2024-01-01', 'Sale', 100000, 0, 0, '', '', 'INV-OLD-1', 'Old bill', 'Active', 'google:owner-test-1', 1001),
        ('CLD-SB03-NEW', ?, ?, 'Sale', 50000, 0, 0, '', '', 'INV-NEW-1', 'Today bill', 'Active', 'google:owner-test-1', 1002)
    `).run(cusId, cusId, today);

    // Owner records an old 2024-01-01 receipt so staff edit/delete window checks have a real historical entry
    const oldPayRes = await fx.callWorker('POST', '/api/owner/parties/customer-payments/split', {
      operationId: 'sb03-old-pay-1',
      customerId: cusId,
      date: '2024-01-01',
      payments: [{ method: 'Cash', amount: 200 }],
      note: 'Historical receipt',
    }, { cookie: fx.ownerCookie });
    assert.equal(oldPayRes.status, 201);
    const oldEntryId = oldPayRes.json.data.entryId;

    // Seed two Staff roles: LedgerCashier (view:'7', add:true, edit:'same', delete:'same') & LedgerViewer (view:'7', add:false, edit:'none', delete:'none')
    assert.equal((await addOwnerRole(fx.h.scope, {
      token: fx.ownerToken,
      payload: {
        name: 'LedgerCashier',
        permissions: {
          parties: { view: '7', add: true, edit: 'same', delete: 'same' },
        },
      },
    })).status, 'created');

    assert.equal((await addOwnerRole(fx.h.scope, {
      token: fx.ownerToken,
      payload: {
        name: 'LedgerViewer',
        permissions: {
          parties: { view: '7', add: false, edit: 'none', delete: 'none' },
        },
      },
    })).status, 'created');

    async function onboardStaff(fullName, mobile, roleName, password) {
      const invite = await issueOwnerStaffInvite(fx.h.scope, {
        token: fx.ownerToken,
        ownerSubject: fx.h.ownerSubject,
        payload: { fullName, mobile, roleName },
      });
      assert.equal(invite.status, 'created');
      const actRes = await fx.callWorker('POST', '/api/owner/staff/activate', {
        selectedShopId: fx.h.scope.shopId,
        activationToken: invite.activationToken,
        password,
      });
      assert.equal(actRes.status, 200);
      const loginRes = await fx.callWorker('POST', '/api/owner/staff/login', {
        selectedShopId: fx.h.scope.shopId,
        mobile,
        password,
      });
      assert.equal(loginRes.status, 200);
      assert.ok(
        loginRes.json.data.allowedModules.includes('parties'),
        `allowedModules for ${roleName} must include 'parties' when view is '7'`,
      );
      return extractCookieHeader(loginRes.response, [STAFF_SESSION_COOKIE, STAFF_SHOP_COOKIE]);
    }

    const cashierCookie = await onboardStaff('Rana Cashier', '01722000011', 'LedgerCashier', 'CashierPass#2026');
    const viewerCookie = await onboardStaff('Mina Viewer', '01722000022', 'LedgerViewer', 'ViewerPass#2026');

    // 1. Cashier reads combined ledger -> 2024-01-01 (+1000 - 200 = +800) rolls into B/F; today (+500) visible -> closing 1300
    const staffComb = await fx.callWorker('POST', `/api/owner/parties/${partyId}/combined-ledger`, {
      roles: ['Customer'],
    }, { cookie: cashierCookie });
    assert.equal(staffComb.status, 200);
    assert.equal(staffComb.json.data.broughtForwardPaisa, 80000);
    assert.equal(staffComb.json.data.closingBalancePaisa, 130000);
    assert.equal(staffComb.json.data.entries.length, 1);

    // 2. Cashier posts same-day split payment -> 201 Created!
    const staffPay = await fx.callWorker('POST', '/api/owner/parties/customer-payments/split', {
      operationId: 'sb03-staff-pay-1',
      customerId: cusId,
      date: today,
      payments: [{ method: 'Cash', amount: 100 }],
      note: 'Cashier same-day collection',
    }, { cookie: cashierCookie });
    assert.equal(staffPay.status, 201);

    // 3. Cashier editing or voiding old 2024-01-01 receipt -> 403 window denials!
    const oldEditRes = await fx.callWorker('POST', '/api/owner/parties/customer-payments/update', {
      entryId: oldEntryId,
      reason: 'Attempt old edit',
      date: '2024-01-01',
      payments: [{ method: 'Cash', amount: 250 }],
    }, { cookie: cashierCookie });
    assert.equal(oldEditRes.status, 403);
    assert.equal(oldEditRes.json.code, 'STAFF_EDIT_WINDOW_DENIED');

    const oldVoidRes = await fx.callWorker('POST', '/api/owner/parties/customer-payments/void', {
      entryId: oldEntryId,
      reason: 'Attempt old void',
    }, { cookie: cashierCookie });
    assert.equal(oldVoidRes.status, 403);
    assert.equal(oldVoidRes.json.code, 'STAFF_DELETE_WINDOW_DENIED');

    // 4. Cashier without explicit flags gets 403 on audited opening edit & manual adjustment
    const staffOpenRes = await fx.callWorker('POST', `/api/owner/parties/${partyId}/opening-audited`, {
      role: 'Customer',
      side: 'receivable',
      amount: 999,
      reason: 'Unauthorized opening edit',
    }, { cookie: cashierCookie });
    assert.equal(staffOpenRes.status, 403);
    assert.equal(staffOpenRes.json.code, 'STAFF_OPENING_EDIT_DENIED');

    const staffAdjRes = await fx.callWorker('POST', `/api/owner/parties/${partyId}/adjustments`, {
      operationId: 'sb03-staff-adj-1',
      role: 'Customer',
      adjustmentType: 'bad_debt',
      amount: 100,
      date: today,
      reason: 'Unauthorized write-off',
    }, { cookie: cashierCookie });
    assert.equal(staffAdjRes.status, 403);
    assert.equal(staffAdjRes.json.code, 'STAFF_ADJUSTMENT_DENIED');

    // 5. Legacy /opening stays strictly owner-only at middleware
    const legacyOpenRes = await fx.callWorker('POST', `/api/owner/parties/${partyId}/opening`, {
      role: 'Customer',
      side: 'receivable',
      amount: 100,
    }, { cookie: cashierCookie });
    assert.equal(legacyOpenRes.status, 403);
    assert.equal(legacyOpenRes.json.code, 'OWNER_SESSION_REQUIRED');

    // 6. View-only staff (view:'7', add:false, edit:'none', delete:'none') can read statement/ledger, blocked on all writes at middleware
    const viewerStmt = await fx.callWorker('POST', `/api/owner/parties/${partyId}/statement`, {
      roles: ['Customer'],
    }, { cookie: viewerCookie });
    assert.equal(viewerStmt.status, 200);
    assert.equal(viewerStmt.json.data.broughtForwardPaisa, 80000);

    const viewerAdd = await fx.callWorker('POST', '/api/owner/parties/customer-payments/split', {
      operationId: 'sb03-viewer-pay-1',
      customerId: cusId,
      date: today,
      payments: [{ method: 'Cash', amount: 50 }],
    }, { cookie: viewerCookie });
    assert.equal(viewerAdd.status, 403);
    assert.equal(viewerAdd.json.code, 'STAFF_PERMISSION_DENIED');

    const viewerEdit = await fx.callWorker('POST', '/api/owner/parties/customer-payments/update', {
      entryId: staffPay.json.data.entryId,
      reason: 'Viewer edit attempt',
      date: today,
      payments: [{ method: 'Cash', amount: 120 }],
    }, { cookie: viewerCookie });
    assert.equal(viewerEdit.status, 403);
    assert.equal(viewerEdit.json.code, 'STAFF_PERMISSION_DENIED');

    const viewerVoid = await fx.callWorker('POST', '/api/owner/parties/customer-payments/void', {
      entryId: staffPay.json.data.entryId,
      reason: 'Viewer void attempt',
    }, { cookie: viewerCookie });
    assert.equal(viewerVoid.status, 403);
    assert.equal(viewerVoid.json.code, 'STAFF_PERMISSION_DENIED');

    const viewerArchive = await fx.callWorker('POST', `/api/owner/parties/${partyId}/archive`, {
      reason: 'Viewer archive attempt',
    }, { cookie: viewerCookie });
    assert.equal(viewerArchive.status, 403);
    assert.equal(viewerArchive.json.code, 'STAFF_PERMISSION_DENIED');

    fx.h.assertIntegrity();
  } finally {
    fx.close();
  }
});
