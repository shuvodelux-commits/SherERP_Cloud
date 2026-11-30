import test from 'node:test';
import assert from 'node:assert/strict';
import { openRealOwnerShopDb } from './fixtures/m03-owner-real-sqlite-harness.mjs';
import {
  addOwnerExpenseCategory,
  addOwnerExpensePayee,
  readOwnerExpenseLedger,
  addOwnerFinancePerson,
  setOwnerFinancePersonStatus,
  readOwnerFinanceBootstrap,
  readOwnerFinanceLedger,
} from '../src/db/m03-owner-expense-finance.js';

test('T19 RED/GREEN: readOwnerExpenseLedger pushes filters before LIMIT 1001, computes unbounded SQL totals, and matches expenseList.html contract', async () => {
  const h = await openRealOwnerShopDb();
  try {
    const catOld = await addOwnerExpenseCategory(h.scope, { token: h.token, payload: { name: 'Legacy Rent' } });
    const catNew = await addOwnerExpenseCategory(h.scope, { token: h.token, payload: { name: 'Daily Tea' } });
    const payOld = await addOwnerExpensePayee(h.scope, { token: h.token, payload: { name: 'Landlord' } });
    const payNew = await addOwnerExpensePayee(h.scope, { token: h.token, payload: { name: 'Tea Stall' } });
    assert.equal(catOld.status, 'created');
    assert.equal(payOld.status, 'created');

    const ins = h.sqlite.prepare(`
      INSERT INTO owner_expenses(
        expense_id, expense_date, category_id, category_name, payee_id, payee_name,
        amount_paisa, payment_method, bank_account_id, reference_text, notes_text,
        status, actor_id, created_at_ms, updated_at_ms
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, '', ?, ?, 'Active', 'google:owner-test-1', ?, ?)
    `);
    const baseMs = Date.UTC(2026, 9, 1);
    // 3 older rows on 2026-10-01 of 100.00 each (300.00 total)
    for (let i = 1; i <= 3; i++) {
      ins.run(
        'EXP-OLD-' + String(i).padStart(4, '0'),
        '2026-10-01',
        catOld.id, 'Legacy Rent',
        payOld.id, 'Landlord',
        10000, 'Bank', 'RENT-' + i, 'October rent ' + i,
        baseMs + i, baseMs + i
      );
    }
    // 1,002 newer rows on 2026-11-15 of 10.00 each (10,020.00 total)
    for (let i = 1; i <= 1002; i++) {
      ins.run(
        'EXP-NEW-' + String(i).padStart(4, '0'),
        '2026-11-15',
        catNew.id, 'Daily Tea',
        payNew.id, 'Tea Stall',
        1000, 'Cash', 'TEA-' + i, 'Snacks',
        baseMs + 10_000 + i, baseMs + 10_000 + i
      );
    }

    // 1. Unfiltered read (>1,000 rows): hasMore=true, unbounded SQL totals = 10,320.00, UI keys present
    const full = await readOwnerExpenseLedger(h.shopDb, {});
    assert.equal(full.hasMore, true, 'Unfiltered >1,000 expenses must set hasMore=true');
    assert.equal(full.expenses.length, 1000);
    assert.equal(full.rows.length, 1000, 'rows alias must match expenses for expenseList.html');
    assert.equal(full.totalExpense, 10320, 'totalExpense must reflect unbounded SQL sum, not truncated window');
    assert.equal(full.filteredTotal, 10320, 'filteredTotal must reflect unbounded SQL sum');
    assert.equal(full.totalAmount, 10320, 'totalAmount must stay aligned with filteredTotal');
    assert.equal(full.currencySymbol, '৳');
    assert.ok(Array.isArray(full.categories) && full.categories.length >= 2);
    assert.ok(Array.isArray(full.payees) && full.payees.length >= 2);
    assert.ok(Array.isArray(full.paymentMethods) && full.paymentMethods.includes('Cash'));
    assert.equal(full.rows[0].category, 'Daily Tea');
    assert.equal(full.rows[0].referenceNo, 'TEA-1002');
    assert.equal(full.rows[0].runningTotal, 10320, 'Newest row runningTotal must equal cumulative total');

    // 2. Date-range pushdown finds the 3 older rows dropped by naive LIMIT 1000
    const octOnly = await readOwnerExpenseLedger(h.shopDb, { dateFrom: '2026-10-01', dateTo: '2026-10-01' });
    assert.equal(octOnly.hasMore, false);
    assert.equal(octOnly.rows.length, 3, 'SQL date filter pushdown must return older rows outside newest 1,000');
    assert.equal(octOnly.filteredTotal, 300);
    assert.equal(octOnly.totalAmount, 300);
    assert.equal(octOnly.totalExpense, 10320);
    assert.equal(octOnly.rows[0].expenseId, 'EXP-OLD-0003');
    assert.equal(octOnly.rows[0].runningTotal, 300);
    assert.equal(octOnly.rows[2].runningTotal, 100);

    // 3. Category / payee / paymentMethod / query filters also push down before LIMIT 1001
    const byPayee = await readOwnerExpenseLedger(h.shopDb, {
      categoryId: catOld.id,
      payeeId: payOld.id,
      paymentMethod: 'Bank',
      query: 'rent 2',
    });
    assert.equal(byPayee.rows.length, 1);
    assert.equal(byPayee.rows[0].expenseId, 'EXP-OLD-0002');
    assert.equal(byPayee.filteredTotal, 100);

    h.assertIntegrity();
  } finally {
    h.close();
  }
});

