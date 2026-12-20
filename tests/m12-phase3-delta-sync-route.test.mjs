import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import {
  DELTA_SYNC_SLICES,
  buildIncrementalCursor,
  parseDeltaCursor,
  readOwnerDeltaSyncBatch,
  registerOwnerDeltaSyncRoutes,
} from '../src/modules/m12-owner-delta-sync-routes.js';
import {
  evaluateStaffRouteAccess,
  resolveStaffRouteRequirement,
} from '../src/auth/m04-staff-rbac-policy.js';
import { createLocalSqliteAdapter } from '../frontend/hisabiq-ui/src/integration/local-sqlite-adapter.ts';
import { openRealOwnerShopDb } from './fixtures/m03-owner-real-sqlite-harness.mjs';

const MIGRATION_0034 = new URL(
  '../staging-migrations/shop-owner-write/0034_owner_full_transactions_v2.sql',
  import.meta.url,
);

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

function applyMigrationSql(sqlite, fileUrl) {
  const sql = readFileSync(fileUrl, 'utf8');
  for (const stmt of sql.split('-- next statement')) {
    const trimmed = stmt.trim();
    if (trimmed) sqlite.exec(trimmed);
  }
}

test('P3-T4 RED/GREEN: cursor parser validates v1 incremental & hash cursors and RBAC allows POST /api/owner/sync/delta for dashboard:view while failing closed on other methods', () => {
  assert.deepEqual(Array.from(DELTA_SYNC_SLICES), [
    'products',
    'parties',
    'sales',
    'purchases',
    'bankAccounts',
    'expenses',
    'settings',
  ]);

  assert.deepEqual(parseDeltaCursor(buildIncrementalCursor(1797750000000, 42)), {
    valid: true,
    kind: 'incremental',
    updatedAtMs: 1797750000000,
    sequence: 42,
    raw: 'v1:1797750000000:42',
  });
  assert.deepEqual(parseDeltaCursor('hash:0123456789abcdef'), {
    valid: true,
    kind: 'hash',
    hash: '0123456789abcdef',
    raw: 'hash:0123456789abcdef',
  });
  assert.equal(parseDeltaCursor('legacy-v0-bad').valid, false);
  assert.equal(parseDeltaCursor('v1:-1:0').valid, false);
  assert.equal(parseDeltaCursor('hash:NOTHEX').valid, false);

  // Staff RBAC: POST /api/owner/sync/delta requires dashboard:view; GET or unknown /sync/* stays ownerOnly
  assert.deepEqual(resolveStaffRouteRequirement('POST', '/api/owner/sync/delta'), {
    ownerOnly: false,
    module: 'dashboard',
    action: 'view',
  });
  assert.equal(resolveStaffRouteRequirement('GET', '/api/owner/sync/delta').ownerOnly, true);
  assert.equal(resolveStaffRouteRequirement('POST', '/api/owner/sync/reset').ownerOnly, true);

  const viewerStaff = {
    authenticated: true,
    role: 'Salesperson',
    permissions: { dashboard: { view: true }, sales: { view: true } },
  };
  const noAccessStaff = {
    authenticated: true,
    role: 'Helper',
    permissions: { warranty: { view: true } },
  };
  assert.equal(evaluateStaffRouteAccess('POST', '/api/owner/sync/delta', viewerStaff).allowed, true);
  assert.equal(evaluateStaffRouteAccess('POST', '/api/owner/sync/delta', noAccessStaff).allowed, false);
  assert.equal(evaluateStaffRouteAccess('GET', '/api/owner/sync/delta', viewerStaff).allowed, false);
});

