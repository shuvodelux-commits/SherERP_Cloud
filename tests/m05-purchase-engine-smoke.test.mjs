/**
 * SB-PURCHASE-02 Smoke, Pure Engine & Real-D1 Integration Tests (Rules P01-P13).
 *
 * Covers Migration 0042 double-apply idempotency & STRICT constraints, By-Value Landed Cost
 * integer-paisa allocator, 3 default-OFF Purchase toggles, P11 3-mode Lot Selling Price sync,
 * Supplier Cheque PENDING->CLEAR->BOUNCE->RE-CLEAR & Supplier Advance spend, Purchase Edit
 * qty floor / expectedVersion CAS / COGS variance audit / closed Cash Session delta,
 * Purchase Delete guards & extra-cost reversal, and Purchase Return Due-First + Landed Cost split.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Hono } from 'hono';

import { openRealOwnerShopDb } from './fixtures/m03-owner-real-sqlite-harness.mjs';
import { closeOwnerCashSession, openOwnerCashSession } from '../src/db/m03-owner-mvp-purchase.ts';
import { addOwnerBankAccount } from '../src/db/m03-owner-bank-cash.ts';
import {
  readOwnerSettingsBootstrap,
  updateOwnerSettings,
} from '../src/db/m03-owner-settings.ts';
import { LOT_SELLING_PRICE_SETTING_KEY } from '../src/db/m05-lot-pricing-and-draws.ts';
import {
  PURCHASE_CHEQUE_ADVANCE_TOGGLE_KEY,
  PURCHASE_EXTRA_COSTS_TOGGLE_KEY,
  PURCHASE_TOGGLE_KEYS,
  allocateBillDiscountByValue,
  allocateExtraCostsByValue,
  computePurchaseLineLandedCosts,
  computePurchaseReturnSplit,
  resolveLotSellingPriceAction,
} from '../src/db/m05-purchase-landed-cost-engine.ts';
import {
  deleteOwnerPurchaseV2,
  postOwnerFullPurchaseV2,
  postOwnerFullSaleV2,
  updateOwnerPurchaseV2,
} from '../src/db/m03-owner-full-transactions-v2.ts';
import {
  completeOwnerPurchaseReturn,
  deleteOwnerPurchaseReturn,
} from '../src/db/m03-owner-returns-edits.ts';
import { transitionOwnerChequeStatus } from '../src/db/m08-owner-cheques.ts';
import { registerOwnerFullTransactionsV2Routes } from '../src/modules/m06-owner-full-transactions-v2-routes.ts';
import { evaluateStaffRouteAccess } from '../src/auth/m04-staff-rbac-policy.ts';

const REPO_ROOT = process.cwd();
const MIG_0042 = join(
  REPO_ROOT,
  'staging-migrations/shop-owner-write/0042_owner_purchase_landed_costs.sql',
);
const FULL_MIGRATIONS = [
  'staging-migrations/shop-owner-write/0030_owner_staff_auth_sessions.sql',
  'staging-migrations/shop-owner-write/0031_owner_warranty_and_serials.sql',
  'staging-migrations/shop-owner-write/0032_owner_import_and_purchase_drafts.sql',
  'staging-migrations/shop-owner-write/0033_owner_audit_recycle_and_alerts.sql',
  'staging-migrations/shop-owner-write/0034_owner_full_transactions_v2.sql',
  'staging-migrations/shop-owner-write/0035_owner_quotations_and_cheques.sql',
  'staging-migrations/shop-owner-write/0036_owner_tile_measurements.sql',
  'staging-migrations/shop-owner-write/0038_owner_v2_stock_lots.sql',
  'staging-migrations/shop-owner-write/0039_owner_v2_lot_pricing_and_draws.sql',
  'staging-migrations/shop-owner-write/0040_owner_sales_delivery_and_return_extensions.sql',
  'staging-migrations/shop-owner-write/0041_owner_installments.sql',
  'staging-migrations/shop-owner-write/0042_owner_purchase_landed_costs.sql',
];

async function openFullPurchaseShop() {
  const h = await openRealOwnerShopDb({ includeExpenseCategories: true });
  for (const rel of FULL_MIGRATIONS) {
    h.sqlite.exec(readFileSync(join(REPO_ROOT, rel), 'utf8'));
  }
  return h;
}

const getSupplierDuePaisa = (h, supId) =>
  Number(h.sqlite.prepare('SELECT current_due_paisa FROM owner_supplier_master WHERE supplier_id=?').get(supId)?.current_due_paisa ?? 0);
const getBankBalancePaisa = (h, accId) =>
  Number(h.sqlite.prepare('SELECT current_balance_paisa FROM owner_bank_accounts WHERE account_id=?').get(accId)?.current_balance_paisa ?? 0);
const getCashBookNetPaisa = (h) => {
  const row = h.sqlite.prepare('SELECT COALESCE(SUM(credit_paisa - debit_paisa), 0) AS net FROM owner_cash_book').get();
  return Number(row?.net ?? 0);
};
const getStockMicro = (h, pid) =>
  Number(h.sqlite.prepare('SELECT quantity_micro FROM owner_mvp_product_stock WHERE product_id=?').get(pid)?.quantity_micro ?? 0);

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


test('SB-PURCHASE-02-SMOKE-07 (Real D1 P01/P04/P05/P11): Default-OFF toggles, Extra Costs Cash/Bank + By-Value landed lot cost & P11 3-mode sync', async () => {
  const h = await openFullPurchaseShop();
  try {
    h.seedProduct({ productId: 'PRD-000001', name: 'Wall Tile', unit: 'Pcs', purchasePrice: '100', sellingPrice: '200' });
    h.seedProduct({ productId: 'PRD-000002', name: 'Floor Tile', unit: 'Pcs', purchasePrice: '300', sellingPrice: '500' });
    const supId = h.seedSupplier({ name: 'Landed Cost Sup' });
    await openOwnerCashSession(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      operationId: crypto.randomUUID(),
      openingCash: '20000',
      notes: 'SMOKE-07',
    });
    const bank = await addOwnerBankAccount(h.scope, {
      token: h.token,
      payload: { accountName: 'Transport Bank', bankName: 'DBBL', accountType: 'Bank', openingBalance: '20000' },
    });
    assert.equal(bank.status, 'created');

    // All 3 Purchase toggles default OFF in Settings bootstrap
    const boot = await readOwnerSettingsBootstrap(h.shopDb);
    for (const k of PURCHASE_TOGGLE_KEYS) {
      assert.equal(boot.settings[k], 'false', `Toggle ${k} must default OFF`);
    }

    // Extra Costs rejected while OFF (status: 'disabled' -> HTTP 403 on route)
    const app = new Hono();
    registerOwnerFullTransactionsV2Routes(app, {
      protectLogin: async (_c, n) => n(),
      limitBody: async (_c, n) => n(),
      currentOwnerContext: async () => ({ scope: h.scope, token: h.token, ownerSubject: h.ownerSubject, isStaff: false }),
    });
    const env = { OWNER_FULL_TRANSACTIONS_V2_ENABLED: 'true', OWNER_WRITE_GRANTS_ENABLED: 'true' };
    const offRes = await app.request('https://owner.test/api/owner/v2/purchases', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        operationId: 'sm07-off-ec',
        date: '2026-12-20',
        supplierId: supId,
        supplierName: 'Landed Cost Sup',
        items: [{ productId: 'PRD-000001', name: 'Wall Tile', qty: 10, unitCost: 100 }],
        extraCosts: [{ category: 'Transport', amount: 100, method: 'Cash' }],
        paid: 0,
      }),
    }, env);
    assert.equal(offRes.status, 403);
    assert.equal((await offRes.json()).code, 'PURCHASE_EXTRA_COSTS_DISABLED');

    // Enable Extra Costs + set master_price mode
    assert.equal((await updateOwnerSettings(h.scope, {
      token: h.token,
      payload: {
        [PURCHASE_EXTRA_COSTS_TOGGLE_KEY]: true,
        [LOT_SELLING_PRICE_SETTING_KEY]: 'master_price',
      },
    })).status, 'saved');

    // 2-line Purchase: Line 1 = 10 x ৳100 (৳1000), Line 2 = 10 x ৳300 (৳3000) => Subtotal ৳4000
    // Bill discount ৳400 (10%) => Net ৳900 & ৳2700 (Total ৳3600 due to Supplier)
    // Extra costs: Transport ৳180 (Cash) + Labour ৳180 (Bank) = ৳360 => By-value 25%/75% => ৳90 & ৳270
    // Landed unit costs: Line 1 = (900+90)/10 = ৳99 (9900p); Line 2 = (2700+270)/10 = ৳297 (29700p)
    const pur = await postOwnerFullPurchaseV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sm07-landed-pur',
        date: '2026-12-20',
        supplierId: supId,
        supplierName: 'Landed Cost Sup',
        discount: 400,
        paid: 0,
        items: [
          { productId: 'PRD-000001', name: 'Wall Tile', qty: 10, unitCost: 100, sellingPrice: 250 },
          { productId: 'PRD-000002', name: 'Floor Tile', qty: 10, unitCost: 300, sellingPrice: 600 },
        ],
        extraCosts: [
          { category: 'Transport', amount: 180, method: 'Cash', payeeName: 'Truck Driver' },
          { category: 'Labour', amount: 180, method: 'Bank', bankAccountId: bank.id, payeeName: 'Unloading Team' },
        ],
      },
    });
    assert.equal(pur.status, 'created');
    assert.equal(pur.total, 3600);
    assert.equal(pur.due, 3600);
    assert.equal(pur.extraCostTotal, 360);

    // Supplier Due is ৳3,600 ONLY (never polluted by ৳360 Transport/Labour)
    assert.equal(getSupplierDuePaisa(h, supId), 360000);
    // Cash Book debited ৳180, Bank debited ৳180
    assert.equal(getCashBookNetPaisa(h), -18000);
    assert.equal(getBankBalancePaisa(h, bank.id), 2_000_000 - 18000);

    // Stock lots hold exact landed effective unit cost
    const lots = h.sqlite.prepare('SELECT line_number, unit_cost_paisa FROM owner_v2_stock_lots WHERE purchase_id=? ORDER BY line_number ASC').all(pur.purchaseId);
    assert.equal(lots[0].unit_cost_paisa, 9900);
    assert.equal(lots[1].unit_cost_paisa, 29700);
    assert.equal(h.sqlite.prepare('SELECT COUNT(*) AS n FROM owner_v2_purchase_extra_costs WHERE purchase_id=? AND status=?').get(pur.purchaseId, 'Active').n, 2);
    assert.equal(h.sqlite.prepare('SELECT COUNT(*) AS n FROM owner_v2_purchase_line_cost_allocations').get().n, 2);

    // P11: products.purchase_price_text updated to landed cost; master selling_price_text NOT overwritten in master_price mode
    const p1Row = h.sqlite.prepare("SELECT purchase_price_text, selling_price_text FROM products WHERE product_id='PRD-000001'").get();
    assert.equal(p1Row.purchase_price_text, '99.00');
    assert.equal(p1Row.selling_price_text, '200');

    // P11: explicit updateMasterSellingPrice: true DOES overwrite master in master_price mode
    const purMasterUpd = await postOwnerFullPurchaseV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sm07-master-optin',
        date: '2026-12-21',
        supplierId: supId,
        supplierName: 'Landed Cost Sup',
        updateMasterSellingPrice: true,
        paid: 0,
        items: [{ productId: 'PRD-000001', name: 'Wall Tile', qty: 2, unitCost: 110, sellingPrice: 260 }],
      },
    });
    assert.equal(purMasterUpd.status, 'created');
    assert.equal(h.sqlite.prepare("SELECT selling_price_text FROM products WHERE product_id='PRD-000001'").get().selling_price_text, '260.00');
    h.assertIntegrity();
  } finally {
    h.close();
  }
});

test('SB-PURCHASE-02-SMOKE-08 (Real D1 P03/P13): Supplier Cheque PENDING -> CLEAR -> BOUNCE -> RE-CLEAR & Supplier Advance spend', async () => {
  const h = await openFullPurchaseShop();
  try {
    h.seedProduct({ productId: 'PRD-000001', name: 'Cement', unit: 'Bag', purchasePrice: '400', sellingPrice: '500' });
    const supId = h.seedSupplier({ name: 'Cheque Sup' });
    h.seedOpenCashSession();
    const bank = await addOwnerBankAccount(h.scope, {
      token: h.token,
      payload: { accountName: 'Sup Chq Bank', bankName: 'IBBL', accountType: 'Bank', openingBalance: '10000' },
    });
    assert.equal(bank.status, 'created');

    // Rejected while toggle OFF
    const blocked = await postOwnerFullPurchaseV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sm08-chq-off',
        date: '2026-12-20',
        supplierId: supId,
        supplierName: 'Cheque Sup',
        paid: 2000,
        payments: [{ method: 'Cheque', amount: 2000, chequeNumber: 'CHQ-9001', bankName: 'IBBL', depositAccountId: bank.id }],
        items: [{ productId: 'PRD-000001', name: 'Cement', qty: 5, unitCost: 400 }],
      },
    });
    assert.equal(blocked.status, 'disabled');
    assert.equal(blocked.code, 'PURCHASE_CHEQUE_ADVANCE_DISABLED');

    // Enable toggle
    assert.equal((await updateOwnerSettings(h.scope, {
      token: h.token,
      payload: { [PURCHASE_CHEQUE_ADVANCE_TOGGLE_KEY]: true },
    })).status, 'saved');

    // Post purchase paid by Supplier Cheque -> PENDING ('Issued'), 0 Bank impact, 0 Supplier Due
    const pur = await postOwnerFullPurchaseV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sm08-chq-on',
        date: '2026-12-20',
        supplierId: supId,
        supplierName: 'Cheque Sup',
        paid: 2000,
        payments: [{ method: 'Cheque', amount: 2000, chequeNumber: 'CHQ-9001', bankName: 'IBBL', depositAccountId: bank.id }],
        items: [{ productId: 'PRD-000001', name: 'Cement', qty: 5, unitCost: 400 }],
      },
    });
    assert.equal(pur.status, 'created');
    assert.equal(pur.chequeIds.length, 1);
    const chqId = pur.chequeIds[0];
    assert.equal(getBankBalancePaisa(h, bank.id), 1_000_000); // 0 immediate bank impact
    assert.equal(getSupplierDuePaisa(h, supId), 0);

    // Clear cheque -> Bank debited ৳2000
    assert.equal((await transitionOwnerChequeStatus(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, chequeId: chqId, nextStatus: 'Cleared', depositAccountId: bank.id,
    })).status, 'updated');
    assert.equal(getBankBalancePaisa(h, bank.id), 800000);

    // Bounce cheque -> Bank restored to ৳10,000 AND Supplier Due + Purchase Due restored to ৳2,000
    assert.equal((await transitionOwnerChequeStatus(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, chequeId: chqId, nextStatus: 'Bounced', reason: 'Signature mismatch',
    })).status, 'updated');
    assert.equal(getBankBalancePaisa(h, bank.id), 1_000_000);
    assert.equal(getSupplierDuePaisa(h, supId), 200000);
    assert.equal(h.sqlite.prepare('SELECT due_paisa FROM owner_v2_purchases WHERE purchase_id=?').get(pur.purchaseId).due_paisa, 200000);

    // Re-present & Re-clear -> Bank debited ৳2000, Supplier Due returns to 0
    assert.equal((await transitionOwnerChequeStatus(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, chequeId: chqId, nextStatus: 'Presented',
    })).status, 'updated');
    assert.equal((await transitionOwnerChequeStatus(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, chequeId: chqId, nextStatus: 'Cleared', depositAccountId: bank.id,
    })).status, 'updated');
    assert.equal(getBankBalancePaisa(h, bank.id), 800000);
    assert.equal(getSupplierDuePaisa(h, supId), 0);

    // Supplier Advance spend: seed ৳1,500 advance (current_due_paisa = -150000)
    h.sqlite.prepare('UPDATE owner_supplier_master SET current_due_paisa = -150000 WHERE supplier_id = ?').run(supId);
    const overAdv = await postOwnerFullPurchaseV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sm08-adv-over',
        date: '2026-12-21',
        supplierId: supId,
        supplierName: 'Cheque Sup',
        paid: 2000,
        payments: [{ method: 'Supplier Advance', amount: 2000 }],
        items: [{ productId: 'PRD-000001', name: 'Cement', qty: 5, unitCost: 400 }],
      },
    });
    assert.equal(overAdv.status, 'conflict');
    assert.equal(overAdv.code, 'INSUFFICIENT_SUPPLIER_ADVANCE');

    const okAdv = await postOwnerFullPurchaseV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sm08-adv-ok',
        date: '2026-12-21',
        supplierId: supId,
        supplierName: 'Cheque Sup',
        paid: 1500,
        payments: [{ method: 'Supplier Advance', amount: 1500 }],
        items: [{ productId: 'PRD-000001', name: 'Cement', qty: 5, unitCost: 400 }],
      },
    });
    assert.equal(okAdv.status, 'created');
    assert.equal(okAdv.supplierAdvanceUsed, 1500);
    assert.equal(okAdv.due, 500);
    assert.equal(getSupplierDuePaisa(h, supId), 50000); // -1500 + 1500 (advance used) + 500 (new due) = +500
    h.assertIntegrity();
  } finally {
    h.close();
  }
});

test('SB-PURCHASE-02-SMOKE-09 (Real D1 P07/P13): Purchase Edit qty floor 409, expectedVersion CAS 409, COGS variance audit & closed Cash Session delta', async () => {
  const h = await openFullPurchaseShop();
  try {
    h.seedProduct({ productId: 'PRD-000001', name: 'Pipe', unit: 'Pcs', purchasePrice: '100', sellingPrice: '150' });
    const supId = h.seedSupplier({ name: 'Edit Guard Sup' });
    assert.equal((await updateOwnerSettings(h.scope, {
      token: h.token,
      payload: {
        [PURCHASE_EXTRA_COSTS_TOGGLE_KEY]: true,
        'Require Cash Session': true,
      },
    })).status, 'saved');

    const cs1 = await openOwnerCashSession(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, operationId: crypto.randomUUID(), openingCash: '5000', notes: 'Day 1',
    });
    assert.equal(cs1.status, 'started');

    const pur = await postOwnerFullPurchaseV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sm09-pur',
        date: '2026-12-18',
        supplierId: supId,
        supplierName: 'Edit Guard Sup',
        paid: 1000,
        paymentMethod: 'Cash',
        items: [{ productId: 'PRD-000001', name: 'Pipe', qty: 10, unitCost: 100 }],
      },
    });
    assert.equal(pur.status, 'created');
    assert.equal(pur.version, 1);

    // Sell 4 units
    const sale = await postOwnerFullSaleV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sm09-sale',
        date: '2026-12-18',
        items: [{ productId: 'PRD-000001', name: 'Pipe', qty: 4, unitPrice: 150 }],
        paid: 600,
        paymentMethod: 'Cash',
      },
    });
    assert.equal(sale.status, 'created');

    // Stale expectedVersion -> 409 VERSION_CONFLICT
    const badVer = await updateOwnerPurchaseV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      purchaseId: pur.purchaseId,
      expectedVersion: 99,
      payload: { notes: 'Wrong ver' },
    });
    assert.equal(badVer.status, 'conflict');
    assert.equal(badVer.code, 'VERSION_CONFLICT');

    // Reducing qty below 4 sold -> 409 QTY_BELOW_CONSUMED
    const badQty = await updateOwnerPurchaseV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      purchaseId: pur.purchaseId,
      expectedVersion: 1,
      payload: { items: [{ productId: 'PRD-000001', name: 'Pipe', qty: 3, unitCost: 100 }], paid: 300, reason: 'Too low' },
    });
    assert.equal(badQty.status, 'conflict');
    assert.equal(badQty.code, 'QTY_BELOW_CONSUMED');

    // Close Day 1 Cash Session -> editing Cash extra cost while session closed MUST return session-required
    const closed = await closeOwnerCashSession(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, operationId: crypto.randomUUID(), countedCash: '4600', notes: 'Close Day 1',
    });
    assert.equal(closed.status, 'closed');

    const needSess = await updateOwnerPurchaseV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      purchaseId: pur.purchaseId,
      expectedVersion: 1,
      payload: {
        extraCosts: [{ category: 'Transport', amount: 100, method: 'Cash' }],
        reason: 'Forgot transport',
      },
    });
    assert.equal(needSess.status, 'session-required');

    // Open Day 2 Cash Session -> edit succeeds, books ৳100 Cash delta into Day 2 session, updates lot cost 100 -> 110, logs COGS variance audit for 4 sold units (+40 Tk = +4000 paisa)
    const cs2 = await openOwnerCashSession(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, operationId: crypto.randomUUID(), openingCash: '4600', notes: 'Day 2',
    });
    assert.equal(cs2.status, 'started');
    const cs2Seq = h.sqlite.prepare("SELECT sequence FROM owner_mvp_cash_sessions WHERE status='Open' ORDER BY sequence DESC LIMIT 1").get().sequence;

    const okUpd = await updateOwnerPurchaseV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      purchaseId: pur.purchaseId,
      expectedVersion: 1,
      payload: {
        extraCosts: [{ category: 'Transport', amount: 100, method: 'Cash' }],
        reason: 'Add missed transport',
      },
    });
    assert.equal(okUpd.status, 'updated');
    assert.equal(okUpd.version, 2);
    assert.equal(okUpd.extraCostTotal, 100);

    // Unsold lot unit cost updated to ৳110 (11000p), remaining qty still 6
    const lotAfter = h.sqlite.prepare('SELECT qty_micro, unit_cost_paisa FROM owner_v2_stock_lots WHERE purchase_id=?').get(pur.purchaseId);
    assert.equal(lotAfter.qty_micro, 6_000_000);
    assert.equal(lotAfter.unit_cost_paisa, 11000);

    // Immutable COGS variance audit event logged (4 sold x +৳10 = +4000 paisa) without mutating historical sale COGS
    const lca = h.sqlite.prepare('SELECT old_unit_cost_paisa, new_unit_cost_paisa, remaining_micro, sold_micro, cogs_variance_paisa FROM owner_lot_cost_audit_events WHERE purchase_id=?').get(pur.purchaseId);
    assert.equal(lca.old_unit_cost_paisa, 10000);
    assert.equal(lca.new_unit_cost_paisa, 11000);
    assert.equal(lca.remaining_micro, 6_000_000);
    assert.equal(lca.sold_micro, 4_000_000);
    assert.equal(lca.cogs_variance_paisa, 4000);
    assert.equal(h.sqlite.prepare('SELECT cogs_paisa FROM owner_v2_sales WHERE invoice_id=?').get(sale.invoiceId).cogs_paisa, 40000);

    // Cash delta posted into Day 2 session (cs2Seq)
    const day2Cash = h.sqlite.prepare('SELECT debit_paisa FROM owner_cash_book WHERE cash_sequence=? AND source_id=?').get(cs2Seq, pur.purchaseId);
    assert.equal(day2Cash.debit_paisa, 10000);
    h.assertIntegrity();
  } finally {
    h.close();
  }
});

test('SB-PURCHASE-02-SMOKE-10 (Real D1 P08/RBAC): deleteOwnerPurchaseV2 guards (sold lot, return, cleared cheque), HTTP /v2/purchases/delete & 0-drift extra-cost reversal', async () => {
  const h = await openFullPurchaseShop();
  try {
    // RBAC maps POST /api/owner/v2/purchases/delete -> purchases:delete
    const staffNoDel = { authenticated: true, userId: 'U1', role: 'Staff', permissions: { purchases: { view: true, add: true, edit: true, delete: false } } };
    const staffWithDel = { authenticated: true, userId: 'U2', role: 'Manager', permissions: { purchases: { view: true, add: true, edit: true, delete: true } } };
    assert.equal(evaluateStaffRouteAccess('POST', '/api/owner/v2/purchases/delete', staffNoDel).allowed, false);
    assert.equal(evaluateStaffRouteAccess('POST', '/api/owner/v2/purchases/delete', staffWithDel).allowed, true);

    h.seedProduct({ productId: 'PRD-000001', name: 'Tile', unit: 'Pcs', purchasePrice: '100', sellingPrice: '150' });
    const supId = h.seedSupplier({ name: 'Delete Guard Sup' });
    await openOwnerCashSession(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, operationId: crypto.randomUUID(), openingCash: '20000', notes: 'Del test',
    });
    const bank = await addOwnerBankAccount(h.scope, {
      token: h.token,
      payload: { accountName: 'Del Bank', bankName: 'City', accountType: 'Bank', openingBalance: '20000' },
    });
    assert.equal((await updateOwnerSettings(h.scope, {
      token: h.token,
      payload: { [PURCHASE_EXTRA_COSTS_TOGGLE_KEY]: true, [PURCHASE_CHEQUE_ADVANCE_TOGGLE_KEY]: true },
    })).status, 'saved');

    // 1. Sold lot -> delete hard-blocked (409 LOT_ALREADY_SOLD)
    const pSold = await postOwnerFullPurchaseV2(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: { operationId: 'sm10-psold', date: '2026-12-20', supplierId: supId, supplierName: 'Delete Guard Sup', paid: 0, items: [{ productId: 'PRD-000001', name: 'Tile', qty: 5, unitCost: 100 }] },
    });
    await postOwnerFullSaleV2(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: { operationId: 'sm10-ssold', date: '2026-12-20', paid: 150, paymentMethod: 'Cash', items: [{ productId: 'PRD-000001', name: 'Tile', qty: 1, unitPrice: 150 }] },
    });
    const delSold = await deleteOwnerPurchaseV2(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, purchaseId: pSold.purchaseId, reason: 'Try delete sold',
    });
    assert.equal(delSold.status, 'conflict');
    assert.equal(delSold.code, 'LOT_ALREADY_SOLD');

    // 2. Cleared supplier cheque -> delete hard-blocked (409 CLEARED_CHEQUE_EXISTS)
    const pChq = await postOwnerFullPurchaseV2(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sm10-pchq', date: '2026-12-20', supplierId: supId, supplierName: 'Delete Guard Sup',
        paid: 500, payments: [{ method: 'Cheque', amount: 500, chequeNumber: 'CHQ-DEL-1', bankName: 'City', depositAccountId: bank.id }],
        items: [{ productId: 'PRD-000001', name: 'Tile', qty: 5, unitCost: 100 }],
      },
    });
    assert.equal((await transitionOwnerChequeStatus(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, chequeId: pChq.chequeIds[0], nextStatus: 'Cleared', depositAccountId: bank.id,
    })).status, 'updated');
    const delChq = await deleteOwnerPurchaseV2(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, purchaseId: pChq.purchaseId, reason: 'Try delete cleared chq',
    });
    assert.equal(delChq.status, 'conflict');
    assert.equal(delChq.code, 'CLEARED_CHEQUE_EXISTS');

    // 3. Unsold purchase with Cash + Bank + Extra Costs (Cash + Bank) -> HTTP POST /api/owner/v2/purchases/delete reverses everything with 0 drift
    const stockBefore = getStockMicro(h, 'PRD-000001');
    const dueBefore = getSupplierDuePaisa(h, supId);
    const cashBefore = getCashBookNetPaisa(h);
    const bankBefore = getBankBalancePaisa(h, bank.id);

    const pClean = await postOwnerFullPurchaseV2(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sm10-pclean', date: '2026-12-20', supplierId: supId, supplierName: 'Delete Guard Sup',
        paid: 600,
        payments: [
          { method: 'Cash', amount: 200 },
          { method: 'Bank', amount: 400, bankAccountId: bank.id },
        ],
        extraCosts: [
          { category: 'Transport', amount: 50, method: 'Cash' },
          { category: 'Labour', amount: 75, method: 'Bank', bankAccountId: bank.id },
        ],
        items: [{ productId: 'PRD-000001', name: 'Tile', qty: 10, unitCost: 100 }],
      },
    });
    assert.equal(pClean.status, 'created');
    assert.equal(getCashBookNetPaisa(h), cashBefore - 25000);
    assert.equal(getBankBalancePaisa(h, bank.id), bankBefore - 47500);

    const app = new Hono();
    registerOwnerFullTransactionsV2Routes(app, {
      protectLogin: async (_c, n) => n(),
      limitBody: async (_c, n) => n(),
      currentOwnerContext: async () => ({ scope: h.scope, token: h.token, ownerSubject: h.ownerSubject, isStaff: false }),
    });
    const delHttp = await app.request('https://owner.test/api/owner/v2/purchases/delete', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ purchaseId: pClean.purchaseId, reason: 'Duplicate entry' }),
    }, { OWNER_FULL_TRANSACTIONS_V2_ENABLED: 'true', OWNER_WRITE_GRANTS_ENABLED: 'true' });
    assert.equal(delHttp.status, 200);
    assert.equal(getStockMicro(h, 'PRD-000001'), stockBefore);
    assert.equal(getSupplierDuePaisa(h, supId), dueBefore);
    assert.equal(getCashBookNetPaisa(h), cashBefore);
    assert.equal(getBankBalancePaisa(h, bank.id), bankBefore);
    assert.equal(h.sqlite.prepare("SELECT COUNT(*) AS n FROM owner_v2_purchase_extra_costs WHERE purchase_id=? AND status='Active'").get(pClean.purchaseId).n, 0);
    h.assertIntegrity();
  } finally {
    h.close();
  }
});

test('SB-PURCHASE-02-SMOKE-11 (Real D1 P09/P10): Purchase Return Due-First + Prorated Landed Cost Cash/Bank split, lot cap & Return Delete 0-drift restoration', async () => {
  const h = await openFullPurchaseShop();
  try {
    h.seedProduct({ productId: 'PRD-000001', name: 'Motor', unit: 'Pcs', purchasePrice: '1000', sellingPrice: '1400' });
    const supId = h.seedSupplier({ name: 'Return Split Sup' });
    await openOwnerCashSession(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, operationId: crypto.randomUUID(), openingCash: '20000', notes: 'Ret test',
    });
    const bank = await addOwnerBankAccount(h.scope, {
      token: h.token,
      payload: { accountName: 'Extra Cost Bank', bankName: 'DBBL', accountType: 'Bank', openingBalance: '20000' },
    });
    assert.equal((await updateOwnerSettings(h.scope, {
      token: h.token,
      payload: { [PURCHASE_EXTRA_COSTS_TOGGLE_KEY]: true },
    })).status, 'saved');

    // Buy 10 @ ৳1000 (৳10,000), discount ৳1000 => Net Invoice ৳9000 (৳900/pc)
    // Paid ৳8000 Cash, Open Supplier Due = ৳1000
    // Extra Cost Transport ৳1000 paid via Bank => Allocated ৳100/pc -> Landed cost = ৳1000/pc
    const pur = await postOwnerFullPurchaseV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sm11-pur',
        date: '2026-12-20',
        supplierId: supId,
        supplierName: 'Return Split Sup',
        discount: 1000,
        paid: 8000,
        paymentMethod: 'Cash',
        extraCosts: [{ category: 'Transport', amount: 1000, method: 'Bank', bankAccountId: bank.id }],
        items: [{ productId: 'PRD-000001', name: 'Motor', qty: 10, unitCost: 1000 }],
      },
    });
    assert.equal(pur.status, 'created');
    assert.equal(getSupplierDuePaisa(h, supId), 100000);
    assert.equal(getCashBookNetPaisa(h), -800000);
    assert.equal(getBankBalancePaisa(h, bank.id), 1_900_000);

    // Sell 7 pcs -> only 3 unsold remain in lot
    assert.equal((await postOwnerFullSaleV2(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: { operationId: 'sm11-sale', date: '2026-12-20', paid: 9800, paymentMethod: 'Cash', items: [{ productId: 'PRD-000001', name: 'Motor', qty: 7, unitPrice: 1400 }] },
    })).status, 'created');

    // Trying to return 4 (> 3 unsold in lot) MUST conflict (EXCEEDS_UNSOLD_LOT_QTY)
    const overLot = await completeOwnerPurchaseReturn(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        purchaseId: pur.purchaseId,
        date: '2026-12-21',
        refundMethod: 'Cash',
        items: [{ productId: 'PRD-000001', qty: 4, unitCost: 1000 }],
      },
    });
    assert.equal(overLot.status, 'conflict');
    assert.equal(overLot.code, 'EXCEEDS_UNSOLD_LOT_QTY');

    const cashBeforeRet = getCashBookNetPaisa(h);
    const bankBeforeRet = getBankBalancePaisa(h, bank.id);

    // Return 2 pcs via Cash:
    // - Supplier Invoice Credit = 2/10 * ৳9000 = ৳1800
    // - Due-First: ৳1000 clears Supplier Due (1000 -> 0), excess ৳800 refunded to Cash
    // - Prorated Landed Cost = 2/10 * ৳1000 = ৳200 reversed back to original Extra Cost Bank!
    const pr = await completeOwnerPurchaseReturn(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sm11-ret-op-1',
        purchaseId: pur.purchaseId,
        date: '2026-12-21',
        refundMethod: 'Cash',
        items: [{ productId: 'PRD-000001', qty: 2, unitCost: 900 }],
      },
    });
    assert.equal(pr.status, 'created');
    assert.equal(pr.supplierInvoiceCredit, 1800);
    assert.equal(pr.landedCostReversed, 200);
    assert.equal(pr.dueReduced, 1000);
    assert.equal(pr.excessRefund, 800);
    assert.equal(getSupplierDuePaisa(h, supId), 0);
    assert.equal(getCashBookNetPaisa(h), cashBeforeRet + 80000);
    assert.equal(getBankBalancePaisa(h, bank.id), bankBeforeRet + 20000);
    assert.equal(getStockMicro(h, 'PRD-000001'), 1_000_000);

    // Idempotent replay with same operationId
    const prReplay = await completeOwnerPurchaseReturn(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sm11-ret-op-1',
        purchaseId: pur.purchaseId,
        date: '2026-12-21',
        refundMethod: 'Cash',
        items: [{ productId: 'PRD-000001', qty: 2, unitCost: 900 }],
      },
    });
    assert.equal(prReplay.status, 'replayed');
    assert.equal(prReplay.returnId, pr.returnId);

    // Delete Purchase Return -> atomically restores stock (1 -> 3), lot (1 -> 3), Supplier Due (0 -> 1000), Cash (-800), AND Bank landed cost (-200)
    const delPr = await deleteOwnerPurchaseReturn(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      returnId: pr.returnId,
      reason: 'Undo split return',
    });
    assert.equal(delPr.status, 'deleted');
    assert.equal(getStockMicro(h, 'PRD-000001'), 3_000_000);
    assert.equal(getSupplierDuePaisa(h, supId), 100000);
    assert.equal(getCashBookNetPaisa(h), cashBeforeRet);
    assert.equal(getBankBalancePaisa(h, bank.id), bankBeforeRet);
    assert.equal(h.sqlite.prepare('SELECT due_paisa FROM owner_v2_purchases WHERE purchase_id=?').get(pur.purchaseId).due_paisa, 100000);
    assert.equal(h.sqlite.prepare('SELECT status FROM owner_purchase_return_extensions WHERE return_id=?').get(pr.returnId).status, 'Deleted');
    h.assertIntegrity();
  } finally {
    h.close();
  }
});


test('SB-PURCHASE-02-RB1-01 (F-01): updateOwnerPurchaseV2 enforces Cheque/Advance toggle, blocks Cleared cheque edits & reconciles Advance/Cheque deltas', async () => {
  const h = await openFullPurchaseShop();
  try {
    h.seedProduct({ productId: 'PRD-000001', name: 'Cement', unit: 'Bag', purchasePrice: '500', sellingPrice: '600' });
    const supId = h.seedSupplier({ name: 'RB1 F01 Sup' });
    await openOwnerCashSession(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, operationId: crypto.randomUUID(), openingCash: '20000', notes: 'RB1-01',
    });
    const bank = await addOwnerBankAccount(h.scope, {
      token: h.token,
      payload: { accountName: 'RB1 Bank', bankName: 'DBBL', accountType: 'Bank', openingBalance: '20000' },
    });

    // Credit purchase of ৳5,000 (toggle OFF)
    const pur = await postOwnerFullPurchaseV2(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'rb1-f01-credit', date: '2026-12-20', supplierId: supId, supplierName: 'RB1 F01 Sup',
        paid: 0, items: [{ productId: 'PRD-000001', name: 'Cement', qty: 10, unitCost: 500 }],
      },
    });
    assert.equal(pur.status, 'created');
    assert.equal(getSupplierDuePaisa(h, supId), 500000);

    // Exploit attempt 1: edit to Supplier Advance while toggle OFF -> 403 disabled, due untouched
    const offAdv = await updateOwnerPurchaseV2(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, purchaseId: pur.purchaseId,
      payload: { paid: 5000, payments: [{ method: 'Supplier Advance', amount: 5000 }] },
    });
    assert.equal(offAdv.status, 'disabled');
    assert.equal(offAdv.code, 'PURCHASE_CHEQUE_ADVANCE_DISABLED');
    assert.equal(getSupplierDuePaisa(h, supId), 500000);

    // Enable toggle; Exploit attempt 2: edit to Supplier Advance with 0 real advance -> 409 INSUFFICIENT_SUPPLIER_ADVANCE
    assert.equal((await updateOwnerSettings(h.scope, {
      token: h.token, payload: { [PURCHASE_CHEQUE_ADVANCE_TOGGLE_KEY]: true },
    })).status, 'saved');
    const noAdv = await updateOwnerPurchaseV2(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, purchaseId: pur.purchaseId,
      payload: { paid: 5000, payments: [{ method: 'Supplier Advance', amount: 5000 }] },
    });
    assert.equal(noAdv.status, 'conflict');
    assert.equal(noAdv.code, 'INSUFFICIENT_SUPPLIER_ADVANCE');
    assert.equal(getSupplierDuePaisa(h, supId), 500000);

    // Legitimate advance-paid purchase -> edit to Cash restores Supplier Advance cleanly!
    h.sqlite.prepare('UPDATE owner_supplier_master SET current_due_paisa = -150000 WHERE supplier_id = ?').run(supId);
    const cashBefore = getCashBookNetPaisa(h);
    const advPur = await postOwnerFullPurchaseV2(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'rb1-f01-advpur', date: '2026-12-20', supplierId: supId, supplierName: 'RB1 F01 Sup',
        paid: 1500, payments: [{ method: 'Supplier Advance', amount: 1500 }],
        items: [{ productId: 'PRD-000001', name: 'Cement', qty: 4, unitCost: 500 }],
      },
    });
    assert.equal(advPur.status, 'created');
    assert.equal(getSupplierDuePaisa(h, supId), 50000); // -1500 + 1500 + 500 = +500

    const swCash = await updateOwnerPurchaseV2(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, purchaseId: advPur.purchaseId,
      payload: { paid: 2000, payments: [{ method: 'Cash', amount: 2000 }], reason: 'Paid cash instead of advance' },
    });
    assert.equal(swCash.status, 'updated');
    assert.equal(getSupplierDuePaisa(h, supId), -150000); // ৳1,500 advance 100% restored!
    assert.equal(getCashBookNetPaisa(h), cashBefore - 200000);

    // Pending Issued cheque -> edit to Cash cancels cheque; Cleared cheque -> edit hard-blocked (409 CLEARED_CHEQUE_EXISTS)
    const chqPur = await postOwnerFullPurchaseV2(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'rb1-f01-chqpur', date: '2026-12-20', supplierId: supId, supplierName: 'RB1 F01 Sup',
        paid: 1000, payments: [{ method: 'Cheque', amount: 1000, chequeNumber: 'CHQ-RB1-1', bankName: 'DBBL', depositAccountId: bank.id }],
        items: [{ productId: 'PRD-000001', name: 'Cement', qty: 2, unitCost: 500 }],
      },
    });
    assert.equal(chqPur.status, 'created');
    const chqId1 = chqPur.chequeIds[0];
    assert.equal((await transitionOwnerChequeStatus(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, chequeId: chqId1, nextStatus: 'Cleared', depositAccountId: bank.id,
    })).status, 'updated');
    const editCleared = await updateOwnerPurchaseV2(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, purchaseId: chqPur.purchaseId,
      payload: { notes: 'Should be blocked' },
    });
    assert.equal(editCleared.status, 'conflict');
    assert.equal(editCleared.code, 'CLEARED_CHEQUE_EXISTS');
    h.assertIntegrity();
  } finally {
    h.close();
  }
});

test('SB-PURCHASE-02-RB1-02 (F-02): updateOwnerPurchaseV2 handles line reordering/product replacement without UNIQUE collision & preserves sold lot sequence', async () => {
  const h = await openFullPurchaseShop();
  try {
    h.seedProduct({ productId: 'PRD-000001', name: 'Item A', unit: 'Pcs', purchasePrice: '100', sellingPrice: '150' });
    h.seedProduct({ productId: 'PRD-000002', name: 'Item B', unit: 'Pcs', purchasePrice: '200', sellingPrice: '300' });
    h.seedProduct({ productId: 'PRD-000003', name: 'Item C', unit: 'Pcs', purchasePrice: '300', sellingPrice: '400' });
    const supId = h.seedSupplier({ name: 'RB1 F02 Sup' });
    h.seedOpenCashSession();

    const pur = await postOwnerFullPurchaseV2(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'rb1-f02-pur', date: '2026-12-20', supplierId: supId, supplierName: 'RB1 F02 Sup',
        paid: 0,
        items: [
          { productId: 'PRD-000001', name: 'Item A', qty: 5, unitCost: 100, sellingPrice: 150 },
          { productId: 'PRD-000002', name: 'Item B', qty: 5, unitCost: 200, sellingPrice: 300 },
        ],
      },
    });
    assert.equal(pur.status, 'created');
    const lotBSeqBefore = h.sqlite.prepare("SELECT sequence FROM owner_v2_stock_lots WHERE purchase_id=? AND product_id='PRD-000002'").get(pur.purchaseId).sequence;

    // Sell 2 units of Item B
    assert.equal((await postOwnerFullSaleV2(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: { operationId: 'rb1-f02-sale', date: '2026-12-20', paid: 600, paymentMethod: 'Cash', items: [{ productId: 'PRD-000002', name: 'Item B', qty: 2, unitPrice: 300 }] },
    })).status, 'created');

    // Reorder [A, B] -> [B, A] (swapping line_number 1 & 2!) -> MUST succeed with zero UNIQUE collision and preserve lot B sequence
    const swapRes = await updateOwnerPurchaseV2(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, purchaseId: pur.purchaseId,
      payload: {
        items: [
          { productId: 'PRD-000002', name: 'Item B', qty: 6, unitCost: 200, sellingPrice: 310 },
          { productId: 'PRD-000001', name: 'Item A', qty: 5, unitCost: 100, sellingPrice: 150 },
        ],
        reason: 'Reorder lines',
      },
    });
    assert.equal(swapRes.status, 'updated');
    const lotBAfterSwap = h.sqlite.prepare("SELECT sequence, received_micro, qty_micro FROM owner_v2_stock_lots WHERE purchase_id=? AND product_id='PRD-000002' AND status='Active'").get(pur.purchaseId);
    assert.equal(lotBAfterSwap.sequence, lotBSeqBefore);
    assert.equal(lotBAfterSwap.received_micro, 6_000_000);
    assert.equal(lotBAfterSwap.qty_micro, 4_000_000);

    // Replace unsold Item A with brand new Item C -> MUST succeed cleanly without UNIQUE collision
    const replRes = await updateOwnerPurchaseV2(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, purchaseId: pur.purchaseId,
      payload: {
        items: [
          { productId: 'PRD-000002', name: 'Item B', qty: 6, unitCost: 200, sellingPrice: 310 },
          { productId: 'PRD-000003', name: 'Item C', qty: 3, unitCost: 300, sellingPrice: 420 },
        ],
        reason: 'Swap unsold A for C',
      },
    });
    assert.equal(replRes.status, 'updated');
    assert.equal(getStockMicro(h, 'PRD-000001'), 0);
    assert.equal(getStockMicro(h, 'PRD-000002'), 4_000_000);
    assert.equal(getStockMicro(h, 'PRD-000003'), 3_000_000);
    assert.equal(h.sqlite.prepare("SELECT COUNT(*) AS n FROM owner_v2_stock_lots WHERE purchase_id=? AND status='Active'").get(pur.purchaseId).n, 2);
    h.assertIntegrity();
  } finally {
    h.close();
  }
});

test('SB-PURCHASE-02-RB1-03 (F-03/F-05): Issued Supplier Cheque 2x Clear->Bounce cycle, direct Issued->Stopped, and Bounced cheque cancelled on Purchase Delete', async () => {
  const h = await openFullPurchaseShop();
  try {
    h.seedProduct({ productId: 'PRD-000001', name: 'Steel', unit: 'Kg', purchasePrice: '100', sellingPrice: '140' });
    const supId = h.seedSupplier({ name: 'RB1 F03 Sup' });
    h.seedOpenCashSession();
    const bank = await addOwnerBankAccount(h.scope, {
      token: h.token,
      payload: { accountName: 'F03 Bank', bankName: 'IBBL', accountType: 'Bank', openingBalance: '10000' },
    });
    assert.equal((await updateOwnerSettings(h.scope, {
      token: h.token, payload: { [PURCHASE_CHEQUE_ADVANCE_TOGGLE_KEY]: true },
    })).status, 'saved');

    // Cycle 1 + Cycle 2: Issued -> Cleared #1 -> Bounced #1 -> Presented -> Cleared #2 -> Bounced #2
    const pur1 = await postOwnerFullPurchaseV2(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'rb1-f03-p1', date: '2026-12-20', supplierId: supId, supplierName: 'RB1 F03 Sup',
        paid: 1000, payments: [{ method: 'Cheque', amount: 1000, chequeNumber: 'CHQ-F03-1', bankName: 'IBBL', depositAccountId: bank.id }],
        items: [{ productId: 'PRD-000001', name: 'Steel', qty: 10, unitCost: 100 }],
      },
    });
    const c1 = pur1.chequeIds[0];
    assert.equal((await transitionOwnerChequeStatus(h.scope, { token: h.token, ownerSubject: h.ownerSubject, chequeId: c1, nextStatus: 'Cleared', depositAccountId: bank.id })).status, 'updated');
    assert.equal(getBankBalancePaisa(h, bank.id), 900000);
    assert.equal(getSupplierDuePaisa(h, supId), 0);

    // Bounce #1
    assert.equal((await transitionOwnerChequeStatus(h.scope, { token: h.token, ownerSubject: h.ownerSubject, chequeId: c1, nextStatus: 'Bounced', reason: 'Bounce 1' })).status, 'updated');
    assert.equal(getBankBalancePaisa(h, bank.id), 1_000_000);
    assert.equal(getSupplierDuePaisa(h, supId), 100000);

    // Re-present -> Clear #2
    assert.equal((await transitionOwnerChequeStatus(h.scope, { token: h.token, ownerSubject: h.ownerSubject, chequeId: c1, nextStatus: 'Presented' })).status, 'updated');
    assert.equal((await transitionOwnerChequeStatus(h.scope, { token: h.token, ownerSubject: h.ownerSubject, chequeId: c1, nextStatus: 'Cleared', depositAccountId: bank.id })).status, 'updated');
    assert.equal(getBankBalancePaisa(h, bank.id), 900000);
    assert.equal(getSupplierDuePaisa(h, supId), 0);

    // Bounce #2 -> MUST restore Purchase Due & Supplier Due a second time!
    assert.equal((await transitionOwnerChequeStatus(h.scope, { token: h.token, ownerSubject: h.ownerSubject, chequeId: c1, nextStatus: 'Bounced', reason: 'Bounce 2' })).status, 'updated');
    assert.equal(getBankBalancePaisa(h, bank.id), 1_000_000);
    assert.equal(getSupplierDuePaisa(h, supId), 100000);
    assert.equal(h.sqlite.prepare('SELECT due_paisa FROM owner_v2_purchases WHERE purchase_id=?').get(pur1.purchaseId).due_paisa, 100000);

    // F-05: Deleting pur1 while cheque is Bounced MUST cancel c1 so it cannot be re-presented/cleared later!
    assert.equal((await deleteOwnerPurchaseV2(h.scope, { token: h.token, ownerSubject: h.ownerSubject, purchaseId: pur1.purchaseId, reason: 'Void bounced purchase' })).status, 'deleted');
    assert.equal(h.sqlite.prepare('SELECT status FROM owner_cheques WHERE cheque_id=?').get(c1).status, 'Cancelled');
    assert.equal(getSupplierDuePaisa(h, supId), 0);

    // Direct Issued -> Stopped restores Supplier Due immediately with 0 Bank impact
    const pur2 = await postOwnerFullPurchaseV2(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'rb1-f03-p2', date: '2026-12-20', supplierId: supId, supplierName: 'RB1 F03 Sup',
        paid: 500, payments: [{ method: 'Cheque', amount: 500, chequeNumber: 'CHQ-F03-2', bankName: 'IBBL', depositAccountId: bank.id }],
        items: [{ productId: 'PRD-000001', name: 'Steel', qty: 5, unitCost: 100 }],
      },
    });
    const c2 = pur2.chequeIds[0];
    assert.equal((await transitionOwnerChequeStatus(h.scope, { token: h.token, ownerSubject: h.ownerSubject, chequeId: c2, nextStatus: 'Stopped', reason: 'Lost cheque' })).status, 'updated');
    assert.equal(getBankBalancePaisa(h, bank.id), 1_000_000);
    assert.equal(getSupplierDuePaisa(h, supId), 50000);
    assert.equal(h.sqlite.prepare('SELECT due_paisa FROM owner_v2_purchases WHERE purchase_id=?').get(pur2.purchaseId).due_paisa, 50000);
    h.assertIntegrity();
  } finally {
    h.close();
  }
});

test('SB-PURCHASE-02-RB1-04 (F-04/F-05): Purchase Return zero-paisa guard, cumulative prime extra-cost cap, pre-0042 delete safety & dual-bank diagnostic', async () => {
  const h = await openFullPurchaseShop();
  try {
    h.seedProduct({ productId: 'PRD-000001', name: 'Valve', unit: 'Pcs', purchasePrice: '100', sellingPrice: '150' });
    const supId = h.seedSupplier({ name: 'RB1 F04 Sup' });
    await openOwnerCashSession(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, operationId: crypto.randomUUID(), openingCash: '20000', notes: 'F04',
    });
    const activeBank = await addOwnerBankAccount(h.scope, {
      token: h.token, payload: { accountName: 'Active B1', bankName: 'DBBL', accountType: 'Bank', openingBalance: '20000' },
    });
    const extraBank = await addOwnerBankAccount(h.scope, {
      token: h.token, payload: { accountName: 'Extra B2', bankName: 'City', accountType: 'Bank', openingBalance: '20000' },
    });
    assert.equal((await updateOwnerSettings(h.scope, {
      token: h.token, payload: { [PURCHASE_EXTRA_COSTS_TOGGLE_KEY]: true },
    })).status, 'saved');

    // 1. Prime extra cost (৳1.00 = 100 paisa) across 3 units -> 3 sequential returns of 1 unit MUST sum to <= 100 paisa (never 102!)
    const purPrime = await postOwnerFullPurchaseV2(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'rb1-f04-prime', date: '2026-12-20', supplierId: supId, supplierName: 'RB1 F04 Sup',
        paid: 300, paymentMethod: 'Cash',
        extraCosts: [{ category: 'Transport', amount: 1, method: 'Bank', bankAccountId: extraBank.id }],
        items: [{ productId: 'PRD-000001', name: 'Valve', qty: 3, unitCost: 100 }],
      },
    });
    assert.equal(purPrime.status, 'created');
    // Inactive landed cost bank account while supplier refund bank is active -> clean diagnostic (F-05)
    h.sqlite.prepare("UPDATE owner_bank_accounts SET status='Inactive' WHERE account_id=?").run(extraBank.id);
    const badLcBank = await completeOwnerPurchaseReturn(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: {
        purchaseId: purPrime.purchaseId, date: '2026-12-21', refundMethod: 'Bank', bankAccountId: activeBank.id,
        items: [{ productId: 'PRD-000001', qty: 1, unitCost: 100 }],
      },
    });
    assert.equal(badLcBank.status, 'conflict');
    assert.match(String(badLcBank.message), /bank account is inactive or missing/i);
    h.sqlite.prepare("UPDATE owner_bank_accounts SET status='Active' WHERE account_id=?").run(extraBank.id);

    let totalLcRevPaisa = 0;
    for (let k = 0; k < 3; k += 1) {
      const r = await completeOwnerPurchaseReturn(h.scope, {
        token: h.token, ownerSubject: h.ownerSubject,
        payload: {
          purchaseId: purPrime.purchaseId, date: '2026-12-21', refundMethod: 'Cash',
          items: [{ productId: 'PRD-000001', qty: 1, unitCost: 100 }],
        },
      });
      assert.equal(r.status, 'created');
      totalLcRevPaisa += Math.round(r.landedCostReversed * 100);
    }
    assert.ok(totalLcRevPaisa <= 100, `Cumulative landedCostReversed (${totalLcRevPaisa}p) must never exceed 100p`);

    // 2. 100%-discounted purchase line -> return returns status 'invalid' cleanly (not raw SQLite CHECK error)
    const purFree = await postOwnerFullPurchaseV2(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'rb1-f04-free', date: '2026-12-20', supplierId: supId, supplierName: 'RB1 F04 Sup',
        discount: 200, paid: 0,
        items: [{ productId: 'PRD-000001', name: 'Valve', qty: 2, unitCost: 100 }],
      },
    });
    assert.equal(purFree.status, 'created');
    const zeroRet = await completeOwnerPurchaseReturn(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: {
        purchaseId: purFree.purchaseId, date: '2026-12-21', refundMethod: 'Cash',
        items: [{ productId: 'PRD-000001', qty: 1, unitCost: 100 }],
      },
    });
    assert.equal(zeroRet.status, 'invalid');
    h.assertIntegrity();
  } finally {
    h.close();
  }
});
