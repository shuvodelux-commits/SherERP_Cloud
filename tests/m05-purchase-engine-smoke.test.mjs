/**
 * SB-PURCHASE-02 Smoke & Pure Engine Tests (Migration 0042 + Landed Cost Allocator + P09/P11 Rules).
 *
 * Covers the pure integer-paisa allocator math and idempotent STRICT schema checks for
 * 0042_owner_purchase_landed_costs.sql. Full D1 transaction integration tests for
 * postOwnerFullPurchaseV2 / updateOwnerPurchaseV2 / deleteOwnerPurchaseV2 /
 * completeOwnerPurchaseReturn / deleteOwnerPurchaseReturn are staged pending BILL-PC wiring.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { openRealOwnerShopDb } from './fixtures/m03-owner-real-sqlite-harness.mjs';
import {
  PURCHASE_TOGGLE_KEYS,
  allocateBillDiscountByValue,
  allocateExtraCostsByValue,
  computePurchaseLineLandedCosts,
  computePurchaseReturnSplit,
  resolveLotSellingPriceAction,
} from '../src/db/m05-purchase-landed-cost-engine.ts';

const REPO_ROOT = process.cwd();
const MIG_0042 = join(
  REPO_ROOT,
  'staging-migrations/shop-owner-write/0042_owner_purchase_landed_costs.sql',
);

test('SB-PURCHASE-02-SMOKE-01: Migration 0042 is strictly additive, STRICT, and 100% idempotent on double-apply', async () => {
  const sql = readFileSync(MIG_0042, 'utf8');
  const sqlWithoutComments = sql.replace(/--[^\n]*/g, '');
  assert.doesNotMatch(sqlWithoutComments, /\bALTER\s+TABLE\b/i, '0042 must not use ALTER TABLE');
  assert.doesNotMatch(sqlWithoutComments, /\bDROP\s+TABLE\b/i, '0042 must not use DROP TABLE');

  const h = await openRealOwnerShopDb({ includeExpenseCategories: true });
  try {
    h.sqlite.exec(sql);
    h.sqlite.exec(sql); // idempotent re-apply

    const expectedTables = [
      'owner_v2_purchase_extra_costs',
      'owner_v2_purchase_line_cost_allocations',
      'owner_purchase_return_extensions',
      'owner_lot_cost_audit_events',
    ];
    for (const tbl of expectedTables) {
      const row = h.sqlite
        .prepare("SELECT name, sql FROM sqlite_master WHERE type='table' AND name=?")
        .get(tbl);
      assert.ok(row, `Expected table ${tbl} to exist`);
      assert.match(String(row.sql), /\bSTRICT\b/i, `Table ${tbl} must be STRICT`);
    }

    // Verify negative cogs_variance_paisa is allowed (cost decrease after partial sale)
    h.sqlite
      .prepare(
        `INSERT INTO owner_lot_cost_audit_events(
          audit_id, lot_origin, lot_sequence, product_id, purchase_id,
          old_unit_cost_paisa, new_unit_cost_paisa, remaining_micro, sold_micro,
          cogs_variance_paisa, reason_text, actor_id, created_at_ms
        ) VALUES ('LCA-0001', 'v2', 1, 'PRD-000001', 'PUR-V2-001', 50000, 48000, 5000000, 5000000, -10000, 'Discount revision', 'owner', 1760000000000)`,
      )
      .run();

    // Verify UNIQUE(purchase_sequence, line_number) constraint
    h.sqlite
      .prepare(
        `INSERT INTO owner_v2_purchase_line_cost_allocations(
          purchase_sequence, line_number, product_id, qty_micro, base_subtotal_paisa,
          bill_discount_paisa, allocated_extra_cost_paisa, landed_total_paisa,
          net_invoice_unit_paisa, effective_unit_cost_paisa
        ) VALUES (1, 1, 'PRD-000001', 1000000, 10000, 0, 500, 10500, 10000, 10500)`,
      )
      .run();
    assert.throws(() => {
      h.sqlite
        .prepare(
          `INSERT INTO owner_v2_purchase_line_cost_allocations(
            purchase_sequence, line_number, product_id, qty_micro, base_subtotal_paisa,
            bill_discount_paisa, allocated_extra_cost_paisa, landed_total_paisa,
            net_invoice_unit_paisa, effective_unit_cost_paisa
          ) VALUES (1, 1, 'PRD-000001', 1000000, 10000, 0, 500, 10500, 10000, 10500)`,
        )
        .run();
    });

    h.assertIntegrity();
  } finally {
    h.close();
  }
});

