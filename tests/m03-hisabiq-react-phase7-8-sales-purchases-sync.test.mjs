import test from 'node:test';
import assert from 'node:assert/strict';
import { createMemoryOfflineDb } from '../frontend/hisabiq-ui/src/integration/shererp-offline-db.ts';
import { SherErpOfflineSyncEngine } from '../frontend/hisabiq-ui/src/integration/shererp-offline-sync.ts';
import {
  PURCHASES_SNAPSHOT_KEY,
  SALES_SNAPSHOT_KEY,
  buildInvoiceDataFromSale,
  fetchSherErpPurchases,
  fetchSherErpSales,
} from '../frontend/hisabiq-ui/src/integration/shererp-sales-purchases-adapter.ts';
import {
  saveInvoiceDesignOnline,
  submitOfflineSafeWrite,
} from '../frontend/hisabiq-ui/src/integration/shererp-write-queue.ts';
import { createDefaultInvoiceDesign } from '../frontend/hisabiq-ui/src/integration/shererp-settings-adapter.ts';

test('Phase 7 RED/GREEN: fetchSherErpSales & fetchSherErpPurchases cache live data in IndexedDB, restore offline, and fail closed on 401', async () => {
  const db = createMemoryOfflineDb();

  // Empty offline returns empty-offline
  assert.equal((await fetchSherErpSales({ db, isOnline: () => false })).source, 'empty-offline');
  assert.equal((await fetchSherErpPurchases({ db, isOnline: () => false })).source, 'empty-offline');

  const onlineFetch = async url => {
    if (url === '/api/owner/sales') {
      return new Response(JSON.stringify({
        data: [
          {
            invoiceId: 'INV-000101',
            date: '2026-11-30',
            customerName: 'Rahim Traders',
            customerPhone: '01711000000',
            total: 10800,
            paid: 8000,
            due: 2800,
            paymentMethod: 'bKash',
            items: [{ productId: 'PRD-2', name: 'Crown Cement', qty: 20, unit: 'Bag', rate: 540, lineTotal: 10800 }],
          },
        ],
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (url === '/api/owner/purchases') {
      return new Response(JSON.stringify({
        data: [
          {
            purchaseId: 'PUR-000010',
            date: '2026-11-28',
            supplierName: 'BSRM Steels',
            total: 44000,
            paid: 30000,
            due: 14000,
          },
        ],
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    return new Response('Not found', { status: 404 });
  };

  const salesLive = await fetchSherErpSales({ db, fetchImpl: onlineFetch, isOnline: () => true });
  assert.equal(salesLive.source, 'live');
  assert.equal(salesLive.data.summary.totalSales, 10800);
  assert.equal(salesLive.data.summary.totalDue, 2800);
  assert.ok(await db.getSnapshot(SALES_SNAPSHOT_KEY));

  const purchasesLive = await fetchSherErpPurchases({ db, fetchImpl: onlineFetch, isOnline: () => true });
  assert.equal(purchasesLive.source, 'live');
  assert.equal(purchasesLive.data.summary.totalAmount, 44000);
  assert.equal(purchasesLive.data.summary.totalDue, 14000);
  assert.ok(await db.getSnapshot(PURCHASES_SNAPSHOT_KEY));

  // InvoiceData mapping for all 6 HisabIQ_ui designs
  const invData = buildInvoiceDataFromSale(salesLive.data.sales[0], {
    shopName: 'Kathmahal Hardware',
    shopNameBn: 'কাঠমহল হার্ডওয়্যার',
    phone: '01711000000',
    address: 'Natore',
  });
  assert.equal(invData.number, 'INV-000101');
  assert.equal(invData.business.name, 'Kathmahal Hardware');
  assert.equal(invData.payments[0].method, 'bkash');
  assert.equal(invData.lines[0].name, 'Crown Cement');

  // Offline restore
  const salesOffline = await fetchSherErpSales({ db, isOnline: () => false });
  assert.equal(salesOffline.source, 'offline-cache');
  assert.equal(salesOffline.data.sales[0].invoiceId, 'INV-000101');

  const purchasesOffline = await fetchSherErpPurchases({ db, isOnline: () => false });
  assert.equal(purchasesOffline.source, 'offline-cache');
  assert.equal(purchasesOffline.data.purchases[0].purchaseId, 'PUR-000010');

  // 401 fails closed
  const unauthSales = await fetchSherErpSales({
    db,
    isOnline: () => true,
    fetchImpl: async () => new Response('Denied', { status: 401 }),
  });
  assert.equal(unauthSales.source, 'unauthorized');
  assert.equal(unauthSales.data, null);
});

test('Phase 8 RED/GREEN: submitOfflineSafeWrite queues offline FIFO writes, blocks online-only routes, and replays when reconnected', async () => {
  const db = createMemoryOfflineDb();
  let online = false;
  const sent = [];
  const engine = new SherErpOfflineSyncEngine({
    db,
    isOnline: () => online,
    fetchImpl: async (url, init) => {
      sent.push({ url, method: init?.method, body: JSON.parse(String(init?.body || '{}')) });
      return new Response(JSON.stringify({ success: true }), { status: 201 });
    },
  });

  // Online-only settings endpoint is rejected from offline outbox
  const blocked = await submitOfflineSafeWrite(engine, {
    endpoint: '/api/owner/settings',
    payload: { updates: {} },
  });
  assert.equal(blocked.status, 'blocked');

  // Offline POS draft queues in FIFO outbox
  const queued = await submitOfflineSafeWrite(engine, {
    endpoint: '/api/owner/pos/drafts',
    payload: { customerName: 'Test Buyer', total: 1200 },
  });
  assert.equal(queued.status, 'queued-offline');
  assert.equal(engine.getSnapshot().pendingCount, 1);

  // Reconnect online and sync FIFO
  online = true;
  await engine.syncNow();
  assert.equal(engine.getSnapshot().pendingCount, 0);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].url, '/api/owner/pos/drafts');
  assert.equal(sent[0].body.customerName, 'Test Buyer');

  // Online-only settings save reports offline-blocked when offline
  const offDesign = await saveInvoiceDesignOnline(createDefaultInvoiceDesign(), {
    isOnline: () => false,
  });
  assert.equal(offDesign.status, 'offline-blocked');
});
