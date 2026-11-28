import test from 'node:test';
import assert from 'node:assert/strict';
import { openRealOwnerShopDb } from './fixtures/m03-owner-real-sqlite-harness.mjs';
import {
  addOwnerBankAccount,
  setOwnerBankAccountStatus,
  readOwnerUnifiedCashBook,
} from '../src/db/m03-owner-bank-cash.js';
import {
  readOwnerCashSession,
  closeOwnerCashSession,
} from '../src/db/m03-owner-mvp-purchase.js';
import {
  readOwnerExpenseBootstrap,
  addOwnerExpense,
  updateOwnerExpense,
  readOwnerFinanceBootstrap,
  addOwnerFinancePerson,
  addOwnerFinanceTransaction,
  readOwnerFinanceLedger,
} from '../src/db/m03-owner-expense-finance.js';

test('PR 3.2 RED/GREEN: Expense and Finance bootstraps load real active bank accounts', async () => {
  const h = await openRealOwnerShopDb();
  try {
    const b1 = await addOwnerBankAccount(h.scope, {
      token: h.token,
      payload: { accountName: 'Main DBBL', bankName: 'DBBL', accountType: 'Bank', openingBalance: '5000' },
    });
    const b2 = await addOwnerBankAccount(h.scope, {
      token: h.token,
      payload: { accountName: 'Inactive MFS', bankName: 'bKash', accountType: 'MFS', openingBalance: '100' },
    });
    assert.equal((await setOwnerBankAccountStatus(h.scope, { token: h.token, bankAccountId: b2.id, status: 'Inactive' })).status, 'updated');

    const expBoot = await readOwnerExpenseBootstrap(h.shopDb);
    assert.equal(expBoot.bankAccounts.length, 1);
    assert.equal(expBoot.bankAccounts[0].id, b1.id);
    assert.equal(expBoot.bankAccounts[0].currentBalance, 5000);

    const finBoot = await readOwnerFinanceBootstrap(h.shopDb);
    assert.equal(finBoot.bankAccounts.length, 1);
    assert.equal(finBoot.bankAccounts[0].id, b1.id);
    h.assertIntegrity();
  } finally { h.close(); }
});

test('PR 3.2 RED/GREEN: Cash Expense requires Open session & drawer funds, posts owner_cash_book atomically, and reconciles Close Day', async () => {
  const h = await openRealOwnerShopDb();
  try {
    // No Open Cash Session -> session-required, zero expense rows.
    const noSess = await addOwnerExpense(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: { categoryName: 'Utilities', amount: '200', paymentMethod: 'Cash', date: '2026-11-28' },
    });
    assert.equal(noSess.status, 'session-required');
    assert.equal(h.sqlite.prepare(`SELECT COUNT(*) AS n FROM owner_expenses`).get().n, 0);

    // Open session with 0 drawer -> insufficient-drawer, atomic rollback leaves 0 expense & 0 cash rows.
    h.seedProduct();
    h.seedSupplier();
    const cs = h.seedOpenCashSession();
    const noFunds = await addOwnerExpense(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: { categoryName: 'Utilities', amount: '200', paymentMethod: 'Cash', date: '2026-11-28' },
    });
    assert.equal(noFunds.status, 'insufficient-drawer');
    assert.equal(h.sqlite.prepare(`SELECT COUNT(*) AS n FROM owner_expenses`).get().n, 0);
    assert.equal(h.sqlite.prepare(`SELECT COUNT(*) AS n FROM owner_cash_book`).get().n, 0);

    // Fund drawer via Cash Sale (2 * 520 = 1040.00).
    h.seedCreditPurchase({ cashSequence: cs });
    h.seedCashSale({ cashSequence: cs, lotSequence: 1 });

    // Cash Expense of 240.00 succeeds and posts to owner_cash_book.
    const exp = await addOwnerExpense(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: { categoryName: 'Utilities', amount: '240', paymentMethod: 'Cash', date: '2026-11-28', notes: 'DESCO' },
    });
    assert.equal(exp.status, 'created');
    const cb = await readOwnerUnifiedCashBook(h.shopDb, { sessionSequence: cs });
    assert.equal(cb.entries.length, 1);
    assert.equal(cb.entries[0].sourceModule, 'Expense');
    assert.equal(cb.entries[0].sourceId, exp.expenseId);
    assert.equal(cb.outPaisa, 24000);

    // Update expense down from 240 to 190 -> posts +50.00 Cash credit delta.
    const updDown = await updateOwnerExpense(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, expenseId: exp.expenseId,
      payload: { categoryName: 'Utilities', amount: '190', notes: 'Rebate applied' },
    });
    assert.equal(updDown.status, 'updated');
    const sessAfter = await readOwnerCashSession(h.shopDb);
    assert.equal(sessAfter.expectedCash, 850); // 1040 - 240 + 50 = 850

    // Close Day reconciles exactly at 850.00 with 0 variance.
    const closed = await closeOwnerCashSession(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      operationId: '99999999-9999-4999-8999-999999999999',
      countedCash: '850', notes: 'Reconciled with expense + update',
    });
    assert.equal(closed.status, 'closed');
    assert.equal(closed.variance, 0);
    h.assertIntegrity();
  } finally { h.close(); }
});

