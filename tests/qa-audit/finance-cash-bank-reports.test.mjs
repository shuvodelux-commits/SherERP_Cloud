import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { openRealOwnerShopDb } from '../fixtures/m03-owner-real-sqlite-harness.mjs';
import { openOwnerCashSession, closeOwnerCashSession } from '../../src/db/m03-owner-mvp-purchase.js';
import {
  addOwnerBankAccount,
  transferOwnerBankAccounts,
  addOwnerBankManualEntry,
  reverseOwnerBankEntry,
  readOwnerBankLedger,
} from '../../src/db/m03-owner-bank-cash.js';
import {
  addOwnerExpenseCategory,
  addOwnerExpensePayee,
  addOwnerExpense,
  updateOwnerExpense,
  addOwnerFinancePerson,
  addOwnerFinanceTransaction,
  readOwnerFinanceLedger,
} from '../../src/db/m03-owner-expense-finance.js';
import { deleteOwnerRecord } from '../../src/db/m03-owner-delete-engine.js';
import {
  createOwnerCheque,
  transitionOwnerChequeStatus,
  readOwnerCheques,
} from '../../src/db/m08-owner-cheques.js';
import { loadOwnerOperationalSnapshot } from '../../src/db/m03-owner-analytics-snapshot.js';

const EXTRA_MIGRATIONS = [
  'staging-migrations/shop-owner-write/0030_owner_staff_auth_sessions.sql',
  'staging-migrations/shop-owner-write/0031_owner_warranty_and_serials.sql',
  'staging-migrations/shop-owner-write/0032_owner_import_and_purchase_drafts.sql',
  'staging-migrations/shop-owner-write/0033_owner_audit_recycle_and_alerts.sql',
  'staging-migrations/shop-owner-write/0034_owner_full_transactions_v2.sql',
  'staging-migrations/shop-owner-write/0035_owner_quotations_and_cheques.sql',
];

async function openFullShop() {
  const h = await openRealOwnerShopDb({ includeExpenseCategories: true });
  for (const file of EXTRA_MIGRATIONS) {
    h.sqlite.exec(readFileSync(file, 'utf8'));
  }
  return h;
}

function withAsyncInterleaving(scope) {
  const inner = scope.shopDb;
  const wrapStmt = (st) => ({
    bind(...args) { return wrapStmt(st.bind(...args)); },
    async first() { await new Promise(r => setTimeout(r, 1)); return st.first(); },
    async all() { await new Promise(r => setTimeout(r, 1)); return st.all(); },
    async run() { await new Promise(r => setTimeout(r, 1)); return st.run(); },
    _exec() { return st._exec(); },
  });
  return {
    ...scope,
    shopDb: {
      prepare(sql) { return wrapStmt(inner.prepare(sql)); },
      async batch(stmts) { await new Promise(r => setTimeout(r, 1)); return inner.batch(stmts); },
    },
  };
}

const getBankBalancePaisa = (h, accId) =>
  Number(h.sqlite.prepare('SELECT current_balance_paisa FROM owner_bank_accounts WHERE account_id=?').get(accId)?.current_balance_paisa ?? 0);
const getCashBookNetPaisa = (h) =>
  Number(h.sqlite.prepare('SELECT COALESCE(SUM(credit_paisa - debit_paisa), 0) AS net FROM owner_cash_book').get()?.net ?? 0);

