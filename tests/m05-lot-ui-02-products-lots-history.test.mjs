/**
 * SB-LOT-02 (RED -> GREEN): Products Stock Lots inline selling-price editor
 * (`updateSherErpLotSellingPrice` -> POST /api/owner/products/lots/update-price)
 * and Stock History `lotId` + `unitCost` badges.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const readUi = (rel) =>
  readFileSync(new URL(`../frontend/hisabiq-ui/src/${rel}`, import.meta.url), 'utf8');

test('SB-LOT-02 RED/GREEN: StockLotsView exposes inline selling-price edit trigger & modal dialog, and StockHistoryView renders lotId & unitCost badges', () => {
  const views = readUi('components/products/ProductInventoryViews.tsx');

  // 1. StockLotsView accepts onUpdateLotSellingPrice and renders edit button + dialog
  assert.match(
    views,
    /onUpdateLotSellingPrice\?:\s*\(lot:\s*StockLot,\s*unitSell:\s*number,\s*reason:\s*string\)\s*=>\s*void/,
    'StockLotsView must accept optional onUpdateLotSellingPrice callback',
  );
  assert.match(
    views,
    /data-lot-edit-sell-price=\{lot\.id\}/,
    'StockLotsView must expose data-lot-edit-sell-price trigger on lot sale cell',
  );
  assert.match(
    views,
    /Edit lot selling price/,
    'StockLotsView must render Edit lot selling price dialog title',
  );
  assert.match(
    views,
    /Save price/,
    'StockLotsView must render Save price action button',
  );

  // 2. StockHistoryView renders dedicated lotId & unitCost badges when present
  assert.match(
    views,
    /data-movement-lot-id=\{movement\.lotId\}/,
    'StockHistoryView must render data-movement-lot-id badge when movement.lotId is present',
  );
  assert.match(
    views,
    /data-movement-unit-cost=\{movement\.unitCost\}/,
    'StockHistoryView must render data-movement-unit-cost badge when movement.unitCost is present',
  );
});

test('SB-LOT-02 RED/GREEN: Products.tsx wires onUpdateLotSellingPrice to updateSherErpLotSellingPrice with rollback on server rejection', () => {
  const products = readUi('pages/Products.tsx');

  assert.match(
    products,
    /updateSherErpLotSellingPrice/,
    'Products.tsx must import and call updateSherErpLotSellingPrice',
  );
  assert.match(
    products,
    /onUpdateLotSellingPrice=\{\(lot,\s*unitSell,\s*reason\)\s*=>/,
    'Products.tsx must pass onUpdateLotSellingPrice handler to StockLotsView',
  );
  assert.match(
    products,
    /updateSherErpLotSellingPrice\(\{\s*lotId:\s*lot\.id,\s*newSellingPrice:\s*unitSell,\s*reason\s*\}\)/,
    'Products.tsx must submit lotId, newSellingPrice, and reason to updateSherErpLotSellingPrice',
  );
  assert.match(
    products,
    /sellingPrice:\s*prevSellingPrice/,
    'Products.tsx must roll back optimistic lot sellingPrice if server rejects the update',
  );
});

test('SB-LOT-02 RED/GREEN: productInventoryCopy.ts provides Bangla translations for lot selling price dialog & history badges', () => {
  const copy = readUi('i18n/productInventoryCopy.ts');
  for (const key of [
    'Edit lot selling price',
    'Lot selling price (৳)',
    'Save price',
    'Lot selling price updated',
    'Could not update lot selling price',
    'Set price',
    'Cost',
  ]) {
    assert.ok(copy.includes(`"${key}"`), `Missing Bangla translation entry for "${key}"`);
  }
});