test('PR 3.2 RED/GREEN: Bank Expense validates active account and atomically posts owner_bank_book & balance deltas on create/update', async () => {
  const h = await openRealOwnerShopDb();
  try {
    const b1 = await addOwnerBankAccount(h.scope, {
      token: h.token,
      payload: { accountName: 'Bank A', bankName: 'DBBL', accountType: 'Bank', openingBalance: '5000' },
    });
    const b2 = await addOwnerBankAccount(h.scope, {
      token: h.token,
      payload: { accountName: 'Bank B', bankName: 'Brac', accountType: 'Bank', openingBalance: '3000' },
    });
    const bInactive = await addOwnerBankAccount(h.scope, {
      token: h.token,
      payload: { accountName: 'Closed Bank', bankName: 'Old', accountType: 'Bank', openingBalance: '1000' },
    });
    await setOwnerBankAccountStatus(h.scope, { token: h.token, bankAccountId: bInactive.id, status: 'Inactive' });

    // Inactive bank account fails closed with zero rows committed.
    const badBank = await addOwnerExpense(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: { categoryName: 'Rent', amount: '500', paymentMethod: 'Bank', bankAccountId: bInactive.id, date: '2026-11-28' },
    });
    assert.equal(badBank.status, 'conflict');
    assert.equal(h.sqlite.prepare(`SELECT COUNT(*) AS n FROM owner_expenses`).get().n, 0);
    assert.equal(h.sqlite.prepare(`SELECT COUNT(*) AS n FROM owner_bank_book`).get().n, 0);

    // Active bank expense of 1200.00 debits Bank A: 5000 -> 3800.
    const exp = await addOwnerExpense(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: { categoryName: 'Rent', amount: '1200', paymentMethod: 'Bank', bankAccountId: b1.id, date: '2026-11-28' },
    });
    assert.equal(exp.status, 'created');
    assert.equal(h.sqlite.prepare(`SELECT current_balance_paisa FROM owner_bank_accounts WHERE account_id=?`).get(b1.id).current_balance_paisa, 380000);

    // Switch expense from Bank A (1200) to Bank B (1500): Bank A restored to 5000, Bank B debited to 1500.
    const updSwitch = await updateOwnerExpense(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, expenseId: exp.expenseId,
      payload: { categoryName: 'Rent', amount: '1500', paymentMethod: 'Bank', bankAccountId: b2.id },
    });
    assert.equal(updSwitch.status, 'updated');
    assert.equal(h.sqlite.prepare(`SELECT current_balance_paisa FROM owner_bank_accounts WHERE account_id=?`).get(b1.id).current_balance_paisa, 500000);
    assert.equal(h.sqlite.prepare(`SELECT current_balance_paisa FROM owner_bank_accounts WHERE account_id=?`).get(b2.id).current_balance_paisa, 150000);
    h.assertIntegrity();
  } finally { h.close(); }
});

