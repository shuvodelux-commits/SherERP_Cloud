import test from 'node:test';
import assert from 'node:assert/strict';
import { createMemoryOfflineDb } from '../frontend/hisabiq-ui/src/integration/shererp-offline-db.ts';
import {
  DASHBOARD_SNAPSHOT_KEY,
  fetchSherErpDashboard,
  normalizeSherErpDashboard,
} from '../frontend/hisabiq-ui/src/integration/shererp-dashboard-adapter.ts';

test('Phase 2 RED/GREEN: fetchSherErpDashboard caches live /api/owner/dashboard KPIs into IndexedDB and restores cleanly offline', async () => {
  const db = createMemoryOfflineDb();

  // 1. Empty offline device returns empty-offline (never fabricated demo numbers)
  const emptyOffline = await fetchSherErpDashboard({
    db,
    isOnline: () => false,
    fetchImpl: async () => { throw new Error('Should not call fetch while offline'); },
  });
  assert.equal(emptyOffline.source, 'empty-offline');
  assert.equal(emptyOffline.data, null);

  // 2. Online fetch hits /api/owner/dashboard (same-origin, zero query params) & persists snapshot
  const seenUrls = [];
  const onlineFetch = async (url, init) => {
    seenUrls.push({ url, credentials: init?.credentials, method: init?.method });
    return new Response(JSON.stringify({
      success: true,
      data: {
        currencySymbol: '৳',
        todaySalesTotal: 24500,
        todayCollectionTotal: 19800,
        todayExpenseTotal: 3200,
        todayPurchaseTotal: 12000,
        dueReceivable: 15400,
        borrowerReceivable: 5000,
        supplierPayable: 9200,
        outstandingLoan: 20000,
        cashBalance: 48600,
        lowStockCount: 3,
      },
    }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };

  const live = await fetchSherErpDashboard({ db, fetchImpl: onlineFetch, isOnline: () => true });
  assert.equal(live.source, 'live');
  assert.equal(seenUrls.length, 1);
  assert.equal(seenUrls[0].url, '/api/owner/dashboard');
  assert.equal(seenUrls[0].credentials, 'same-origin');
  assert.equal(live.data.todaySalesTotal, 24500);
  assert.equal(live.data.dueReceivable, 15400);
  assert.equal(live.data.borrowerReceivable, 5000);
  assert.equal(live.data.supplierPayable, 9200);
  assert.equal(live.data.outstandingLoan, 20000);
  assert.equal(live.data.cashBalance, 48600);
  assert.equal(live.data.lowStockCount, 3);
  assert.ok(await db.getSnapshot(DASHBOARD_SNAPSHOT_KEY), 'Dashboard snapshot must be persisted in IndexedDB');

  // 3. Offline restore returns exact cached metrics with updatedAtMs
  const cached = await fetchSherErpDashboard({
    db,
    isOnline: () => false,
    fetchImpl: async () => { throw new Error('Should not call fetch while offline'); },
  });
  assert.equal(cached.source, 'offline-cache');
  assert.equal(cached.data.todaySalesTotal, 24500);
  assert.equal(cached.data.cashBalance, 48600);
  assert.equal(typeof cached.updatedAtMs, 'number');

  // 4. Online 401 returns unauthorized and does NOT serve stale cached data
  const unauth = await fetchSherErpDashboard({
    db,
    isOnline: () => true,
    fetchImpl: async () => new Response(JSON.stringify({ error: 'Owner setup denied' }), { status: 401 }),
  });
  assert.equal(unauth.source, 'unauthorized');
  assert.equal(unauth.data, null);
});

test('Phase 2 RED/GREEN: normalizeSherErpDashboard preserves all 11 distinct dashboard-contract fields without merging party roles', () => {
  const normalized = normalizeSherErpDashboard({
    success: true,
    data: {
      currencySymbol: '',
      todaySalesTotal: 1040,
      todayCollectionTotal: 2680,
      todayExpenseTotal: 500,
      todayPurchaseTotal: 4500,
      dueReceivable: 1200,
      borrowerReceivable: 750,
      supplierPayable: 800,
      outstandingLoan: 2005,
      cashBalance: 5930,
      lowStockCount: 2,
    },
  });

  assert.deepEqual(normalized, {
    currencySymbol: '৳',
    todaySalesTotal: 1040,
    todayCollectionTotal: 2680,
    todayExpenseTotal: 500,
    todayPurchaseTotal: 4500,
    dueReceivable: 1200,
    borrowerReceivable: 750,
    supplierPayable: 800,
    outstandingLoan: 2005,
    cashBalance: 5930,
    lowStockCount: 2,
  });
});
