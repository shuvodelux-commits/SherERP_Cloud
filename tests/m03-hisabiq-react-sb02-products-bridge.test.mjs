import test from 'node:test';
import assert from 'node:assert/strict';
import { createMemoryOfflineDb } from '../frontend/hisabiq-ui/src/integration/shererp-offline-db.ts';
import { createSherErpFetchBridge } from '../frontend/hisabiq-ui/src/integration/shererp-api-bridge.ts';
import {
  PRODUCTS_BRIDGE_SNAPSHOT_KEY,
  registerSherErpProductsBridge,
  toStableUlid,
} from '../frontend/hisabiq-ui/src/integration/shererp-products-bridge.ts';
import {
  decodeProduct,
  decodeProductList,
} from '../frontend/hisabiq-ui/src/integration/products.ts';
import { decodeCatalog } from '../frontend/hisabiq-ui/src/integration/catalog.ts';
import { decodeCatalogMetadataV1 } from '../frontend/hisabiq-ui/src/integration/catalog-metadata-v1.ts';
import {
  decodeInventoryAdjustments,
  decodeInventoryLotPage,
  decodeInventoryOverview,
} from '../frontend/hisabiq-ui/src/integration/inventory.ts';

const SAMPLE_CATALOG_ROWS = [
  {
    productId: 'PRD-000001',
    name: 'BSRM MS Rod 12mm',
    nameBn: 'বিএসআরএম রড ১২ মিমি',
    sku: 'ROD-12',
    barcode: '8901234567890',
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
    nameBn: 'ক্রাউন সিমেন্ট ৫০ কেজি',
    sku: 'CEM-50',
    barcode: '',
    category: 'Cement',
    brand: 'Crown',
    unit: 'Bag',
    listedPrice: '540.00',
    savedPurchasePrice: '505.00',
    stock: 8,
    minStock: '20',
    status: 'Active',
  },
];

const SAMPLE_LOTS = [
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
];

test('SB-02 RED/GREEN: /api/v1/products, /api/v1/catalog/metadata-v1, /api/v1/catalog, and /api/v1/inventory* decode strictly against HisabIQ_ui decoders and restore offline', async () => {
  const unregister = registerSherErpProductsBridge();
  const db = createMemoryOfflineDb();
  let online = true;
  let force401 = false;
  let networkCalls = 0;

  const baseFetch = async input => {
    networkCalls += 1;
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (force401) {
      return new Response(JSON.stringify({ message: 'Denied' }), {
        status: 401,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url === '/api/owner/catalog') {
      return new Response(JSON.stringify({ data: SAMPLE_CATALOG_ROWS }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url === '/api/owner/products/lots') {
      return new Response(JSON.stringify({ success: true, data: { lots: SAMPLE_LOTS } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return new Response('Not found', { status: 404 });
  };

  try {
    const bridgedFetch = createSherErpFetchBridge(baseFetch, { db, isOnline: () => online });

    // 1. GET /api/v1/products passes strict decodeProductList
    const prodRes = await bridgedFetch('/api/v1/products?limit=50', { method: 'GET' });
    assert.equal(prodRes.status, 200);
    const decodedList = decodeProductList(await prodRes.json());
    assert.equal(decodedList.data.length, 2);
    assert.equal(decodedList.summary.total, 2);
    assert.equal(decodedList.summary.active, 2);
    assert.equal(decodedList.summary.withoutBarcode, 1);
    assert.equal(decodedList.data[0].name, 'BSRM MS Rod 12mm');
    assert.equal(decodedList.data[0].sellingPriceMinor, 9650);
    assert.equal(decodedList.data[0].purchasePriceMinor, 8800);
    assert.equal(decodedList.data[0].stockQty, 420000);
    assert.equal(decodedList.data[0].stockStatus, 'IN_STOCK');
    assert.equal(decodedList.data[1].stockStatus, 'LOW_STOCK');
    assert.ok(await db.getSnapshot(PRODUCTS_BRIDGE_SNAPSHOT_KEY));

    // 2. Search filter works cleanly
    const searchRes = await bridgedFetch('/api/v1/products?search=Crown', { method: 'GET' });
    const searchList = decodeProductList(await searchRes.json());
    assert.equal(searchList.data.length, 1);
    assert.equal(searchList.data[0].name, 'Crown Cement 50kg');

    // 3. GET /api/v1/products/:ulid passes strict decodeProduct
    const targetUlid = toStableUlid('product', 'PRD-000001');
    const singleRes = await bridgedFetch(`/api/v1/products/${targetUlid}`, { method: 'GET' });
    assert.equal(singleRes.status, 200);
    const single = decodeProduct(await singleRes.json());
    assert.equal(single.data.id, targetUlid);
    assert.equal(single.data.sku, 'ROD-12');

    // 4. GET /api/v1/catalog/metadata-v1 and /api/v1/catalog pass strict decoders
    const metaRes = await bridgedFetch('/api/v1/catalog/metadata-v1', { method: 'GET' });
    assert.equal(metaRes.status, 200);
    const meta = decodeCatalogMetadataV1(await metaRes.json());
    assert.equal(meta.data.units.length, 2);
    assert.equal(meta.data.brands.length, 2);
    assert.equal(meta.data.categories.length, 2);
    assert.equal(meta.data.features.serialTracking, false);

    const legacyCatRes = await bridgedFetch('/api/v1/catalog', { method: 'GET' });
    assert.equal(legacyCatRes.status, 200);
    const legacyCat = decodeCatalog(await legacyCatRes.json());
    assert.equal(legacyCat.data.units.length, 2);

    // 5. Inventory overview, lots, and adjustments pass strict decoders
    const invRes = await bridgedFetch('/api/v1/inventory', { method: 'GET' });
    assert.equal(invRes.status, 200);
    const inv = decodeInventoryOverview(await invRes.json());
    assert.equal(inv.data.stock.length, 2);

    const lotsRes = await bridgedFetch('/api/v1/inventory/lots', { method: 'GET' });
    assert.equal(lotsRes.status, 200);
    const lots = decodeInventoryLotPage(await lotsRes.json());
    assert.equal(lots.data.data.length, 1);
    assert.equal(lots.data.data[0].qtyRemaining, 420000);
    assert.equal(lots.data.valuationMethod, 'FIFO');

    const adjRes = await bridgedFetch('/api/v1/inventory/adjustments', { method: 'GET' });
    assert.equal(adjRes.status, 200);
    const adj = decodeInventoryAdjustments(await adjRes.json());
    assert.deepEqual(adj.data, []);

    // 6. Offline restore serves cached products without calling network
    online = false;
    const callsBeforeOffline = networkCalls;
    const offRes = await bridgedFetch('/api/v1/products', { method: 'GET' });
    assert.equal(offRes.status, 200);
    const offList = decodeProductList(await offRes.json());
    assert.equal(offList.data.length, 2);
    assert.equal(networkCalls, callsBeforeOffline);

    // 7. Online 401 fails closed without leaking cached snapshot
    online = true;
    force401 = true;
    const unauthRes = await bridgedFetch('/api/v1/products', { method: 'GET' });
    assert.equal(unauthRes.status, 401);
  } finally {
    unregister();
  }
});
