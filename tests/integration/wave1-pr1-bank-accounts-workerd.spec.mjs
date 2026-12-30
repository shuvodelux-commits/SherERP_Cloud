/**
 * Wave 1 · Lane 2 (`W1-PR1-D01`..`W1-PR1-D06`):
 * Real-SQLite D1 integration tests for Bank Accounts CRUD, dual-key GET,
 * opening balances, duplicate prevention, opening balance lock + audited adjustment,
 * delete-with-history block, and input validation.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  addOwnerBankAccount,
  addOwnerBankManualEntry,
  readOwnerBankAccountsBootstrap,
  setOwnerBankAccountStatus,
  updateOwnerBankAccount,
} from '../../src/db/m03-owner-bank-cash.ts';
import { openRealOwnerShopDb } from '../fixtures/m03-owner-real-sqlite-harness.mjs';

const AUDIT_MIGRATION = join(
  process.cwd(),
  'staging-migrations/shop-owner-write/0033_owner_audit_recycle_and_alerts.sql',
);

function execMigration(sqlite, sqlText) {
  for (const chunk of sqlText.split(/--\s*next statement\b/i)) {
    const stmt = chunk.trim();
    if (stmt) sqlite.exec(stmt);
  }
}

test('W1-PR1-D01: Create Bank, Mobile Banking/MFS, CashEquivalent, Other -> exact D1 account_type + dual-key GET', async () => {
  const shop = await openRealOwnerShopDb();
  try {
    const inputs = [
      { accountName: 'DBBL Current', bankName: 'DBBL', accountType: 'Bank', expectedD1: 'Bank' },
      { accountName: 'bKash Shop', bankName: 'bKash', accountType: 'Mobile Banking', expectedD1: 'MFS' },
      { accountName: 'Nagad Biz', bankName: 'Nagad', accountType: 'MFS', expectedD1: 'MFS' },
      { accountName: 'FDR Reserve', bankName: 'BRAC', accountType: 'CashEquivalent', expectedD1: 'CashEquivalent' },
      { accountName: 'Other Clearing', bankName: '', accountType: 'Other', expectedD1: 'Other' },
    ];

    for (const item of inputs) {
      const res = await addOwnerBankAccount(shop.scope, {
        token: shop.token,
        payload: {
          accountName: item.accountName,
          bankName: item.bankName,
          accountType: item.accountType,
          openingBalance: 1000,
        },
      });
      assert.equal(res.status, 'created');
      const row = shop.sqlite
        .prepare(`SELECT account_type FROM owner_bank_accounts WHERE account_id=?`)
        .get(res.id);
      assert.equal(row.account_type, item.expectedD1);
    }

    const boot = await readOwnerBankAccountsBootstrap(shop.shopDb);
    assert.equal(boot.accounts.length, 5);
    const bkash = boot.accounts.find((a) => a['Account Name'] === 'bKash Shop');
    assert.ok(bkash);
    // Dual-key GET parity: both Title-Case and camelCase keys present
    assert.equal(bkash['Account Type'], 'MFS');
    assert.equal(bkash.accountType, 'MFS');
    assert.equal(bkash.bankAccountId, bkash['Bank Account ID']);
    assert.equal(bkash.accountName, 'bKash Shop');
    assert.equal(bkash.currentBalance, 1000);
    assert.equal(bkash.openingBalance, 1000);
    assert.equal(bkash.status, 'Active');
  } finally {
    shop.sqlite.close();
  }
});

test('W1-PR1-D02: Positive, zero, and negative OD openingBalance -> opening_paisa === current_balance_paisa, 0 cash/P&L rows', async () => {
  const shop = await openRealOwnerShopDb();
  try {
    for (const [name, opening] of [
      ['Positive Bank', 25000.5],
      ['Zero Bank', 0],
      ['Negative OD Bank', -12500.75],
    ]) {
      const res = await addOwnerBankAccount(shop.scope, {
        token: shop.token,
        payload: { accountName: name, accountType: 'Bank', openingBalance: opening },
      });
      assert.equal(res.status, 'created');
      const row = shop.sqlite
        .prepare(`SELECT opening_paisa, current_balance_paisa FROM owner_bank_accounts WHERE account_id=?`)
        .get(res.id);
      assert.equal(row.opening_paisa, Math.round(opening * 100));
      assert.equal(row.current_balance_paisa, row.opening_paisa);
    }
    const cashRows = shop.sqlite.prepare(`SELECT COUNT(*) AS n FROM owner_cash_book`).get();
    assert.equal(cashRows.n, 0);
  } finally {
    shop.sqlite.close();
  }
});

test('W1-PR1-D03: Duplicate account_name (case/trim-insensitive) or non-empty account_number -> 409; multiple empty account_number allowed', async () => {
  const shop = await openRealOwnerShopDb();
  try {
    const first = await addOwnerBankAccount(shop.scope, {
      token: shop.token,
      payload: { accountName: 'Islami Bank Main', accountType: 'Bank', accountNumber: '1234-5678' },
    });
    assert.equal(first.status, 'created');

    // Case/trim duplicate name -> conflict
    const dupName = await addOwnerBankAccount(shop.scope, {
      token: shop.token,
      payload: { accountName: '  islami bank main ', accountType: 'Bank', accountNumber: '' },
    });
    assert.equal(dupName.status, 'conflict');

    // Duplicate non-empty normalized account_number -> conflict
    const dupNum = await addOwnerBankAccount(shop.scope, {
      token: shop.token,
      payload: { accountName: 'Different Name', accountType: 'Bank', accountNumber: ' 1234-5678 ' },
    });
    assert.equal(dupNum.status, 'conflict');

    // Multiple empty account_number allowed with distinct names
    const empty1 = await addOwnerBankAccount(shop.scope, {
      token: shop.token,
      payload: { accountName: 'Petty Wallet One', accountType: 'MFS', accountNumber: '' },
    });
    const empty2 = await addOwnerBankAccount(shop.scope, {
      token: shop.token,
      payload: { accountName: 'Petty Wallet Two', accountType: 'MFS', accountNumber: '' },
    });
    assert.equal(empty1.status, 'created');
    assert.equal(empty2.status, 'created');
  } finally {
    shop.sqlite.close();
  }
});

test('W1-PR1-D04: Direct openingBalance edit allowed with 0 activity; blocked (409) after activity; audited Opening Balance Adjustment succeeds', async () => {
  const shop = await openRealOwnerShopDb();
  try {
    execMigration(shop.sqlite, readFileSync(AUDIT_MIGRATION, 'utf8'));
    const created = await addOwnerBankAccount(shop.scope, {
      token: shop.token,
      payload: { accountName: 'Adjustable Bank', accountType: 'Bank', openingBalance: 10000 },
    });
    assert.equal(created.status, 'created');

    // Direct openingBalance edit with 0 activity succeeds
    const directEdit = await updateOwnerBankAccount(shop.scope, {
      token: shop.token,
      bankAccountId: created.id,
      payload: { accountName: 'Adjustable Bank', accountType: 'Bank', openingBalance: 15000 },
    });
    assert.equal(directEdit.status, 'updated');
    const afterDirect = shop.sqlite
      .prepare(`SELECT opening_paisa, current_balance_paisa FROM owner_bank_accounts WHERE account_id=?`)
      .get(created.id);
    assert.equal(afterDirect.opening_paisa, 1500000);
    assert.equal(afterDirect.current_balance_paisa, 1500000);

    // Post activity (Interest Received)
    const entry = await addOwnerBankManualEntry(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      payload: { bankAccountId: created.id, entryType: 'Interest Received', amount: 500 },
    });
    assert.equal(entry.status, 'created');

    // Now direct openingBalance change is blocked (conflict)
    const blockedEdit = await updateOwnerBankAccount(shop.scope, {
      token: shop.token,
      bankAccountId: created.id,
      payload: { accountName: 'Adjustable Bank', accountType: 'Bank', openingBalance: 20000 },
    });
    assert.equal(blockedEdit.status, 'conflict');

    // Audited Opening Balance Adjustment succeeds with 0 Cash impact
    const adj = await addOwnerBankManualEntry(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      payload: {
        bankAccountId: created.id,
        entryType: 'Opening Balance Adjustment',
        direction: 'credit',
        amount: 2000,
        notes: 'Audited opening correction',
      },
    });
    assert.equal(adj.status, 'created');
    const afterAdj = shop.sqlite
      .prepare(`SELECT current_balance_paisa FROM owner_bank_accounts WHERE account_id=?`)
      .get(created.id);
    assert.equal(afterAdj.current_balance_paisa, 1750000); // 15000 + 500 + 2000
    assert.equal(shop.sqlite.prepare(`SELECT COUNT(*) AS n FROM owner_cash_book`).get().n, 0);
  } finally {
    shop.sqlite.close();
  }
});

test('W1-PR1-D05: Delete bank with ledger history blocked (409); Inactive/Reactivate preserves exact balance', async () => {
  const shop = await openRealOwnerShopDb();
  try {
    const created = await addOwnerBankAccount(shop.scope, {
      token: shop.token,
      payload: { accountName: 'History Bank', accountType: 'Bank', openingBalance: 8000 },
    });
    assert.equal(created.status, 'created');
    await addOwnerBankManualEntry(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      payload: { bankAccountId: created.id, entryType: 'Bank Charge', amount: 150 },
    });

    // Attempting delete when ledger history exists -> conflict (409)
    const delBlocked = await setOwnerBankAccountStatus(shop.scope, {
      token: shop.token,
      bankAccountId: created.id,
      status: 'Deleted',
    });
    assert.equal(delBlocked.status, 'conflict');

    // Deactivate & reactivate preserve exact balance (7850)
    const deact = await setOwnerBankAccountStatus(shop.scope, {
      token: shop.token,
      bankAccountId: created.id,
      status: 'Inactive',
    });
    assert.equal(deact.status, 'updated');
    assert.equal(
      shop.sqlite.prepare(`SELECT current_balance_paisa FROM owner_bank_accounts WHERE account_id=?`).get(created.id)
        .current_balance_paisa,
      785000,
    );

    const react = await setOwnerBankAccountStatus(shop.scope, {
      token: shop.token,
      bankAccountId: created.id,
      status: 'Active',
    });
    assert.equal(react.status, 'updated');
    assert.equal(
      shop.sqlite.prepare(`SELECT current_balance_paisa FROM owner_bank_accounts WHERE account_id=?`).get(created.id)
        .current_balance_paisa,
      785000,
    );
  } finally {
    shop.sqlite.close();
  }
});

test('W1-PR1-D06: Invalid inputs (blank name, control chars, overflow > MAX_PAISA) -> invalid (400), zero writes', async () => {
  const shop = await openRealOwnerShopDb();
  try {
    for (const payload of [
      { accountName: '   ', accountType: 'Bank', openingBalance: 0 },
      { accountName: 'Bad\u0007Name', accountType: 'Bank', openingBalance: 0 },
      { accountName: 'Overflow Bank', accountType: 'Bank', openingBalance: '10000000000.01' },
    ]) {
      const res = await addOwnerBankAccount(shop.scope, { token: shop.token, payload });
      assert.equal(res.status, 'invalid');
    }
    const count = shop.sqlite.prepare(`SELECT COUNT(*) AS n FROM owner_bank_accounts`).get().n;
    assert.equal(count, 0);
  } finally {
    shop.sqlite.close();
  }
});
