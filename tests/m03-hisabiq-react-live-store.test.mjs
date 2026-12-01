import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, resolve } from 'node:path';

// Allow Node's native TS loader to resolve extensionless relative imports inside upstream HisabIQ_ui files.
registerHooks({
  resolve(specifier, context, nextResolve) {
    if ((specifier.startsWith('./') || specifier.startsWith('../')) && !/\.[a-z0-9]+$/i.test(specifier) && context.parentURL?.startsWith('file:')) {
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

const { createMemoryOfflineDb } = await import('../frontend/hisabiq-ui/src/integration/shererp-offline-db.ts');
const { SherErpOfflineSyncEngine } = await import('../frontend/hisabiq-ui/src/integration/shererp-offline-sync.ts');
const {
  getHydratedSherErpCashSession,
  getHydratedSherErpSettings,
  hydrateSherErpLiveStores,
  LIVE_SNAPSHOT_KEY,
  notifySherErpSaleCompleted,
  persistSherErpCashSessionClose,
  persistSherErpCashSessionStart,
} = await import('../frontend/hisabiq-ui/src/integration/shererp-live-store.ts');
const { metrics: dashboardMetrics, duesToCollect, salesTrend } = await import('../frontend/hisabiq-ui/src/data/dashboard.ts');
const { getProductImportPreviewSnapshot } = await import('../frontend/hisabiq-ui/src/data/productImportPreviewStore.ts');
const { getPartyPreviewSnapshot } = await import('../frontend/hisabiq-ui/src/data/partyPreviewStore.ts');
const { getSalesPreviewSnapshot, updateSalesPreview } = await import('../frontend/hisabiq-ui/src/data/salesPreviewStore.ts');
const { availablePurchases } = await import('../frontend/hisabiq-ui/src/data/erpDemoStore.ts');
const { getExpensePreviewSnapshot } = await import('../frontend/hisabiq-ui/src/data/expensePreviewStore.ts');
const { getFinancePreviewSnapshot, updateFinancePreview } = await import('../frontend/hisabiq-ui/src/data/financePreviewStore.ts');
const { accountTransfers, cashSessions } = await import('../frontend/hisabiq-ui/src/data/financeAccounts.ts');
const { profitSummary, expenseBreakdown } = await import('../frontend/hisabiq-ui/src/data/finance.ts');

function makeOwnerFetch(state) {
  return async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const method = (init?.method || 'GET').toUpperCase();
    state.calls.push({ url, method });
    if (state.force401) {
      return new Response(JSON.stringify({ message: 'Owner session required.' }), {
        status: 401,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url === '/api/owner/dashboard') {
      return new Response(JSON.stringify({
        success: true,
        data: {
          todaySalesTotal: 24500,
          dueReceivable: 15400,
          supplierPayable: 9200,
          cashBalance: 48600,
          todayProfit: 4100,
          lowStockCount: 1,
        },
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (url === '/api/owner/catalog') {
      return new Response(JSON.stringify({
        data: [
          {
            productId: 'PRD-000001',
            name: 'BSRM MS Rod 12mm',
            nameBn: 'বিএসআরএম রড ১২ মিমি',
            sku: 'ROD-12',
            category: 'Steel',
            brand: 'BSRM',
            unit: 'Kg',
            listedPrice: '96.50',
            savedPurchasePrice: '88.00',
            stock: 420,
            minStock: '100',
            status: 'Active',
          },
        ],
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (url === '/api/owner/parties') {
      return new Response(JSON.stringify({
        success: true,
        data: {
          parties: [
            {
              partyId: 'PTY-000014',
              displayName: 'Rahim Traders',
              phone: '01711000000',
              address: 'Dhaka',
              status: 'Active',
              roles: ['Customer', 'Supplier'],
              roleBalances: [
                { role: 'Customer', receivablePaisa: 1540000, payablePaisa: 0 },
                { role: 'Supplier', receivablePaisa: 0, payablePaisa: 920000 },
              ],
            },
          ],
        },
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (url === '/api/owner/sales') {
      return new Response(JSON.stringify({
        success: true,
        data: [
          {
            invoiceId: 'INV-000101',
            date: '2026-12-01',
            customerName: 'Rahim Traders',
            total: 24500,
            paid: 19800,
            due: 4700,
            discount: 0,
            paymentMethod: 'Cash',
            items: [{ productId: 'PRD-000001', name: 'BSRM MS Rod 12mm', qty: 10, unit: 'Kg', rate: 96.5, lineTotal: 965 }],
          },
        ],
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (url === '/api/owner/purchases' && method === 'GET') {
      return new Response(JSON.stringify({
        success: true,
        data: [
          {
            purchaseId: 'PUR-000010',
            date: '2026-11-28',
            supplierName: 'BSRM Steels Ltd',
            total: 44000,
            paid: 30000,
          },
        ],
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (url === '/api/owner/bank/accounts' && method === 'GET') {
      return new Response(JSON.stringify({
        success: true,
        data: [
          {
            bankAccountId: 'BNK-000001',
            accountName: 'DBBL Main Business',
            bankName: 'Dutch-Bangla Bank',
            accountType: 'Bank',
            balance: 145000,
            status: 'Active',
          },
        ],
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (url === '/api/owner/expenses/bootstrap' && method === 'GET') {
      return new Response(JSON.stringify({
        success: true,
        data: {
          expenses: [
            { expenseId: 'EXP-000001', date: '2026-11-30', category: 'Rent', payee: 'Haji Plaza', amount: 18000, paymentMethod: 'Bank' },
          ],
        },
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (url === '/api/owner/settings' && method === 'GET') {
      return new Response(JSON.stringify({
        success: true,
        data: {
          settings: {
            'Shop Name': 'Kathmahal Hardware',
            'Shop Phone': '01711-000000',
            'Shop Address': 'Gurudaspur, Natore',
          },
        },
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (url === '/api/owner/vendors' && method === 'GET') {
      return new Response(JSON.stringify({
        success: true,
        data: [
          { vendorId: 'VND-000001', displayName: 'Shapla Transport', phone: '01911000000', address: 'Dhaka', payable: 6500, status: 'Active' },
        ],
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (url === '/api/owner/bank/transfers') {
      return new Response(JSON.stringify({
        success: true,
        data: [
          { transferId: 'TRF-000001', date: '2026-12-01', fromAccountName: 'Cash counter', toAccountName: 'DBBL Main Business', amount: 25000, status: 'Completed' },
        ],
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (url === '/api/owner/cash-session') {
      return new Response(JSON.stringify({
        success: true,
        data: {
          sessionId: 'CS-2026-12-01',
          status: 'OPEN',
          businessDate: '2026-12-01',
          openingBalancePaisa: 150000,
          expectedClosingPaisa: 245000,
        },
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (url === '/api/owner/users') {
      return new Response(JSON.stringify({
        success: true,
        data: [
          { userId: 'USR-1', displayName: 'Mohammad Shoaib', email: 'owner@example.com', phone: '01711-000000', roleId: 'owner', roleName: 'Owner', disabled: false },
          { userId: 'USR-2', displayName: 'Anis Cashier', email: 'anis@example.com', phone: '01811-000000', roleId: 'cashier', roleName: 'Cashier', disabled: false },
        ],
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (url === '/api/owner/pos/sales' && method === 'POST') {
      state.postedSales.push(JSON.parse(String(init?.body || '{}')));
      return new Response(JSON.stringify({ success: true, invoiceId: 'INV-000102' }), {
        status: 201,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (method === 'POST') {
      state.writes.push({ url, body: JSON.parse(String(init?.body || '{}')) });
      return new Response(JSON.stringify({ success: true, data: {} }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return new Response(JSON.stringify({ success: true, data: [] }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  };
}

test('Exact HisabIQ_ui live-store hydrator replaces all sample fixtures with live /api/owner/* data, caches offline, fails closed on 401, and syncs POS sales', async () => {
  const db = createMemoryOfflineDb();
  let online = true;
  const state = { calls: [], postedSales: [], writes: [], force401: false };
  const fetchImpl = makeOwnerFetch(state);
  const syncEngine = new SherErpOfflineSyncEngine({ db, fetchImpl, isOnline: () => online });

  // 1. Live hydration replaces sample fixtures
  const res = await hydrateSherErpLiveStores({
    db,
    fetchImpl,
    isOnline: () => online,
    syncEngine,
    businessName: 'Kathmahal Hardware',
    displayName: 'Mohammad Shoaib',
  });
  assert.equal(res.status, 'ok');
  assert.equal(res.source, 'live');
  assert.equal(getHydratedSherErpSettings()?.shopName, 'Kathmahal Hardware');
  assert.equal(getHydratedSherErpSettings()?.users.length, 2);
  assert.equal(getHydratedSherErpCashSession()?.id, 'CS-2026-12-01');
  assert.equal(getHydratedSherErpCashSession()?.status, 'Open');
  assert.equal(cashSessions.length, 1);
  assert.equal(accountTransfers.length, 1);
  assert.equal(accountTransfers[0].amount, 25000);
  assert.equal(profitSummary.find(p => p.label === 'Revenue')?.value, 24500);
  assert.equal(expenseBreakdown.find(e => e.name === 'Rent')?.value, 18000);
  assert.equal(dashboardMetrics.todaySales.value, 24500);
  assert.equal(dashboardMetrics.cash.value, 48600);
  assert.equal(dashboardMetrics.cash.bank, 145000);
  assert.equal(salesTrend.length, 14);
  assert.equal(duesToCollect.length, 1);
  assert.equal(duesToCollect[0].name, 'Rahim Traders');

  const prodSnap = getProductImportPreviewSnapshot();
  assert.equal(prodSnap.products.length, 1);
  assert.equal(prodSnap.products[0].name, 'BSRM MS Rod 12mm');
  assert.ok(!prodSnap.products.some(p => p.name.includes('PVC Pipe')), 'Hardcoded sample products must be cleared');

  const partySnap = getPartyPreviewSnapshot();
  assert.equal(partySnap.parties.length, 2);
  assert.equal(partySnap.parties[0].name, 'Rahim Traders');
  assert.equal(partySnap.parties[1].name, 'Shapla Transport');
  assert.deepEqual(partySnap.parties[1].roles, ['Vendor']);

  // 1b. Verify Part 2 write hooks (bank account create, sales return, cash session start/close)
  updateFinancePreview('accounts', accs => [
    ...accs,
    { id: 'BNK-NEW', name: 'City Bank', type: 'Bank', institution: 'City Bank', number: '9988', balance: 5000, openingBalance: 5000, status: 'Active', lastActivity: 'Now' },
  ]);
  updateSalesPreview('returns', items => [
    { id: 'RTN-1', date: '01 Dec 2026', customer: 'Rahim Traders', invoices: ['INV-000101'], items: 'Rod x1', amount: 96.5, settlement: 'Adjust due' },
    ...items,
  ]);
  persistSherErpCashSessionStart('op-cs-start', 1500, 'Morning float');
  persistSherErpCashSessionClose('op-cs-close', 2450, 'Matched');
  await new Promise(r => setTimeout(r, 20));
  assert.ok(state.writes.some(w => w.url === '/api/owner/bank/accounts' && w.body.accountName === 'City Bank'));
  assert.ok(state.writes.some(w => w.url === '/api/owner/returns/batch' && w.body.returnId === 'RTN-1'));
  assert.ok(state.writes.some(w => w.url === '/api/owner/cash-session/start' && w.body.operationId === 'op-cs-start'));
  assert.ok(state.writes.some(w => w.url === '/api/owner/cash-session/close' && w.body.operationId === 'op-cs-close'));

  const salesSnap = getSalesPreviewSnapshot();
  assert.equal(salesSnap.invoices.length, 1);
  assert.equal(salesSnap.invoices[0].invoice, 'INV-000101');

  assert.equal(availablePurchases().length, 1);
  assert.equal(availablePurchases()[0].ref, 'PUR-000010');
  assert.equal(getExpensePreviewSnapshot().expenses.length, 1);
  assert.equal(getFinancePreviewSnapshot().accounts.length, 3);
  assert.ok(await db.getSnapshot(LIVE_SNAPSHOT_KEY));

  // 2. Offline restore works without hitting network
  online = false;
  const callsBeforeOffline = state.calls.length;
  const offRes = await hydrateSherErpLiveStores({
    db,
    fetchImpl,
    isOnline: () => online,
    syncEngine,
    businessName: 'Kathmahal Hardware',
    displayName: 'Mohammad Shoaib',
  });
  assert.equal(offRes.status, 'ok');
  assert.equal(offRes.source, 'offline-cache');
  assert.equal(state.calls.length, callsBeforeOffline);
  assert.equal(dashboardMetrics.todaySales.value, 24500);

  // 3. Offline POS sale queues into FIFO outbox and replays on reconnect
  notifySherErpSaleCompleted({
    invoice: 'INV-C1-0001',
    customer: 'Walk-in customer',
    subtotal: 965,
    discount: 0,
    total: 965,
    paid: 965,
    due: 0,
    method: 'Cash',
    lines: [{ productId: 'PRD-000001', name: 'BSRM MS Rod 12mm', soldBaseQuantity: 10, unit: 'Kg', price: 96.5, total: 965 }],
  });
  await new Promise(r => setTimeout(r, 20));
  assert.equal(syncEngine.getSnapshot().pendingCount, 1);

  online = true;
  await syncEngine.syncNow();
  assert.equal(syncEngine.getSnapshot().pendingCount, 0);
  assert.equal(state.postedSales.length, 1);
  assert.equal(state.postedSales[0].offlineInvoiceNumber, 'INV-C1-0001');
  assert.equal(state.postedSales[0].allowNegativeStockReconcile, true);

  // 4. 401 fails closed
  state.force401 = true;
  const unauthRes = await hydrateSherErpLiveStores({
    db,
    fetchImpl,
    isOnline: () => true,
    syncEngine,
  });
  assert.equal(unauthRes.status, 'unauthorized');
});
