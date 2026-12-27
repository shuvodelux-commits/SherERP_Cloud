/**
 * SB-LOT-06 (RED -> GREEN): KISS Guard for POS Lot Picker.
 * Ensures the POS lot picker stays strictly hidden in `master_price` and `latest_lot_price`
 * modes (and for non-conflicting / product-override / single-lot SKUs), and only highlights
 * on multi-lot Mode 2 (`per_lot_price`) price conflicts.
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

const lotSellingPriceMod = await import(
  '../frontend/hisabiq-ui/src/utils/lotSellingPrice.ts'
);

const readUi = (rel) =>
  readFileSync(new URL(`../frontend/hisabiq-ui/src/${rel}`, import.meta.url), 'utf8');

const baseProduct = {
  id: 'PRD-000010',
  name: 'Basin Mixer Tap',
  sku: 'BMT-10',
  category: 'Sanitary',
  unit: 'Pcs',
  purchasePrice: 1200,
  sellPrice: 1500,
  stock: 15,
  minStock: 2,
  active: true,
};

const multiPriceLots = [
  {
    id: 'LOT-V2-000101',
    productId: 'PRD-000010',
    label: 'PUR-V2-000101',
    receivedAt: '2026-11-01',
    quantity: 10,
    available: 5,
    unitCost: 1200,
    sellingPrice: 1500,
    source: 'Purchase',
  },
  {
    id: 'LOT-V2-000102',
    productId: 'PRD-000010',
    label: 'PUR-V2-000102',
    receivedAt: '2026-11-15',
    quantity: 10,
    available: 10,
    unitCost: 1350,
    sellingPrice: 1750,
    source: 'Purchase',
  },
];

const samePriceLots = [
  { ...multiPriceLots[0], sellingPrice: 1500 },
  { ...multiPriceLots[1], sellingPrice: 1500 },
];

test('SB-LOT-06 RED/GREEN: resolvePosLotPickerState hides picker in master_price & latest_lot_price and on non-conflicting SKUs, and highlights ONLY on multi-lot Mode 2 conflicts', () => {
  assert.equal(
    typeof lotSellingPriceMod.resolvePosLotPickerState,
    'function',
    'resolvePosLotPickerState must be exported from lotSellingPrice.ts',
  );
  const { resolvePosLotPickerState } = lotSellingPriceMod;

  // 1. Mode 1 (master_price): ALWAYS hidden, never highlighted, even when spanning 2 differently priced lots + stale preferredLotId
  const m1 = resolvePosLotPickerState(baseProduct, 'Pcs', 8, multiPriceLots, [], {
    mode: 'master_price',
    preferredLotId: 'LOT-V2-000102',
  });
  assert.equal(m1.visible, false, 'Mode 1 must keep POS lot picker hidden');
  assert.equal(m1.highlightConflict, false, 'Mode 1 must never highlight lot conflict');
  assert.deepEqual(m1.options, []);
  assert.equal(m1.lotPrice.price, 1500);

  // 2. Mode 3 (latest_lot_price): ALWAYS hidden, never highlighted, even when spanning 2 differently priced lots + stale preferredLotId
  const m3 = resolvePosLotPickerState(baseProduct, 'Pcs', 8, multiPriceLots, [], {
    mode: 'latest_lot_price',
    preferredLotId: 'LOT-V2-000101',
  });
  assert.equal(m3.visible, false, 'Mode 3 must keep POS lot picker hidden');
  assert.equal(m3.highlightConflict, false, 'Mode 3 must never highlight lot conflict');
  assert.deepEqual(m3.options, []);
  assert.equal(m3.lotPrice.price, 1750);

  // 3. Mode 2 (per_lot_price) with 2 lots at IDENTICAL selling prices -> hidden (KISS: zero clutter when no price difference)
  const m2Same = resolvePosLotPickerState(baseProduct, 'Pcs', 8, samePriceLots, [], {
    mode: 'per_lot_price',
  });
  assert.equal(m2Same.visible, false, 'Mode 2 with identical lot prices must stay hidden (KISS)');
  assert.equal(m2Same.highlightConflict, false);
  assert.deepEqual(m2Same.options, []);

  // 4. Mode 2 with single active lot -> hidden
  const m2SingleLot = resolvePosLotPickerState(baseProduct, 'Pcs', 3, [multiPriceLots[0]], [], {
    mode: 'per_lot_price',
  });
  assert.equal(m2SingleLot.visible, false);
  assert.equal(m2SingleLot.highlightConflict, false);

  // 5. Mode 2 with useDefaultPriceForAllLots / Service / Bundle / Tile -> hidden
  for (const overrideProd of [
    { ...baseProduct, useDefaultPriceForAllLots: true },
    { ...baseProduct, kind: 'Service' },
    { ...baseProduct, kind: 'Bundle' },
    { ...baseProduct, tileSpec: { enabled: true } },
  ]) {
    const res = resolvePosLotPickerState(overrideProd, 'Pcs', 8, multiPriceLots, [], {
      mode: 'per_lot_price',
    });
    assert.equal(res.visible, false);
    assert.equal(res.highlightConflict, false);
  }

  // 6. Mode 2 with 2 distinct-price lots, qty=3 (fits in LOT-1) -> visible (neutral), NOT highlighted
  const m2Fits = resolvePosLotPickerState(baseProduct, 'Pcs', 3, multiPriceLots, [], {
    mode: 'per_lot_price',
  });
  assert.equal(m2Fits.visible, true);
  assert.equal(m2Fits.highlightConflict, false, 'Single-lot fit must NOT highlight as conflict');
  assert.equal(m2Fits.options.length, 2);

  // 7. Mode 2 with 2 distinct-price lots, qty=8 (spans LOT-1 + LOT-2) -> visible AND highlighted conflict!
  const m2Conflict = resolvePosLotPickerState(baseProduct, 'Pcs', 8, multiPriceLots, [], {
    mode: 'per_lot_price',
  });
  assert.equal(m2Conflict.visible, true);
  assert.equal(m2Conflict.highlightConflict, true, 'Multi-lot Mode 2 price span must highlight conflict');
  assert.equal(m2Conflict.lotPrice.mixed, true);
  assert.equal(m2Conflict.options.length, 2);

  // 8. Mode 2 conflict resolved by pinning LOT-2 (available=10 >= qty=8) -> visible, highlight clears!
  const m2Pinned = resolvePosLotPickerState(baseProduct, 'Pcs', 8, multiPriceLots, [], {
    mode: 'per_lot_price',
    preferredLotId: 'LOT-V2-000102',
  });
  assert.equal(m2Pinned.visible, true);
  assert.equal(m2Pinned.highlightConflict, false, 'Pinning a lot with enough stock must clear conflict highlight');
  assert.equal(m2Pinned.lotPrice.price, 1750);
});

test('SB-LOT-06 RED/GREEN: CartTable, PosLineEditSheet, and Pos.tsx wire resolvePosLotPickerState, conflict-only highlighting, and Mode-2-only lotId checkout guard', () => {
  const cart = readUi('components/pos/CartTable.tsx');
  assert.match(cart, /resolvePosLotPickerState/, 'CartTable must delegate lot picker visibility/conflict guard to resolvePosLotPickerState');
  assert.match(cart, /data-pos-lot-conflict=\{[^}]*highlightConflict/, 'CartTable must expose data-pos-lot-conflict driven by highlightConflict');

  const sheet = readUi('components/pos/PosLineEditSheet.tsx');
  assert.match(sheet, /data-pos-lot-conflict=\{lotPriceMixed\s*\?\s*'true'\s*:\s*'false'\}/, 'PosLineEditSheet must expose data-pos-lot-conflict driven by lotPriceMixed');

  const pos = readUi('pages/Pos.tsx');
  assert.match(pos, /normalizeLotSellingPriceMode/, 'Pos.tsx must normalize tenant lotSellingPriceMode');
  assert.match(pos, /lotPricingMode\s*===\s*'per_lot_price'\s*&&\s*l\.lotId/, 'Pos.tsx must only forward lotId when lotPricingMode === per_lot_price');
});
