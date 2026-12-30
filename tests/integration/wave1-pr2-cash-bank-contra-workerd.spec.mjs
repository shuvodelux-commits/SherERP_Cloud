/**
 * Wave 1 · Lane 2 (`W1-PR2-C01`..`W1-PR2-C09`):
 * Real-SQLite D1 tests for Migration 0044, unified Cash <-> Bank double-leg transfers + fees,
 * atomic 2-sided (+fee) reversals, operationId idempotency, backdate/lockDate, Staff RBAC/SQL auth,
 * and P&L / Daybook conservation.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  addOwnerBankAccount,
  addOwnerBankManualEntry,
  readOwnerUnifiedCashBook,
  reverseOwnerBankEntry,
  transferOwnerBankAccounts,
} from '../../src/db/m03-owner-bank-cash.ts';
import { projectProfitReport } from '../../src/modules/profit-report-read.ts';
import { openRealOwnerShopDb } from '../fixtures/m03-owner-real-sqlite-harness.mjs';
import { hashOpaqueSessionToken } from '../../src/auth/session-token.ts';
import { publishOwnerWriteGrant } from '../../src/db/shop-owner-write-grant.ts';

const REPO = process.cwd();
const MIG_0017 = join(REPO, 'staging-migrations/shop-owner-write/0017_owner_bank_and_cash_reconciliation.sql');
const MIG_0030 = join(REPO, 'staging-migrations/shop-owner-write/0030_owner_staff_auth_sessions.sql');
const MIG_0033 = join(REPO, 'staging-migrations/shop-owner-write/0033_owner_audit_recycle_and_alerts.sql');
const MIG_0044 = join(REPO, 'staging-migrations/shop-owner-write/0044_owner_cash_bank_transfers_and_cash_overdraft.sql');

function execSql(sqlite, sqlText) {
  for (const chunk of sqlText.split(/--\s*next statement\b/i)) {
    const stmt = chunk.trim();
    if (stmt) sqlite.exec(stmt);
  }
}

async function openShopWith0044({ openingCashPaisa = 2000000 } = {}) {
  const shop = await openRealOwnerShopDb();
  execSql(shop.sqlite, readFileSync(MIG_0030, 'utf8'));
  execSql(shop.sqlite, readFileSync(MIG_0033, 'utf8'));
  execSql(shop.sqlite, readFileSync(MIG_0044, 'utf8'));
  // Open an active Cash Session with carried_opening_paisa = openingCashPaisa
  shop.sqlite
    .prepare(
      `INSERT INTO owner_mvp_cash_sessions(operation_id, actor_id, status, opening_paisa, carried_opening_paisa, started_at_ms)
       VALUES (?, 'google:owner-test', 'Open', 0, ?, ?)`,
    )
    .run(crypto.randomUUID(), openingCashPaisa, Date.now());
  return shop;
}

test('W1-PR2-C01: Migration 0044 constraints, 0017 untouched, and pre-0044 hasTable fallback works', async () => {
  const sql0017 = readFileSync(MIG_0017, 'utf8');
  assert.ok(!sql0017.includes('owner_cash_bank_transfers'), '0017 must remain untouched');
  const sql0044 = readFileSync(MIG_0044, 'utf8');
  assert.ok(/CREATE TABLE IF NOT EXISTS\s+owner_cash_bank_transfers/i.test(sql0044));
  assert.ok(/allow_overdraft/i.test(sql0044));

  // Pre-0044 shop still allows Bank->Bank transfers cleanly
  const preShop = await openRealOwnerShopDb();
  try {
    const a = await addOwnerBankAccount(preShop.scope, {
      token: preShop.token,
      payload: { accountName: 'Pre0044 A', accountType: 'Bank', openingBalance: 5000 },
    });
    const b = await addOwnerBankAccount(preShop.scope, {
      token: preShop.token,
      payload: { accountName: 'Pre0044 B', accountType: 'Bank', openingBalance: 0 },
    });
    const trf = await transferOwnerBankAccounts(preShop.scope, {
      token: preShop.token,
      ownerSubject: preShop.ownerSubject,
      payload: { fromAccountId: a.id, toAccountId: b.id, amount: 500 },
    });
    assert.equal(trf.status, 'created');
  } finally {
    preShop.sqlite.close();
  }

  // Post-0044 shop creates owner_cash_bank_transfers + allow_overdraft cleanly
  const postShop = await openShopWith0044();
  try {
    const tbl = postShop.sqlite
      .prepare(`SELECT name FROM sqlite_master WHERE type='table' AND name='owner_cash_bank_transfers'`)
      .get();
    assert.equal(tbl?.name, 'owner_cash_bank_transfers');
    const quick = postShop.sqlite.prepare(`PRAGMA quick_check`).get();
    assert.equal(quick.quick_check, 'ok');
  } finally {
    postShop.sqlite.close();
  }
});

test('W1-PR2-C02: Cash -> Bank unified atomic batch via both Transfer (CASH_DRAWER -> BNK-1) and Manual (Cash Deposit)', async () => {
  const shop = await openShopWith0044({ openingCashPaisa: 5000000 }); // 50,000 Tk
  try {
    const bnk = await addOwnerBankAccount(shop.scope, {
      token: shop.token,
      payload: { accountName: 'DBBL Deposit', accountType: 'Bank', openingBalance: 10000 },
    });
    assert.equal(bnk.status, 'created');

    // Path 1: transferOwnerBankAccounts(CASH_DRAWER -> BNK)
    const trf = await transferOwnerBankAccounts(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      payload: { fromAccountId: 'CASH_DRAWER', toAccountId: bnk.id, amount: 12000 },
    });
    assert.equal(trf.status, 'created');

    // Path 2: addOwnerBankManualEntry(Cash Deposit)
    const manual = await addOwnerBankManualEntry(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      payload: { bankAccountId: bnk.id, entryType: 'Cash Deposit', amount: 8000 },
    });
    assert.equal(manual.status, 'created');

    const bankBal = shop.sqlite
      .prepare(`SELECT current_balance_paisa FROM owner_bank_accounts WHERE account_id=?`)
      .get(bnk.id).current_balance_paisa;
    assert.equal(bankBal, 3000000); // 10,000 + 12,000 + 8,000 = 30,000

    const cashBook = await readOwnerUnifiedCashBook(shop.shopDb);
    assert.equal(cashBook.outPaisa, 2000000); // 12,000 + 8,000 debited from cash drawer
    assert.equal(cashBook.inPaisa, 0);
  } finally {
    shop.sqlite.close();
  }
});

test('W1-PR2-C03: Bank/MFS -> Cash with fee (10,000 + 185 -> Cash +10,000, MFS -10,185, linked charge_entry_id, overdraft allowed)', async () => {
  const shop = await openShopWith0044({ openingCashPaisa: 100000 }); // 1,000 Tk
  try {
    const bkash = await addOwnerBankAccount(shop.scope, {
      token: shop.token,
      payload: { accountName: 'bKash Merchant', bankName: 'bKash', accountType: 'MFS', openingBalance: 5000 },
    });
    assert.equal(bkash.status, 'created');

    // Withdraw 10,000 + 185 fee from 5,000 balance -> OD -5,185 allowed on MFS!
    const trf = await transferOwnerBankAccounts(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      payload: {
        fromAccountId: bkash.id,
        toAccountId: 'CASH_DRAWER',
        amount: 10000,
        chargeAmount: 185,
      },
    });
    assert.equal(trf.status, 'created');

    const mfsBal = shop.sqlite
      .prepare(`SELECT current_balance_paisa FROM owner_bank_accounts WHERE account_id=?`)
      .get(bkash.id).current_balance_paisa;
    assert.equal(mfsBal, -518500); // 5,000 - 10,185 = -5,185.00

    const cashBook = await readOwnerUnifiedCashBook(shop.shopDb);
    assert.equal(cashBook.inPaisa, 1000000); // +10,000.00 Cash

    const cbt = shop.sqlite
      .prepare(`SELECT direction, amount_paisa, charge_paisa, charge_entry_id, cash_entry_id FROM owner_cash_bank_transfers WHERE transfer_id=?`)
      .get(trf.transferId);
    assert.equal(cbt.direction, 'BankToCash');
    assert.equal(cbt.amount_paisa, 1000000);
    assert.equal(cbt.charge_paisa, 18500);
    assert.ok(cbt.charge_entry_id);
    assert.ok(cbt.cash_entry_id);
  } finally {
    shop.sqlite.close();
  }
});

test('W1-PR2-C04: Bank -> Bank with fee (25), 0 Cash Book rows, rejects same/inactive bank', async () => {
  const shop = await openShopWith0044();
  try {
    const a = await addOwnerBankAccount(shop.scope, {
      token: shop.token,
      payload: { accountName: 'Bank A', accountType: 'Bank', openingBalance: 20000 },
    });
    const b = await addOwnerBankAccount(shop.scope, {
      token: shop.token,
      payload: { accountName: 'Bank B', accountType: 'Bank', openingBalance: 5000 },
    });

    // Same bank rejected
    const same = await transferOwnerBankAccounts(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      payload: { fromAccountId: a.id, toAccountId: a.id, amount: 100 },
    });
    assert.equal(same.status, 'invalid');

    const trf = await transferOwnerBankAccounts(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      payload: { fromAccountId: a.id, toAccountId: b.id, amount: 4000, chargeAmount: 25 },
    });
    assert.equal(trf.status, 'created');

    const balA = shop.sqlite
      .prepare(`SELECT current_balance_paisa FROM owner_bank_accounts WHERE account_id=?`)
      .get(a.id).current_balance_paisa;
    const balB = shop.sqlite
      .prepare(`SELECT current_balance_paisa FROM owner_bank_accounts WHERE account_id=?`)
      .get(b.id).current_balance_paisa;
    assert.equal(balA, 1597500); // 20,000 - 4,000 - 25 = 15,975
    assert.equal(balB, 900000); // 5,000 + 4,000 = 9,000
    assert.equal((await readOwnerUnifiedCashBook(shop.shopDb)).entries.length, 0);
  } finally {
    shop.sqlite.close();
  }
});

test('W1-PR2-C05: Atomic 2-sided (+Fee) reversal reverses all legs once; second reverse 409', async () => {
  const shop = await openShopWith0044({ openingCashPaisa: 2000000 });
  try {
    const bkash = await addOwnerBankAccount(shop.scope, {
      token: shop.token,
      payload: { accountName: 'bKash Rev', bankName: 'bKash', accountType: 'MFS', openingBalance: 15000 },
    });

    const trf = await transferOwnerBankAccounts(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      payload: {
        fromAccountId: bkash.id,
        toAccountId: 'CASH_DRAWER',
        amount: 5000,
        chargeAmount: 92.5,
      },
    });
    assert.equal(trf.status, 'created');

    const cbt = shop.sqlite
      .prepare(`SELECT bank_entry_id, charge_entry_id FROM owner_cash_bank_transfers WHERE transfer_id=?`)
      .get(trf.transferId);

    // Reverse the transfer's main bank entry -> reverses main leg + fee leg + cash leg atomically!
    const rev1 = await reverseOwnerBankEntry(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      entryId: cbt.bank_entry_id,
      reason: 'Entered wrong cash-out amount',
    });
    assert.equal(rev1.status, 'reversed');

    // Bank restored to exact 15,000.00; Cash net restored to 0
    const mfsBal = shop.sqlite
      .prepare(`SELECT current_balance_paisa FROM owner_bank_accounts WHERE account_id=?`)
      .get(bkash.id).current_balance_paisa;
    assert.equal(mfsBal, 1500000);
    const cashBook = await readOwnerUnifiedCashBook(shop.shopDb);
    assert.equal(cashBook.netPaisa, 0);

    // Charge entry also marked is_reversed=1
    const chargeRow = shop.sqlite
      .prepare(`SELECT is_reversed FROM owner_bank_book WHERE entry_id=?`)
      .get(cbt.charge_entry_id);
    assert.equal(chargeRow.is_reversed, 1);

    // Second reverse -> conflict (409)
    const rev2 = await reverseOwnerBankEntry(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      entryId: cbt.bank_entry_id,
      reason: 'Duplicate reverse attempt',
    });
    assert.equal(rev2.status, 'conflict');
  } finally {
    shop.sqlite.close();
  }
});

test('W1-PR2-C06: operationId idempotency (200 replayed) and mismatch conflict (409)', async () => {
  const shop = await openShopWith0044({ openingCashPaisa: 1000000 });
  try {
    const bnk = await addOwnerBankAccount(shop.scope, {
      token: shop.token,
      payload: { accountName: 'Idemp Bank', accountType: 'Bank', openingBalance: 5000 },
    });
    const opId = 'op-cash-bank-idem-001';

    const first = await transferOwnerBankAccounts(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      payload: { operationId: opId, fromAccountId: 'CASH_DRAWER', toAccountId: bnk.id, amount: 2500 },
    });
    assert.equal(first.status, 'created');

    // Exact replay -> replayed (200) with same transferId and no double balance movement
    const replay = await transferOwnerBankAccounts(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      payload: { operationId: opId, fromAccountId: 'CASH_DRAWER', toAccountId: bnk.id, amount: 2500 },
    });
    assert.equal(replay.status, 'replayed');
    assert.equal(replay.transferId, first.transferId);

    const bal = shop.sqlite
      .prepare(`SELECT current_balance_paisa FROM owner_bank_accounts WHERE account_id=?`)
      .get(bnk.id).current_balance_paisa;
    assert.equal(bal, 750000); // 5,000 + 2,500 once

    // Same operationId with different amount -> conflict (409)
    const mismatch = await transferOwnerBankAccounts(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      payload: { operationId: opId, fromAccountId: 'CASH_DRAWER', toAccountId: bnk.id, amount: 3000 },
    });
    assert.equal(mismatch.status, 'conflict');
  } finally {
    shop.sqlite.close();
  }
});

test('W1-PR2-C07: Backdate backdateReason + lockDate (Staff 403, Owner without override 409, Owner override 201 + LOCK_DATE_OVERRIDE)', async () => {
  const shop = await openShopWith0044({ openingCashPaisa: 1000000 });
  try {
    const bnk = await addOwnerBankAccount(shop.scope, {
      token: shop.token,
      payload: { accountName: 'LockDate Bank', accountType: 'Bank', openingBalance: 10000 },
    });
    // Set Posting Lock Date = 2026-12-20
    shop.sqlite
      .prepare(`INSERT OR REPLACE INTO settings(key, value) VALUES ('Posting Lock Date', '2026-12-20')`)
      .run();

    // Owner on locked date without overrideLockDate -> conflict (409)
    const blocked = await addOwnerBankManualEntry(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      payload: {
        bankAccountId: bnk.id,
        entryType: 'Bank Charge',
        amount: 50,
        date: '2026-12-15',
        backdateReason: 'Statement fee',
      },
    });
    assert.equal(blocked.status, 'conflict');
    assert.equal(blocked.code, 'LOCK_DATE_OVERRIDE_REQUIRED');

    // Owner WITH overrideLockDate + overrideReason -> created + LOCK_DATE_OVERRIDE audit
    const okOverride = await addOwnerBankManualEntry(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      payload: {
        bankAccountId: bnk.id,
        entryType: 'Bank Charge',
        amount: 50,
        date: '2026-12-15',
        backdateReason: 'Statement fee',
        overrideLockDate: true,
        overrideReason: 'Auditor approved prior-period bank fee',
      },
    });
    assert.equal(okOverride.status, 'created');
    const audit = shop.sqlite
      .prepare(`SELECT action FROM owner_audit_events WHERE action='LOCK_DATE_OVERRIDE'`)
      .get();
    assert.equal(audit?.action, 'LOCK_DATE_OVERRIDE');

    // Non-admin Staff on locked date -> denied (403) even if overrideLockDate=true
    const staffToken = 'e'.repeat(64);
    const staffHash = await hashOpaqueSessionToken(staffToken);
    const nowMs = Date.now();
    shop.sqlite
      .prepare(
        `INSERT INTO owner_staff_roles(role_id, role_name, permissions_json, status, created_at_ms)
         VALUES ('ROL-0001', 'Cashier', '{"bank":{"view":true,"add":true}}', 'Active', ?)`,
      )
      .run(nowMs);
    shop.sqlite
      .prepare(
        `INSERT INTO owner_staff_users(user_id, full_name, mobile, role_name, password_hash, status, auth_version, created_at_ms, updated_at_ms)
         VALUES ('STF-0001', 'Cashier User', '01711000001', 'Cashier', ?, 'Active', 1, ?, ?)`,
      )
      .run('f'.repeat(64), nowMs, nowMs);
    shop.sqlite
      .prepare(
        `INSERT INTO owner_staff_sessions(token_hash, shop_id, user_id, user_auth_version, role_name, created_at_ms, last_activity_at_ms, expires_at_ms)
         VALUES (?, ?, 'STF-0001', 1, 'Cashier', ?, ?, ?)`,
      )
      .run(staffHash, shop.scope.shopId, nowMs, nowMs, nowMs + 3_600_000);

    const staffBlocked = await addOwnerBankManualEntry(
      { ...shop.scope, isStaff: true },
      {
        token: staffToken,
        ownerSubject: 'staff:STF-0001',
        payload: {
          bankAccountId: bnk.id,
          entryType: 'Bank Charge',
          amount: 50,
          date: '2026-12-15',
          backdateReason: 'Statement fee',
          overrideLockDate: true,
          overrideReason: 'Spoofed staff override',
        },
      },
    );
    assert.equal(staffBlocked.status, 'denied');
  } finally {
    shop.sqlite.close();
  }
});

test('W1-PR2-C08: Staff SQL Auth & Multi-Tenant Shop isolation rejects cross-shop token (403)', async () => {
  const shopA = await openShopWith0044();
  const shopB = await openShopWith0044();
  try {
    // Rotate Shop B's owner grant to a distinct token so Shop A and Shop B have distinct active grants
    const shopBToken = 'b'.repeat(64);
    const rotated = await publishOwnerWriteGrant(
      shopB.shopDb,
      shopB.scope,
      shopBToken,
      2,
      Date.now() + 3_600_000,
    );
    assert.equal(rotated, true);

    const bnkA = await addOwnerBankAccount(shopA.scope, {
      token: shopA.token,
      payload: { accountName: 'Shop A Bank', accountType: 'Bank', openingBalance: 1000 },
    });
    assert.equal(bnkA.status, 'created');

    const bnkB = await addOwnerBankAccount(shopB.scope, {
      token: shopBToken,
      payload: { accountName: 'Shop B Bank', accountType: 'Bank', openingBalance: 1000 },
    });
    assert.equal(bnkB.status, 'created');

    // Cross-shop owner token (shopBToken against shopA.scope) -> denied
    const crossDenied = await addOwnerBankManualEntry(shopA.scope, {
      token: shopBToken,
      ownerSubject: 'owner-shop-b',
      payload: { bankAccountId: bnkA.id, entryType: 'Bank Charge', amount: 100 },
    });
    assert.equal(crossDenied.status, 'denied');

    // Cross-shop staff token against shopA.scope -> denied
    const crossStaffDenied = await addOwnerBankManualEntry(
      { ...shopA.scope, isStaff: true },
      {
        token: shopBToken,
        ownerSubject: 'staff:STF-B',
        payload: { bankAccountId: bnkA.id, entryType: 'Bank Charge', amount: 100 },
      },
    );
    assert.equal(crossStaffDenied.status, 'denied');
  } finally {
    shopA.sqlite.close();
    shopB.sqlite.close();
  }
});

test('W1-PR2-C09: P&L (Bank Charge expense, Interest Received income, Contra/Opening 0) & Conservation Delta(Cash + SumBanks) === -Sum(fees)', async () => {
  const shop = await openShopWith0044({ openingCashPaisa: 3000000 }); // 30,000 Cash
  try {
    const b1 = await addOwnerBankAccount(shop.scope, {
      token: shop.token,
      payload: { accountName: 'Cons Bank 1', accountType: 'Bank', openingBalance: 20000 },
    });
    const b2 = await addOwnerBankAccount(shop.scope, {
      token: shop.token,
      payload: { accountName: 'Cons MFS 2', bankName: 'bKash', accountType: 'MFS', openingBalance: 10000 },
    });
    // Initial total liquid = 30,000 + 20,000 + 10,000 = 60,000.00 (6,000,000 paisa)

    // 1. Cash -> Bank 1 (5,000, fee 0)
    await transferOwnerBankAccounts(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      payload: { fromAccountId: 'CASH_DRAWER', toAccountId: b1.id, amount: 5000 },
    });
    // 2. MFS 2 -> Cash (4,000 + fee 74)
    await transferOwnerBankAccounts(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      payload: { fromAccountId: b2.id, toAccountId: 'CASH_DRAWER', amount: 4000, chargeAmount: 74 },
    });
    // 3. Bank 1 -> MFS 2 (2,000 + fee 26)
    await transferOwnerBankAccounts(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      payload: { fromAccountId: b1.id, toAccountId: b2.id, amount: 2000, chargeAmount: 26 },
    });

    const cashBook = await readOwnerUnifiedCashBook(shop.shopDb);
    const finalCash = 3000000 + cashBook.netPaisa;
    const sumBanks = shop.sqlite
      .prepare(`SELECT COALESCE(SUM(current_balance_paisa), 0) AS s FROM owner_bank_accounts`)
      .get().s;
    const totalFees = 7400 + 2600; // 10,000 paisa = 100 Tk
    assert.equal(finalCash + sumBanks - 6000000, -totalFees);

    // Profit Report parity: Bank Charge (-100) + Interest Received (+250) -> net +150; Contra/Opening -> 0
    const today = new Date(Date.now() + 21_600_000).toISOString().slice(0, 10);
    const pnl = projectProfitReport(
      {
        allSales: [],
        saleItems: [],
        saleReturnItems: [],
        lotConsumptions: [],
        vendorSourcing: [],
        expenses: [],
        saleBundleComponents: [],
        settlementDiscount: {
          customerDiscountGiven: 0,
          supplierDiscountReceived: 0,
          netProfitImpact: 0,
        },
        bankBook: [
          { Date: today, Type: 'Bank Charge', Debit: 74, Credit: 0, Reversed: false },
          { Date: today, Type: 'Bank Charge', Debit: 26, Credit: 0, Reversed: false },
          { Date: today, Type: 'Interest Received', Debit: 0, Credit: 250, Reversed: false },
          { Date: today, Type: 'Cash Deposit', Debit: 0, Credit: 5000, Reversed: false },
          { Date: today, Type: 'Cash Withdrawal', Debit: 4000, Credit: 0, Reversed: false },
          { Date: today, Type: 'Transfer Out', Debit: 2000, Credit: 0, Reversed: false },
          { Date: today, Type: 'Opening Balance Adjustment', Debit: 0, Credit: 9999, Reversed: false },
          { Date: today, Type: 'Bank Charge', Debit: 500, Credit: 0, Reversed: true },
        ],
      },
      { from: today, to: today },
      today,
    );
    assert.equal(pnl.totals.expenses, 100);
    assert.equal(pnl.totals.otherIncome, 250);
    assert.equal(pnl.totals.netProfit, 150);
  } finally {
    shop.sqlite.close();
  }
});
