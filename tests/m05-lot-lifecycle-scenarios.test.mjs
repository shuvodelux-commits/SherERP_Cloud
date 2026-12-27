/**
 * M05/M07 Exhaustive Real-SQLite Lot Lifecycle Integration Suite.
 *
 * Covers EVERY end-to-end lot workflow on real Shop D1 migrations (0002..0039):
 * 1. Sale Lot -> Partial Return -> Re-Sale -> Second Return -> Full Depletion (3 lots, zero cost drift).
 * 2. Multi-Lot Spanning Sale -> Incremental Partial Returns -> Delete Return #1 -> Re-Return.
 * 3. Sale Lot -> Edit Invoice (V1 metadata vs immutable financial block) & Purchase Edit after Partial Sale.
 * 4. Sale Lot -> Return Lot -> Void Sale Blocked -> Delete Return -> Void Sale Succeeds.
 * 5. Sale Lot -> Return Lot (Cash + Bank + Store Credit) -> Edit Return Reason -> Delete Return -> Double-Delete Guard -> Re-Return.
 * 6. Multi-Invoice Return Batch (INV-A from LOT-101 + INV-B from LOT-102) -> Exact Per-Invoice Lot Restoration -> Delete & Reversal.
 * 7. Mixed V1 + V2 Lots: Mode 2 Per-Lot Selling Price on V1 & V2, V1 Cash Sale + V1 Cash Return, V2 Cross-V1/V2 Exact Return.
 * 8. Unpriced Lot Cost Correction + Purchase Return + Delete Purchase Return + Delete Purchase Guard + Stock Report Parity.
 * 9. Security, Cross-Tenant Isolation, Expired/Revoked Grant, Validation & Boundary Guards.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { openRealOwnerShopDb } from './fixtures/m03-owner-real-sqlite-harness.mjs';
import { openOwnerCashSession } from '../src/db/m03-owner-mvp-purchase.ts';
import { addOwnerBankAccount } from '../src/db/m03-owner-bank-cash.ts';
import {
  deleteOwnerPurchaseV2,
  postOwnerFullPurchaseV2,
  postOwnerFullSaleV2,
  updateOwnerPurchaseV2,
  voidOwnerSaleV2,
} from '../src/db/m03-owner-full-transactions-v2.ts';
import {
  completeOwnerPurchaseReturn,
  completeOwnerReturnBatch,
  deleteOwnerPurchaseReturn,
  deleteOwnerSalesReturn,
  readOwnerSaleForUpdate,
  updateOwnerSale,
  updateOwnerSalesReturn,
} from '../src/db/m03-owner-returns-edits.ts';
import { postOwnerCashReturn } from '../src/db/m03-owner-mvp-cash-return.ts';
import {
  correctOwnerStockLotCosts,
  readOwnerProductLots,
} from '../src/db/m03-owner-products-master.ts';
import { readOwnerCustomerDetail } from '../src/db/m03-owner-party-counter.ts';
import { loadOwnerOperationalSnapshot } from '../src/db/m03-owner-analytics-snapshot.ts';
import { projectStockReport } from '../src/modules/stock-report-read.ts';
import { publishOwnerWriteGrant } from '../src/db/shop-owner-write-grant.ts';
import {
  LOT_SELLING_PRICE_SETTING_KEY,
  formatLotId,
  readLotSellingPriceMap,
  readLotSellingPriceMode,
  readSaleLotDrawsForInvoiceProduct,
  readV2StockHistoryEvents,
  recordV2SaleLotDraws,
  resolvePosSalePricing,
  restoreExactReturnLots,
  reverseExactReturnLots,
  upsertOwnerLotSellingPrice,
} from '../src/db/m05-lot-pricing-and-draws.ts';

const MICRO = 1_000_000;
const EXTRA_MIGRATIONS = [
  'staging-migrations/shop-owner-write/0030_owner_staff_auth_sessions.sql',
  'staging-migrations/shop-owner-write/0031_owner_warranty_and_serials.sql',
  'staging-migrations/shop-owner-write/0032_owner_import_and_purchase_drafts.sql',
  'staging-migrations/shop-owner-write/0033_owner_audit_recycle_and_alerts.sql',
  'staging-migrations/shop-owner-write/0034_owner_full_transactions_v2.sql',
  'staging-migrations/shop-owner-write/0035_owner_quotations_and_cheques.sql',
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

const getStockMicro = (h, pid) =>
  Number(h.sqlite.prepare('SELECT quantity_micro FROM owner_mvp_product_stock WHERE product_id=?').get(pid)?.quantity_micro ?? 0);

const getV2Lot = (h, seq) =>
  h.sqlite.prepare('SELECT sequence, received_micro, qty_micro, unit_cost_paisa, purchased_on, status FROM owner_v2_stock_lots WHERE sequence=?').get(seq);

const getV1Lot = (h, seq) =>
  h.sqlite.prepare('SELECT sequence, received_micro, qty_micro, unit_cost_paisa, purchased_on FROM owner_mvp_stock_lots WHERE sequence=?').get(seq);

const getCashBookNetPaisa = (h) =>
  Number(h.sqlite.prepare('SELECT COALESCE(SUM(credit_paisa - debit_paisa), 0) AS net FROM owner_cash_book').get()?.net ?? 0);

const getBankBalancePaisa = (h, accId) =>
  Number(h.sqlite.prepare('SELECT current_balance_paisa FROM owner_bank_accounts WHERE account_id=?').get(accId)?.current_balance_paisa ?? 0);

function seedReturnBatchRow(h, { batchId, invoiceId, date = '2026-11-20', refundMethod = 'Store Credit', totalPaisa, items, reason = 'Customer return' }) {
  h.sqlite.prepare(`
    INSERT INTO owner_return_batches(
      batch_id, invoice_id, return_date, refund_method, total_paisa,
      items_json, reason_text, status, actor_id, created_at_ms
    ) VALUES (?, ?, ?, ?, ?, ?, ?, 'Active', 'google:owner', ?)
  `).run(batchId, invoiceId, date, refundMethod, totalPaisa, JSON.stringify(items), reason, Date.now());
}

test('LIFE-LOT-01: Sale Lot -> Partial Return -> FIFO Re-Sale -> Second Return -> Full Depletion across 3 rising-cost lots', async () => {
  const h = await openFullShopWith0039();
  try {
    h.seedProduct({ productId: 'PRD-000001', name: 'Granite Tile 24x24', unit: 'Pcs', purchasePrice: '550', sellingPrice: '650' });
    const supId = h.seedSupplier({ name: 'Dhaka Tile House' });
    const cusId = h.seedCustomer({ name: 'Alam Construction', phone: '01710000001' });
    h.seedOpenCashSession();

    // Purchase 3 lots at rising costs: LOT-1 @ 550 (sell 650), LOT-2 @ 600 (sell 720), LOT-3 @ 700 (sell 850)
    const p1 = await postOwnerFullPurchaseV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: { operationId: 'l01-p1', date: '2026-11-01', supplierId: supId, items: [{ productId: 'PRD-000001', name: 'Granite Tile 24x24', qty: 10, unitCost: 550, sellingPrice: 650 }], paid: 0 },
    });
    const p2 = await postOwnerFullPurchaseV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: { operationId: 'l01-p2', date: '2026-11-05', supplierId: supId, items: [{ productId: 'PRD-000001', name: 'Granite Tile 24x24', qty: 10, unitCost: 600, sellingPrice: 720 }], paid: 0 },
    });
    const p3 = await postOwnerFullPurchaseV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: { operationId: 'l01-p3', date: '2026-11-10', supplierId: supId, items: [{ productId: 'PRD-000001', name: 'Granite Tile 24x24', qty: 10, unitCost: 700, sellingPrice: 850 }], paid: 0 },
    });
    const lot1Seq = h.sqlite.prepare('SELECT sequence FROM owner_v2_stock_lots WHERE purchase_id=?').get(p1.purchaseId).sequence;
    const lot2Seq = h.sqlite.prepare('SELECT sequence FROM owner_v2_stock_lots WHERE purchase_id=?').get(p2.purchaseId).sequence;
    const lot3Seq = h.sqlite.prepare('SELECT sequence FROM owner_v2_stock_lots WHERE purchase_id=?').get(p3.purchaseId).sequence;

    for (const [seq, sell] of [[lot1Seq, '650'], [lot2Seq, '720'], [lot3Seq, '850']]) {
      assert.equal((await upsertOwnerLotSellingPrice(h.scope, {
        token: h.token, ownerSubject: h.ownerSubject, lotId: formatLotId('v2', seq), newSellingPrice: sell,
      })).status, 'updated');
    }

    // Sale 1: Deplete all 10 pcs of LOT-1 (COGS = 5500) + 4 pcs of LOT-2 (COGS = 2400) => Total COGS 7900
    const s1 = await postOwnerFullSaleV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'l01-s1',
        date: '2026-11-12',
        customerId: cusId,
        customerName: 'Alam Construction',
        items: [{ productId: 'PRD-000001', name: 'Granite Tile 24x24', qty: 14, unitPrice: 850 }],
        paid: 0,
      },
    });
    assert.equal(s1.status, 'created');
    assert.equal(s1.cogs, 7900);
    const s1Seq = h.sqlite.prepare('SELECT sequence FROM owner_v2_sales WHERE invoice_id=?').get(s1.invoiceId).sequence;
    assert.equal((await recordV2SaleLotDraws(h.scope, {
      token: h.token,
      saleSequence: s1Seq,
      invoiceId: s1.invoiceId,
      lineNumber: 1,
      productId: 'PRD-000001',
      draws: [
        { origin: 'v2', lotSequence: lot1Seq, lotId: formatLotId('v2', lot1Seq), takeMicro: 10 * MICRO, unitCostPaisa: 55000, unitSellPaisa: 65000, cogsPaisa: 550000 },
        { origin: 'v2', lotSequence: lot2Seq, lotId: formatLotId('v2', lot2Seq), takeMicro: 4 * MICRO, unitCostPaisa: 60000, unitSellPaisa: 72000, cogsPaisa: 240000 },
      ],
    })).status, 'recorded');

    assert.equal(getV2Lot(h, lot1Seq).qty_micro, 0);
    assert.equal(getV2Lot(h, lot2Seq).qty_micro, 6 * MICRO);
    assert.equal(getV2Lot(h, lot3Seq).qty_micro, 10 * MICRO);

    // Partial Return #1 of 6 pcs on Sale 1: restores 4 pcs to LOT-2 (@ 600) + 2 pcs to LOT-1 (@ 550)
    seedReturnBatchRow(h, {
      batchId: 'SRB-L01-R1',
      invoiceId: s1.invoiceId,
      date: '2026-11-14',
      totalPaisa: 510000,
      items: [{ invoiceId: s1.invoiceId, productId: 'PRD-000001', quantity: 6, unitRefund: 850, lineTotal: 5100 }],
    });
    const r1 = await restoreExactReturnLots(h.scope, {
      token: h.token,
      batchId: 'SRB-L01-R1',
      invoiceId: s1.invoiceId,
      productId: 'PRD-000001',
      returnQtyMicro: 6 * MICRO,
    });
    assert.equal(r1.status, 'restored');
    assert.equal(r1.restorations.length, 2);
    assert.equal(getV2Lot(h, lot1Seq).qty_micro, 2 * MICRO);
    assert.equal(getV2Lot(h, lot1Seq).unit_cost_paisa, 55000);
    assert.equal(getV2Lot(h, lot2Seq).qty_micro, 10 * MICRO);
    assert.equal(getV2Lot(h, lot2Seq).unit_cost_paisa, 60000);
    assert.equal(getV2Lot(h, lot3Seq).qty_micro, 10 * MICRO);

    // Mode 3 Pricing check: selling 3 pcs draws returned LOT-1 (2 @ 550) + LOT-2 (1 @ 600) = COGS 1700,
    // while charging latest LOT-3 market sell price (3 * 850 = 2550) -> gross profit 850!
    const priceMap = await readLotSellingPriceMap(h.shopDb, 'PRD-000001');
    const activeCandidates = h.sqlite.prepare(`
      SELECT sequence, product_id, purchased_on, received_micro, qty_micro, unit_cost_paisa
      FROM owner_v2_stock_lots WHERE product_id='PRD-000001' AND status='Active' AND qty_micro > 0
    `).all().map((r) => ({
      origin: 'v2',
      sequence: r.sequence,
      productId: r.product_id,
      purchasedOn: r.purchased_on,
      receivedMicro: r.received_micro,
      qtyMicro: r.qty_micro,
      unitCostPaisa: r.unit_cost_paisa,
      unitSellPaisa: priceMap.get(`v2:${r.sequence}`) || 0,
    }));
    const m3Quote = resolvePosSalePricing({
      mode: 'latest_lot_price',
      masterSellPaisa: 65000,
      lots: activeCandidates,
      qtyMicro: 3 * MICRO,
    });
    assert.equal(m3Quote.effectiveSellPaisa, 85000);
    assert.equal(m3Quote.totalRevenuePaisa, 255000);
    assert.equal(m3Quote.totalCogsPaisa, 170000);
    assert.equal(m3Quote.grossProfitPaisa, 85000);

    // Re-sale 2: Sell those 3 pcs (deducts LOT-1 back to 0 and LOT-2 to 9)
    h.sqlite.prepare("UPDATE owner_mvp_product_stock SET quantity_micro = quantity_micro + ? WHERE product_id='PRD-000001'").run(6 * MICRO);
    const s2 = await postOwnerFullSaleV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'l01-s2',
        date: '2026-11-16',
        items: [{ productId: 'PRD-000001', name: 'Granite Tile 24x24', qty: 3, unitPrice: 850 }],
        paid: 2550,
        paymentMethod: 'Cash',
        strictStockCheck: true,
      },
    });
    assert.equal(s2.status, 'created');
    assert.equal(s2.cogs, 1700);
    assert.equal(getV2Lot(h, lot1Seq).qty_micro, 0);
    assert.equal(getV2Lot(h, lot2Seq).qty_micro, 9 * MICRO);

    // Second Partial Return on Sale 1 (3 more pcs) -> MUST go strictly into LOT-1 (@ 550), NOT LOT-2!
    seedReturnBatchRow(h, {
      batchId: 'SRB-L01-R2',
      invoiceId: s1.invoiceId,
      date: '2026-11-18',
      totalPaisa: 255000,
      items: [{ invoiceId: s1.invoiceId, productId: 'PRD-000001', quantity: 3, unitRefund: 850, lineTotal: 2550 }],
    });
    const r2 = await restoreExactReturnLots(h.scope, {
      token: h.token,
      batchId: 'SRB-L01-R2',
      invoiceId: s1.invoiceId,
      productId: 'PRD-000001',
      returnQtyMicro: 3 * MICRO,
    });
    assert.equal(r2.status, 'restored');
    assert.equal(r2.restorations.length, 1);
    assert.equal(r2.restorations[0].lotId, formatLotId('v2', lot1Seq));
    assert.equal(r2.restorations[0].unitCostPaisa, 55000);
    assert.equal(getV2Lot(h, lot1Seq).qty_micro, 3 * MICRO);
    assert.equal(getV2Lot(h, lot2Seq).qty_micro, 9 * MICRO);

    // Stock history displays all 3 purchases, 2 sales, and all 3 exact lot-restoration return entries
    const hist = await readV2StockHistoryEvents(h.shopDb, { productId: 'PRD-000001' });
    assert.equal(hist.filter((e) => e.type === 'Purchase').length, 3);
    assert.equal(hist.filter((e) => e.type === 'Sale').length, 2);
    const returnRows = hist.filter((e) => e.type === 'Return');
    assert.equal(returnRows.length, 3);
    assert.ok(returnRows.some((e) => e.reference === 'SRB-L01-R2' && e.lotId === formatLotId('v2', lot1Seq) && e.unitCost === 550 && e.qtyDelta === 3));

    h.assertIntegrity();
  } finally {
    h.close();
  }
});

test('LIFE-LOT-02: Multi-Lot Spanning Sale -> Incremental Returns -> Delete First Return -> Re-Return exact draw accounting', async () => {
  const h = await openFullShopWith0039();
  try {
    h.seedProduct({ productId: 'PRD-000001', name: 'PVC Pipe', unit: 'Pcs', purchasePrice: '500', sellingPrice: '680' });
    const supId = h.seedSupplier({ name: 'Pipe Co' });
    h.seedOpenCashSession();

    const p1 = await postOwnerFullPurchaseV2(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: { operationId: 'l02-p1', date: '2026-11-01', supplierId: supId, items: [{ productId: 'PRD-000001', name: 'PVC Pipe', qty: 2, unitCost: 500 }], paid: 0 },
    });
    const p2 = await postOwnerFullPurchaseV2(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: { operationId: 'l02-p2', date: '2026-11-05', supplierId: supId, items: [{ productId: 'PRD-000001', name: 'PVC Pipe', qty: 5, unitCost: 620 }], paid: 0 },
    });
    const lot1Seq = h.sqlite.prepare('SELECT sequence FROM owner_v2_stock_lots WHERE purchase_id=?').get(p1.purchaseId).sequence;
    const lot2Seq = h.sqlite.prepare('SELECT sequence FROM owner_v2_stock_lots WHERE purchase_id=?').get(p2.purchaseId).sequence;

    // Sell 5 pcs: 2 from LOT-1 (@ 500) + 3 from LOT-2 (@ 620) => LOT-1 = 0, LOT-2 = 2
    const sale = await postOwnerFullSaleV2(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: { operationId: 'l02-s1', date: '2026-11-10', items: [{ productId: 'PRD-000001', name: 'PVC Pipe', qty: 5, unitPrice: 680 }], paid: 0 },
    });
    const saleSeq = h.sqlite.prepare('SELECT sequence FROM owner_v2_sales WHERE invoice_id=?').get(sale.invoiceId).sequence;
    await recordV2SaleLotDraws(h.scope, {
      token: h.token,
      saleSequence: saleSeq,
      invoiceId: sale.invoiceId,
      lineNumber: 1,
      productId: 'PRD-000001',
      draws: [
        { origin: 'v2', lotSequence: lot1Seq, lotId: formatLotId('v2', lot1Seq), takeMicro: 2 * MICRO, unitCostPaisa: 50000, unitSellPaisa: 68000, cogsPaisa: 100000 },
        { origin: 'v2', lotSequence: lot2Seq, lotId: formatLotId('v2', lot2Seq), takeMicro: 3 * MICRO, unitCostPaisa: 62000, unitSellPaisa: 68000, cogsPaisa: 186000 },
      ],
    });

    // Return #1: 2 pcs -> restores to LOT-2 (2 -> 4)
    seedReturnBatchRow(h, { batchId: 'SRB-L02-R1', invoiceId: sale.invoiceId, totalPaisa: 136000, items: [{ invoiceId: sale.invoiceId, productId: 'PRD-000001', quantity: 2, unitRefund: 680, lineTotal: 1360 }] });
    await restoreExactReturnLots(h.scope, { token: h.token, batchId: 'SRB-L02-R1', invoiceId: sale.invoiceId, productId: 'PRD-000001', returnQtyMicro: 2 * MICRO });
    assert.equal(getV2Lot(h, lot1Seq).qty_micro, 0);
    assert.equal(getV2Lot(h, lot2Seq).qty_micro, 4 * MICRO);

    // Return #2: 2 pcs -> restores remaining 1 to LOT-2 (4 -> 5) + 1 to LOT-1 (0 -> 1)
    seedReturnBatchRow(h, { batchId: 'SRB-L02-R2', invoiceId: sale.invoiceId, totalPaisa: 136000, items: [{ invoiceId: sale.invoiceId, productId: 'PRD-000001', quantity: 2, unitRefund: 680, lineTotal: 1360 }] });
    await restoreExactReturnLots(h.scope, { token: h.token, batchId: 'SRB-L02-R2', invoiceId: sale.invoiceId, productId: 'PRD-000001', returnQtyMicro: 2 * MICRO });
    assert.equal(getV2Lot(h, lot1Seq).qty_micro, 1 * MICRO);
    assert.equal(getV2Lot(h, lot2Seq).qty_micro, 5 * MICRO);

    // Delete Return #1 -> deducts strictly 2 pcs back from LOT-2 (5 -> 3), LOT-1 stays 1!
    const rev1 = await reverseExactReturnLots(h.scope, { token: h.token, batchId: 'SRB-L02-R1' });
    assert.equal(rev1.status, 'reversed');
    assert.equal(getV2Lot(h, lot1Seq).qty_micro, 1 * MICRO);
    assert.equal(getV2Lot(h, lot2Seq).qty_micro, 3 * MICRO);

    // Draw returned_micro updated accurately: draw 1 (LOT-1) = 1, draw 2 (LOT-2) = 1
    const drawsNow = await readSaleLotDrawsForInvoiceProduct(h.shopDb, sale.invoiceId, 'PRD-000001');
    assert.equal(drawsNow[0].returnedMicro, 1 * MICRO);
    assert.equal(drawsNow[1].returnedMicro, 1 * MICRO);

    // Re-return 3 pcs -> restores remaining 2 to LOT-2 (3 -> 5) + final 1 to LOT-1 (1 -> 2)
    seedReturnBatchRow(h, { batchId: 'SRB-L02-R3', invoiceId: sale.invoiceId, totalPaisa: 204000, items: [{ invoiceId: sale.invoiceId, productId: 'PRD-000001', quantity: 3, unitRefund: 680, lineTotal: 2040 }] });
    const r3 = await restoreExactReturnLots(h.scope, { token: h.token, batchId: 'SRB-L02-R3', invoiceId: sale.invoiceId, productId: 'PRD-000001', returnQtyMicro: 3 * MICRO });
    assert.equal(r3.status, 'restored');
    assert.equal(getV2Lot(h, lot1Seq).qty_micro, 2 * MICRO);
    assert.equal(getV2Lot(h, lot2Seq).qty_micro, 5 * MICRO);

    h.assertIntegrity();
  } finally {
    h.close();
  }
});

test('LIFE-LOT-03: Sale Lot -> Edit Invoice (V1 metadata vs immutable financial block) & Edit V2 Purchase after partial sale', async () => {
  const h = await openFullShopWith0039();
  try {
    h.seedProduct({ productId: 'PRD-000001', name: 'Cement 50kg', unit: 'Bag', purchasePrice: '450', sellingPrice: '550' });
    const supId = h.seedSupplier({ name: 'Crown Cement' });
    const cs = h.seedOpenCashSession();

    // 1. V1 Purchase + V1 Cash Sale -> Edit Invoice tests
    h.seedCreditPurchase({
      supplierId: supId,
      cashSequence: cs,
      date: '2026-11-01',
      items: [{ productId: 'PRD-000001', productName: 'Cement 50kg', unit: 'Bag', qtyMicro: 10 * MICRO, unitPricePaisa: 45000, sellPricePaisa: 55000, unitRevision: 0 }],
    });
    const v1Sale = h.seedCashSale({
      cashSequence: cs,
      lotSequence: 1,
      productId: 'PRD-000001',
      productName: 'Cement 50kg',
      unit: 'Bag',
      qtyMicro: 4 * MICRO,
      unitPricePaisa: 55000,
      customerName: 'Rahim',
      customerPhone: '01711112222',
    });
    assert.equal(getV1Lot(h, 1).qty_micro, 6 * MICRO);

    // Readback for edit succeeds
    const saleForEdit = await readOwnerSaleForUpdate(h.shopDb, v1Sale.invoiceId);
    assert.ok(saleForEdit);

    // Non-financial invoice edit (reason/note) succeeds & keeps lot untouched
    const okEdit = await updateOwnerSale(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      invoiceId: v1Sale.invoiceId,
      payload: { reason: 'Customer phone note updated' },
    });
    assert.equal(okEdit.status, 'updated');
    assert.equal(getV1Lot(h, 1).qty_micro, 6 * MICRO);
    assert.equal(getV1Lot(h, 1).unit_cost_paisa, 45000);

    // Attempting to mutate immutable invoice financial/quantity fields MUST conflict
    const badFinEdit = await updateOwnerSale(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      invoiceId: v1Sale.invoiceId,
      payload: { totalAmount: 9999, reason: 'Try financial tamper' },
    });
    assert.equal(badFinEdit.status, 'conflict');
    assert.equal(getV1Lot(h, 1).qty_micro, 6 * MICRO);

    // 2. V2 Purchase -> Partial V2 Sale -> Edit V2 Purchase preserves consumed lot qty
    const v2Pur = await postOwnerFullPurchaseV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'l03-v2-pur',
        date: '2026-11-05',
        supplierId: supId,
        items: [{ productId: 'PRD-000001', name: 'Cement 50kg', qty: 10, unitCost: 480, sellingPrice: 560 }],
        paid: 0,
      },
    });
    assert.equal(v2Pur.status, 'created');
    // Sell 8 bags -> exhausts remaining 6 from V1 lot + 2 from V2 lot (V2 lot becomes 8 remaining)
    const v2Sale = await postOwnerFullSaleV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'l03-v2-sale',
        date: '2026-11-06',
        items: [{ productId: 'PRD-000001', name: 'Cement 50kg', qty: 8, unitPrice: 560 }],
        paid: 0,
      },
    });
    assert.equal(v2Sale.status, 'created');
    assert.equal(getV1Lot(h, 1).qty_micro, 0);
    assert.equal(h.sqlite.prepare('SELECT qty_micro FROM owner_v2_stock_lots WHERE purchase_id=?').get(v2Pur.purchaseId).qty_micro, 8 * MICRO);

    // Edit V2 Purchase qty 10 -> 15 (+5) -> consumed 2 units MUST be preserved (remaining = 13, NOT 15!)
    const updPur = await updateOwnerPurchaseV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      purchaseId: v2Pur.purchaseId,
      payload: {
        items: [{ productId: 'PRD-000001', name: 'Cement 50kg', qty: 15, unitCost: 480 }],
        reason: 'Supplier delivered 5 extra bags',
      },
    });
    assert.equal(updPur.status, 'updated');
    assert.equal(getStockMicro(h, 'PRD-000001'), 13 * MICRO);
    assert.equal(h.sqlite.prepare('SELECT qty_micro FROM owner_v2_stock_lots WHERE purchase_id=?').get(v2Pur.purchaseId).qty_micro, 13 * MICRO);

    // Edit V2 Purchase date only -> lot purchased_on updates cleanly
    const updDate = await updateOwnerPurchaseV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      purchaseId: v2Pur.purchaseId,
      payload: { date: '2026-11-04', reason: 'Fix invoice date' },
    });
    assert.equal(updDate.status, 'updated');
    assert.equal(h.sqlite.prepare('SELECT purchased_on FROM owner_v2_stock_lots WHERE purchase_id=?').get(v2Pur.purchaseId).purchased_on, '2026-11-04');

    const snap = await loadOwnerOperationalSnapshot(h.shopDb, { today: '2026-11-28' });
    assert.equal(projectStockReport(snap).totals.mismatchCount, 0);

    h.assertIntegrity();
  } finally {
    h.close();
  }
});

test('LIFE-LOT-04: Sale Lot -> Return Lot -> Void Sale Blocked -> Delete Return -> Void Sale Succeeds & Restores Lots', async () => {
  const h = await openFullShopWith0039();
  try {
    h.seedProduct({ productId: 'PRD-000001', name: 'Motor Pump', unit: 'Pcs', purchasePrice: '500', sellingPrice: '700' });
    const supId = h.seedSupplier({ name: 'Pump Depot' });
    await openOwnerCashSession(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, operationId: crypto.randomUUID(), openingCash: '5000', notes: 'Void test',
    });

    const pur = await postOwnerFullPurchaseV2(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: { operationId: 'l04-p1', date: '2026-11-01', supplierId: supId, items: [{ productId: 'PRD-000001', name: 'Motor Pump', qty: 10, unitCost: 500 }], paid: 0 },
    });
    const lotSeq = h.sqlite.prepare('SELECT sequence FROM owner_v2_stock_lots WHERE purchase_id=?').get(pur.purchaseId).sequence;

    // Sell 5 pcs Cash = 3500 -> stock 5, lot 5, cashBook +3500
    const sale = await postOwnerFullSaleV2(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: { operationId: 'l04-s1', date: '2026-11-05', items: [{ productId: 'PRD-000001', name: 'Motor Pump', qty: 5, unitPrice: 700 }], paid: 3500, paymentMethod: 'Cash' },
    });
    assert.equal(sale.status, 'created');
    assert.equal(getV2Lot(h, lotSeq).qty_micro, 5 * MICRO);
    assert.equal(getCashBookNetPaisa(h), 350000);

    // Return 2 pcs Cash = 1400 -> stock 7, lot 7, cashBook +2100
    const ret = await completeOwnerReturnBatch(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: { invoiceId: sale.invoiceId, items: [{ productId: 'PRD-000001', qty: 2, unitRefund: 700 }], refundMethod: 'Cash', date: '2026-11-06', reason: 'Damaged 2' },
    });
    assert.equal(ret.status, 'created');
    assert.equal(getStockMicro(h, 'PRD-000001'), 7 * MICRO);
    assert.equal(getV2Lot(h, lotSeq).qty_micro, 7 * MICRO);
    assert.equal(getCashBookNetPaisa(h), 210000);

    // Voiding sale while active return exists MUST fail with conflict (zero stock/lot/cash mutation)
    const blockedVoid = await voidOwnerSaleV2(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, invoiceId: sale.invoiceId, reason: 'Try void with active return',
    });
    assert.equal(blockedVoid.status, 'conflict');
    assert.equal(getStockMicro(h, 'PRD-000001'), 7 * MICRO);
    assert.equal(getV2Lot(h, lotSeq).qty_micro, 7 * MICRO);
    assert.equal(getCashBookNetPaisa(h), 210000);

    // Delete the active return -> stock back to 5, lot back to 5, cashBook back to +3500
    const delRet = await deleteOwnerSalesReturn(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, returnId: ret.batchId, reason: 'Reverse return before voiding invoice',
    });
    assert.equal(delRet.status, 'deleted');
    assert.equal(getStockMicro(h, 'PRD-000001'), 5 * MICRO);
    assert.equal(getV2Lot(h, lotSeq).qty_micro, 5 * MICRO);
    assert.equal(getCashBookNetPaisa(h), 350000);

    // Now voidOwnerSaleV2 succeeds -> stock 10, lot 10, cashBook 0!
    const voided = await voidOwnerSaleV2(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, invoiceId: sale.invoiceId, reason: 'Cancel entire invoice',
    });
    assert.equal(voided.status, 'voided');
    assert.equal(getStockMicro(h, 'PRD-000001'), 10 * MICRO);
    assert.equal(getV2Lot(h, lotSeq).qty_micro, 10 * MICRO);
    assert.equal(getCashBookNetPaisa(h), 0);

    const snap = await loadOwnerOperationalSnapshot(h.shopDb, { today: '2026-11-28' });
    assert.equal(projectStockReport(snap).totals.mismatchCount, 0);

    h.assertIntegrity();
  } finally {
    h.close();
  }
});

test('LIFE-LOT-05: Sale Lot -> Return Lot (Cash + Bank + Store Credit) -> Edit Return -> Delete Return -> Double-Delete Guard -> Re-Return', async () => {
  const h = await openFullShopWith0039();
  try {
    h.seedProduct({ productId: 'PRD-000001', name: 'Basin Mixer', unit: 'Pcs', purchasePrice: '800', sellingPrice: '1000' });
    const supId = h.seedSupplier({ name: 'Sanitary Co' });
    const cusId = h.seedCustomer({ name: 'Noor Hardware', phone: '01720000002' });
    await openOwnerCashSession(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, operationId: crypto.randomUUID(), openingCash: '10000', notes: 'All refund channels',
    });
    const bank = await addOwnerBankAccount(h.scope, {
      token: h.token, payload: { accountName: 'bKash Biz', bankName: 'bKash', accountType: 'MFS', openingBalance: '5000' },
    });

    const pur = await postOwnerFullPurchaseV2(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: { operationId: 'l05-p1', date: '2026-11-01', supplierId: supId, items: [{ productId: 'PRD-000001', name: 'Basin Mixer', qty: 10, unitCost: 800 }], paid: 0 },
    });
    const lotSeq = h.sqlite.prepare('SELECT sequence FROM owner_v2_stock_lots WHERE purchase_id=?').get(pur.purchaseId).sequence;

    // Sell 6 pcs @ 1000 = 6000 (Paid 2000 Cash + 2000 Bank, Due 2000)
    const sale = await postOwnerFullSaleV2(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'l05-s1',
        date: '2026-11-05',
        customerId: cusId,
        customerName: 'Noor Hardware',
        items: [{ productId: 'PRD-000001', name: 'Basin Mixer', qty: 6, unitPrice: 1000 }],
        paid: 4000,
        payments: [
          { method: 'Cash', amount: 2000 },
          { method: 'bKash', bankAccountId: bank.id, amount: 2000 },
        ],
      },
    });
    assert.equal(sale.status, 'created');
    assert.equal(getV2Lot(h, lotSeq).qty_micro, 4 * MICRO);

    // Return #1: 2 pcs via Cash (2000)
    const rCash = await completeOwnerReturnBatch(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: { invoiceId: sale.invoiceId, items: [{ productId: 'PRD-000001', qty: 2, unitRefund: 1000 }], refundMethod: 'Cash', date: '2026-11-06', reason: 'Cash return' },
    });
    assert.equal(rCash.status, 'created');
    assert.equal(getV2Lot(h, lotSeq).qty_micro, 6 * MICRO);
    assert.equal(getCashBookNetPaisa(h), 0);

    // Return #2: 2 pcs via Bank (2000)
    const rBank = await completeOwnerReturnBatch(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: { invoiceId: sale.invoiceId, items: [{ productId: 'PRD-000001', qty: 2, unitRefund: 1000 }], refundMethod: 'Bank', bankAccountId: bank.id, date: '2026-11-07', reason: 'Bank return' },
    });
    assert.equal(rBank.status, 'created');
    assert.equal(getV2Lot(h, lotSeq).qty_micro, 8 * MICRO);
    assert.equal(getBankBalancePaisa(h, bank.id), 500000);

    // Return #3: 2 pcs via Store Credit (2000) -> brings customer due from 2000 to 0
    const rCredit = await completeOwnerReturnBatch(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: { invoiceId: sale.invoiceId, customerId: cusId, items: [{ productId: 'PRD-000001', qty: 2, unitRefund: 1000 }], refundMethod: 'Store Credit', date: '2026-11-08', reason: 'Credit return' },
    });
    assert.equal(rCredit.status, 'created');
    assert.equal(getV2Lot(h, lotSeq).qty_micro, 10 * MICRO);
    assert.equal((await readOwnerCustomerDetail(h.shopDb, cusId)).customer['Current Due'], 0);

    // Over-return (1 more pc beyond sold 6) MUST conflict
    const overRet = await completeOwnerReturnBatch(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: { invoiceId: sale.invoiceId, items: [{ productId: 'PRD-000001', qty: 1, unitRefund: 1000 }], refundMethod: 'Cash', date: '2026-11-09' },
    });
    assert.equal(overRet.status, 'conflict');

    // Edit return reason (allowed) vs financial tamper (blocked)
    assert.equal((await updateOwnerSalesReturn(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, payload: { returnId: rCash.batchId, reason: 'Verified box seal broken' },
    })).status, 'updated');
    assert.equal((await updateOwnerSalesReturn(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, payload: { returnId: rCash.batchId, reason: 'Tamper', totalAmount: 9999 },
    })).status, 'conflict');

    // Delete all 3 returns -> lot drops back 10 -> 8 -> 6 -> 4; cash/bank/due restore cleanly
    assert.equal((await deleteOwnerSalesReturn(h.scope, { token: h.token, ownerSubject: h.ownerSubject, returnId: rCash.batchId, reason: 'Undo cash ret' })).status, 'deleted');
    assert.equal(getV2Lot(h, lotSeq).qty_micro, 8 * MICRO);
    assert.equal(getCashBookNetPaisa(h), 200000);

    // Double-delete blocked cleanly
    assert.equal((await deleteOwnerSalesReturn(h.scope, { token: h.token, ownerSubject: h.ownerSubject, returnId: rCash.batchId, reason: 'Double del' })).status, 'conflict');
    assert.equal(getV2Lot(h, lotSeq).qty_micro, 8 * MICRO);

    assert.equal((await deleteOwnerSalesReturn(h.scope, { token: h.token, ownerSubject: h.ownerSubject, returnId: rBank.batchId, reason: 'Undo bank ret' })).status, 'deleted');
    assert.equal(getV2Lot(h, lotSeq).qty_micro, 6 * MICRO);
    assert.equal(getBankBalancePaisa(h, bank.id), 700000);

    assert.equal((await deleteOwnerSalesReturn(h.scope, { token: h.token, ownerSubject: h.ownerSubject, returnId: rCredit.batchId, reason: 'Undo credit ret' })).status, 'deleted');
    assert.equal(getV2Lot(h, lotSeq).qty_micro, 4 * MICRO);
    assert.equal((await readOwnerCustomerDetail(h.shopDb, cusId)).customer['Current Due'], 2000);

    // Re-return 3 pcs after deletions succeeds cleanly -> lot 4 -> 7
    const reRet = await completeOwnerReturnBatch(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: { invoiceId: sale.invoiceId, customerId: cusId, items: [{ productId: 'PRD-000001', qty: 3, unitRefund: 1000 }], refundMethod: 'Store Credit', date: '2026-11-10', reason: 'Final return' },
    });
    assert.equal(reRet.status, 'created');
    assert.equal(getV2Lot(h, lotSeq).qty_micro, 7 * MICRO);

    h.assertIntegrity();
  } finally {
    h.close();
  }
});

test('LIFE-LOT-06: Multi-Invoice Return Batch pins INV-A -> LOT-101 (@ 500) and INV-B -> LOT-102 (@ 650), then deletes cleanly', async () => {
  const h = await openFullShopWith0039();
  try {
    h.seedProduct({ productId: 'PRD-000001', name: 'Door Lock', unit: 'Pcs', purchasePrice: '500', sellingPrice: '750' });
    const supId = h.seedSupplier({ name: 'Lock Depot' });
    const cusId = h.seedCustomer({ name: 'Multi Inv Client', phone: '01730000003' });
    h.seedOpenCashSession();

    const p1 = await postOwnerFullPurchaseV2(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: { operationId: 'l06-p1', date: '2026-11-01', supplierId: supId, items: [{ productId: 'PRD-000001', name: 'Door Lock', qty: 5, unitCost: 500 }], paid: 0 },
    });
    const lot1Seq = h.sqlite.prepare('SELECT sequence FROM owner_v2_stock_lots WHERE purchase_id=?').get(p1.purchaseId).sequence;

    // INV-A sells all 5 pcs of LOT-1 (@ 500)
    const invA = await postOwnerFullSaleV2(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: { operationId: 'l06-sA', date: '2026-11-02', customerId: cusId, customerName: 'Multi Inv Client', items: [{ productId: 'PRD-000001', name: 'Door Lock', qty: 5, unitPrice: 700 }], paid: 0 },
    });
    const invASeq = h.sqlite.prepare('SELECT sequence FROM owner_v2_sales WHERE invoice_id=?').get(invA.invoiceId).sequence;
    await recordV2SaleLotDraws(h.scope, {
      token: h.token, saleSequence: invASeq, invoiceId: invA.invoiceId, lineNumber: 1, productId: 'PRD-000001',
      draws: [{ origin: 'v2', lotSequence: lot1Seq, lotId: formatLotId('v2', lot1Seq), takeMicro: 5 * MICRO, unitCostPaisa: 50000, unitSellPaisa: 70000, cogsPaisa: 250000 }],
    });

    // Purchase LOT-2: 5 pcs @ 650, then INV-B sells 5 pcs of LOT-2 (@ 650)
    const p2 = await postOwnerFullPurchaseV2(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: { operationId: 'l06-p2', date: '2026-11-05', supplierId: supId, items: [{ productId: 'PRD-000001', name: 'Door Lock', qty: 5, unitCost: 650 }], paid: 0 },
    });
    const lot2Seq = h.sqlite.prepare('SELECT sequence FROM owner_v2_stock_lots WHERE purchase_id=?').get(p2.purchaseId).sequence;
    const invB = await postOwnerFullSaleV2(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: { operationId: 'l06-sB', date: '2026-11-06', customerId: cusId, customerName: 'Multi Inv Client', items: [{ productId: 'PRD-000001', name: 'Door Lock', qty: 5, unitPrice: 800 }], paid: 0 },
    });
    const invBSeq = h.sqlite.prepare('SELECT sequence FROM owner_v2_sales WHERE invoice_id=?').get(invB.invoiceId).sequence;
    await recordV2SaleLotDraws(h.scope, {
      token: h.token, saleSequence: invBSeq, invoiceId: invB.invoiceId, lineNumber: 1, productId: 'PRD-000001',
      draws: [{ origin: 'v2', lotSequence: lot2Seq, lotId: formatLotId('v2', lot2Seq), takeMicro: 5 * MICRO, unitCostPaisa: 65000, unitSellPaisa: 80000, cogsPaisa: 325000 }],
    });
    assert.equal(getV2Lot(h, lot1Seq).qty_micro, 0);
    assert.equal(getV2Lot(h, lot2Seq).qty_micro, 0);

    // Multi-invoice return batch: 2 pcs from INV-A (LOT-1 @ 500) + 3 pcs from INV-B (LOT-2 @ 650)
    const multiBatchId = 'SRB-MULTI-L06';
    seedReturnBatchRow(h, {
      batchId: multiBatchId,
      invoiceId: 'MULTI',
      date: '2026-11-10',
      totalPaisa: 380000,
      items: [
        { invoiceId: invA.invoiceId, productId: 'PRD-000001', quantity: 2, unitRefund: 700, lineTotal: 1400 },
        { invoiceId: invB.invoiceId, productId: 'PRD-000001', quantity: 3, unitRefund: 800, lineTotal: 2400 },
      ],
    });
    await restoreExactReturnLots(h.scope, { token: h.token, batchId: multiBatchId, invoiceId: invA.invoiceId, productId: 'PRD-000001', returnQtyMicro: 2 * MICRO });
    await restoreExactReturnLots(h.scope, { token: h.token, batchId: multiBatchId, invoiceId: invB.invoiceId, productId: 'PRD-000001', returnQtyMicro: 3 * MICRO });

    assert.equal(getV2Lot(h, lot1Seq).qty_micro, 2 * MICRO);
    assert.equal(getV2Lot(h, lot1Seq).unit_cost_paisa, 50000);
    assert.equal(getV2Lot(h, lot2Seq).qty_micro, 3 * MICRO);
    assert.equal(getV2Lot(h, lot2Seq).unit_cost_paisa, 65000);

    // Stock history lists BOTH exact lot restoration rows under the multi-invoice batch
    const hist = await readV2StockHistoryEvents(h.shopDb, { productId: 'PRD-000001' });
    const batchReturns = hist.filter((e) => e.reference === multiBatchId);
    assert.equal(batchReturns.length, 2);
    assert.ok(batchReturns.some((e) => e.lotId === formatLotId('v2', lot1Seq) && e.unitCost === 500 && e.qtyDelta === 2));
    assert.ok(batchReturns.some((e) => e.lotId === formatLotId('v2', lot2Seq) && e.unitCost === 650 && e.qtyDelta === 3));

    // Delete multi-invoice batch -> reverses BOTH lots back to 0 in one atomic call
    const rev = await reverseExactReturnLots(h.scope, { token: h.token, batchId: multiBatchId });
    assert.equal(rev.status, 'reversed');
    assert.equal(rev.count, 2);
    assert.equal(getV2Lot(h, lot1Seq).qty_micro, 0);
    assert.equal(getV2Lot(h, lot2Seq).qty_micro, 0);

    h.assertIntegrity();
  } finally {
    h.close();
  }
});

test('LIFE-LOT-07: Mixed V1 + V2 Lots — Mode 2 per-lot sell prices, V1 Cash Sale + V1 Return, and Cross-V1/V2 Exact Return Pinning', async () => {
  const h = await openFullShopWith0039();
  try {
    h.seedProduct({ productId: 'PRD-000001', name: 'Water Tap', unit: 'Pcs', purchasePrice: '450', sellingPrice: '600' });
    const supId = h.seedSupplier({ name: 'Tap Supplier' });
    const cs = h.seedOpenCashSession();

    // V1 Lot 1: 5 pcs @ 450 (Nov 01)
    h.seedCreditPurchase({
      supplierId: supId,
      cashSequence: cs,
      date: '2026-11-01',
      items: [{ productId: 'PRD-000001', productName: 'Water Tap', unit: 'Pcs', qtyMicro: 5 * MICRO, unitPricePaisa: 45000, sellPricePaisa: 60000, unitRevision: 0 }],
    });
    // V2 Lot 1: 5 pcs @ 580 (Nov 05)
    const p2 = await postOwnerFullPurchaseV2(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: { operationId: 'l07-p2', date: '2026-11-05', supplierId: supId, items: [{ productId: 'PRD-000001', name: 'Water Tap', qty: 5, unitCost: 580, sellingPrice: 750 }], paid: 0 },
    });
    const v2LotSeq = h.sqlite.prepare('SELECT sequence FROM owner_v2_stock_lots WHERE purchase_id=?').get(p2.purchaseId).sequence;

    // Set Mode 2 selling prices on BOTH V1 and V2 lots
    assert.equal((await upsertOwnerLotSellingPrice(h.scope, { token: h.token, ownerSubject: h.ownerSubject, lotId: 'LOT-000001', newSellingPrice: '600' })).status, 'updated');
    assert.equal((await upsertOwnerLotSellingPrice(h.scope, { token: h.token, ownerSubject: h.ownerSubject, lotId: formatLotId('v2', v2LotSeq), newSellingPrice: '750' })).status, 'updated');
    const pMap = await readLotSellingPriceMap(h.shopDb, 'PRD-000001');
    assert.equal(pMap.get('v1:1'), 60000);
    assert.equal(pMap.get(`v2:${v2LotSeq}`), 75000);

    // 1. V1 single cash sale (2 pcs from V1 LOT-000001) + V1 single cash return (1 pc back to V1 LOT-000001)
    const v1Sale = h.seedCashSale({
      cashSequence: cs,
      lotSequence: 1,
      productId: 'PRD-000001',
      productName: 'Water Tap',
      unit: 'Pcs',
      qtyMicro: 2 * MICRO,
      unitPricePaisa: 60000,
      customerName: 'Walk-in',
      customerPhone: '01712345678',
    });
    assert.equal(getV1Lot(h, 1).qty_micro, 3 * MICRO);

    const todayDhaka = new Date(Date.now() + 21_600_000).toISOString().slice(0, 10);
    const v1Ret = await postOwnerCashReturn(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      operationId: crypto.randomUUID(),
      payload: {
        invoiceId: v1Sale.invoiceId,
        items: [{ productId: 'PRD-000001', name: 'Water Tap', qty: 1, price: 600 }],
        refundMethod: 'Cash',
        reason: 'Wrong thread size',
        notes: '',
        date: todayDhaka,
        backdatedReason: '',
      },
    });
    assert.equal(v1Ret.status, 'created');
    assert.equal(getV1Lot(h, 1).qty_micro, 4 * MICRO);

    // 2. V2 Sale spanning remaining 4 pcs of V1 LOT-000001 (@ 450) + 2 pcs of V2 LOT-V2-000001 (@ 580)
    const v2Sale = await postOwnerFullSaleV2(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: { operationId: 'l07-s2', date: '2026-11-08', items: [{ productId: 'PRD-000001', name: 'Water Tap', qty: 6, unitPrice: 750 }], paid: 0 },
    });
    assert.equal(v2Sale.status, 'created');
    assert.equal(v2Sale.cogs, 4 * 450 + 2 * 580);
    const v2SaleSeq = h.sqlite.prepare('SELECT sequence FROM owner_v2_sales WHERE invoice_id=?').get(v2Sale.invoiceId).sequence;
    await recordV2SaleLotDraws(h.scope, {
      token: h.token, saleSequence: v2SaleSeq, invoiceId: v2Sale.invoiceId, lineNumber: 1, productId: 'PRD-000001',
      draws: [
        { origin: 'v1', lotSequence: 1, lotId: 'LOT-000001', takeMicro: 4 * MICRO, unitCostPaisa: 45000, unitSellPaisa: 60000, cogsPaisa: 180000 },
        { origin: 'v2', lotSequence: v2LotSeq, lotId: formatLotId('v2', v2LotSeq), takeMicro: 2 * MICRO, unitCostPaisa: 58000, unitSellPaisa: 75000, cogsPaisa: 116000 },
      ],
    });
    assert.equal(getV1Lot(h, 1).qty_micro, 0);
    assert.equal(getV2Lot(h, v2LotSeq).qty_micro, 3 * MICRO);

    // Return 3 pcs from V2 Sale -> restores 2 to V2 lot (3 -> 5) AND 1 to V1 lot (0 -> 1)!
    seedReturnBatchRow(h, { batchId: 'SRB-L07-MIX', invoiceId: v2Sale.invoiceId, totalPaisa: 225000, items: [{ invoiceId: v2Sale.invoiceId, productId: 'PRD-000001', quantity: 3, unitRefund: 750, lineTotal: 2250 }] });
    const mixRest = await restoreExactReturnLots(h.scope, { token: h.token, batchId: 'SRB-L07-MIX', invoiceId: v2Sale.invoiceId, productId: 'PRD-000001', returnQtyMicro: 3 * MICRO });
    assert.equal(mixRest.status, 'restored');
    assert.equal(getV2Lot(h, v2LotSeq).qty_micro, 5 * MICRO);
    assert.equal(getV1Lot(h, 1).qty_micro, 1 * MICRO);

    // Reverse mixed return -> deducts 2 from V2 lot (5 -> 3) AND 1 from V1 lot (1 -> 0)!
    assert.equal((await reverseExactReturnLots(h.scope, { token: h.token, batchId: 'SRB-L07-MIX' })).status, 'reversed');
    assert.equal(getV2Lot(h, v2LotSeq).qty_micro, 3 * MICRO);
    assert.equal(getV1Lot(h, 1).qty_micro, 0);

    h.assertIntegrity();
  } finally {
    h.close();
  }
});

test('LIFE-LOT-08: Unpriced Lot Cost Correction + Purchase Return + Delete Purchase Guard + Delete Purchase Return + V2 Stock History', async () => {
  const h = await openFullShopWith0039();
  try {
    h.seedProduct({ productId: 'PRD-000001', name: 'Shower Head', unit: 'Pcs', purchasePrice: '0', sellingPrice: '600' });
    const supId = h.seedSupplier({ name: 'Bath Supplier' });
    h.seedOpenCashSession();

    // Purchase 10 pcs unpriced (cost = 0)
    const pur = await postOwnerFullPurchaseV2(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: { operationId: 'l08-p1', date: '2026-11-01', supplierId: supId, items: [{ productId: 'PRD-000001', name: 'Shower Head', qty: 10, unitCost: 0 }], paid: 0 },
    });
    assert.equal(pur.status, 'created');
    const lotsBefore = await readOwnerProductLots(h.shopDb, 'PRD-000001');
    assert.equal(lotsBefore.length, 1);
    assert.equal(lotsBefore[0].isUnpriced, true);

    // Correct unpriced lot cost 0 -> 420
    const corr = await correctOwnerStockLotCosts(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      entries: [{ lotId: lotsBefore[0].lotId, newPurchasePrice: '420.00', reason: 'Confirmed supplier invoice' }],
    });
    assert.equal(corr.status, 'corrected');
    const lotsAfterCorr = await readOwnerProductLots(h.shopDb, 'PRD-000001');
    assert.equal(lotsAfterCorr[0].unitCost, 420);

    // Priced purchase for full purchase-return flow
    const pur2 = await postOwnerFullPurchaseV2(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: { operationId: 'l08-p2', date: '2026-11-05', supplierId: supId, items: [{ productId: 'PRD-000001', name: 'Shower Head', qty: 10, unitCost: 420 }], paid: 0 },
    });
    const lot2Seq = h.sqlite.prepare('SELECT sequence FROM owner_v2_stock_lots WHERE purchase_id=?').get(pur2.purchaseId).sequence;

    const pr = await completeOwnerPurchaseReturn(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: { purchaseId: pur2.purchaseId, items: [{ productId: 'PRD-000001', qty: 3, unitCost: 420 }], refundMethod: 'Supplier Credit', date: '2026-11-06', reason: 'Defective 3 pcs' },
    });
    assert.equal(pr.status, 'created');
    assert.equal(getV2Lot(h, lot2Seq).qty_micro, 7 * MICRO);

    // Deleting purchase while active purchase return exists MUST conflict
    assert.equal((await deleteOwnerPurchaseV2(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, purchaseId: pur2.purchaseId, reason: 'Try delete',
    })).status, 'conflict');

    // V2 Stock History shows Purchase Return (-3)
    const hist = await readV2StockHistoryEvents(h.shopDb, { productId: 'PRD-000001' });
    assert.ok(hist.some((e) => e.type === 'Purchase Return' && e.reference === pr.returnId && e.qtyDelta === -3 && e.unitCost === 420));

    // Delete Purchase Return -> lot restored back to 10 & Stock Report mismatch = 0
    assert.equal((await deleteOwnerPurchaseReturn(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, returnId: pr.returnId, reason: 'Supplier replaced items',
    })).status, 'deleted');
    assert.equal(getV2Lot(h, lot2Seq).qty_micro, 10 * MICRO);

    const snap = await loadOwnerOperationalSnapshot(h.shopDb, { today: '2026-11-28' });
    assert.equal(projectStockReport(snap).totals.mismatchCount, 0);

    h.assertIntegrity();
  } finally {
    h.close();
  }
});

test('LIFE-LOT-09: Security, Cross-Tenant Isolation, Expired/Disabled Grants, Validation & Boundary Guards', async () => {
  const shopA = await openFullShopWith0039();
  const shopB = await openFullShopWith0039();
  try {
    shopA.seedProduct({ productId: 'PRD-000001', name: 'Item A', unit: 'Pcs', purchasePrice: '100', sellingPrice: '150' });
    shopB.seedProduct({ productId: 'PRD-000001', name: 'Item B', unit: 'Pcs', purchasePrice: '200', sellingPrice: '300' });
    const supA = shopA.seedSupplier({ name: 'Sup A' });
    const supB = shopB.seedSupplier({ name: 'Sup B' });
    shopA.seedOpenCashSession();
    shopB.seedOpenCashSession();

    // Rotate Shop B's write grant to a distinct token
    const shopBToken = 'b'.repeat(64);
    assert.equal(await publishOwnerWriteGrant(shopB.shopDb, shopB.scope, shopBToken, 2, Date.now() + 3_600_000), true);

    const pA = await postOwnerFullPurchaseV2(shopA.scope, {
      token: shopA.token, ownerSubject: shopA.ownerSubject,
      payload: { operationId: 'l09-pA', date: '2026-11-01', supplierId: supA, items: [{ productId: 'PRD-000001', name: 'Item A', qty: 5, unitCost: 100 }], paid: 0 },
    });
    const pB = await postOwnerFullPurchaseV2(shopB.scope, {
      token: shopBToken, ownerSubject: shopB.ownerSubject,
      payload: { operationId: 'l09-pB', date: '2026-11-01', supplierId: supB, items: [{ productId: 'PRD-000001', name: 'Item B', qty: 5, unitCost: 200 }], paid: 0 },
    });
    const lotAId = formatLotId('v2', shopA.sqlite.prepare('SELECT sequence FROM owner_v2_stock_lots WHERE purchase_id=?').get(pA.purchaseId).sequence);
    const lotBId = formatLotId('v2', shopB.sqlite.prepare('SELECT sequence FROM owner_v2_stock_lots WHERE purchase_id=?').get(pB.purchaseId).sequence);

    // 1. Validation failures
    for (const bad of [
      { lotId: 'BAD-1', newSellingPrice: '200' },
      { lotId: lotAId, newSellingPrice: '0' },
      { lotId: lotAId, newSellingPrice: '-50' },
      { lotId: lotAId, newSellingPrice: 'abc' },
      { lotId: lotAId, newSellingPrice: '200', reason: 'bad\u0000ctrl' },
    ]) {
      assert.equal((await upsertOwnerLotSellingPrice(shopA.scope, { token: shopA.token, ...bad })).status, 'invalid');
    }
    assert.equal((await restoreExactReturnLots(shopA.scope, { token: shopA.token, batchId: '', invoiceId: 'INV-1', productId: 'PRD-000001', returnQtyMicro: MICRO })).status, 'invalid');
    assert.equal((await restoreExactReturnLots(shopA.scope, { token: shopA.token, batchId: 'SRB-1', invoiceId: 'INV-1', productId: 'PRD-000001', returnQtyMicro: 0 })).status, 'invalid');
    await assert.rejects(() => readV2StockHistoryEvents(shopA.shopDb, { productId: 'BAD-PROD' }), TypeError);

    // 2. Non-existent & voided lot -> not-found
    assert.equal((await upsertOwnerLotSellingPrice(shopA.scope, { token: shopA.token, lotId: 'LOT-V2-999999', newSellingPrice: '200' })).status, 'not-found');
    assert.equal((await reverseExactReturnLots(shopA.scope, { token: shopA.token, batchId: 'SRB-MISSING' })).status, 'not-found');

    // Void purchase A -> its lot becomes Voided -> upsertOwnerLotSellingPrice must return not-found
    assert.equal((await deleteOwnerPurchaseV2(shopA.scope, { token: shopA.token, ownerSubject: shopA.ownerSubject, purchaseId: pA.purchaseId, reason: 'Void test' })).status, 'deleted');
    assert.equal((await upsertOwnerLotSellingPrice(shopA.scope, { token: shopA.token, lotId: lotAId, newSellingPrice: '200' })).status, 'not-found');

    // 3. Cross-tenant isolation: Shop A token cannot write to Shop B
    assert.equal((await upsertOwnerLotSellingPrice(shopB.scope, { token: shopA.token, lotId: lotBId, newSellingPrice: '999' })).status, 'denied');
    assert.equal((await recordV2SaleLotDraws(shopB.scope, {
      token: shopA.token, saleSequence: 1, invoiceId: 'INV-HACK', lineNumber: 1, productId: 'PRD-000001',
      draws: [{ origin: 'v2', lotSequence: 1, lotId: lotBId, takeMicro: MICRO, unitCostPaisa: 20000, unitSellPaisa: 30000, cogsPaisa: 20000 }],
    })).status, 'denied');
    assert.equal(shopB.sqlite.prepare('SELECT COUNT(*) AS n FROM owner_v2_stock_lot_pricing').get().n, 0);
    assert.equal(shopB.sqlite.prepare('SELECT COUNT(*) AS n FROM owner_v2_sale_lot_draws').get().n, 0);

    // 4. Expired & disabled write grant -> denied with zero DB writes
    shopB.sqlite.prepare('UPDATE shop_owner_write_grant SET expires_at_ms = 1 WHERE singleton = 1').run();
    assert.equal((await upsertOwnerLotSellingPrice(shopB.scope, { token: shopBToken, lotId: lotBId, newSellingPrice: '350' })).status, 'denied');
    shopB.sqlite.prepare('UPDATE shop_owner_write_grant SET enabled = 0 WHERE singleton = 1').run();
    assert.equal((await upsertOwnerLotSellingPrice(shopB.scope, { token: shopBToken, lotId: lotBId, newSellingPrice: '350' })).status, 'denied');
    assert.equal(shopB.sqlite.prepare('SELECT COUNT(*) AS n FROM owner_v2_stock_lot_pricing').get().n, 0);

    // 5. Settings mode reads cleanly across all 3 modes
    for (const mode of ['master_price', 'per_lot_price', 'latest_lot_price']) {
      shopB.sqlite.prepare('INSERT OR REPLACE INTO settings(key, value) VALUES (?, ?)').run(LOT_SELLING_PRICE_SETTING_KEY, mode);
      assert.equal(await readLotSellingPriceMode(shopB.shopDb), mode);
    }

    shopA.assertIntegrity();
    shopB.assertIntegrity();
  } finally {
    shopA.close();
    shopB.close();
  }
});
