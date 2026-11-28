import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { openRealOwnerShopDb, OWNER_WRITE_OVERLAY_MIGRATIONS } from './fixtures/m03-owner-real-sqlite-harness.mjs';
import { readCleanOwnerCatalog } from '../src/db/m03-owner-catalog-read.js';
import {
  createOwnerProductWithMetadata,
  updateOwnerProduct,
  adjustOwnerProductStock,
  addOwnerProductCategory,
  updateOwnerProductCategory,
  addOwnerProductUnit,
  updateOwnerProductUnit,
  readOwnerAllStockLots,
  readOwnerStockHistory,
} from '../src/db/m03-owner-products-master.js';
import {
  normalizeUnitConfig,
  formatCompoundStock,
  resolveCompoundQuantityToBase,
  resolveUnitDisplayMeta,
} from '../src/modules/m05-product-unit-display.js';
import { registerOwnerProductsMasterRoutes } from '../src/modules/m05-owner-products-master-routes.js';

const MIGRATION_0027 = 'staging-migrations/shop-owner-write/0027_owner_products_bilingual_and_units.sql';

test('Slice 1 RED/GREEN: migration 0027 file exists and is registered in real SQLite harness', () => {
  assert.equal(existsSync(MIGRATION_0027), true, 'Missing migration ' + MIGRATION_0027);
  assert.ok(OWNER_WRITE_OVERLAY_MIGRATIONS.includes(MIGRATION_0027), '0027 missing from OWNER_WRITE_OVERLAY_MIGRATIONS');
});

test('Slice 1 RED/GREEN: pure compound unit chain formatter displays "1 Box 5 pcs" and 3-tier "1 CT 1 Box 5 pcs"', () => {
  const unitConfig = normalizeUnitConfig({
    stockViewUnit: 'Box',
    purchaseAnchorUnit: 'Box',
    sellingAnchorUnit: 'Pcs',
    conversions: [
      { unitName: 'Box', relationQty: 12, relationUnitName: 'Pcs', sellingPriceOverride: '400' },
      { unitName: 'Carton', relationQty: 10, relationUnitName: 'Box', sellingPriceOverride: '3900' },
    ],
  }, 'Pcs');

  assert.equal(unitConfig.conversions.length, 2);
  assert.equal(unitConfig.conversions[0].factorToBase, 12);
  assert.equal(unitConfig.conversions[1].factorToBase, 120);

  const unitMetaMap = new Map([
    ['pcs', { name: 'Pcs', nameBn: 'পিস', shortName: 'pcs' }],
    ['box', { name: 'Box', nameBn: 'বক্স', shortName: 'Box' }],
    ['carton', { name: 'Carton', nameBn: 'কার্টন', shortName: 'CT' }],
  ]);

  assert.equal(formatCompoundStock(17, { baseUnit: 'Pcs', unitConfig, unitMetaMap }), '1 Box 5 pcs');
  assert.equal(formatCompoundStock(12, { baseUnit: 'Pcs', unitConfig, unitMetaMap }), '1 Box');
  assert.equal(formatCompoundStock(5, { baseUnit: 'Pcs', unitConfig, unitMetaMap }), '5 pcs');
  assert.equal(formatCompoundStock(0, { baseUnit: 'Pcs', unitConfig, unitMetaMap }), '0 pcs');
  assert.equal(formatCompoundStock(-17, { baseUnit: 'Pcs', unitConfig, unitMetaMap }), '-1 Box 5 pcs');

  const ctConfig = { ...unitConfig, stockViewUnit: 'Carton' };
  assert.equal(formatCompoundStock(137, { baseUnit: 'Pcs', unitConfig: ctConfig, unitMetaMap }), '1 CT 1 Box 5 pcs');

  assert.equal(resolveCompoundQuantityToBase({ Box: 1, Pcs: 5 }, { baseUnit: 'Pcs', unitConfig }), 17);
  assert.equal(resolveCompoundQuantityToBase({ Carton: 1, Box: 2, Pcs: 3 }, { baseUnit: 'Pcs', unitConfig }), 147);
  assert.equal(resolveUnitDisplayMeta('Piece').shortName, 'pcs');
  assert.equal(resolveUnitDisplayMeta('Box').nameBn, 'বক্স');
});

