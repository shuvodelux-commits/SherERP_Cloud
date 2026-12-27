/**
 * SB-LOT-04 (RED -> GREEN): POS Mode 2 Per-Lot Picker, Split-by-Lot helper,
 * and `lotId` submission via `buildPosSaleApiBody` -> `POST /api/owner/v2/sales`.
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
const { hydrateSherErpLiveStores, persistSherErpPosSale } = await import(
  '../frontend/hisabiq-ui/src/integration/shererp-live-store.ts'
);

const readUi = (rel) =>
  readFileSync(new URL(`../frontend/hisabiq-ui/src/${rel}`, import.meta.url), 'utf8');

test('SB-LOT-04 RED/GREEN: persistSherErpPosSale forwards optional line lotId in POST /api/owner/v2/sales items and omits it when absent', async () => {
  const db = createMemoryOfflineDb();
  let capturedSaleBody = null;

  const fetchImpl = async (input, init) => {
    const url = typeof input === 'string' ? input : String(input);
    if (url === '/api/owner/v2/sales' && init?.method === 'POST') {
      capturedSaleBody = JSON.parse(String(init.body || '{}'));
      return new Response(
        JSON.stringify({ success: true, data: { invoiceId: 'INV-V2-000777' } }),
        { status: 200 },
      );
    }
    return new Response(JSON.stringify({ success: true, data: {} }), { status: 200 });
  };

  await hydrateSherErpLiveStores({ db, fetchImpl, isOnline: () => true });

  const res = await persistSherErpPosSale({
    invoice: 'INV-LOCAL-1',
    subtotal: 2140,
    discount: 0,
    total: 2140,
    paid: 2140,
    due: 0,
    method: 'Cash',
    payments: [{ method: 'Cash', account: 'Cash counter', amount: 2140 }],
    lines: [
      {
        productId: 'PRD-000001',
        name: 'Granite Tile 24x24',
        soldBaseQuantity: 2,
        unit: 'Pcs',
        price: 820,
        total: 1640,
        lotId: 'LOT-V2-000002',
      },
      {
        productId: 'PRD-000002',
        name: 'LED Bulb 12W',
        soldBaseQuantity: 1,
        unit: 'Pcs',
        price: 500,
        total: 500,
      },
    ],
  });

  assert.equal(res.ok, true, 'POS sale must succeed');
  assert.ok(capturedSaleBody, 'POST /api/owner/v2/sales body must be captured');
  assert.equal(capturedSaleBody.items.length, 2);
  assert.equal(
    capturedSaleBody.items[0].lotId,
    'LOT-V2-000002',
    'Selected Mode 2 lotId must be forwarded in POST /api/owner/v2/sales item payload',
  );
  assert.equal(
    'lotId' in capturedSaleBody.items[1],
    false,
    'Items without explicit lotId must omit lotId so backend uses automatic FIFO',
  );
});

test('SB-LOT-04 RED/GREEN: usePosCart, Pos.tsx, CartTable, and PosLineEditSheet wire Mode 2 lot picker, split-by-lot, and lotId checkout without touching payment UI', () => {
  const hook = readUi('hooks/usePosCart.ts');
  assert.match(hook, /lotId\?:\s*string;/, 'CartLine must include optional lotId?: string');
  assert.match(hook, /splitLineByLots/, 'usePosCart must expose splitLineByLots helper for Mode 2 multi-lot lines');
  assert.match(hook, /preferredLotId:\s*next\.lotId\s*\?\?\s*null/, 'usePosCart must pass preferredLotId when lotId or unit changes');

  const pos = readUi('pages/Pos.tsx');
  assert.match(pos, /onSplitByLots=\{cart\.splitLineByLots\}/, 'Pos.tsx must pass onSplitByLots to CartTable');
  assert.match(pos, /lotId:\s*l\.lotId/, 'Pos.tsx must forward l.lotId into CompletedSale lines for persistSherErpPosSale');

  const cart = readUi('components/pos/CartTable.tsx');
  assert.match(cart, /data-pos-lot-picker=\{l\.key\}/, 'CartTable desktop view must render compact Mode 2 lot picker');
  assert.match(cart, /data-pos-split-lot=\{l\.key\}/, 'CartTable desktop view must render Split by lot trigger when mixed');
  assert.match(cart, /lotPricingMode\s*===\s*'per_lot_price'/, 'Mode 2 lot picker must only render in per_lot_price mode');

  const sheet = readUi('components/pos/PosLineEditSheet.tsx');
  assert.match(sheet, /data-pos-sheet-lot-picker=\{l\.key\}/, 'PosLineEditSheet must render compact Mode 2 lot picker');
  assert.match(sheet, /data-pos-sheet-split-lot=\{l\.key\}/, 'PosLineEditSheet must render Split by lot trigger when mixed');
});
