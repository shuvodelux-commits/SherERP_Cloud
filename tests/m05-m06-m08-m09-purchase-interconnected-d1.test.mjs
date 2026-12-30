/**
 * SB-PURCHASE-05 — Exhaustive Real-D1 Interconnected Cross-Module Conservation Suite (I01–I05)
 *
 * Proves 100/100 accounting conservation across interconnected ERP modules:
 * - I01: Purchase (Bill Discount + Cash Transport & Bank Labour Landed Cost) -> FIFO Stock Lots
 *        -> POS Sale (COGS uses Landed Unit Cost!) -> Profit Report, Stock Report & Cash/Bank Book.
 * - I02: Purchase (+Landed Cost) -> Partial Purchase Return -> Supplier Ledger (0 transport pollution)
 *        + Cash/Bank (prorated transport refund) + Purchase Report -> Return Delete (full restoration).
 * - I03: Purchase 3-Mode Lot Selling Price (`per_lot_price` & `latest_lot_price`) -> POS Multi-Lot
 *        Auto-Split & Latest-Price Market Override with Exact FIFO COGS.
 * - I04: Purchase -> Supplier Cheque PENDING / CLEAR / BOUNCE & Supplier Advance Spend -> Party Ledger (ADR-007).
 * - I05: Purchase in Closed Cash Session -> Edit & Return -> Today's Open Cash Session Balance Conservation.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { openRealOwnerShopDb } from './fixtures/m03-owner-real-sqlite-harness.mjs';
import { closeOwnerCashSession, openOwnerCashSession } from '../src/db/m03-owner-mvp-purchase.ts';
import { addOwnerBankAccount } from '../src/db/m03-owner-bank-cash.ts';
import { updateOwnerSettings } from '../src/db/m03-owner-settings.ts';
import {
  LOT_SELLING_PRICE_SETTING_KEY,
  readLotSellingPriceMap,
  resolvePosSalePricing,
} from '../src/db/m05-lot-pricing-and-draws.ts';
import {
  PURCHASE_CHEQUE_ADVANCE_TOGGLE_KEY,
  PURCHASE_EXTRA_COSTS_TOGGLE_KEY,
} from '../src/db/m05-purchase-landed-cost-engine.ts';
import {
  postOwnerFullPurchaseV2,
  postOwnerFullSaleV2,
  updateOwnerPurchaseV2,
} from '../src/db/m03-owner-full-transactions-v2.ts';
import {
  completeOwnerPurchaseReturn,
  deleteOwnerPurchaseReturn,
} from '../src/db/m03-owner-returns-edits.ts';
import { transitionOwnerChequeStatus } from '../src/db/m08-owner-cheques.ts';
import { loadOwnerOperationalSnapshot } from '../src/db/m03-owner-analytics-snapshot.ts';
import { projectPurchaseReport } from '../src/modules/purchase-report-read.ts';
import { projectProfitReport } from '../src/modules/profit-report-read.ts';
import { projectStockReport } from '../src/modules/stock-report-read.ts';
import { dhakaTodayIso } from '../src/db/m03-owner-dhaka-date.ts';

const REPO_ROOT = process.cwd();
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

async function openInterconnectedShop() {
  const h = await openRealOwnerShopDb({ includeExpenseCategories: true });
  for (const rel of FULL_MIGRATIONS) {
    h.sqlite.exec(readFileSync(join(REPO_ROOT, rel), 'utf8'));
  }
  return h;
}

async function openCash(h, openingCash = '20000', notes = 'Session') {
  const res = await openOwnerCashSession(h.scope, {
    token: h.token,
    ownerSubject: h.ownerSubject,
    operationId: crypto.randomUUID(),
    openingCash: String(openingCash),
    notes,
  });
  assert.equal(res.status, 'started');
  const seq = Number(
    h.sqlite.prepare("SELECT sequence FROM owner_mvp_cash_sessions WHERE status='Open' ORDER BY sequence DESC LIMIT 1").get().sequence,
  );
  return { ...res, sessionSequence: seq };
}

const getSupplierDuePaisa = (h, supId) =>
  Number(h.sqlite.prepare('SELECT current_due_paisa FROM owner_supplier_master WHERE supplier_id=?').get(supId)?.current_due_paisa ?? 0);
const getBankBalancePaisa = (h, accId) =>
  Number(h.sqlite.prepare('SELECT current_balance_paisa FROM owner_bank_accounts WHERE account_id=?').get(accId)?.current_balance_paisa ?? 0);
const getCashBookNetPaisa = (h) =>
  Number(h.sqlite.prepare('SELECT COALESCE(SUM(credit_paisa - debit_paisa), 0) AS net FROM owner_cash_book').get()?.net ?? 0);
const getStockMicro = (h, pid) =>
  Number(h.sqlite.prepare('SELECT quantity_micro FROM owner_mvp_product_stock WHERE product_id=?').get(pid)?.quantity_micro ?? 0);

test('SB-PURCHASE-05-I01: Purchase (Bill Discount + Cash Transport + Bank Labour Landed Cost) -> FIFO Lots -> POS Sale (Landed COGS) -> Profit & Stock Reports conservation', async () => {
  const h = await openInterconnectedShop();
  try {
    const today = dhakaTodayIso();
    h.seedProduct({ productId: 'PRD-000001', name: 'Solar Inverter', unit: 'Pcs', purchasePrice: '100', sellingPrice: '150' });
    const supId = h.seedSupplier({ name: 'Inverter Wholesale' });
    await openCash(h, '10000');
    const bank = await addOwnerBankAccount(h.scope, {
      token: h.token,
      payload: { accountName: 'DBBL Corporate', bankName: 'DBBL', accountType: 'Bank', openingBalance: '5000' },
    });
    assert.equal(bank.status, 'created');

    await updateOwnerSettings(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: { [PURCHASE_EXTRA_COSTS_TOGGLE_KEY]: true },
    });

    // Purchase: 10 pcs @ ৳100 = ৳1,000, Bill Discount ৳100 -> Net Supplier Bill ৳900 (Paid ৳400 Cash, Due ৳500)
    // Extra Costs: Transport ৳60 Cash + Labour ৳40 Bank = ৳100 -> Landed Total ৳1,000 -> Effective Landed Cost = ৳100.00/pc
    const pur = await postOwnerFullPurchaseV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sb05-i01-pur',
        date: today,
        supplierId: supId,
        supplierName: 'Inverter Wholesale',
        discount: 100,
        paid: 400,
        paymentMethod: 'Cash',
        items: [{ productId: 'PRD-000001', name: 'Solar Inverter', qty: 10, unitCost: 100 }],
        extraCosts: [
          { category: 'Transport', amount: 60, method: 'Cash', payeeName: 'Van' },
          { category: 'Labour', amount: 40, method: 'Bank', bankAccountId: bank.id, payeeName: 'Porter' },
        ],
      },
    });
    assert.equal(pur.status, 'created');
    assert.equal(getSupplierDuePaisa(h, supId), 50000, 'Supplier Due = ৳500 (0 extra-cost pollution)');
    assert.equal(getCashBookNetPaisa(h), -46000, 'Cash out = ৳400 purchase + ৳60 transport');
    assert.equal(getBankBalancePaisa(h, bank.id), 500000 - 4000, 'Bank out = ৳40 labour');

    // POS Sale: 4 pcs @ ৳150 = ৳600 Cash
    const sale = await postOwnerFullSaleV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sb05-i01-sale',
        date: today,
        customerName: 'Walk-in customer',
        paid: 600,
        paymentMethod: 'Cash',
        items: [{ productId: 'PRD-000001', name: 'Solar Inverter', qty: 4, unitPrice: 150 }],
      },
    });
    assert.equal(sale.status, 'created');

    // Verify exact FIFO draw COGS = 4 * ৳100 (Landed Cost) = ৳400
    const draw = h.sqlite
      .prepare('SELECT qty_micro, unit_cost_paisa FROM owner_v2_sale_lot_draws WHERE invoice_id=?')
      .get(sale.invoiceId);
    assert.equal(Number(draw.qty_micro), 4_000_000);
    assert.equal(Number(draw.unit_cost_paisa), 10000);

    // Reports conservation check
    const snap = await loadOwnerOperationalSnapshot(h.scope.shopDb, { today });
    const profit = projectProfitReport(snap, { from: today, to: today }, today);
    const stock = projectStockReport(snap);
    const purRep = projectPurchaseReport(snap, { from: today, to: today }, today);

    assert.equal(Math.round(profit.totals.netRevenue * 100), 60000, 'Net Sales = ৳600');
    assert.equal(Math.round(profit.totals.cogs * 100), 40000, 'Landed FIFO COGS = ৳400');
    assert.equal(Math.round(profit.totals.grossProfit * 100), 20000, 'Gross Profit = ৳200');
    assert.equal(Math.round(profit.totals.expenses * 100), 0, 'Capitalized Transport/Labour must NOT double-count as Operating Expense');
    assert.equal(Math.round(stock.totals.inventoryValue * 100), 60000, 'Remaining 6 pcs * ৳100 landed = ৳600 stock value');
    assert.equal(Math.round(purRep.totals.netPurchases * 100), 90000, 'Supplier net purchases = ৳900');
    assert.equal(Math.round(purRep.totals.extraCosts * 100), 10000, 'Extra costs = ৳100');
    assert.equal(Math.round(purRep.totals.landedPurchases * 100), 100000, 'Landed purchases = ৳1,000 === Stock 600 + COGS 400');
    h.assertIntegrity();
  } finally {
    h.close();
  }
});

test('SB-PURCHASE-05-I02: Purchase (+Landed Cost) -> Partial Return -> Supplier Ledger + Cash Book + Purchase Report -> Return Delete full 0-drift restoration', async () => {
  const h = await openInterconnectedShop();
  try {
    const today = dhakaTodayIso();
    h.seedProduct({ productId: 'PRD-000002', name: 'Water Pump', unit: 'Pcs', purchasePrice: '100', sellingPrice: '160' });
    const supId = h.seedSupplier({ name: 'Pump Importer' });
    await openCash(h, '5000');
    await updateOwnerSettings(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: { [PURCHASE_EXTRA_COSTS_TOGGLE_KEY]: true },
    });

    // Purchase: 10 pcs @ ৳100 Due (৳1,000) + ৳100 Cash Transport (Landed ৳110/pc)
    const pur = await postOwnerFullPurchaseV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sb05-i02-pur',
        date: today,
        supplierId: supId,
        supplierName: 'Pump Importer',
        paid: 0,
        items: [{ productId: 'PRD-000002', name: 'Water Pump', qty: 10, unitCost: 100 }],
        extraCosts: [{ category: 'Transport', amount: 100, method: 'Cash', payeeName: 'Truck' }],
      },
    });
    assert.equal(pur.status, 'created');

    // Return 3 pcs (supplierReimbursesLandedCost = false) -> Supplier Due -৳300 (= ৳700), Cash Book +৳30 (= -৳70)
    const ret = await completeOwnerPurchaseReturn(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sb05-i02-ret',
        purchaseId: pur.purchaseId,
        date: today,
        refundMethod: 'Supplier Credit',
        items: [{ productId: 'PRD-000002', qty: 3, unitCost: 100 }],
      },
    });
    assert.equal(ret.status, 'created');
    assert.equal(getSupplierDuePaisa(h, supId), 70000, 'Supplier Due = ৳700 (exact 3 * ৳100 reduced, 0 transport pollution)');
    assert.equal(getCashBookNetPaisa(h), -7000, 'Cash Book = -৳100 + ৳30 prorated transport refund = -৳70');
    assert.equal(getStockMicro(h, 'PRD-000002'), 7_000_000);

    const snapAfterRet = await loadOwnerOperationalSnapshot(h.scope.shopDb, { today });
    const purRepRet = projectPurchaseReport(snapAfterRet, { from: today, to: today }, today);
    const stockRet = projectStockReport(snapAfterRet);
    assert.equal(Math.round(purRepRet.totals.netPurchases * 100), 70000, 'Net Purchases after 3-pc return = ৳700');
    assert.equal(Math.round(purRepRet.totals.extraCosts * 100), 7000, 'Net Extra Costs after 3-pc return = ৳70');
    assert.equal(Math.round(stockRet.totals.inventoryValue * 100), 77000, '7 pcs * ৳110 landed = ৳770');

    // Delete the Purchase Return -> exact restoration back to 10 pcs, ৳1,000 Due, -৳100 Cash Book, ৳1,100 stock value
    const delRet = await deleteOwnerPurchaseReturn(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      returnId: ret.returnId,
      reason: 'Cancelled return',
    });
    assert.equal(delRet.status, 'deleted');
    assert.equal(getSupplierDuePaisa(h, supId), 100000);
    assert.equal(getCashBookNetPaisa(h), -10000);
    assert.equal(getStockMicro(h, 'PRD-000002'), 10_000_000);

    const snapRestored = await loadOwnerOperationalSnapshot(h.scope.shopDb, { today });
    const purRepRestored = projectPurchaseReport(snapRestored, { from: today, to: today }, today);
    const stockRestored = projectStockReport(snapRestored);
    assert.equal(Math.round(purRepRestored.totals.netPurchases * 100), 100000);
    assert.equal(Math.round(stockRestored.totals.inventoryValue * 100), 110000);
    h.assertIntegrity();
  } finally {
    h.close();
  }
});

test('SB-PURCHASE-05-I03: Purchase 3-Mode Lot Selling Price (per_lot_price & latest_lot_price) flows into POS Multi-Lot Pricing with Exact FIFO COGS', async () => {
  const h = await openInterconnectedShop();
  try {
    const today = dhakaTodayIso();
    h.seedProduct({ productId: 'PRD-000003', name: 'LED TV', unit: 'Pcs', purchasePrice: '100', sellingPrice: '140' });
    const supId = h.seedSupplier({ name: 'TV Distributor' });

    // Mode 2: per_lot_price -> Lot 1 (5 pcs @ ৳100 cost, sell ৳150), Lot 2 (5 pcs @ ৳120 cost, sell ৳180)
    await updateOwnerSettings(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: { [LOT_SELLING_PRICE_SETTING_KEY]: 'per_lot_price' },
    });

    const p1 = await postOwnerFullPurchaseV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sb05-i03-p1',
        date: '2026-12-20',
        supplierId: supId,
        supplierName: 'TV Distributor',
        paid: 0,
        items: [{ productId: 'PRD-000003', name: 'LED TV', qty: 5, unitCost: 100, sellingPrice: 150 }],
      },
    });
    const p2 = await postOwnerFullPurchaseV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sb05-i03-p2',
        date: '2026-12-25',
        supplierId: supId,
        supplierName: 'TV Distributor',
        paid: 0,
        items: [{ productId: 'PRD-000003', name: 'LED TV', qty: 5, unitCost: 120, sellingPrice: 180 }],
      },
    });
    assert.equal(p1.status, 'created');
    assert.equal(p2.status, 'created');

    // Verify product master selling_price_text was NOT overwritten in per_lot_price mode
    const prodMaster = h.sqlite.prepare('SELECT selling_price_text FROM products WHERE product_id=?').get('PRD-000003');
    assert.equal(Number(prodMaster.selling_price_text), 140, 'per_lot_price must not overwrite product master selling price');

    // Read real D1 lots + per-lot prices and resolve 7-unit POS auto-split pricing
    const priceMap = await readLotSellingPriceMap(h.scope.shopDb, 'PRD-000003');
    const lots = h.sqlite
      .prepare("SELECT sequence, product_id, purchased_on, received_micro, qty_micro, unit_cost_paisa FROM owner_v2_stock_lots WHERE product_id='PRD-000003' AND status='Active' ORDER BY purchased_on ASC, sequence ASC")
      .all()
      .map((r) => ({
        origin: 'v2',
        sequence: Number(r.sequence),
        productId: String(r.product_id),
        purchasedOn: String(r.purchased_on),
        receivedMicro: Number(r.received_micro),
        qtyMicro: Number(r.qty_micro),
        unitCostPaisa: Number(r.unit_cost_paisa),
        unitSellPaisa: priceMap.get(`v2:${r.sequence}`) ?? 14000,
      }));

    const split = resolvePosSalePricing({
      mode: 'per_lot_price',
      masterSellPaisa: 14000,
      qtyMicro: 7_000_000,
      lots,
    });
    assert.equal(split.lines.length, 2, '7 units split across Lot 1 (5) and Lot 2 (2)');
    assert.equal(split.totalRevenuePaisa, 5 * 15000 + 2 * 18000, 'Auto-split revenue = ৳750 + ৳360 = ৳1,110');
    assert.equal(split.totalCogsPaisa, 5 * 10000 + 2 * 12000, 'Exact FIFO COGS = ৳500 + ৳240 = ৳740');
    assert.equal(split.grossProfitPaisa, 37000, 'Exact Gross Profit = ৳370');

    // Switch to Mode 3 (latest_lot_price) and post Lot 3 @ sell ৳200 -> master selling price updates to ৳200 and older lots sell at ৳200
    await updateOwnerSettings(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: { [LOT_SELLING_PRICE_SETTING_KEY]: 'latest_lot_price' },
    });
    const p3 = await postOwnerFullPurchaseV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sb05-i03-p3',
        date: today,
        supplierId: supId,
        supplierName: 'TV Distributor',
        paid: 0,
        items: [{ productId: 'PRD-000003', name: 'LED TV', qty: 5, unitCost: 130, sellingPrice: 200 }],
      },
    });
    assert.equal(p3.status, 'created');
    const prodAfterLatest = h.sqlite.prepare('SELECT selling_price_text FROM products WHERE product_id=?').get('PRD-000003');
    assert.equal(Number(prodAfterLatest.selling_price_text), 200, 'latest_lot_price updates active selling price to ৳200');

    const priceMap3 = await readLotSellingPriceMap(h.scope.shopDb, 'PRD-000003');
    const lots3 = h.sqlite
      .prepare("SELECT sequence, product_id, purchased_on, received_micro, qty_micro, unit_cost_paisa FROM owner_v2_stock_lots WHERE product_id='PRD-000003' AND status='Active' ORDER BY purchased_on ASC, sequence ASC")
      .all()
      .map((r) => ({
        origin: 'v2',
        sequence: Number(r.sequence),
        productId: String(r.product_id),
        purchasedOn: String(r.purchased_on),
        receivedMicro: Number(r.received_micro),
        qtyMicro: Number(r.qty_micro),
        unitCostPaisa: Number(r.unit_cost_paisa),
        unitSellPaisa: priceMap3.get(`v2:${r.sequence}`) ?? 20000,
      }));
    const latestRes = resolvePosSalePricing({
      mode: 'latest_lot_price',
      masterSellPaisa: 20000,
      qtyMicro: 3_000_000,
      lots: lots3,
    });
    assert.equal(latestRes.totalRevenuePaisa, 3 * 20000, 'Oldest lot units sell at latest market price ৳200');
    assert.equal(latestRes.totalCogsPaisa, 3 * 10000, 'FIFO COGS still uses true Lot 1 cost ৳100');
    h.assertIntegrity();
  } finally {
    h.close();
  }
});

test('SB-PURCHASE-05-I04: Purchase with Supplier Advance Spend + Supplier Cheque PENDING -> CLEAR -> BOUNCE preserves ADR-007 Party & Bank conservation', async () => {
  const h = await openInterconnectedShop();
  try {
    const today = dhakaTodayIso();
    h.seedProduct({ productId: 'PRD-000004', name: 'AC Compressor', unit: 'Pcs', purchasePrice: '1000', sellingPrice: '1500' });
    const supId = h.seedSupplier({ name: 'Cheque Sup' });
    // Seed ৳300 Supplier Advance (negative current_due_paisa = -30000)
    h.sqlite.prepare('UPDATE owner_supplier_master SET current_due_paisa = -30000 WHERE supplier_id=?').run(supId);

    const bank = await addOwnerBankAccount(h.scope, {
      token: h.token,
      payload: { accountName: 'BRAC Bank', bankName: 'BRAC', accountType: 'Bank', openingBalance: '5000' },
    });
    assert.equal(bank.status, 'created');
    await updateOwnerSettings(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: { [PURCHASE_CHEQUE_ADVANCE_TOGGLE_KEY]: true },
    });

    // Purchase ৳1,000 paid via ৳300 Supplier Advance + ৳500 Cheque (PENDING) + ৳200 Due
    const pur = await postOwnerFullPurchaseV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sb05-i04-pur',
        date: today,
        supplierId: supId,
        supplierName: 'Cheque Sup',
        paid: 800,
        payments: [
          { method: 'Supplier Advance', amount: 300 },
          { method: 'Cheque', amount: 500, depositAccountId: bank.id, bankName: 'BRAC', chequeNumber: 'CHQ-I04-01', chequeDate: today },
        ],
        items: [{ productId: 'PRD-000004', name: 'AC Compressor', qty: 1, unitCost: 1000 }],
      },
    });
    assert.equal(pur.status, 'created');
    assert.equal(getBankBalancePaisa(h, bank.id), 500000, 'PENDING cheque must have 0 Bank impact');
    assert.equal(getSupplierDuePaisa(h, supId), 20000, 'Advance ৳300 consumed + Cheque ৳500 applied -> Due = ৳200');

    const chq = h.sqlite.prepare("SELECT cheque_id, status FROM owner_cheques WHERE cheque_number='CHQ-I04-01' LIMIT 1").get();
    assert.ok(chq);

    // CLEAR cheque -> Bank drops by ৳500 (5000 -> 4500), Supplier Due stays ৳200
    const cleared = await transitionOwnerChequeStatus(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      chequeId: chq.cheque_id,
      nextStatus: 'Cleared',
      depositAccountId: bank.id,
    });
    assert.equal(cleared.status, 'updated');
    assert.equal(getBankBalancePaisa(h, bank.id), 450000);
    assert.equal(getSupplierDuePaisa(h, supId), 20000);

    // BOUNCE cheque -> Bank restores to ৳5,000, Supplier Due increases by ৳500 -> ৳700
    const bounced = await transitionOwnerChequeStatus(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      chequeId: chq.cheque_id,
      nextStatus: 'Bounced',
      reason: 'Signature mismatch',
    });
    assert.equal(bounced.status, 'updated');
    assert.equal(getBankBalancePaisa(h, bank.id), 500000);
    assert.equal(getSupplierDuePaisa(h, supId), 70000);
    h.assertIntegrity();
  } finally {
    h.close();
  }
});

test('SB-PURCHASE-05-I05: Purchase in Closed Cash Session -> Edit Cash Delta + Return Prorated Transport Refund both post strictly to Today Open Cash Session', async () => {
  const h = await openInterconnectedShop();
  try {
    const today = dhakaTodayIso();
    h.seedProduct({ productId: 'PRD-000005', name: 'Copper Wire', unit: 'Pcs', purchasePrice: '100', sellingPrice: '150' });
    const supId = h.seedSupplier({ name: 'Wire Mill' });
    await updateOwnerSettings(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        [PURCHASE_EXTRA_COSTS_TOGGLE_KEY]: true,
        'Require Cash Session': 'true',
      },
    });

    // Session 1: Open (৳2,000) -> Post Cash Purchase ৳600 (+৳400 Due) + Cash Transport ৳100 -> Close Session 1
    const s1 = await openCash(h, '2000', 'Day 1');
    const pur = await postOwnerFullPurchaseV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sb05-i05-pur',
        date: today,
        supplierId: supId,
        supplierName: 'Wire Mill',
        paid: 600,
        paymentMethod: 'Cash',
        items: [{ productId: 'PRD-000005', name: 'Copper Wire', qty: 10, unitCost: 100 }],
        extraCosts: [{ category: 'Transport', amount: 100, method: 'Cash', payeeName: 'Van' }],
      },
    });
    assert.equal(pur.status, 'created');
    await closeOwnerCashSession(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      operationId: crypto.randomUUID(),
      countedCash: '1300',
      notes: 'Close Day 1',
    });
    const s1CountBefore = Number(h.sqlite.prepare('SELECT COUNT(*) AS c FROM owner_cash_book WHERE cash_sequence=?').get(s1.sessionSequence).c);

    // Session 2: Open (৳1,300) -> Edit Cash Paid ৳600 -> ৳400 (+৳200 cash delta to Session 2) + Return 2 pcs (+৳20 transport refund to Session 2)
    const s2 = await openCash(h, '1300', 'Day 2');

    const edited = await updateOwnerPurchaseV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      purchaseId: pur.purchaseId,
      payload: {
        paid: 400,
        paymentMethod: 'Cash',
        items: [{ productId: 'PRD-000005', name: 'Copper Wire', qty: 10, unitCost: 100 }],
        extraCosts: [{ category: 'Transport', amount: 100, method: 'Cash', payeeName: 'Van' }],
        reason: 'Supplier refunded 200 overpayment',
      },
    });
    assert.equal(edited.status, 'updated');

    const ret = await completeOwnerPurchaseReturn(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sb05-i05-ret',
        purchaseId: pur.purchaseId,
        date: today,
        refundMethod: 'Supplier Credit',
        items: [{ productId: 'PRD-000005', qty: 2, unitCost: 100 }],
      },
    });
    assert.equal(ret.status, 'created');

    // Session 1 must remain 100% immutable!
    const s1CountAfter = Number(h.sqlite.prepare('SELECT COUNT(*) AS c FROM owner_cash_book WHERE cash_sequence=?').get(s1.sessionSequence).c);
    assert.equal(s1CountAfter, s1CountBefore, 'Historical closed Session 1 cash entries must never be mutated');

    // Session 2 must hold exact +৳200 edit delta + ৳20 prorated transport refund = +৳220 net cash inflow!
    const s2Net = Number(
      h.sqlite
        .prepare('SELECT COALESCE(SUM(credit_paisa - debit_paisa), 0) AS net FROM owner_cash_book WHERE cash_sequence=?')
        .get(s2.sessionSequence)?.net ?? 0,
    );
    assert.equal(s2Net, 22000, 'Session 2 net cash = +৳200 edit cash delta + ৳20 prorated transport refund');
    assert.equal(getSupplierDuePaisa(h, supId), 40000, 'Supplier Due = ৳600 after edit - ৳200 return = ৳400');
    h.assertIntegrity();
  } finally {
    h.close();
  }
});