test('Slice 1 RED/GREEN: real node:sqlite bilingual Categories, Units (nameBn + shortName), Multi-Unit Products, compound stock adjustments, lots & history', async () => {
  const h = await openRealOwnerShopDb();
  try {
    h.seedOpenCashSession();

    // 1. Create & update Category with Bangla name
    const catAdd = await addOwnerProductCategory(h.scope, {
      token: h.token,
      name: 'Tiles & Sanitary',
      nameBn: 'টাইলস ও স্যানিটারি',
    });
    assert.equal(catAdd.status, 'created');
    assert.equal(catAdd.nameBn, 'টাইলস ও স্যানিটারি');

    const catUpd = await updateOwnerProductCategory(h.scope, {
      token: h.token,
      categoryId: catAdd.id,
      name: 'Ceramic Tiles',
      nameBn: 'সিরামিক টাইলস',
    });
    assert.equal(catUpd.status, 'updated');
    assert.equal(catUpd.name, 'Ceramic Tiles');
    assert.equal(catUpd.nameBn, 'সিরামিক টাইলস');

    // 2. Create & update Units with Bangla name + Short Name
    const uPcs = await addOwnerProductUnit(h.scope, {
      token: h.token,
      name: 'Piece',
      nameBn: 'পিস',
      shortName: 'pcs',
    });
    assert.equal(uPcs.status, 'created');
    assert.equal(uPcs.nameBn, 'পিস');
    assert.equal(uPcs.shortName, 'pcs');

    const uBox = await addOwnerProductUnit(h.scope, {
      token: h.token,
      name: 'Box',
      nameBn: 'বক্স',
      shortName: 'Bx',
    });
    assert.equal(uBox.status, 'created');
    assert.equal(uBox.shortName, 'Bx');

    const uBoxUpd = await updateOwnerProductUnit(h.scope, {
      token: h.token,
      unitId: uBox.id,
      name: 'Box',
      nameBn: 'বক্স',
      shortName: 'Box',
    });
    assert.equal(uBoxUpd.status, 'updated');
    assert.equal(uBoxUpd.shortName, 'Box');

    // Reject invalid short name containing spaces
    const badUnit = await addOwnerProductUnit(h.scope, {
      token: h.token,
      name: 'BadUnit',
      nameBn: 'খারাপ',
      shortName: 'bad unit',
    });
    assert.equal(badUnit.status, 'invalid');

    // 3. Create multi-unit Product with Bangla name (1 Box = 12 Piece)
    const opId = '11111111-1111-4111-8111-111111111127';
    const created = await createOwnerProductWithMetadata(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      input: {
        operationId: opId,
        name: 'RAK Floor Tile 16x16',
        nameBn: 'আরএকে ফ্লোর টাইলস ১৬x১৬',
        brand: 'RAK',
        category: 'Ceramic Tiles',
        unit: 'Piece',
        barcode: 'RAK-1616',
        purchasePrice: '30',
        sellingPrice: '38',
        stock: '0',
        minStock: '12',
        productType: 'Standard',
        components: [],
        unitConfig: {
          stockViewUnit: 'Box',
          purchaseAnchorUnit: 'Box',
          sellingAnchorUnit: 'Box',
          conversions: [
            { unitName: 'Box', relationQty: 12, relationUnitName: 'Piece', purchasePriceOverride: '350', sellingPriceOverride: '440' },
          ],
        },
      },
    });
    assert.equal(created.status, 'created');
    assert.equal(created.id, 'PRD-000001');

    // Idempotent replay returns same ID
    const replay = await createOwnerProductWithMetadata(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      input: {
        operationId: opId,
        name: 'RAK Floor Tile 16x16',
        nameBn: 'আরএকে ফ্লোর টাইলস ১৬x১৬',
        brand: 'RAK',
        category: 'Ceramic Tiles',
        unit: 'Piece',
        barcode: 'RAK-1616',
        purchasePrice: '30',
        sellingPrice: '38',
        stock: '0',
        minStock: '12',
        productType: 'Standard',
        components: [],
        unitConfig: {
          stockViewUnit: 'Box',
          purchaseAnchorUnit: 'Box',
          sellingAnchorUnit: 'Box',
          conversions: [
            { unitName: 'Box', relationQty: 12, relationUnitName: 'Piece', purchasePriceOverride: '350', sellingPriceOverride: '440' },
          ],
        },
      },
    });
    assert.equal(replay.status, 'replayed');
    assert.equal(replay.id, 'PRD-000001');

    // 4. Verify Purchase trigger STILL accepts this product (current_unit_revision stays 0!)
    const supId = h.seedSupplier({ name: 'RAK Depot' });
    h.seedCreditPurchase({
      supplierId: supId,
      cashSequence: 1,
      items: [{
        productId: 'PRD-000001',
        productName: 'RAK Floor Tile 16x16',
        unit: 'Piece',
        qtyMicro: 12_000_000,
        unitPricePaisa: 3000,
        sellPricePaisa: 3800,
        unitRevision: 0,
      }],
    });

    // 5. Adjust stock using compound parts (+5 Piece => 17 Piece = "1 Box 5 pcs")
    const adj = await adjustOwnerProductStock(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      productId: 'PRD-000001',
      parts: { Piece: 5 },
      reason: 'Audit Count',
      note: 'Found 5 loose pieces',
    });
    assert.equal(adj.status, 'adjusted');
    assert.equal(adj.stock, 17);

    // 6. Read operational catalog: bilingual names, unit short name, unitConfig, and "1 Box 5 pcs"
    const catalog = await readCleanOwnerCatalog(h.shopDb, { withMvpStock: true });
    assert.equal(catalog.data.length, 1);
    const prod = catalog.data[0];
    assert.equal(prod.nameBn, 'আরএকে ফ্লোর টাইলস ১৬x১৬');
    assert.equal(prod.categoryNameBn, 'সিরামিক টাইলস');
    assert.equal(prod.unitNameBn, 'পিস');
    assert.equal(prod.unitShortName, 'pcs');
    assert.equal(prod.stock, 17);
    assert.equal(prod.stockDisplay, '1 Box 5 pcs');
    assert.equal(prod.unitConfig.conversions[0].factorToBase, 12);

    const boxMeta = catalog.allUnits.find(u => u.name === 'Box');
    assert.equal(boxMeta.nameBn, 'বক্স');
    assert.equal(boxMeta.shortName, 'Box');

    const catMeta = catalog.allCategories.find(c => c.name === 'Ceramic Tiles');
    assert.equal(catMeta.nameBn, 'সিরামিক টাইলস');
    assert.equal(catMeta.usageCount, 1);

    // 7. Update product Bangla name while keeping base unit sealed
    const upd = await updateOwnerProduct(h.scope, {
      token: h.token,
      productId: 'PRD-000001',
      payload: {
        name: 'RAK Floor Tile 16x16 Glossy',
        nameBn: 'আরএকে ফ্লোর টাইলস ১৬x১৬ গ্লসি',
        brand: 'RAK',
        category: 'Ceramic Tiles',
        barcode: 'RAK-1616',
        purchasePrice: '31',
        sellingPrice: '40',
        minStock: '12',
      },
    });
    assert.equal(upd.status, 'updated');
    const catalogAfter = await readCleanOwnerCatalog(h.shopDb, { withMvpStock: true });
    assert.equal(catalogAfter.data[0].nameBn, 'আরএকে ফ্লোর টাইলস ১৬x১৬ গ্লসি');

    // 8. Read shop-wide stock lots & chronological stock history (Purchase + Adjustment)
    const lots = await readOwnerAllStockLots(h.shopDb, { productId: 'PRD-000001' });
    assert.equal(lots.lots.length, 1);
    assert.equal(lots.lots[0].lotId, 'LOT-000001');
    assert.equal(lots.lots[0].productNameBn, 'আরএকে ফ্লোর টাইলস ১৬x১৬ গ্লসি');
    assert.equal(lots.lots[0].remainingDisplay, '1 Box');

    const history = await readOwnerStockHistory(h.shopDb, { productId: 'PRD-000001' });
    assert.equal(history.movements.length, 2);
    assert.ok(history.movements.some(m => m.type === 'Purchase' && m.qtyDelta === 12));
    assert.ok(history.movements.some(m => m.type === 'Adjustment' && m.qtyDelta === 5 && m.deltaDisplay === '+5 pcs'));

    h.assertIntegrity();
  } finally {
    h.close();
  }
});

