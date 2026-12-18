/**
 * Wave 4B-5 Regression Suite — QA-W4-06: Products Stock Lot Readers & Unpriced Lot
 * Cost Correction V2 Parity (`readOwnerProductLots`, `readOwnerAllStockLots`,
 * `readOwnerUnpricedStockLots`, `correctOwnerStockLotCosts`).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { openRealOwnerShopDb } from '../fixtures/m03-owner-real-sqlite-harness.mjs';
import {
  postOwnerFullPurchaseV2,
  deleteOwnerPurchaseV2,
} from '../../src/db/m03-owner-full-transactions-v2.js';
import {
  readOwnerProductLots,
  readOwnerAllStockLots,
  readOwnerUnpricedStockLots,
  correctOwnerStockLotCosts,
} from '../../src/db/m03-owner-products-master.js';

const EXTRA_MIGRATIONS = [
  'staging-migrations/shop-owner-write/0030_owner_staff_auth_sessions.sql',
  'staging-migrations/shop-owner-write/0033_owner_audit_recycle_and_alerts.sql',
  'staging-migrations/shop-owner-write/0034_owner_full_transactions_v2.sql',
  'staging-migrations/shop-owner-write/0038_owner_v2_stock_lots.sql',
];

async function openFullShop() {
  const h = await openRealOwnerShopDb({ includeExpenseCategories: true });
  for (const file of EXTRA_MIGRATIONS) {
    h.sqlite.exec(readFileSync(file, 'utf8'));
  }
  return h;
}

test('QA-W4-06: readOwnerProductLots, readOwnerAllStockLots, readOwnerUnpricedStockLots & correctOwnerStockLotCosts include active owner_v2_stock_lots and exclude voided lots', async () => {
  const h = await openFullShop();
  try {
    h.seedProduct({ productId: 'PRD-000001', name: 'Tile Box', unit: 'Box', purchasePrice: '600', sellingPrice: '750' });
    h.seedProduct({ productId: 'PRD-000002', name: 'Sanitary Pipe', unit: 'Pcs', purchasePrice: '0', sellingPrice: '200' });
    const supId = h.seedSupplier({ name: 'Tile Supplier' });
    h.seedOpenCashSession();

    // 1. Active priced V2 purchase lot (8 Box @ 600 = 4800)
    const pur1 = await postOwnerFullPurchaseV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'w4b5-06-pur-1',
        date: '2026-11-28',
        supplierId: supId,
        items: [{ productId: 'PRD-000001', name: 'Tile Box', qty: 8, unitCost: 600, sellingPrice: 750 }],
        paid: 0,
      },
    });
    assert.equal(pur1.status, 'created');

    // 2. Active unpriced V2 purchase lot (5 Pcs @ 0)
    const pur2 = await postOwnerFullPurchaseV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'w4b5-06-pur-2',
        date: '2026-11-29',
        supplierId: supId,
        items: [{ productId: 'PRD-000002', name: 'Sanitary Pipe', qty: 5, unitCost: 0 }],
        paid: 0,
      },
    });
    assert.equal(pur2.status, 'created');

    // 3. Voided V2 purchase lot MUST be excluded from all lot readers
    const purVoid = await postOwnerFullPurchaseV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'w4b5-06-pur-void',
        date: '2026-11-29',
        supplierId: supId,
        items: [{ productId: 'PRD-000001', name: 'Tile Box', qty: 2, unitCost: 650 }],
        paid: 0,
      },
    });
    assert.equal(purVoid.status, 'created');
    assert.equal((await deleteOwnerPurchaseV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      purchaseId: purVoid.purchaseId,
      reason: 'Void test',
    })).status, 'deleted');

    // readOwnerProductLots returns active V2 lot (not voided one)
    const prod1Lots = await readOwnerProductLots(h.shopDb, 'PRD-000001');
    assert.equal(prod1Lots.length, 1);
    assert.match(prod1Lots[0].lotId, /^LOT-V2-\d{6,}$/);
    assert.equal(prod1Lots[0].purchaseId, pur1.purchaseId);
    assert.equal(prod1Lots[0].remainingQty, 8);
    assert.equal(prod1Lots[0].unitCost, 600);

    // readOwnerAllStockLots returns both active V2 lots with accurate totalRemainingValue & unpricedCount
    const allLots = await readOwnerAllStockLots(h.shopDb);
    assert.equal(allLots.count, 2);
    assert.equal(allLots.unpricedCount, 1);
    assert.equal(allLots.totalRemainingValue, 4800);
    assert.ok(allLots.lots.some(l => l.productId === 'PRD-000001' && l.purchaseId === pur1.purchaseId));
    assert.ok(allLots.lots.some(l => l.productId === 'PRD-000002' && l.isUnpriced === true));

    // Filtered readOwnerAllStockLots by productId
    const filtered = await readOwnerAllStockLots(h.shopDb, { productId: 'PRD-000001' });
    assert.equal(filtered.count, 1);
    assert.equal(filtered.totalRemainingValue, 4800);

    // readOwnerUnpricedStockLots detects unpriced V2 lot, and correctOwnerStockLotCosts updates it cleanly
    const unpricedBefore = await readOwnerUnpricedStockLots(h.shopDb);
    assert.equal(unpricedBefore.count, 1);
    const v2UnpricedLotId = unpricedBefore.lots[0].lotId;
    assert.match(v2UnpricedLotId, /^LOT-V2-\d{6,}$/);

    const corr = await correctOwnerStockLotCosts(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      entries: [{ lotId: v2UnpricedLotId, newPurchasePrice: '140.00', reason: 'Supplier bill confirmed' }],
    });
    assert.equal(corr.status, 'corrected');
    assert.equal(corr.correctedCount, 1);

    const unpricedAfter = await readOwnerUnpricedStockLots(h.shopDb);
    assert.equal(unpricedAfter.count, 0);
    const allAfter = await readOwnerAllStockLots(h.shopDb);
    assert.equal(allAfter.unpricedCount, 0);
    assert.equal(allAfter.totalRemainingValue, 4800 + 5 * 140);
    h.assertIntegrity();
  } finally {
    h.close();
  }
});