test('PR 3.2 RED/GREEN: Finance enforces 9 canonical types, isolates Opening non-cash, posts Cash/Bank atomically, and computes signed gross role balances', async () => {
  const h = await openRealOwnerShopDb();
  try {
    const b1 = await addOwnerBankAccount(h.scope, {
      token: h.token,
      payload: { accountName: 'Corp Bank', bankName: 'DBBL', accountType: 'Bank', openingBalance: '20000' },
    });
    const person = await addOwnerFinancePerson(h.scope, {
      token: h.token,
      payload: { name: 'Karim Partner', roles: ['Owner', 'Lender', 'Borrower'], phone: '01811000099' },
    });
    assert.equal(person.status, 'created');

    // Unknown type or role mismatch is rejected cleanly.
    const badType = await addOwnerFinanceTransaction(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: { personId: person.id, roleType: 'Lender', type: 'Made Up Type', amount: '100', date: '2026-11-28' },
    });
    assert.equal(badType.status, 'invalid');
    const roleMismatch = await addOwnerFinanceTransaction(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: { personId: person.id, roleType: 'Owner', type: 'Loan Received', amount: '100', date: '2026-11-28' },
    });
    assert.equal(roleMismatch.status, 'invalid');

    // Opening balances succeed WITHOUT an Open Cash Session and post ZERO Cash/Bank entries.
    const opOwner = await addOwnerFinanceTransaction(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: { personId: person.id, roleType: 'Owner', type: 'Opening Owner Capital', amount: '10000', date: '2026-11-28' },
    });
    assert.equal(opOwner.status, 'created');
    const opLoan = await addOwnerFinanceTransaction(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: { personId: person.id, roleType: 'Lender', type: 'Opening Loan', amount: '5000', date: '2026-11-28' },
    });
    assert.equal(opLoan.status, 'created');
    assert.equal(h.sqlite.prepare(`SELECT COUNT(*) AS n FROM owner_cash_book`).get().n, 0);
    assert.equal(h.sqlite.prepare(`SELECT COUNT(*) AS n FROM owner_bank_book`).get().n, 0);

    // Current-day Cash Loan Received requires Open Cash Session.
    const noSess = await addOwnerFinanceTransaction(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: { personId: person.id, roleType: 'Lender', type: 'Loan Received', amount: '8000', paymentMethod: 'Cash', date: '2026-11-28' },
    });
    assert.equal(noSess.status, 'session-required');

    const cs = h.seedOpenCashSession();

    // Cash In: Owner Investment +4000, Loan Received +6000 -> drawer has 10000.
    assert.equal((await addOwnerFinanceTransaction(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: { personId: person.id, roleType: 'Owner', type: 'Owner Investment', amount: '4000', paymentMethod: 'Cash', date: '2026-11-28' },
    })).status, 'created');
    assert.equal((await addOwnerFinanceTransaction(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: { personId: person.id, roleType: 'Lender', type: 'Loan Received', amount: '6000', paymentMethod: 'Cash', date: '2026-11-28' },
    })).status, 'created');

    // Cash Out: Owner Withdrawal -1500, Loan Repayment -2000, Borrower Loan -3000 -> drawer = 10000 - 6500 = 3500.
    assert.equal((await addOwnerFinanceTransaction(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: { personId: person.id, roleType: 'Owner', type: 'Owner Withdrawal', amount: '1500', paymentMethod: 'Cash', date: '2026-11-28' },
    })).status, 'created');
    assert.equal((await addOwnerFinanceTransaction(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: { personId: person.id, roleType: 'Lender', type: 'Loan Repayment', amount: '2000', paymentMethod: 'Cash', date: '2026-11-28' },
    })).status, 'created');
    assert.equal((await addOwnerFinanceTransaction(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: { personId: person.id, roleType: 'Borrower', type: 'Borrower Loan', amount: '3000', paymentMethod: 'Cash', date: '2026-11-28' },
    })).status, 'created');

    // Bank In: Borrower Repayment +1000 into Corp Bank -> bank balance 20000 -> 21000.
    assert.equal((await addOwnerFinanceTransaction(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: { personId: person.id, roleType: 'Borrower', type: 'Borrower Repayment', amount: '1000', paymentMethod: 'Bank', bankAccountId: b1.id, date: '2026-11-28' },
    })).status, 'created');
    assert.equal(h.sqlite.prepare(`SELECT current_balance_paisa FROM owner_bank_accounts WHERE account_id=?`).get(b1.id).current_balance_paisa, 2100000);

    // Cash Session expected must be exactly 3500.00 (no opening balances leaked into drawer).
    const sess = await readOwnerCashSession(h.shopDb);
    assert.equal(sess.expectedCash, 3500);

    // Signed gross role balances (no cross-role netting!):
    // Owner: 10000 (Opening) + 4000 (Invest) - 1500 (Withdraw) = 12500
    // Lender: 5000 (Opening) + 6000 (Received) - 2000 (Repaid) = 9000
    // Borrower: 3000 (Given) - 1000 (Repaid) = 2000
    const ledger = await readOwnerFinanceLedger(h.shopDb, { personId: person.id });
    assert.equal(ledger.roleTotals.Owner, 12500);
    assert.equal(ledger.roleTotals.Lender, 9000);
    assert.equal(ledger.roleTotals.Borrower, 2000);
    assert.equal(ledger.ownerCapital, 12500);
    assert.equal(ledger.outstandingLoan, 9000);
    assert.equal(ledger.borrowerReceivable, 2000);
    h.assertIntegrity();
  } finally { h.close(); }
});