test('T19 RED/GREEN: readOwnerFinanceBootstrap and readOwnerFinanceLedger push SQL filters before LIMIT 1001, preserve unbounded balances, and match Finance UI contract', async () => {
  const h = await openRealOwnerShopDb();
  try {
    const pOld = await addOwnerFinancePerson(h.scope, { token: h.token, payload: { name: 'Founder A', roles: ['Owner'] } });
    const pNew = await addOwnerFinancePerson(h.scope, { token: h.token, payload: { name: 'Lender B', roles: ['Lender'] } });
    const pInactive = await addOwnerFinancePerson(h.scope, { token: h.token, payload: { name: 'Old Partner', roles: ['Owner'] } });
    assert.equal(pOld.status, 'created');
    assert.equal(pNew.status, 'created');
    assert.equal(pInactive.status, 'created');
    assert.equal((await setOwnerFinancePersonStatus(h.scope, { token: h.token, personId: pInactive.id, status: 'Inactive' })).status, 'updated');

    const ins = h.sqlite.prepare(`
      INSERT INTO owner_finance_transactions(
        finance_id, tx_date, person_id, role_type, tx_type, amount_paisa,
        payment_method, bank_account_id, reference_text, notes_text,
        status, actor_id, created_at_ms, updated_at_ms
      ) VALUES (?, ?, ?, ?, ?, ?, 'Cash', '', ?, ?, 'Active', 'google:owner-test-1', ?, ?)
    `);
    const baseMs = Date.UTC(2026, 9, 1);
    // 3 older Owner Investments for pOld on 2026-10-01 of 500.00 each (1,500.00 total)
    for (let i = 1; i <= 3; i++) {
      ins.run(
        'FIN-OLD-' + String(i).padStart(4, '0'),
        '2026-10-01', pOld.id, 'Owner', 'Owner Investment', 50000,
        'CAP-' + i, 'Seed capital ' + i, baseMs + i, baseMs + i
      );
    }
    // 1,002 newer Loan Received for pNew on 2026-11-20 of 10.00 each (10,020.00 total)
    for (let i = 1; i <= 1002; i++) {
      ins.run(
        'FIN-NEW-' + String(i).padStart(4, '0'),
        '2026-11-20', pNew.id, 'Lender', 'Loan Received', 1000,
        'LN-' + i, 'Micro tranche', baseMs + 10_000 + i, baseMs + 10_000 + i
      );
    }

    // 1. readOwnerFinanceBootstrap contract parity
    const boot = await readOwnerFinanceBootstrap(h.shopDb);
    assert.ok(Array.isArray(boot.transactionTypes) && boot.transactionTypes.length === 9);
    assert.ok(boot.transactionTypes.some(t => t.key === 'Owner Investment' && t.label === 'Owner Credit' && t.account === 'owner'));
    assert.deepEqual(boot.paymentMethods, ['Cash', 'Bank', 'Mobile Banking']);
    assert.equal(boot.persons.length, 2, 'Active persons list excludes Inactive persons');
    assert.equal(boot.personsAll.length, 3, 'personsAll includes Inactive persons');
    assert.equal(boot.summary.ownerCapital, 1500, 'Bootstrap summary must compute unbounded SQL totals');
    assert.equal(boot.summary.outstandingLoan, 10020);
    assert.equal(boot.ownerCapital, 1500);
    assert.equal(boot.outstandingLoan, 10020);
    assert.equal(boot.personBalances[pOld.id].owner, 1500);
    assert.equal(boot.personBalances[pNew.id].loanPayable, 10020);
    assert.match(boot.today, /^\d{4}-\d{2}-\d{2}$/);

    // 2. Unfiltered readOwnerFinanceLedger (>1,000 rows): unbounded balances + UI row shape
    const full = await readOwnerFinanceLedger(h.shopDb, {});
    assert.equal(full.hasMore, true);
    assert.equal(full.transactions.length, 1000);
    assert.equal(full.rows.length, 1000);
    assert.equal(full.ownerCapital, 1500, 'Unbounded SQL aggregate must include pOld rows outside newest 1,000');
    assert.equal(full.outstandingLoan, 10020);
    assert.equal(full.summary.ownerCapital, 1500);
    assert.equal(full.summary.outstandingLoan, 10020);
    assert.equal(full.personBalances[pOld.id].owner, 1500);
    assert.equal(full.personBalances[pNew.id].loanPayable, 10020);
    assert.equal(full.rows[0].transactionType, 'Loan Received');
    assert.equal(full.rows[0].transactionTypeLabel, 'Lender Credit');
    assert.equal(full.rows[0].accountLabel, 'Lender');
    assert.equal(full.rows[0].person, 'Lender B');
    assert.equal(full.rows[0].credit, 10);
    assert.equal(full.rows[0].debit, 0);
    assert.equal(full.rows[0].balance, 10020, 'Newest pNew row running balance must include pre-window rows');

    // 3. personId filter pushes into SQL before LIMIT 1001 and returns pOld's 3 older rows
    const oldOnly = await readOwnerFinanceLedger(h.shopDb, { personId: pOld.id });
    assert.equal(oldOnly.hasMore, false);
    assert.equal(oldOnly.rows.length, 3, 'SQL personId pushdown must return pOld rows outside newest 1,000');
    assert.equal(oldOnly.selectedPerson?.id, pOld.id);
    assert.equal(oldOnly.selectedPerson?.name, 'Founder A');
    assert.equal(oldOnly.ownerCapital, 1500);
    assert.equal(oldOnly.summary.ownerCapital, 1500);
    assert.equal(oldOnly.rows[0].financeId, 'FIN-OLD-0003');
    assert.equal(oldOnly.rows[0].balance, 1500);
    assert.equal(oldOnly.rows[2].balance, 500);

    // 4. Date + transactionType + query filters push down into SQL before LIMIT 1001
    const qFiltered = await readOwnerFinanceLedger(h.shopDb, {
      dateFrom: '2026-10-01',
      dateTo: '2026-10-01',
      transactionType: 'Owner Investment',
      query: 'capital 2',
    });
    assert.equal(qFiltered.rows.length, 1);
    assert.equal(qFiltered.rows[0].financeId, 'FIN-OLD-0002');
    assert.equal(qFiltered.rows[0].balance, 1000);

    h.assertIntegrity();
  } finally {
    h.close();
  }
});