test('SB-PURCHASE-02-SMOKE-02: Default-OFF toggle keys match locked P01-P03 names', () => {
  assert.deepEqual(PURCHASE_TOGGLE_KEYS, [
    'Enable Purchase Extra Costs',
    'Show Purchase Lot Selling Price',
    'Enable Purchase Cheque Advance',
  ]);
});

test('SB-PURCHASE-02-SMOKE-03: allocateBillDiscountByValue & allocateExtraCostsByValue enforce exact integer-paisa 0-drift conservation', () => {
  // 2 unequal lines: 300 & 700, discount 10.01 -> remainder 1 goes to largest line (index 1)
  const disc = allocateBillDiscountByValue(
    [{ baseSubtotalPaisa: 30000 }, { baseSubtotalPaisa: 70000 }],
    1001,
  );
  assert.deepEqual(disc, [300, 701]);

  // Extreme edge case: 3 equal lines of 100 paisa with 299 paisa bill discount (never negative net)
  const extreme = allocateBillDiscountByValue(
    [{ baseSubtotalPaisa: 100 }, { baseSubtotalPaisa: 100 }, { baseSubtotalPaisa: 100 }],
    299,
  );
  assert.equal(extreme.reduce((s, v) => s + v, 0), 299);
  assert.ok(extreme.every((v) => v >= 0 && v <= 100));

  // Extra cost proportional to NET line value (after bill discount) with prime total across 10 lines
  const lines10 = Array.from({ length: 10 }, (_, i) => ({
    baseSubtotalPaisa: (i + 1) * 1000,
    billDiscountPaisa: (i + 1) * 100,
  }));
  const extra10 = allocateExtraCostsByValue(lines10, 997);
  assert.equal(extra10.reduce((s, v) => s + v, 0), 997);
  assert.ok(extra10.every((v) => Number.isInteger(v) && v >= 0));

  // Remainder on 3 equal lines goes to largest net line (tie -> index 0)
  const extra3 = allocateExtraCostsByValue(
    [
      { baseSubtotalPaisa: 10000 },
      { baseSubtotalPaisa: 10000 },
      { baseSubtotalPaisa: 10000 },
    ],
    100,
  );
  assert.deepEqual(extra3, [34, 33, 33]);

  // Rejects discount > subtotal
  assert.throws(() => allocateBillDiscountByValue([{ baseSubtotalPaisa: 500 }], 501), RangeError);
});

test('SB-PURCHASE-02-SMOKE-04: computePurchaseLineLandedCosts handles standard Pcs, multi-unit Carton->Pcs, and Tiles SqFt/Box', () => {
  // Line 1: 24 Pcs (2 Cartons x 12), base 240000 (৳2,400)
  // Line 2: 1.5 SqFt tile (1_500_000 micro), base 160000 (৳1,600)
  // Bill discount 40000 (৳400), extra cost 18000 (৳180)
  const res = computePurchaseLineLandedCosts(
    [
      { qtyMicro: 24_000_000, baseSubtotalPaisa: 240000 },
      { qtyMicro: 1_500_000, baseSubtotalPaisa: 160000 },
    ],
    40000,
    18000,
  );
  assert.equal(res[0].billDiscountPaisa, 24000);
  assert.equal(res[1].billDiscountPaisa, 16000);
  assert.equal(res[0].netInvoiceTotalPaisa, 216000);
  assert.equal(res[1].netInvoiceTotalPaisa, 144000);
  // Extra cost split 60/40 of 18000 => 10800 & 7200
  assert.equal(res[0].allocatedExtraCostPaisa, 10800);
  assert.equal(res[1].allocatedExtraCostPaisa, 7200);
  assert.equal(res[0].landedLineTotalPaisa, 226800);
  assert.equal(res[1].landedLineTotalPaisa, 151200);
  // Unit costs per base unit (Pcs and SqFt)
  assert.equal(res[0].netInvoiceUnitPaisa, 9000); // ৳90/pc
  assert.equal(res[0].effectiveUnitCostPaisa, 9450); // ৳94.50/pc
  assert.equal(res[1].netInvoiceUnitPaisa, 96000); // ৳960/SqFt
  assert.equal(res[1].effectiveUnitCostPaisa, 100800); // ৳1,008/SqFt
});

