/**
 * Wave 2 · Stage A · Lane 2 (`W2-U01`..`W2-U06`):
 * Strict RED -> GREEN unit & store contract suite for:
 * - Coalesced multi-domain `invalidateSherErpDomains` refresher (`bank`, `cash`, `sales`, `purchases`, `expenses`, `parties`, `dashboard`)
 * - Resilient error handling retaining last-known-good hydrated store data on transient 500/network failures
 * - Live `CashSessionContext` subscription to SherERP `cash` domain refreshes
 * - Server-First `persistSherErpExpense`, `persistSherErpExpensePayDue`, `voidSherErpExpensePayDue`,
 *   `persistSherErpSalesReturn`, `persistSherErpPurchaseReturn`, `refundSherErpSupplierAdvance`,
 *   and split `refundSherErpCustomerAdvance` / `refundSherErpPartyAdvanceByRelationship`
 * - Pure Wave 2 workflow helpers (`wave2WorkflowHelpers.ts`).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

// Allow Node's native TS loader to resolve extensionless relative imports inside HisabIQ_ui files.
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      (specifier.startsWith('./') || specifier.startsWith('../')) &&
      !/\.[a-z0-9]+$/i.test(specifier) &&
      context.parentURL?.startsWith('file:')
    ) {
      const base = resolve(dirname(fileURLToPath(context.parentURL)), specifier);
      for (const ext of ['.ts', '.tsx', '.js', '.mjs']) {
        if (existsSync(base + ext)) {
          return nextResolve(pathToFileURL(base + ext).href, context);
        }
      }
    }
    return nextResolve(specifier, context);
  },
});

const REPO_ROOT = process.cwd();
const { createMemoryOfflineDb } = await import(
  '../frontend/hisabiq-ui/src/integration/shererp-offline-db.ts'
);
const moneyStore = await import('../frontend/hisabiq-ui/src/data/moneyAccountsStore.ts');
const liveStore = await import('../frontend/hisabiq-ui/src/integration/shererp-live-store.ts');
const { getSalesPreviewSnapshot } = await import('../frontend/hisabiq-ui/src/data/salesPreviewStore.ts');
const { availablePurchases, availableHydratedPurchaseReturns } = await import(
  '../frontend/hisabiq-ui/src/data/erpDemoStore.ts'
);
const { getExpensePreviewSnapshot } = await import('../frontend/hisabiq-ui/src/data/expensePreviewStore.ts');
const { getPartyPreviewSnapshot } = await import('../frontend/hisabiq-ui/src/data/partyPreviewStore.ts');
const { metrics: dashboardMetrics } = await import('../frontend/hisabiq-ui/src/data/dashboard.ts');

const {
  CASH_DRAWER_ID,
  getMoneyAccountsSnapshot,
  invalidateSherErpDomains,
} = moneyStore;

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function createSeededLiveFetch(overrides = {}) {
  const calls = [];
  const state = {
    cashBalance: 5000,
    expectedCash: 5000,
    openingCash: 5000,
    bankAccounts: [
      {
        accountId: 'BNK-000001',
        accountName: 'DBBL Main',
        bankName: 'DBBL',
        accountType: 'Bank',
        openingBalance: 20000,
        currentBalance: 20000,
        status: 'Active',
      },
      {
        accountId: 'BNK-000002',
        accountName: 'bKash Merchant',
        bankName: 'bKash',
        accountType: 'MFS',
        openingBalance: 10000,
        currentBalance: 10000,
        status: 'Active',
      },
    ],
    sales: [
      {
        invoiceId: 'INV-V2-0001',
        date: '2027-01-01',
        customerName: 'Karim Builders',
        total: 3000,
        paid: 3000,
        paymentMethod: 'Cash',
        status: 'Posted',
      },
    ],
    purchases: [
      {
        purchaseId: 'PUR-V2-0001',
        date: '2027-01-01',
        supplierId: 'SUP-000001',
        supplierName: 'Bashundhara Supply',
        total: 4000,
        paid: 4000,
        paymentMethod: 'Bank',
        status: 'Posted',
      },
    ],
    purchaseReturns: [],
    expenses: [
      {
        expenseId: 'EXP-000001',
        date: '2027-01-01',
        categoryName: 'Shop Rent',
        payeeName: 'Rahim Landlord',
        amount: 2000,
        paid: 1000,
        due: 1000,
        paymentMethod: 'Cash',
        status: 'Active',
      },
    ],
    parties: [
      {
        partyId: 'PTY-000001',
        displayName: 'Karim Builders',
        phone: '01711000111',
        roles: ['Customer', 'Supplier'],
        sourceIds: { Customer: 'CUS-000001', Supplier: 'SUP-000001' },
        roleBalances: [
          { role: 'Customer', receivablePaisa: 0, payablePaisa: 300000 },
          { role: 'Supplier', receivablePaisa: 500000, payablePaisa: 0 },
        ],
        status: 'Active',
      },
    ],
    todaySalesTotal: 3000,
    dueReceivable: 0,
    supplierPayable: 0,
    todayProfit: 600,
    ...overrides.initialState,
  };

  const fetchImpl = async (url, init = {}) => {
    const path = String(url);
    const method = (init.method || 'GET').toUpperCase();
    const parsedBody = init.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method, path, body: parsedBody });

    if (typeof overrides.onRequest === 'function') {
      const custom = await overrides.onRequest({ method, path, body: parsedBody, state, calls });
      if (custom) return custom;
    }

    if (path === '/api/owner/dashboard') {
      return jsonResponse({
        success: true,
        data: {
          cashBalance: state.cashBalance,
          todaySalesTotal: state.todaySalesTotal,
          dueReceivable: state.dueReceivable,
          supplierPayable: state.supplierPayable,
          todayProfit: state.todayProfit,
        },
      });
    }
    if (path === '/api/owner/cash-session') {
      return jsonResponse({
        success: true,
        data: {
          sessionId: 'CS-0001',
          businessDate: '2027-01-01',
          status: 'Open',
          openingCash: state.openingCash,
          expectedCash: state.expectedCash,
        },
      });
    }
    if (path === '/api/owner/bank/accounts' && method === 'GET') {
      return jsonResponse({ success: true, data: { accounts: state.bankAccounts } });
    }
    if (path === '/api/owner/v2/sales' && method === 'GET') {
      return jsonResponse({ success: true, data: { sales: state.sales } });
    }
    if (path === '/api/owner/sales' && method === 'GET') {
      return jsonResponse({ success: true, data: { sales: [] } });
    }
    if (path === '/api/owner/returns/history' && method === 'GET') {
      return jsonResponse({ success: true, data: { returns: [] } });
    }
    if (path === '/api/owner/v2/purchases' && method === 'GET') {
      return jsonResponse({ success: true, data: { purchases: state.purchases } });
    }
    if (path === '/api/owner/purchases' && method === 'GET') {
      return jsonResponse({ success: true, data: { purchases: [] } });
    }
    if (path === '/api/owner/purchase-returns' && method === 'GET') {
      return jsonResponse({ success: true, data: { returns: state.purchaseReturns } });
    }
    if (path === '/api/owner/expenses/ledger' && method === 'POST') {
      return jsonResponse({ success: true, data: { expenses: state.expenses } });
    }
    if (path === '/api/owner/expenses/bootstrap' && method === 'GET') {
      return jsonResponse({ success: true, data: { expenses: state.expenses } });
    }
    if (path === '/api/owner/parties' && method === 'GET') {
      return jsonResponse({ success: true, data: { parties: state.parties } });
    }
    return jsonResponse({ success: true, data: {} });
  };

  return { fetchImpl, state, calls };
}

test('W2-U01: Coalesced invalidateSherErpDomains refreshes bank and cash, updating live CASH_DRAWER balance and syncing CashSessionContext without reload', async () => {
  const { fetchImpl, state } = createSeededLiveFetch();
  const db = createMemoryOfflineDb();
  await liveStore.hydrateSherErpLiveStores({ db, fetchImpl, isOnline: () => true });

  assert.equal(typeof liveStore.subscribeSherErpCashSession, 'function');
  const cashEvents = [];
  const unsub = liveStore.subscribeSherErpCashSession((sess) => cashEvents.push(sess));
  try {
    // Simulate server balances changing after a multi-leg Expense or Return
    state.cashBalance = 3500;
    state.expectedCash = 3500;
    state.bankAccounts = [
      { ...state.bankAccounts[0], currentBalance: 17500 },
      { ...state.bankAccounts[1], currentBalance: 8500 },
    ];

    const res = await invalidateSherErpDomains(['bank', 'cash']);
    assert.equal(res.ok, true);

    const snap = getMoneyAccountsSnapshot();
    const cashAcc = snap.accounts.find((a) => a.id === CASH_DRAWER_ID);
    const dbbl = snap.accounts.find((a) => a.id === 'BNK-000001');
    const bkash = snap.accounts.find((a) => a.id === 'BNK-000002');
    assert.equal(cashAcc?.balance, 3500, 'CASH_DRAWER balance must update live from cash domain refresh');
    assert.equal(dbbl?.balance, 17500, 'DBBL balance must update live from bank domain refresh');
    assert.equal(bkash?.balance, 8500, 'bKash balance must update live from bank domain refresh');

    const liveCash = liveStore.getHydratedSherErpCashSession();
    assert.equal(liveCash?.expectedMinor, 350000, 'Hydrated CashSession expectedMinor must reflect updated server cash');
    assert.ok(cashEvents.length >= 1, 'CashSessionContext subscribers must be notified live');
    assert.equal(cashEvents.at(-1)?.expectedMinor, 350000);

    // Verify CashSessionContext.tsx wires subscribeSherErpCashSession for live reload-free sync
    const ctxSrc = readFileSync(
      join(REPO_ROOT, 'frontend/hisabiq-ui/src/contexts/CashSessionContext.tsx'),
      'utf8',
    );
    assert.match(ctxSrc, /subscribeSherErpCashSession/);
  } finally {
    unsub();
  }
});

test('W2-U02: Coalesced invalidateSherErpDomains refreshes sales, purchases, expenses, parties, and dashboard in single-flight order', async () => {
  let inflightExpenses = 0;
  let maxConcurrentExpenses = 0;
  const { fetchImpl, state } = createSeededLiveFetch({
    async onRequest({ path }) {
      if (path === '/api/owner/expenses/ledger') {
        inflightExpenses += 1;
        maxConcurrentExpenses = Math.max(maxConcurrentExpenses, inflightExpenses);
        await new Promise((r) => setTimeout(r, 15));
        inflightExpenses -= 1;
      }
      return null;
    },
  });
  const db = createMemoryOfflineDb();
  await liveStore.hydrateSherErpLiveStores({ db, fetchImpl, isOnline: () => true });

  // Mutate server state across all 5 domains
  state.sales = [
    ...state.sales,
    {
      invoiceId: 'INV-V2-0002',
      date: '2027-01-01',
      customerName: 'Karim Builders',
      total: 4500,
      paid: 4500,
      paymentMethod: 'Bank',
      status: 'Posted',
    },
  ];
  state.purchases = [
    ...state.purchases,
    {
      purchaseId: 'PUR-V2-0002',
      date: '2027-01-01',
      supplierId: 'SUP-000001',
      supplierName: 'Bashundhara Supply',
      total: 6000,
      paid: 6000,
      paymentMethod: 'Bank',
      status: 'Posted',
    },
  ];
  state.expenses = [
    ...state.expenses,
    {
      expenseId: 'EXP-000002',
      date: '2027-01-01',
      categoryName: 'Transport',
      payeeName: 'Rickshaw Van',
      amount: 1500,
      paid: 500,
      due: 1000,
      paymentMethod: 'Cash',
      status: 'Active',
    },
  ];
  state.parties = [
    ...state.parties,
    {
      partyId: 'PTY-000002',
      displayName: 'Rahim Landlord',
      phone: '01755551111',
      roles: ['Payee'],
      sourceIds: { Payee: 'PAY-000001' },
      roleBalances: [{ role: 'Payee', receivablePaisa: 0, payablePaisa: 100000 }],
      status: 'Active',
    },
  ];
  state.todaySalesTotal = 7500;
  state.dueReceivable = 1200;

  // Fire concurrent burst across domains -> coalesced single-flight execution
  const [r1, r2] = await Promise.all([
    invalidateSherErpDomains(['sales', 'purchases', 'expenses']),
    invalidateSherErpDomains(['expenses', 'parties', 'dashboard']),
  ]);
  assert.equal(r1.ok, true);
  assert.equal(r2.ok, true);
  assert.equal(maxConcurrentExpenses, 1, 'Concurrent bursts must coalesce cleanly without overlapping fetches');

  assert.ok(getSalesPreviewSnapshot().invoices.some((i) => i.id === 'INV-V2-0002'));
  assert.ok(availablePurchases().some((p) => p.id === 'PUR-V2-0002'));
  assert.ok(getExpensePreviewSnapshot().expenses.some((e) => e.id === 'EXP-000002'));
  assert.ok(getPartyPreviewSnapshot().parties.some((p) => p.id === 'PTY-000002'));
  assert.equal(dashboardMetrics.todaySales.value, 7500);
  assert.equal(dashboardMetrics.receivable.value, 1200);
});

test('W2-U03: Transient 500/network error during domain refresh retains last-known-good hydrated store data without wiping live BNK- or CASH_DRAWER', async () => {
  let failRefresh = false;
  const { fetchImpl } = createSeededLiveFetch({
    async onRequest({ path }) {
      if (!failRefresh) return null;
      if (path === '/api/owner/bank/accounts') return jsonResponse({ success: false, message: 'D1 timeout' }, 500);
      if (path === '/api/owner/cash-session') throw new Error('Network offline');
      if (path === '/api/owner/expenses/ledger') return jsonResponse({ success: false, message: '503' }, 503);
      if (path === '/api/owner/parties') throw new Error('Connection reset');
      if (path === '/api/owner/dashboard') return jsonResponse({ success: false, message: '500' }, 500);
      return null;
    },
  });
  const db = createMemoryOfflineDb();
  await liveStore.hydrateSherErpLiveStores({ db, fetchImpl, isOnline: () => true });

  const beforeAccounts = getMoneyAccountsSnapshot().accounts.map((a) => ({ id: a.id, balance: a.balance }));
  assert.ok(beforeAccounts.some((a) => a.id === 'BNK-000001' && a.balance === 20000));
  assert.ok(beforeAccounts.some((a) => a.id === CASH_DRAWER_ID && a.balance === 5000));

  failRefresh = true;
  await invalidateSherErpDomains(['bank', 'cash', 'expenses', 'parties', 'dashboard']);

  const afterAccounts = getMoneyAccountsSnapshot().accounts.map((a) => ({ id: a.id, balance: a.balance }));
  assert.deepEqual(afterAccounts, beforeAccounts, 'Transient refresh errors must NEVER wipe BNK- or CASH_DRAWER');
  assert.ok(getExpensePreviewSnapshot().expenses.some((e) => e.id === 'EXP-000001'), 'Expenses must retain last-known-good state');
  assert.ok(getPartyPreviewSnapshot().parties.some((p) => p.id === 'PTY-000001'), 'Parties must retain last-known-good state');
  assert.equal(dashboardMetrics.todaySales.value, 3000, 'Dashboard KPIs must retain last-known-good state');
});

test('W2-U04: Server-First persistSherErpExpense & persistSherErpExpensePayDue forward multi-line items[], optional Payee, explicit BNK- legs, preserve 409 codes & zero ghost rows', async () => {
  let rejectNext = false;
  const { fetchImpl, calls } = createSeededLiveFetch({
    async onRequest({ method, path, body }) {
      if (method === 'POST' && path === '/api/owner/expenses') {
        if (rejectNext) {
          return jsonResponse(
            { success: false, code: 'CASH_OVERDRAFT_CONFIRM_REQUIRED', message: 'Confirm overdraft' },
            409,
          );
        }
        return jsonResponse({ success: true, data: { expenseId: 'EXP-W2-001', paid: 3000, due: 1000 } }, 201);
      }
      if (method === 'POST' && path === '/api/owner/expenses/pay-due') {
        if (rejectNext) {
          return jsonResponse(
            { success: false, code: 'ACTIVE_BANK_ACCOUNT_REQUIRED', message: 'Inactive bank' },
            409,
          );
        }
        return jsonResponse(
          { success: true, data: { expenseId: body.expenseId, settlementId: 'EXPS-001', paid: 4000, due: 0 } },
          201,
        );
      }
      return null;
    },
  });
  const db = createMemoryOfflineDb();
  await liveStore.hydrateSherErpLiveStores({ db, fetchImpl, isOnline: () => true });

  assert.equal(typeof liveStore.persistSherErpExpense, 'function');
  assert.equal(typeof liveStore.persistSherErpExpensePayDue, 'function');
  assert.equal(typeof liveStore.voidSherErpExpensePayDue, 'function');

  const countBefore = getExpensePreviewSnapshot().expenses.length;
  const cashBefore = getMoneyAccountsSnapshot().accounts.find((a) => a.id === CASH_DRAWER_ID)?.balance;

  // 1. Rejection preserves structured 409 code & inserts ZERO ghost rows
  rejectNext = true;
  const rej = await liveStore.persistSherErpExpense({
    date: '2027-01-01',
    items: [
      { categoryName: 'Tea & Snacks', amount: 1500, paid: 1500 },
      { categoryName: 'Electrical Repair', payeeName: 'Electrician Bhai', amount: 2500, paid: 1500 },
    ],
    payments: [
      { method: 'Cash', amount: 1000 },
      { method: 'Bank', accountId: 'BNK-000001', amount: 2000 },
    ],
  });
  assert.equal(rej.ok, false);
  assert.equal(rej.status, 409);
  assert.equal(rej.code, 'CASH_OVERDRAFT_CONFIRM_REQUIRED');
  assert.equal(getExpensePreviewSnapshot().expenses.length, countBefore, 'Zero ghost rows on 409');
  assert.equal(getMoneyAccountsSnapshot().accounts.find((a) => a.id === CASH_DRAWER_ID)?.balance, cashBefore);

  // 2. Accepted multi-line voucher forwards items[], optional blank/free-text Payee, explicit bankAccountId, and operationId
  rejectNext = false;
  const okExp = await liveStore.persistSherErpExpense({
    date: '2027-01-01',
    items: [
      { categoryName: 'Tea & Snacks', amount: 1500, paid: 1500 },
      {
        categoryName: 'Transport',
        payeeName: 'Rickshaw Van',
        amount: 2500,
        paid: 1500,
        payments: [{ method: 'bKash', accountId: 'BNK-000002', amount: 1500 }],
      },
    ],
    payments: [
      { method: 'Cash', amount: 500 },
      { method: 'Bank', account: 'DBBL Main', amount: 1000 },
    ],
  });
  assert.equal(okExp.ok, true);
  const expCall = calls.filter((c) => c.method === 'POST' && c.path === '/api/owner/expenses').at(-1);
  assert.equal(expCall.body.items.length, 2);
  assert.equal(expCall.body.items[0].payeeName, '');
  assert.equal(expCall.body.items[1].payeeName, 'Rickshaw Van');
  assert.equal(expCall.body.items[1].payments[0].bankAccountId, 'BNK-000002');
  assert.equal(expCall.body.payments[1].bankAccountId, 'BNK-000001');
  assert.ok(typeof expCall.body.operationId === 'string' && expCall.body.operationId.length >= 8);

  // 3. Pay Due forwards multi-leg payments[] and preserves 409 code on failure
  rejectNext = true;
  const rejPayDue = await liveStore.persistSherErpExpensePayDue({
    expenseId: 'EXP-W2-001',
    payments: [{ method: 'Bank', bankAccountId: 'BNK-INACTIVE', amount: 1000 }],
  });
  assert.equal(rejPayDue.ok, false);
  assert.equal(rejPayDue.status, 409);
  assert.equal(rejPayDue.code, 'ACTIVE_BANK_ACCOUNT_REQUIRED');

  rejectNext = false;
  const okPayDue = await liveStore.persistSherErpExpensePayDue({
    expenseId: 'EXP-W2-001',
    payments: [
      { method: 'Cash', amount: 400 },
      { method: 'bKash', accountId: 'BNK-000002', amount: 600 },
    ],
    notes: 'Cleared rent balance',
  });
  assert.equal(okPayDue.ok, true);
  assert.equal(okPayDue.data.settlementId, 'EXPS-001');
  const payDueCall = calls.filter((c) => c.method === 'POST' && c.path === '/api/owner/expenses/pay-due').at(-1);
  assert.equal(payDueCall.body.payments.length, 2);
  assert.equal(payDueCall.body.payments[1].bankAccountId, 'BNK-000002');
  assert.ok(typeof payDueCall.body.operationId === 'string' && payDueCall.body.operationId.length >= 8);
});

test('W2-U05: Server-First persistSherErpSalesReturn & persistSherErpPurchaseReturn forward multi-leg payments[] and surface structured 409 codes', async () => {
  let failCode = '';
  const { fetchImpl, calls } = createSeededLiveFetch({
    async onRequest({ method, path }) {
      if (method === 'POST' && path === '/api/owner/returns/batch') {
        if (failCode) return jsonResponse({ success: false, code: failCode, message: failCode }, 409);
        return jsonResponse({ success: true, data: { batchId: 'RET-W2-001', totalAmount: 1000 } }, 201);
      }
      if (method === 'POST' && path === '/api/owner/purchase-returns') {
        if (failCode) return jsonResponse({ success: false, code: failCode, message: failCode }, 409);
        return jsonResponse({ success: true, data: { returnId: 'PRT-W2-001', totalAmount: 1200 } }, 201);
      }
      return null;
    },
  });
  const db = createMemoryOfflineDb();
  await liveStore.hydrateSherErpLiveStores({ db, fetchImpl, isOnline: () => true });

  assert.equal(typeof liveStore.persistSherErpSalesReturn, 'function');
  assert.equal(typeof liveStore.persistSherErpPurchaseReturn, 'function');

  // Sales Return multi-leg success
  const srOk = await liveStore.persistSherErpSalesReturn({
    invoiceId: 'INV-V2-0001',
    customerId: 'CUS-000001',
    settlementMode: 'due_first',
    items: [{ productId: 'PRD-000001', quantity: 2, unitPrice: 500 }],
    payments: [
      { method: 'Cash', amount: 400 },
      { method: 'bKash', accountId: 'BNK-000002', amount: 600 },
    ],
    reason: 'Damaged item',
  });
  assert.equal(srOk.ok, true);
  assert.equal(srOk.data.batchId, 'RET-W2-001');
  const srCall = calls.filter((c) => c.method === 'POST' && c.path === '/api/owner/returns/batch').at(-1);
  assert.equal(srCall.body.payments.length, 2);
  assert.equal(srCall.body.payments[1].bankAccountId, 'BNK-000002');
  assert.ok(srCall.body.operationId);

  // Sales Return structured 409 codes
  for (const code of ['ACTIVE_BANK_ACCOUNT_REQUIRED', 'INSUFFICIENT_CASH_DRAWER', 'session-required']) {
    failCode = code;
    const srErr = await liveStore.persistSherErpSalesReturn({
      invoiceId: 'INV-V2-0001',
      items: [{ productId: 'PRD-000001', quantity: 1, unitPrice: 500 }],
      payments: [{ method: 'Cash', amount: 500 }],
    });
    assert.equal(srErr.ok, false);
    assert.equal(srErr.status, 409);
    assert.equal(srErr.code, code);
  }

  // Purchase Return multi-leg success + structured 409
  failCode = '';
  const prOk = await liveStore.persistSherErpPurchaseReturn({
    purchaseId: 'PUR-V2-0001',
    items: [{ productId: 'PRD-000001', quantity: 3, unitCost: 400 }],
    payments: [
      { method: 'Cash', amount: 200 },
      { method: 'Bank', account: 'DBBL Main', amount: 1000 },
    ],
    reason: 'Wrong spec',
  });
  assert.equal(prOk.ok, true);
  const prCall = calls.filter((c) => c.method === 'POST' && c.path === '/api/owner/purchase-returns').at(-1);
  assert.equal(prCall.body.payments.length, 2);
  assert.equal(prCall.body.payments[1].bankAccountId, 'BNK-000001');
  assert.ok(prCall.body.operationId);

  failCode = 'ACTIVE_BANK_ACCOUNT_REQUIRED';
  const prErr = await liveStore.persistSherErpPurchaseReturn({
    purchaseId: 'PUR-V2-0001',
    items: [{ productId: 'PRD-000001', quantity: 1, unitCost: 400 }],
    payments: [{ method: 'Bank', bankAccountId: 'BNK-INACTIVE', amount: 400 }],
  });
  assert.equal(prErr.ok, false);
  assert.equal(prErr.status, 409);
  assert.equal(prErr.code, 'ACTIVE_BANK_ACCOUNT_REQUIRED');
  assert.equal(availableHydratedPurchaseReturns().length, 0, 'Zero ghost purchase returns on failure');
});

test('W2-U06: refundSherErpSupplierAdvance & split refundSherErpCustomerAdvance route strictly by relationship with payments[], sourceIds & operationId + Wave 2 workflow helpers', async () => {
  const { fetchImpl, calls } = createSeededLiveFetch({
    async onRequest({ method, path }) {
      if (method === 'POST' && path === '/api/owner/party-rules/supplier-advance-refund') {
        return jsonResponse({ success: true, data: { paymentId: 'SPAY-REF-001', amount: 3500 } }, 201);
      }
      if (method === 'POST' && path === '/api/owner/customers/refund-advance') {
        return jsonResponse({ success: true, data: { entryId: 'CLED-REF-001', amount: 2000 } }, 201);
      }
      return null;
    },
  });
  const db = createMemoryOfflineDb();
  await liveStore.hydrateSherErpLiveStores({ db, fetchImpl, isOnline: () => true });

  assert.equal(typeof liveStore.refundSherErpSupplierAdvance, 'function');
  assert.equal(typeof liveStore.refundSherErpPartyAdvanceByRelationship, 'function');

  // 1. Supplier advance refund routes strictly to /api/owner/party-rules/supplier-advance-refund with SUP- sourceId
  const supRes = await liveStore.refundSherErpPartyAdvanceByRelationship({
    partyId: 'PTY-000001',
    relationship: 'Supplier',
    payments: [
      { method: 'Cash', amount: 1500 },
      { method: 'bKash', accountId: 'BNK-000002', amount: 2000 },
    ],
    date: '2027-01-01',
    note: 'Supplier advance refund',
  });
  assert.equal(supRes.ok, true);
  const supCall = calls.filter((c) => c.path === '/api/owner/party-rules/supplier-advance-refund').at(-1);
  assert.ok(supCall, 'Supplier advance refund must hit /api/owner/party-rules/supplier-advance-refund');
  assert.equal(supCall.body.supplierId, 'SUP-000001');
  assert.equal(supCall.body.payments.length, 2);
  assert.equal(supCall.body.payments[1].bankAccountId, 'BNK-000002');
  assert.ok(typeof supCall.body.operationId === 'string' && supCall.body.operationId.length >= 8);

  // 2. Customer advance refund routes strictly to /api/owner/customers/refund-advance with CUS- sourceId & payments[]
  const cusRes = await liveStore.refundSherErpPartyAdvanceByRelationship({
    partyId: 'PTY-000001',
    relationship: 'Customer',
    payments: [
      { method: 'Cash', amount: 500 },
      { method: 'Bank', accountId: 'BNK-000001', amount: 1500 },
    ],
    date: '2027-01-01',
    note: 'Customer advance refund',
  });
  assert.equal(cusRes.ok, true);
  const cusCall = calls.filter((c) => c.path === '/api/owner/customers/refund-advance').at(-1);
  assert.ok(cusCall, 'Customer advance refund must hit /api/owner/customers/refund-advance');
  assert.equal(cusCall.body.customerId, 'CUS-000001');
  assert.equal(cusCall.body.payments.length, 2);
  assert.equal(cusCall.body.payments[1].bankAccountId, 'BNK-000001');
  assert.ok(typeof cusCall.body.operationId === 'string' && cusCall.body.operationId.length >= 8);

  // 3. Pure Wave 2 workflow helpers contract (consumed by Lanes 3 & 4)
  const helpers = await import('../frontend/hisabiq-ui/src/utils/wave2WorkflowHelpers.ts');
  assert.deepEqual(
    helpers.filterPaymentMethodsBySettings(['Cash', 'Bank', 'Card', 'bKash', 'Nagad'], ['Cash', 'Bank']),
    ['Cash', 'Bank'],
  );
  assert.deepEqual(
    helpers.filterPaymentMethodsBySettings(['Cash', 'Bank', 'Card', 'bKash'], ['Cash', 'Bank'], ['bKash']),
    ['Cash', 'Bank', 'bKash'],
  );
  assert.equal(helpers.computeDefaultMfsFee(10000, 1.85), 185);
  assert.equal(helpers.isPostDatedCheque('2027-01-05', '2027-01-01'), true);
  assert.equal(helpers.isPostDatedCheque('2027-01-01', '2027-01-01'), false);
  const bdDenied = helpers.evaluateStaffBackdateGuard({
    targetDate: '2026-12-25',
    todayIso: '2027-01-01',
    backdateDays: 3,
    isOwnerOrAdmin: false,
  });
  assert.equal(bdDenied.allowed, false);
  assert.equal(bdDenied.code, 'STAFF_BACKDATE_LIMIT_EXCEEDED');
});