test('P3-T4 RED/GREEN: readOwnerDeltaSyncBatch runs read-only SELECTs over real Shop D1, returns incremental sales/purchases/expenses + hash-deduped snapshots + delete-log tombstones, strips secrets, and applies directly into LocalSqliteAdapter', async (t) => {
  const { sqlite, scope } = await openRealOwnerShopDb();
  t.after(() => sqlite.close());
  applyMigrationSql(sqlite, MIGRATION_0034);

  const tablesBefore = sqlite
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
    .all()
    .map((r) => r.name);

  // Seed real Shop D1 records across sales, purchases, expenses, bank accounts, and settings (with secrets)
  sqlite.prepare(`
    INSERT INTO owner_v2_sales (
      invoice_id, operation_id, sale_date, customer_id, customer_name,
      subtotal_paisa, discount_paisa, total_paisa, paid_paisa, due_paisa,
      cogs_paisa, payment_method, payments_json, status, actor_id, created_at_ms, updated_at_ms
    ) VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?, 0, 'Cash', '[]', 'Posted', 'owner', ?, ?)
  `).run('INV-2026-001', '11111111-1111-4111-8111-111111111111', '2026-12-19', 'PTY-1', 'Rahim Traders', 50000, 50000, 40000, 10000, 1797750001000, 1797750001000);

  sqlite.prepare(`
    INSERT INTO owner_v2_purchases (
      purchase_id, operation_id, purchase_date, supplier_id, supplier_name,
      subtotal_paisa, discount_paisa, total_paisa, paid_paisa, due_paisa,
      payment_method, payments_json, status, actor_id, created_at_ms, updated_at_ms
    ) VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?, 'Credit', '[]', 'Posted', 'owner', ?, ?)
  `).run('PUR-2026-001', '22222222-2222-4222-8222-222222222222', '2026-12-19', 'SUP-1', 'Dhaka Ceramics', 80000, 80000, 20000, 60000, 1797750002000, 1797750002000);

  sqlite.prepare(`
    INSERT INTO owner_expenses (
      expense_id, expense_date, category_name, amount_paisa, payment_method,
      status, actor_id, created_at_ms, updated_at_ms
    ) VALUES (?, ?, ?, ?, 'Cash', 'Active', 'owner', ?, ?)
  `).run('EXP-2026-001', '2026-12-19', 'Transport', 15000, 1797750003000, 1797750003000);

  sqlite.prepare(`
    INSERT INTO owner_bank_accounts (
      account_id, account_name, bank_name, account_type, opening_paisa,
      current_balance_paisa, status, created_at_ms
    ) VALUES (?, ?, ?, 'Bank', 100000, 250000, 'Active', ?)
  `).run('ACC-000001', 'Islami Bank Main', 'IBBL', 1797750004000);

  sqlite.prepare('INSERT OR REPLACE INTO settings(key, value) VALUES (?, ?)').run('Shop Name', 'Shermohammad Sanitary');
  sqlite.prepare('INSERT OR REPLACE INTO settings(key, value) VALUES (?, ?)').run('Invoice Logo Data URI', 'data:image/png;base64,AAA');
  sqlite.prepare('INSERT OR REPLACE INTO settings(key, value) VALUES (?, ?)').run('apiSecretToken', 'MUST_NEVER_LEAK');

  // 0. Explicit empty slices array MUST return empty slices/cursors fail-closed (never default to all slices!)
  const emptyBatch = await readOwnerDeltaSyncBatch(scope.shopDb, {
    shopId: scope.shopId,
    slices: [],
    nowMs: 1797750005000,
  });
  assert.deepEqual(emptyBatch.slices, {});
  assert.deepEqual(emptyBatch.cursors, []);
  assert.equal(emptyBatch.fullRefreshRequired, false);

  // 1. Initial delta sync (no cursors) returns seeded rows and advances cursors
  const batch1 = await readOwnerDeltaSyncBatch(scope.shopDb, {
    shopId: scope.shopId,
    nowMs: 1797750010000,
    includeCustomers: true,
    withMvpStock: true,
  });

  assert.equal(batch1.format, 'hisabiq-delta-sync-v1');
  assert.equal(batch1.shopId, scope.shopId);
  assert.equal(batch1.fullRefreshRequired, false);
  assert.equal(batch1.slices.sales.upserts.length, 1);
  assert.equal(batch1.slices.sales.upserts[0].invoiceId, 'INV-2026-001');
  assert.equal(batch1.slices.sales.upserts[0].total, 500);
  assert.equal(batch1.slices.sales.upserts[0].due, 100);
  assert.equal(batch1.slices.purchases.upserts.length, 1);
  assert.equal(batch1.slices.purchases.upserts[0].total, 800);
  assert.equal(batch1.slices.expenses.upserts.length, 1);
  assert.equal(batch1.slices.expenses.upserts[0].amount, 150);
  assert.equal(batch1.slices.bankAccounts.upserts.length, 1);
  assert.equal(batch1.slices.bankAccounts.upserts[0].balance, 2500);

  // Settings slice strips sensitive keys and logo data URI
  const settingsDump = JSON.stringify(batch1.slices.settings.upserts);
  assert.equal(settingsDump.includes('MUST_NEVER_LEAK'), false);
  assert.equal(settingsDump.includes('Invoice Logo Data URI'), false);
  assert.equal(batch1.slices.settings.upserts['Shop Name'], 'Shermohammad Sanitary');

  // Apply directly into LocalSqliteAdapter v2 and verify Dashboard totals match!
  const localSqlite = new DatabaseSync(':memory:');
  const localAdapter = createLocalSqliteAdapter({
    shopId: scope.shopId,
    driver: createNodeSqliteDriver(localSqlite),
  });
  t.after(() => localAdapter.close());
  await localAdapter.init();
  const applied1 = await localAdapter.applyDeltaBatch({
    slices: batch1.slices,
    cursors: batch1.cursors,
    appliedAtMs: batch1.generatedAtMs,
  });
  assert.ok(applied1.cursorsUpdated >= 6);
  const dash1 = await localAdapter.queryDashboardSummary();
  assert.equal(dash1.salesCount, 1);
  assert.equal(dash1.totalSalesAmount, 500);
  assert.equal(dash1.totalPurchaseAmount, 800);
  assert.equal(dash1.totalExpenseAmount, 150);
  assert.equal(dash1.totalBankBalance, 2500);

  // 2. Second delta sync with stored cursors returns 0 changed rows across all slices!
  const storedCursors = await localAdapter.getSyncCursors();
  const batch2 = await readOwnerDeltaSyncBatch(scope.shopDb, {
    shopId: scope.shopId,
    cursors: storedCursors,
    nowMs: 1797750020000,
    includeCustomers: true,
    withMvpStock: true,
  });
  assert.equal(batch2.fullRefreshRequired, false);
  assert.equal(batch2.slices.sales.upserts.length, 0);
  assert.equal(batch2.slices.purchases.upserts.length, 0);
  assert.equal(batch2.slices.expenses.upserts.length, 0);
  assert.equal(batch2.slices.bankAccounts.mode, 'unchanged');
  assert.equal(batch2.slices.bankAccounts.upserts.length, 0);
  assert.equal(batch2.slices.settings.mode, 'unchanged');

  // 3. Insert a new V2 sale + a delete-log tombstone -> incremental sync returns ONLY the new sale & delete ID
  sqlite.prepare(`
    INSERT INTO owner_v2_sales (
      invoice_id, operation_id, sale_date, customer_id, customer_name,
      subtotal_paisa, discount_paisa, total_paisa, paid_paisa, due_paisa,
      cogs_paisa, payment_method, payments_json, status, actor_id, created_at_ms, updated_at_ms
    ) VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?, 0, 'Cash', '[]', 'Posted', 'owner', ?, ?)
  `).run('INV-2026-002', '33333333-3333-4333-8333-333333333333', '2026-12-20', 'PTY-1', 'Rahim Traders', 30000, 30000, 30000, 0, 1797750025000, 1797750025000);

  sqlite.prepare(`
    INSERT INTO owner_delete_log (
      delete_id, module_key, record_id, record_date, amount_paisa,
      display_name, reason_text, snapshot_json, actor_id, created_at_ms
    ) VALUES (?, 'sale', ?, '2026-12-19', 50000, 'Rahim Traders', 'Mistake', '{}', 'owner', ?)
  `).run('DEL-00000001', 'INV-2026-001', 1797750026000);

  const batch3 = await readOwnerDeltaSyncBatch(scope.shopDb, {
    shopId: scope.shopId,
    cursors: storedCursors,
    nowMs: 1797750030000,
    includeCustomers: true,
    withMvpStock: true,
  });
  assert.deepEqual(batch3.slices.sales.upserts.map((r) => r.invoiceId), ['INV-2026-002']);
  assert.deepEqual(batch3.slices.sales.deletes, ['INV-2026-001']);

  await localAdapter.applyDeltaBatch({
    slices: batch3.slices,
    cursors: batch3.cursors,
    appliedAtMs: batch3.generatedAtMs,
  });
  const dash3 = await localAdapter.queryDashboardSummary();
  assert.equal(dash3.salesCount, 1);
  assert.equal(dash3.totalSalesAmount, 300);

  // 4. Confirm zero D1 schema mutations
  const tablesAfter = sqlite
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
    .all()
    .map((r) => r.name);
  assert.deepEqual(tablesAfter, tablesBefore);
});