test('SB-PURCHASE-02-SMOKE-05: computePurchaseReturnSplit enforces Due-First and Landed Cost Cash/Bank vs Supplier reimbursement', () => {
  // Partial return: 2 of 10 pcs, net invoice 90000, extra cost 10000, open supplier due 10000
  const sep = computePurchaseReturnSplit({
    returnedMicro: 2_000_000,
    lineQtyMicro: 10_000_000,
    netInvoiceTotalPaisa: 90000,
    allocatedExtraCostPaisa: 10000,
    openSupplierDuePaisa: 10000,
    supplierReimbursesLandedCost: false,
  });
  assert.deepEqual(sep, {
    supplierInvoiceCreditPaisa: 18000,
    landedCostReversedPaisa: 2000,
    dueReducedPaisa: 10000,
    excessSupplierRefundPaisa: 8000,
  });

  // Same return with supplierReimbursesLandedCost = true
  const reimb = computePurchaseReturnSplit({
    returnedMicro: 2_000_000,
    lineQtyMicro: 10_000_000,
    netInvoiceTotalPaisa: 90000,
    allocatedExtraCostPaisa: 10000,
    openSupplierDuePaisa: 10000,
    supplierReimbursesLandedCost: true,
  });
  assert.deepEqual(reimb, {
    supplierInvoiceCreditPaisa: 18000,
    landedCostReversedPaisa: 2000,
    dueReducedPaisa: 10000,
    excessSupplierRefundPaisa: 10000,
  });

  // Over-return rejected
  assert.throws(
    () =>
      computePurchaseReturnSplit({
        returnedMicro: 11_000_000,
        lineQtyMicro: 10_000_000,
        netInvoiceTotalPaisa: 90000,
        allocatedExtraCostPaisa: 10000,
        openSupplierDuePaisa: 0,
      }),
    RangeError,
  );
});

test('SB-PURCHASE-02-SMOKE-06: resolveLotSellingPriceAction enforces P11 3-mode rules', () => {
  assert.deepEqual(
    resolveLotSellingPriceAction({ mode: 'master_price', enteredSellPaisa: 15000, updateMasterSellingPrice: false }),
    { mode: 'master_price', saveLotPricing: false, lotUnitSellPaisa: null, updateMasterSellingPrice: false },
  );
  assert.deepEqual(
    resolveLotSellingPriceAction({ mode: 'master_price', enteredSellPaisa: 15000, updateMasterSellingPrice: true }),
    { mode: 'master_price', saveLotPricing: false, lotUnitSellPaisa: null, updateMasterSellingPrice: true },
  );
  assert.deepEqual(
    resolveLotSellingPriceAction({ mode: 'per_lot_price', enteredSellPaisa: 15000, updateMasterSellingPrice: true }),
    { mode: 'per_lot_price', saveLotPricing: true, lotUnitSellPaisa: 15000, updateMasterSellingPrice: false },
  );
  assert.deepEqual(
    resolveLotSellingPriceAction({ mode: 'latest_lot_price', enteredSellPaisa: 15000, updateMasterSellingPrice: false }),
    { mode: 'latest_lot_price', saveLotPricing: true, lotUnitSellPaisa: 15000, updateMasterSellingPrice: true },
  );
  assert.deepEqual(
    resolveLotSellingPriceAction({ mode: 'per_lot_price', enteredSellPaisa: 0 }),
    { mode: 'per_lot_price', saveLotPricing: false, lotUnitSellPaisa: null, updateMasterSellingPrice: false },
  );
});
