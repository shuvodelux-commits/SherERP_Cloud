/**
 * M05/M07 TDD Suite:
 * 1. Exact LOT-101 return pinning (even when newer LOT-102 already has sales — zero cost drift).
 * 2. FIFO resale priority of returned LOT-101 stock + exact reversal when a return is deleted.
 * 3. All 3 Lot Selling Price modes (`master_price`, `per_lot_price`, `latest_lot_price`).
 * 4. Full V2 Stock History (`readV2StockHistoryEvents`) surfacing V2 Purchases, Sales,
 *    Sales Returns (with exact restored Lot ID + Lot Cost), and Purchase Returns.
 * 5. Fail-closed SQL-time auth guard on lot price updates & return restorations.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { openRealOwnerShopDb } from './fixtures/m03-owner-real-sqlite-harness.mjs';
import {
  postOwnerFullPurchaseV2,
  postOwnerFullSaleV2,
} from '../src/db/m03-owner-full-transactions-v2.ts';
import {
  completeOwnerReturnBatch,
  deleteOwnerSalesReturn,
} from '../src/db/m03-owner-returns-edits.ts';
import {
  readOwnerAllStockLots,
  readOwnerProductLots,
  readOwnerStockHistory,
} from '../src/db/m03-owner-products-master.ts';
import { updateOwnerSettings } from '../src/db/m03-owner-settings.ts';
import { registerOwnerProductsMasterRoutes } from '../src/modules/m05-owner-products-master-routes.ts';
import { Hono } from 'hono';
import {
  LOT_SELLING_PRICE_SETTING_KEY,
  allocateSaleLotDraws,
  formatLotId,
  normalizeLotSellingPriceMode,
  parseLotId,
  planExactReturnLotRestorations,
  readLotSellingPriceMap,
  readLotSellingPriceMode,
  readSaleLotDrawsForInvoiceProduct,
  readV2StockHistoryEvents,
  recordV2SaleLotDraws,
  resolvePosSalePricing,
  restoreExactReturnLots,
  reverseExactReturnLots,
  shouldSyncMasterSellingPriceOnPurchase,
  upsertOwnerLotSellingPrice,
  validateLotSellingPriceMode,
} from '../src/db/m05-lot-pricing-and-draws.ts';

const EXTRA_MIGRATIONS = [
  'staging-migrations/shop-owner-write/0030_owner_staff_auth_sessions.sql',
  'staging-migrations/shop-owner-write/0033_owner_audit_recycle_and_alerts.sql',
  'staging-migrations/shop-owner-write/0034_owner_full_transactions_v2.sql',
  'staging-migrations/shop-owner-write/0038_owner_v2_stock_lots.sql',
  'staging-migrations/shop-owner-write/0039_owner_v2_lot_pricing_and_draws.sql',
];

async function openFullShopWith0039() {
  const h = await openRealOwnerShopDb({ includeExpenseCategories: true });
  for (const file of EXTRA_MIGRATIONS) {
    h.sqlite.exec(readFileSync(file, 'utf8'));
  }
  return h;
}

test('M05-LOT-01 (Unit): 3 Lot Selling Price modes — master_price, per_lot_price (auto-split + manual pick), and latest_lot_price (market profit boost)', () => {
  assert.equal(validateLotSellingPriceMode('master_price'), 'master_price');
  assert.equal(validateLotSellingPriceMode('per_lot_price'), 'per_lot_price');
  assert.equal(validateLotSellingPriceMode('latest_lot_price'), 'latest_lot_price');
  assert.equal(validateLotSellingPriceMode('invalid_mode'), null);
  assert.equal(normalizeLotSellingPriceMode(undefined), 'latest_lot_price');

  // Master-price sync rule on new purchase
  assert.equal(shouldSyncMasterSellingPriceOnPurchase('master_price', 68000, 85000), false);
  assert.equal(shouldSyncMasterSellingPriceOnPurchase('master_price', 0, 85000), true);
  assert.equal(shouldSyncMasterSellingPriceOnPurchase('per_lot_price', 68000, 85000), false);
  assert.equal(shouldSyncMasterSellingPriceOnPurchase('latest_lot_price', 68000, 85000), true);
  assert.equal(shouldSyncMasterSellingPriceOnPurchase('latest_lot_price', 85000, 70000), true);
  assert.equal(
    shouldSyncMasterSellingPriceOnPurchase('latest_lot_price', 85000, 70000, { onlyIncrease: true }),
    false,
  );

  // Lots: LOT-101 (2 pcs @ cost 500, sell 600), LOT-102 (10 pcs @ cost 600, sell 720), LOT-103 (10 pcs @ cost 700, sell 850)
  const lots = [
    {
      origin: 'v2',
      sequence: 101,
      productId: 'PRD-000001',
      purchasedOn: '2026-11-01',
      receivedMicro: 10_000_000,
      qtyMicro: 2_000_000,
      unitCostPaisa: 50000,
      unitSellPaisa: 60000,
    },
    {
      origin: 'v2',
      sequence: 102,
      productId: 'PRD-000001',
      purchasedOn: '2026-11-10',
      receivedMicro: 10_000_000,
      qtyMicro: 10_000_000,
      unitCostPaisa: 60000,
      unitSellPaisa: 72000,
    },
    {
      origin: 'v2',
      sequence: 103,
      productId: 'PRD-000001',
      purchasedOn: '2026-11-20',
      receivedMicro: 10_000_000,
      qtyMicro: 10_000_000,
      unitCostPaisa: 70000,
      unitSellPaisa: 85000,
    },
  ];

  // Mode 1: Master Product Price (৳680) across 3 pcs -> revenue 2040, FIFO COGS = 2*500 + 1*600 = 1600, profit = 440
  const m1 = resolvePosSalePricing({
    mode: 'master_price',
    masterSellPaisa: 68000,
    lots,
    qtyMicro: 3_000_000,
  });
  assert.equal(m1.effectiveSellPaisa, 68000);
  assert.equal(m1.totalRevenuePaisa, 204000);
  assert.equal(m1.totalCogsPaisa, 160000);
  assert.equal(m1.grossProfitPaisa, 44000);

  // Mode 2: Specific Lot Price (auto-split 2 pcs @ 600 + 1 pc @ 720 = 1920; COGS 1600; profit 320)
  const m2 = resolvePosSalePricing({
    mode: 'per_lot_price',
    masterSellPaisa: 68000,
    lots,
    qtyMicro: 3_000_000,
  });
  assert.equal(m2.lines.length, 2);
  assert.equal(m2.lines[0].lotId, 'LOT-V2-000101');
  assert.equal(m2.lines[0].unitSellPaisa, 60000);
  assert.equal(m2.lines[1].lotId, 'LOT-V2-000102');
  assert.equal(m2.lines[1].unitSellPaisa, 72000);
  assert.equal(m2.totalRevenuePaisa, 192000);
  assert.equal(m2.totalCogsPaisa, 160000);
  assert.equal(m2.grossProfitPaisa, 32000);

  // Mode 2 with manual specific lot pick (pick LOT-103 directly @ 850)
  const m2Pick = resolvePosSalePricing({
    mode: 'per_lot_price',
    masterSellPaisa: 68000,
    lots,
    qtyMicro: 2_000_000,
    preferredLot: { origin: 'v2', sequence: 103 },
  });
  assert.equal(m2Pick.lines.length, 1);
  assert.equal(m2Pick.lines[0].lotId, 'LOT-V2-000103');
  assert.equal(m2Pick.totalRevenuePaisa, 170000);
  assert.equal(m2Pick.totalCogsPaisa, 140000);

  // Mode 3: Latest Lot Market Price -> sells old ৳500-cost LOT-101 at latest ৳850!
  // Revenue = 3 * 850 = 2550, FIFO COGS = 2*500 + 1*600 = 1600, profit = 950 (+350/pc on LOT-101)
  const m3 = resolvePosSalePricing({
    mode: 'latest_lot_price',
    masterSellPaisa: 68000,
    lots,
    qtyMicro: 3_000_000,
  });
  assert.equal(m3.effectiveSellPaisa, 85000);
  assert.equal(m3.totalRevenuePaisa, 255000);
  assert.equal(m3.totalCogsPaisa, 160000);
  assert.equal(m3.grossProfitPaisa, 95000);

  assert.deepEqual(parseLotId(formatLotId('v2', 101)), { origin: 'v2', sequence: 101 });
  assert.deepEqual(parseLotId(formatLotId('v1', 7)), { origin: 'v1', sequence: 7 });
  assert.equal(parseLotId('BAD-1'), null);
});

test('M05-LOT-02 (Real SQLite): Exact LOT-101 (৳550) return pinning even after newer LOT-102 (৳600) has sales, plus Stock History & return reversal', async () => {
  const h = await openFullShopWith0039();
  try {
    h.seedProduct({ productId: 'PRD-000001', name: 'Wall Tile 16x16', unit: 'Pcs', purchasePrice: '550', sellingPrice: '700' });
    const supId = h.seedSupplier({ name: 'Ceramics Depot' });
    const cusId = h.seedCustomer({ name: 'Karim Builders', phone: '01755112233' });
    h.seedOpenCashSession();

    // 1. Purchase LOT 1: 10 pcs @ ৳550 cost (Nov 01)
    const pur1 = await postOwnerFullPurchaseV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'm05-lot-pur-1',
        date: '2026-11-01',
        supplierId: supId,
        items: [{ productId: 'PRD-000001', name: 'Wall Tile 16x16', qty: 10, unitCost: 550, sellingPrice: 700 }],
        paid: 0,
      },
    });
    assert.equal(pur1.status, 'created');
    const lot1Seq = h.sqlite.prepare('SELECT sequence FROM owner_v2_stock_lots WHERE purchase_id=?').get(pur1.purchaseId).sequence;
    const lot1Id = formatLotId('v2', lot1Seq);

    // Record Mode 2 selling price for LOT 1 (৳700)
    const lp1 = await upsertOwnerLotSellingPrice(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      lotId: lot1Id,
      newSellingPrice: '700',
      reason: 'Initial purchase lot price',
    });
    assert.equal(lp1.status, 'updated');

    // 2. Sale A: sell all 10 pcs from LOT 1 (postOwnerFullSaleV2 automatically records owner_v2_sale_lot_draws)
    const saleA = await postOwnerFullSaleV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'm05-lot-sale-a',
        date: '2026-11-05',
        customerId: cusId,
        customerName: 'Karim Builders',
        items: [{ productId: 'PRD-000001', name: 'Wall Tile 16x16', qty: 10, unitPrice: 700 }],
        paid: 7000,
        paymentMethod: 'Cash',
      },
    });
    assert.equal(saleA.status, 'created');
    const drawsA = await readSaleLotDrawsForInvoiceProduct(h.shopDb, saleA.invoiceId, 'PRD-000001');
    assert.equal(drawsA.length, 1);
    assert.equal(drawsA[0].lotSequence, lot1Seq);
    assert.equal(drawsA[0].qtyMicro, 10_000_000);
    assert.equal(h.sqlite.prepare('SELECT qty_micro FROM owner_v2_stock_lots WHERE sequence=?').get(lot1Seq).qty_micro, 0);

    // 3. Purchase LOT 2 at higher cost: 10 pcs @ ৳600 cost, sell ৳780 (Nov 10)
    const pur2 = await postOwnerFullPurchaseV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'm05-lot-pur-2',
        date: '2026-11-10',
        supplierId: supId,
        items: [{ productId: 'PRD-000001', name: 'Wall Tile 16x16', qty: 10, unitCost: 600, sellingPrice: 780 }],
        paid: 0,
      },
    });
    assert.equal(pur2.status, 'created');
    const lot2Seq = h.sqlite.prepare('SELECT sequence FROM owner_v2_stock_lots WHERE purchase_id=?').get(pur2.purchaseId).sequence;
    const lot2Id = formatLotId('v2', lot2Seq);
    assert.equal((await upsertOwnerLotSellingPrice(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      lotId: lot2Id,
      newSellingPrice: '780',
    })).status, 'updated');

    // 4. Sale B partially sells LOT 2 (4 pcs sold -> LOT 2 has 6 pcs remaining)
    const saleB = await postOwnerFullSaleV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'm05-lot-sale-b',
        date: '2026-11-12',
        customerId: cusId,
        customerName: 'Karim Builders',
        items: [{ productId: 'PRD-000001', name: 'Wall Tile 16x16', qty: 4, unitPrice: 780 }],
        paid: 3120,
        paymentMethod: 'Cash',
      },
    });
    assert.equal(saleB.status, 'created');
    assert.equal(h.sqlite.prepare('SELECT qty_micro FROM owner_v2_stock_lots WHERE sequence=?').get(lot2Seq).qty_micro, 6_000_000);

    // 5. Customer returns 3 pcs from Sale A via real completeOwnerReturnBatch (auto-pins to LOT 1 @ ৳550!)
    const retA = await completeOwnerReturnBatch(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        invoiceId: saleA.invoiceId,
        customerId: cusId,
        items: [{ productId: 'PRD-000001', qty: 3, unitRefund: 700 }],
        refundMethod: 'Store Credit',
        date: '2026-11-15',
        reason: 'Customer returned 3 pcs from LOT 1',
      },
    });
    assert.equal(retA.status, 'created');
    const batchId = retA.batchId;

    // CRITICAL INVARIANT: LOT 1 MUST be 3 pcs @ ৳550 and LOT 2 MUST stay untouched at 6 pcs @ ৳600!
    const lot1After = h.sqlite.prepare('SELECT qty_micro, unit_cost_paisa FROM owner_v2_stock_lots WHERE sequence=?').get(lot1Seq);
    const lot2After = h.sqlite.prepare('SELECT qty_micro, unit_cost_paisa FROM owner_v2_stock_lots WHERE sequence=?').get(lot2Seq);
    assert.equal(lot1After.qty_micro, 3_000_000);
    assert.equal(lot1After.unit_cost_paisa, 55000);
    assert.equal(lot2After.qty_micro, 6_000_000);
    assert.equal(lot2After.unit_cost_paisa, 60000);

    // Draw record tracks returned_micro = 3 pcs (leaving 7 pcs returnable on Sale A)
    const drawsAfter = await readSaleLotDrawsForInvoiceProduct(h.shopDb, saleA.invoiceId, 'PRD-000001');
    assert.equal(drawsAfter[0].returnedMicro, 3_000_000);

    // 6. Verify next FIFO resale of 5 pcs draws returned LOT 1 (3 @ ৳550) FIRST, then LOT 2 (2 @ ৳600)
    const priceMap = await readLotSellingPriceMap(h.shopDb, 'PRD-000001');
    const activeLotRows = h.sqlite.prepare(`
      SELECT sequence, product_id, purchased_on, received_micro, qty_micro, unit_cost_paisa
      FROM owner_v2_stock_lots WHERE product_id='PRD-000001' AND status='Active' AND qty_micro > 0
    `).all();
    const candidates = activeLotRows.map((r) => ({
      origin: 'v2',
      sequence: r.sequence,
      productId: r.product_id,
      purchasedOn: r.purchased_on,
      receivedMicro: r.received_micro,
      qtyMicro: r.qty_micro,
      unitCostPaisa: r.unit_cost_paisa,
      unitSellPaisa: priceMap.get(`v2:${r.sequence}`) || 0,
    }));
    const nextAlloc = allocateSaleLotDraws(candidates, 5_000_000);
    assert.equal(nextAlloc.draws.length, 2);
    assert.equal(nextAlloc.draws[0].lotId, lot1Id);
    assert.equal(nextAlloc.draws[0].takeMicro, 3_000_000);
    assert.equal(nextAlloc.draws[0].unitCostPaisa, 55000);
    assert.equal(nextAlloc.draws[1].lotId, lot2Id);
    assert.equal(nextAlloc.draws[1].takeMicro, 2_000_000);
    assert.equal(nextAlloc.draws[1].unitCostPaisa, 60000);
    assert.equal(nextAlloc.totalCogsPaisa, 285000); // 3*550 + 2*600 = 2850

    // 7. readOwnerStockHistory (wired live API reader) shows V2 Purchases, V2 Sales, and exact Sales Return with LOT 1 + Cost ৳550
    const liveHist = await readOwnerStockHistory(h.shopDb, { productId: 'PRD-000001' });
    const retEv = liveHist.movements.find((e) => e.type === 'Return' && e.reference === batchId);
    assert.ok(retEv, 'Sales Return must appear in live readOwnerStockHistory');
    assert.equal(retEv.qtyDelta, 3);
    assert.equal(retEv.lotId, lot1Id);
    assert.equal(retEv.unitCost, 550);
    assert.match(retEv.note, /550/);
    assert.equal(liveHist.movements.filter((e) => e.type === 'Purchase').length, 2);
    assert.equal(liveHist.movements.filter((e) => e.type === 'Sale').length, 2);

    // 8. Deleting the Sales Return via real deleteOwnerSalesReturn deducts strictly back from LOT 1 (3 -> 0) while leaving LOT 2 at 6
    const delRet = await deleteOwnerSalesReturn(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      returnId: batchId,
      reason: 'Undo return',
    });
    assert.equal(delRet.status, 'deleted');
    assert.equal(h.sqlite.prepare('SELECT qty_micro FROM owner_v2_stock_lots WHERE sequence=?').get(lot1Seq).qty_micro, 0);
    assert.equal(h.sqlite.prepare('SELECT qty_micro FROM owner_v2_stock_lots WHERE sequence=?').get(lot2Seq).qty_micro, 6_000_000);
    const drawsAfterRev = await readSaleLotDrawsForInvoiceProduct(h.shopDb, saleA.invoiceId, 'PRD-000001');
    assert.equal(drawsAfterRev[0].returnedMicro, 0);

    h.assertIntegrity();
  } finally {
    h.close();
  }
});

test('M05-LOT-03 (Security & Fallback): SQL auth denies wrong token, settings mode reads cleanly, and legacy pre-0039 fallback works', async () => {
  const h = await openFullShopWith0039();
  try {
    h.seedProduct({ productId: 'PRD-000001', name: 'Pipe', unit: 'Pcs', purchasePrice: '100', sellingPrice: '150' });
    const supId = h.seedSupplier({ name: 'Pipe Supplier' });
    h.seedOpenCashSession();

    // Default mode when setting not configured
    assert.equal(await readLotSellingPriceMode(h.shopDb), 'latest_lot_price');

    // Explicit setting persisted in `settings`
    h.sqlite.prepare('INSERT OR REPLACE INTO settings(key, value) VALUES (?, ?)').run(
      LOT_SELLING_PRICE_SETTING_KEY,
      'per_lot_price',
    );
    assert.equal(await readLotSellingPriceMode(h.shopDb), 'per_lot_price');

    const pur = await postOwnerFullPurchaseV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'm05-sec-pur-1',
        date: '2026-11-01',
        supplierId: supId,
        items: [{ productId: 'PRD-000001', name: 'Pipe', qty: 5, unitCost: 100, sellingPrice: 150 }],
        paid: 0,
      },
    });
    assert.equal(pur.status, 'created');
    const lotSeq = h.sqlite.prepare('SELECT sequence FROM owner_v2_stock_lots WHERE purchase_id=?').get(pur.purchaseId).sequence;
    const lotId = formatLotId('v2', lotSeq);

    // postOwnerFullPurchaseV2 automatically persisted initial lot selling price (150 -> 15000 paisa)
    assert.equal(
      h.sqlite.prepare("SELECT unit_sell_paisa FROM owner_v2_stock_lot_pricing WHERE lot_origin='v2' AND lot_sequence=?").get(lotSeq).unit_sell_paisa,
      15000,
    );

    // Wrong token MUST be denied and leave persisted price untouched at 15000 (not 99900!)
    const denied = await upsertOwnerLotSellingPrice(h.scope, {
      token: 'x'.repeat(64),
      ownerSubject: h.ownerSubject,
      lotId,
      newSellingPrice: '999',
    });
    assert.equal(denied.status, 'denied');
    assert.equal(
      h.sqlite.prepare("SELECT unit_sell_paisa FROM owner_v2_stock_lot_pricing WHERE lot_origin='v2' AND lot_sequence=?").get(lotSeq).unit_sell_paisa,
      15000,
    );

    // Legacy fallback planning when invoice has no pre-0039 sale_lot_draws
    const legacyPlan = planExactReturnLotRestorations([], 2_000_000, [
      {
        origin: 'v2',
        sequence: 1,
        productId: 'PRD-000001',
        purchasedOn: '2026-11-01',
        receivedMicro: 5_000_000,
        qtyMicro: 2_000_000,
        unitCostPaisa: 10000,
        unitSellPaisa: 15000,
      },
    ]);
    assert.equal(legacyPlan.length, 1);
    assert.equal(legacyPlan[0].exactPinned, false);
    assert.equal(legacyPlan[0].restoreMicro, 2_000_000);

    // Existing batch return path still succeeds cleanly on legacy invoice
    const sale = await postOwnerFullSaleV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'm05-sec-sale-1',
        date: '2026-11-05',
        items: [{ productId: 'PRD-000001', name: 'Pipe', qty: 2, unitPrice: 150 }],
        paid: 300,
        paymentMethod: 'Cash',
      },
    });
    assert.equal(sale.status, 'created');
    const ret = await completeOwnerReturnBatch(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        invoiceId: sale.invoiceId,
        items: [{ productId: 'PRD-000001', qty: 1, unitRefund: 150 }],
        refundMethod: 'Cash',
        date: '2026-11-06',
      },
    });
    assert.equal(ret.status, 'created');
    const hist = await readV2StockHistoryEvents(h.shopDb, { productId: 'PRD-000001' });
    assert.ok(hist.some((e) => e.type === 'Return' && e.reference === ret.batchId && e.qtyDelta === 1));

    h.assertIntegrity();
  } finally {
    h.close();
  }
});

test('M05-LOT-04 (End-to-End Wired): updateOwnerSettings 3 modes, purchase master-price sync, Mode 2 preferredLot sale, unitSell readers & HTTP /lots/update-price', async () => {
  const h = await openFullShopWith0039();
  try {
    h.seedProduct({ productId: 'PRD-000001', name: 'Ceramic Basin', unit: 'Pcs', purchasePrice: '500', sellingPrice: '650' });
    const supId = h.seedSupplier({ name: 'Ceramics Hub' });
    h.seedOpenCashSession();

    // 1. updateOwnerSettings rejects invalid mode and persists valid modes
    const badMode = await updateOwnerSettings(h.scope, {
      token: h.token,
      payload: { [LOT_SELLING_PRICE_SETTING_KEY]: 'invalid_mode' },
    });
    assert.equal(badMode.status, 'invalid');

    // Mode 1: master_price -> new purchase with sellingPrice=800 MUST NOT overwrite products.selling_price_text (stays 650)
    assert.equal((await updateOwnerSettings(h.scope, {
      token: h.token,
      payload: { [LOT_SELLING_PRICE_SETTING_KEY]: 'master_price' },
    })).status, 'saved');
    assert.equal(await readLotSellingPriceMode(h.shopDb), 'master_price');

    const p1 = await postOwnerFullPurchaseV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'm05-e2e-pur-001',
        date: '2026-11-01',
        supplierId: supId,
        items: [{ productId: 'PRD-000001', name: 'Ceramic Basin', qty: 5, unitCost: 500, sellingPrice: 800 }],
        paid: 0,
      },
    });
    assert.equal(p1.status, 'created');
    assert.equal(h.sqlite.prepare("SELECT selling_price_text FROM products WHERE product_id='PRD-000001'").get().selling_price_text, '650');

    // Mode 2: per_lot_price -> purchase stores its own unitSell=720, does NOT overwrite master 650
    assert.equal((await updateOwnerSettings(h.scope, {
      token: h.token,
      payload: { [LOT_SELLING_PRICE_SETTING_KEY]: 'per_lot_price' },
    })).status, 'saved');
    const p2 = await postOwnerFullPurchaseV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'm05-e2e-pur-002',
        date: '2026-11-10',
        supplierId: supId,
        items: [{ productId: 'PRD-000001', name: 'Ceramic Basin', qty: 5, unitCost: 600, sellingPrice: 720 }],
        paid: 0,
      },
    });
    assert.equal(p2.status, 'created');
    assert.equal(h.sqlite.prepare("SELECT selling_price_text FROM products WHERE product_id='PRD-000001'").get().selling_price_text, '650');

    // readOwnerProductLots & readOwnerAllStockLots expose per-lot unitSell
    const lots = await readOwnerProductLots(h.shopDb, 'PRD-000001');
    assert.equal(lots.length, 2);
    assert.equal(lots[0].unitSell, 800);
    assert.equal(lots[1].unitSell, 720);
    const allLots = await readOwnerAllStockLots(h.shopDb, { productId: 'PRD-000001' });
    assert.equal(allLots.count, 2);
    assert.equal(allLots.lots.find((l) => l.lotId === lots[1].lotId)?.unitSell, 720);

    // HTTP POST /api/owner/products/lots/update-price updates LOT 2 selling price 720 -> 760
    const app = new Hono();
    registerOwnerProductsMasterRoutes(app, {
      protectLogin: async (_c, next) => next(),
      limitBody: async (_c, next) => next(),
      currentOwnerContext: async () => ({
        scope: h.scope,
        token: h.token,
        ownerSubject: h.ownerSubject,
        isStaff: false,
      }),
    });
    const env = {
      OWNER_PRODUCTS_MASTER_ENABLED: 'true',
      OWNER_CLEAN_PRODUCTS_ENABLED: 'true',
      OWNER_WRITE_GRANTS_ENABLED: 'true',
    };
    const updRes = await app.request('https://owner.example.test/api/owner/products/lots/update-price', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ lotId: lots[1].lotId, newSellingPrice: '760.00', reason: 'Market price adjustment' }),
    }, env);
    assert.equal(updRes.status, 200);
    const updJson = await updRes.json();
    assert.equal(updJson.success, true);
    assert.equal(updJson.data.unitSell, 760);

    // Mode 2 preferredLot sale: explicitly pick LOT 2 (cost 600, sell 760) instead of older LOT 1 (cost 500)
    const pickedSale = await postOwnerFullSaleV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'm05-e2e-sale-pick',
        date: '2026-11-12',
        items: [{ productId: 'PRD-000001', name: 'Ceramic Basin', qty: 2, unitPrice: 760, lotId: lots[1].lotId }],
        paid: 1520,
        paymentMethod: 'Cash',
      },
    });
    assert.equal(pickedSale.status, 'created');
    assert.equal(pickedSale.cogs, 1200); // 2 * 600 from LOT 2!
    const lotsAfterPick = await readOwnerProductLots(h.shopDb, 'PRD-000001');
    assert.equal(lotsAfterPick[0].remainingQty, 5); // LOT 1 untouched
    assert.equal(lotsAfterPick[1].remainingQty, 3); // LOT 2 deducted 5 -> 3

    // Mode 3: latest_lot_price -> new purchase with sellingPrice=850 AUTO-UPDATES products.selling_price_text to 850.00!
    assert.equal((await updateOwnerSettings(h.scope, {
      token: h.token,
      payload: { [LOT_SELLING_PRICE_SETTING_KEY]: 'latest_lot_price' },
    })).status, 'saved');
    const p3 = await postOwnerFullPurchaseV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'm05-e2e-pur-003',
        date: '2026-11-20',
        supplierId: supId,
        items: [{ productId: 'PRD-000001', name: 'Ceramic Basin', qty: 5, unitCost: 700, sellingPrice: 850 }],
        paid: 0,
      },
    });
    assert.equal(p3.status, 'created');
    assert.equal(h.sqlite.prepare("SELECT selling_price_text FROM products WHERE product_id='PRD-000001'").get().selling_price_text, '850.00');

    h.assertIntegrity();
  } finally {
    h.close();
  }
});
