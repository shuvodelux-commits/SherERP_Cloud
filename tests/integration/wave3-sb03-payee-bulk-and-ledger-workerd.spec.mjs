/**
 * Wave 3 · SB-W3-03 (`W3-D10`, `W3-D11`, `W3-D12`, `W3-D13b`):
 * Real-SQLite / D1 integration proof for:
 * - `W3-D10`: Payee Bulk `Pay Due` (`POST /api/owner/expenses/payee-pay-due`) with FIFO + manual allocation,
 *   deterministic multi-leg (`Cash + bKash`) slicing, leg `#0`-only `operation_id` (`0045` unique index),
 *   `200 replayed` idempotency, `lockDate`/`backdateDays`, and dynamic `expenses.bulk_pay_due` (`PRO`+) gating.
 * - `W3-D11`: Dual-granularity Void (`POST /api/owner/expenses/pay-due/void`) by single `paymentId` or whole
 *   `settlementId`, `0`-paisa drift, `409` on double-void, and `HISTORICAL_INACTIVE_BANK_REVERSAL` audit.
 * - `W3-D12`: 7-Role Unified Combined Ledger `roleLedgers` (non-netting per-role Opening/Closing balances,
 *   `0045` Payee Due Expense + Bulk `Pay Due` rows, `includeCancelled` toggle vs Active-only `/statement`,
 *   and `COUNTER` single-role vs `PLUS` `parties.unified_7role` plan gating).
 * - `W3-D13b`: Server-side Daybook & Combined Ledger Finance redaction for Staff lacking `finance:view`
 *   (stripping both `financeTransactions` AND Finance-sourced `owner_bank_book` legs).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { CONTROL_D1_MIGRATIONS } from '../../scripts/portable-account-config.mjs';
import { loadShopBootstrapSql } from '../../scripts/build-admin-control-deploy.mjs';
import {
  bootstrapPoolShopDatabase,
  splitSqlStatements,
} from '../../src/provisioning/shop-pool-bootstrap.ts';
import { createRealD1Adapter } from '../fixtures/m03-owner-real-sqlite-harness.mjs';
import { publishOwnerWriteGrant } from '../../src/db/shop-owner-write-grant.ts';
import { hashOpaqueSessionToken } from '../../src/auth/session-token.ts';
import { registerOwnerExpenseFinanceRoutes } from '../../src/modules/m08-owner-expense-finance-routes.ts';
import { registerOwnerPartyLedgerRulesRoutes } from '../../src/modules/m08-party-ledger-rules-routes.ts';
import { registerOwnerAnalyticsRoutes } from '../../src/modules/m09-owner-analytics-routes.ts';
import { addOwnerBankAccount, setOwnerBankAccountStatus } from '../../src/db/m03-owner-bank-cash.ts';
import {
  addOwnerExpense,
  addOwnerExpenseCategory,
  addOwnerExpensePayee,
  addOwnerFinancePerson,
  addOwnerFinanceTransaction,
} from '../../src/db/m03-owner-expense-finance.ts';
import { createOwnerParty, setOwnerPartyOpening } from '../../src/db/m03-owner-parties-write.ts';
import { resolveStaffRouteRequirement } from '../../src/auth/m04-staff-rbac-policy.ts';
import { POSTING_LOCK_DATE_KEY } from '../../src/db/m06-sales-guardrails.ts';
import { dhakaTodayIso } from '../../src/db/m03-owner-dhaka-date.ts';

const REPO = process.cwd();
const TODAY = dhakaTodayIso();

function shiftIsoDate(isoDate, deltaDays) {
  const dt = new Date(`${isoDate}T00:00:00Z`);
  dt.setUTCDate(dt.getUTCDate() + deltaDays);
  return dt.toISOString().slice(0, 10);
}

async function openShopEnv(options = {}) {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec('PRAGMA foreign_keys = ON;');
  const bundle = await loadShopBootstrapSql();
  const shopDb = createRealD1Adapter(sqlite);
  const shopId = options.shopId || 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa03';
  const databaseId = options.databaseId || 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbb03';
  const databaseMarker = options.databaseMarker || 'cccccccc-cccc-4ccc-8ccc-cccccccccc03';

  const boot = await bootstrapPoolShopDatabase({
    shopDb,
    shopId,
    databaseId,
    databaseMarker,
    ...bundle,
  });
  assert.equal(boot.status, 'bootstrapped');

  const token = options.token || 'a'.repeat(64);
  const now = Date.now();
  const scope = { shopId, databaseId, databaseMarker, shopDb, isStaff: false };
  const granted = await publishOwnerWriteGrant(shopDb, scope, token, 1, now + 3_600_000);
  assert.equal(granted, true, 'Owner write grant must activate cleanly');
  const ownerSubject = 'owner-sb03';

  let controlSqlite = null;
  let controlDb = null;
  if (options.planCode) {
    controlSqlite = new DatabaseSync(':memory:');
    controlSqlite.exec('PRAGMA foreign_keys = ON;');
    for (const step of CONTROL_D1_MIGRATIONS) {
      const sql = readFileSync(join(REPO, step.path), 'utf8');
      for (const stmt of splitSqlStatements(sql)) {
        controlSqlite.exec(stmt);
      }
    }
    const ownerAccountId = 'dddddddd-dddd-4ddd-8ddd-dddddddddd03';
    controlSqlite
      .prepare(
        `INSERT INTO platform_shop_reservations(shop_id, operation_id, display_name, created_by_subject, created_at_ms)
         VALUES (?, ?, 'SB03 Test Shop', 'admin-test', ?)`,
      )
      .run(shopId, crypto.randomUUID(), now);
    controlSqlite
      .prepare(
        `INSERT INTO saas_owner_accounts(owner_account_id, primary_email, google_subject, display_name, created_at_ms, updated_at_ms)
         VALUES (?, 'sb03owner@gmail.com', 'sub-sb03', 'SB03 Owner', ?, ?)`,
      )
      .run(ownerAccountId, now, now);
    controlSqlite
      .prepare(
        `INSERT INTO saas_subscriptions(owner_account_id, plan_code, status, starts_at_ms, ends_at_ms, grace_ends_at_ms, expiry_note, updated_at_ms)
         VALUES (?, ?, 'ACTIVE', ?, ?, NULL, '', ?)`,
      )
      .run(ownerAccountId, options.planCode, now - 86_400_000, now + 30 * 86_400_000, now);
    controlSqlite
      .prepare(
        `INSERT INTO saas_shop_billing_state(shop_id, owner_account_id, billing_state, legacy_full_access, frozen_reason, updated_at_ms)
         VALUES (?, ?, 'ACTIVE', 0, '', ?)`,
      )
      .run(shopId, ownerAccountId, now);
    controlDb = createRealD1Adapter(controlSqlite);
  }

  let csSeq = 1;
  function seedCashSession({ openingPaisa = 0 } = {}) {
    const lastClosed = sqlite
      .prepare("SELECT counted_paisa FROM owner_mvp_cash_sessions WHERE status='Closed' ORDER BY sequence DESC LIMIT 1")
      .get();
    const carried = Number(lastClosed?.counted_paisa || 0);
    const opId = `op-sb03-cs-${csSeq++}-${Math.random().toString(36).slice(2, 6)}`;
    const row = sqlite
      .prepare(
        `INSERT INTO owner_mvp_cash_sessions (
           operation_id, actor_id, status, opening_paisa, carried_opening_paisa, started_at_ms
         ) VALUES (?, 'google:owner-sb03', 'Open', 0, ?, ?)
         RETURNING sequence`,
      )
      .get(opId, carried, now);
    if (openingPaisa > 0) {
      sqlite
        .prepare(
          `INSERT INTO owner_cash_book (
             entry_id, operation_id, cash_sequence, entry_date, source_module, source_id,
             debit_paisa, credit_paisa, description_text, notes_text, actor_id, created_at_ms
           ) VALUES (?, NULL, ?, ?, 'Manual Adjustment', ?, 0, ?, 'Seed cash drawer', '', 'google:owner-sb03', ?)`,
        )
        .run(`CSH-SEED-${csSeq}-${Math.random().toString(36).slice(2, 6)}`, row.sequence, TODAY, `SEED-${csSeq}`, openingPaisa, now);
    }
    return { sequence: row.sequence };
  }

  let staffMobileSeq = 1;
  async function seedStaffCtx({
    userId = 'STF-SB03-01',
    roleName = 'Cashier',
    permissions = { parties: { view: true }, daybook: { view: true }, bank: { view: true } },
    staffToken = 'b'.repeat(64),
  } = {}) {
    const cleanToken = /^[0-9a-f]{64}$/i.test(staffToken)
      ? staffToken.toLowerCase()
      : Buffer.from(String(staffToken || 'staff')).toString('hex').padEnd(64, '0').slice(0, 64);
    const roleId = `ROL-${Math.random().toString(36).slice(2, 8).toUpperCase()}`;
    sqlite
      .prepare(
        `INSERT OR REPLACE INTO owner_staff_roles (role_id, role_name, permissions_json, status, created_at_ms)
         VALUES (?, ?, ?, 'Active', ?)`,
      )
      .run(roleId, roleName, JSON.stringify(permissions), now);
    sqlite
      .prepare(
        `INSERT OR REPLACE INTO owner_staff_users (
           user_id, full_name, mobile, role_name, password_hash, status, auth_version, created_at_ms, updated_at_ms
         ) VALUES (?, ?, ?, ?, ?, 'Active', 1, ?, ?)`,
      )
      .run(userId, roleName, `017222222${String(staffMobileSeq++).padStart(2, '0')}`, roleName, 'h'.repeat(64), now, now);
    const hash = await hashOpaqueSessionToken(cleanToken);
    assert.ok(hash);
    sqlite
      .prepare(
        `INSERT OR REPLACE INTO owner_staff_sessions (
           token_hash, shop_id, user_id, user_auth_version, role_name,
           created_at_ms, last_activity_at_ms, expires_at_ms, revoked_at_ms
         ) VALUES (?, ?, ?, 1, ?, ?, ?, ?, NULL)`,
      )
      .run(hash, shopId, userId, roleName, now, now, now + 86_400_000);
    return {
      scope: { shopId, databaseId, databaseMarker, shopDb, isStaff: true },
      token: cleanToken,
      ownerSubject: userId,
      isStaff: true,
      staffSession: {
        authenticated: true,
        userId,
        shopId,
        role: roleName,
        permissions,
      },
    };
  }

  // Mount Expense/Finance + Party Ledger Rules + Analytics routes
  const routes = [];
  const app = {
    get(path, ...handlers) {
      routes.push({ method: 'GET', path, handlers });
    },
    post(path, ...handlers) {
      routes.push({ method: 'POST', path, handlers });
    },
  };
  let activeCtx = {
    token,
    ownerSubject,
    isStaff: false,
    staffSession: null,
    scope,
  };
  const deps = {
    protectLogin: async (_c, next) => next(),
    limitBody: async (_c, next) => next(),
    currentOwnerContext: async () => activeCtx,
  };
  registerOwnerExpenseFinanceRoutes(app, deps);
  registerOwnerPartyLedgerRulesRoutes(app, deps);
  registerOwnerAnalyticsRoutes(app, deps);

  function matchRoute(method, urlPath) {
    for (const r of routes) {
      if (r.method !== method) continue;
      if (r.path === urlPath) return { handlers: r.handlers, params: {} };
      const rParts = r.path.split('/');
      const uParts = urlPath.split('/');
      if (rParts.length !== uParts.length) continue;
      const params = {};
      let ok = true;
      for (let i = 0; i < rParts.length; i += 1) {
        if (rParts[i].startsWith(':')) {
          params[rParts[i].slice(1)] = uParts[i];
        } else if (rParts[i] !== uParts[i]) {
          ok = false;
          break;
        }
      }
      if (ok) return { handlers: r.handlers, params };
    }
    return null;
  }

  async function invoke(method, path, body, ctxOverride) {
    const matched = matchRoute(method, path);
    assert.ok(matched, `Route not registered: ${method} ${path}`);
    const prevCtx = activeCtx;
    if (ctxOverride) activeCtx = ctxOverride;
    try {
      let result = null;
      const c = {
        env: {
          OWNER_EXPENSE_FINANCE_ENABLED: 'true',
          OWNER_PARTIES_ENABLED: 'true',
          OWNER_ANALYTICS_ENABLED: 'true',
          OWNER_CATALOG_ENABLED: 'true',
          OWNER_MVP_PURCHASE_ENABLED: 'true',
          OWNER_WRITE_GRANTS_ENABLED: 'true',
          ...(controlDb ? { CONTROL_DB: controlDb, OWNER_PORTAL_ENABLED: 'true' } : {}),
        },
        req: {
          header(name) {
            return String(name).toLowerCase() === 'content-type' ? 'application/json' : undefined;
          },
          async json() {
            return body;
          },
          param(name) {
            return matched.params[name] || '';
          },
        },
        json(payload, status = 200) {
          return { status, body: payload };
        },
        notFound() {
          return { status: 404, body: { success: false } };
        },
      };
      let idx = 0;
      const next = async () => {
        if (idx < matched.handlers.length) {
          const fn = matched.handlers[idx++];
          result = await fn(c, next);
          return result;
        }
        return result;
      };
      await next();
      return result;
    } finally {
      activeCtx = prevCtx;
    }
  }

  return {
    sqlite,
    controlSqlite,
    shopDb,
    controlDb,
    scope,
    token,
    ownerSubject,
    seedCashSession,
    seedStaffCtx,
    invoke,
    close() {
      sqlite.close();
      controlSqlite?.close();
    },
  };
}

test('W3-D10: Payee Bulk Pay Due (FIFO + manual allocation, multi-leg Cash+bKash slicing, leg #0-only operation_id, 200 replayed, lockDate & PRO+ expenses.bulk_pay_due plan gate)', async () => {
  // RBAC route mapping check for /pay-due/void
  assert.deepEqual(resolveStaffRouteRequirement('POST', '/api/owner/expenses/pay-due/void'), {
    ownerOnly: false,
    module: 'expenses',
    action: 'edit',
  });

  // 1. PRO shop: Full FIFO + manual Bulk Pay Due lifecycle
  const h = await openShopEnv({ planCode: 'PRO' });
  try {
    h.seedCashSession({ openingPaisa: 1000000 }); // ৳10,000
    const bkash = await addOwnerBankAccount(h.scope, {
      token: h.token,
      payload: { accountName: 'bKash Biz', bankName: 'bKash', accountType: 'Mobile Banking', openingBalance: 20000 },
    });
    const cat = await addOwnerExpenseCategory(h.scope, {
      token: h.token,
      payload: { name: 'Electricity Bill', description: 'DESCO' },
    });
    const payee = await addOwnerExpensePayee(h.scope, {
      token: h.token,
      payload: { name: 'DESCO Office', phone: '01755000001' },
    });
    assert.equal(cat.status, 'created');
    assert.equal(payee.status, 'created');

    // Create 3 unpaid Due Expense vouchers on 3 consecutive dates:
    // EXP1 (day-3): ৳2,000 due; EXP2 (day-2): ৳4,000 due; EXP3 (day-1): ৳3,000 due (total due = ৳9,000)
    const d1 = shiftIsoDate(TODAY, -3);
    const d2 = shiftIsoDate(TODAY, -2);
    const d3 = shiftIsoDate(TODAY, -1);

    const e1 = await addOwnerExpense(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: { categoryId: cat.id, categoryName: 'Electricity Bill', payeeId: payee.id, payeeName: 'DESCO Office', amount: 2000, paid: 0, date: d1, notes: 'Bill 1' },
    });
    const e2 = await addOwnerExpense(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: { categoryId: cat.id, categoryName: 'Electricity Bill', payeeId: payee.id, payeeName: 'DESCO Office', amount: 4000, paid: 0, date: d2, notes: 'Bill 2' },
    });
    const e3 = await addOwnerExpense(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: { categoryId: cat.id, categoryName: 'Electricity Bill', payeeId: payee.id, payeeName: 'DESCO Office', amount: 3000, paid: 0, date: d3, notes: 'Bill 3' },
    });
    assert.equal(e1.status, 'created');
    assert.equal(e2.status, 'created');
    assert.equal(e3.status, 'created');

    // FIFO Bulk Pay Due: ৳5,000 split Cash ৳1,500 + bKash ৳3,500 -> EXP1 fully paid (৳2,000) + EXP2 partially paid (৳3,000, ৳1,000 due)
    const fifoPayload = {
      payeeId: payee.id,
      date: TODAY,
      operationId: 'op-w3-bulk-fifo-01',
      notes: 'FIFO bulk settlement',
      payments: [
        { method: 'Cash', amount: 1500 },
        { method: 'Mobile Banking', bankAccountId: bkash.id, amount: 3500 },
      ],
    };
    const res1 = await h.invoke('POST', '/api/owner/expenses/payee-pay-due', fifoPayload);
    assert.equal(res1.status, 201);
    const setId1 = res1.body.data.settlementId;
    assert.ok(setId1);
    assert.equal(res1.body.data.totalPaid, 5000);
    assert.equal(res1.body.data.allocations.length, 2);
    assert.equal(res1.body.data.allocations[0].expenseId, e1.expenseId);
    assert.equal(res1.body.data.allocations[0].due, 0);
    assert.equal(res1.body.data.allocations[1].expenseId, e2.expenseId);
    assert.equal(res1.body.data.allocations[1].paid, 3000);
    assert.equal(res1.body.data.allocations[1].due, 1000);

    // Verify leg #0-only operation_id in owner_expense_payments (3 sliced legs: Cash 1500->E1, bKash 500->E1, bKash 3000->E2)
    const legs = h.sqlite
      .prepare('SELECT expense_id, method, amount_paisa, operation_id, status FROM owner_expense_payments WHERE settlement_id=? ORDER BY sequence ASC')
      .all(setId1);
    assert.equal(legs.length, 3);
    assert.equal(legs[0].operation_id, 'op-w3-bulk-fifo-01');
    assert.equal(legs[1].operation_id, null);
    assert.equal(legs[2].operation_id, null);
    assert.equal(legs.reduce((s, l) => s + l.amount_paisa, 0), 500000);

    // Idempotent replay with same operationId -> 200 replayed, zero duplicate postings
    const resReplay = await h.invoke('POST', '/api/owner/expenses/payee-pay-due', fifoPayload);
    assert.equal(resReplay.status, 200);
    assert.equal(resReplay.body.data.settlementId, setId1);
    assert.equal(
      h.sqlite.prepare('SELECT COUNT(*) AS n FROM owner_expense_payments WHERE settlement_id=?').get(setId1).n,
      3,
    );

    // Exact Cash & bKash balance check: Cash = 10,000 - 1,500 = 8,500; bKash = 20,000 - 3,500 = 16,500
    assert.equal(
      h.sqlite.prepare('SELECT COALESCE(SUM(credit_paisa - debit_paisa), 0) AS n FROM owner_cash_book').get().n,
      850000,
    );
    assert.equal(
      h.sqlite.prepare('SELECT current_balance_paisa FROM owner_bank_accounts WHERE account_id=?').get(bkash.id).current_balance_paisa,
      1650000,
    );

    // Explicit manual allocation: pay EXP3 ৳2,000 only via bKash (leaving EXP2 ৳1,000 & EXP3 ৳1,000 due)
    const manualRes = await h.invoke('POST', '/api/owner/expenses/payee-pay-due', {
      payeeId: payee.id,
      date: TODAY,
      operationId: 'op-w3-bulk-man-02',
      allocations: [{ expenseId: e3.expenseId, amount: 2000 }],
      payments: [{ method: 'Mobile Banking', bankAccountId: bkash.id, amount: 2000 }],
    });
    assert.equal(manualRes.status, 201);
    assert.equal(
      h.sqlite.prepare('SELECT due_paisa FROM owner_expenses WHERE expense_id=?').get(e3.expenseId).due_paisa,
      100000,
    );

    // Exceeds total remaining due (remaining = ৳2,000) -> 409 EXCEEDS_EXPENSE_DUE
    const overRes = await h.invoke('POST', '/api/owner/expenses/payee-pay-due', {
      payeeId: payee.id,
      date: TODAY,
      operationId: 'op-w3-bulk-over-03',
      payments: [{ method: 'Cash', amount: 2500 }],
    });
    assert.equal(overRes.status, 409);
    assert.equal(overRes.body.code, 'EXCEEDS_EXPENSE_DUE');

    // LockDate warning (22A) on Bulk Pay Due
    const lockDate = shiftIsoDate(TODAY, -1);
    h.sqlite.prepare('INSERT OR REPLACE INTO settings(key, value) VALUES (?, ?)').run(POSTING_LOCK_DATE_KEY, lockDate);
    const lockWarn = await h.invoke('POST', '/api/owner/expenses/payee-pay-due', {
      payeeId: payee.id,
      date: shiftIsoDate(TODAY, -2),
      operationId: 'op-w3-bulk-lock-04',
      payments: [{ method: 'Cash', amount: 500 }],
    });
    assert.equal(lockWarn.status, 409);
    assert.equal(lockWarn.body.code, 'LOCK_DATE_WARNING');
  } finally {
    h.close();
  }

  // 2. COUNTER shop: Bulk Payee Pay Due blocked 403 PLAN_UPGRADE_REQUIRED
  const counterEnv = await openShopEnv({ planCode: 'COUNTER' });
  try {
    counterEnv.seedCashSession({ openingPaisa: 500000 });
    const deniedRes = await counterEnv.invoke('POST', '/api/owner/expenses/payee-pay-due', {
      payeeId: 'EPY-000001',
      date: TODAY,
      operationId: 'op-w3-counter-block',
      payments: [{ method: 'Cash', amount: 500 }],
    });
    assert.equal(deniedRes.status, 403);
    assert.equal(deniedRes.body.code, 'PLAN_UPGRADE_REQUIRED');
  } finally {
    counterEnv.close();
  }
});

test('W3-D11: Dual-granularity Payee Bulk Pay Due void (single paymentId vs whole settlementId), 0-paisa drift, 409 double-void, and HISTORICAL_INACTIVE_BANK_REVERSAL', async () => {
  const h = await openShopEnv({ planCode: 'PRO' });
  try {
    h.seedCashSession({ openingPaisa: 1000000 }); // ৳10,000
    const bkash = await addOwnerBankAccount(h.scope, {
      token: h.token,
      payload: { accountName: 'bKash Biz', bankName: 'bKash', accountType: 'Mobile Banking', openingBalance: 20000 },
    });
    const cat = await addOwnerExpenseCategory(h.scope, { token: h.token, payload: { name: 'Rent' } });
    const payee = await addOwnerExpensePayee(h.scope, { token: h.token, payload: { name: 'Landlord Karim', phone: '01755000002' } });

    const e1 = await addOwnerExpense(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: { categoryId: cat.id, categoryName: 'Rent', payeeId: payee.id, payeeName: 'Landlord Karim', amount: 2000, paid: 0, date: shiftIsoDate(TODAY, -2) },
    });
    const e2 = await addOwnerExpense(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: { categoryId: cat.id, categoryName: 'Rent', payeeId: payee.id, payeeName: 'Landlord Karim', amount: 4000, paid: 0, date: shiftIsoDate(TODAY, -1) },
    });

    // Bulk pay ৳5,000: Cash ৳1,500 + bKash ৳3,500 -> legs: [Cash 1500 -> E1, bKash 500 -> E1, bKash 3000 -> E2]
    const bulk = await h.invoke('POST', '/api/owner/expenses/payee-pay-due', {
      payeeId: payee.id,
      date: TODAY,
      operationId: 'op-w3-void-test-01',
      payments: [
        { method: 'Cash', amount: 1500 },
        { method: 'Mobile Banking', bankAccountId: bkash.id, amount: 3500 },
      ],
    });
    assert.equal(bulk.status, 201);
    const setId = bulk.body.data.settlementId;
    const legs = h.sqlite
      .prepare('SELECT payment_id, expense_id, method, amount_paisa FROM owner_expense_payments WHERE settlement_id=? ORDER BY sequence ASC')
      .all(setId);
    assert.equal(legs.length, 3);
    const leg0Cash = legs[0]; // Cash ৳1,500 on E1

    // 1. Single-leg void by paymentId (leg0Cash) -> restores ONLY ৳1,500 on E1 and +৳1,500 to Cash drawer
    const voidLeg1 = await h.invoke('POST', '/api/owner/expenses/pay-due/void', {
      paymentId: leg0Cash.payment_id,
      reason: 'Cash leg entered wrong',
    });
    assert.equal(voidLeg1.status, 200);
    assert.deepEqual(voidLeg1.body.data.voidedPaymentIds, [leg0Cash.payment_id]);
    assert.equal(h.sqlite.prepare('SELECT due_paisa FROM owner_expenses WHERE expense_id=?').get(e1.expenseId).due_paisa, 150000);
    assert.equal(h.sqlite.prepare('SELECT due_paisa FROM owner_expenses WHERE expense_id=?').get(e2.expenseId).due_paisa, 100000);
    assert.equal(h.sqlite.prepare('SELECT COALESCE(SUM(credit_paisa - debit_paisa), 0) AS n FROM owner_cash_book').get().n, 1000000);

    // Double-void of same paymentId -> 409
    const voidLegDup = await h.invoke('POST', '/api/owner/expenses/pay-due/void', {
      paymentId: leg0Cash.payment_id,
      reason: 'Duplicate void',
    });
    assert.equal(voidLegDup.status, 409);

    // Deactivate bKash before voiding remaining settlement legs to verify HISTORICAL_INACTIVE_BANK_REVERSAL
    await setOwnerBankAccountStatus(h.scope, { token: h.token, bankAccountId: bkash.id, status: 'Inactive' });

    // 2. Whole-settlement void by settlementId -> atomically reverses remaining 2 bKash legs (৳500 on E1 + ৳3,000 on E2)
    const voidSet = await h.invoke('POST', '/api/owner/expenses/pay-due/void', {
      settlementId: setId,
      scope: 'settlement',
      reason: 'Cancel entire bulk settlement',
    });
    assert.equal(voidSet.status, 200);
    assert.equal(voidSet.body.data.voidedPaymentIds.length, 2);

    // Exact 0-paisa drift: E1 due = 2,000; E2 due = 4,000; Cash = 10,000; bKash = 20,000
    assert.equal(h.sqlite.prepare('SELECT due_paisa FROM owner_expenses WHERE expense_id=?').get(e1.expenseId).due_paisa, 200000);
    assert.equal(h.sqlite.prepare('SELECT due_paisa FROM owner_expenses WHERE expense_id=?').get(e2.expenseId).due_paisa, 400000);
    assert.equal(h.sqlite.prepare('SELECT COALESCE(SUM(credit_paisa - debit_paisa), 0) AS n FROM owner_cash_book').get().n, 1000000);
    assert.equal(h.sqlite.prepare('SELECT current_balance_paisa FROM owner_bank_accounts WHERE account_id=?').get(bkash.id).current_balance_paisa, 2000000);

    // Audit logged for inactive bank reversal
    assert.ok(
      h.sqlite.prepare("SELECT COUNT(*) AS n FROM owner_audit_events WHERE action='HISTORICAL_INACTIVE_BANK_REVERSAL'").get().n >= 1,
    );

    // Second whole-settlement void -> 409
    const voidSetDup = await h.invoke('POST', '/api/owner/expenses/pay-due/void', {
      settlementId: setId,
      scope: 'settlement',
      reason: 'Second settlement void',
    });
    assert.equal(voidSetDup.status, 409);
  } finally {
    h.close();
  }
});

test('W3-D12: 7-Role Combined Ledger roleLedgers (non-netting, 0045 Payee Due Expense + Pay Due, includeCancelled vs Active-only /statement, COUNTER single-role vs PLUS parties.unified_7role)', async () => {
  // 1. PLUS shop: Multi-role Customer + Payee + Owner party
  const h = await openShopEnv({ planCode: 'PLUS' });
  try {
    h.seedCashSession({ openingPaisa: 1000000 });
    const cat = await addOwnerExpenseCategory(h.scope, { token: h.token, payload: { name: 'Transport' } });

    // Create unified party holding Customer, Payee, and Owner roles
    const createdParty = await createOwnerParty(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      input: {
        operationId: crypto.randomUUID(),
        displayName: 'Rahim Multi-Role',
        phone: '01766000001',
        roles: ['Customer', 'Payee', 'Owner'],
      },
    });
    assert.equal(createdParty.status, 'created');
    const partyId = createdParty.partyId;
    const cusOpen = await setOwnerPartyOpening(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      partyId,
      payload: { operationId: crypto.randomUUID(), role: 'Customer', side: 'receivable', amount: 1000, date: shiftIsoDate(TODAY, -5) },
    });
    assert.equal(cusOpen.status, 'updated');
    const payeeSourceId = createdParty.sourceIds.Payee;
    const ownerSourceId = createdParty.sourceIds.Owner;
    assert.ok(payeeSourceId);
    assert.ok(ownerSourceId);

    // Payee: Due Expense ৳800 (day-2), Bulk Pay Due ৳500 (TODAY), plus a voided Pay Due ৳100
    const dPrev = shiftIsoDate(TODAY, -2);
    const exp1 = await addOwnerExpense(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: { categoryId: cat.id, categoryName: 'Transport', payeeId: payeeSourceId, payeeName: 'Rahim Multi-Role', amount: 800, paid: 0, date: dPrev },
    });
    assert.equal(exp1.status, 'created');

    const bulkOk = await h.invoke('POST', '/api/owner/expenses/payee-pay-due', {
      payeeId: payeeSourceId,
      date: TODAY,
      operationId: 'op-w3-led-pay-1',
      payments: [{ method: 'Cash', amount: 500 }],
    });
    assert.equal(bulkOk.status, 201);

    const bulkVoided = await h.invoke('POST', '/api/owner/expenses/payee-pay-due', {
      payeeId: payeeSourceId,
      date: TODAY,
      operationId: 'op-w3-led-pay-2',
      payments: [{ method: 'Cash', amount: 100 }],
    });
    assert.equal(bulkVoided.status, 201);
    assert.equal(
      (await h.invoke('POST', '/api/owner/expenses/pay-due/void', {
        settlementId: bulkVoided.body.data.settlementId,
        scope: 'settlement',
        reason: 'Void test leg for includeCancelled',
      })).status,
      200,
    );

    // Owner: Capital investment ৳5,000 + a cancelled Owner Investment ৳2,000
    const cap1 = await addOwnerFinanceTransaction(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: { personId: ownerSourceId, roleType: 'Owner', type: 'Owner Investment', date: TODAY, amount: 5000, paymentMethod: 'Cash' },
    });
    const capVoid = await addOwnerFinanceTransaction(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: { personId: ownerSourceId, roleType: 'Owner', type: 'Owner Investment', date: TODAY, amount: 2000, paymentMethod: 'Cash' },
    });
    assert.equal(cap1.status, 'created');
    assert.equal(capVoid.status, 'created');
    assert.equal(
      (await h.invoke('POST', '/api/owner/finance/transactions/reverse', {
        financeId: capVoid.financeId,
        reason: 'Reversed for includeCancelled test',
      })).status,
      200,
    );

    // Active-only combined ledger with fromDate = TODAY (verifies pre-fromDate Opening rollup for Payee: -80000)
    const activeRes = await h.invoke('POST', `/api/owner/parties/${partyId}/combined-ledger`, {
      fromDate: TODAY,
      toDate: TODAY,
      timeline: true,
      includeCancelled: false,
    });
    assert.equal(activeRes.status, 200);
    const rl = activeRes.body.data.roleLedgers;
    assert.ok(rl, 'combined-ledger must return non-netting roleLedgers');
    assert.equal(rl.Customer.closingBalancePaisa, 100000);
    assert.equal(rl.Payee.openingBalancePaisa, -80000, 'pre-fromDate Due Expense rolls into Payee openingBalancePaisa');
    assert.equal(rl.Payee.periodDebitPaisa, 50000);
    assert.equal(rl.Payee.closingBalancePaisa, -30000);
    assert.equal(rl.Payee.entries.length, 1);
    assert.equal(rl.Payee.entries[0].settlementId, bulkOk.body.data.settlementId);
    assert.equal(rl.Owner.closingBalancePaisa, -500000);
    assert.equal(rl.Owner.entries.length, 1);

    // includeCancelled: true reveals voided Payee payment & cancelled Finance row with 0 balance impact
    const allRes = await h.invoke('POST', `/api/owner/parties/${partyId}/combined-ledger`, {
      fromDate: dPrev,
      toDate: TODAY,
      timeline: true,
      includeCancelled: true,
    });
    assert.equal(allRes.status, 200);
    const rlAll = allRes.body.data.roleLedgers;
    assert.equal(rlAll.Payee.closingBalancePaisa, -30000);
    assert.ok(rlAll.Payee.entries.some((e) => e.status === 'Cancelled' && e.settlementId === bulkVoided.body.data.settlementId));
    assert.equal(rlAll.Owner.closingBalancePaisa, -500000);
    assert.ok(rlAll.Owner.entries.some((e) => e.status === 'Cancelled' && e.entryId === capVoid.financeId));

    // /statement ALWAYS excludes cancelled rows even if caller passes includeCancelled: true (Rule #13A)
    const stmtRes = await h.invoke('POST', `/api/owner/parties/${partyId}/statement`, {
      roles: ['Payee'],
      fromDate: dPrev,
      toDate: TODAY,
      includeCancelled: true,
    });
    assert.equal(stmtRes.status, 200);
    assert.equal(
      stmtRes.body.data.roleLedgers.Payee.entries.some((e) => e.status === 'Cancelled'),
      false,
      '/statement must ALWAYS print Active-only entries',
    );
  } finally {
    h.close();
  }

  // 2. COUNTER shop: single-role Customer allowed (200), multi-role / timeline blocked (403 PLAN_UPGRADE_REQUIRED)
  const counterEnv = await openShopEnv({ planCode: 'COUNTER' });
  try {
    const p = await createOwnerParty(counterEnv.scope, {
      token: counterEnv.token,
      ownerSubject: counterEnv.ownerSubject,
      input: { operationId: crypto.randomUUID(), displayName: 'Counter Multi Party', phone: '01766000002', roles: ['Customer', 'Payee'] },
    });
    assert.equal(p.status, 'created');

    const singleRoleOk = await counterEnv.invoke('POST', `/api/owner/parties/${p.partyId}/combined-ledger`, {
      roles: ['Customer'],
    });
    assert.equal(singleRoleOk.status, 200);

    const timelineDenied = await counterEnv.invoke('POST', `/api/owner/parties/${p.partyId}/combined-ledger`, {
      timeline: true,
    });
    assert.equal(timelineDenied.status, 403);
    assert.equal(timelineDenied.body.code, 'PLAN_UPGRADE_REQUIRED');

    const multiRoleDenied = await counterEnv.invoke('POST', `/api/owner/parties/${p.partyId}/combined-ledger`, {
      roles: ['Customer', 'Payee'],
    });
    assert.equal(multiRoleDenied.status, 403);
    assert.equal(multiRoleDenied.body.code, 'PLAN_UPGRADE_REQUIRED');
  } finally {
    counterEnv.close();
  }
});

test('W3-D13b: Server-side Daybook & Combined Ledger redaction strips Capital/Drawing/Loans (and Finance bank_book legs) for Staff lacking finance:view', async () => {
  const h = await openShopEnv();
  try {
    h.seedCashSession({ openingPaisa: 500000 });
    const dbbl = await addOwnerBankAccount(h.scope, {
      token: h.token,
      payload: { accountName: 'DBBL Main', bankName: 'DBBL', accountType: 'Bank', openingBalance: 10000 },
    });
    const cat = await addOwnerExpenseCategory(h.scope, { token: h.token, payload: { name: 'Tea' } });
    const party = await createOwnerParty(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      input: { operationId: crypto.randomUUID(), displayName: 'Boss & Customer', phone: '01766000009', roles: ['Customer', 'Owner'] },
    });
    assert.equal(party.status, 'created');
    assert.equal(
      (await setOwnerPartyOpening(h.scope, {
        token: h.token,
        ownerSubject: h.ownerSubject,
        partyId: party.partyId,
        payload: { operationId: crypto.randomUUID(), role: 'Customer', side: 'receivable', amount: 500, date: shiftIsoDate(TODAY, -5) },
      })).status,
      'updated',
    );

    // Regular Expense ৳300 Cash + Multi-leg Owner Investment (Cash ৳2,000 + DBBL ৳5,000)
    await addOwnerExpense(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: { categoryId: cat.id, categoryName: 'Tea', amount: 300, paymentMethod: 'Cash', date: TODAY },
    });
    const fin = await addOwnerFinanceTransaction(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: {
        personId: party.sourceIds.Owner,
        roleType: 'Owner',
        type: 'Owner Investment',
        date: TODAY,
        amount: 7000,
        payments: [
          { method: 'Cash', amount: 2000 },
          { method: 'Bank', bankAccountId: dbbl.id, amount: 5000 },
        ],
      },
    });
    assert.equal(fin.status, 'created');

    // Staff WITHOUT finance:view (has daybook, parties, bank)
    const staffNoFin = await h.seedStaffCtx({
      userId: 'STF-NO-FIN',
      roleName: 'Clerk',
      permissions: {
        daybook: { view: true },
        parties: { view: true },
        bank: { view: true },
        expenses: { view: true },
      },
      staffToken: 'd'.repeat(64),
    });

    // Owner sees Finance rows in Daybook (cashIn=2000, bankIn=5000, cashOut=300)
    const ownerDb = await h.invoke('POST', '/api/owner/daybook/transactions', { dateFrom: TODAY, dateTo: TODAY });
    assert.equal(ownerDb.status, 200);
    assert.equal(ownerDb.body.data.rows.some((r) => r.module === 'Finance'), true);
    assert.equal(ownerDb.body.data.totals.cashIn, 2000);
    assert.equal(ownerDb.body.data.totals.bankIn, 5000);

    // Staff lacking finance:view sees Expense row (cashOut=300), ZERO Finance rows, AND ZERO leaked Finance bank legs (bankIn=0)!
    const staffDb = await h.invoke('POST', '/api/owner/daybook/transactions', { dateFrom: TODAY, dateTo: TODAY }, staffNoFin);
    assert.equal(staffDb.status, 200);
    assert.equal(staffDb.body.data.rows.some((r) => r.module === 'Finance'), false, 'Finance rows must be stripped for Staff lacking finance:view');
    assert.equal(staffDb.body.data.rows.some((r) => r.referenceNo === fin.financeId || r.sourceId === fin.financeId), false);
    assert.equal(staffDb.body.data.totals.cashIn, 0, 'Cash Finance leg must be redacted');
    assert.equal(staffDb.body.data.totals.bankIn, 0, 'Bank Finance leg must NOT leak as standalone Bank row');
    assert.equal(staffDb.body.data.totals.cashOut, 300, 'Non-finance Expense row remains visible');

    // Combined Ledger for Staff lacking finance:view strips Owner role & entries while keeping Customer
    const staffComb = await h.invoke(
      'POST',
      `/api/owner/parties/${party.partyId}/combined-ledger`,
      { roles: ['Customer', 'Owner'] },
      staffNoFin,
    );
    assert.equal(staffComb.status, 200);
    assert.equal(staffComb.body.data.roles.includes('Owner'), false);
    assert.equal(staffComb.body.data.roleLedgers.Owner, undefined);
    assert.equal(staffComb.body.data.roleLedgers.Customer.closingBalancePaisa, 50000);
  } finally {
    h.close();
  }
});
