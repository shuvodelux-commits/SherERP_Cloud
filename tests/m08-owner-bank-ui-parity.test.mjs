import test from 'node:test';
import assert from 'node:assert/strict';
import { openRealOwnerShopDb } from './fixtures/m03-owner-real-sqlite-harness.mjs';
import {
  readOwnerBankAccountsBootstrap,
  readOwnerBankLedgerBootstrap,
  addOwnerBankAccount,
  updateOwnerBankAccount,
  readOwnerBankTransfers,
  transferOwnerBankAccounts,
  addOwnerBankManualEntry,
  readOwnerBankLedger,
} from '../src/db/m03-owner-bank-cash.js';

test('T18 RED/GREEN: Bank UI bootstrap, Mobile Banking mapping, transfer legacy keys, and fixed-direction manual entry signs', async () => {
  const h = await openRealOwnerShopDb();
  try {
    // 1. Mobile Banking from bank.html maps to MFS in D1 (no coercion to Bank)
    const mfs = await addOwnerBankAccount(h.scope, {
      token: h.token,
      payload: {
        name: 'bKash Main',
        bankName: 'bKash',
        accountType: 'Mobile Banking',
        accountNumber: '01711000001',
        openingBalance: '1000',
      },
    });
    assert.equal(mfs.status, 'created');
    assert.equal(
      h.sqlite.prepare(`SELECT account_type FROM owner_bank_accounts WHERE account_id=?`).get(mfs.id).account_type,
      'MFS',
      'Mobile Banking from bank.html must persist as MFS, not coerce to Bank'
    );

    const bank = await addOwnerBankAccount(h.scope, {
      token: h.token,
      payload: {
        name: 'DBBL Main',
        bankName: 'Dutch-Bangla Bank',
        accountType: 'Bank',
        openingBalance: '2000',
      },
    });
    assert.equal(bank.status, 'created');

    // Update with Mobile Banking also persists as MFS
    const upd = await updateOwnerBankAccount(h.scope, {
      token: h.token,
      bankAccountId: mfs.id,
      payload: { name: 'bKash Merchant', bankName: 'bKash', accountType: 'Mobile Banking', accountNumber: '01711000001' },
    });
    assert.equal(upd.status, 'updated');
    assert.equal(
      h.sqlite.prepare(`SELECT account_type FROM owner_bank_accounts WHERE account_id=?`).get(mfs.id).account_type,
      'MFS'
    );

    // 2. readOwnerBankAccountsBootstrap exposes both accounts (existing) and bankAccounts + currencySymbol (bank.html)
    const accBoot = await readOwnerBankAccountsBootstrap(h.shopDb);
    assert.ok(Array.isArray(accBoot.accounts));
    assert.ok(Array.isArray(accBoot.bankAccounts), 'bankAccounts must be present for bank.html');
    assert.equal(accBoot.bankAccounts.length, 2);
    assert.equal(typeof accBoot.currencySymbol, 'string');
    assert.ok(accBoot.currencySymbol.length > 0);

    // 3. readOwnerBankLedgerBootstrap exposes accounts ({id,name,bankName,currentBalance,type}), entryTypes, defaultFrom, defaultTo
    const ledBoot = await readOwnerBankLedgerBootstrap(h.shopDb);
    assert.ok(Array.isArray(ledBoot.accounts));
    assert.equal(ledBoot.accounts.length, 2);
    assert.equal(ledBoot.accounts[0].id, mfs.id);
    assert.equal(ledBoot.accounts[0].name, 'bKash Merchant');
    assert.equal(ledBoot.accounts[0].type, 'Mobile Banking');
    assert.ok(Array.isArray(ledBoot.entryTypes));
    assert.ok(ledBoot.entryTypes.some(t => t.key === 'Bank Charge' && t.direction === 'debit'));
    assert.ok(ledBoot.entryTypes.some(t => t.key === 'Interest Received' && t.direction === 'credit'));
    assert.ok(ledBoot.entryTypes.some(t => t.key === 'Bank Adjustment' && t.direction === 'either'));
    assert.match(ledBoot.defaultFrom, /^\d{4}-\d{2}-01$/);
    assert.match(ledBoot.defaultTo, /^\d{4}-\d{2}-\d{2}$/);

    // 4. readOwnerBankTransfers exposes both camelCase and legacy display keys read by bank.html
    const tr = await transferOwnerBankAccounts(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: { fromAccountId: bank.id, toAccountId: mfs.id, amount: '300', date: '2026-11-30', notes: 'Float' },
    });
    assert.equal(tr.status, 'created');
    const transfers = await readOwnerBankTransfers(h.shopDb);
    assert.equal(transfers.length, 1);
    assert.equal(transfers[0]['Transfer ID'], tr.transferId);
    assert.equal(transfers[0]['Date'], '2026-11-30');
    assert.equal(transfers[0]['From Account Name'], 'DBBL Main');
    assert.equal(transfers[0]['To Account Name'], 'bKash Merchant');
    assert.equal(transfers[0]['Amount'], 300);
    assert.equal(transfers[0]['Notes'], 'Float');

    // 5. Fixed-debit manual entry from bank.html (which sends entryType + hidden default direction:'credit')
    //    MUST debit the bank account, NOT credit it!
    const charge = await addOwnerBankManualEntry(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        bankAccountId: bank.id,
        entryType: 'Bank Charge',
        direction: 'credit', // hidden select default in bank.html
        amount: '50',
        date: '2026-11-30',
        description: 'SMS fee',
      },
    });
    assert.equal(charge.status, 'created');
    // DBBL Main: 2000 - 300 (transfer) - 50 (Bank Charge debit) = 1650 (165000 paisa)
    assert.equal(
      h.sqlite.prepare(`SELECT current_balance_paisa FROM owner_bank_accounts WHERE account_id=?`).get(bank.id).current_balance_paisa,
      165000,
      'Bank Charge must debit the account even when UI submits hidden direction=credit'
    );
    const ledger = await readOwnerBankLedger(h.shopDb, { bankAccountId: bank.id });
    const chargeRow = ledger.data.entries.find(e => e.entryId === charge.entryId);
    assert.equal(chargeRow.type, 'Bank Charge');
    assert.equal(chargeRow.debit, 50);
    assert.equal(chargeRow.credit, 0);

    // Fixed-credit entry ignores stale direction:'debit'
    const interest = await addOwnerBankManualEntry(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        bankAccountId: bank.id,
        entryType: 'Interest Received',
        direction: 'debit',
        amount: '25',
        date: '2026-11-30',
      },
    });
    assert.equal(interest.status, 'created');
    assert.equal(
      h.sqlite.prepare(`SELECT current_balance_paisa FROM owner_bank_accounts WHERE account_id=?`).get(bank.id).current_balance_paisa,
      167500,
      'Interest Received must always credit the account'
    );

    // 'Bank Adjustment' (direction: 'either') honors explicit direction:'debit'
    const adj = await addOwnerBankManualEntry(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        bankAccountId: bank.id,
        entryType: 'Bank Adjustment',
        direction: 'debit',
        amount: '15',
        date: '2026-11-30',
      },
    });
    assert.equal(adj.status, 'created');
    assert.equal(
      h.sqlite.prepare(`SELECT current_balance_paisa FROM owner_bank_accounts WHERE account_id=?`).get(bank.id).current_balance_paisa,
      166000
    );

    h.assertIntegrity();
  } finally {
    h.close();
  }
});