test('P3-T4 RED/GREEN: POST /api/owner/sync/delta enforces default-OFF flag, 401 auth, strict JSON body allowlist, per-slice Staff RBAC filtering (including all-denied), and fail-closed fullRefreshRequired on invalid cursor or missing V2 tables', async (t) => {
  const { sqlite, scope, token, ownerSubject } = await openRealOwnerShopDb();
  t.after(() => sqlite.close());
  // Intentionally do NOT apply 0034 here to test pre-V2 fail-closed fullRefreshRequired!

  let activeCtx = { token, isStaff: false, ownerSubject, scope };
  const app = new Hono();
  registerOwnerDeltaSyncRoutes(app, {
    protectLogin: async (_c, next) => next(),
    limitBody: async (_c, next) => next(),
    currentOwnerContext: async () => activeCtx,
  });

  const enabledEnv = {
    OWNER_DELTA_SYNC_ENABLED: 'true',
    OWNER_WRITE_GRANTS_ENABLED: 'true',
    OWNER_CUSTOMERS_ENABLED: 'true',
    OWNER_MVP_PURCHASE_ENABLED: 'true',
  };

  // 1. Default-OFF -> 404
  const offRes = await app.request('https://erp.test/api/owner/sync/delta', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{}',
  }, {});
  assert.equal(offRes.status, 404);

  // 2. Unauthenticated -> 401
  activeCtx = null;
  const unauthRes = await app.request('https://erp.test/api/owner/sync/delta', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{}',
  }, enabledEnv);
  assert.equal(unauthRes.status, 401);

  // 3. Rejects unknown fields (shopId spoofing), invalid slice names, bad limit, and query strings
  activeCtx = { token, isStaff: false, ownerSubject, scope };
  const badField = await app.request('https://erp.test/api/owner/sync/delta', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ shopId: 'other-shop' }),
  }, enabledEnv);
  assert.equal(badField.status, 400);

  const badSlice = await app.request('https://erp.test/api/owner/sync/delta', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ slices: ['owner_staff_sessions'] }),
  }, enabledEnv);
  assert.equal(badSlice.status, 400);

  const badLimit = await app.request('https://erp.test/api/owner/sync/delta', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ limit: 5000 }),
  }, enabledEnv);
  assert.equal(badLimit.status, 400);

  // 4. Pre-0034 shop & corrupted cursor fail closed with fullRefreshRequired: true (HTTP 200)
  const fallbackRes = await app.request('https://erp.test/api/owner/sync/delta', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      slices: ['sales', 'settings'],
      cursors: { settings: 'corrupt-cursor-value' },
    }),
  }, enabledEnv);
  assert.equal(fallbackRes.status, 200);
  const fallbackBody = await fallbackRes.json();
  assert.equal(fallbackBody.success, true);
  assert.equal(fallbackBody.data.fullRefreshRequired, true);
  assert.equal(fallbackBody.data.slices.sales.fullRefreshRequired, true);
  assert.equal(fallbackBody.data.slices.sales.reason, 'table-unavailable');
  assert.equal(fallbackBody.data.slices.settings.fullRefreshRequired, true);
  assert.equal(fallbackBody.data.slices.settings.reason, 'invalid-cursor');

  // 5. Per-slice Staff RBAC: restricted staff with ONLY products:view + sales:view receives ONLY those slices, never bankAccounts/settings/expenses
  applyMigrationSql(sqlite, MIGRATION_0034);
  activeCtx = {
    token,
    isStaff: true,
    ownerSubject: 'staff:USR-2',
    staffSession: {
      authenticated: true,
      role: 'Salesperson',
      permissions: {
        dashboard: { view: true },
        products: { view: true },
        sales: { view: true },
        bank: { view: false },
        settings: { view: false },
        expenses: { view: false },
      },
    },
    scope,
  };
  const staffRes = await app.request('https://erp.test/api/owner/sync/delta', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      slices: ['products', 'sales', 'bankAccounts', 'settings', 'expenses'],
    }),
  }, enabledEnv);
  assert.equal(staffRes.status, 200);
  const staffBody = await staffRes.json();
  assert.equal(Object.hasOwn(staffBody.data.slices, 'products'), true);
  assert.equal(Object.hasOwn(staffBody.data.slices, 'sales'), true);
  assert.equal(Object.hasOwn(staffBody.data.slices, 'bankAccounts'), false);
  assert.equal(Object.hasOwn(staffBody.data.slices, 'settings'), false);
  assert.equal(Object.hasOwn(staffBody.data.slices, 'expenses'), false);
  assert.deepEqual(
    [...staffBody.data.deniedSlices].sort(),
    ['bankAccounts', 'expenses', 'settings'],
  );

  // 5b. P3-T4-SEC-01 regression: requesting ONLY forbidden slices MUST return empty slices: {} (NEVER expand to all 7 slices!)
  const allDeniedRes = await app.request('https://erp.test/api/owner/sync/delta', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      slices: ['bankAccounts', 'settings', 'expenses'],
    }),
  }, enabledEnv);
  assert.equal(allDeniedRes.status, 200);
  const allDeniedBody = await allDeniedRes.json();
  assert.deepEqual(allDeniedBody.data.slices, {});
  assert.deepEqual(allDeniedBody.data.cursors, []);
  assert.deepEqual(
    [...allDeniedBody.data.deniedSlices].sort(),
    ['bankAccounts', 'expenses', 'settings'],
  );

  // 6. Worker mounts registerOwnerDeltaSyncRoutes & exposes deltaSyncEnabled behind flag while preview/demo configs stay clean
  const workerSrc = readFileSync(new URL('../src/m03-owner-redemption-worker.js', import.meta.url), 'utf8');
  assert.match(workerSrc, /registerOwnerDeltaSyncRoutes/);
  assert.match(workerSrc, /deltaSyncEnabled:true/);
});
