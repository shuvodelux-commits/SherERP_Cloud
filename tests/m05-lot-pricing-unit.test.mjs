/**
 * M05/M07 Comprehensive Pure Unit Test Suite — 3-Mode Lot Selling Price Engine,
 * FIFO Lot Draw Allocation, Exact Return Lot Pinning, Legacy Fallback, and
 * Frontend/Backend Byte-for-Byte Pricing Parity.
 *
 * Pure deterministic unit tests (zero database I/O).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  LOT_SELLING_PRICE_MODES,
  LOT_SELLING_PRICE_SETTING_KEY,
  allocateSaleLotDraws,
  formatLotId,
  normalizeLotSellingPriceMode,
  parseLotId,
  planExactReturnLotRestorations,
  resolvePosSalePricing,
  shouldSyncMasterSellingPriceOnPurchase,
  validateLotSellingPriceMode,
} from '../src/db/m05-lot-pricing-and-draws.ts';
import {
  LOT_SELLING_PRICE_MODE_OPTIONS,
  LOT_SELLING_PRICE_SETTING_KEY as CLIENT_SETTING_KEY,
  normalizeLotSellingPriceMode as normalizeClientMode,
  resolveClientPosLotPricing,
} from '../frontend/hisabiq-ui/src/utils/lotPricing.ts';

const MICRO = 1_000_000;

test('UNIT-LOT-01: Mode constants, validation, normalization & master-price sync rules across all 3 modes', () => {
  assert.equal(LOT_SELLING_PRICE_SETTING_KEY, 'Lot Selling Price Mode');
  assert.equal(CLIENT_SETTING_KEY, LOT_SELLING_PRICE_SETTING_KEY);
  assert.deepEqual([...LOT_SELLING_PRICE_MODES], ['master_price', 'per_lot_price', 'latest_lot_price']);
  assert.deepEqual(
    LOT_SELLING_PRICE_MODE_OPTIONS.map((o) => o.value),
    ['master_price', 'per_lot_price', 'latest_lot_price'],
  );

  // Valid modes (case-insensitive & trimmed on backend)
  assert.equal(validateLotSellingPriceMode('master_price'), 'master_price');
  assert.equal(validateLotSellingPriceMode('  PER_LOT_PRICE  '), 'per_lot_price');
  assert.equal(validateLotSellingPriceMode('Latest_Lot_Price'), 'latest_lot_price');

  // Invalid modes rejected fail-closed
  for (const bad of ['', '   ', 'fifo', 'manual', null, undefined, 123, {}, []]) {
    assert.equal(validateLotSellingPriceMode(bad), null);
    assert.equal(normalizeLotSellingPriceMode(bad), 'latest_lot_price');
    assert.equal(normalizeClientMode(bad), 'latest_lot_price');
  }

  // shouldSyncMasterSellingPriceOnPurchase matrix:
  // 1. master_price: never overwrites non-zero master price; only seeds when master is 0
  assert.equal(shouldSyncMasterSellingPriceOnPurchase('master_price', 70000, 85000), false);
  assert.equal(shouldSyncMasterSellingPriceOnPurchase('master_price', 70000, 50000), false);
  assert.equal(shouldSyncMasterSellingPriceOnPurchase('master_price', 0, 85000), true);
  assert.equal(shouldSyncMasterSellingPriceOnPurchase('master_price', 0, 0), false);
  assert.equal(shouldSyncMasterSellingPriceOnPurchase('master_price', 0, -500), false);

  // 2. per_lot_price: never overwrites non-zero master price; only seeds when master is 0
  assert.equal(shouldSyncMasterSellingPriceOnPurchase('per_lot_price', 70000, 85000), false);
  assert.equal(shouldSyncMasterSellingPriceOnPurchase('per_lot_price', 70000, 50000), false);
  assert.equal(shouldSyncMasterSellingPriceOnPurchase('per_lot_price', 0, 72000), true);

  // 3. latest_lot_price: always updates unless onlyIncrease=true blocks a price drop
  assert.equal(shouldSyncMasterSellingPriceOnPurchase('latest_lot_price', 70000, 85000), true);
  assert.equal(shouldSyncMasterSellingPriceOnPurchase('latest_lot_price', 85000, 70000), true);
  assert.equal(shouldSyncMasterSellingPriceOnPurchase('latest_lot_price', 85000, 70000, { onlyIncrease: true }), false);
  assert.equal(shouldSyncMasterSellingPriceOnPurchase('latest_lot_price', 85000, 85000, { onlyIncrease: true }), false);
  assert.equal(shouldSyncMasterSellingPriceOnPurchase('latest_lot_price', 85000, 90000, { onlyIncrease: true }), true);
  assert.equal(shouldSyncMasterSellingPriceOnPurchase('latest_lot_price', 70000, 0), false);
});

test('UNIT-LOT-02: formatLotId and parseLotId handle V1, V2, large sequences, and reject malformed IDs', () => {
  assert.equal(formatLotId('v1', 1), 'LOT-000001');
  assert.equal(formatLotId('v1', 101), 'LOT-000101');
  assert.equal(formatLotId('v2', 1), 'LOT-V2-000001');
  assert.equal(formatLotId('v2', 1234567), 'LOT-V2-1234567');

  assert.deepEqual(parseLotId('LOT-000001'), { origin: 'v1', sequence: 1 });
  assert.deepEqual(parseLotId('  LOT-000101  '), { origin: 'v1', sequence: 101 });
  assert.deepEqual(parseLotId('LOT-V2-000042'), { origin: 'v2', sequence: 42 });
  assert.deepEqual(parseLotId('LOT-V2-1234567'), { origin: 'v2', sequence: 1234567 });

  for (const bad of ['', 'LOT-000000', 'LOT-V2-000000', 'LOT-123', 'LOTV2-000001', 'PUR-000001', null, undefined, 42]) {
    assert.equal(parseLotId(bad), null, `Expected null for ${String(bad)}`);
  }
});

test('UNIT-LOT-03: allocateSaleLotDraws enforces strict FIFO (date ASC -> V1 before V2 -> seq ASC), preferredLot spill, fractions & uncovered fallback', () => {
  const lots = [
    // Intentionally unsorted input to prove comparator correctness
    {
      origin: 'v2',
      sequence: 5,
      productId: 'PRD-000001',
      purchasedOn: '2026-11-10',
      receivedMicro: 10 * MICRO,
      qtyMicro: 4 * MICRO,
      unitCostPaisa: 60000,
      unitSellPaisa: 75000,
    },
    {
      origin: 'v2',
      sequence: 2,
      productId: 'PRD-000001',
      purchasedOn: '2026-11-01',
      receivedMicro: 10 * MICRO,
      qtyMicro: 3 * MICRO,
      unitCostPaisa: 52000,
      unitSellPaisa: 65000,
    },
    {
      origin: 'v1',
      sequence: 9,
      productId: 'PRD-000001',
      purchasedOn: '2026-11-01',
      receivedMicro: 10 * MICRO,
      qtyMicro: 2 * MICRO,
      unitCostPaisa: 50000,
      unitSellPaisa: 60000,
    },
    {
      origin: 'v2',
      sequence: 1,
      productId: 'PRD-000001',
      purchasedOn: '2026-10-15',
      receivedMicro: 10 * MICRO,
      qtyMicro: 0, // depleted lot must be skipped
      unitCostPaisa: 40000,
      unitSellPaisa: 50000,
    },
  ];

  // 1. Span all 3 active lots + 1 uncovered unit (total 10 units = 2 V1 + 3 V2@Nov1 + 4 V2@Nov10 + 1 uncovered)
  const fullSpan = allocateSaleLotDraws(lots, 10 * MICRO, { fallbackUnitCostPaisa: 61000 });
  assert.equal(fullSpan.draws.length, 3);
  assert.equal(fullSpan.draws[0].lotId, 'LOT-000009'); // Same date Nov-01 -> V1 before V2
  assert.equal(fullSpan.draws[0].takeMicro, 2 * MICRO);
  assert.equal(fullSpan.draws[1].lotId, 'LOT-V2-000002');
  assert.equal(fullSpan.draws[1].takeMicro, 3 * MICRO);
  assert.equal(fullSpan.draws[2].lotId, 'LOT-V2-000005');
  assert.equal(fullSpan.draws[2].takeMicro, 4 * MICRO);
  assert.equal(fullSpan.uncoveredMicro, 1 * MICRO);
  // COGS = 2*500 + 3*520 + 4*600 + 1*610 = 1000 + 1560 + 2400 + 610 = 5570 = 557000 paisa
  assert.equal(fullSpan.totalCogsPaisa, 557000);

  // 2. Mode 2 preferredLot picks LOT-V2-000005 (4 units) first, then spills 2 units into FIFO oldest (LOT-000009)
  const pref = allocateSaleLotDraws(lots, 6 * MICRO, {
    preferredLot: { origin: 'v2', sequence: 5 },
  });
  assert.equal(pref.draws.length, 2);
  assert.equal(pref.draws[0].lotId, 'LOT-V2-000005');
  assert.equal(pref.draws[0].takeMicro, 4 * MICRO);
  assert.equal(pref.draws[1].lotId, 'LOT-000009');
  assert.equal(pref.draws[1].takeMicro, 2 * MICRO);
  assert.equal(pref.uncoveredMicro, 0);
  assert.equal(pref.totalCogsPaisa, 4 * 60000 + 2 * 50000);

  // 3. Fractional quantities (e.g. 2.5 units = 2 V1@500 + 0.5 V2@520 => 1000 + 260 = 1260)
  const frac = allocateSaleLotDraws(lots, 2_500_000);
  assert.equal(frac.draws.length, 2);
  assert.equal(frac.draws[0].takeMicro, 2_000_000);
  assert.equal(frac.draws[1].takeMicro, 500_000);
  assert.equal(frac.totalCogsPaisa, 126000);

  // 4. Zero / negative qty edge cases
  assert.deepEqual(allocateSaleLotDraws(lots, 0), { draws: [], uncoveredMicro: 0, totalCogsPaisa: 0 });
  assert.deepEqual(allocateSaleLotDraws(lots, -1_000_000), { draws: [], uncoveredMicro: 0, totalCogsPaisa: 0 });
  assert.deepEqual(allocateSaleLotDraws([], 2 * MICRO, { fallbackUnitCostPaisa: 30000 }), {
    draws: [],
    uncoveredMicro: 2 * MICRO,
    totalCogsPaisa: 60000,
  });
});

test('UNIT-LOT-04: resolvePosSalePricing & frontend resolveClientPosLotPricing match byte-for-byte across all 3 modes & edge cases', () => {
  const backendLots = [
    {
      origin: 'v2',
      sequence: 101,
      productId: 'PRD-000001',
      purchasedOn: '2026-11-01',
      receivedMicro: 10 * MICRO,
      qtyMicro: 2 * MICRO,
      unitCostPaisa: 50000,
      unitSellPaisa: 60000,
    },
    {
      origin: 'v2',
      sequence: 102,
      productId: 'PRD-000001',
      purchasedOn: '2026-11-10',
      receivedMicro: 10 * MICRO,
      qtyMicro: 3 * MICRO,
      unitCostPaisa: 60000,
      unitSellPaisa: 72000,
    },
    {
      origin: 'v2',
      sequence: 103,
      productId: 'PRD-000001',
      purchasedOn: '2026-11-20',
      receivedMicro: 10 * MICRO,
      qtyMicro: 5 * MICRO,
      unitCostPaisa: 70000,
      unitSellPaisa: 85000,
    },
  ];
  const clientLots = backendLots.map((l) => ({
    lotId: formatLotId(l.origin, l.sequence),
    purchasedOn: l.purchasedOn,
    remainingQty: l.qtyMicro / MICRO,
    unitCost: l.unitCostPaisa / 100,
    unitSell: l.unitSellPaisa / 100,
  }));

  // Verify exact parity for all 3 modes across 1, 2, 3, 6, and 12 units (spanning 1, 2, 3 lots + uncovered stock)
  for (const mode of LOT_SELLING_PRICE_MODES) {
    for (const qty of [1, 2, 3, 6, 12]) {
      const be = resolvePosSalePricing({
        mode,
        masterSellPaisa: 68000,
        lots: backendLots,
        qtyMicro: qty * MICRO,
        fallbackUnitCostPaisa: 70000,
      });
      const fe = resolveClientPosLotPricing({
        mode,
        masterSellPrice: 680,
        lots: clientLots,
        qty,
        fallbackUnitCost: 700,
      });
      assert.equal(fe.effectiveSellPrice, be.effectiveSellPaisa / 100, `effectiveSell mismatch (${mode}, qty=${qty})`);
      assert.equal(fe.totalRevenue, be.totalRevenuePaisa / 100, `revenue mismatch (${mode}, qty=${qty})`);
      assert.equal(fe.totalCost, be.totalCogsPaisa / 100, `cost mismatch (${mode}, qty=${qty})`);
      assert.equal(fe.grossProfit, be.grossProfitPaisa / 100, `profit mismatch (${mode}, qty=${qty})`);
      assert.equal(fe.lines.length, be.lines.length, `line count mismatch (${mode}, qty=${qty})`);
    }
  }

  // Mode 2 edge case: lot with unitSellPaisa=0 falls back to masterSellPaisa
  const unpricedSellLot = [
    {
      origin: 'v2',
      sequence: 201,
      productId: 'PRD-000001',
      purchasedOn: '2026-11-01',
      receivedMicro: 5 * MICRO,
      qtyMicro: 5 * MICRO,
      unitCostPaisa: 40000,
      unitSellPaisa: 0,
    },
  ];
  const m2Fallback = resolvePosSalePricing({
    mode: 'per_lot_price',
    masterSellPaisa: 55000,
    lots: unpricedSellLot,
    qtyMicro: 2 * MICRO,
  });
  assert.equal(m2Fallback.lines[0].unitSellPaisa, 55000);
  assert.equal(m2Fallback.totalRevenuePaisa, 110000);
  assert.equal(m2Fallback.grossProfitPaisa, 30000);

  // Mode 3 edge case: newest lot has unitSellPaisa=0 -> skips to previous newest lot that has a selling price
  const m3SkipZero = resolvePosSalePricing({
    mode: 'latest_lot_price',
    masterSellPaisa: 68000,
    lots: [
      ...backendLots,
      {
        origin: 'v2',
        sequence: 104,
        productId: 'PRD-000001',
        purchasedOn: '2026-11-25',
        receivedMicro: 5 * MICRO,
        qtyMicro: 5 * MICRO,
        unitCostPaisa: 71000,
        unitSellPaisa: 0,
      },
    ],
    qtyMicro: 2 * MICRO,
  });
  assert.equal(m3SkipZero.effectiveSellPaisa, 85000);
  assert.equal(m3SkipZero.totalRevenuePaisa, 170000);
  assert.equal(m3SkipZero.totalCogsPaisa, 100000); // Draws oldest LOT-101 @ 500
  assert.equal(m3SkipZero.grossProfitPaisa, 70000); // +350 profit per pc

  // Mode 3 edge case: ALL lots have unitSellPaisa=0 -> falls back to masterSellPaisa
  const m3AllZero = resolvePosSalePricing({
    mode: 'latest_lot_price',
    masterSellPaisa: 68000,
    lots: unpricedSellLot,
    qtyMicro: 2 * MICRO,
  });
  assert.equal(m3AllZero.effectiveSellPaisa, 68000);

  // Zero quantity edge case on both backend & frontend
  assert.equal(resolvePosSalePricing({ mode: 'per_lot_price', masterSellPaisa: 50000, lots: backendLots, qtyMicro: 0 }).lines.length, 0);
  assert.equal(resolveClientPosLotPricing({ mode: 'per_lot_price', masterSellPrice: 500, lots: clientLots, qty: 0 }).lines.length, 0);
});

test('UNIT-LOT-05: planExactReturnLotRestorations handles multi-lot spanning sales, incremental returns, over-return cap & legacy fallback', () => {
  // Invoice drew 2 pcs from LOT-101 (@ 500) + 3 pcs from LOT-102 (@ 620) = 5 pcs total
  const draws = [
    {
      sequence: 10,
      saleSequence: 1,
      invoiceId: 'INV-V2-001',
      lineNumber: 1,
      productId: 'PRD-000001',
      lotOrigin: 'v2',
      lotSequence: 101,
      qtyMicro: 2 * MICRO,
      returnedMicro: 0,
      unitCostPaisa: 50000,
      unitSellPaisa: 70000,
    },
    {
      sequence: 11,
      saleSequence: 1,
      invoiceId: 'INV-V2-001',
      lineNumber: 1,
      productId: 'PRD-000001',
      lotOrigin: 'v2',
      lotSequence: 102,
      qtyMicro: 3 * MICRO,
      returnedMicro: 0,
      unitCostPaisa: 62000,
      unitSellPaisa: 70000,
    },
  ];

  // Return #1: 2 pcs -> restores strictly into draw #11 (LOT-102 @ 620)
  const r1 = planExactReturnLotRestorations(draws, 2 * MICRO);
  assert.equal(r1.length, 1);
  assert.equal(r1[0].saleDrawSequence, 11);
  assert.equal(r1[0].lotId, 'LOT-V2-000102');
  assert.equal(r1[0].restoreMicro, 2 * MICRO);
  assert.equal(r1[0].unitCostPaisa, 62000);
  assert.equal(r1[0].exactPinned, true);

  // Return #2 (after draw #11 already has returnedMicro = 2): returning 2 pcs restores
  // remaining 1 pc into LOT-102 (@ 620) AND 1 pc into LOT-101 (@ 500)
  const drawsAfterR1 = [
    draws[0],
    { ...draws[1], returnedMicro: 2 * MICRO },
  ];
  const r2 = planExactReturnLotRestorations(drawsAfterR1, 2 * MICRO);
  assert.equal(r2.length, 2);
  assert.equal(r2[0].lotId, 'LOT-V2-000102');
  assert.equal(r2[0].restoreMicro, 1 * MICRO);
  assert.equal(r2[0].unitCostPaisa, 62000);
  assert.equal(r2[1].lotId, 'LOT-V2-000101');
  assert.equal(r2[1].restoreMicro, 1 * MICRO);
  assert.equal(r2[1].unitCostPaisa, 50000);

  // Return #3 (trying to return 5 pcs when only 1 pc left returnable on LOT-101) -> caps cleanly to 1 pc
  const drawsAfterR2 = [
    { ...draws[0], returnedMicro: 1 * MICRO },
    { ...draws[1], returnedMicro: 3 * MICRO },
  ];
  const r3 = planExactReturnLotRestorations(drawsAfterR2, 5 * MICRO);
  assert.equal(r3.length, 1);
  assert.equal(r3[0].lotId, 'LOT-V2-000101');
  assert.equal(r3[0].restoreMicro, 1 * MICRO);
  assert.equal(r3[0].unitCostPaisa, 50000);

  // Return #4 (0 returnable left) -> empty plan
  const drawsFullyReturned = [
    { ...draws[0], returnedMicro: 2 * MICRO },
    { ...draws[1], returnedMicro: 3 * MICRO },
  ];
  assert.deepEqual(planExactReturnLotRestorations(drawsFullyReturned, 1 * MICRO), []);

  // Legacy pre-0039 fallback (empty saleDraws) restores reverse-FIFO across consumed lots
  const legacyConsumed = [
    {
      origin: 'v2',
      sequence: 101,
      productId: 'PRD-000001',
      purchasedOn: '2026-11-01',
      receivedMicro: 10 * MICRO,
      qtyMicro: 5 * MICRO, // capacity 5
      unitCostPaisa: 50000,
      unitSellPaisa: 0,
    },
    {
      origin: 'v2',
      sequence: 102,
      productId: 'PRD-000001',
      purchasedOn: '2026-11-10',
      receivedMicro: 10 * MICRO,
      qtyMicro: 8 * MICRO, // capacity 2
      unitCostPaisa: 62000,
      unitSellPaisa: 0,
    },
  ];
  const legacyPlan = planExactReturnLotRestorations([], 4 * MICRO, legacyConsumed);
  assert.equal(legacyPlan.length, 2);
  assert.equal(legacyPlan[0].lotId, 'LOT-V2-000102');
  assert.equal(legacyPlan[0].restoreMicro, 2 * MICRO);
  assert.equal(legacyPlan[0].exactPinned, false);
  assert.equal(legacyPlan[1].lotId, 'LOT-V2-000101');
  assert.equal(legacyPlan[1].restoreMicro, 2 * MICRO);
  assert.equal(legacyPlan[1].exactPinned, false);
});
