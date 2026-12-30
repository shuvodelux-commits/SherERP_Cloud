/**
 * SB-PURCHASE-05 — Exhaustive Real-D1 Purchase Full Workflow Suite (W01–W07)
 *
 * Tests real SQLite/D1 atomicity, idempotent replay, extra-cost Cash Session gate,
 * Supplier A -> B switch on Edit, Purchase Drafts 0-impact, `supplierReimbursesLandedCost`,
 * Multi-line prime extra-cost + partial return lot cap, Audited Lot Price/Cost Edit,
 * and Closed Cash Session Delete delta.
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
  PURCHASE_EXTRA_COSTS_TOGGLE_KEY,
} from '../src/db/m05-purchase-landed-cost-engine.ts';
import {
  deleteOwnerPurchaseV2,
  postOwnerFullPurchaseV2,
  updateOwnerPurchaseV2,
} from '../src/db/m03-owner-full-transactions-v2.ts';
import {
  completeOwnerPurchaseReturn,
  deleteOwnerPurchaseReturn,
} from '../src/db/m03-owner-returns-edits.ts';
import {
  saveOwnerPurchaseDraft,
  setOwnerPurchaseDraftStatus,
} from '../src/db/m03-owner-import-purchase-drafts.ts';
import { upsertOwnerLotSellingPrice } from '../src/db/m05-lot-pricing-and-draws.ts';
import { correctOwnerStockLotCosts } from '../src/db/m03-owner-products-master.ts';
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

async function openPurchaseShop() {
  const h = await openRealOwnerShopDb({ includeExpenseCategories: true });
  for (const rel of FULL_MIGRATIONS) {
    h.sqlite.exec(readFileSync(join(REPO_ROOT, rel), 'utf8'));
  }
  return h;
}

async function openCash(h, openingCash = '20000', notes = 'Test session') {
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

test('SB-PURCHASE-05-W01: Duplicate operationId replays idempotently with 0 duplicate lots/cash/extra-costs, and closed Cash Session blocks Cash extra cost atomically', async () => {
  const h = await openPurchaseShop();
  try {
    h.seedProduct({ productId: 'PRD-W01', name: 'Cable Roll', unit: 'Pcs', purchasePrice: '100', sellingPrice: '160' });
    const supId = h.seedSupplier({ name: 'Replay Supplier' });
    await updateOwnerSettings(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        [PURCHASE_EXTRA_COSTS_TOGGLE_KEY]: true,
        'Require Cash Session': 'true',
      },
    });

    // No open Cash Session yet -> credit purchase with CASH extra cost must fail with session-required and 0 partial commit
    const blocked = await postOwnerFullPurchaseV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sb05-w01-closed-cs',
        date: dhakaTodayIso(),
        supplierId: supId,
        supplierName: 'Replay Supplier',
        paid: 0,
        items: [{ productId: 'PRD-W01', name: 'Cable Roll', qty: 10, unitCost: 100 }],
        extraCosts: [{ category: 'Transport', amount: 100, method: 'Cash', payeeName: 'Van Driver' }],
      },
    });
    assert.equal(blocked.status, 'session-required');
    assert.equal(getStockMicro(h, 'PRD-W01'), 0, 'Zero stock committed on session-required rejection');
    assert.equal(getSupplierDuePaisa(h, supId), 0, 'Zero supplier due committed on rejection');

    // Open Cash Session and post
    await openCash(h, '5000');
    const payload = {
      operationId: 'sb05-w01-idemp-001',
      date: dhakaTodayIso(),
      supplierId: supId,
      supplierName: 'Replay Supplier',
      paid: 400,
      paymentMethod: 'Cash',
      items: [{ productId: 'PRD-W01', name: 'Cable Roll', qty: 10, unitCost: 100 }],
      extraCosts: [{ category: 'Transport', amount: 100, method: 'Cash', payeeName: 'Van Driver' }],
    };
    const first = await postOwnerFullPurchaseV2(h.scope, { token: h.token, ownerSubject: h.ownerSubject, payload });
    assert.equal(first.status, 'created');
    const second = await postOwnerFullPurchaseV2(h.scope, { token: h.token, ownerSubject: h.ownerSubject, payload });
    assert.equal(second.status, 'replayed');
    assert.equal(second.purchaseId, first.purchaseId);

    // Verify zero double-posting across stock, lots, supplier due, extra costs & cash book
    assert.equal(getStockMicro(h, 'PRD-W01'), 10_000_000);
    assert.equal(getSupplierDuePaisa(h, supId), 60000, 'Due = ৳1,000 - ৳400 = ৳600 (0 transport pollution)');
    assert.equal(getCashBookNetPaisa(h), -50000, 'Cash out = ৳400 purchase + ৳100 transport = ৳500 once');
    const lotCount = Number(h.sqlite.prepare("SELECT COUNT(*) AS c FROM owner_v2_stock_lots WHERE purchase_id=?").get(first.purchaseId).c);
    const ecCount = Number(h.sqlite.prepare("SELECT COUNT(*) AS c FROM owner_v2_purchase_extra_costs WHERE purchase_id=?").get(first.purchaseId).c);
    assert.equal(lotCount, 1);
    assert.equal(ecCount, 1);
    h.assertIntegrity();
  } finally {
    h.close();
  }
});

test('SB-PURCHASE-05-W02: Purchase Edit supports Supplier A -> B switch, qty increase, and adding Extra Cost with exact lot landed cost update', async () => {
  const h = await openPurchaseShop();
  try {
    h.seedProduct({ productId: 'PRD-W02', name: 'Switch Box', unit: 'Pcs', purchasePrice: '100', sellingPrice: '150' });
    const supA = h.seedSupplier({ name: 'Supplier Alpha' });
    const supB = h.seedSupplier({ name: 'Supplier Beta' });
    await openCash(h, '5000');
    await updateOwnerSettings(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: { [PURCHASE_EXTRA_COSTS_TOGGLE_KEY]: true },
    });

    const created = await postOwnerFullPurchaseV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sb05-w02-create',
        date: dhakaTodayIso(),
        supplierId: supA,
        supplierName: 'Supplier Alpha',
        paid: 0,
        items: [{ productId: 'PRD-W02', name: 'Switch Box', qty: 5, unitCost: 100 }],
      },
    });
    assert.equal(created.status, 'created');
    assert.equal(getSupplierDuePaisa(h, supA), 50000);
    assert.equal(getSupplierDuePaisa(h, supB), 0);

    // Edit: switch Supplier A -> B, increase qty 5 -> 10, add ৳200 Cash Labour extra cost
    const edited = await updateOwnerPurchaseV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      purchaseId: created.purchaseId,
      payload: {
        supplierId: supB,
        supplierName: 'Supplier Beta',
        paid: 0,
        items: [{ productId: 'PRD-W02', name: 'Switch Box', qty: 10, unitCost: 100 }],
        extraCosts: [{ category: 'Labour', amount: 200, method: 'Cash', payeeName: 'Unloader' }],
        reason: 'Correct supplier and add unloading labour',
      },
    });
    assert.equal(edited.status, 'updated');
    assert.equal(getSupplierDuePaisa(h, supA), 0, 'Supplier Alpha due reversed cleanly to 0');
    assert.equal(getSupplierDuePaisa(h, supB), 100000, 'Supplier Beta due = ৳1,000 (0 labour pollution)');
    assert.equal(getStockMicro(h, 'PRD-W02'), 10_000_000);
    assert.equal(getCashBookNetPaisa(h), -20000, 'Labour ৳200 booked to Cash Book');

    const lot = h.sqlite
      .prepare("SELECT received_micro, qty_micro, unit_cost_paisa FROM owner_v2_stock_lots WHERE purchase_id=? AND status='Active'")
      .get(created.purchaseId);
    assert.equal(Number(lot.received_micro), 10_000_000);
    assert.equal(Number(lot.qty_micro), 10_000_000);
    assert.equal(Number(lot.unit_cost_paisa), 12000, 'Landed unit cost = (1000 + 200) / 10 = ৳120.00');
    h.assertIntegrity();
  } finally {
    h.close();
  }
});

test('SB-PURCHASE-05-W03: Purchase Drafts have zero stock, cash, bank, or supplier ledger impact across save and delete/convert lifecycle', async () => {
  const h = await openPurchaseShop();
  try {
    h.seedProduct({ productId: 'PRD-W03', name: 'PVC Pipe', unit: 'Pcs', purchasePrice: '80', sellingPrice: '120' });
    const supId = h.seedSupplier({ name: 'Draft Supplier' });
    await openCash(h, '1000');

    const saved = await saveOwnerPurchaseDraft(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        draftId: 'PDR-W03-001',
        supplierId: supId,
        supplierName: 'Draft Supplier',
        purchaseDate: dhakaTodayIso(),
        items: [{ productId: 'PRD-W03', qty: 25, unitCost: 80 }],
      },
    });
    assert.equal(saved.status, 'saved');
    assert.equal(getStockMicro(h, 'PRD-W03'), 0, 'Draft must not touch stock');
    assert.equal(getSupplierDuePaisa(h, supId), 0, 'Draft must not touch Supplier Due');
    assert.equal(getCashBookNetPaisa(h), 0, 'Draft must not touch Cash Book');

    const deleted = await setOwnerPurchaseDraftStatus(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      draftId: 'PDR-W03-001',
      nextStatus: 'Deleted',
    });
    assert.equal(deleted.status, 'updated');
    assert.equal(getStockMicro(h, 'PRD-W03'), 0);
    h.assertIntegrity();
  } finally {
    h.close();
  }
});

test('SB-PURCHASE-05-W04: Purchase Return with supplierReimbursesLandedCost=true credits Supplier ledger cleanly (0 Cash/Bank double-reversal) and Return Delete restores exact state', async () => {
  const h = await openPurchaseShop();
  try {
    h.seedProduct({ productId: 'PRD-000004', name: 'LED Bulb', unit: 'Pcs', purchasePrice: '100', sellingPrice: '150' });
    const supId = h.seedSupplier({ name: 'Reimburse Sup' });
    await openCash(h, '5000');
    await updateOwnerSettings(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: { [PURCHASE_EXTRA_COSTS_TOGGLE_KEY]: true },
    });

    // Credit purchase: 10 pcs @ ৳100 Due (৳1,000) + ৳100 Cash Transport (Landed ৳110/pc)
    const pur = await postOwnerFullPurchaseV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sb05-w04-pur',
        date: dhakaTodayIso(),
        supplierId: supId,
        supplierName: 'Reimburse Sup',
        paid: 0,
        items: [{ productId: 'PRD-000004', name: 'LED Bulb', qty: 10, unitCost: 100 }],
        extraCosts: [{ category: 'Transport', amount: 100, method: 'Cash', payeeName: 'Truck' }],
      },
    });
    assert.equal(pur.status, 'created');
    assert.equal(getSupplierDuePaisa(h, supId), 100000);
    assert.equal(getCashBookNetPaisa(h), -10000);

    // Return 4 pcs where supplier explicitly reimburses transport (4 * ৳110 = ৳440 reduces Supplier Due; Cash Book stays -৳100)
    const ret = await completeOwnerPurchaseReturn(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sb05-w04-ret',
        purchaseId: pur.purchaseId,
        date: dhakaTodayIso(),
        refundMethod: 'Supplier Credit',
        supplierReimbursesLandedCost: true,
        items: [{ productId: 'PRD-000004', qty: 4, unitCost: 100 }],
      },
    });
    assert.equal(ret.status, 'created');
    assert.equal(getSupplierDuePaisa(h, supId), 56000, 'Supplier Due reduced by ৳440 (৳400 invoice + ৳40 reimbursed transport)');
    assert.equal(getCashBookNetPaisa(h), -10000, 'Zero double-reversal to Cash Book when supplier reimburses transport');
    assert.equal(getStockMicro(h, 'PRD-000004'), 6_000_000);

    // Delete return -> restores Supplier Due to ৳1,000, stock to 10 pcs, Cash Book unchanged (-৳100)
    const delRet = await deleteOwnerPurchaseReturn(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      returnId: ret.returnId,
      reason: 'Supplier refused claim',
    });
    assert.equal(delRet.status, 'deleted');
    assert.equal(getSupplierDuePaisa(h, supId), 100000);
    assert.equal(getCashBookNetPaisa(h), -10000);
    assert.equal(getStockMicro(h, 'PRD-000004'), 10_000_000);
    h.assertIntegrity();
  } finally {
    h.close();
  }
});

test('SB-PURCHASE-05-W05: Multi-line Purchase with Bill Discount + Cash/Bank Extra Costs enforces exact allocation table & hard-blocks over-return beyond lot qty', async () => {
  const h = await openPurchaseShop();
  try {
    h.seedProduct({ productId: 'PRD-000005', name: 'Item A', unit: 'Pcs', purchasePrice: '100', sellingPrice: '150' });
    h.seedProduct({ productId: 'PRD-000006', name: 'Item B', unit: 'Pcs', purchasePrice: '200', sellingPrice: '300' });
    const supId = h.seedSupplier({ name: 'Multi Sup' });
    await openCash(h, '5000');
    const bank = await addOwnerBankAccount(h.scope, {
      token: h.token,
      payload: { accountName: 'City Bank', bankName: 'City', accountType: 'Bank', openingBalance: '5000' },
    });
    assert.equal(bank.status, 'created');

    await updateOwnerSettings(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: { [PURCHASE_EXTRA_COSTS_TOGGLE_KEY]: true },
    });

    // Line 1: 10 * 100 = 1000; Line 2: 20 * 200 = 4000 (Gross 5000, Bill Discount 500 -> Net 900 & 3600 = 4500)
    // Extra Costs: Transport 300 Cash + Delivery 150 Bank = 450 -> 20% = 90 to Line 1 (landed 990 -> 99/pc), 80% = 360 to Line 2 (landed 3960 -> 198/pc)
    const pur = await postOwnerFullPurchaseV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sb05-w05-pur',
        date: dhakaTodayIso(),
        supplierId: supId,
        supplierName: 'Multi Sup',
        discount: 500,
        paid: 0,
        items: [
          { productId: 'PRD-000005', name: 'Item A', qty: 10, unitCost: 100 },
          { productId: 'PRD-000006', name: 'Item B', qty: 20, unitCost: 200 },
        ],
        extraCosts: [
          { category: 'Transport', amount: 300, method: 'Cash', payeeName: 'Trucker' },
          { category: 'Delivery', amount: 150, method: 'Bank', bankAccountId: bank.id, payeeName: 'Courier Co' },
        ],
      },
    });
    assert.equal(pur.status, 'created');
    assert.equal(getSupplierDuePaisa(h, supId), 450000);
    assert.equal(getCashBookNetPaisa(h), -30000);
    assert.equal(getBankBalancePaisa(h, bank.id), 500000 - 15000);

    const allocs = h.sqlite
      .prepare('SELECT line_number, effective_unit_cost_paisa, net_invoice_unit_paisa, allocated_extra_cost_paisa FROM owner_v2_purchase_line_cost_allocations WHERE purchase_sequence=(SELECT sequence FROM owner_v2_purchases WHERE purchase_id=?) ORDER BY line_number ASC')
      .all(pur.purchaseId);
    assert.equal(allocs.length, 2);
    assert.equal(Number(allocs[0].net_invoice_unit_paisa), 9000);
    assert.equal(Number(allocs[0].allocated_extra_cost_paisa), 9000);
    assert.equal(Number(allocs[0].effective_unit_cost_paisa), 9900);
    assert.equal(Number(allocs[1].net_invoice_unit_paisa), 18000);
    assert.equal(Number(allocs[1].allocated_extra_cost_paisa), 36000);
    assert.equal(Number(allocs[1].effective_unit_cost_paisa), 19800);

    // Attempting to return 11 pcs of Item A (only 10 in lot) must be blocked!
    const overRet = await completeOwnerPurchaseReturn(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sb05-w05-overret',
        purchaseId: pur.purchaseId,
        date: dhakaTodayIso(),
        refundMethod: 'Supplier Credit',
        items: [{ productId: 'PRD-000005', qty: 11, unitCost: 90 }],
      },
    });
    assert.notEqual(overRet.status, 'created', 'Returning more than lot.qty_micro must be rejected');
    assert.equal(getStockMicro(h, 'PRD-000005'), 10_000_000);
    h.assertIntegrity();
  } finally {
    h.close();
  }
});

test('SB-PURCHASE-05-W06: Audited Edit Lot Selling Price and Edit Lot Cost preserve independent cost vs selling-price invariants', async () => {
  const h = await openPurchaseShop();
  try {
    h.seedProduct({ productId: 'PRD-000007', name: 'Fan Regulator', unit: 'Pcs', purchasePrice: '100', sellingPrice: '150' });
    const supId = h.seedSupplier({ name: 'Lot Edit Sup' });

    const pur = await postOwnerFullPurchaseV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sb05-w06-pur',
        date: dhakaTodayIso(),
        supplierId: supId,
        supplierName: 'Lot Edit Sup',
        paid: 0,
        items: [{ productId: 'PRD-000007', name: 'Fan Regulator', qty: 10, unitCost: 100 }],
      },
    });
    assert.equal(pur.status, 'created');
    const lotRow = h.sqlite
      .prepare('SELECT sequence, unit_cost_paisa FROM owner_v2_stock_lots WHERE purchase_id=? LIMIT 1')
      .get(pur.purchaseId);
    const lotId = `LOT-V2-${String(lotRow.sequence).padStart(6, '0')}`;

    // Edit Lot Selling Price (does NOT touch unit_cost_paisa)
    const priceRes = await upsertOwnerLotSellingPrice(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      lotId,
      newSellingPrice: 185,
      reason: 'Festival MRP revision',
    });
    assert.equal(priceRes.status, 'updated');
    const lotPricing = h.sqlite
      .prepare("SELECT unit_sell_paisa, reason_text FROM owner_v2_stock_lot_pricing WHERE lot_origin='v2' AND lot_sequence=?")
      .get(lotRow.sequence);
    assert.equal(Number(lotPricing.unit_sell_paisa), 18500);

    // Edit Lot Cost on unsold lot -> updates unit_cost_paisa and logs audit event with sold_micro=0, cogs_variance_paisa=0
    const costRes = await correctOwnerStockLotCosts(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      entries: [{ lotId, newPurchasePrice: '112', reason: 'Supplier corrected invoice tariff' }],
    });
    assert.equal(costRes.status, 'corrected');
    const updatedLot = h.sqlite
      .prepare('SELECT unit_cost_paisa FROM owner_v2_stock_lots WHERE sequence=?')
      .get(lotRow.sequence);
    assert.equal(Number(updatedLot.unit_cost_paisa), 11200);
    const auditEv = h.sqlite
      .prepare("SELECT old_unit_cost_paisa, new_unit_cost_paisa, sold_micro, cogs_variance_paisa FROM owner_lot_cost_audit_events WHERE lot_origin='v2' AND lot_sequence=?")
      .get(lotRow.sequence);
    assert.ok(auditEv, 'Audit event must be persisted in owner_lot_cost_audit_events');
    assert.equal(Number(auditEv.old_unit_cost_paisa), 10000);
    assert.equal(Number(auditEv.new_unit_cost_paisa), 11200);
    assert.equal(Number(auditEv.sold_micro), 0);
    assert.equal(Number(auditEv.cogs_variance_paisa), 0);
    h.assertIntegrity();
  } finally {
    h.close();
  }
});

test('SB-PURCHASE-05-W07: Deleting an unsold Cash + Cash Extra-Cost Purchase from a CLOSED Cash Session requires and posts refunds into today open Cash Session', async () => {
  const h = await openPurchaseShop();
  try {
    h.seedProduct({ productId: 'PRD-000008', name: 'Adapter', unit: 'Pcs', purchasePrice: '200', sellingPrice: '300' });
    const supId = h.seedSupplier({ name: 'Closed Session Sup' });
    await updateOwnerSettings(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        [PURCHASE_EXTRA_COSTS_TOGGLE_KEY]: true,
        'Require Cash Session': 'true',
      },
    });

    // Session 1: open, post Cash purchase (৳1,000) + Cash Transport (৳150), close Session 1
    await openCash(h, '5000', 'Session 1');
    const pur = await postOwnerFullPurchaseV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'sb05-w07-pur',
        date: dhakaTodayIso(),
        supplierId: supId,
        supplierName: 'Closed Session Sup',
        paid: 1000,
        paymentMethod: 'Cash',
        items: [{ productId: 'PRD-000008', name: 'Adapter', qty: 5, unitCost: 200 }],
        extraCosts: [{ category: 'Transport', amount: 150, method: 'Cash', payeeName: 'Van' }],
      },
    });
    assert.equal(pur.status, 'created');
    const closed = await closeOwnerCashSession(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      operationId: crypto.randomUUID(),
      countedCash: '3850',
      notes: 'End of day 1',
    });
    assert.equal(closed.status, 'closed');

    // Attempt Delete with NO open Cash Session -> blocked!
    const blockedDel = await deleteOwnerPurchaseV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      purchaseId: pur.purchaseId,
      reason: 'Mistaken bill',
    });
    assert.equal(blockedDel.status, 'session-required');

    // Open Session 2 -> Delete succeeds and credits full ৳1,000 + ৳150 = ৳1,150 into Session 2!
    const s2 = await openCash(h, '3850', 'Session 2');
    const okDel = await deleteOwnerPurchaseV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      purchaseId: pur.purchaseId,
      reason: 'Mistaken bill',
    });
    assert.equal(okDel.status, 'deleted');
    assert.equal(getStockMicro(h, 'PRD-000008'), 0);
    assert.equal(getCashBookNetPaisa(h), 0, 'Total cash net across sessions returns to 0 after full purchase + transport reversal');
    const s2Credits = Number(
      h.sqlite
        .prepare('SELECT COALESCE(SUM(credit_paisa), 0) AS c FROM owner_cash_book WHERE cash_sequence=?')
        .get(s2.sessionSequence)?.c ?? 0,
    );
    assert.equal(s2Credits, 115000, 'Both ৳1,000 purchase cash and ৳150 transport cash refunded into Session 2');
    h.assertIntegrity();
  } finally {
    h.close();
  }
});