test('QA-FIN-01: Expense create (Cash & Bank), edit, delete & double-delete guard with exact cash/bank reconciliation', async () => {
  const h = await openFullShop();
  try {
    const csRes = await openOwnerCashSession(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      operationId: crypto.randomUUID(),
      openingCash: '5000',
      notes: 'Expense test',
    });
    assert.equal(csRes.status, 'started');

    const bank = await addOwnerBankAccount(h.scope, {
      token: h.token,
      payload: { accountName: 'Op Bank', bankName: 'DBBL', accountType: 'Bank', openingBalance: '10000' },
    });
    assert.equal(bank.status, 'created');

    const cat = await addOwnerExpenseCategory(h.scope, { token: h.token, payload: { name: 'Shop Rent' } });
    assert.equal(cat.status, 'created');
    const payee = await addOwnerExpensePayee(h.scope, {
      token: h.token,
      payload: { name: 'Landlord Karim', phone: '01711009988' },
    });
    assert.equal(payee.status, 'created');

    // Cash expense 1200 -> cashBook -1200
    const e1 = await addOwnerExpense(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        category: 'Shop Rent',
        payeeId: payee.id,
        amount: '1200',
        paymentMethod: 'Cash',
        date: '2026-11-28',
        description: 'Nov rent part 1',
      },
    });
    assert.equal(e1.status, 'created');
    assert.equal(getCashBookNetPaisa(h), -120000);

    // Bank expense 2500 -> bank 7500
    const e2 = await addOwnerExpense(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        category: 'Shop Rent',
        payeeId: payee.id,
        amount: '2500',
        paymentMethod: 'Bank',
        bankAccountId: bank.id,
        date: '2026-11-28',
        description: 'Nov rent part 2',
      },
    });
    assert.equal(e2.status, 'created');
    assert.equal(getBankBalancePaisa(h, bank.id), 750000);

    // Edit cash expense from 1200 to 1500 -> cashBook -1500
    const upd = await updateOwnerExpense(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      expenseId: e1.expenseId,
      payload: {
        category: 'Shop Rent',
        payeeId: payee.id,
        amount: '1500',
        paymentMethod: 'Cash',
        date: '2026-11-28',
        description: 'Nov rent adjusted',
      },
    });
    assert.equal(upd.status, 'updated');
    assert.equal(getCashBookNetPaisa(h), -150000);

    // Delete cash expense e1 via delete engine -> cashBook back to 0
    const del1 = await deleteOwnerRecord(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      moduleKey: 'expense',
      recordId: e1.expenseId,
      reason: 'Duplicate expense',
    });
    assert.equal(del1.status, 'deleted');
    assert.equal(getCashBookNetPaisa(h), 0);

    // Double delete e1 MUST conflict and NOT change cash book
    const del1Again = await deleteOwnerRecord(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      moduleKey: 'expense',
      recordId: e1.expenseId,
      reason: 'Double delete',
    });
    assert.equal(del1Again.status, 'conflict');
    assert.equal(getCashBookNetPaisa(h), 0);

    // Delete bank expense e2 -> bank back to 10000
    const del2 = await deleteOwnerRecord(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      moduleKey: 'expense',
      recordId: e2.expenseId,
      reason: 'Reverse bank expense',
    });
    assert.equal(del2.status, 'deleted');
    assert.equal(getBankBalancePaisa(h, bank.id), 1000000);

    h.assertIntegrity();
  } finally { h.close(); }
});

