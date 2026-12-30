/**
 * SB-PURCHASE-02 — Exhaustive Pure Unit & Math Test Suite (Rules P01–P05, P09, P11)
 *
 * Covers:
 * - By-Value extra cost allocation across 1, 2, 3, and 7 lines with prime/odd paisa totals
 *   (exact integer-paisa conservation, remainder absorbed on largest net line, 0 drift).
 * - Bill Discount proration + combined Bill Discount & Extra Cost landed unit cost math
 *   across standard units, Multi-Unit (Box -> Pcs), and Tiles (fractional SqFt/Box).
 * - Purchase Return Due-First settlement + Supplier Invoice Credit vs Prorated Landed Cost
 *   Cash/Bank reversal vs `supplierReimbursesLandedCost=true`.
 * - 3-Mode Lot Selling Price sync decision table (`master_price`, `per_lot_price`, `latest_lot_price`).
 * - Additive Migration `0042` schema invariants + 3 default-OFF Settings keys contract.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const REPO_ROOT = process.cwd();
const ENGINE_PATH = join(REPO_ROOT, 'src/db/m05-purchase-landed-cost-engine.ts');
const MIGRATION_0042_PATH = join(
  REPO_ROOT,
  'staging-migrations/shop-owner-write/0042_owner_purchase_landed_costs.sql',
);
const SETTINGS_DB_PATH = join(REPO_ROOT, 'src/db/m03-owner-settings.ts');

async function loadEngine() {
  assert.equal(
    existsSync(ENGINE_PATH),
    true,
    'src/db/m05-purchase-landed-cost-engine.ts must exist (SB-PURCHASE-02)',
  );
  return import('../src/db/m05-purchase-landed-cost-engine.ts');
}

function sumPaisa(values) {
  return values.reduce((acc, n) => acc + n, 0);
}

test('SB-PURCHASE-U01 (P04): allocateExtraCostsByValue conserves exact integer paisa across 1, 2, 3, and 7 lines with prime/odd totals and puts remainder on largest net line', async () => {
  const { allocateExtraCostsByValue } = await loadEngine();
  assert.equal(typeof allocateExtraCostsByValue, 'function');

  // 1-line purchase: 100% goes to the single line
  const one = allocateExtraCostsByValue(
    [{ lineNumber: 1, baseSubtotalPaisa: 50000, netInvoiceTotalPaisa: 50000 }],
    12345,
  );
  assert.equal(one.length, 1);
  assert.equal(one[0], 12345);

  // 2-line unequal purchase with odd prime extra cost (৳100.01 = 10001 paisa)
  // Line 1: ৳200 (20000p), Line 2: ৳800 (80000p) -> exact 20% = 2000.2 -> floor 2000, 80% = 8000.8 -> floor 8000, remainder 1p -> largest line (Line 2)
  const two = allocateExtraCostsByValue(
    [
      { lineNumber: 1, baseSubtotalPaisa: 20000, netInvoiceTotalPaisa: 20000 },
      { lineNumber: 2, baseSubtotalPaisa: 80000, netInvoiceTotalPaisa: 80000 },
    ],
    10001,
  );
  assert.equal(sumPaisa(two), 10001, 'Total allocated paisa must equal 10001 with 0 drift');
  assert.ok(two.every((v) => Number.isSafeInteger(v) && v >= 0));
  assert.equal(two[0], 2000);
  assert.equal(two[1], 8001, 'Rounding remainder must land on the largest net line');

  // 3-line equal purchase with indivisible prime total (৳100.01 = 10001 paisa: 3333*3 = 9999, remainder 2p)
  const threeEqual = allocateExtraCostsByValue(
    [
      { lineNumber: 1, baseSubtotalPaisa: 100000, netInvoiceTotalPaisa: 100000 },
      { lineNumber: 2, baseSubtotalPaisa: 100000, netInvoiceTotalPaisa: 100000 },
      { lineNumber: 3, baseSubtotalPaisa: 100000, netInvoiceTotalPaisa: 100000 },
    ],
    10001,
  );
  assert.equal(sumPaisa(threeEqual), 10001);
  assert.ok(threeEqual.every((v) => Number.isSafeInteger(v) && v >= 3333));

  // 7-line mixed purchase with large prime extra cost (৳999.97 = 99997 paisa)
  const sevenLines = [
    { lineNumber: 1, baseSubtotalPaisa: 13700, netInvoiceTotalPaisa: 13700 },
    { lineNumber: 2, baseSubtotalPaisa: 41900, netInvoiceTotalPaisa: 41900 },
    { lineNumber: 3, baseSubtotalPaisa: 98300, netInvoiceTotalPaisa: 98300 },
    { lineNumber: 4, baseSubtotalPaisa: 251000, netInvoiceTotalPaisa: 251000 }, // largest net line (idx 3)
    { lineNumber: 5, baseSubtotalPaisa: 7700, netInvoiceTotalPaisa: 7700 },
    { lineNumber: 6, baseSubtotalPaisa: 61300, netInvoiceTotalPaisa: 61300 },
    { lineNumber: 7, baseSubtotalPaisa: 18900, netInvoiceTotalPaisa: 18900 },
  ];
  const sevenAlloc = allocateExtraCostsByValue(sevenLines, 99997);
  assert.equal(sevenAlloc.length, 7);
  assert.equal(sumPaisa(sevenAlloc), 99997, '7-line prime extra cost must sum to exact 99997 paisa');
  assert.ok(sevenAlloc.every((v) => Number.isSafeInteger(v) && v >= 0));
  // Verify monotonicity: largest line gets strictly largest allocation
  const maxVal = Math.max(...sevenAlloc);
  assert.equal(sevenAlloc[3], maxVal);

  // Zero extra cost -> all zeroes
  const zeroCost = allocateExtraCostsByValue(sevenLines, 0);
  assert.deepEqual(zeroCost, [0, 0, 0, 0, 0, 0, 0]);
});

test('SB-PURCHASE-U02 (P05): allocateBillDiscountByValue prorates odd/prime discounts with 0 paisa drift and remainder on largest line', async () => {
  const { allocateBillDiscountByValue } = await loadEngine();
  assert.equal(typeof allocateBillDiscountByValue, 'function');

  // 3 lines: 10000p, 30000p, 60000p -> bill discount 50001p (৳500.01)
  const disc = allocateBillDiscountByValue(
    [
      { lineNumber: 1, baseSubtotalPaisa: 10000 },
      { lineNumber: 2, baseSubtotalPaisa: 30000 },
      { lineNumber: 3, baseSubtotalPaisa: 60000 },
    ],
    50001,
  );
  assert.equal(sumPaisa(disc), 50001);
  assert.ok(disc.every((v) => Number.isSafeInteger(v) && v >= 0));
  assert.equal(disc[0], 5000);
  assert.equal(disc[1], 15000);
  assert.equal(disc[2], 30001, 'Remainder 1 paisa goes to largest line');

  // 1 paisa discount on 3 lines -> lands on largest line
  const onePaisa = allocateBillDiscountByValue(
    [
      { lineNumber: 1, baseSubtotalPaisa: 10000 },
      { lineNumber: 2, baseSubtotalPaisa: 50000 },
      { lineNumber: 3, baseSubtotalPaisa: 20000 },
    ],
    1,
  );
  assert.deepEqual(onePaisa, [0, 1, 0]);

  // Zero discount -> all zeroes
  assert.deepEqual(
    allocateBillDiscountByValue(
      [
        { lineNumber: 1, baseSubtotalPaisa: 10000 },
        { lineNumber: 2, baseSubtotalPaisa: 20000 },
      ],
      0,
    ),
    [0, 0],
  );
});

test('SB-PURCHASE-U03 (P05): computePurchaseLineLandedCosts combines Bill Discount + By-Value Extra Cost accurately on standard units', async () => {
  const { computePurchaseLineLandedCosts } = await loadEngine();
  assert.equal(typeof computePurchaseLineLandedCosts, 'function');

  // Line 1: 10 pcs @ ৳100 = ৳1,000 (100000p)
  // Line 2: 20 pcs @ ৳200 = ৳4,000 (400000p)
  // Gross subtotal = ৳5,000 (500000p)
  // Bill Discount = ৳500 (50000p -> 10%): Line 1 disc ৳100 (net ৳900 = 90000p), Line 2 disc ৳400 (net ৳3,600 = 360000p)
  // Extra Costs (Transport ৳300 + Labour ৳150 = ৳450 = 45000p):
  //   By net value (900 / 4500 = 20%, 3600 / 4500 = 80%):
  //   Line 1 extra = ৳90 (9000p) -> Landed = ৳990 (99000p) -> Effective unit cost = ৳99.00 (9900p/pc), Net invoice unit = ৳90.00 (9000p/pc)
  //   Line 2 extra = ৳360 (36000p) -> Landed = ৳3,960 (396000p) -> Effective unit cost = ৳198.00 (19800p/pc), Net invoice unit = ৳180.00 (18000p/pc)
  const result = computePurchaseLineLandedCosts(
    [
      { lineNumber: 1, productId: 'PRD-1', qtyMicro: 10_000_000, baseSubtotalPaisa: 100000 },
      { lineNumber: 2, productId: 'PRD-2', qtyMicro: 20_000_000, baseSubtotalPaisa: 400000 },
    ],
    50000,
    45000,
  );

  assert.equal(result.length, 2);

  assert.equal(result[0].baseSubtotalPaisa, 100000);
  assert.equal(result[0].billDiscountPaisa, 10000);
  assert.equal(result[0].netInvoiceTotalPaisa, 90000);
  assert.equal(result[0].allocatedExtraCostPaisa, 9000);
  assert.equal(result[0].landedLineTotalPaisa, 99000);
  assert.equal(result[0].netInvoiceUnitPaisa, 9000);
  assert.equal(result[0].effectiveUnitCostPaisa, 9900);

  assert.equal(result[1].baseSubtotalPaisa, 400000);
  assert.equal(result[1].billDiscountPaisa, 40000);
  assert.equal(result[1].netInvoiceTotalPaisa, 360000);
  assert.equal(result[1].allocatedExtraCostPaisa, 36000);
  assert.equal(result[1].landedLineTotalPaisa, 396000);
  assert.equal(result[1].netInvoiceUnitPaisa, 18000);
  assert.equal(result[1].effectiveUnitCostPaisa, 19800);

  // Conservation checks
  assert.equal(sumPaisa(result.map((r) => r.billDiscountPaisa)), 50000);
  assert.equal(sumPaisa(result.map((r) => r.allocatedExtraCostPaisa)), 45000);
  assert.equal(sumPaisa(result.map((r) => r.landedLineTotalPaisa)), 500000 - 50000 + 45000);
});

test('SB-PURCHASE-U04 (P05): computePurchaseLineLandedCosts handles Multi-Unit (Box -> Pcs) and Tiles (fractional SqFt) base micro quantities', async () => {
  const { computePurchaseLineLandedCosts } = await loadEngine();

  // Line 1 (Multi-Unit): 2 Boxes × 12 pcs/box = 24 pcs (24_000_000 micro), subtotal = ৳2,400 (240000p)
  // Line 2 (Tiles): 10 Boxes × 17.5 sqft/box = 175.0 sqft (175_000_000 micro), subtotal = ৳17,500 (1750000p)
  // Wait: let's also test fractional base qty directly: 17.5 sqft (17_500_000 micro) @ ৳100/sqft = ৳1,750 (175000p)
  // Combined subtotal = ৳4,150 (415000p), Bill Discount = ৳0, Extra Transport = ৳415 (41500p = exact 10%!)
  //   Line 1: extra = ৳240 (24000p), landed = ৳2,640 (264000p), 24 base pcs -> effectiveUnitCostPaisa = 264000 / 24 = 11000 (৳110.00/pc)
  //   Line 2: extra = ৳175 (17500p), landed = ৳1,925 (192500p), 17.5 base sqft -> effectiveUnitCostPaisa = 192500 / 17.5 = 11000 (৳110.00/sqft)
  const result = computePurchaseLineLandedCosts(
    [
      { lineNumber: 1, productId: 'PRD-BOX', qtyMicro: 24_000_000, baseSubtotalPaisa: 240000 },
      { lineNumber: 2, productId: 'PRD-TILE', qtyMicro: 17_500_000, baseSubtotalPaisa: 175000 },
    ],
    0,
    41500,
  );

  assert.equal(result[0].allocatedExtraCostPaisa, 24000);
  assert.equal(result[0].effectiveUnitCostPaisa, 11000, '2 Boxes (24 pcs) @ ৳2,640 landed = ৳110.00/pc');
  assert.equal(result[0].netInvoiceUnitPaisa, 10000, 'Base invoice rate = ৳100.00/pc');

  assert.equal(result[1].allocatedExtraCostPaisa, 17500);
  assert.equal(result[1].effectiveUnitCostPaisa, 11000, '17.5 SqFt @ ৳1,925 landed = ৳110.00/sqft');
  assert.equal(result[1].netInvoiceUnitPaisa, 10000, 'Base invoice rate = ৳100.00/sqft');
});

test('SB-PURCHASE-U05 (P09): computePurchaseReturnSplit enforces Supplier Due-First and exact Supplier Invoice Credit vs Prorated Landed Cost reversal', async () => {
  const { computePurchaseReturnSplit } = await loadEngine();
  assert.equal(typeof computePurchaseReturnSplit, 'function');

  // Bought 10 pcs @ ৳100 from Supplier (netInvoiceTotalPaisa = 100000p) + ৳100 Cash Transport (allocatedExtraCostPaisa = 10000p)
  // Case A: Return 2 pcs when Supplier Due = ৳1,000 (100000p), separate Cash Transport (supplierReimbursesLandedCost = false)
  const caseA = computePurchaseReturnSplit({
    returnedMicro: 2_000_000,
    lineQtyMicro: 10_000_000,
    netInvoiceTotalPaisa: 100000,
    allocatedExtraCostPaisa: 10000,
    openSupplierDuePaisa: 100000,
    supplierReimbursesLandedCost: false,
  });
  assert.equal(caseA.supplierInvoiceCreditPaisa, 20000, '2 pcs * ৳100 = ৳200 Supplier credit');
  assert.equal(caseA.landedCostReversedPaisa, 2000, '2 pcs * ৳10 = ৳20 prorated transport reverses to Cash/Bank');
  assert.equal(caseA.dueReducedPaisa, 20000, 'Reduces Supplier Due by ৳200 only (0 transport pollution)');
  assert.equal(caseA.excessSupplierRefundPaisa, 0);

  // Case B: Return 5 pcs when Supplier Due = ৳300 (30000p) -> ৳300 reduces Due + ৳200 excess refund from Supplier, plus ৳50 prorated transport to Cash/Bank
  const caseB = computePurchaseReturnSplit({
    returnedMicro: 5_000_000,
    lineQtyMicro: 10_000_000,
    netInvoiceTotalPaisa: 100000,
    allocatedExtraCostPaisa: 10000,
    openSupplierDuePaisa: 30000,
    supplierReimbursesLandedCost: false,
  });
  assert.equal(caseB.supplierInvoiceCreditPaisa, 50000);
  assert.equal(caseB.landedCostReversedPaisa, 5000);
  assert.equal(caseB.dueReducedPaisa, 30000);
  assert.equal(caseB.excessSupplierRefundPaisa, 20000);

  // Case C: Return 2 pcs when `supplierReimbursesLandedCost = true` & Open Due = ৳1,000
  // Supplier explicitly agrees to credit transport too -> total ৳220 credited to Supplier Due,
  // while landedCostReversedPaisa reports the exact ৳20 prorated landed portion included in Supplier credit
  const caseC = computePurchaseReturnSplit({
    returnedMicro: 2_000_000,
    lineQtyMicro: 10_000_000,
    netInvoiceTotalPaisa: 100000,
    allocatedExtraCostPaisa: 10000,
    openSupplierDuePaisa: 100000,
    supplierReimbursesLandedCost: true,
  });
  assert.equal(caseC.dueReducedPaisa + caseC.excessSupplierRefundPaisa, 22000);
  assert.equal(caseC.dueReducedPaisa, 22000);
  assert.equal(caseC.excessSupplierRefundPaisa, 0);
  assert.equal(caseC.landedCostReversedPaisa, 2000, 'Reports exact prorated landed cost portion reimbursed via Supplier');

  // Case D: Full return (10 / 10 pcs) when Open Due = 0 -> full ৳1,000 Supplier refund + ৳100 Cash/Bank transport reversal
  const caseD = computePurchaseReturnSplit({
    returnedMicro: 10_000_000,
    lineQtyMicro: 10_000_000,
    netInvoiceTotalPaisa: 100000,
    allocatedExtraCostPaisa: 10000,
    openSupplierDuePaisa: 0,
    supplierReimbursesLandedCost: false,
  });
  assert.equal(caseD.supplierInvoiceCreditPaisa, 100000);
  assert.equal(caseD.landedCostReversedPaisa, 10000);
  assert.equal(caseD.dueReducedPaisa, 0);
  assert.equal(caseD.excessSupplierRefundPaisa, 100000);
});

test('SB-PURCHASE-U06 (P11): resolveLotSellingPriceAction enforces exact 3-mode Lot Selling Price sync discipline', async () => {
  const { resolveLotSellingPriceAction } = await loadEngine();
  assert.equal(typeof resolveLotSellingPriceAction, 'function');

  // Mode 1: master_price without checkbox -> NEVER overwrite product master selling price
  const m1Default = resolveLotSellingPriceAction({
    mode: 'master_price',
    enteredSellPaisa: 15000,
    updateMasterSellingPrice: false,
  });
  assert.equal(m1Default.updateMasterSellingPrice, false);
  assert.equal(m1Default.saveLotPricing, false);

  // Mode 1: master_price WITH checkbox -> update master selling price
  const m1Explicit = resolveLotSellingPriceAction({
    mode: 'master_price',
    enteredSellPaisa: 15000,
    updateMasterSellingPrice: true,
  });
  assert.equal(m1Explicit.updateMasterSellingPrice, true);
  assert.equal(m1Explicit.saveLotPricing, false);

  // Mode 2: per_lot_price -> save ONLY on this lot (never overwrite product master price)
  const m2 = resolveLotSellingPriceAction({
    mode: 'per_lot_price',
    enteredSellPaisa: 16500,
    updateMasterSellingPrice: false,
  });
  assert.equal(m2.saveLotPricing, true);
  assert.equal(m2.lotUnitSellPaisa, 16500);
  assert.equal(m2.updateMasterSellingPrice, false);

  // Mode 3: latest_lot_price -> save on this lot AND update active master/latest selling price
  const m3 = resolveLotSellingPriceAction({
    mode: 'latest_lot_price',
    enteredSellPaisa: 17500,
    updateMasterSellingPrice: false,
  });
  assert.equal(m3.saveLotPricing, true);
  assert.equal(m3.lotUnitSellPaisa, 17500);
  assert.equal(m3.updateMasterSellingPrice, true);

  // Blank or 0 enteredSellPaisa -> safe no-op (never wipes existing selling price to 0)
  const blank = resolveLotSellingPriceAction({
    mode: 'latest_lot_price',
    enteredSellPaisa: 0,
    updateMasterSellingPrice: true,
  });
  assert.equal(blank.saveLotPricing, false);
  assert.equal(blank.lotUnitSellPaisa, null);
  assert.equal(blank.updateMasterSellingPrice, false);
});

test('SB-PURCHASE-U07 (P01–P03): Migration 0042 is strictly additive STRICT SQL and m03-owner-settings.ts registers all 3 default-OFF Purchase toggles', async () => {
  assert.equal(
    existsSync(MIGRATION_0042_PATH),
    true,
    'staging-migrations/shop-owner-write/0042_owner_purchase_landed_costs.sql must exist (SB-PURCHASE-02)',
  );
  const sql = readFileSync(MIGRATION_0042_PATH, 'utf8');

  // Must create all 4 STRICT tables additively
  for (const table of [
    'owner_v2_purchase_extra_costs',
    'owner_v2_purchase_line_cost_allocations',
    'owner_purchase_return_extensions',
    'owner_lot_cost_audit_events',
  ]) {
    assert.match(
      sql,
      new RegExp(`CREATE\\s+TABLE\\s+IF\\s+NOT\\s+EXISTS\\s+${table}\\b`, 'i'),
      `Migration 0042 must create additive table ${table}`,
    );
  }
  // Zero destructive DDL
  assert.doesNotMatch(sql, /\bALTER\s+TABLE\b/i, 'Migration 0042 must not use ALTER TABLE');
  assert.doesNotMatch(sql, /\bDROP\s+TABLE\b/i, 'Migration 0042 must not use DROP TABLE');

  // All 3 default-OFF settings keys exported in PURCHASE_TOGGLE_KEYS and wired into m03-owner-settings.ts
  const { PURCHASE_TOGGLE_KEYS } = await loadEngine();
  assert.deepEqual(
    [...PURCHASE_TOGGLE_KEYS],
    [
      'Enable Purchase Extra Costs',
      'Show Purchase Lot Selling Price',
      'Enable Purchase Cheque Advance',
    ],
  );
  const settingsSrc = readFileSync(SETTINGS_DB_PATH, 'utf8');
  assert.ok(
    settingsSrc.includes('PURCHASE_TOGGLE_KEYS'),
    'src/db/m03-owner-settings.ts must wire PURCHASE_TOGGLE_KEYS default-OFF toggles',
  );
});
