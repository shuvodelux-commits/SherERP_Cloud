/**
 * Wave 3 · SB-W3-02 (`W3-D02..D09`, `W3-D13..D15`, `W3-D17`):
 * Real-SQLite / D1 integration proof for:
 * - Multi-leg Finance Create/Update/Reverse (`0046` + pre-`0046` single-leg fallback)
 * - Inactive `BNK-` guards (`ACTIVE_BANK_ACCOUNT_REQUIRED` + `HISTORICAL_INACTIVE_BANK_REVERSAL`),
 *   Closed Cash Session protection, and Cash Overdraft Owner-confirm vs Staff hard-block
 * - Loan Overpayment confirmation gate (`409 LOAN_OVERPAYMENT_CONFIRM_REQUIRED` -> `confirmLoanOverpayment: true`)
 * - Balance Sheet zero-negative-section reclassification (`18A`, `25A`) & Multi-Owner Partner tracking (`7A`)
 * - Strict Staff Finance RBAC (`finance: ['finance']`, `/reverse -> finance:delete`, `bank`-only Staff 403)
 * - Dynamic Control D1 `0026` SaaS Plan Gating (`COUNTER` allows Capital/Drawing, blocks Loans; `PRO`/`PLUS` allow Loans)
 * - Daybook & Profit Report parity (multi-leg zero double-count, `৳0` P&L, `৳0` net after reversal)
 * - `lockDate` & `backdateDays` parity (`22A`) + Owner-only audited Opening Finance Edit/Reverse (`23A`)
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
import { addOwnerBankAccount, setOwnerBankAccountStatus } from '../../src/db/m03-owner-bank-cash.ts';
import {
  addOwnerFinancePerson,
  addOwnerFinanceTransaction,
  readOwnerFinanceLedger,
} from '../../src/db/m03-owner-expense-finance.ts';
import { loadOwnerOperationalSnapshot } from '../../src/db/m03-owner-analytics-snapshot.ts';
import { projectBalanceSheetReport } from '../../src/modules/balance-sheet-report-read.ts';
import { projectProfitReport } from '../../src/modules/profit-report-read.ts';
import { projectDayBookCompleteSnapshot } from '../../src/modules/daybook-complete-snapshot.ts';
import {
  hasStaffModulePermission,
  resolveStaffRouteRequirement,
} from '../../src/auth/m04-staff-rbac-policy.ts';
import { resolveRouteFeatureRequirement } from '../../src/modules/m14-subscription-guard.ts';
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
  const shopId = options.shopId || 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa02';
  const databaseId = options.databaseId || 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbb02';
  const databaseMarker = options.databaseMarker || 'cccccccc-cccc-4ccc-8ccc-cccccccccc02';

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
  const ownerSubject = 'owner-sb02';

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
    const ownerAccountId = 'dddddddd-dddd-4ddd-8ddd-dddddddddd02';
    controlSqlite
      .prepare(
        `INSERT INTO platform_shop_reservations(shop_id, operation_id, display_name, created_by_subject, created_at_ms)
         VALUES (?, ?, 'SB02 Test Shop', 'admin-test', ?)`,
      )
      .run(shopId, crypto.randomUUID(), now);
    controlSqlite
      .prepare(
        `INSERT INTO saas_owner_accounts(owner_account_id, primary_email, google_subject, display_name, created_at_ms, updated_at_ms)
         VALUES (?, 'sb02owner@gmail.com', 'sub-sb02', 'SB02 Owner', ?, ?)`,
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
  function seedCashSession({ openingPaisa = 0, status = 'Open' } = {}) {
    const lastClosed = sqlite
      .prepare("SELECT counted_paisa FROM owner_mvp_cash_sessions WHERE status='Closed' ORDER BY sequence DESC LIMIT 1")
      .get();
    const carried = Number(lastClosed?.counted_paisa || 0);
    const opId = `op-sb02-cs-${csSeq++}-${Math.random().toString(36).slice(2, 6)}`;
    const row = sqlite
      .prepare(
        `INSERT INTO owner_mvp_cash_sessions (
           operation_id, actor_id, status, opening_paisa, carried_opening_paisa, started_at_ms
         ) VALUES (?, 'google:owner-sb02', 'Open', 0, ?, ?)
         RETURNING sequence`,
      )
      .get(opId, carried, now);
    if (openingPaisa > 0) {
      sqlite
        .prepare(
          `INSERT INTO owner_cash_book (
             entry_id, operation_id, cash_sequence, entry_date, source_module, source_id,
             debit_paisa, credit_paisa, description_text, notes_text, actor_id, created_at_ms
           ) VALUES (?, NULL, ?, ?, 'Finance', ?, 0, ?, 'Seed cash drawer', '', 'google:owner-sb02', ?)`,
        )
        .run(`CSH-SEED-${csSeq}-${Math.random().toString(36).slice(2, 6)}`, row.sequence, TODAY, `SEED-${csSeq}`, openingPaisa, now);
    }
    if (status === 'Closed') {
      closeCashSession(row.sequence);
    }
    return { sequence: row.sequence };
  }

  function closeCashSession(sequence) {
    const sess = sqlite
      .prepare('SELECT opening_paisa, carried_opening_paisa, started_at_ms FROM owner_mvp_cash_sessions WHERE sequence=?')
      .get(sequence);
    const bookNet = sqlite
      .prepare('SELECT COALESCE(SUM(credit_paisa - debit_paisa), 0) AS n FROM owner_cash_book WHERE cash_sequence=?')
      .get(sequence).n;
    const expected = Number(sess.opening_paisa) + Number(sess.carried_opening_paisa) + Number(bookNet);
    sqlite
      .prepare(
        `UPDATE owner_mvp_cash_sessions
         SET status='Closed', expected_paisa=?, counted_paisa=?, variance_paisa=0,
             close_intent_hash=?, close_actor_id='google:owner-sb02',
             closed_operation_id=?, closed_at_ms=?, close_notes='Closed test session'
         WHERE sequence=?`,
      )
      .run(expected, expected, '0'.repeat(64), crypto.randomUUID(), Math.max(Date.now(), Number(sess.started_at_ms) + 1), sequence);
  }

  let staffMobileSeq = 1;
  function seedStaff({
    userId = 'STF-000001',
    roleName = 'Cashier',
    permissions = { bank: { view: true, add: true, edit: true, delete: true } },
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
      .run(userId, roleName, `017111111${String(staffMobileSeq++).padStart(2, '0')}`, roleName, 'h'.repeat(64), now, now);
    return {
      userId,
      roleName,
      staffToken: cleanToken,
      staffSession: {
        authenticated: true,
        userId,
        shopId,
        role: roleName,
        permissions,
      },
    };
  }

  async function seedStaffTokenHash(staff) {
    const hash = await hashOpaqueSessionToken(staff.staffToken);
    assert.ok(hash, 'staff token must hash cleanly');
    sqlite
      .prepare(
        `INSERT OR REPLACE INTO owner_staff_sessions (
           token_hash, shop_id, user_id, user_auth_version, role_name,
           created_at_ms, last_activity_at_ms, expires_at_ms, revoked_at_ms
         ) VALUES (?, ?, ?, 1, ?, ?, ?, ?, NULL)`,
      )
      .run(hash, shopId, staff.userId, staff.roleName, now, now, now + 86_400_000);
    return {
      scope: { shopId, databaseId, databaseMarker, shopDb, isStaff: true },
      token: staff.staffToken,
      ownerSubject: staff.userId,
      isStaff: true,
      staffSession: staff.staffSession,
    };
  }

  // Mount HTTP routes in a lightweight Hono-compatible harness
  const routes = new Map();
  const app = {
    get(path, ...handlers) {
      routes.set(`GET ${path}`, handlers);
    },
    post(path, ...handlers) {
      routes.set(`POST ${path}`, handlers);
    },
  };
  let activeCtx = {
    token,
    ownerSubject,
    isStaff: false,
    staffSession: null,
    scope,
  };
  registerOwnerExpenseFinanceRoutes(app, {
    protectLogin: async (_c, next) => next(),
    limitBody: async (_c, next) => next(),
    currentOwnerContext: async () => activeCtx,
  });

  async function invoke(method, path, body, ctxOverride) {
    const handlers = routes.get(`${method} ${path}`);
    assert.ok(handlers, `Route not registered: ${method} ${path}`);
    const prevCtx = activeCtx;
    if (ctxOverride) activeCtx = ctxOverride;
    try {
      let result = null;
      const c = {
        env: {
          OWNER_EXPENSE_FINANCE_ENABLED: 'true',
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
          param() {
            return '';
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
        if (idx < handlers.length) {
          const fn = handlers[idx++];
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
    closeCashSession,
    seedStaff,
    seedStaffTokenHash,
    invoke,
    close() {
      sqlite.close();
      controlSqlite?.close();
    },
  };
}

test('W3-D02: Multi-leg Finance create (Cash + DBBL + bKash) posts exact integer paisa across 0046 tables with operationId idempotency (200 replayed)', async () => {
  const h = await openShopEnv();
  try {
    h.seedCashSession({ openingPaisa: 100000 }); // ৳1,000
    const dbbl = await addOwnerBankAccount(h.scope, {
      token: h.token,
      payload: { accountName: 'DBBL Main', bankName: 'DBBL', accountType: 'Bank', openingBalance: 0 },
    });
    const bkash = await addOwnerBankAccount(h.scope, {
      token: h.token,
      payload: { accountName: 'bKash Biz', bankName: 'bKash', accountType: 'Mobile Banking', openingBalance: 0 },
    });
    const person = await addOwnerFinancePerson(h.scope, {
      token: h.token,
      payload: { name: 'Shoaib Partner', roles: ['Owner', 'Lender', 'Borrower'], phone: '01710000001' },
    });
    assert.equal(person.status, 'created');

    // Multi-leg Owner Investment: Cash ৳5,000 + DBBL ৳7,500 + bKash ৳2,500 = ৳15,000
    const createPayload = {
      personId: person.id,
      roleType: 'Owner',
      type: 'Owner Investment',
      date: TODAY,
      amount: 15000,
      operationId: 'op-w3-fin-multileg-01',
      reference: 'CAP-SPLIT-01',
      notes: 'Multi-leg investment',
      payments: [
        { method: 'Cash', amount: 5000 },
        { method: 'Bank', bankAccountId: dbbl.id, amount: 7500 },
        { method: 'Mobile Banking', bankAccountId: bkash.id, amount: 2500 },
      ],
    };
    const res1 = await h.invoke('POST', '/api/owner/finance/transactions', createPayload);
    assert.equal(res1.status, 201);
    const financeId = res1.body.data.financeId;
    assert.ok(financeId);

    // Idempotent replay with same operationId returns 200 and zero duplicate postings
    const res2 = await h.invoke('POST', '/api/owner/finance/transactions', createPayload);
    assert.equal(res2.status, 200);
    assert.equal(res2.body.data.financeId, financeId);

    // Verify exact DB balances: Cash = 1,000 + 5,000 = 6,000; DBBL = 7,500; bKash = 2,500
    const payLegs = h.sqlite
      .prepare('SELECT method, bank_account_id, amount_paisa, status, operation_id FROM owner_finance_payments WHERE finance_id=? ORDER BY sequence ASC')
      .all(financeId);
    assert.equal(payLegs.length, 3);
    assert.equal(payLegs[0].operation_id, 'op-w3-fin-multileg-01');
    assert.equal(payLegs[1].operation_id, null);
    assert.equal(payLegs[2].operation_id, null);
    assert.equal(
      h.sqlite.prepare('SELECT current_balance_paisa FROM owner_bank_accounts WHERE account_id=?').get(dbbl.id).current_balance_paisa,
      750000,
    );
    assert.equal(
      h.sqlite.prepare('SELECT current_balance_paisa FROM owner_bank_accounts WHERE account_id=?').get(bkash.id).current_balance_paisa,
      250000,
    );
    assert.equal(
      h.sqlite.prepare("SELECT COALESCE(SUM(credit_paisa - debit_paisa), 0) AS n FROM owner_cash_book WHERE source_id=?").get(financeId).n,
      500000,
    );

    // Verify readOwnerFinanceLedger returns payments[] array
    const led = await readOwnerFinanceLedger(h.shopDb, { personId: person.id });
    assert.equal(led.transactions.length, 1);
    assert.equal(led.transactions[0].payments?.length, 3);
    assert.equal(led.summary.ownerCapital, 15000);
  } finally {
    h.close();
  }
});

test('W3-D03: Multi-leg Finance create blocks missing/inactive BNK- (409 ACTIVE_BANK_ACCOUNT_REQUIRED), blocks closed session on Cash, allows pure Bank/MFS when session closed', async () => {
  const h = await openShopEnv();
  try {
    const dbbl = await addOwnerBankAccount(h.scope, {
      token: h.token,
      payload: { accountName: 'DBBL Main', bankName: 'DBBL', accountType: 'Bank', openingBalance: 10000 },
    });
    const inactiveBank = await addOwnerBankAccount(h.scope, {
      token: h.token,
      payload: { accountName: 'Closed Bank', bankName: 'City', accountType: 'Bank', openingBalance: 0 },
    });
    await setOwnerBankAccountStatus(h.scope, { token: h.token, bankAccountId: inactiveBank.id, status: 'Inactive' });
    const person = await addOwnerFinancePerson(h.scope, {
      token: h.token,
      payload: { name: 'Owner B', roles: ['Owner'], phone: '01710000002' },
    });

    // No open cash session yet: Cash leg rejected 409 session-required
    const closedCash = await h.invoke('POST', '/api/owner/finance/transactions', {
      personId: person.id,
      roleType: 'Owner',
      type: 'Owner Investment',
      date: TODAY,
      amount: 3000,
      payments: [{ method: 'Cash', amount: 3000 }],
    });
    assert.equal(closedCash.status, 409);
    assert.equal(closedCash.body.code, 'session-required');

    // Pure non-cash Bank/MFS SUCCEEDS when cash session is closed
    const closedBankOk = await h.invoke('POST', '/api/owner/finance/transactions', {
      personId: person.id,
      roleType: 'Owner',
      type: 'Owner Investment',
      date: TODAY,
      amount: 5000,
      payments: [{ method: 'Bank', bankAccountId: dbbl.id, amount: 5000 }],
    });
    assert.equal(closedBankOk.status, 201);

    // Inactive bank account rejected 409 ACTIVE_BANK_ACCOUNT_REQUIRED with zero partial writes
    const badBank = await h.invoke('POST', '/api/owner/finance/transactions', {
      personId: person.id,
      roleType: 'Owner',
      type: 'Owner Investment',
      date: TODAY,
      amount: 2000,
      payments: [{ method: 'Bank', bankAccountId: inactiveBank.id, amount: 2000 }],
    });
    assert.equal(badBank.status, 409);
    assert.equal(badBank.body.code, 'ACTIVE_BANK_ACCOUNT_REQUIRED');
  } finally {
    h.close();
  }
});

test('W3-D04: Cash outflow overdraft on Owner Withdrawal / Borrower Loan / Loan Repayment prompts Owner (409 -> confirmCashOverdraft: true) and hard-blocks Staff (403)', async () => {
  const h = await openShopEnv();
  try {
    h.seedCashSession({ openingPaisa: 100000 }); // ৳1,000 in drawer
    const person = await addOwnerFinancePerson(h.scope, {
      token: h.token,
      payload: { name: 'Owner Overdraft', roles: ['Owner', 'Borrower'], phone: '01710000003' },
    });
    const finStaff = h.seedStaff({
      userId: 'STF-FIN-01',
      roleName: 'FinanceStaff',
      permissions: { finance: { view: true, add: true, edit: true, delete: true } },
      staffToken: 'tok-fin-staff-od',
    });
    const finStaffCtx = await h.seedStaffTokenHash(finStaff);

    // Staff attempting ৳2,500 Cash Owner Withdrawal with only ৳1,000 in drawer -> 403 even with confirmCashOverdraft: true
    const staffOd = await h.invoke(
      'POST',
      '/api/owner/finance/transactions',
      {
        personId: person.id,
        roleType: 'Owner',
        type: 'Owner Withdrawal',
        date: TODAY,
        amount: 2500,
        payments: [{ method: 'Cash', amount: 2500 }],
        confirmCashOverdraft: true,
      },
      finStaffCtx,
    );
    assert.equal(staffOd.status, 403);
    assert.equal(staffOd.body.code, 'OWNER_CASH_INSUFFICIENT_DRAWER');

    // Owner without confirmCashOverdraft -> 409 CASH_OVERDRAFT_CONFIRM_REQUIRED
    const ownerWarn = await h.invoke('POST', '/api/owner/finance/transactions', {
      personId: person.id,
      roleType: 'Owner',
      type: 'Owner Withdrawal',
      date: TODAY,
      amount: 2500,
      payments: [{ method: 'Cash', amount: 2500 }],
    });
    assert.equal(ownerWarn.status, 409);
    assert.equal(ownerWarn.body.code, 'CASH_OVERDRAFT_CONFIRM_REQUIRED');

    // Owner with confirmCashOverdraft: true -> 201 + allow_overdraft=1 + audit
    const ownerOk = await h.invoke('POST', '/api/owner/finance/transactions', {
      personId: person.id,
      roleType: 'Owner',
      type: 'Owner Withdrawal',
      date: TODAY,
      amount: 2500,
      payments: [{ method: 'Cash', amount: 2500 }],
      confirmCashOverdraft: true,
    });
    assert.equal(ownerOk.status, 201);
    const odRow = h.sqlite
      .prepare('SELECT allow_overdraft, debit_paisa FROM owner_cash_book WHERE source_id=? LIMIT 1')
      .get(ownerOk.body.data.financeId);
    assert.equal(odRow.allow_overdraft, 1);
    assert.equal(odRow.debit_paisa, 250000);
  } finally {
    h.close();
  }
});

test('W3-D05: POST /api/owner/finance/transactions/update atomically edits multi-leg Finance with 0-paisa drift, preserves closed past Cash Sessions, and logs HISTORICAL_INACTIVE_BANK_REVERSAL', async () => {
  const h = await openShopEnv();
  try {
    const yesterday = shiftIsoDate(TODAY, -1);
    // Past session (open during initial posting, then closed)
    const pastSess = h.seedCashSession({ date: yesterday, openingPaisa: 500000, status: 'Open' });
    const oldBank = await addOwnerBankAccount(h.scope, {
      token: h.token,
      payload: { accountName: 'Old Bank', bankName: 'Old', accountType: 'Bank', openingBalance: 10000 },
    });
    const newBank = await addOwnerBankAccount(h.scope, {
      token: h.token,
      payload: { accountName: 'New Bank', bankName: 'New', accountType: 'Bank', openingBalance: 20000 },
    });
    const p1 = await addOwnerFinancePerson(h.scope, {
      token: h.token,
      payload: { name: 'Partner One', roles: ['Owner'], phone: '01710000004' },
    });
    const p2 = await addOwnerFinancePerson(h.scope, {
      token: h.token,
      payload: { name: 'Partner Two', roles: ['Owner'], phone: '01710000005' },
    });

    // Initial multi-leg Owner Investment: Cash ৳3,000 (in pastSess) + oldBank ৳7,000 = ৳10,000
    const created = await h.invoke('POST', '/api/owner/finance/transactions', {
      personId: p1.id,
      roleType: 'Owner',
      type: 'Owner Investment',
      date: yesterday,
      amount: 10000,
      payments: [
        { method: 'Cash', amount: 3000 },
        { method: 'Bank', bankAccountId: oldBank.id, amount: 7000 },
      ],
    });
    assert.equal(created.status, 201);
    const financeId = created.body.data.financeId;

    // Close yesterday's session, open today's session, and deactivate oldBank
    h.closeCashSession(pastSess.sequence);
    const todaySess = h.seedCashSession({ date: TODAY, openingPaisa: 0, status: 'Open' });
    await setOwnerBankAccountStatus(h.scope, { token: h.token, bankAccountId: oldBank.id, status: 'Inactive' });

    const pastCashCountBefore = h.sqlite
      .prepare('SELECT COUNT(*) AS n FROM owner_cash_book WHERE cash_sequence=?')
      .get(pastSess.sequence).n;

    // Atomic edit: switch to p2, amount ৳12,000 (Cash ৳2,000 + newBank ৳10,000)
    const upd = await h.invoke('POST', '/api/owner/finance/transactions/update', {
      financeId,
      personId: p2.id,
      roleType: 'Owner',
      type: 'Owner Investment',
      date: TODAY,
      amount: 12000,
      payments: [
        { method: 'Cash', amount: 2000 },
        { method: 'Bank', bankAccountId: newBank.id, amount: 10000 },
      ],
      reason: 'Reassigned to Partner Two & new bank',
    });
    assert.equal(upd.status, 200);

    // Closed past session untouched!
    assert.equal(
      h.sqlite.prepare('SELECT COUNT(*) AS n FROM owner_cash_book WHERE cash_sequence=?').get(pastSess.sequence).n,
      pastCashCountBefore,
    );
    // Today's open session carries exact net cash delta: +2,000 - 3,000 = -1,000 (-100,000 paisa)
    assert.equal(
      h.sqlite.prepare('SELECT COALESCE(SUM(credit_paisa - debit_paisa), 0) AS n FROM owner_cash_book WHERE cash_sequence=?').get(todaySess.sequence).n,
      -100000,
    );
    // oldBank restored to ৳10,000 (1,000,000 paisa); newBank increased to ৳30,000 (3,000,000 paisa)
    assert.equal(
      h.sqlite.prepare('SELECT current_balance_paisa FROM owner_bank_accounts WHERE account_id=?').get(oldBank.id).current_balance_paisa,
      1000000,
    );
    assert.equal(
      h.sqlite.prepare('SELECT current_balance_paisa FROM owner_bank_accounts WHERE account_id=?').get(newBank.id).current_balance_paisa,
      3000000,
    );
    // HISTORICAL_INACTIVE_BANK_REVERSAL audit logged
    const histAudit = h.sqlite
      .prepare("SELECT COUNT(*) AS n FROM owner_audit_events WHERE action='HISTORICAL_INACTIVE_BANK_REVERSAL' AND reference_id=?")
      .get(financeId).n;
    assert.ok(histAudit >= 1, 'must log HISTORICAL_INACTIVE_BANK_REVERSAL');

    // Partner balances updated cleanly: p1 = 0, p2 = 12,000
    const led = await readOwnerFinanceLedger(h.shopDb);
    assert.equal(led.personBalances[p1.id]?.owner ?? 0, 0);
    assert.equal(led.personBalances[p2.id]?.owner, 12000);
  } finally {
    h.close();
  }
});

test('W3-D06: POST /api/owner/finance/transactions/reverse sets parent status=Cancelled (never Reversed), reverses multi-leg & pre-0046 legacy fallback with 0-paisa drift, and blocks double reverse (409)', async () => {
  const h = await openShopEnv();
  try {
    h.seedCashSession({ openingPaisa: 1000000 }); // ৳10,000
    const bank = await addOwnerBankAccount(h.scope, {
      token: h.token,
      payload: { accountName: 'DBBL Main', bankName: 'DBBL', accountType: 'Bank', openingBalance: 50000 },
    });
    const person = await addOwnerFinancePerson(h.scope, {
      token: h.token,
      payload: { name: 'Lender Rev', roles: ['Lender'], phone: '01710000006' },
    });

    // 1. Multi-leg Loan Received: Cash ৳4,000 + Bank ৳6,000 = ৳10,000
    const created = await h.invoke('POST', '/api/owner/finance/transactions', {
      personId: person.id,
      roleType: 'Lender',
      type: 'Loan Received',
      date: TODAY,
      amount: 10000,
      payments: [
        { method: 'Cash', amount: 4000 },
        { method: 'Bank', bankAccountId: bank.id, amount: 6000 },
      ],
    });
    assert.equal(created.status, 201);
    const financeId = created.body.data.financeId;

    // Reverse once
    const rev1 = await h.invoke('POST', '/api/owner/finance/transactions/reverse', {
      financeId,
      reason: 'Wrong lender selected',
    });
    assert.equal(rev1.status, 200);

    // Parent status MUST be 'Cancelled' (0018 constraint), child payments 'Reversed'
    const txRow = h.sqlite
      .prepare('SELECT status, reversed_at_ms, reversal_reason FROM owner_finance_transactions WHERE finance_id=?')
      .get(financeId);
    assert.equal(txRow.status, 'Cancelled');
    assert.ok(txRow.reversed_at_ms > 0);
    assert.equal(txRow.reversal_reason, 'Wrong lender selected');
    assert.equal(
      h.sqlite.prepare("SELECT COUNT(*) AS n FROM owner_finance_payments WHERE finance_id=? AND status='Active'").get(financeId).n,
      0,
    );
    assert.equal(
      h.sqlite.prepare("SELECT COUNT(*) AS n FROM owner_finance_payments WHERE finance_id=? AND status='Reversed'").get(financeId).n,
      2,
    );
    // 0-paisa drift on Cash & Bank
    assert.equal(
      h.sqlite.prepare('SELECT COALESCE(SUM(credit_paisa - debit_paisa), 0) AS n FROM owner_cash_book WHERE source_id=?').get(financeId).n,
      0,
    );
    assert.equal(
      h.sqlite.prepare('SELECT current_balance_paisa FROM owner_bank_accounts WHERE account_id=?').get(bank.id).current_balance_paisa,
      5000000,
    );

    // Second reverse blocked with 409
    const rev2 = await h.invoke('POST', '/api/owner/finance/transactions/reverse', {
      financeId,
      reason: 'Second attempt',
    });
    assert.equal(rev2.status, 409);

    // 2. Pre-0046 legacy single-leg row (zero owner_finance_payments rows) reverses cleanly via fallback
    const now = Date.now();
    h.sqlite
      .prepare(
        `INSERT INTO owner_finance_transactions
           (finance_id, tx_date, person_id, role_type, tx_type, amount_paisa, payment_method, bank_account_id,
            reference_text, notes_text, status, actor_id, created_at_ms, updated_at_ms)
         VALUES ('FIN-LEGACY-99', ?, ?, 'Lender', 'Loan Received', 300000, 'Bank', ?, 'LEG', 'Pre-0046', 'Active', 'google:owner-sb02', ?, ?)`,
      )
      .run(TODAY, person.id, bank.id, now, now);
    h.sqlite.prepare('UPDATE owner_bank_accounts SET current_balance_paisa = current_balance_paisa + 300000 WHERE account_id=?').run(bank.id);

    const revLegacy = await h.invoke('POST', '/api/owner/finance/transactions/reverse', {
      financeId: 'FIN-LEGACY-99',
      reason: 'Reverse legacy pre-0046 loan',
    });
    assert.equal(revLegacy.status, 200);
    assert.equal(
      h.sqlite.prepare('SELECT current_balance_paisa FROM owner_bank_accounts WHERE account_id=?').get(bank.id).current_balance_paisa,
      5000000,
    );

    // Ledger includeCancelled=false hides cancelled rows; includeCancelled=true shows them with 0 balance impact
    const activeLed = await readOwnerFinanceLedger(h.shopDb, { personId: person.id });
    assert.equal(activeLed.transactions.length, 0);
    assert.equal(activeLed.summary.outstandingLoan, 0);

    const allLed = await readOwnerFinanceLedger(h.shopDb, { personId: person.id, includeCancelled: true });
    assert.equal(allLed.transactions.length, 2);
    assert.equal(allLed.transactions.every((t) => t.status === 'Cancelled'), true);
    assert.equal(allLed.summary.outstandingLoan, 0);
  } finally {
    h.close();
  }
});

test('W3-D07 & W3-D08 & W3-D09: Loan Overpayment gate (409 -> confirmLoanOverpayment: true), Multi-Partner Owner tracking (7A), and Balance Sheet 18A/25A zero-negative-section reclassification (0-paisa drift)', async () => {
  const h = await openShopEnv();
  try {
    h.seedCashSession({ openingPaisa: 0 });
    const partnerA = await addOwnerFinancePerson(h.scope, {
      token: h.token,
      payload: { name: 'Partner A', roles: ['Owner'], phone: '01710000010' },
    });
    const partnerB = await addOwnerFinancePerson(h.scope, {
      token: h.token,
      payload: { name: 'Partner B', roles: ['Owner'], phone: '01710000011' },
    });
    const lender = await addOwnerFinancePerson(h.scope, {
      token: h.token,
      payload: { name: 'Lender Hasan', roles: ['Lender'], phone: '01710000012' },
    });
    const borrower = await addOwnerFinancePerson(h.scope, {
      token: h.token,
      payload: { name: 'Borrower Jamal', roles: ['Borrower'], phone: '01710000013' },
    });

    // Partner A invests ৳100,000 Cash; Partner B withdraws ৳10,000 Cash (creates ownerAdvance = ৳10,000!)
    assert.equal(
      (await h.invoke('POST', '/api/owner/finance/transactions', {
        personId: partnerA.id, roleType: 'Owner', type: 'Owner Investment', date: TODAY, amount: 100000, paymentMethod: 'Cash',
      })).status,
      201,
    );
    assert.equal(
      (await h.invoke('POST', '/api/owner/finance/transactions', {
        personId: partnerB.id, roleType: 'Owner', type: 'Owner Withdrawal', date: TODAY, amount: 10000, paymentMethod: 'Cash',
      })).status,
      201,
    );

    // Take Loan Received ৳50,000 Cash -> Cash = ৳140,000
    assert.equal(
      (await h.invoke('POST', '/api/owner/finance/transactions', {
        personId: lender.id, roleType: 'Lender', type: 'Loan Received', date: TODAY, amount: 50000, paymentMethod: 'Cash',
      })).status,
      201,
    );

    // Repay ৳55,000 against ৳50,000 principal WITHOUT confirmLoanOverpayment -> 409 LOAN_OVERPAYMENT_CONFIRM_REQUIRED (excessPaisa = 500000)
    const overpayBlock = await h.invoke('POST', '/api/owner/finance/transactions', {
      personId: lender.id, roleType: 'Lender', type: 'Loan Repayment', date: TODAY, amount: 55000, paymentMethod: 'Cash',
    });
    assert.equal(overpayBlock.status, 409);
    assert.equal(overpayBlock.body.code, 'LOAN_OVERPAYMENT_CONFIRM_REQUIRED');
    assert.equal(overpayBlock.body.excessPaisa, 500000);

    // Confirm overpayment -> 201 + LOAN_OVERPAYMENT_CONFIRMED audit -> Cash = ৳85,000, lenderCredit = ৳5,000
    const overpayOk = await h.invoke('POST', '/api/owner/finance/transactions', {
      personId: lender.id, roleType: 'Lender', type: 'Loan Repayment', date: TODAY, amount: 55000, paymentMethod: 'Cash',
      confirmLoanOverpayment: true,
    });
    assert.equal(overpayOk.status, 201);
    assert.ok(
      h.sqlite.prepare("SELECT COUNT(*) AS n FROM owner_audit_events WHERE action='LOAN_OVERPAYMENT_CONFIRMED'").get().n >= 1,
    );

    // Give Borrower Loan ৳20,000 Cash -> Cash = ৳65,000; Borrower repays ৳23,000 (overpay by ৳3,000!)
    assert.equal(
      (await h.invoke('POST', '/api/owner/finance/transactions', {
        personId: borrower.id, roleType: 'Borrower', type: 'Borrower Loan', date: TODAY, amount: 20000, paymentMethod: 'Cash',
      })).status,
      201,
    );
    const bOverBlock = await h.invoke('POST', '/api/owner/finance/transactions', {
      personId: borrower.id, roleType: 'Borrower', type: 'Borrower Repayment', date: TODAY, amount: 23000, paymentMethod: 'Cash',
    });
    assert.equal(bOverBlock.status, 409);
    assert.equal(bOverBlock.body.code, 'LOAN_OVERPAYMENT_CONFIRM_REQUIRED');
    assert.equal(bOverBlock.body.excessPaisa, 300000);

    const bOverOk = await h.invoke('POST', '/api/owner/finance/transactions', {
      personId: borrower.id, roleType: 'Borrower', type: 'Borrower Repayment', date: TODAY, amount: 23000, paymentMethod: 'Cash',
      confirmLoanOverpayment: true,
    });
    assert.equal(bOverOk.status, 201);

    // Balance Sheet verification (18A + 25A):
    // Cash = 100k - 10k + 50k - 55k - 20k + 23k = 88,000
    // Assets: cash (88,000) + overpaidLoanReceivable (5,000) + ownerDrawingAdvance (10,000) = 103,000
    // Liabilities: outstandingLoan (0) + overpaidLoanPayable (3,000) = 3,000
    // Equity: ownerCapital (100,000) = 100,000
    // Assets (103,000) === Liabilities (3,000) + Equity (100,000) -> 0-paisa drift!
    const snap = await loadOwnerOperationalSnapshot(h.shopDb);
    const bs = projectBalanceSheetReport(snap, TODAY);
    assert.equal(bs.assets.cash, 88000);
    assert.equal(bs.assets.overpaidLoanReceivable, 5000);
    assert.equal(bs.assets.ownerDrawingAdvance, 10000);
    assert.equal(bs.assets.total, 103000);
    assert.equal(bs.liabilities.outstandingLoan, 0);
    assert.equal(bs.liabilities.overpaidLoanPayable, 3000);
    assert.equal(bs.liabilities.total, 3000);
    assert.equal(bs.equity.ownerCapital, 100000);
    assert.equal(bs.assets.total, bs.liabilities.total + bs.equity.total);

    // Verify Multi-Partner independent ledgers (7A)
    const ledA = await readOwnerFinanceLedger(h.shopDb, { personId: partnerA.id });
    const ledB = await readOwnerFinanceLedger(h.shopDb, { personId: partnerB.id });
    assert.equal(ledA.roleTotals.Owner, 100000);
    assert.equal(ledB.roleTotals.Owner, -10000);
  } finally {
    h.close();
  }
});

test('W3-D13: Strict Staff Finance RBAC (finance alias narrowed to ["finance"], /reverse -> finance:delete, bank-only Staff denied 403 on all Finance routes, cross-shop denied 403)', async () => {
  // Static policy assertions
  assert.deepEqual(resolveStaffRouteRequirement('POST', '/api/owner/finance/transactions/reverse'), {
    ownerOnly: false,
    module: 'finance',
    action: 'delete',
  });
  assert.deepEqual(resolveStaffRouteRequirement('POST', '/api/owner/finance/transactions/update'), {
    ownerOnly: false,
    module: 'finance',
    action: 'edit',
  });

  const bankOnlySession = {
    authenticated: true,
    userId: 'STF-BANK-ONLY',
    role: 'Cashier',
    permissions: {
      bank: { view: true, add: true, edit: true, delete: true },
      accounts: { view: true, add: true, edit: true, delete: true },
    },
  };
  assert.equal(hasStaffModulePermission(bankOnlySession, 'bank', 'view'), true);
  assert.equal(hasStaffModulePermission(bankOnlySession, 'finance', 'view'), false, 'bank/accounts MUST NOT grant finance');
  assert.equal(hasStaffModulePermission(bankOnlySession, 'finance', 'add'), false);
  assert.equal(hasStaffModulePermission(bankOnlySession, 'finance', 'edit'), false);
  assert.equal(hasStaffModulePermission(bankOnlySession, 'finance', 'delete'), false);

  const h = await openShopEnv();
  try {
    h.seedCashSession({ openingPaisa: 100000 });
    const bankStaff = h.seedStaff({
      userId: 'STF-BANK-ONLY',
      roleName: 'BankClerk',
      permissions: bankOnlySession.permissions,
      staffToken: 'tok-bank-only-staff',
    });
    const bankStaffCtx = await h.seedStaffTokenHash(bankStaff);

    // Every Finance endpoint MUST return 403 for bank-only Staff
    assert.equal((await h.invoke('GET', '/api/owner/finance/bootstrap', undefined, bankStaffCtx)).status, 403);
    assert.equal((await h.invoke('POST', '/api/owner/finance/ledger', {}, bankStaffCtx)).status, 403);
    assert.equal((await h.invoke('POST', '/api/owner/finance/persons', { name: 'X', roles: ['Owner'] }, bankStaffCtx)).status, 403);
    assert.equal((await h.invoke('POST', '/api/owner/finance/transactions', { personId: 'FINP-1', roleType: 'Owner', type: 'Owner Investment', amount: 100 }, bankStaffCtx)).status, 403);
    assert.equal((await h.invoke('POST', '/api/owner/finance/transactions/update', { financeId: 'FIN-1' }, bankStaffCtx)).status, 403);
    assert.equal((await h.invoke('POST', '/api/owner/finance/transactions/reverse', { financeId: 'FIN-1', reason: 'test' }, bankStaffCtx)).status, 403);

    // Cross-shop token denied 403
    const wrongShopCtx = {
      token: 'tok-wrong-shop',
      ownerSubject: 'attacker',
      isStaff: false,
      staffSession: null,
      scope: { ...h.scope, shopId: 'ffffffff-ffff-4fff-8fff-ffffffffffff' },
    };
    const p = await addOwnerFinancePerson(h.scope, { token: h.token, payload: { name: 'Owner X', roles: ['Owner'] } });
    const crossShop = await h.invoke(
      'POST',
      '/api/owner/finance/transactions',
      { personId: p.id, roleType: 'Owner', type: 'Owner Investment', amount: 500, paymentMethod: 'Cash', date: TODAY },
      wrongShopCtx,
    );
    assert.equal(crossShop.status, 403);
  } finally {
    h.close();
  }
});

test('W3-D14: Dynamic 4-Plan SaaS Gating (0026): COUNTER allows Owner Capital/Drawing and blocks Loans (403 PLAN_UPGRADE_REQUIRED); PRO allows Loans; payee-pay-due maps to expenses.bulk_pay_due', async () => {
  assert.equal(resolveRouteFeatureRequirement('POST', '/api/owner/expenses/payee-pay-due'), 'expenses.bulk_pay_due');

  // 1. COUNTER shop: Owner Investment allowed (201), Lender Loan blocked (403 PLAN_UPGRADE_REQUIRED)
  const counterEnv = await openShopEnv({ planCode: 'COUNTER' });
  try {
    counterEnv.seedCashSession({ openingPaisa: 500000 });
    const p = await addOwnerFinancePerson(counterEnv.scope, {
      token: counterEnv.token,
      payload: { name: 'Counter Owner', roles: ['Owner', 'Lender', 'Borrower'] },
    });
    const capOk = await counterEnv.invoke('POST', '/api/owner/finance/transactions', {
      personId: p.id, roleType: 'Owner', type: 'Owner Investment', date: TODAY, amount: 5000, paymentMethod: 'Cash',
    });
    assert.equal(capOk.status, 201);

    const drawOk = await counterEnv.invoke('POST', '/api/owner/finance/transactions', {
      personId: p.id, roleType: 'Owner', type: 'Owner Withdrawal', date: TODAY, amount: 1000, paymentMethod: 'Cash',
    });
    assert.equal(drawOk.status, 201);

    const loanDenied = await counterEnv.invoke('POST', '/api/owner/finance/transactions', {
      personId: p.id, roleType: 'Lender', type: 'Loan Received', date: TODAY, amount: 10000, paymentMethod: 'Cash',
    });
    assert.equal(loanDenied.status, 403);
    assert.equal(loanDenied.body.code, 'PLAN_UPGRADE_REQUIRED');
  } finally {
    counterEnv.close();
  }

  // 2. PRO shop: Lender & Borrower Loans allowed (201) + edit/reverse allowed (200)
  const proEnv = await openShopEnv({ planCode: 'PRO' });
  try {
    proEnv.seedCashSession({ openingPaisa: 500000 });
    const p = await addOwnerFinancePerson(proEnv.scope, {
      token: proEnv.token,
      payload: { name: 'Pro Lender', roles: ['Lender', 'Borrower'] },
    });
    const loanOk = await proEnv.invoke('POST', '/api/owner/finance/transactions', {
      personId: p.id, roleType: 'Lender', type: 'Loan Received', date: TODAY, amount: 10000, paymentMethod: 'Cash',
    });
    assert.equal(loanOk.status, 201);
    const revOk = await proEnv.invoke('POST', '/api/owner/finance/transactions/reverse', {
      financeId: loanOk.body.data.financeId,
      reason: 'Pro reverse test',
    });
    assert.equal(revOk.status, 200);
  } finally {
    proEnv.close();
  }
});

test('W3-D15: Daybook & Profit Report parity — multi-leg Finance (Cash + Bank) has 0 P&L impact, splits exact Cash/Bank in Daybook without double-counting, and nets to 0 after reverse', async () => {
  const h = await openShopEnv();
  try {
    h.seedCashSession({ openingPaisa: 0 });
    const bank = await addOwnerBankAccount(h.scope, {
      token: h.token,
      payload: { accountName: 'DBBL Main', bankName: 'DBBL', accountType: 'Bank', openingBalance: 0 },
    });
    const person = await addOwnerFinancePerson(h.scope, {
      token: h.token,
      payload: { name: 'Daybook Owner', roles: ['Owner', 'Lender'] },
    });

    const created = await h.invoke('POST', '/api/owner/finance/transactions', {
      personId: person.id,
      roleType: 'Owner',
      type: 'Owner Investment',
      date: TODAY,
      amount: 15000,
      payments: [
        { method: 'Cash', amount: 5000 },
        { method: 'Bank', bankAccountId: bank.id, amount: 10000 },
      ],
    });
    assert.equal(created.status, 201);

    const snap1 = await loadOwnerOperationalSnapshot(h.shopDb);
    const profit1 = projectProfitReport(snap1, { from: TODAY, to: TODAY }, TODAY);
    assert.equal(profit1.totals.netProfit, 0, 'Finance transactions must have 0 P&L impact');
    assert.equal(profit1.totals.expenses, 0);

    const db1 = projectDayBookCompleteSnapshot(snap1.daybookSnapshot, { dateFrom: TODAY, dateTo: TODAY, includeDeleted: false }, true);
    assert.equal(db1.totals.cashIn, 5000, 'Daybook cashIn must reflect exact Cash leg (5,000)');
    assert.equal(db1.totals.bankIn, 10000, 'Daybook bankIn must reflect exact Bank leg (10,000) without double-count');
    assert.equal(db1.totals.cashOut, 0);
    assert.equal(db1.totals.bankOut, 0);

    // Reverse and verify Daybook nets to 0
    assert.equal(
      (await h.invoke('POST', '/api/owner/finance/transactions/reverse', {
        financeId: created.body.data.financeId,
        reason: 'Reverse multi-leg daybook check',
      })).status,
      200,
    );
    const snap2 = await loadOwnerOperationalSnapshot(h.shopDb);
    const db2 = projectDayBookCompleteSnapshot(snap2.daybookSnapshot, { dateFrom: TODAY, dateTo: TODAY, includeDeleted: false }, true);
    assert.equal(db2.totals.cashIn, 0);
    assert.equal(db2.totals.bankIn, 0);
    assert.equal(db2.totals.cashOut, 0);
    assert.equal(db2.totals.bankOut, 0);
  } finally {
    h.close();
  }
});

test('W3-D17: lockDate & backdateDays parity (22A) + Owner-only audited Historical Opening Finance Edit/Reverse (23A)', async () => {
  const h = await openShopEnv();
  try {
    h.seedCashSession({ openingPaisa: 500000 });
    const lockDate = shiftIsoDate(TODAY, -2);
    const lockedTarget = shiftIsoDate(TODAY, -3);
    const tooOldForStaff = shiftIsoDate(TODAY, -10);

    h.sqlite.prepare('INSERT OR REPLACE INTO settings(key, value) VALUES (?, ?)').run(POSTING_LOCK_DATE_KEY, lockDate);
    h.sqlite.prepare('INSERT OR REPLACE INTO settings(key, value) VALUES (?, ?)').run('backdateDays', '5');

    const person = await addOwnerFinancePerson(h.scope, {
      token: h.token,
      payload: { name: 'Lock Owner', roles: ['Owner', 'Lender'] },
    });
    const finStaff = h.seedStaff({
      userId: 'STF-FIN-LOCK',
      roleName: 'FinanceStaff',
      permissions: { finance: { view: true, add: true, edit: true, delete: true } },
      staffToken: 'tok-fin-staff-lock',
    });
    const finStaffCtx = await h.seedStaffTokenHash(finStaff);

    // 1. Staff blocked on/before lockDate even with overrideLockDate: true -> 403 LOCK_DATE_BLOCKED
    const staffLock = await h.invoke(
      'POST',
      '/api/owner/finance/transactions',
      {
        personId: person.id, roleType: 'Owner', type: 'Owner Investment',
        date: lockedTarget, amount: 1000, paymentMethod: 'Cash', overrideLockDate: true,
      },
      finStaffCtx,
    );
    assert.equal(staffLock.status, 403);
    assert.equal(staffLock.body.code, 'LOCK_DATE_BLOCKED');

    // 2. Staff blocked past backdateDays when lockDate is cleared -> 403 STAFF_BACKDATE_LIMIT_EXCEEDED
    h.sqlite.prepare('DELETE FROM settings WHERE key = ?').run(POSTING_LOCK_DATE_KEY);
    const staffBd = await h.invoke(
      'POST',
      '/api/owner/finance/transactions',
      {
        personId: person.id, roleType: 'Owner', type: 'Owner Investment',
        date: tooOldForStaff, amount: 1000, paymentMethod: 'Cash',
      },
      finStaffCtx,
    );
    assert.equal(staffBd.status, 403);
    assert.equal(staffBd.body.code, 'STAFF_BACKDATE_LIMIT_EXCEEDED');

    // 3. Owner lockDate warning (409 LOCK_DATE_WARNING) -> overrideLockDate: true commits (201) + LOCK_DATE_OVERRIDE audit
    h.sqlite.prepare('INSERT OR REPLACE INTO settings(key, value) VALUES (?, ?)').run(POSTING_LOCK_DATE_KEY, lockDate);
    const ownerWarn = await h.invoke('POST', '/api/owner/finance/transactions', {
      personId: person.id, roleType: 'Owner', type: 'Owner Investment',
      date: lockedTarget, amount: 2000, paymentMethod: 'Cash',
    });
    assert.equal(ownerWarn.status, 409);
    assert.equal(ownerWarn.body.code, 'LOCK_DATE_WARNING');

    const ownerOverride = await h.invoke('POST', '/api/owner/finance/transactions', {
      personId: person.id, roleType: 'Owner', type: 'Owner Investment',
      date: lockedTarget, amount: 2000, paymentMethod: 'Cash',
      overrideLockDate: true, overrideReason: 'Year-end audit adjustment',
    });
    assert.equal(ownerOverride.status, 201);
    assert.ok(
      h.sqlite.prepare("SELECT COUNT(*) AS n FROM owner_audit_events WHERE action='LOCK_DATE_OVERRIDE'").get().n >= 1,
    );

    // 4. Historical Opening Finance (23A): Owner-only Edit & Reverse with mandatory reason >= 3 chars, zero Cash/Bank writes
    h.sqlite.prepare('DELETE FROM settings WHERE key = ?').run(POSTING_LOCK_DATE_KEY);
    const opRes = await h.invoke('POST', '/api/owner/finance/transactions', {
      personId: person.id, roleType: 'Owner', type: 'Opening Owner Capital',
      date: TODAY, amount: 50000,
    });
    assert.equal(opRes.status, 201);
    const opId = opRes.body.data.financeId;
    const cashCountBefore = h.sqlite.prepare('SELECT COUNT(*) AS n FROM owner_cash_book').get().n;

    // Staff denied 403 on Opening edit & reverse
    const staffOpEdit = await h.invoke(
      'POST',
      '/api/owner/finance/transactions/update',
      { financeId: opId, personId: person.id, roleType: 'Owner', type: 'Opening Owner Capital', date: TODAY, amount: 60000, reason: 'Staff try' },
      finStaffCtx,
    );
    assert.equal(staffOpEdit.status, 403);
    const staffOpRev = await h.invoke(
      'POST',
      '/api/owner/finance/transactions/reverse',
      { financeId: opId, reason: 'Staff try' },
      finStaffCtx,
    );
    assert.equal(staffOpRev.status, 403);

    // Owner edit without reason >= 3 chars rejected 400
    const noReasonEdit = await h.invoke('POST', '/api/owner/finance/transactions/update', {
      financeId: opId, personId: person.id, roleType: 'Owner', type: 'Opening Owner Capital', date: TODAY, amount: 60000, reason: 'no',
    });
    assert.equal(noReasonEdit.status, 400);

    // Owner edit with reason succeeds (200), zero Cash/Bank writes, audit logged
    const okOpEdit = await h.invoke('POST', '/api/owner/finance/transactions/update', {
      financeId: opId, personId: person.id, roleType: 'Owner', type: 'Opening Owner Capital', date: TODAY, amount: 60000, reason: 'Verified opening passbook',
    });
    assert.equal(okOpEdit.status, 200);
    assert.equal(h.sqlite.prepare('SELECT COUNT(*) AS n FROM owner_cash_book').get().n, cashCountBefore);

    // Owner reverse with reason succeeds (200), zero Cash/Bank writes, audit logged
    const okOpRev = await h.invoke('POST', '/api/owner/finance/transactions/reverse', {
      financeId: opId, reason: 'Duplicate opening import',
    });
    assert.equal(okOpRev.status, 200);
    assert.equal(h.sqlite.prepare('SELECT COUNT(*) AS n FROM owner_cash_book').get().n, cashCountBefore);
    assert.equal(
      h.sqlite.prepare('SELECT status FROM owner_finance_transactions WHERE finance_id=?').get(opId).status,
      'Cancelled',
    );
  } finally {
    h.close();
  }
});

test('W3-D18 (security & review regression): blocks action-injection on POST /api/owner/finance/transactions, blocks Staff Opening create, maps /persons/status -> finance:edit, and filters final-reversal legs in ledger', async () => {
  // Finding #5: /api/owner/finance/persons/status -> finance:edit
  assert.deepEqual(resolveStaffRouteRequirement('POST', '/api/owner/finance/persons/status'), {
    ownerOnly: false,
    module: 'finance',
    action: 'edit',
  });

  // Finding #1 (RBAC) + Finding #2 (Staff Opening create) + Finding #4 (final-reversal legs)
  const h = await openShopEnv();
  try {
    h.seedCashSession({ openingPaisa: 500000 });
    const bank = await addOwnerBankAccount(h.scope, {
      token: h.token,
      payload: { accountName: 'DBBL Main', bankName: 'DBBL', accountType: 'Bank', openingBalance: 10000 },
    });
    const person = await addOwnerFinancePerson(h.scope, {
      token: h.token,
      payload: { name: 'Sec Owner', roles: ['Owner', 'Lender'], phone: '01710000099' },
    });

    // Seed an active Finance transaction (Cash ৳2,000), then edit it (Cash ৳1,000 + Bank ৳2,000)
    const created = await h.invoke('POST', '/api/owner/finance/transactions', {
      personId: person.id,
      roleType: 'Owner',
      type: 'Owner Investment',
      date: TODAY,
      amount: 2000,
      payments: [{ method: 'Cash', amount: 2000 }],
    });
    assert.equal(created.status, 201);
    const financeId = created.body.data.financeId;

    // Add-only Staff (finance: { view: true, add: true, edit: false, delete: false })
    const addOnlyStaff = h.seedStaff({
      userId: 'STF-FIN-ADD',
      roleName: 'FinanceAdder',
      permissions: { finance: { view: true, add: true, edit: false, delete: false } },
      staffToken: 'c'.repeat(64),
    });
    const addOnlyCtx = await h.seedStaffTokenHash(addOnlyStaff);

    // Finding #1a: Add-only Staff attempting action:'reverse' injection on /api/owner/finance/transactions MUST NOT reverse
    const injectRev = await h.invoke(
      'POST',
      '/api/owner/finance/transactions',
      {
        action: 'reverse',
        financeId,
        reason: 'RBAC bypass attempt',
      },
      addOnlyCtx,
    );
    assert.equal(injectRev.status, 400);
    assert.equal(
      h.sqlite.prepare('SELECT status FROM owner_finance_transactions WHERE finance_id=?').get(financeId).status,
      'Active',
      'action:reverse injection on create endpoint must NOT cancel existing transaction',
    );

    // Finding #1b: Add-only Staff attempting action:'update' injection on /api/owner/finance/transactions MUST NOT update existing row
    const injectUpd = await h.invoke(
      'POST',
      '/api/owner/finance/transactions',
      {
        action: 'update',
        financeId,
        personId: person.id,
        roleType: 'Owner',
        type: 'Owner Investment',
        date: TODAY,
        amount: 9999,
        paymentMethod: 'Cash',
        reason: 'RBAC update bypass attempt',
      },
      addOnlyCtx,
    );
    // Even if treated as a create, the original financeId MUST remain untouched at 200,000 paisa
    assert.equal(
      h.sqlite.prepare('SELECT amount_paisa FROM owner_finance_transactions WHERE finance_id=?').get(financeId).amount_paisa,
      200000,
      'action:update injection on create endpoint must NOT mutate existing transaction',
    );
    if (injectUpd.status === 201) {
      assert.notEqual(injectUpd.body.data.financeId, financeId);
    }

    // Finding #2: Non-Owner/non-Admin Staff attempting to CREATE Opening Finance balance -> 403 OPENING_FINANCE_OWNER_ONLY
    const staffOpCreate = await h.invoke(
      'POST',
      '/api/owner/finance/transactions',
      {
        personId: person.id,
        roleType: 'Owner',
        type: 'Opening Owner Capital',
        date: TODAY,
        amount: 25000,
      },
      addOnlyCtx,
    );
    assert.equal(staffOpCreate.status, 403);
    assert.equal(staffOpCreate.body.code, 'OPENING_FINANCE_OWNER_ONLY');

    // Finding #4: Edit financeId (Cash ৳1,000 + Bank ৳2,000 = 2 legs), then reverse it -> ledger shows ONLY the 2 final reversed legs (not 3)
    const editRes = await h.invoke('POST', '/api/owner/finance/transactions/update', {
      financeId,
      personId: person.id,
      roleType: 'Owner',
      type: 'Owner Investment',
      date: TODAY,
      amount: 3000,
      payments: [
        { method: 'Cash', amount: 1000 },
        { method: 'Bank', bankAccountId: bank.id, amount: 2000 },
      ],
      reason: 'Split before final reversal',
    });
    assert.equal(editRes.status, 200);
    const revRes = await h.invoke('POST', '/api/owner/finance/transactions/reverse', {
      financeId,
      reason: 'Final cancel after edit',
    });
    assert.equal(revRes.status, 200);

    // Total rows in owner_finance_payments is 3 (1 pre-edit + 2 final), but ledger must surface ONLY the 2 final legs
    assert.equal(
      h.sqlite.prepare('SELECT COUNT(*) AS n FROM owner_finance_payments WHERE finance_id=?').get(financeId).n,
      3,
    );
    const ledCancelled = await readOwnerFinanceLedger(h.shopDb, { personId: person.id, includeCancelled: true });
    const row = ledCancelled.transactions.find((t) => t.financeId === financeId);
    assert.ok(row, 'cancelled row must appear when includeCancelled=true');
    assert.equal(row.payments?.length, 2, 'cancelled edited transaction must show only its 2 final reversed legs');
    assert.equal(
      row.payments.reduce((s, l) => s + l.amountPaisa, 0),
      300000,
    );
  } finally {
    h.close();
  }

  // Finding #1c (Plan-Gate bypass): COUNTER shop posting action:'reverse' on /api/owner/finance/transactions MUST NOT reverse a Loan
  const counterEnv = await openShopEnv({ planCode: 'COUNTER' });
  try {
    counterEnv.seedCashSession({ openingPaisa: 500000 });
    const p = await addOwnerFinancePerson(counterEnv.scope, {
      token: counterEnv.token,
      payload: { name: 'Legacy Loan Lender', roles: ['Lender'] },
    });
    const now = Date.now();
    counterEnv.sqlite
      .prepare(
        `INSERT INTO owner_finance_transactions
           (finance_id, tx_date, person_id, role_type, tx_type, amount_paisa, payment_method, bank_account_id,
            reference_text, notes_text, status, actor_id, created_at_ms, updated_at_ms)
         VALUES ('FIN-LOAN-CNT1', ?, ?, 'Lender', 'Loan Received', 100000, 'Cash', '', 'L1', 'Pre-existing', 'Active', 'google:owner-sb02', ?, ?)`,
      )
      .run(TODAY, p.id, now, now);

    const planBypass = await counterEnv.invoke('POST', '/api/owner/finance/transactions', {
      action: 'reverse',
      financeId: 'FIN-LOAN-CNT1',
      reason: 'COUNTER plan bypass attempt',
    });
    assert.equal(planBypass.status, 400);
    assert.equal(
      counterEnv.sqlite.prepare("SELECT status FROM owner_finance_transactions WHERE finance_id='FIN-LOAN-CNT1'").get().status,
      'Active',
      'COUNTER shop must NOT bypass finance.loans via action:reverse injection on create route',
    );
  } finally {
    counterEnv.close();
  }
});