test('QA-FIN-02: Finance role separation (Owner Equity vs Lender Debt vs Borrower Receivable) — no auto-netting', async () => {
  const h = await openFullShop();
  try {
    await openOwnerCashSession(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      operationId: crypto.randomUUID(),
      openingCash: '2000',
      notes: 'Finance roles',
    });

    const ownerP = await addOwnerFinancePerson(h.scope, {
      token: h.token,
      payload: { name: 'Mr. Owner', roles: ['Owner'], phone: '01711111111' },
    });
    const lenderP = await addOwnerFinancePerson(h.scope, {
      token: h.token,
      payload: { name: 'Bank Lender', roles: ['Lender'], phone: '01722222222' },
    });
    const borrowerP = await addOwnerFinancePerson(h.scope, {
      token: h.token,
      payload: { name: 'Staff Borrower', roles: ['Borrower'], phone: '01733333333' },
    });
    assert.equal(ownerP.status, 'created');
    assert.equal(lenderP.status, 'created');
    assert.equal(borrowerP.status, 'created');

    // Cross-role mismatch MUST be rejected (Owner equity cannot be posted as Lender debt)
    const crossRole = await addOwnerFinanceTransaction(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: { personId: ownerP.id, roleType: 'Owner', type: 'Loan Received', amount: '5000', paymentMethod: 'Cash', date: '2026-11-28' },
    });
    assert.equal(crossRole.status, 'invalid');

    // Owner puts in 5000 capital -> Cash +5000
    const t1 = await addOwnerFinanceTransaction(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: { personId: ownerP.id, roleType: 'Owner', type: 'Owner Investment', amount: '5000', paymentMethod: 'Cash', date: '2026-11-28' },
    });
    assert.equal(t1.status, 'created');
    assert.equal(getCashBookNetPaisa(h), 500000);

    // Lender gives 3000 loan -> Cash +8000
    const t2 = await addOwnerFinanceTransaction(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: { personId: lenderP.id, roleType: 'Lender', type: 'Loan Received', amount: '3000', paymentMethod: 'Cash', date: '2026-11-28' },
    });
    assert.equal(t2.status, 'created');
    assert.equal(getCashBookNetPaisa(h), 800000);

    // Give 1000 loan to Borrower -> Cash +7000
    const t3 = await addOwnerFinanceTransaction(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: { personId: borrowerP.id, roleType: 'Borrower', type: 'Borrower Loan', amount: '1000', paymentMethod: 'Cash', date: '2026-11-28' },
    });
    assert.equal(t3.status, 'created');
    assert.equal(getCashBookNetPaisa(h), 700000);

    // Verify finance ledger sees all 3 separate transactions and cash balance reconciles (2000 opening + 7000 net = 9000)
    const finLed = await readOwnerFinanceLedger(h.shopDb);
    const finRows = Array.isArray(finLed) ? finLed : (finLed?.rows ?? finLed?.transactions ?? []);
    assert.equal(finRows.length, 3);
    const snap = await loadOwnerOperationalSnapshot(h.shopDb, { today: '2026-11-28' });
    assert.equal(snap.financeSummary.ownerCapital, 5000);
    assert.equal(snap.financeSummary.outstandingLoan, 3000);
    assert.equal(snap.financeSummary.borrowerReceivable, 1000);
    assert.equal(snap.daybookSnapshot.financeTransactions.length, 3);

    h.assertIntegrity();
  } finally { h.close(); }
});

test('QA-FIN-03: Bank transfers, manual entry, and concurrent bank reversal guard under D1 async interleaving', async () => {
  const h = await openFullShop();
  try {
    const b1 = await addOwnerBankAccount(h.scope, {
      token: h.token,
      payload: { accountName: 'Account A', bankName: 'DBBL', accountType: 'Bank', openingBalance: '5000' },
    });
    const b2 = await addOwnerBankAccount(h.scope, {
      token: h.token,
      payload: { accountName: 'Account B', bankName: 'bKash', accountType: 'MFS', openingBalance: '1000' },
    });

    // Same-account transfer MUST be invalid
    const selfXfer = await transferOwnerBankAccounts(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: { fromAccountId: b1.id, toAccountId: b1.id, amount: '500', date: '2026-11-28' },
    });
    assert.equal(selfXfer.status, 'invalid');

    // Valid transfer 1500: A -> 3500, B -> 2500
    const xfer = await transferOwnerBankAccounts(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: { fromAccountId: b1.id, toAccountId: b2.id, amount: '1500', date: '2026-11-28' },
    });
    assert.equal(xfer.status, 'created');
    assert.equal(getBankBalancePaisa(h, b1.id), 350000);
    assert.equal(getBankBalancePaisa(h, b2.id), 250000);

    // Manual credit 1000 to A -> 4500
    const man = await addOwnerBankManualEntry(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: { bankAccountId: b1.id, direction: 'credit', amount: '1000', date: '2026-11-28', note: 'Deposit' },
    });
    assert.equal(man.status, 'created');
    assert.equal(getBankBalancePaisa(h, b1.id), 450000);

    // Concurrent double-reversal of manual entry under async interleaving -> MUST reverse EXACTLY ONCE (A -> 3500)
    const asyncScope = withAsyncInterleaving(h.scope);
    const [r1, r2] = await Promise.all([
      reverseOwnerBankEntry(asyncScope, { token: h.token, ownerSubject: h.ownerSubject, entryId: man.entryId, reason: 'Rev A' }),
      reverseOwnerBankEntry(asyncScope, { token: h.token, ownerSubject: h.ownerSubject, entryId: man.entryId, reason: 'Rev B' }),
    ]);
    assert.deepEqual([r1.status, r2.status].sort(), ['conflict', 'reversed']);
    assert.equal(getBankBalancePaisa(h, b1.id), 350000);

    // Bank ledger running balance MUST match account balance
    const ledA = await readOwnerBankLedger(h.shopDb, { bankAccountId: b1.id });
    assert.equal(ledA.data.closingBalance, 3500);
    assert.equal(ledA.data.entries.at(-1).balance, 3500);

    h.assertIntegrity();
  } finally { h.close(); }
});