test('Slice 1 RED/GREEN: HTTP routes expose create, category/unit update, all lots, and stock history', () => {
  const routes = [];
  const app = {
    get(p) { routes.push('GET ' + p); },
    post(p) { routes.push('POST ' + p); },
  };
  registerOwnerProductsMasterRoutes(app, {
    protectLogin: async (_c, n) => n(),
    limitBody: async (_c, n) => n(),
    currentOwnerContext: async () => null,
  });
  for (const expected of [
    'POST /api/owner/products/create',
    'POST /api/owner/products/categories/update',
    'POST /api/owner/products/units/update',
    'GET /api/owner/products/lots',
    'GET /api/owner/products/history',
  ]) {
    assert.ok(routes.includes(expected), 'Missing route: ' + expected);
  }
});

test('Slice 1 edge cases: legacy pre-0027 shop catalog stays readable, negative compound adjustment logs immutably, over-decrement rejects without logging', async () => {
  // 1. Pre-0027 clean shop compatibility
  const pre = await openRealOwnerShopDb({ overlays: [] });
  try {
    pre.seedProduct({ productId: 'PRD-000001', name: 'Legacy Wire', category: 'Electrical', unit: 'Coil' });
    const cat = await readCleanOwnerCatalog(pre.shopDb, { withMvpStock: true });
    assert.equal(cat.data.length, 1);
    assert.equal(cat.data[0].name, 'Legacy Wire');
    assert.equal(cat.data[0].unitShortName, 'Coil');
    assert.equal(cat.data[0].stockDisplay, '0 Coil');
  } finally {
    pre.close();
  }

  // 2. Negative compound adjustment + immutability triggers + rejected over-decrement
  const h = await openRealOwnerShopDb();
  try {
    h.seedOpenCashSession();
    await createOwnerProductWithMetadata(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      input: {
        operationId: '22222222-2222-4222-8222-222222222227',
        name: 'Wall Tile 12x18',
        nameBn: 'ওয়াল টাইলস ১২x১৮',
        brand: 'DBC',
        category: 'Tiles',
        unit: 'Pcs',
        barcode: 'WT-1218',
        purchasePrice: '20',
        sellingPrice: '28',
        stock: '0',
        minStock: '10',
        productType: 'Standard',
        components: [],
        unitConfig: {
          stockViewUnit: 'Box',
          conversions: [{ unitName: 'Box', relationQty: 10, relationUnitName: 'Pcs' }],
        },
      },
    });
    const addRes = await adjustOwnerProductStock(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, productId: 'PRD-000001',
      parts: { Box: 2, Pcs: 3 }, reason: 'Opening', movementType: 'Opening', note: '2 Box 3 pcs',
    });
    assert.equal(addRes.status, 'adjusted');
    assert.equal(addRes.stock, 23);

    const subRes = await adjustOwnerProductStock(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, productId: 'PRD-000001',
      parts: { Box: -1, Pcs: -5 }, reason: 'Damaged', movementType: 'Damage', note: 'Broken box',
    });
    assert.equal(subRes.status, 'adjusted');
    assert.equal(subRes.stock, 8);

    // Over-decrement rejected & does NOT create a movement
    const failRes = await adjustOwnerProductStock(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, productId: 'PRD-000001',
      parts: { Box: -2 }, reason: 'Too much',
    });
    assert.equal(failRes.status, 'conflict');

    const hist = await readOwnerStockHistory(h.shopDb, { productId: 'PRD-000001' });
    assert.equal(hist.movements.length, 2);
    assert.ok(hist.movements.some(m => m.type === 'Damage' && m.deltaDisplay === '-1 Box 5 pcs' && m.balanceDisplay === '8 pcs'));

    // Immutability triggers block UPDATE and DELETE
    assert.throws(() => h.sqlite.prepare(`UPDATE owner_stock_movements SET notes_text='tamper'`).run(), /immutable/i);
    assert.throws(() => h.sqlite.prepare(`DELETE FROM owner_stock_movements`).run(), /immutable/i);
    h.assertIntegrity();
  } finally {
    h.close();
  }
});
