/**
 * SB-LOT-03 (RED -> GREEN): POS 3-Mode Lot Selling Price integration
 * (`master_price`, `per_lot_price`, `latest_lot_price`) in `lotSellingPrice.ts`,
 * `usePosCart.ts`, and `CartTable.tsx`.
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

const { resolveLotSalePrice } = await import(
  '../frontend/hisabiq-ui/src/utils/lotSellingPrice.ts'
);

const readUi = (rel) =>
  readFileSync(new URL(`../frontend/hisabiq-ui/src/${rel}`, import.meta.url), 'utf8');

const sampleProduct = {
  id: 'PRD-000001',
  name: 'Granite Tile 24x24',
  sku: 'GT-24',
  category: 'Tiles',
  unit: 'Pcs',
  altUnit: { unit: 'Box', factor: 4 },
  purchasePrice: 550,
  sellPrice: 650,
  stock: 15,
  minStock: 5,
  active: true,
};

const sampleLots = [
  {
    id: 'LOT-V2-000001',
    productId: 'PRD-000001',
    label: 'PUR-V2-000001',
    receivedAt: '01 Nov 2026',
    quantity: 10,
    available: 5,
    unitCost: 550,
    sellingPrice: 680,
    source: 'Purchase',
  },
  {
    id: 'LOT-V2-000002',
    productId: 'PRD-000001',
    label: 'PUR-V2-000002',
    receivedAt: '10 Nov 2026',
    quantity: 10,
    available: 10,
    unitCost: 620,
    sellingPrice: 820,
    source: 'Purchase',
  },
];

const pctOffer = [
  {
    id: 'OFF-1',
    productId: 'PRD-000001',
    name: '10% Festive Off',
    discountType: 'Percentage',
    value: 10,
    priceUnit: 'Pcs',
    startAt: '2026-01-01T00:00:00.000Z',
    endAt: '2027-12-31T23:59:59.000Z',
    enabled: true,
  },
];

test('SB-LOT-03 RED/GREEN: resolveLotSalePrice honors all 3 LotSellingPriceModes (master_price, per_lot_price, latest_lot_price), preferredLotId, unit scaling & active offers', () => {
  // 1. Mode 1: master_price -> always uses product master sellPrice (650), never mixed even when spanning 2 lots
  const m1 = resolveLotSalePrice(sampleProduct, 'Pcs', 8, sampleLots, [], { mode: 'master_price' });
  assert.equal(m1.price, 650);
  assert.equal(m1.mixed, false);
  assert.equal(m1.source, 'product');

  // Mode 1 with compound unit (Box = 4 Pcs) + 10% offer -> 650 * 4 * 0.9 = 2340
  const m1BoxOffer = resolveLotSalePrice(sampleProduct, 'Box', 4, sampleLots, pctOffer, { mode: 'master_price' });
  assert.equal(m1BoxOffer.price, 2340);
  assert.equal(m1BoxOffer.mixed, false);

  // 2. Mode 2: per_lot_price -> FIFO picks LOT-1 (680); spanning LOT-1 (5) + LOT-2 (3) flags mixed = true
  const m2Single = resolveLotSalePrice(sampleProduct, 'Pcs', 3, sampleLots, [], { mode: 'per_lot_price' });
  assert.equal(m2Single.price, 680);
  assert.equal(m2Single.mixed, false);
  assert.equal(m2Single.source, 'lot');

  const m2Span = resolveLotSalePrice(sampleProduct, 'Pcs', 8, sampleLots, [], { mode: 'per_lot_price' });
  assert.equal(m2Span.price, 680);
  assert.equal(m2Span.mixed, true);
  assert.equal(m2Span.source, 'lot');

  // Mode 2 with explicit preferredLotId = LOT-2 -> charges LOT-2 price (820), mixed = false for qty 5
  const m2Pick = resolveLotSalePrice(sampleProduct, 'Pcs', 5, sampleLots, [], {
    mode: 'per_lot_price',
    preferredLotId: 'LOT-V2-000002',
  });
  assert.equal(m2Pick.price, 820);
  assert.equal(m2Pick.mixed, false);
  assert.equal(m2Pick.source, 'lot');

  // 3. Mode 3: latest_lot_price -> sells older LOT-1 stock at newest LOT-2 market price (820), never mixed!
  const m3 = resolveLotSalePrice(sampleProduct, 'Pcs', 3, sampleLots, [], { mode: 'latest_lot_price' });
  assert.equal(m3.price, 820);
  assert.equal(m3.mixed, false);
  assert.equal(m3.source, 'lot');

  // Mode 3 spanning both lots with Box (4 Pcs) + 10% offer -> 820 * 4 * 0.9 = 2952, mixed = false
  const m3SpanOffer = resolveLotSalePrice(sampleProduct, 'Box', 8, sampleLots, pctOffer, {
    mode: 'latest_lot_price',
  });
  assert.equal(m3SpanOffer.price, 2952);
  assert.equal(m3SpanOffer.mixed, false);
  assert.equal(m3SpanOffer.source, 'lot');
});

test('SB-LOT-03 RED/GREEN: usePosCart.ts and CartTable.tsx read tenant lotSellingPriceMode and pass it to resolveLotSalePrice', () => {
  const hook = readUi('hooks/usePosCart.ts');
  assert.match(hook, /normalizeLotSellingPriceMode/, 'usePosCart must import/use normalizeLotSellingPriceMode');
  assert.match(hook, /state\.sections\.products\.lotSellingPriceMode/, 'usePosCart must read state.sections.products.lotSellingPriceMode');
  assert.match(hook, /resolveLotSalePrice\([^\n]*\{\s*mode:\s*lotPricingMode\s*\}/, 'usePosCart must pass { mode: lotPricingMode } to resolveLotSalePrice');
  // Preserve existing tile guard required by m01-pos-handheld-tablet-ux.test.mjs
  assert.match(hook, /if\s*\(patch\.unit\s*&&\s*patch\.unit\s*!==\s*l\.unit\s*&&\s*!l\.product\.tileSpec\?\.enabled\)/);

  const cart = readUi('components/pos/CartTable.tsx');
  assert.match(cart, /useTenantSettings/, 'CartTable must read tenant settings for lotSellingPriceMode');
  assert.match(cart, /normalizeLotSellingPriceMode/, 'CartTable must normalize lotSellingPriceMode');
  assert.match(cart, /resolveLotSalePrice\([^\n]*\{\s*mode:\s*lotPricingMode\s*\}/, 'CartTable must pass { mode: lotPricingMode } to resolveLotSalePrice');
});
