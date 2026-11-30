import test from 'node:test';
import assert from 'node:assert/strict';
import { createMemoryOfflineDb } from '../frontend/hisabiq-ui/src/integration/shererp-offline-db.ts';
import {
  FINANCE_SNAPSHOT_KEY,
  fetchSherErpFinance,
  normalizeSherErpBankAccounts,
  normalizeSherErpExpenses,
  normalizeSherErpFinanceSummary,
} from '../frontend/hisabiq-ui/src/integration/shererp-finance-adapter.ts';

test('Phase 5 RED/GREEN: fetchSherErpFinance caches live bank/finance/expenses snapshots into IndexedDB and restores cleanly offline', async () => {
  const db = createMemoryOfflineDb();

  // 1. Empty offline device returns empty-offline (never fabricated demo balances)
  const emptyOffline = await fetchSherErpFinance({
    db,
    isOnline: () => false,
    fetchImpl: async () => { throw new Error('Should not call fetch while offline'); },
  });
  assert.equal(emptyOffline.source, 'empty-offline');
  assert.equal(emptyOffline.data, null);

  // 2. Online fetch hits exact query-free endpoints with same-origin cookies
  const seenRequests = [];
  const onlineFetch = async (url, init) => {
    seenRequests.push({ url, method: init?.method, credentials: init?.credentials });
    if (url === '/api/owner/bank/accounts') {
      return new Response(JSON.stringify({
        success: true,
        data: [
          {
            bankAccountId: 'BNK-000001',
            accountName: 'DBBL Main Business',
            bankName: 'Dutch-Bangla Bank',
            accountType: 'Bank',
            accountNumber: '101.110.45901',
            balance: 145000,
            status: 'Active',
          },
          {
            bankAccountId: 'BNK-000002',
            accountName: 'bKash Merchant',
            bankName: 'bKash',
            accountType: 'MFS',
            accountNumber: '01711009988',
            balance: 28500,
            status: 'Active',
          },
        ],
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (url === '/api/owner/finance/bootstrap') {
      return new Response(JSON.stringify({
        success: true,
        data: {
          summary: {
            ownerCapital: 500000,
            ownerAdvance: 15000,
            outstandingLoan: 20000,
            lenderCredit: 1000,
            borrowerReceivable: 3500,
            borrowerCredit: 500,
          },
        },
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (url === '/api/owner/expenses/bootstrap') {
      return new Response(JSON.stringify({
        success: true,
        data: {
          expenses: [
            {
              expenseId: 'EXP-000001',
              date: '2026-11-30',
              category: 'Shop Rent',
              payee: 'Haji Plaza',
              paymentMethod: 'Bank',
              amount: 18000,
              notes: 'November rent',
            },
          ],
        },
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    return new Response('Not found', { status: 404 });
  };

  const live = await fetchSherErpFinance({ db, fetchImpl: onlineFetch, isOnline: () => true });
  assert.equal(live.source, 'live');
  assert.deepEqual(seenRequests, [
    { url: '/api/owner/bank/accounts', method: 'GET', credentials: 'same-origin' },
    { url: '/api/owner/finance/bootstrap', method: 'GET', credentials: 'same-origin' },
    { url: '/api/owner/expenses/bootstrap', method: 'GET', credentials: 'same-origin' },
  ]);
  assert.equal(live.data.accounts.length, 2);
  assert.equal(live.data.totalBankBalance, 173500);
  assert.equal(live.data.expenses.length, 1);
  assert.equal(live.data.totalExpensesShown, 18000);
  assert.deepEqual(live.data.financeSummary, {
    ownerCapital: 500000,
    ownerAdvance: 15000,
    outstandingLoan: 20000,
    lenderCredit: 1000,
    borrowerReceivable: 3500,
    borrowerCredit: 500,
  });
  assert.ok(await db.getSnapshot(FINANCE_SNAPSHOT_KEY), 'Finance snapshot must be persisted in IndexedDB');

  // 3. Offline restore returns exact cached accounts, 6-bucket summary & expenses
  const cached = await fetchSherErpFinance({
    db,
    isOnline: () => false,
    fetchImpl: async () => { throw new Error('Should not call fetch while offline'); },
  });
  assert.equal(cached.source, 'offline-cache');
  assert.equal(cached.data.totalBankBalance, 173500);
  assert.equal(cached.data.financeSummary.ownerCapital, 500000);
  assert.equal(cached.data.expenses[0].expenseId, 'EXP-000001');
  assert.equal(typeof cached.updatedAtMs, 'number');

  // 4. Online 401 fails closed without leaking cached snapshot
  const unauth = await fetchSherErpFinance({
    db,
    isOnline: () => true,
    fetchImpl: async () => new Response(JSON.stringify({ error: 'Owner session required.' }), { status: 401 }),
  });
  assert.equal(unauth.source, 'unauthorized');
  assert.equal(unauth.data, null);
});

test('Phase 5 RED/GREEN: fetchSherErpFinance degrades gracefully when sub-endpoints are feature-gated (404)', async () => {
  const db = createMemoryOfflineDb();
  const res = await fetchSherErpFinance({
    db,
    isOnline: () => true,
    fetchImpl: async url => {
      if (url === '/api/owner/bank/accounts') {
        return new Response(JSON.stringify({
          data: [
            { id: 'B1', name: 'City Bank', balancePaisa: 500050, status: 'Active' },
            { id: 'B2', name: 'Closed Account', balancePaisa: 90000, status: 'Inactive' },
          ],
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      return new Response('Not found', { status: 404 });
    },
  });

  assert.equal(res.source, 'live');
  assert.equal(res.data.accountsAvailable, true);
  assert.equal(res.data.financeAvailable, false);
  assert.equal(res.data.expensesAvailable, false);
  assert.equal(res.data.totalBankBalance, 5000.5);
  assert.deepEqual(res.data.expenses, []);
});

test('Phase 5 RED/GREEN: normalizers handle paisa rows and preserve 6 distinct non-netting finance buckets', () => {
  const accounts = normalizeSherErpBankAccounts([
    { bankAccountId: 'A1', accountName: 'Cash Drawer', balance_paisa: 12345 },
    { bankAccountId: 'A1', accountName: 'Duplicate Skipped', balance_paisa: 99999 },
  ]);
  assert.equal(accounts.length, 1);
  assert.equal(accounts[0].balance, 123.45);

  const expenses = normalizeSherErpExpenses({
    data: [{ expense_id: 'EXP-9', category_name: 'Utilities', amount_paisa: 4550 }],
  });
  assert.equal(expenses.length, 1);
  assert.equal(expenses[0].amount, 45.5);

  const summary = normalizeSherErpFinanceSummary({
    ownerCapital: 100,
    ownerAdvance: 25,
    outstandingLoan: 300,
    lenderCredit: 10,
    borrowerReceivable: 50,
    borrowerCredit: 5,
  });
  assert.equal(summary.ownerCapital, 100);
  assert.equal(summary.ownerAdvance, 25);
  assert.equal(summary.outstandingLoan, 300);
  assert.equal(summary.lenderCredit, 10);
  assert.equal(summary.borrowerReceivable, 50);
  assert.equal(summary.borrowerCredit, 5);
});
