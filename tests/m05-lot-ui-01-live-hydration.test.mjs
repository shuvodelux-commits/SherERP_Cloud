/**
 * SB-LOT-01 (RED -> GREEN): Live Store Hydration for Per-Lot Selling Price (`unitSell`),
 * Stock History `qtyDelta`/`balanceAfter`, and Exact Return `lotId`/`unitCost`.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, resolve } from 'node:path';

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

const { createMemoryOfflineDb } = await import(
  '../frontend/hisabiq-ui/src/integration/shererp-offline-db.ts'
);
const { hydrateSherErpLiveStores } = await import(
  '../frontend/hisabiq-ui/src/integration/shererp-live-store.ts'
);
const { getProductImportPreviewSnapshot } = await import(
  '../frontend/hisabiq-ui/src/data/productImportPreviewStore.ts'
);

test('SB-LOT-01 RED/GREEN: hydrateSherErpLiveStores maps lot unitSell -> StockLot.sellingPrice and history qtyDelta/balanceAfter/lotId/unitCost -> StockMovement', async () => {
  const db = createMemoryOfflineDb();
  const fetchImpl = async (input) => {
    const url = typeof input === 'string' ? input : String(input);
    if (url === '/api/owner/dashboard') {
      return new Response(JSON.stringify({ success: true, data: {} }), { status: 200 });
    }
    if (url === '/api/owner/catalog') {
      return new Response(
        JSON.stringify({
          data: [
            {
              productId: 'PRD-000001',
              name: 'Granite Tile 24x24',
              sku: 'GT-24',
              category: 'Tiles',
              unit: 'Pcs',
              listedPrice: '650',
              savedPurchasePrice: '550',
              stock: 13,
              status: 'Active',
            },
          ],
        }),
        { status: 200 },
      );
    }
    if (url === '/api/owner/products/lots') {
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
                remainingQty: 3,
                unitCost: 550,
                unitSell: 720,
                purchasedOn: '2026-11-01',
                isUnpriced: false,
              },
              {
                lotId: 'LOT-V2-000002',
                purchaseId: 'PUR-V2-000002',
                productId: 'PRD-000001',
                receivedQty: 10,
                remainingQty: 10,
                unitCost: 600,
                unitSell: 0,
                purchasedOn: '2026-11-10',
                isUnpriced: false,
              },
            ],
          },
        }),
        { status: 200 },
      );
    }
    if (url === '/api/owner/products/history') {
      return new Response(
        JSON.stringify({
          success: true,
          data: {
            movements: [
              {
                id: 'RET-LOT-1',
                productId: 'PRD-000001',
                date: '2026-11-15',
                type: 'Return',
                qtyDelta: 3,
                balanceAfter: 13,
                reference: 'SRB-000001',
                lotId: 'LOT-V2-000001',
                unitCost: 550,
                note: 'Returned to LOT-V2-000001 (Cost ৳550)',
              },
              {
                id: 'V2-SAL-1',
                productId: 'PRD-000001',
                date: '2026-11-12',
                type: 'Sale',
                qtyDelta: -10,
                balanceAfter: null,
                reference: 'INV-V2-000001',
                lotId: 'LOT-V2-000001',
                unitCost: 550,
                note: 'POS V2 sale',
              },
              {
                id: 'PR-RET-1',
                productId: 'PRD-000001',
                date: '2026-11-16',
                type: 'Purchase Return',
                qtyDelta: -2,
                balanceAfter: 11,
                reference: 'PRT-000001',
                lotId: 'LOT-V2-000002',
                unitCost: 600,
                note: 'Supplier defective return',
              },
            ],
          },
        }),
        { status: 200 },
      );
    }
    return new Response(JSON.stringify({ success: true, data: {} }), { status: 200 });
  };

  const hydrated = await hydrateSherErpLiveStores({ db, fetchImpl, isOnline: () => true });
  assert.equal(hydrated.status, 'ok');

  const snap = getProductImportPreviewSnapshot();

  // 1. Per-lot unitSell -> StockLot.sellingPrice (positive only; 0 stays undefined)
  const lot1 = snap.lots.find((l) => l.id === 'LOT-V2-000001');
  const lot2 = snap.lots.find((l) => l.id === 'LOT-V2-000002');
  assert.ok(lot1, 'LOT-V2-000001 must hydrate');
  assert.ok(lot2, 'LOT-V2-000002 must hydrate');
  assert.equal(lot1.sellingPrice, 720, 'Positive unitSell must hydrate onto StockLot.sellingPrice');
  assert.equal(lot2.sellingPrice, undefined, 'Zero unitSell must remain undefined (fallback to master/mode)');

  // 2. Stock History qtyDelta, balanceAfter, lotId, and unitCost must hydrate cleanly
  const retMov = snap.movements.find((m) => m.id === 'RET-LOT-1');
  const saleMov = snap.movements.find((m) => m.id === 'V2-SAL-1');
  assert.ok(retMov, 'Return stock movement must hydrate');
  assert.equal(retMov.quantity, 3, 'qtyDelta must hydrate onto StockMovement.quantity');
  assert.equal(retMov.balance, 13, 'balanceAfter must hydrate onto StockMovement.balance');
  assert.equal(retMov.lotId, 'LOT-V2-000001', 'lotId must hydrate onto StockMovement.lotId');
  assert.equal(retMov.unitCost, 550, 'unitCost must hydrate onto StockMovement.unitCost');

  assert.ok(saleMov, 'Sale stock movement must hydrate');
  assert.equal(saleMov.quantity, -10, 'Negative qtyDelta must preserve sign on StockMovement.quantity');
  assert.equal(saleMov.lotId, 'LOT-V2-000001');
  assert.equal(saleMov.unitCost, 550);

  const prMov = snap.movements.find((m) => m.id === 'PR-RET-1');
  assert.ok(prMov, 'Purchase Return movement must hydrate');
  assert.equal(prMov.type, 'Return', 'Purchase Return must classify as Return, not Purchase');
  assert.equal(prMov.quantity, -2);
  assert.equal(prMov.balance, 11);
  assert.equal(prMov.lotId, 'LOT-V2-000002');
  assert.equal(prMov.unitCost, 600);
});