test('QA-FIN-04: Cheque lifecycle transitions (valid & invalid) and BUG — concurrent double-Clear doubles bank balance', async () => {
  const h = await openFullShop();
  try {
    const bank = await addOwnerBankAccount(h.scope, {
      token: h.token,
      payload: { accountName: 'Cheque Bank', bankName: 'City', accountType: 'Bank', openingBalance: '1000' },
    });
    const chq = await createOwnerCheque(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'qa-chq-01',
        direction: 'Received',
        chequeNumber: 'CHQ-9901',
        bankName: 'City Bank',
        partyName: 'Client X',
        amount: 2000,
        depositAccountId: bank.id,
        chequeDate: '2026-11-28',
      },
    });
    assert.equal(chq.status, 'created');
    assert.equal(getBankBalancePaisa(h, bank.id), 100000); // Not cleared yet

    // Invalid transition Received -> Stopped (Stopped is only for Issued)
    const badTrans = await transitionOwnerChequeStatus(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      chequeId: chq.chequeId,
      nextStatus: 'Stopped',
    });
    assert.equal(badTrans.status, 'conflict');

    // Concurrent double-Clear under D1 async interleaving -> MUST credit bank ONCE (+2000 -> 3000), NOT twice (5000)!
    const asyncScope = withAsyncInterleaving(h.scope);
    const [c1, c2] = await Promise.all([
      transitionOwnerChequeStatus(asyncScope, { token: h.token, ownerSubject: h.ownerSubject, chequeId: chq.chequeId, nextStatus: 'Cleared' }),
      transitionOwnerChequeStatus(asyncScope, { token: h.token, ownerSubject: h.ownerSubject, chequeId: chq.chequeId, nextStatus: 'Cleared' }),
    ]);
    assert.deepEqual([c1.status, c2.status].sort(), ['conflict', 'updated'], `Expected one updated and one conflict, got ${c1.status} and ${c2.status}`);
    assert.equal(getBankBalancePaisa(h, bank.id), 300000, 'Concurrent cheque Clear doubled bank account balance!');
  } finally { h.close(); }
});

test('QA-FIN-05: Cash Session double-open blocked & close with exact expected cash reconciliation', async () => {
  const h = await openFullShop();
  try {
    const s1 = await openOwnerCashSession(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      operationId: crypto.randomUUID(),
      openingCash: '1000',
      notes: 'Day 1',
    });
    assert.equal(s1.status, 'started');

    // Second open while already open MUST fail
    const s2 = await openOwnerCashSession(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      operationId: crypto.randomUUID(),
      openingCash: '1000',
      notes: 'Duplicate open',
    });
    assert.notEqual(s2.status, 'started');

    // Close day with exact counted cash 1000 -> variance 0
    const close = await closeOwnerCashSession(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      operationId: crypto.randomUUID(),
      countedCash: '1000',
      notes: 'All good',
    });
    assert.equal(close.status, 'closed');
    h.assertIntegrity();
  } finally { h.close(); }
});