test('PR 3.2 RED/GREEN: Finance enforces person role membership, non-netting multi-person buckets, and HTTP 409 route mapping', async () => {
  const { registerOwnerExpenseFinanceRoutes } = await import('../src/modules/m08-owner-expense-finance-routes.js');
  const h = await openRealOwnerShopDb();
  try {
    const cs = h.seedOpenCashSession();
    const pA = await addOwnerFinancePerson(h.scope, {
      token: h.token,
      payload: { name: 'Partner A', roles: ['Owner'] },
    });
    const pB = await addOwnerFinancePerson(h.scope, {
      token: h.token,
      payload: { name: 'Partner B', roles: ['Owner'] },
    });
    assert.equal(pA.status, 'created');
    assert.equal(pB.status, 'created');

    // Partner A holds only Owner role -> Lender transaction rejected with invalid.
    const wrongRole = await addOwnerFinanceTransaction(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: { personId: pA.id, roleType: 'Lender', type: 'Loan Received', amount: '500', paymentMethod: 'Cash', date: '2026-11-28' },
    });
    assert.equal(wrongRole.status, 'invalid');

    // Partner A invests +10000 Cash; Partner B withdraws -2000 Cash -> non-netting buckets:
    // ownerCapital = 10000, ownerAdvance = 2000 (never netted to 8000!).
    assert.equal((await addOwnerFinanceTransaction(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: { personId: pA.id, roleType: 'Owner', type: 'Owner Investment', amount: '10000', paymentMethod: 'Cash', date: '2026-11-28' },
    })).status, 'created');
    assert.equal((await addOwnerFinanceTransaction(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: { personId: pB.id, roleType: 'Owner', type: 'Owner Withdrawal', amount: '2000', paymentMethod: 'Cash', date: '2026-11-28' },
    })).status, 'created');

    const led = await readOwnerFinanceLedger(h.shopDb);
    assert.equal(led.ownerCapital, 10000);
    assert.equal(led.ownerAdvance, 2000);
    assert.equal(led.personBalances[pA.id].owner, 10000);
    assert.equal(led.personBalances[pB.id].owner, -2000);

    // HTTP route maps insufficient-drawer to 409 with structured code.
    const routes = new Map();
    const app = {
      get(path, ...handlers) { routes.set('GET ' + path, handlers); },
      post(path, ...handlers) { routes.set('POST ' + path, handlers); },
    };
    const env = { OWNER_EXPENSE_FINANCE_ENABLED: 'true', OWNER_WRITE_GRANTS_ENABLED: 'true' };
    registerOwnerExpenseFinanceRoutes(app, {
      protectLogin: async (c, next) => { c.env = env; return next(); },
      limitBody: async (_c, next) => next(),
      currentOwnerContext: async () => ({ token: h.token, ownerSubject: h.ownerSubject, scope: h.scope }),
    });
    const invoke = async (method, path, body) => {
      const handlers = routes.get(method + ' ' + path);
      const c = {
        env,
        req: {
          header: n => (n.toLowerCase() === 'content-type' ? 'application/json' : undefined),
          param: () => '',
          json: async () => body,
        },
        json: (payload, status = 200) => ({ status, body: payload }),
        notFound: () => ({ status: 404, body: null }),
      };
      let i = 0;
      const next = async () => (handlers[i] ? handlers[i++](c, next) : undefined);
      return next();
    };
    const overExp = await invoke('POST', '/api/owner/expenses', {
      categoryName: 'Rent', amount: '99999', paymentMethod: 'Cash', date: '2026-11-28',
    });
    assert.equal(overExp.status, 409);
    assert.equal(overExp.body.code, 'insufficient-drawer');

    // Drawer remains exact at 8000.00 (10000 - 2000).
    assert.equal((await readOwnerCashSession(h.shopDb)).expectedCash, 8000);
    assert.ok(cs >= 1);
    h.assertIntegrity();
  } finally { h.close(); }
});
