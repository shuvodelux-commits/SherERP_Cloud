/**
 * Wave 2 · Stage A · Lane 1 (`W2-D01`..`W2-D14`):
 * Real-SQLite / D1 + Hono HTTP integration tests for:
 * - Multi-leg & multi-line unified EXP- vouchers, optional Payee, Due Expense (0045),
 *   Pay Due / Pay Due Void, Staff backdateDays, Cash Overdraft, and cascading Delete Engine reversal
 * - Multi-leg Sales Returns (Due-First + Direct Full Refund, Edit + Delete) & Purchase Returns
 * - Mounted POST /api/owner/party-rules/supplier-advance-refund (explicit Staff RBAC)
 * - Multi-leg POST /api/owner/customers/refund-advance
 * - POST /api/owner/parties 409 PARTY_DUPLICATE_PHONE_EXISTS + confirmAttachToPartyId
 * - Multi-tenant SQL isolation, Profit/Balance Sheet accrual parity, ADR-007 Payee Payable,
 *   and Migration 0045 idempotency in shop-pool-bootstrap.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { openRealOwnerShopDb, createRealD1Adapter } from '../fixtures/m03-owner-real-sqlite-harness.mjs';
import { hashOpaqueSessionToken } from '../../src/auth/session-token.ts';
import {
  addOwnerBankAccount,
  setOwnerBankAccountStatus,
} from '../../src/db/m03-owner-bank-cash.ts';
import {
  addOwnerExpense,
  readOwnerExpenseDetail,
  updateOwnerExpense,
} from '../../src/db/m03-owner-expense-finance.ts';
import { deleteOwnerRecord } from '../../src/db/m03-owner-delete-engine.ts';
import {
  postOwnerFullPurchaseV2,
  postOwnerFullSaleV2,
} from '../../src/db/m03-owner-full-transactions-v2.ts';
import {
  completeOwnerPurchaseReturn,
  completeOwnerReturnBatch,
  deleteOwnerPurchaseReturn,
  deleteOwnerSalesReturn,
  updateOwnerSalesReturn,
} from '../../src/db/m03-owner-returns-edits.ts';
import {
  postOwnerCustomerSplitPayment,
  postOwnerSupplierSplitPayment,
} from '../../src/db/m08-party-ledger-rules-engine.ts';
import { createOwnerParty } from '../../src/db/m03-owner-parties-write.ts';
import {
  readOwnerPartyDetail,
  readOwnerPartyRoleLedger,
} from '../../src/db/m03-owner-parties-read.ts';
import { loadOwnerOperationalSnapshot } from '../../src/db/m03-owner-analytics-snapshot.ts';
import { projectProfitReport } from '../../src/modules/profit-report-read.ts';
import { projectBalanceSheetReport } from '../../src/modules/balance-sheet-report-read.ts';
import { registerOwnerExpenseFinanceRoutes } from '../../src/modules/m08-owner-expense-finance-routes.ts';
import { registerOwnerReturnsEditsRoutes } from '../../src/modules/m07-owner-returns-edits-routes.ts';
import { registerOwnerPartiesRoutes } from '../../src/modules/m03-owner-parties-routes.ts';
import { registerOwnerPartyCounterRoutes } from '../../src/modules/m08-owner-party-counter-routes.ts';
import { dhakaTodayIso } from '../../src/db/m03-owner-dhaka-date.ts';
import { loadShopBootstrapSql } from '../../scripts/build-admin-control-deploy.mjs';
import {
  bootstrapPoolShopDatabase,
  splitSqlStatements,
} from '../../src/provisioning/shop-pool-bootstrap.ts';

const REPO = process.cwd();
const EXTRA_MIGRATIONS = [
  'staging-migrations/shop-owner-write/0030_owner_staff_auth_sessions.sql',
  'staging-migrations/shop-owner-write/0031_owner_warranty_and_serials.sql',
  'staging-migrations/shop-owner-write/0032_owner_import_and_purchase_drafts.sql',
  'staging-migrations/shop-owner-write/0033_owner_audit_recycle_and_alerts.sql',
  'staging-migrations/shop-owner-write/0034_owner_full_transactions_v2.sql',
  'staging-migrations/shop-owner-write/0035_owner_quotations_and_cheques.sql',
  'staging-migrations/shop-owner-write/0038_owner_v2_stock_lots.sql',
  'staging-migrations/shop-owner-write/0039_owner_v2_lot_pricing_and_draws.sql',
  'staging-migrations/shop-owner-write/0040_owner_sales_delivery_and_return_extensions.sql',
  'staging-migrations/shop-owner-write/0042_owner_purchase_landed_costs.sql',
  'staging-migrations/shop-owner-write/0044_owner_cash_bank_transfers_and_cash_overdraft.sql',
  'staging-migrations/shop-owner-write/0045_owner_expense_vouchers_due_and_payments.sql',
];

function execSql(sqlite, sqlText) {
  for (const chunk of sqlText.split(/--\s*next statement\b/i)) {
    const stmt = chunk.trim();
    if (stmt) sqlite.exec(stmt);
  }
}

async function openWave2Shop({ openSession = true, openingCashPaisa = 500_000 } = {}) {
  const shop = await openRealOwnerShopDb({ includeExpenseCategories: true });
  for (const rel of EXTRA_MIGRATIONS) {
    execSql(shop.sqlite, readFileSync(join(REPO, rel), 'utf8'));
  }
  shop.sqlite.exec(`INSERT OR REPLACE INTO settings(key, value) VALUES ('Require Cash Session', 'true')`);
  shop.sqlite.exec(`INSERT OR REPLACE INTO settings(key, value) VALUES ('Enable Purchase Extra Costs', 'true')`);
  shop.seedProduct({ productId: 'PRD-000001', name: 'Cement Bag', unit: 'Bag' });
  shop.sqlite.prepare("UPDATE products SET purchase_price_text = '400.00', selling_price_text = '500.00' WHERE product_id = 'PRD-000001'").run();

  const supplierId = shop.seedSupplier({ name: 'Bashundhara Supply' });
  const customerId = shop.seedCustomer({ name: 'Karim Builders', phone: '01711000999' });

  const sessSeq = shop.sqlite.prepare(`
    INSERT INTO owner_mvp_cash_sessions(operation_id, actor_id, status, opening_paisa, carried_opening_paisa, started_at_ms)
    VALUES (?, 'google:owner-test', 'Open', 0, ?, ?)
    RETURNING sequence
  `).get(crypto.randomUUID(), openingCashPaisa, Date.now() - (openSession ? 0 : 86_400_000)).sequence;

  if (!openSession) {
    shop.sqlite.prepare(`
      UPDATE owner_mvp_cash_sessions
      SET status='Closed', expected_paisa=?, counted_paisa=?, variance_paisa=0,
          close_intent_hash=?, close_actor_id='google:owner-test',
          closed_operation_id=?, closed_at_ms=?, close_notes='Closed day'
      WHERE sequence=?
    `).run(openingCashPaisa, openingCashPaisa, '0'.repeat(64), crypto.randomUUID(), Date.now() - 3_600_000, sessSeq);
  }

  const dbbl = await addOwnerBankAccount(shop.scope, {
    token: shop.token,
    payload: { accountName: 'DBBL Main', bankName: 'DBBL', accountType: 'Bank', openingBalance: 20000 },
  });
  const bkash = await addOwnerBankAccount(shop.scope, {
    token: shop.token,
    payload: { accountName: 'bKash Merchant', bankName: 'bKash', accountType: 'MFS', openingBalance: 10000 },
  });
  assert.equal(dbbl.status, 'created');
  assert.equal(bkash.status, 'created');

  shop.supplierId = supplierId;
  shop.customerId = customerId;
  shop.dbblId = dbbl.id;
  shop.bkashId = bkash.id;
  shop.sessSeq = sessSeq;
  return shop;
}

async function seedStaffSession(shop, { userId = 'USR-STAFF-01', roleName = 'Cashier', permissions = {} } = {}) {
  const staffToken = (crypto.randomUUID() + crypto.randomUUID()).replace(/-/g, '');
  const tokenHash = await hashOpaqueSessionToken(staffToken);
  const now = Date.now();
  const mobile = '017' + String(Math.floor(10000000 + Math.random() * 89999999));
  shop.sqlite.prepare(`
    INSERT OR REPLACE INTO owner_staff_roles(role_id, role_name, permissions_json, status, created_at_ms)
    VALUES (?, ?, ?, 'Active', ?)
  `).run('ROL-' + roleName.toUpperCase().slice(0, 20), roleName, JSON.stringify(permissions), now);
  shop.sqlite.prepare(`
    INSERT OR REPLACE INTO owner_staff_users(user_id, full_name, mobile, role_name, password_hash, status, auth_version, created_at_ms, updated_at_ms)
    VALUES (?, 'Test Staff', ?, ?, 'pbkdf2$100000$0123456789abcdef0123456789abcdef$0123456789abcdef', 'Active', 1, ?, ?)
  `).run(userId, mobile, roleName, now, now);
  shop.sqlite.prepare(`
    INSERT INTO owner_staff_sessions(token_hash, shop_id, user_id, user_auth_version, role_name, created_at_ms, last_activity_at_ms, expires_at_ms)
    VALUES (?, ?, ?, 1, ?, ?, ?, ?)
  `).run(tokenHash, shop.scope.shopId, userId, roleName, now, now, now + 3_600_000);

  return {
    scope: { ...shop.scope, isStaff: true },
    token: staffToken,
    ownerSubject: userId,
    isStaff: true,
    staffSession: {
      authenticated: true,
      userId,
      role: roleName,
      permissions,
      userOverrides: {},
    },
  };
}

function buildTestApp(getCtx) {
  const app = new Hono();
  const deps = {
    protectLogin: async (_c, next) => next(),
    limitBody: async (_c, next) => next(),
    currentOwnerContext: async () => getCtx(),
  };
  registerOwnerExpenseFinanceRoutes(app, deps);
  registerOwnerReturnsEditsRoutes(app, deps);
  registerOwnerPartiesRoutes(app, deps);
  registerOwnerPartyCounterRoutes(app, deps);
  return app;
}

const ALL_FLAGS_ENV = {
  OWNER_EXPENSE_FINANCE_ENABLED: 'true',
  OWNER_RETURNS_EDITS_ENABLED: 'true',
  OWNER_PARTIES_ENABLED: 'true',
  OWNER_CLEAN_PRODUCTS_ENABLED: 'true',
  OWNER_PARTY_COUNTER_ENABLED: 'true',
  OWNER_WRITE_GRANTS_ENABLED: 'true',
};

function bankBal(sqlite, id) {
  return sqlite.prepare('SELECT current_balance_paisa FROM owner_bank_accounts WHERE account_id=?').get(id).current_balance_paisa;
}

function openCashNetPaisa(sqlite) {
  const s = sqlite.prepare("SELECT sequence, opening_paisa, carried_opening_paisa FROM owner_mvp_cash_sessions WHERE status='Open' ORDER BY sequence DESC LIMIT 1").get();
  if (!s) return 0;
  const u = sqlite.prepare('SELECT COALESCE(SUM(credit_paisa - debit_paisa), 0) AS n FROM owner_cash_book WHERE cash_sequence=?').get(s.sequence).n;
  return s.opening_paisa + s.carried_opening_paisa + u;
}

function daysAgoIso(days) {
  return new Date(Date.now() + 21_600_000 - days * 86_400_000).toISOString().slice(0, 10);
}

test('W2-D01: Multi-leg & multi-line unified EXP- voucher (Cash + Bank + MFS, optional Payee, per-line override) posts atomically with operationId replay', async () => {
  const shop = await openWave2Shop({ openingCashPaisa: 500_000 });
  try {
    let ctx = { scope: shop.scope, token: shop.token, ownerSubject: shop.ownerSubject, isStaff: false };
    const app = buildTestApp(() => ctx);
    const opId = 'w2-d01-' + crypto.randomUUID().slice(0, 12);

    const payload = {
      operationId: opId,
      date: dhakaTodayIso(),
      items: [
        { categoryName: 'Tea & Snacks', amount: 1200, notes: 'Staff snacks' },
        {
          categoryName: 'Transport',
          payeeName: 'Rickshaw Van',
          amount: 1800,
          payments: [{ method: 'bKash', bankAccountId: shop.bkashId, amount: 1800 }],
        },
        { categoryName: 'Utilities', amount: 2000, notes: 'Internet bill' },
      ],
      payments: [
        { method: 'Cash', amount: 1000 },
        { method: 'Bank', bankAccountId: shop.dbblId, amount: 2200 },
      ],
    };

    const r1 = await app.request('https://erp.test/api/owner/expenses', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }, ALL_FLAGS_ENV);
    assert.equal(r1.status, 201);
    const j1 = await r1.json();
    assert.equal(j1.success, true);
    const expId = j1.data.expenseId;
    assert.ok(expId.startsWith('EXP-'));

    // Exact integer paisa posted across Cash, DBBL, bKash
    assert.equal(openCashNetPaisa(shop.sqlite), 500_000 - 100_000);
    assert.equal(bankBal(shop.sqlite, shop.dbblId), 2_000_000 - 220_000);
    assert.equal(bankBal(shop.sqlite, shop.bkashId), 1_000_000 - 180_000);

    // owner_expenses.payment_method stays in ('Cash','Bank'), items & payments persisted
    const hdr = shop.sqlite.prepare('SELECT amount_paisa, paid_paisa, due_paisa, payment_method, operation_id FROM owner_expenses WHERE expense_id=?').get(expId);
    assert.equal(hdr.amount_paisa, 500_000);
    assert.equal(hdr.paid_paisa, 500_000);
    assert.equal(hdr.due_paisa, 0);
    assert.ok(['Cash', 'Bank'].includes(hdr.payment_method));
    assert.equal(hdr.operation_id, opId);

    const itemCount = shop.sqlite.prepare("SELECT COUNT(*) AS n FROM owner_expense_items WHERE expense_id=? AND status='Active'").get(expId).n;
    const payCount = shop.sqlite.prepare("SELECT COUNT(*) AS n FROM owner_expense_payments WHERE expense_id=? AND status='Active'").get(expId).n;
    assert.equal(itemCount, 3);
    assert.equal(payCount, 3);

    // Idempotent replay with same operationId -> 200 replayed, zero duplicate deductions
    const r2 = await app.request('https://erp.test/api/owner/expenses', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }, ALL_FLAGS_ENV);
    assert.equal(r2.status, 200);
    const j2 = await r2.json();
    assert.equal(j2.success, true);
    assert.equal(j2.data.expenseId, expId);
    assert.equal(openCashNetPaisa(shop.sqlite), 400_000);
    assert.equal(bankBal(shop.sqlite, shop.dbblId), 1_780_000);
    assert.equal(bankBal(shop.sqlite, shop.bkashId), 820_000);

    const detail = await readOwnerExpenseDetail(shop.shopDb, expId);
    assert.equal(detail.items.length, 3);
    assert.equal(detail.payments.length, 3);
    assert.equal(detail.due, 0);
  } finally {
    shop.sqlite.close();
  }
});

test('W2-D02: Multi-leg addOwnerExpense rejects missing/inactive BNK-, Staff SQL cash-overdraft & Staff backdateDays; Owner confirms overdraft', async () => {
  const shop = await openWave2Shop({ openingCashPaisa: 100_000 }); // ৳1,000 cash
  try {
    shop.sqlite.exec(`INSERT OR REPLACE INTO settings(key, value) VALUES ('backdateDays', '2')`);
    await setOwnerBankAccountStatus(shop.scope, { token: shop.token, bankAccountId: shop.bkashId, status: 'Inactive' });
    const staffCtx = await seedStaffSession(shop, {
      roleName: 'Cashier',
      permissions: { expenses: { view: true, add: true, edit: 'same' } },
    });
    let ctx = { scope: shop.scope, token: shop.token, ownerSubject: shop.ownerSubject, isStaff: false };
    const app = buildTestApp(() => ctx);

    // 1. Inactive BNK- leg -> 409 ACTIVE_BANK_ACCOUNT_REQUIRED, zero partial writes
    const rInactive = await app.request('https://erp.test/api/owner/expenses', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        categoryName: 'Rent',
        amount: 1500,
        payments: [
          { method: 'Cash', amount: 500 },
          { method: 'bKash', bankAccountId: shop.bkashId, amount: 1000 },
        ],
      }),
    }, ALL_FLAGS_ENV);
    assert.equal(rInactive.status, 409);
    const jInactive = await rInactive.json();
    assert.equal(jInactive.code, 'ACTIVE_BANK_ACCOUNT_REQUIRED');
    assert.equal(shop.sqlite.prepare('SELECT COUNT(*) AS n FROM owner_expenses').get().n, 0);
    assert.equal(openCashNetPaisa(shop.sqlite), 100_000);

    // 2. Missing BNK- on Bank leg -> 409 ACTIVE_BANK_ACCOUNT_REQUIRED
    const rMissing = await app.request('https://erp.test/api/owner/expenses', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        categoryName: 'Rent',
        amount: 1000,
        payments: [{ method: 'Bank', bankAccountId: '', amount: 1000 }],
      }),
    }, ALL_FLAGS_ENV);
    assert.equal(rMissing.status, 409);
    assert.equal((await rMissing.json()).code, 'ACTIVE_BANK_ACCOUNT_REQUIRED');

    // 3. Staff cash overdraft -> denied 403/409 INSUFFICIENT_CASH_DRAWER, zero writes
    ctx = staffCtx;
    const rStaffOd = await app.request('https://erp.test/api/owner/expenses', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        categoryName: 'Supplies',
        amount: 2500,
        payments: [
          { method: 'Cash', amount: 1500 }, // > 1000 drawer
          { method: 'Bank', bankAccountId: shop.dbblId, amount: 1000 },
        ],
      }),
    }, ALL_FLAGS_ENV);
    assert.ok([403, 409].includes(rStaffOd.status));
    const jStaffOd = await rStaffOd.json();
    assert.ok(['INSUFFICIENT_CASH_DRAWER', 'OWNER_CASH_INSUFFICIENT_DRAWER'].includes(jStaffOd.code));
    assert.equal(shop.sqlite.prepare('SELECT COUNT(*) AS n FROM owner_expenses').get().n, 0);
    assert.equal(bankBal(shop.sqlite, shop.dbblId), 2_000_000);

    // 4. Staff backdateDays violation -> 403 STAFF_BACKDATE_LIMIT_EXCEEDED
    const rBackdate = await app.request('https://erp.test/api/owner/expenses', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        date: daysAgoIso(5),
        categoryName: 'Tea',
        amount: 100,
        payments: [{ method: 'Cash', amount: 100 }],
      }),
    }, ALL_FLAGS_ENV);
    assert.equal(rBackdate.status, 403);
    assert.equal((await rBackdate.json()).code, 'STAFF_BACKDATE_LIMIT_EXCEEDED');

    // 5. Owner cash overdraft -> 409 CASH_OVERDRAFT_CONFIRM_REQUIRED first, then succeeds with confirmCashOverdraft: true
    ctx = { scope: shop.scope, token: shop.token, ownerSubject: shop.ownerSubject, isStaff: false };
    const rOwnerAsk = await app.request('https://erp.test/api/owner/expenses', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        categoryName: 'Emergency',
        amount: 1500,
        payments: [{ method: 'Cash', amount: 1500 }],
      }),
    }, ALL_FLAGS_ENV);
    assert.equal(rOwnerAsk.status, 409);
    assert.equal((await rOwnerAsk.json()).code, 'CASH_OVERDRAFT_CONFIRM_REQUIRED');

    const rOwnerOk = await app.request('https://erp.test/api/owner/expenses', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        categoryName: 'Emergency',
        amount: 1500,
        confirmCashOverdraft: true,
        payments: [{ method: 'Cash', amount: 1500 }],
      }),
    }, ALL_FLAGS_ENV);
    assert.equal(rOwnerOk.status, 201);
    assert.equal(openCashNetPaisa(shop.sqlite), -50_000);
    const odAud = shop.sqlite.prepare("SELECT COUNT(*) AS n FROM owner_audit_events WHERE action='CASH_DRAWER_OVERDRAFT_OVERRIDE'").get().n;
    assert.ok(odAud >= 1);
  } finally {
    shop.sqlite.close();
  }
});

test('W2-D03: Multi-leg updateOwnerExpense & deleteOwnerRecord(expense) reverse all legs to today Open session and audit HISTORICAL_INACTIVE_BANK_REVERSAL', async () => {
  const shop = await openWave2Shop({ openingCashPaisa: 500_000 });
  try {
    const exp = await addOwnerExpense(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      payload: {
        date: daysAgoIso(1),
        categoryName: 'Maintenance',
        amount: 5000,
        payments: [
          { method: 'Cash', amount: 2000 },
          { method: 'Bank', bankAccountId: shop.dbblId, amount: 1500 },
          { method: 'bKash', bankAccountId: shop.bkashId, amount: 1500 },
        ],
      },
    });
    assert.equal(exp.status, 'created');
    assert.equal(openCashNetPaisa(shop.sqlite), 300_000);
    assert.equal(bankBal(shop.sqlite, shop.dbblId), 1_850_000);
    assert.equal(bankBal(shop.sqlite, shop.bkashId), 850_000);

    // Close day 1 session & open day 2 session; deactivate bKash
    const closeMs = Date.now() + 500;
    shop.sqlite.prepare(`
      UPDATE owner_mvp_cash_sessions
      SET status='Closed', expected_paisa=300000, counted_paisa=300000, variance_paisa=0,
          close_intent_hash=?, close_actor_id='google:owner-test',
          closed_operation_id=?, closed_at_ms=?, close_notes='Closed day 1'
      WHERE sequence=?
    `).run('0'.repeat(64), crypto.randomUUID(), closeMs, shop.sessSeq);
    const day2Seq = shop.sqlite.prepare(`
      INSERT INTO owner_mvp_cash_sessions(operation_id, actor_id, status, opening_paisa, carried_opening_paisa, started_at_ms)
      VALUES (?, 'google:owner-test', 'Open', 0, 300000, ?)
      RETURNING sequence
    `).get(crypto.randomUUID(), closeMs + 1000).sequence;

    await setOwnerBankAccountStatus(shop.scope, { token: shop.token, bankAccountId: shop.bkashId, status: 'Inactive' });

    // Edit multi-leg expense: switch to Cash ৳1,000 + DBBL ৳3,000 (total ৳4,000) -> reverses bKash (inactive) + old DBBL + old Cash
    const upd = await updateOwnerExpense(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      expenseId: exp.expenseId,
      payload: {
        categoryName: 'Maintenance Edited',
        amount: 4000,
        payments: [
          { method: 'Cash', amount: 1000 },
          { method: 'Bank', bankAccountId: shop.dbblId, amount: 3000 },
        ],
      },
    });
    assert.equal(upd.status, 'updated');
    // Day 1 session untouched; Day 2 session got +2000 - 1000 = +1000 -> 400_000
    assert.equal(openCashNetPaisa(shop.sqlite), 400_000);
    const day1EntriesAfter = shop.sqlite.prepare("SELECT COUNT(*) AS n FROM owner_cash_book WHERE cash_sequence=?").get(shop.sessSeq).n;
    assert.equal(day1EntriesAfter, 1, 'Closed cash session must stay immutable');
    const day2Entries = shop.sqlite.prepare("SELECT COUNT(*) AS n FROM owner_cash_book WHERE cash_sequence=?").get(day2Seq).n;
    assert.ok(day2Entries >= 1);
    assert.equal(bankBal(shop.sqlite, shop.bkashId), 1_000_000, 'Inactive bKash restored to 0 drift');
    assert.equal(bankBal(shop.sqlite, shop.dbblId), 1_700_000, 'DBBL net -3000');
    const invAud = shop.sqlite.prepare("SELECT COUNT(*) AS n FROM owner_audit_events WHERE action='HISTORICAL_INACTIVE_BANK_REVERSAL' AND reference_id=?").get(exp.expenseId).n;
    assert.ok(invAud >= 1);

    // Delete multi-leg expense via Delete Engine -> reverses BOTH Cash ৳1,000 and DBBL ৳3,000
    const del = await deleteOwnerRecord(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      moduleKey: 'expense',
      recordId: exp.expenseId,
      reason: 'Wrong entry',
    });
    assert.equal(del.status, 'deleted');
    assert.equal(openCashNetPaisa(shop.sqlite), 500_000, 'Cash fully restored to 0 drift');
    assert.equal(bankBal(shop.sqlite, shop.dbblId), 2_000_000, 'DBBL fully restored to 0 drift');
    assert.equal(bankBal(shop.sqlite, shop.bkashId), 1_000_000, 'bKash fully restored to 0 drift');
  } finally {
    shop.sqlite.close();
  }
});

test('W2-D04: Multi-leg Sales Return cash refund (Due-First + Direct Full Refund) posts atomically and rejects missing/inactive BNK-', async () => {
  const shop = await openWave2Shop({ openingCashPaisa: 500_000 });
  try {
    // Seed stock + two V2 sales
    const pur = await postOwnerFullPurchaseV2(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      payload: {
        operationId: crypto.randomUUID(),
        supplierId: shop.supplierId,
        total: 4000,
        paid: 4000,
        payments: [{ method: 'Bank', bankAccountId: shop.dbblId, amount: 4000 }],
        items: [{ productId: 'PRD-000001', name: 'Cement Bag', qty: 10, unit: 'Bag', unitCost: 400, sellingPrice: 500 }],
      },
    });
    assert.equal(pur.status, 'created');

    // Sale 1: 4 bags = ৳2,000 (paid ৳1,400 Cash, due ৳600)
    const sale1 = await postOwnerFullSaleV2(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      payload: {
        operationId: crypto.randomUUID(),
        customerId: shop.customerId,
        customerName: 'Karim Builders',
        total: 2000,
        paid: 1400,
        payments: [{ method: 'Cash', amount: 1400 }],
        items: [{ productId: 'PRD-000001', name: 'Cement Bag', qty: 4, unit: 'Bag', rate: 500, lineTotal: 2000 }],
      },
    });
    assert.equal(sale1.status, 'created');

    // Reject inactive/missing BNK- on multi-leg Sales Return
    const badRet = await completeOwnerReturnBatch(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      payload: {
        operationId: crypto.randomUUID(),
        invoiceId: sale1.invoiceId,
        customerId: shop.customerId,
        settlementMode: 'due_first',
        items: [{ productId: 'PRD-000001', quantity: 2, unitPrice: 500 }], // ৳1,000 -> ৳600 due + ৳400 excess
        payments: [
          { method: 'Cash', amount: 150 },
          { method: 'Bank', bankAccountId: 'BNK-DOES-NOT-EXIST', amount: 250 },
        ],
      },
    });
    assert.equal(badRet.status, 'conflict');
    assert.equal(badRet.code, 'ACTIVE_BANK_ACCOUNT_REQUIRED');

    // Mode A: Due-First multi-leg return (৳1,000 total -> ৳600 due reduction + ৳150 Cash + ৳250 bKash)
    const cashBefore = openCashNetPaisa(shop.sqlite);
    const bkashBefore = bankBal(shop.sqlite, shop.bkashId);
    const retDueFirst = await completeOwnerReturnBatch(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      payload: {
        operationId: crypto.randomUUID(),
        invoiceId: sale1.invoiceId,
        customerId: shop.customerId,
        settlementMode: 'due_first',
        items: [{ productId: 'PRD-000001', quantity: 2, unitPrice: 500 }],
        payments: [
          { method: 'Cash', amount: 150 },
          { method: 'bKash', bankAccountId: shop.bkashId, amount: 250 },
        ],
      },
    });
    assert.equal(retDueFirst.status, 'created');
    assert.equal(retDueFirst.dueReduced, 600);
    assert.equal(retDueFirst.excessRefund, 400);
    assert.equal(openCashNetPaisa(shop.sqlite), cashBefore - 15_000);
    assert.equal(bankBal(shop.sqlite, shop.bkashId), bkashBefore - 25_000);

    // Mode B: Direct full multi-leg refund on remaining 2 bags (৳1,000 -> ৳300 Cash + ৳400 DBBL + ৳300 bKash)
    const dbblBefore2 = bankBal(shop.sqlite, shop.dbblId);
    const bkashBefore2 = bankBal(shop.sqlite, shop.bkashId);
    const cashBefore2 = openCashNetPaisa(shop.sqlite);
    const retFull = await completeOwnerReturnBatch(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      payload: {
        operationId: crypto.randomUUID(),
        invoiceId: sale1.invoiceId,
        customerId: shop.customerId,
        settlementMode: 'standard',
        items: [{ productId: 'PRD-000001', quantity: 2, unitPrice: 500 }],
        payments: [
          { method: 'Cash', amount: 300 },
          { method: 'Bank', bankAccountId: shop.dbblId, amount: 400 },
          { method: 'bKash', bankAccountId: shop.bkashId, amount: 300 },
        ],
      },
    });
    assert.equal(retFull.status, 'created');
    assert.equal(openCashNetPaisa(shop.sqlite), cashBefore2 - 30_000);
    assert.equal(bankBal(shop.sqlite, shop.dbblId), dbblBefore2 - 40_000);
    assert.equal(bankBal(shop.sqlite, shop.bkashId), bkashBefore2 - 30_000);
  } finally {
    shop.sqlite.close();
  }
});

test('W2-D05: Non-cash Bank/MFS Sales Return succeeds with Cash Session closed; Cash-touching leg requires Open Cash Session', async () => {
  const shop = await openWave2Shop({ openSession: false, openingCashPaisa: 500_000 });
  try {
    const pur = await postOwnerFullPurchaseV2(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      payload: {
        operationId: crypto.randomUUID(),
        supplierId: shop.supplierId,
        total: 4000,
        paid: 4000,
        payments: [{ method: 'Bank', bankAccountId: shop.dbblId, amount: 4000 }],
        items: [{ productId: 'PRD-000001', name: 'Cement Bag', qty: 10, unit: 'Bag', unitCost: 400, sellingPrice: 500 }],
      },
    });
    assert.equal(pur.status, 'created');

    const sale = await postOwnerFullSaleV2(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      payload: {
        operationId: crypto.randomUUID(),
        customerId: shop.customerId,
        customerName: 'Karim Builders',
        total: 2000,
        paid: 2000,
        payments: [{ method: 'Bank', bankAccountId: shop.dbblId, amount: 2000 }],
        items: [{ productId: 'PRD-000001', name: 'Cement Bag', qty: 4, unit: 'Bag', rate: 500, lineTotal: 2000 }],
      },
    });
    assert.equal(sale.status, 'created');

    // Pure Bank + MFS split return succeeds while Cash Session is closed
    const dbblBefore = bankBal(shop.sqlite, shop.dbblId);
    const bkashBefore = bankBal(shop.sqlite, shop.bkashId);
    const okNonCash = await completeOwnerReturnBatch(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      payload: {
        operationId: crypto.randomUUID(),
        invoiceId: sale.invoiceId,
        items: [{ productId: 'PRD-000001', quantity: 2, unitPrice: 500 }],
        payments: [
          { method: 'Bank', bankAccountId: shop.dbblId, amount: 600 },
          { method: 'bKash', bankAccountId: shop.bkashId, amount: 400 },
        ],
      },
    });
    assert.equal(okNonCash.status, 'created');
    assert.equal(bankBal(shop.sqlite, shop.dbblId), dbblBefore - 60_000);
    assert.equal(bankBal(shop.sqlite, shop.bkashId), bkashBefore - 40_000);

    // Cash-touching split return fails with session-required when Cash Session is closed
    const needSession = await completeOwnerReturnBatch(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      payload: {
        operationId: crypto.randomUUID(),
        invoiceId: sale.invoiceId,
        items: [{ productId: 'PRD-000001', quantity: 1, unitPrice: 500 }],
        payments: [
          { method: 'Cash', amount: 200 },
          { method: 'Bank', bankAccountId: shop.dbblId, amount: 300 },
        ],
      },
    });
    assert.equal(needSession.status, 'session-required');
  } finally {
    shop.sqlite.close();
  }
});

test('W2-D06: Sales Return edit & delete reverse EVERY multi-leg Cash/Bank/MFS posting with 0-paisa drift and inactive-bank audit', async () => {
  const shop = await openWave2Shop({ openingCashPaisa: 500_000 });
  try {
    await postOwnerFullPurchaseV2(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      payload: {
        operationId: crypto.randomUUID(),
        supplierId: shop.supplierId,
        total: 4000,
        paid: 4000,
        payments: [{ method: 'Bank', bankAccountId: shop.dbblId, amount: 4000 }],
        items: [{ productId: 'PRD-000001', name: 'Cement Bag', qty: 10, unit: 'Bag', unitCost: 400, sellingPrice: 500 }],
      },
    });
    const sale = await postOwnerFullSaleV2(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      payload: {
        operationId: crypto.randomUUID(),
        customerId: shop.customerId,
        customerName: 'Karim Builders',
        total: 3000,
        paid: 3000,
        payments: [{ method: 'Bank', bankAccountId: shop.dbblId, amount: 3000 }],
        items: [{ productId: 'PRD-000001', name: 'Cement Bag', qty: 6, unit: 'Bag', rate: 500, lineTotal: 3000 }],
      },
    });
    assert.equal(sale.status, 'created');

    const cash0 = openCashNetPaisa(shop.sqlite);
    const dbbl0 = bankBal(shop.sqlite, shop.dbblId);
    const bkash0 = bankBal(shop.sqlite, shop.bkashId);

    const ret = await completeOwnerReturnBatch(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      payload: {
        operationId: crypto.randomUUID(),
        invoiceId: sale.invoiceId,
        items: [{ productId: 'PRD-000001', quantity: 4, unitPrice: 500 }], // ৳2,000
        payments: [
          { method: 'Cash', amount: 500 },
          { method: 'Bank', bankAccountId: shop.dbblId, amount: 800 },
          { method: 'bKash', bankAccountId: shop.bkashId, amount: 700 },
        ],
      },
    });
    assert.equal(ret.status, 'created');
    assert.equal(openCashNetPaisa(shop.sqlite), cash0 - 50_000);
    assert.equal(bankBal(shop.sqlite, shop.dbblId), dbbl0 - 80_000);
    assert.equal(bankBal(shop.sqlite, shop.bkashId), bkash0 - 70_000);

    // Deactivate bKash, then edit return to 3 bags = ৳1,500 (Cash ৳500 + DBBL ৳1,000)
    await setOwnerBankAccountStatus(shop.scope, { token: shop.token, bankAccountId: shop.bkashId, status: 'Inactive' });
    const upd = await updateOwnerSalesReturn(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      payload: {
        returnId: ret.batchId,
        expectedVersion: 1,
        reason: 'Adjust return qty',
        items: [{ productId: 'PRD-000001', quantity: 3, unitPrice: 500 }],
        payments: [
          { method: 'Cash', amount: 500 },
          { method: 'Bank', bankAccountId: shop.dbblId, amount: 1000 },
        ],
      },
    });
    assert.equal(upd.status, 'updated');
    assert.equal(openCashNetPaisa(shop.sqlite), cash0 - 50_000);
    assert.equal(bankBal(shop.sqlite, shop.dbblId), dbbl0 - 100_000);
    assert.equal(bankBal(shop.sqlite, shop.bkashId), bkash0, 'Inactive bKash fully reversed');
    const invAud = shop.sqlite.prepare("SELECT COUNT(*) AS n FROM owner_audit_events WHERE action='HISTORICAL_INACTIVE_BANK_REVERSAL' AND reference_id=?").get(ret.batchId).n;
    assert.ok(invAud >= 1);

    // Delete return -> ALL remaining legs (Cash ৳500 + DBBL ৳1,000) reversed with 0-paisa drift
    const del = await deleteOwnerSalesReturn(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      returnId: ret.batchId,
      reason: 'Cancel return',
    });
    assert.equal(del.status, 'deleted');
    assert.equal(openCashNetPaisa(shop.sqlite), cash0);
    assert.equal(bankBal(shop.sqlite, shop.dbblId), dbbl0);
    assert.equal(bankBal(shop.sqlite, shop.bkashId), bkash0);
  } finally {
    shop.sqlite.close();
  }
});

test('W2-D07: Multi-leg Purchase Return refund receipt (Cash + Bank + MFS + Due-First) posts atomically and reverses cleanly on delete', async () => {
  const shop = await openWave2Shop({ openingCashPaisa: 500_000 });
  try {
    // Purchase 10 bags @ ৳400 = ৳4,000 (paid ৳3,000 Bank, due ৳1,000)
    const pur = await postOwnerFullPurchaseV2(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      payload: {
        operationId: crypto.randomUUID(),
        supplierId: shop.supplierId,
        total: 4000,
        paid: 3000,
        payments: [{ method: 'Bank', bankAccountId: shop.dbblId, amount: 3000 }],
        items: [{ productId: 'PRD-000001', name: 'Cement Bag', qty: 10, unit: 'Bag', unitCost: 400, sellingPrice: 500 }],
      },
    });
    assert.equal(pur.status, 'created');

    const cash0 = openCashNetPaisa(shop.sqlite);
    const dbbl0 = bankBal(shop.sqlite, shop.dbblId);
    const bkash0 = bankBal(shop.sqlite, shop.bkashId);

    // Return 6 bags @ ৳400 = ৳2,400 -> ৳1,000 due reduced + ৳1,400 split refund (৳400 Cash + ৳600 DBBL + ৳400 bKash)
    const pr = await completeOwnerPurchaseReturn(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      payload: {
        operationId: crypto.randomUUID(),
        purchaseId: pur.purchaseId,
        items: [{ productId: 'PRD-000001', quantity: 6, unitCost: 400 }],
        payments: [
          { method: 'Cash', amount: 400 },
          { method: 'Bank', bankAccountId: shop.dbblId, amount: 600 },
          { method: 'bKash', bankAccountId: shop.bkashId, amount: 400 },
        ],
        reason: 'Damaged batch',
      },
    });
    assert.equal(pr.status, 'created');
    assert.equal(pr.dueReduced, 1000);
    assert.equal(pr.excessRefund, 1400);
    assert.equal(openCashNetPaisa(shop.sqlite), cash0 + 40_000);
    assert.equal(bankBal(shop.sqlite, shop.dbblId), dbbl0 + 60_000);
    assert.equal(bankBal(shop.sqlite, shop.bkashId), bkash0 + 40_000);

    // Delete Purchase Return -> reverses Cash ৳400, DBBL ৳600, bKash ৳400, and restores ৳1,000 supplier due
    const del = await deleteOwnerPurchaseReturn(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      returnId: pr.returnId,
      reason: 'Supplier refused',
    });
    assert.equal(del.status, 'deleted');
    assert.equal(openCashNetPaisa(shop.sqlite), cash0);
    assert.equal(bankBal(shop.sqlite, shop.dbblId), dbbl0);
    assert.equal(bankBal(shop.sqlite, shop.bkashId), bkash0);
    const supDue = shop.sqlite.prepare('SELECT current_due_paisa FROM owner_supplier_master WHERE supplier_id=?').get(shop.supplierId).current_due_paisa;
    assert.equal(supDue, 100_000);
  } finally {
    shop.sqlite.close();
  }
});

test('W2-D08: Mounted POST /api/owner/party-rules/supplier-advance-refund executes atomic multi-leg refund with idempotency, Staff RBAC & ceiling', async () => {
  const shop = await openWave2Shop({ openingCashPaisa: 500_000 });
  try {
    // Seed ৳5,000 supplier advance via split payment
    const adv = await postOwnerSupplierSplitPayment(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      payload: {
        operationId: crypto.randomUUID(),
        supplierId: shop.supplierId,
        payments: [{ method: 'Bank', bankAccountId: shop.dbblId, amount: 5000 }],
        keepExcessAsAdvance: true,
      },
    });
    assert.equal(adv.status, 'created');

    const staffDenied = await seedStaffSession(shop, {
      userId: 'USR-NO-SUP',
      roleName: 'Viewer',
      permissions: { parties: { view: true, add: false }, suppliers: { view: true, add: false } },
    });
    const staffAllowed = await seedStaffSession(shop, {
      userId: 'USR-YES-SUP',
      roleName: 'Accounts',
      permissions: { suppliers: { view: true, add: true } },
    });

    let ctx = staffDenied;
    const app = buildTestApp(() => ctx);

    // 1. Unauthorized Staff -> 403
    const rDeny = await app.request('https://erp.test/api/owner/party-rules/supplier-advance-refund', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        operationId: crypto.randomUUID(),
        supplierId: shop.supplierId,
        payments: [{ method: 'Cash', amount: 1000 }],
      }),
    }, ALL_FLAGS_ENV);
    assert.equal(rDeny.status, 403);

    // 2. Authorized Staff executes multi-leg refund (৳1,500 Cash + ৳2,000 bKash = ৳3,500)
    ctx = staffAllowed;
    const opId = 'w2-d08-' + crypto.randomUUID().slice(0, 12);
    const cash0 = openCashNetPaisa(shop.sqlite);
    const bkash0 = bankBal(shop.sqlite, shop.bkashId);
    const rOk = await app.request('https://erp.test/api/owner/party-rules/supplier-advance-refund', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        operationId: opId,
        supplierId: shop.supplierId,
        payments: [
          { method: 'Cash', amount: 1500 },
          { method: 'bKash', bankAccountId: shop.bkashId, amount: 2000 },
        ],
        note: 'Partial advance refund',
      }),
    }, ALL_FLAGS_ENV);
    assert.equal(rOk.status, 201);
    const jOk = await rOk.json();
    assert.equal(jOk.success, true);
    assert.equal(openCashNetPaisa(shop.sqlite), cash0 + 150_000);
    assert.equal(bankBal(shop.sqlite, shop.bkashId), bkash0 + 200_000);

    // 3. Idempotent replay -> 200 replayed, zero double credit
    const rReplay = await app.request('https://erp.test/api/owner/party-rules/supplier-advance-refund', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        operationId: opId,
        supplierId: shop.supplierId,
        payments: [
          { method: 'Cash', amount: 1500 },
          { method: 'bKash', bankAccountId: shop.bkashId, amount: 2000 },
        ],
      }),
    }, ALL_FLAGS_ENV);
    assert.equal(rReplay.status, 200);
    assert.equal(openCashNetPaisa(shop.sqlite), cash0 + 150_000);

    // 4. Exceeding remaining ৳1,500 ceiling -> 409
    const rOver = await app.request('https://erp.test/api/owner/party-rules/supplier-advance-refund', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        operationId: crypto.randomUUID(),
        supplierId: shop.supplierId,
        payments: [{ method: 'Cash', amount: 2000 }],
      }),
    }, ALL_FLAGS_ENV);
    assert.equal(rOver.status, 409);
  } finally {
    shop.sqlite.close();
  }
});

test('W2-D09: POST /api/owner/customers/refund-advance supports multi-leg payments[] + single-leg backward compatibility and strict guards', async () => {
  const shop = await openWave2Shop({ openingCashPaisa: 100_000 }); // ৳1,000 drawer
  try {
    // Seed ৳5,000 customer advance via bKash
    const adv = await postOwnerCustomerSplitPayment(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      payload: {
        operationId: crypto.randomUUID(),
        customerId: shop.customerId,
        payments: [{ method: 'bKash', bankAccountId: shop.bkashId, amount: 5000 }],
        keepExcessAsAdvance: true,
      },
    });
    assert.equal(adv.status, 'created');

    let ctx = { scope: shop.scope, token: shop.token, ownerSubject: shop.ownerSubject, isStaff: false };
    const app = buildTestApp(() => ctx);

    // 1. Multi-leg refund (৳500 Cash + ৳1,500 DBBL = ৳2,000) regardless of original bKash channel
    const dbbl0 = bankBal(shop.sqlite, shop.dbblId);
    const rMulti = await app.request('https://erp.test/api/owner/customers/refund-advance', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        customerId: shop.customerId,
        payments: [
          { method: 'Cash', amount: 500 },
          { method: 'Bank', bankAccountId: shop.dbblId, amount: 1500 },
        ],
        note: 'Split customer refund',
      }),
    }, ALL_FLAGS_ENV);
    assert.equal(rMulti.status, 201);
    assert.equal(openCashNetPaisa(shop.sqlite), 50_000);
    assert.equal(bankBal(shop.sqlite, shop.dbblId), dbbl0 - 150_000);

    // 2. Single-leg backward compatibility (৳500 bKash)
    const bkash0 = bankBal(shop.sqlite, shop.bkashId);
    const rSingle = await app.request('https://erp.test/api/owner/customers/refund-advance', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        customerId: shop.customerId,
        amount: 500,
        method: 'Mobile Banking',
        bankAccountId: shop.bkashId,
      }),
    }, ALL_FLAGS_ENV);
    assert.equal(rSingle.status, 201);
    assert.equal(bankBal(shop.sqlite, shop.bkashId), bkash0 - 50_000);

    // 3. Cash overdraft (drawer has ৳500, requesting ৳1,000 Cash) -> 409 insufficient-drawer
    const rOver = await app.request('https://erp.test/api/owner/customers/refund-advance', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        customerId: shop.customerId,
        payments: [{ method: 'Cash', amount: 1000 }],
      }),
    }, ALL_FLAGS_ENV);
    assert.equal(rOver.status, 409);
  } finally {
    shop.sqlite.close();
  }
});

test('W2-D10: POST /api/owner/parties returns 409 PARTY_DUPLICATE_PHONE_EXISTS with metadata and attaches roles cleanly on confirmAttachToPartyId', async () => {
  const shop = await openWave2Shop();
  try {
    const ctx = { scope: shop.scope, token: shop.token, ownerSubject: shop.ownerSubject, isStaff: false };
    const app = buildTestApp(() => ctx);

    // Create initial Customer party
    const r1 = await app.request('https://erp.test/api/owner/parties', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        operationId: crypto.randomUUID(),
        displayName: 'Rahman Enterprise',
        phone: '01712345678',
        roles: ['Customer'],
      }),
    }, ALL_FLAGS_ENV);
    assert.equal(r1.status, 201);
    const partyId = (await r1.json()).data.partyId;

    // Duplicate phone without confirmation -> 409 PARTY_DUPLICATE_PHONE_EXISTS + metadata
    const rDup = await app.request('https://erp.test/api/owner/parties', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        operationId: crypto.randomUUID(),
        displayName: 'Rahman Supplier',
        phone: '01712345678',
        roles: ['Supplier', 'Payee'],
      }),
    }, ALL_FLAGS_ENV);
    assert.equal(rDup.status, 409);
    const jDup = await rDup.json();
    assert.equal(jDup.code, 'PARTY_DUPLICATE_PHONE_EXISTS');
    assert.equal(jDup.existingPartyId, partyId);
    assert.equal(jDup.displayName, 'Rahman Enterprise');
    assert.deepEqual(jDup.roles, ['Customer']);

    // Confirmed role-attach -> 200 with attached roles, zero silent auto-merge
    const rAttach = await app.request('https://erp.test/api/owner/parties', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        operationId: crypto.randomUUID(),
        displayName: 'Rahman Enterprise',
        phone: '01712345678',
        roles: ['Supplier', 'Payee'],
        confirmAttachToPartyId: partyId,
      }),
    }, ALL_FLAGS_ENV);
    assert.equal(rAttach.status, 200);
    const jAttach = await rAttach.json();
    assert.equal(jAttach.success, true);
    assert.equal(jAttach.data.partyId, partyId);
    assert.ok(jAttach.data.roles.includes('Customer'));
    assert.ok(jAttach.data.roles.includes('Supplier'));
    assert.ok(jAttach.data.roles.includes('Payee'));
  } finally {
    shop.sqlite.close();
  }
});

test('W2-D11: Multi-tenant SQL isolation & Staff RBAC enforcement across all Lane 1 routes (cross-shop token denied 403)', async () => {
  const shopA = await openWave2Shop();
  const shopB = await openWave2Shop();
  try {
    // Forged cross-shop context: Shop A DB with forged/different-shop token
    const otherShopToken = (crypto.randomUUID() + crypto.randomUUID()).replace(/-/g, '');
    let ctx = { scope: shopA.scope, token: otherShopToken, ownerSubject: shopB.ownerSubject, isStaff: false };
    const app = buildTestApp(() => ctx);

    const endpoints = [
      ['/api/owner/expenses', { categoryName: 'Rent', amount: 500, payments: [{ method: 'Cash', amount: 500 }] }],
      ['/api/owner/expenses/pay-due', { expenseId: 'EXP-00000001', payments: [{ method: 'Cash', amount: 100 }] }],
      ['/api/owner/party-rules/supplier-advance-refund', { operationId: crypto.randomUUID(), supplierId: shopA.supplierId, payments: [{ method: 'Cash', amount: 100 }] }],
      ['/api/owner/parties', { operationId: crypto.randomUUID(), displayName: 'Intruder', phone: '01799998888', roles: ['Customer'] }],
    ];
    for (const [path, body] of endpoints) {
      const res = await app.request('https://erp.test' + path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      }, ALL_FLAGS_ENV);
      assert.equal(res.status, 403, `Cross-shop token must be denied 403 on ${path}`);
    }

    // Staff without expense add permission -> 403 on /api/owner/expenses and /pay-due
    const noExpStaff = await seedStaffSession(shopA, {
      userId: 'USR-NO-EXP',
      roleName: 'SalesOnly',
      permissions: { pos: { view: true, add: true }, expenses: { view: true, add: false, edit: 'none' } },
    });
    ctx = noExpStaff;
    const rNoExp = await app.request('https://erp.test/api/owner/expenses', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ categoryName: 'Rent', amount: 200, payments: [{ method: 'Cash', amount: 200 }] }),
    }, ALL_FLAGS_ENV);
    assert.equal(rNoExp.status, 403);
  } finally {
    shopA.sqlite.close();
    shopB.sqlite.close();
  }
});

test('W2-D12: Due Expense (0045) with & without Payee — accrual P&L, Balance Sheet expensePayable, ADR-007 Payee Payable & Payee edit transfer', async () => {
  const shop = await openWave2Shop({ openingCashPaisa: 500_000 });
  try {
    // Create a unified Party with BOTH Customer and Payee roles (ADR-007 non-netting check)
    const pty = await createOwnerParty(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      input: {
        operationId: crypto.randomUUID(),
        displayName: 'Rahim Landlord',
        phone: '01755551111',
        roles: ['Customer', 'Payee'],
      },
    });
    assert.equal(pty.status, 'created');
    const today = dhakaTodayIso();

    // Seed ৳10,000 Customer receivable on Rahim Landlord via V2 sale
    await postOwnerFullPurchaseV2(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      payload: {
        operationId: crypto.randomUUID(),
        supplierId: shop.supplierId,
        total: 8000,
        paid: 8000,
        payments: [{ method: 'Bank', bankAccountId: shop.dbblId, amount: 8000 }],
        items: [{ productId: 'PRD-000001', name: 'Cement Bag', qty: 20, unit: 'Bag', unitCost: 400, sellingPrice: 500 }],
      },
    });
    const sale = await postOwnerFullSaleV2(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      payload: {
        operationId: crypto.randomUUID(),
        date: today,
        customerId: pty.sourceIds.Customer,
        customerName: 'Rahim Landlord',
        total: 10000,
        paid: 0,
        due: 10000,
        payments: [],
        items: [{ productId: 'PRD-000001', name: 'Cement Bag', qty: 20, unit: 'Bag', rate: 500, lineTotal: 10000 }],
      },
    });
    assert.equal(sale.status, 'created');

    // 1. Due Expense WITH registered Payee (৳15,000 rent: paid ৳5,000 Cash + ৳5,000 DBBL, due ৳5,000)
    const expWithPayee = await addOwnerExpense(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      payload: {
        date: today,
        categoryName: 'Shop Rent',
        payeeId: pty.partyId,
        payeeName: 'Rahim Landlord',
        amount: 15000,
        paid: 10000,
        payments: [
          { method: 'Cash', amount: 5000 },
          { method: 'Bank', bankAccountId: shop.dbblId, amount: 5000 },
        ],
      },
    });
    assert.equal(expWithPayee.status, 'created');

    // 2. Due Expense WITHOUT Payee (৳2,000 electrician bill: paid ৳0, due ৳2,000, free-text payeeName)
    const expNoPayee = await addOwnerExpense(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      payload: {
        date: today,
        categoryName: 'Electrical Repair',
        payeeName: 'Electrician Bhai',
        amount: 2000,
        paid: 0,
        payments: [],
      },
    });
    assert.equal(expNoPayee.status, 'created');

    // Zero synthetic parties created for free-text Payee
    const partyCount = shop.sqlite.prepare('SELECT COUNT(*) AS n FROM owner_expense_payees').get().n;
    assert.equal(partyCount, 1);

    // ADR-007: Rahim Landlord keeps Customer receivable = ৳10,000 AND Payee payable = ৳5,000 (gross, non-netted)
    const pDetail = await readOwnerPartyDetail(shop.shopDb, pty.partyId);
    const cusRole = pDetail.roleBalances.find((r) => r.role === 'Customer');
    const payRole = pDetail.roleBalances.find((r) => r.role === 'Payee');
    assert.equal(cusRole.receivablePaisa, 1_000_000);
    assert.equal(payRole.payablePaisa, 500_000);

    // Accrual P&L shows full ৳17,000 expenses; Balance Sheet shows ৳7,000 expensePayable
    const snap = await loadOwnerOperationalSnapshot(shop.shopDb, { today });
    const profit = projectProfitReport(snap, { from: today, to: today }, today);
    const bs = projectBalanceSheetReport(snap, today);
    assert.equal(profit.totals.expenses, 17000);
    assert.equal(bs.liabilities.expensePayable, 7000);
    assert.equal(bs.liabilities.total, bs.liabilities.outstandingLoan + 7000);

    // Edit Payee-less Due Expense to attach Rahim Landlord -> Payee payable becomes ৳7,000 (0-paisa drift)
    const updPayee = await updateOwnerExpense(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      expenseId: expNoPayee.expenseId,
      payload: {
        categoryName: 'Electrical Repair',
        payeeId: pty.partyId,
        payeeName: 'Rahim Landlord',
        amount: 2000,
        paid: 0,
        payments: [],
      },
    });
    assert.equal(updPayee.status, 'updated');
    const pDetail2 = await readOwnerPartyDetail(shop.shopDb, pty.partyId);
    assert.equal(pDetail2.roleBalances.find((r) => r.role === 'Payee').payablePaisa, 700_000);
    const payeeLedger = await readOwnerPartyRoleLedger(shop.shopDb, pty.partyId, 'Payee');
    assert.equal(payeeLedger.payablePaisa, 700_000);
  } finally {
    shop.sqlite.close();
  }
});

test('W2-D13: POST /api/owner/expenses/pay-due & /pay-due/void settle multi-leg Due Expense with idempotency, due ceiling & exact void reversal', async () => {
  const shop = await openWave2Shop({ openingCashPaisa: 500_000 });
  try {
    const ctx = { scope: shop.scope, token: shop.token, ownerSubject: shop.ownerSubject, isStaff: false };
    const app = buildTestApp(() => ctx);

    // Create ৳10,000 Due Expense (paid ৳2,000 Cash initially, due ৳8,000)
    const rCreate = await app.request('https://erp.test/api/owner/expenses', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        categoryName: 'Shop Rent',
        amount: 10000,
        paid: 2000,
        payments: [{ method: 'Cash', amount: 2000 }],
      }),
    }, ALL_FLAGS_ENV);
    assert.equal(rCreate.status, 201);
    const expenseId = (await rCreate.json()).data.expenseId;

    // 1. Pay Due exceeding remaining ৳8,000 -> 409
    const rOver = await app.request('https://erp.test/api/owner/expenses/pay-due', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        operationId: crypto.randomUUID(),
        expenseId,
        payments: [{ method: 'Cash', amount: 9000 }],
      }),
    }, ALL_FLAGS_ENV);
    assert.equal(rOver.status, 409);

    // 2. Multi-leg Pay Due (৳1,500 Cash + ৳3,500 DBBL = ৳5,000 -> remaining due ৳3,000)
    const opId = 'w2-d13-' + crypto.randomUUID().slice(0, 12);
    const cash0 = openCashNetPaisa(shop.sqlite);
    const dbbl0 = bankBal(shop.sqlite, shop.dbblId);
    const rPay = await app.request('https://erp.test/api/owner/expenses/pay-due', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        operationId: opId,
        expenseId,
        payments: [
          { method: 'Cash', amount: 1500 },
          { method: 'Bank', bankAccountId: shop.dbblId, amount: 3500 },
        ],
        notes: 'Partial rent clearance',
      }),
    }, ALL_FLAGS_ENV);
    assert.equal(rPay.status, 201);
    const jPay = await rPay.json();
    const settlementId = jPay.data.settlementId;
    assert.ok(settlementId);
    assert.equal(openCashNetPaisa(shop.sqlite), cash0 - 150_000);
    assert.equal(bankBal(shop.sqlite, shop.dbblId), dbbl0 - 350_000);
    assert.equal(shop.sqlite.prepare('SELECT due_paisa FROM owner_expenses WHERE expense_id=?').get(expenseId).due_paisa, 300_000);

    // 3. Idempotent replay -> 200, zero double deduction
    const rReplay = await app.request('https://erp.test/api/owner/expenses/pay-due', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        operationId: opId,
        expenseId,
        payments: [
          { method: 'Cash', amount: 1500 },
          { method: 'Bank', bankAccountId: shop.dbblId, amount: 3500 },
        ],
      }),
    }, ALL_FLAGS_ENV);
    assert.equal(rReplay.status, 200);
    assert.equal(openCashNetPaisa(shop.sqlite), cash0 - 150_000);

    // 4. Individual Pay Due void -> restores Cash ৳1,500, DBBL ৳3,500, and due back to ৳8,000
    const rVoid = await app.request('https://erp.test/api/owner/expenses/pay-due/void', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        expenseId,
        settlementId,
        reason: 'Wrong amount entered',
      }),
    }, ALL_FLAGS_ENV);
    assert.equal(rVoid.status, 200);
    assert.equal(openCashNetPaisa(shop.sqlite), cash0);
    assert.equal(bankBal(shop.sqlite, shop.dbblId), dbbl0);
    assert.equal(shop.sqlite.prepare('SELECT due_paisa FROM owner_expenses WHERE expense_id=?').get(expenseId).due_paisa, 800_000);
  } finally {
    shop.sqlite.close();
  }
});

test('W2-D14: Cascading EXP- voucher delete reverses BOTH initial + linked Pay Due legs with 0-paisa drift, and Migration 0045 bootstraps idempotently', async () => {
  const shop = await openWave2Shop({ openingCashPaisa: 500_000 });
  try {
    const cash0 = openCashNetPaisa(shop.sqlite);
    const dbbl0 = bankBal(shop.sqlite, shop.dbblId);
    const bkash0 = bankBal(shop.sqlite, shop.bkashId);

    // 1. Create Due Expense ৳15,000 (initial paid ৳3,000 Cash + ৳2,000 DBBL, due ৳10,000)
    const exp = await addOwnerExpense(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      payload: {
        categoryName: 'Shop Rent',
        amount: 15000,
        paid: 5000,
        payments: [
          { method: 'Cash', amount: 3000 },
          { method: 'Bank', bankAccountId: shop.dbblId, amount: 2000 },
        ],
      },
    });
    assert.equal(exp.status, 'created');

    // 2. Subsequent Pay Due of ৳6,000 (৳1,000 Cash + ৳5,000 bKash) -> remaining due ৳4,000
    const payDue = await updateOwnerExpense(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      expenseId: exp.expenseId,
      payload: {
        action: 'pay-due',
        operationId: crypto.randomUUID(),
        payments: [
          { method: 'Cash', amount: 1000 },
          { method: 'bKash', bankAccountId: shop.bkashId, amount: 5000 },
        ],
      },
    });
    assert.equal(payDue.status, 'created');
    assert.equal(openCashNetPaisa(shop.sqlite), cash0 - 400_000);
    assert.equal(bankBal(shop.sqlite, shop.dbblId), dbbl0 - 200_000);
    assert.equal(bankBal(shop.sqlite, shop.bkashId), bkash0 - 500_000);

    // 3. Cascading Delete Engine deletion reverses BOTH initial (৳5,000) AND Pay Due (৳6,000) = ৳11,000
    const del = await deleteOwnerRecord(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      moduleKey: 'expense',
      recordId: exp.expenseId,
      reason: 'Duplicate rent voucher',
    });
    assert.equal(del.status, 'deleted');
    assert.equal(openCashNetPaisa(shop.sqlite), cash0, 'Cash restored to 0 drift');
    assert.equal(bankBal(shop.sqlite, shop.dbblId), dbbl0, 'DBBL restored to 0 drift');
    assert.equal(bankBal(shop.sqlite, shop.bkashId), bkash0, 'bKash restored to 0 drift');
    const expRow = shop.sqlite.prepare('SELECT status, due_paisa FROM owner_expenses WHERE expense_id=?').get(exp.expenseId);
    assert.equal(expRow.status, 'Cancelled');
    assert.equal(expRow.due_paisa, 0);
    const activePayCount = shop.sqlite.prepare("SELECT COUNT(*) AS n FROM owner_expense_payments WHERE expense_id=? AND status='Active'").get(exp.expenseId).n;
    assert.equal(activePayCount, 0);
  } finally {
    shop.sqlite.close();
  }

  // 4. Migration 0045 idempotency in bootstrapPoolShopDatabase
  const sqlite = new DatabaseSync(':memory:');
  try {
    sqlite.exec('PRAGMA foreign_keys = ON;');
    const bundle = await loadShopBootstrapSql();
    const shopDb = createRealD1Adapter(sqlite);
    const shopId = '44444444-4444-4444-8444-444444444444';
    const databaseId = '55555555-5555-4555-8555-555555555555';
    const databaseMarker = '66666666-6666-4666-8666-666666666666';

    // Simulate a shop on 0044 (missing 0045 tables & columns)
    const schemaPre0045 = bundle.schemaSql.filter(
      (s) =>
        !s.includes('owner_expense_items') &&
        !s.includes('owner_expense_payments') &&
        !s.includes('ADD COLUMN paid_paisa') &&
        !s.includes('ADD COLUMN due_paisa') &&
        !s.includes('ADD COLUMN operation_id') &&
        !s.includes('idx_owner_expenses_operation_id'),
    );
    const init = await bootstrapPoolShopDatabase({
      shopDb,
      shopId,
      databaseId,
      databaseMarker,
      identitySql: bundle.identitySql,
      schemaSql: schemaPre0045,
      upgradeSql: [],
    });
    assert.equal(init.status, 'bootstrapped');

    // Run full upgrade -> applies 0045 cleanly
    const upg = await bootstrapPoolShopDatabase({
      shopDb,
      shopId,
      databaseId,
      databaseMarker,
      ...bundle,
    });
    assert.equal(upg.status, 'upgraded');
    assert.equal(sqlite.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type='table' AND name='owner_expense_items'").get()?.ok, 1);
    assert.equal(sqlite.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type='table' AND name='owner_expense_payments'").get()?.ok, 1);

    // Re-run -> idempotent no-op (zero duplicate column errors)
    const rerun = await bootstrapPoolShopDatabase({
      shopDb,
      shopId,
      databaseId,
      databaseMarker,
      ...bundle,
    });
    assert.equal(rerun.status, 'already-initialized');
    assert.equal(rerun.executedStatements, 0);
    assert.equal(sqlite.prepare('PRAGMA integrity_check;').get()?.integrity_check, 'ok');
    assert.deepEqual(sqlite.prepare('PRAGMA foreign_key_check;').all(), []);
  } finally {
    sqlite.close();
  }
});
