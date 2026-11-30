import test from 'node:test';
import assert from 'node:assert/strict';
import { createMemoryOfflineDb } from '../frontend/hisabiq-ui/src/integration/shererp-offline-db.ts';
import {
  PRODUCTS_SNAPSHOT_KEY,
  fetchSherErpProducts,
  normalizeSherErpCatalog,
  normalizeSherErpStockLots,
} from '../frontend/hisabiq-ui/src/integration/shererp-products-adapter.ts';

test('Phase 3 RED/GREEN: fetchSherErpProducts caches live /api/owner/catalog + /api/owner/products/lots into IndexedDB and restores cleanly offline', async () => {
  const db = createMemoryOfflineDb();

  // 1. Empty offline device returns empty-offline (never fabricated demo products)
  const emptyOffline = await fetchSherErpProducts({
    db,
    isOnline: () => false,
    fetchImpl: async () => { throw new Error('Should not call fetch while offline'); },
  });
  assert.equal(emptyOffline.source, 'empty-offline');
  assert.equal(emptyOffline.data, null);

  // 2. Online fetch hits /api/owner/catalog + /api/owner/products/lots (same-origin, zero query params)
  const seenRequests = [];
  const onlineFetch = async (url, init) => {
    seenRequests.push({ url, method: init?.method, credentials: init?.credentials });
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
          {
            productId: 'PRD-000002',
            name: 'Crown Cement 50kg',
            category: 'Cement',
            brand: 'Crown',
            unit: 'Bag',
            listedPrice: '540.00',
            savedPurchasePrice: '505.00',
            stock: 8,
            minStock: '20',
            status: 'Active',
          },
        ],
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (url === '/api/owner/products/lots') {
      return new Response(JSON.stringify({
        success: true,
        data: {
          lots: [
            {
              lotId: 'LOT-000001',
              productId: 'PRD-000001',
              productName: 'BSRM MS Rod 12mm',
              purchaseId: 'PUR-000010',
              purchasedOn: '2026-11-28',
              receivedQty: 500,
              remainingQty: 420,
              unitCost: 88,
              sellPrice: 96.5,
            },
          ],
        },
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    return new Response('Not found', { status: 404 });
  };

  const live = await fetchSherErpProducts({ db, fetchImpl: onlineFetch, isOnline: () => true });
  assert.equal(live.source, 'live');
  assert.deepEqual(
    seenRequests.map(r => ({ url: r.url, credentials: r.credentials })),
    [
      { url: '/api/owner/catalog', credentials: 'same-origin' },
      { url: '/api/owner/products/lots', credentials: 'same-origin' },
    ],
  );
  assert.equal(live.data.products.length, 2);
  assert.equal(live.data.lotsAvailable, true);
  assert.equal(live.data.lots.length, 1);
  assert.equal(live.data.summary.totalProducts, 2);
  assert.equal(live.data.summary.activeProducts, 2);
  assert.equal(live.data.summary.lowStockCount, 1);
  assert.equal(live.data.summary.totalStockUnits, 428);
  assert.equal(live.data.summary.totalStockValue, 41000);
  assert.ok(await db.getSnapshot(PRODUCTS_SNAPSHOT_KEY), 'Products snapshot must be persisted in IndexedDB');

  // 3. Offline restore returns exact cached catalog & lots
  const cached = await fetchSherErpProducts({
    db,
    isOnline: () => false,
    fetchImpl: async () => { throw new Error('Should not call fetch while offline'); },
  });
  assert.equal(cached.source, 'offline-cache');
  assert.equal(cached.data.products.length, 2);
  assert.equal(cached.data.lots.length, 1);
  assert.equal(cached.data.products[0].productId, 'PRD-000001');
  assert.equal(typeof cached.updatedAtMs, 'number');

  // 4. Online 401 fails closed without leaking cached snapshot
  const unauth = await fetchSherErpProducts({
    db,
    isOnline: () => true,
    fetchImpl: async () => new Response(JSON.stringify({ error: 'Owner setup denied' }), { status: 401 }),
  });
  assert.equal(unauth.source, 'unauthorized');
  assert.equal(unauth.data, null);
});

test('Phase 3 RED/GREEN: fetchSherErpProducts stays live when /api/owner/products/lots is feature-gated (404)', async () => {
  const db = createMemoryOfflineDb();
  const res = await fetchSherErpProducts({
    db,
    isOnline: () => true,
    fetchImpl: async url => {
      if (url === '/api/owner/catalog') {
        return new Response(JSON.stringify({
          data: [
            {
              productId: 'P1',
              name: 'Fixture Drill',
              category: 'Tools',
              brand: 'Maker',
              unit: 'Each',
              listedPrice: '12.50',
              savedPurchasePrice: '8.25',
              stockAtBackup: '19.125',
            },
          ],
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      return new Response('Not found', { status: 404 });
    },
  });

  assert.equal(res.source, 'live');
  assert.equal(res.data.lotsAvailable, false);
  assert.deepEqual(res.data.lots, []);
  assert.equal(res.data.products.length, 1);
  assert.equal(res.data.products[0].stock, 19.125);
  assert.equal(res.data.products[0].listedPrice, 12.5);
  assert.equal(res.data.products[0].savedPurchasePrice, 8.25);
});

test('Phase 3 RED/GREEN: normalizers handle micro/paisa lot rows and low-stock / inactive flags accurately', () => {
  const catalog = normalizeSherErpCatalog({
    data: [
      {
        productId: 'PRD-1',
        name: 'Active Low',
        listedPrice: '100',
        stock: 5,
        minStock: '5',
        status: 'Active',
      },
      {
        productId: 'PRD-2',
        name: 'Inactive Zero',
        listedPrice: '50',
        stock: 0,
        minStock: '10',
        status: 'Inactive',
      },
    ],
  });
  assert.equal(catalog.products[0].isLowStock, true);
  assert.equal(catalog.products[1].isLowStock, false);

  const lots = normalizeSherErpStockLots({
    data: [
      {
        sequence: 7,
        product_id: 'PRD-1',
        purchase_sequence: 3,
        received_micro: 2_500_000,
        qty_micro: 1_250_000,
        unit_cost_paisa: 8550,
        purchased_on: '2026-11-29',
      },
    ],
  });
  assert.equal(lots.length, 1);
  assert.equal(lots[0].lotId, '7');
  assert.equal(lots[0].receivedQty, 2.5);
  assert.equal(lots[0].remainingQty, 1.25);
  assert.equal(lots[0].unitCost, 85.5);
});
