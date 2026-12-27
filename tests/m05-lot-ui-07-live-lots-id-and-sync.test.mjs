/**
 * SB-LOT-07 (RED -> GREEN): Fix live Stock Lots synthetic lot IDs (`PUR-...-lot-0`)
 * that caused `/api/owner/products/lots/update-price` to reject with
 * "Valid lotId and positive newSellingPrice are required.", plus live store sync
 * after lot selling-price / cost updates and Phase 2 hydration in Products.tsx.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, resolve } from 'node:path';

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

const { createMemoryOfflineDb } = await import(
  '../frontend/hisabiq-ui/src/integration/shererp-offline-db.ts'
);
const {
  hydrateSherErpLiveStores,
  updateSherErpLotSellingPrice,
  correctSherErpLotCost,
} = await import('../frontend/hisabiq-ui/src/integration/shererp-live-store.ts');
const {
  availableStockLots,
  availableStockMovements,
  createPreviewPurchase,
} = await import('../frontend/hisabiq-ui/src/data/erpDemoStore.ts');

const readUi = (rel) =>
  readFileSync(new URL(`../frontend/hisabiq-ui/src/${rel}`, import.meta.url), 'utf8');

test('SB-LOT-07 RED/GREEN: live hydration produces only authoritative D1 lot IDs (no PUR-...-lot-0 duplicates) and syncs updated lot price/cost into store immediately', async () => {
  const db = createMemoryOfflineDb();
  let capturedUpdateBody = null;

  const fetchImpl = async (input, init) => {
    const url = typeof input === 'string' ? input : String(input);
    const method = (init?.method || 'GET').toUpperCase();
    if (url === '/api/owner/catalog' && method === 'GET') {
      return new Response(
        JSON.stringify({
          success: true,
          data: [
            {
              productId: 'PRD-000001',
              name: 'Granite Tile 24x24',
              sku: 'GT-24',
              category: 'Tiles',
              unit: 'Pcs',
              stock: 10,
              listedPrice: 650,
              savedPurchasePrice: 550,
              status: 'Active',
            },
          ],
        }),
        { status: 200 },
      );
    }
    if (url === '/api/owner/products/lots' && method === 'GET') {
      return new Response(
        JSON.stringify({
          success: true,
          data: {
            lots: [
              {
                lotId: 'LOT-V2-000001',
                purchaseId: 'PUR-V2-000001',
                productId: 'PRD-000001',
                receivedQty: 10,
                remainingQty: 10,
                unitCost: 550,
                unitSell: 680,
                purchasedOn: '2026-12-20',
              },
            ],
          },
        }),
        { status: 200 },
      );
    }
    if (url === '/api/owner/v2/purchases' && method === 'GET') {
      return new Response(
        JSON.stringify({
          success: true,
          data: {
            purchases: [
              {
                purchaseId: 'PUR-V2-000001',
                date: '2026-12-20',
                supplierId: 'SUP-000001',
                supplierName: 'Padma Ceramics',
                total: 5500,
                paid: 5500,
                items: [
                  {
                    productId: 'PRD-000001',
                    name: 'Granite Tile 24x24',
                    qty: 10,
                    unit: 'Pcs',
                    unitCost: 550,
                    sellingPrice: 680,
                  },
                ],
              },
            ],
          },
        }),
        { status: 200 },
      );
    }
    if (url === '/api/owner/products/history' && method === 'GET') {
      return new Response(
        JSON.stringify({
          success: true,
          data: {
            history: [
              {
                movementId: 'MOV-1',
                productId: 'PRD-000001',
                date: '2026-12-20',
                type: 'Purchase',
                qtyDelta: 10,
                balanceAfter: 10,
                reference: 'PUR-V2-000001',
                lotId: 'LOT-V2-000001',
                unitCost: 550,
              },
            ],
          },
        }),
        { status: 200 },
      );
    }
    if (url === '/api/owner/products/lots/update-price' && method === 'POST') {
      capturedUpdateBody = JSON.parse(String(init?.body || '{}'));
      return new Response(
        JSON.stringify({
          success: true,
          data: { lotId: capturedUpdateBody.lotId, unitSell: Number(capturedUpdateBody.newSellingPrice) },
        }),
        { status: 200 },
      );
    }
    if (url === '/api/owner/products/lots/correct-cost' && method === 'POST') {
      return new Response(
        JSON.stringify({
          success: true,
          data: { correctedCount: 1, historicalCogsDelta: 0 },
        }),
        { status: 200 },
      );
    }
    return new Response(JSON.stringify({ success: true, data: {} }), { status: 200 });
  };

  await hydrateSherErpLiveStores({ db, fetchImpl, isOnline: () => true });

  // 1. No duplicate synthetic `PUR-V2-000001-lot-0` lot should be prepended in live mode
  const lots = availableStockLots();
  assert.equal(lots.length, 1, `Expected exactly 1 real D1 lot, got ${lots.map((l) => l.id).join(', ')}`);
  assert.equal(lots[0].id, 'LOT-V2-000001');
  assert.equal(lots[0].sellingPrice, 680);

  // 2. No duplicate synthetic `PUR-V2-000001-movement-0` movement should be appended in live mode
  const movs = availableStockMovements();
  assert.equal(movs.length, 1, `Expected 1 real stock history row, got ${movs.map((m) => m.id).join(', ')}`);
  assert.equal(movs[0].lotId, 'LOT-V2-000001');

  // 3. Updating lot selling price updates productImportPreviewStore immediately (visible to POS & Products)
  const priceRes = await updateSherErpLotSellingPrice({
    lotId: lots[0].id,
    newSellingPrice: 750,
    reason: 'Market rise',
  });
  assert.equal(priceRes.ok, true);
  assert.equal(capturedUpdateBody?.lotId, 'LOT-V2-000001');
  assert.equal(availableStockLots()[0].sellingPrice, 750, 'Updated lot sellingPrice must sync into store immediately');

  // 4. Correcting lot cost also syncs into store immediately
  const costRes = await correctSherErpLotCost({
    lotId: lots[0].id,
    unitCost: 610,
    reason: 'Supplier invoice update',
  });
  assert.equal(costRes.ok, true);
  assert.equal(availableStockLots()[0].unitCost, 610, 'Corrected lot unitCost must sync into store immediately');

  // 5. Newly created unhydrated local preview purchase still generates its preview lot in offline/preview mode
  createPreviewPurchase({
    id: 'PUR-LOCAL-NEW',
    ref: 'PUR-LOCAL-NEW',
    date: '2026-12-27',
    businessDate: '2026-12-27',
    supplierId: 'SUP-000001',
    supplier: 'Padma Ceramics',
    items: 'Granite Tile 24x24 × 2',
    subtotal: 1100,
    discount: 0,
    total: 1100,
    paid: 1100,
    inventoryLines: [{ productId: 'PRD-000001', quantity: 2, unitCost: 550, lotSellingPrice: 720 }],
  });
  assert.ok(
    availableStockLots().some((l) => l.id === 'PUR-LOCAL-NEW-lot-0'),
    'Unhydrated local preview purchases must still project preview lots',
  );
});

test('SB-LOT-07 RED/GREEN: Products.tsx re-syncs lots & movements on previewSnapshot updates and StockLotsView guards persisted lot IDs in live mode', () => {
  const products = readUi('pages/Products.tsx');
  assert.match(
    products,
    /useEffect\(\(\)\s*=>\s*\{[\s\S]*?setList\(availableProducts\(\)\);[\s\S]*?setLots\(availableStockLots\(\)\);[\s\S]*?setMovements\(availableStockMovements\(\)\);[\s\S]*?\},\s*\[previewSnapshot\]\)/,
    'Products.tsx must re-sync lots and movements whenever previewSnapshot updates after Phase 2 hydration',
  );

  const views = readUi('components/products/ProductInventoryViews.tsx');
  assert.match(
    views,
    /PERSISTED_LOT_ID_RE\s*=\s*\/\^LOT-\(\?:V2-\)\?\[0-9\]\{6,\}\$\//,
    'ProductInventoryViews must define PERSISTED_LOT_ID_RE matching backend parseLotId',
  );
  assert.match(
    views,
    /canEditPersistedLot/,
    'StockLotsView must gate live-mode lot price/cost edit triggers on canEditPersistedLot',
  );
});
