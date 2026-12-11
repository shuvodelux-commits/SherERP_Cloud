import test from 'node:test';
import assert from 'node:assert/strict';
import { openRealOwnerShopDb } from './fixtures/m03-owner-real-sqlite-harness.mjs';
import { readCleanOwnerCatalog } from '../src/db/m03-owner-catalog-read.js';
import {
  createOwnerProductWithMetadata,
  updateOwnerProduct,
  setOwnerProductStatus,
  adjustOwnerProductStock,
  addOwnerProductCategory,
  updateOwnerProductCategory,
  setOwnerProductCategoryStatus,
  deleteOwnerProductCategory,
  addOwnerProductUnit,
  updateOwnerProductUnit,
  setOwnerProductUnitStatus,
  deleteOwnerProductUnit,
  readOwnerAllStockLots,
  readOwnerStockHistory,
  correctOwnerStockLotCosts,
} from '../src/db/m03-owner-products-master.js';
import { deleteOwnerRecord } from '../src/db/m03-owner-delete-engine.js';
import { completeOwnerPurchaseReturn, completeOwnerReturnBatch } from '../src/db/m03-owner-returns-edits.js';
import { loadOwnerOperationalSnapshot } from '../src/db/m03-owner-analytics-snapshot.js';
import { registerOwnerProductsMasterRoutes } from '../src/modules/m05-owner-products-master-routes.js';
import { dhakaTodayIso } from '../src/db/m03-owner-dhaka-date.js';

function createRouteInvoker(h, { enabled = true, authed = true } = {}) {
  const routes = [];
  const register = (method, pattern, handlers) => {
    const paramNames = [];
    const regexStr = '^' + pattern.replace(/:([A-Za-z0-9_]+)/g, (_m, n) => {
      paramNames.push(n);
      return '([^/]+)';
    }) + '$';
    routes.push({ method, regex: new RegExp(regexStr), paramNames, handlers });
  };
  const app = {
    get(p, ...hs) { register('GET', p, hs); },
    post(p, ...hs) { register('POST', p, hs); },
  };
  const env = enabled
    ? {
        OWNER_PRODUCTS_MASTER_ENABLED: 'true',
        OWNER_CLEAN_PRODUCTS_ENABLED: 'true',
        OWNER_WRITE_GRANTS_ENABLED: 'true',
      }
    : {};
  registerOwnerProductsMasterRoutes(app, {
    protectLogin: async (c, next) => { c.env = env; return next(); },
    limitBody: async (_c, next) => next(),
    currentOwnerContext: async () => authed
      ? { token: h.token, ownerSubject: h.ownerSubject, scope: h.scope }
      : null,
  });

  return async function invoke(method, urlPath, body) {
    const urlObj = new URL(urlPath, 'http://local.test');
    for (const r of routes) {
      if (r.method !== method) continue;
      const match = urlObj.pathname.match(r.regex);
      if (!match) continue;
      const params = Object.fromEntries(r.paramNames.map((n, i) => [n, decodeURIComponent(match[i + 1])]));
      const c = {
        env,
        req: {
          header(name) { return name.toLowerCase() === 'content-type' && body !== undefined ? 'application/json' : undefined; },
          param(name) { return params[name]; },
          query(name) { return urlObj.searchParams.get(name) ?? undefined; },
          async json() { return body; },
        },
        json(payload, status = 200) { return { status, body: payload }; },
        notFound() { return { status: 404, body: { success: false, message: 'Not found' } }; },
      };
      let i = 0;
      const next = async () => (r.handlers[i] ? r.handlers[i++](c, next) : undefined);
      return next();
    }
    throw new Error(`No route matched ${method} ${urlPath}`);
  };
}

test('Workflow 1: Create single-unit & multi-unit products with opening stock, idempotent replay, and validation guards', async () => {
  const h = await openRealOwnerShopDb();
  try {
    h.seedOpenCashSession();
    await addOwnerProductCategory(h.scope, { token: h.token, name: 'Cement', nameBn: 'সিমেন্ট' });
    await addOwnerProductUnit(h.scope, { token: h.token, name: 'Bag', nameBn: 'ব্যাগ', shortName: 'Bag' });
    await addOwnerProductUnit(h.scope, { token: h.token, name: 'Piece', nameBn: 'পিস', shortName: 'pcs' });
    await addOwnerProductUnit(h.scope, { token: h.token, name: 'Box', nameBn: 'বক্স', shortName: 'Box' });
    await addOwnerProductUnit(h.scope, { token: h.token, name: 'Carton', nameBn: 'কার্টন', shortName: 'CT' });

    // 1a. Single-unit product with positive opening stock (25 Bag)
    const op1 = '11111111-1111-4111-8111-111111111001';
    const p1 = await createOwnerProductWithMetadata(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      input: {
        operationId: op1,
        name: 'Shah Cement 50kg',
        nameBn: 'শাহ সিমেন্ট ৫০ কেজি',
        brand: 'Shah',
        category: 'Cement',
        unit: 'Bag',
        barcode: 'SHAH-50',
        purchasePrice: '480',
        sellingPrice: '530',
        stock: '25',
        minStock: '10',
        productType: 'Standard',
        components: [],
      },
    });
    assert.equal(p1.status, 'created');
    assert.equal(p1.id, 'PRD-000001');
    assert.equal(p1.stock, 25);

    // 1b. Idempotent replay with same operationId must NOT double-credit opening stock
    const p1Replay = await createOwnerProductWithMetadata(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      input: {
        operationId: op1,
        name: 'Shah Cement 50kg',
        nameBn: 'শাহ সিমেন্ট ৫০ কেজি',
        brand: 'Shah',
        category: 'Cement',
        unit: 'Bag',
        barcode: 'SHAH-50',
        purchasePrice: '480',
        sellingPrice: '530',
        stock: '25',
        minStock: '10',
        productType: 'Standard',
        components: [],
      },
    });
    assert.equal(p1Replay.status, 'replayed');
    assert.equal(p1Replay.id, 'PRD-000001');

    // 1c. Multi-unit 3-tier product with opening stock (137 pcs = 1 CT 1 Box 5 pcs) + Sqft coverage
    const p2 = await createOwnerProductWithMetadata(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      input: {
        operationId: '11111111-1111-4111-8111-111111111002',
        name: 'RAK Mirror Tile 16x16',
        nameBn: 'আরএকে মিরর টাইলস ১৬x১৬',
        brand: 'RAK',
        category: 'Cement',
        unit: 'Piece',
        barcode: 'RAK-M16',
        purchasePrice: '30',
        sellingPrice: '38',
        stock: '137',
        minStock: '24',
        productType: 'Standard',
        components: [],
        unitConfig: {
          stockViewUnit: 'Carton',
          purchaseAnchorUnit: 'Box',
          sellingAnchorUnit: 'Box',
          conversions: [
            { unitName: 'Box', relationQty: 12, relationUnitName: 'Piece', sellingPriceOverride: '440' },
            { unitName: 'Carton', relationQty: 10, relationUnitName: 'Box', sellingPriceOverride: '4350' },
          ],
          coverage: { areaPerPiece: '0.65', unit: 'Sqft' },
        },
      },
    });
    assert.equal(p2.status, 'created');
    assert.equal(p2.stock, 137);

    // 1d. Validation guards: negative opening stock, invalid unit config
    const negStock = await createOwnerProductWithMetadata(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      input: {
        operationId: '11111111-1111-4111-8111-111111111003',
        name: 'Bad Stock SKU',
        unit: 'Piece',
        purchasePrice: '10',
        sellingPrice: '15',
        stock: '-5',
        minStock: '1',
        productType: 'Standard',
        components: [],
      },
    });
    assert.equal(negStock.status, 'invalid');

    const badUnit = await createOwnerProductWithMetadata(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      input: {
        operationId: '11111111-1111-4111-8111-111111111004',
        name: 'Bad Unit SKU',
        unit: 'Piece',
        purchasePrice: '10',
        sellingPrice: '15',
        stock: '0',
        minStock: '1',
        productType: 'Standard',
        components: [],
        unitConfig: {
          stockViewUnit: 'Piece',
          conversions: [{ unitName: 'Piece', relationQty: 12, relationUnitName: 'Piece' }],
        },
      },
    });
    assert.equal(badUnit.status, 'invalid');

    // Verify catalog readback & Opening movements
    const catalog = await readCleanOwnerCatalog(h.shopDb, { withMvpStock: true });
    assert.equal(catalog.data.length, 2);
    const c1 = catalog.data.find(p => p.productId === 'PRD-000001');
    const c2 = catalog.data.find(p => p.productId === 'PRD-000002');
    assert.equal(c1.stock, 25);
    assert.equal(c1.stockDisplay, '25 Bag');
    assert.equal(c1.savedPurchasePrice, '480');
    assert.equal(c1.listedPrice, '530');
    assert.equal(c2.stock, 137);
    assert.equal(c2.stockDisplay, '1 CT 1 Box 5 pcs');
    assert.equal(c2.unitConfig.coverage.areaPerPiece, '0.65');

    const hist1 = await readOwnerStockHistory(h.shopDb, { productId: 'PRD-000001' });
    assert.equal(hist1.movements.length, 1);
    assert.equal(hist1.movements[0].type, 'Opening');
    assert.equal(hist1.movements[0].qtyDelta, 25);

    const hist2 = await readOwnerStockHistory(h.shopDb, { productId: 'PRD-000002' });
    assert.equal(hist2.movements.length, 1);
    assert.equal(hist2.movements[0].type, 'Opening');
    assert.equal(hist2.movements[0].deltaDisplay, '+1 CT 1 Box 5 pcs');

    h.assertIntegrity();
  } finally {
    h.close();
  }
});

test('Workflow 2: Edit every product field (name, Bangla name, brand, category, barcode, prices, min stock, opening/current stock)', async () => {
  const h = await openRealOwnerShopDb();
  try {
    h.seedOpenCashSession();
    await addOwnerProductCategory(h.scope, { token: h.token, name: 'Plumbing', nameBn: 'প্লাম্বিং' });
    await addOwnerProductCategory(h.scope, { token: h.token, name: 'Sanitary', nameBn: 'স্যানিটারি' });
    await addOwnerProductUnit(h.scope, { token: h.token, name: 'Piece', nameBn: 'পিস', shortName: 'pcs' });

    const created = await createOwnerProductWithMetadata(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      input: {
        operationId: '22222222-2222-4222-8222-222222222001',
        name: 'PVC Pipe 1 Inch',
        nameBn: 'পিভিসি পাইপ ১ ইঞ্চি',
        brand: 'RFL',
        category: 'Plumbing',
        unit: 'Piece',
        barcode: 'PVC-01',
        purchasePrice: '100',
        sellingPrice: '130',
        stock: '10',
        minStock: '5',
        productType: 'Standard',
        components: [],
      },
    });
    assert.equal(created.status, 'created');

    // 2a. Edit name, Bangla name, brand, category, barcode, prices, minimum stock (raise minStock to 15), and increase stock (10 -> 25)
    const upd1 = await updateOwnerProduct(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      productId: created.id,
      payload: {
        name: 'PVC Heavy Pipe 1.5 Inch',
        nameBn: 'পিভিসি হেভি পাইপ ১.৫ ইঞ্চি',
        brand: 'Gazi Pipes',
        category: 'Sanitary',
        barcode: 'GAZI-PVC-15',
        purchasePrice: '120',
        sellingPrice: '160',
        minStock: '15',
        stock: '25',
      },
    });
    assert.equal(upd1.status, 'updated');
    assert.equal(upd1.stock, 25);

    let cat = await readCleanOwnerCatalog(h.shopDb, { withMvpStock: true });
    let prod = cat.data[0];
    assert.equal(prod.name, 'PVC Heavy Pipe 1.5 Inch');
    assert.equal(prod.nameBn, 'পিভিসি হেভি পাইপ ১.৫ ইঞ্চি');
    assert.equal(prod.brand, 'Gazi Pipes');
    assert.equal(prod.category, 'Sanitary');
    assert.equal(prod.categoryNameBn, 'স্যানিটারি');
    assert.equal(prod.barcode, 'GAZI-PVC-15');
    assert.equal(prod.savedPurchasePrice, '120');
    assert.equal(prod.listedPrice, '160');
    assert.equal(prod.minStock, '15');
    assert.equal(prod.stock, 25);
    assert.equal(cat.allCategories.find(c => c.name === 'Plumbing').usageCount, 0);
    assert.equal(cat.allCategories.find(c => c.name === 'Sanitary').usageCount, 1);

    // 2b. Edit opening/current stock DOWN (25 -> 8, now below minStock 15), clear Bangla name & brand & barcode
    const upd2 = await updateOwnerProduct(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      productId: created.id,
      payload: {
        name: 'PVC Heavy Pipe 1.5 Inch',
        nameBn: '',
        brand: '',
        category: 'Sanitary',
        barcode: '',
        purchasePrice: '120',
        sellingPrice: '160',
        minStock: '15',
        stock: '8',
      },
    });
    assert.equal(upd2.status, 'updated');
    assert.equal(upd2.stock, 8);

    // 2c. No-op stock save (stock stays 8) must NOT create a duplicate 0-delta movement
    const updNoOp = await updateOwnerProduct(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      productId: created.id,
      payload: {
        name: 'PVC Heavy Pipe 1.5 Inch',
        category: 'Sanitary',
        purchasePrice: '125',
        sellingPrice: '165',
        minStock: '4',
        stock: '8',
      },
    });
    assert.equal(updNoOp.status, 'updated');
    assert.equal(updNoOp.stock, undefined);

    // 2d. Zero out stock via Edit Product (8 -> 0)
    const updZero = await updateOwnerProduct(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      productId: created.id,
      payload: {
        name: 'PVC Heavy Pipe 1.5 Inch',
        category: 'Sanitary',
        purchasePrice: '125',
        sellingPrice: '165',
        minStock: '4',
        stock: '0',
      },
    });
    assert.equal(updZero.status, 'updated');
    assert.equal(updZero.stock, 0);

    // 2e. Negative stock edit rejected without mutation
    const updNeg = await updateOwnerProduct(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      productId: created.id,
      payload: {
        name: 'PVC Heavy Pipe 1.5 Inch',
        category: 'Sanitary',
        purchasePrice: '125',
        sellingPrice: '165',
        minStock: '4',
        stock: '-3',
      },
    });
    assert.equal(updNeg.status, 'invalid');

    // Verify movement history: Opening(+10), Edit(+15), Edit(-17), Edit(-8) — exactly 4 movements (no 0-delta noise)
    const hist = await readOwnerStockHistory(h.shopDb, { productId: created.id });
    assert.equal(hist.movements.length, 4);
    assert.deepEqual(
      hist.movements.map(m => [m.type, m.qtyDelta, m.balanceAfter]).reverse(),
      [
        ['Opening', 10, 10],
        ['Adjustment', 15, 25],
        ['Adjustment', -17, 8],
        ['Adjustment', -8, 0],
      ]
    );

    cat = await readCleanOwnerCatalog(h.shopDb, { withMvpStock: true });
    prod = cat.data[0];
    assert.equal(prod.nameBn, '');
    assert.equal(prod.brand, '');
    assert.equal(prod.barcode, '');
    assert.equal(prod.minStock, '4');
    assert.equal(prod.stock, 0);
    h.assertIntegrity();
  } finally {
    h.close();
  }
});

test('Workflow 3: Edit multi-unit configuration lifecycle (single -> 2-tier -> 3-tier -> edit ratios/override/coverage -> disable) & compound stock adjustments', async () => {
  const h = await openRealOwnerShopDb();
  try {
    h.seedOpenCashSession();
    await addOwnerProductUnit(h.scope, { token: h.token, name: 'Piece', nameBn: 'পিস', shortName: 'pcs' });
    await addOwnerProductUnit(h.scope, { token: h.token, name: 'Box', nameBn: 'বক্স', shortName: 'Box' });
    await addOwnerProductUnit(h.scope, { token: h.token, name: 'Carton', nameBn: 'কার্টন', shortName: 'CT' });

    // Start as single-unit with 17 pcs
    const created = await createOwnerProductWithMetadata(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      input: {
        operationId: '33333333-3333-4333-8333-333333333001',
        name: 'Ceramic Wall Tile',
        unit: 'Piece',
        purchasePrice: '25',
        sellingPrice: '35',
        stock: '17',
        minStock: '12',
        productType: 'Standard',
        components: [],
      },
    });
    assert.equal(created.status, 'created');
    let prod = (await readCleanOwnerCatalog(h.shopDb, { withMvpStock: true })).data[0];
    assert.equal(prod.stockDisplay, '17 pcs');
    assert.equal(prod.unitConfig, null);

    // 3a. Upgrade single-unit -> 2-tier multi-unit (1 Box = 12 pcs, pack override 400)
    const to2Tier = await updateOwnerProduct(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      productId: created.id,
      payload: {
        name: 'Ceramic Wall Tile',
        purchasePrice: '25',
        sellingPrice: '35',
        minStock: '12',
        unitConfig: {
          stockViewUnit: 'Box',
          purchaseAnchorUnit: 'Box',
          sellingAnchorUnit: 'Box',
          conversions: [{ unitName: 'Box', relationQty: 12, relationUnitName: 'Piece', sellingPriceOverride: '400' }],
        },
      },
    });
    assert.equal(to2Tier.status, 'updated');
    prod = (await readCleanOwnerCatalog(h.shopDb, { withMvpStock: true })).data[0];
    assert.equal(prod.stockDisplay, '1 Box 5 pcs');
    assert.equal(prod.unitConfig.conversions[0].sellingPriceOverride, '400');

    // 3b. Upgrade 2-tier -> 3-tier (1 Carton = 10 Box, 1 Box = 12 pcs) + edit stock to 148 pcs (1 CT 2 Box 4 pcs)
    const to3Tier = await updateOwnerProduct(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      productId: created.id,
      payload: {
        name: 'Ceramic Wall Tile',
        purchasePrice: '25',
        sellingPrice: '35',
        minStock: '12',
        stock: '148',
        unitConfig: {
          stockViewUnit: 'Carton',
          purchaseAnchorUnit: 'Carton',
          sellingAnchorUnit: 'Box',
          conversions: [
            { unitName: 'Box', relationQty: 12, relationUnitName: 'Piece', sellingPriceOverride: '410' },
            { unitName: 'Carton', relationQty: 10, relationUnitName: 'Box', sellingPriceOverride: '4000' },
          ],
          coverage: { areaPerPiece: '0.75', unit: 'Sqft' },
        },
      },
    });
    assert.equal(to3Tier.status, 'updated');
    prod = (await readCleanOwnerCatalog(h.shopDb, { withMvpStock: true })).data[0];
    assert.equal(prod.stock, 148);
    assert.equal(prod.stockDisplay, '1 CT 2 Box 4 pcs');
    assert.equal(prod.unitConfig.coverage.areaPerPiece, '0.75');

    // 3c. Compound 3-tier stock adjustment: -1 Carton + 1 Box - 2 Piece (= -120 + 12 - 2 = -110 => 38 pcs = 3 Box 2 pcs)
    const adj3 = await adjustOwnerProductStock(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      productId: created.id,
      parts: { Carton: -1, Box: 1, Piece: -2 },
      reason: 'Transfer out',
      movementType: 'Adjustment',
      note: 'Branch transfer',
    });
    assert.equal(adj3.status, 'adjusted');
    assert.equal(adj3.stock, 38);
    prod = (await readCleanOwnerCatalog(h.shopDb, { withMvpStock: true })).data[0];
    assert.equal(prod.stockDisplay, '3 Box 2 pcs');

    // 3d. Edit conversion ratio (1 Box = 10 pcs) -> 38 pcs immediately re-renders as "3 Box 8 pcs"
    const ratioEdit = await updateOwnerProduct(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      productId: created.id,
      payload: {
        name: 'Ceramic Wall Tile',
        purchasePrice: '25',
        sellingPrice: '35',
        minStock: '12',
        unitConfig: {
          stockViewUnit: 'Box',
          conversions: [{ unitName: 'Box', relationQty: 10, relationUnitName: 'Piece', sellingPriceOverride: '340' }],
        },
      },
    });
    assert.equal(ratioEdit.status, 'updated');
    prod = (await readCleanOwnerCatalog(h.shopDb, { withMvpStock: true })).data[0];
    assert.equal(prod.stockDisplay, '3 Box 8 pcs');

    // 3e. Disable multi-unit (unitConfig: null) -> reverts cleanly to "38 pcs"
    const disableMu = await updateOwnerProduct(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      productId: created.id,
      payload: {
        name: 'Ceramic Wall Tile',
        purchasePrice: '25',
        sellingPrice: '35',
        minStock: '12',
        unitConfig: null,
      },
    });
    assert.equal(disableMu.status, 'updated');
    prod = (await readCleanOwnerCatalog(h.shopDb, { withMvpStock: true })).data[0];
    assert.equal(prod.unitConfig, null);
    assert.equal(prod.stockDisplay, '38 pcs');

    // 3f. Sealed base unit cannot be directly mutated on products row (returns 409 conflict)
    const sealedAttempt = await updateOwnerProduct(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      productId: created.id,
      payload: {
        name: 'Ceramic Wall Tile',
        unit: 'Box',
        purchasePrice: '25',
        sellingPrice: '35',
        minStock: '12',
      },
    });
    assert.equal(sealedAttempt.status, 'conflict');

    h.assertIntegrity();
  } finally {
    h.close();
  }
});

test('Workflow 4: Category & Unit full CRUD (Add, Edit English/Bangla/ShortName, Propagate, Toggle, Delete & Recreate)', async () => {
  const h = await openRealOwnerShopDb();
  try {
    h.seedOpenCashSession();

    // 4a. Category CRUD + product propagation on rename
    const c1 = await addOwnerProductCategory(h.scope, { token: h.token, name: 'Tiles', nameBn: 'টাইলস' });
    assert.equal(c1.status, 'created');
    const cDup = await addOwnerProductCategory(h.scope, { token: h.token, name: 'tiles', nameBn: 'ডুপ্লিকেট' });
    assert.equal(cDup.status, 'conflict');

    const u1 = await addOwnerProductUnit(h.scope, { token: h.token, name: 'Piece', nameBn: 'পিস', shortName: 'pc' });
    assert.equal(u1.status, 'created');
    const uBadShort = await addOwnerProductUnit(h.scope, { token: h.token, name: 'Long', shortName: 'Too Long Name' });
    assert.equal(uBadShort.status, 'invalid');

    const prod = await createOwnerProductWithMetadata(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      input: {
        operationId: '44444444-4444-4444-8444-444444444001',
        name: 'Floor Tile A',
        category: 'Tiles',
        unit: 'Piece',
        purchasePrice: '20',
        sellingPrice: '25',
        stock: '5',
        minStock: '2',
        productType: 'Standard',
        components: [],
      },
    });
    assert.equal(prod.status, 'created');

    // Rename Category -> propagates to product's category_name and updates Bangla name
    const cEdit = await updateOwnerProductCategory(h.scope, {
      token: h.token,
      categoryId: c1.id,
      name: 'Premium Tiles',
      nameBn: 'প্রিমিয়াম টাইলস',
    });
    assert.equal(cEdit.status, 'updated');
    let cat = await readCleanOwnerCatalog(h.shopDb, { withMvpStock: true });
    assert.equal(cat.data[0].category, 'Premium Tiles');
    assert.equal(cat.data[0].categoryNameBn, 'প্রিমিয়াম টাইলস');

    // Edit Unit Bangla name & Short name -> immediately reflected on product display
    const uEditMeta = await updateOwnerProductUnit(h.scope, {
      token: h.token,
      unitId: u1.id,
      name: 'Piece',
      nameBn: 'টুকরা',
      shortName: 'pcs',
    });
    assert.equal(uEditMeta.status, 'updated');
    cat = await readCleanOwnerCatalog(h.shopDb, { withMvpStock: true });
    assert.equal(cat.data[0].unitNameBn, 'টুকরা');
    assert.equal(cat.data[0].unitShortName, 'pcs');
    assert.equal(cat.data[0].stockDisplay, '5 pcs');

    // Rename Unit while products exist -> must succeed cleanly without violating trg_products_catalog_source_sealed
    const uRename = await updateOwnerProductUnit(h.scope, {
      token: h.token,
      unitId: u1.id,
      name: 'Single Piece',
      nameBn: 'সিঙ্গেল পিস',
      shortName: 'spc',
    });
    assert.equal(uRename.status, 'updated');
    assert.equal(uRename.name, 'Single Piece');

    // Deactivate & re-activate Category and Unit
    assert.equal((await setOwnerProductCategoryStatus(h.scope, { token: h.token, categoryId: c1.id, status: 'Inactive' })).status, 'updated');
    assert.equal((await setOwnerProductCategoryStatus(h.scope, { token: h.token, categoryId: c1.id, status: 'Active' })).status, 'updated');
    assert.equal((await setOwnerProductUnitStatus(h.scope, { token: h.token, unitId: u1.id, status: 'Inactive' })).status, 'updated');
    assert.equal((await setOwnerProductUnitStatus(h.scope, { token: h.token, unitId: u1.id, status: 'Active' })).status, 'updated');

    // Delete Category & Unit -> removes master + metadata, preserves product plain-text labels, allows re-create
    assert.equal((await deleteOwnerProductCategory(h.scope, { token: h.token, categoryId: c1.id })).deleted, true);
    assert.equal((await deleteOwnerProductUnit(h.scope, { token: h.token, unitId: u1.id })).deleted, true);
    cat = await readCleanOwnerCatalog(h.shopDb, { withMvpStock: true });
    assert.equal(cat.allCategories.length, 0);
    assert.equal(cat.allUnits.length, 0);
    assert.equal(cat.data[0].category, 'Premium Tiles');
    assert.equal(cat.data[0].unit, 'Piece');

    // Re-create deleted names cleanly
    assert.equal((await addOwnerProductCategory(h.scope, { token: h.token, name: 'Premium Tiles', nameBn: 'টাইলস' })).status, 'created');
    assert.equal((await addOwnerProductUnit(h.scope, { token: h.token, name: 'Single Piece', nameBn: 'পিস', shortName: 'pcs' })).status, 'created');

    h.assertIntegrity();
  } finally {
    h.close();
  }
});

test('Workflow 5: Product status, Lots + Cost Correction, Stock History filtering, Product Deletion lifecycle & HTTP route integration', async () => {
  const h = await openRealOwnerShopDb();
  try {
    h.seedOpenCashSession();
    const supId = h.seedSupplier({ name: 'Abul Khair Steel' });
    const invoke = createRouteInvoker(h);

    // Create category, units & 2 products via HTTP routes
    const cRes = await invoke('POST', '/api/owner/products/categories', { name: 'Steel', nameBn: 'রড' });
    assert.equal(cRes.status, 201);
    const uRes = await invoke('POST', '/api/owner/products/units', { name: 'Kg', nameBn: 'কেজি', shortName: 'kg' });
    assert.equal(uRes.status, 201);

    const p1Res = await invoke('POST', '/api/owner/products/create', {
      operationId: '55555555-5555-4555-8555-555555555001',
      name: 'AKS 12mm Rod',
      nameBn: 'একেএস ১২মিমি রড',
      brand: 'AKS',
      category: 'Steel',
      unit: 'Kg',
      barcode: 'AKS-12',
      purchasePrice: '90',
      sellingPrice: '98',
      stock: '50',
      minStock: '20',
      productType: 'Standard',
      components: [],
    });
    assert.equal(p1Res.status, 201);
    assert.equal(p1Res.body.data.stock, 50);

    const p2Res = await invoke('POST', '/api/owner/products/create', {
      operationId: '55555555-5555-4555-8555-555555555002',
      name: 'Temp Unused Item',
      category: 'Steel',
      unit: 'Kg',
      purchasePrice: '10',
      sellingPrice: '15',
      stock: '12',
      minStock: '2',
      productType: 'Standard',
      components: [],
    });
    assert.equal(p2Res.status, 201);
    const p1Id = p1Res.body.data.id;
    const p2Id = p2Res.body.data.id;

    // Update stock & metadata via HTTP /api/owner/products/update
    const uProdRes = await invoke('POST', '/api/owner/products/update', {
      productId: p1Id,
      payload: {
        name: 'AKS 12mm Rod Grade-60',
        nameBn: 'একেএস ১২মিমি গ্রেড-৬০',
        brand: 'AKS',
        category: 'Steel',
        purchasePrice: '92',
        sellingPrice: '100',
        minStock: '25',
        stock: '65',
      },
    });
    assert.equal(uProdRes.status, 200);
    assert.equal(uProdRes.body.data.stock, 65);

    // Deactivate & reactivate via HTTP
    assert.equal((await invoke('POST', '/api/owner/products/status', { productId: p2Id, status: 'Inactive' })).status, 200);
    assert.equal((await invoke('POST', '/api/owner/products/status', { productId: p2Id, status: 'Active' })).status, 200);

    // Seed purchase lot on p1 & correct cost via HTTP
    h.seedCreditPurchase({
      supplierId: supId,
      cashSequence: 1,
      items: [{
        productId: p1Id,
        productName: 'AKS 12mm Rod Grade-60',
        unit: 'Kg',
        qtyMicro: 100_000_000,
        unitPricePaisa: 9100,
        sellPricePaisa: 10000,
        unitRevision: 0,
      }],
    });
    const lotsRes = await invoke('POST', '/api/owner/products/lots/query', { productId: p1Id });
    assert.equal(lotsRes.status, 200);
    assert.equal(lotsRes.body.data.lots.length, 1);

    const corrRes = await correctOwnerStockLotCosts(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      entries: [{ lotId: 'LOT-000001', newPurchasePrice: '93.50', reason: 'Supplier bill adjusted' }],
    });
    assert.equal(corrRes.status, 'corrected');
    const lotsAfter = await readOwnerAllStockLots(h.shopDb, { productId: p1Id });
    assert.equal(lotsAfter.lots[0].unitCost, 93.5);

    // Filter stock history by type=Opening and type=Purchase via POST JSON query (zero query strings)
    const histOpen = await invoke('POST', '/api/owner/products/history/query', { productId: p1Id, type: 'Opening' });
    assert.equal(histOpen.status, 200);
    assert.equal(histOpen.body.data.movements.length, 1);
    assert.equal(histOpen.body.data.movements[0].qtyDelta, 50);

    const histAll = await invoke('POST', '/api/owner/products/history/query', { productId: p1Id });
    assert.equal(histAll.status, 200);
    assert.equal(histAll.body.data.movements.length, 3); // Opening + Product Edit + Purchase

    // Product deletion lifecycle via deleteOwnerRecord:
    // 1) Refuses p2 while stock = 12
    assert.equal((await deleteOwnerRecord(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, moduleKey: 'product', recordId: p2Id, reason: 'Still has stock',
    })).status, 'conflict');

    // 2) Clear p2 stock to 0 via adjust-stock, then delete succeeds and hides from active catalog
    assert.equal((await invoke('POST', '/api/owner/products/adjust-stock', {
      productId: p2Id, delta: -12, reason: 'Pre-delete clearance', note: 'Clear unused SKU',
    })).status, 200);
    const delP2 = await deleteOwnerRecord(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, moduleKey: 'product', recordId: p2Id, reason: 'No longer sold',
    });
    assert.equal(delP2.status, 'deleted');
    const activeAfterDel = (await readCleanOwnerCatalog(h.shopDb, { withMvpStock: true })).data;
    assert.equal(activeAfterDel.some(p => p.productId === p2Id), false);

    // 3) Refuses p1 because it has purchase history even if stock is cleared
    assert.equal((await deleteOwnerRecord(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, moduleKey: 'product', recordId: p1Id, reason: 'Has purchase',
    })).status, 'conflict');

    // Delete category & unit via HTTP routes
    assert.equal((await invoke('POST', '/api/owner/products/categories/delete', { categoryId: cRes.body.data.id })).status, 200);
    assert.equal((await invoke('POST', '/api/owner/products/units/delete', { unitId: uRes.body.data.id })).status, 200);

    // Auth & feature-flag fail-closed checks
    const unauth = createRouteInvoker(h, { enabled: true, authed: false });
    assert.equal((await unauth('POST', '/api/owner/products/categories/delete', { categoryId: 'CAT-001' })).status, 401);
    const disabled = createRouteInvoker(h, { enabled: false, authed: true });
    assert.equal((await disabled('POST', '/api/owner/products/units/delete', { unitId: 'UNT-001' })).status, 404);

    h.assertIntegrity();
  } finally {
    h.close();
  }
});

test('Workflow 6: Cross-module Inventory & Financial Lifecycle (Opening -> Purchase -> Sale -> Edit Stock -> Purchase Return -> Sales Return -> Analytics Snapshot)', async () => {
  const h = await openRealOwnerShopDb();
  const TODAY = dhakaTodayIso();
  try {
    const cs = h.seedOpenCashSession();
    const supId = h.seedSupplier({ name: 'Mir Ceramic Depot' });
    await addOwnerProductCategory(h.scope, { token: h.token, name: 'Tiles', nameBn: 'টাইলস' });
    await addOwnerProductUnit(h.scope, { token: h.token, name: 'Piece', nameBn: 'পিস', shortName: 'pcs' });
    await addOwnerProductUnit(h.scope, { token: h.token, name: 'Box', nameBn: 'বক্স', shortName: 'Box' });

    // 1. Create multi-unit product with 1 Box 5 pcs (= 17 pcs) opening stock
    const p = await createOwnerProductWithMetadata(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      input: {
        operationId: '66666666-6666-4666-8666-666666666001',
        name: 'Mir Floor Tile 24x24',
        nameBn: 'মির ফ্লোর টাইলস ২৪x২৪',
        brand: 'Mir',
        category: 'Tiles',
        unit: 'Piece',
        barcode: 'MIR-2424',
        purchasePrice: '100',
        sellingPrice: '130',
        stock: '17',
        minStock: '12',
        productType: 'Standard',
        components: [],
        unitConfig: {
          stockViewUnit: 'Box',
          purchaseAnchorUnit: 'Box',
          sellingAnchorUnit: 'Box',
          conversions: [{ unitName: 'Box', relationQty: 12, relationUnitName: 'Piece', sellingPriceOverride: '1500' }],
        },
      },
    });
    assert.equal(p.status, 'created');

    // 2. Credit Purchase: +12 pcs (1 Box) -> stock 17 + 12 = 29 pcs ("2 Box 5 pcs")
    const pur = h.seedCreditPurchase({
      supplierId: supId,
      cashSequence: cs,
      date: TODAY,
      items: [{
        productId: p.id,
        productName: 'Mir Floor Tile 24x24',
        unit: 'Piece',
        qtyMicro: 12_000_000,
        unitPricePaisa: 10000,
        sellPricePaisa: 13000,
        unitRevision: 0,
      }],
    });
    let prod = (await readCleanOwnerCatalog(h.shopDb, { withMvpStock: true })).data[0];
    assert.equal(prod.stock, 29);
    assert.equal(prod.stockDisplay, '2 Box 5 pcs');

    // 3. Cash Sale: -10 pcs -> stock 29 - 10 = 19 pcs ("1 Box 7 pcs")
    const sale = h.seedCashSale({
      cashSequence: cs,
      lotSequence: 1,
      productId: p.id,
      productName: 'Mir Floor Tile 24x24',
      unitName: 'Piece',
      qtyMicro: 10_000_000,
      unitPricePaisa: 13000,
    });
    prod = (await readCleanOwnerCatalog(h.shopDb, { withMvpStock: true })).data[0];
    assert.equal(prod.stock, 19);
    assert.equal(prod.stockDisplay, '1 Box 7 pcs');

    // 4. Edit Product stock directly (19 -> 24 = "2 Box")
    const upd = await updateOwnerProduct(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      productId: p.id,
      payload: {
        name: 'Mir Floor Tile 24x24',
        category: 'Tiles',
        purchasePrice: '100',
        sellingPrice: '130',
        minStock: '12',
        stock: '24',
      },
    });
    assert.equal(upd.status, 'updated');
    prod = (await readCleanOwnerCatalog(h.shopDb, { withMvpStock: true })).data[0];
    assert.equal(prod.stock, 24);
    assert.equal(prod.stockDisplay, '2 Box');

    // 5. Purchase Return: -4 pcs -> stock 24 - 4 = 20 pcs ("1 Box 8 pcs")
    const pr = await completeOwnerPurchaseReturn(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        purchaseId: pur.purchaseId,
        refundMethod: 'Supplier Credit',
        date: TODAY,
        reason: 'Cracked tiles',
        items: [{ productId: p.id, quantity: 4, unitCost: 100 }],
      },
    });
    assert.equal(pr.status, 'created');
    prod = (await readCleanOwnerCatalog(h.shopDb, { withMvpStock: true })).data[0];
    assert.equal(prod.stock, 20);
    assert.equal(prod.stockDisplay, '1 Box 8 pcs');

    // 6. Sales Return: +2 pcs -> stock 20 + 2 = 22 pcs ("1 Box 10 pcs")
    const sr = await completeOwnerReturnBatch(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        invoiceId: sale.invoiceId,
        refundMethod: 'Cash',
        date: TODAY,
        reason: 'Customer excess',
        items: [{ productId: p.id, quantity: 2, unitRefund: 130 }],
      },
    });
    assert.equal(sr.status, 'created');
    prod = (await readCleanOwnerCatalog(h.shopDb, { withMvpStock: true })).data[0];
    assert.equal(prod.stock, 22);
    assert.equal(prod.stockDisplay, '1 Box 10 pcs');

    // 7. Analytics snapshot reflects live stock (22 pcs) & exact net-of-return financials
    const snap = await loadOwnerOperationalSnapshot(h.shopDb, { today: TODAY });
    assert.equal(snap.dashboardStats.todayPurchaseTotal, 1200);
    assert.equal(snap.dashboardStats.todaySalesTotal, 1040); // 1300 gross sale - 260 cash sales return
    assert.equal(snap.dashboardStats.supplierPayable, 800);  // 1200 credit purchase - 400 supplier credit return
    assert.equal(snap.dashboardStats.cashBalance, 1040);     // 1300 cash sale - 260 cash return

    const hist = await readOwnerStockHistory(h.shopDb, { productId: p.id });
    assert.ok(hist.movements.some(m => m.type === 'Opening' && m.qtyDelta === 17));
    assert.ok(hist.movements.some(m => m.type === 'Purchase' && m.qtyDelta === 12));
    assert.ok(hist.movements.some(m => m.type === 'Sale' && m.qtyDelta === -10));
    assert.ok(hist.movements.some(m => m.type === 'Adjustment' && m.qtyDelta === 5 && m.note.includes('Product Edit')));

    h.assertIntegrity();
  } finally {
    h.close();
  }
});

test('Workflow 7: Security & boundary guards (expired write grant, fractional decimal stock precision, malformed inputs, 404 not-found)', async () => {
  const h = await openRealOwnerShopDb();
  try {
    h.seedOpenCashSession();
    await addOwnerProductUnit(h.scope, { token: h.token, name: 'Kg', nameBn: 'কেজি', shortName: 'kg' });

    // Fractional decimal stock on create (2.5 kg) & edit (2.5 -> 0.75 kg -> 12.125 kg)
    const created = await createOwnerProductWithMetadata(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      input: {
        operationId: '77777777-7777-4777-8777-777777777001',
        name: 'White Putty Loose',
        unit: 'Kg',
        purchasePrice: '40.50',
        sellingPrice: '55.25',
        stock: '2.5',
        minStock: '1',
        productType: 'Standard',
        components: [],
      },
    });
    assert.equal(created.status, 'created');
    assert.equal(created.stock, 2.5);

    const updDec1 = await updateOwnerProduct(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      productId: created.id,
      payload: { name: 'White Putty Loose', purchasePrice: '40.50', sellingPrice: '55.25', minStock: '1', stock: '0.75' },
    });
    assert.equal(updDec1.status, 'updated');
    assert.equal(updDec1.stock, 0.75);

    const updDec2 = await updateOwnerProduct(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      productId: created.id,
      payload: { name: 'White Putty Loose', purchasePrice: '40.50', sellingPrice: '55.25', minStock: '1', stock: '12.125' },
    });
    assert.equal(updDec2.status, 'updated');
    assert.equal(updDec2.stock, 12.125);
    assert.equal(h.sqlite.prepare(`SELECT quantity_micro FROM owner_mvp_product_stock WHERE product_id=?`).get(created.id).quantity_micro, 12_125_000);

    // Invalid inputs fail closed
    assert.equal((await updateOwnerProduct(h.scope, { token: h.token, productId: 'BAD-ID', payload: { name: 'X' } })).status, 'invalid');
    assert.equal((await updateOwnerProduct(h.scope, { token: h.token, productId: created.id, payload: { name: 'X', purchasePrice: 'abc', sellingPrice: '10', minStock: '0' } })).status, 'invalid');
    assert.equal((await updateOwnerProduct(h.scope, { token: h.token, productId: created.id, payload: { name: 'X\x00bad', purchasePrice: '10', sellingPrice: '10', minStock: '0' } })).status, 'invalid');
    assert.equal((await deleteOwnerProductCategory(h.scope, { token: h.token, categoryId: 'INVALID' })).status, 'invalid');
    assert.equal((await deleteOwnerProductUnit(h.scope, { token: h.token, unitId: 'INVALID' })).status, 'invalid');

    // Non-existent IDs return not-found
    assert.equal((await updateOwnerProduct(h.scope, {
      token: h.token, productId: 'PRD-999999', payload: { name: 'Ghost', purchasePrice: '10', sellingPrice: '20', minStock: '0', stock: '5' },
    })).status, 'not-found');
    assert.equal((await deleteOwnerProductCategory(h.scope, { token: h.token, categoryId: 'CAT-999999' })).status, 'not-found');
    assert.equal((await deleteOwnerProductUnit(h.scope, { token: h.token, unitId: 'UNT-999999' })).status, 'not-found');

    // Expired write grant denies every write (create, update, adjust, status, category/unit delete)
    h.sqlite.prepare(`UPDATE shop_owner_write_grant SET expires_at_ms = 1 WHERE singleton = 1`).run();
    assert.equal((await createOwnerProductWithMetadata(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      input: { operationId: '77777777-7777-4777-8777-777777777002', name: 'Denied SKU', unit: 'Kg', purchasePrice: '1', sellingPrice: '2', stock: '5', minStock: '0', productType: 'Standard', components: [] },
    })).status, 'denied');
    assert.equal((await updateOwnerProduct(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, productId: created.id,
      payload: { name: 'Denied Edit', purchasePrice: '1', sellingPrice: '2', minStock: '0', stock: '99' },
    })).status, 'denied');
    assert.equal((await adjustOwnerProductStock(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, productId: created.id, delta: 5, reason: 'Denied',
    })).status, 'denied');
    assert.equal((await setOwnerProductStatus(h.scope, { token: h.token, productId: created.id, status: 'Inactive' })).status, 'denied');
    assert.equal((await deleteOwnerProductCategory(h.scope, { token: h.token, categoryId: 'CAT-000001' })).status, 'denied');
    assert.equal((await deleteOwnerProductUnit(h.scope, { token: h.token, unitId: 'UNT-000001' })).status, 'denied');

    // Stock remained unchanged after denied writes
    assert.equal(h.sqlite.prepare(`SELECT quantity_micro FROM owner_mvp_product_stock WHERE product_id=?`).get(created.id).quantity_micro, 12_125_000);
    h.assertIntegrity();
  } finally {
    h.close();
  }
});

test('Workflow 8: Duplicate product flow, Inactive/Active preservation & multi-unit tier usage counts', async () => {
  const h = await openRealOwnerShopDb();
  try {
    h.seedOpenCashSession();
    await addOwnerProductCategory(h.scope, { token: h.token, name: 'Electrical', nameBn: 'ইলেকট্রিক্যাল' });
    await addOwnerProductUnit(h.scope, { token: h.token, name: 'Piece', nameBn: 'পিস', shortName: 'pcs' });
    await addOwnerProductUnit(h.scope, { token: h.token, name: 'Box', nameBn: 'বক্স', shortName: 'Box' });
    await addOwnerProductUnit(h.scope, { token: h.token, name: 'Carton', nameBn: 'কার্টন', shortName: 'CT' });

    const unitConfig = {
      stockViewUnit: 'Carton',
      purchaseAnchorUnit: 'Box',
      sellingAnchorUnit: 'Box',
      conversions: [
        { unitName: 'Box', relationQty: 10, relationUnitName: 'Piece', sellingPriceOverride: '950' },
        { unitName: 'Carton', relationQty: 5, relationUnitName: 'Box', sellingPriceOverride: '4700' },
      ],
    };

    // Original product with 55 pcs (1 CT 0 Box 5 pcs -> "1 CT 5 pcs")
    const orig = await createOwnerProductWithMetadata(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      input: {
        operationId: '88888888-8888-4888-8888-888888888001',
        name: 'LED Bulb 12W', nameBn: 'এলইডি বাল্ব ১২ ওয়াট', brand: 'SuperStar',
        category: 'Electrical', unit: 'Piece', barcode: 'LED-12W',
        purchasePrice: '80', sellingPrice: '100', stock: '55', minStock: '10',
        productType: 'Standard', components: [], unitConfig,
      },
    });
    assert.equal(orig.status, 'created');

    // Duplicate product (0 opening stock, copies Bangla name + unitConfig)
    const copy = await createOwnerProductWithMetadata(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      input: {
        operationId: '88888888-8888-4888-8888-888888888002',
        name: 'LED Bulb 12W Copy', nameBn: 'এলইডি বাল্ব ১২ ওয়াট', brand: 'SuperStar',
        category: 'Electrical', unit: 'Piece', barcode: 'LED-12W-COPY',
        purchasePrice: '80', sellingPrice: '100', stock: '0', minStock: '10',
        productType: 'Standard', components: [], unitConfig,
      },
    });
    assert.equal(copy.status, 'created');

    // Deactivate original -> stock and metadata stay intact
    assert.equal((await setOwnerProductStatus(h.scope, { token: h.token, productId: orig.id, status: 'Inactive' })).status, 'updated');
    let cat = await readCleanOwnerCatalog(h.shopDb, { withMvpStock: true });
    const origRow = cat.data.find(p => p.productId === orig.id);
    const copyRow = cat.data.find(p => p.productId === copy.id);
    assert.equal(origRow.status, 'Inactive');
    assert.equal(origRow.stock, 55);
    assert.equal(origRow.stockDisplay, '1 CT 5 pcs');
    assert.equal(copyRow.status, 'Active');
    assert.equal(copyRow.stock, 0);

    // Usage counts track BOTH base units AND conversion tier units across both products
    assert.equal(cat.allUnits.find(u => u.name === 'Piece').usageCount, 2);
    assert.equal(cat.allUnits.find(u => u.name === 'Box').usageCount, 2);
    assert.equal(cat.allUnits.find(u => u.name === 'Carton').usageCount, 2);
    assert.equal(cat.allCategories.find(c => c.name === 'Electrical').usageCount, 2);

    // Re-activate original
    assert.equal((await setOwnerProductStatus(h.scope, { token: h.token, productId: orig.id, status: 'Active' })).status, 'updated');
    cat = await readCleanOwnerCatalog(h.shopDb, { withMvpStock: true });
    assert.equal(cat.data.find(p => p.productId === orig.id).status, 'Active');

    h.assertIntegrity();
  } finally {
    h.close();
  }
});

test('T3 RED/GREEN: replay recovers opening stock without clobbering metadata, adjustOwnerProductStock is single-batch atomic, updateOwnerProduct CAS guards concurrent stock changes, and Stock History includes returns & vendor movements', async () => {
  const { createOwnerProduct } = await import('../src/db/m03-owner-product-create.js');
  const { addOwnerVendor, recordOwnerVendorEntry } = await import('../src/db/m03-owner-staff-vendors.js');
  const h = await openRealOwnerShopDb();
  const TODAY = new Date(Date.now() + 21_600_000).toISOString().slice(0, 10);
  try {
    const cs = h.seedOpenCashSession();
    const supId = h.seedSupplier({ name: 'T3 Supplier' });
    await addOwnerProductUnit(h.scope, { token: h.token, name: 'Piece', nameBn: 'পিস', shortName: 'pcs' });

    // 1. Replay recovery: simulate Batch 1 (createOwnerProduct) succeeding and Batch 2 failing before opening stock/metadata wrote.
    const opRecover = '99999999-9999-4999-8999-999999999101';
    const baseInput = {
      operationId: opRecover,
      name: 'Recovered Tile',
      brand: 'RAK',
      category: 'Uncategorized',
      unit: 'Piece',
      barcode: 'REC-01',
      purchasePrice: '30',
      sellingPrice: '40',
      stock: '0',
      minStock: '5',
      productType: 'Standard',
      components: [],
    };
    const coreOnly = await createOwnerProduct(h.scope, { token: h.token, ownerSubject: h.ownerSubject, input: baseInput });
    assert.equal(coreOnly.status, 'created');
    assert.equal(h.sqlite.prepare(`SELECT quantity_micro FROM owner_mvp_product_stock WHERE product_id=?`).get(coreOnly.id), undefined);

    // Retry via createOwnerProductWithMetadata with same operationId -> MUST recover opening stock (25) + Bangla name!
    const recovered = await createOwnerProductWithMetadata(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      input: { ...baseInput, stock: '25', nameBn: 'রিকভার্ড টাইলস' },
    });
    assert.equal(recovered.status, 'replayed');
    assert.equal(recovered.stock, 25);
    assert.equal(h.sqlite.prepare(`SELECT quantity_micro FROM owner_mvp_product_stock WHERE product_id=?`).get(coreOnly.id).quantity_micro, 25_000_000);
    assert.equal(h.sqlite.prepare(`SELECT name_bn FROM owner_product_metadata WHERE product_id=?`).get(coreOnly.id).name_bn, 'রিকভার্ড টাইলস');

    // Edit Bangla name, then replay same operationId again -> MUST NOT double-credit stock and MUST NOT clobber edited metadata!
    assert.equal((await updateOwnerProduct(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, productId: coreOnly.id,
      payload: { name: 'Recovered Tile', nameBn: 'আপডেটেড নাম', purchasePrice: '30', sellingPrice: '40', minStock: '5' },
    })).status, 'updated');
    const replayAgain = await createOwnerProductWithMetadata(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      input: { ...baseInput, stock: '25', nameBn: 'রিকভার্ড টাইলস' },
    });
    assert.equal(replayAgain.status, 'replayed');
    assert.equal(h.sqlite.prepare(`SELECT quantity_micro FROM owner_mvp_product_stock WHERE product_id=?`).get(coreOnly.id).quantity_micro, 25_000_000);
    assert.equal(h.sqlite.prepare(`SELECT name_bn FROM owner_product_metadata WHERE product_id=?`).get(coreOnly.id).name_bn, 'আপডেটেড নাম');

    // 2. adjustOwnerProductStock MUST run stock update + owner_stock_movements insert in ONE single db.batch() call (both + and -).
    let batchCount = 0;
    const countedScope = {
      ...h.scope,
      shopDb: {
        prepare: sql => h.shopDb.prepare(sql),
        batch: stmts => { batchCount += 1; return h.shopDb.batch(stmts); },
      },
    };
    const adjAdd = await adjustOwnerProductStock(countedScope, {
      token: h.token, ownerSubject: h.ownerSubject, productId: coreOnly.id, delta: 5, reason: 'Recount +5',
    });
    assert.equal(adjAdd.status, 'adjusted');
    assert.equal(adjAdd.stock, 30);
    assert.equal(batchCount, 1, 'Positive adjustOwnerProductStock must execute stock + movement in one db.batch()');

    batchCount = 0;
    const adjSub = await adjustOwnerProductStock(countedScope, {
      token: h.token, ownerSubject: h.ownerSubject, productId: coreOnly.id, delta: -4, reason: 'Damage -4', movementType: 'Damage',
    });
    assert.equal(adjSub.status, 'adjusted');
    assert.equal(adjSub.stock, 26);
    assert.equal(batchCount, 1, 'Negative adjustOwnerProductStock must execute stock + movement in one db.batch()');

    // Over-decrement must fail with conflict and log zero new movements.
    const movBeforeFail = h.sqlite.prepare(`SELECT COUNT(*) AS n FROM owner_stock_movements WHERE product_id=?`).get(coreOnly.id).n;
    const adjFail = await adjustOwnerProductStock(countedScope, {
      token: h.token, ownerSubject: h.ownerSubject, productId: coreOnly.id, delta: -999, reason: 'Overdraw',
    });
    assert.equal(adjFail.status, 'conflict');
    assert.equal(h.sqlite.prepare(`SELECT COUNT(*) AS n FROM owner_stock_movements WHERE product_id=?`).get(coreOnly.id).n, movBeforeFail);

    // Pre-auth oracle guard on adjustOwnerProductStock with parts + missing product + bad token -> 'denied' (not 'conflict').
    const badAuthAdj = await adjustOwnerProductStock(h.scope, {
      token: 'f'.repeat(64), ownerSubject: h.ownerSubject, productId: 'PRD-999999', parts: { Piece: 1 }, reason: 'Probe',
    });
    assert.equal(badAuthAdj.status, 'denied');

    // 3. updateOwnerProduct CAS guard: concurrent stock change between preflight read and batch MUST return 'conflict' without overwriting stock!
    let injectedRace = false;
    const racedScope = {
      ...h.scope,
      shopDb: {
        prepare(sql) {
          const stmt = h.shopDb.prepare(sql);
          if (!sql.includes('FROM owner_mvp_product_stock WHERE product_id=?')) return stmt;
          return {
            ...stmt,
            bind(...args) {
              const bound = stmt.bind(...args);
              return {
                ...bound,
                async first() {
                  const row = await bound.first();
                  if (!injectedRace) {
                    injectedRace = true;
                    // Simulate concurrent sale reducing stock from 26 -> 20 after updateOwnerProduct read 26!
                    h.sqlite.prepare(`UPDATE owner_mvp_product_stock SET quantity_micro=20000000 WHERE product_id=?`).run(coreOnly.id);
                  }
                  return row;
                },
              };
            },
          };
        },
        batch: stmts => h.shopDb.batch(stmts),
      },
    };
    const racedUpd = await updateOwnerProduct(racedScope, {
      token: h.token, ownerSubject: h.ownerSubject, productId: coreOnly.id,
      payload: { name: 'Recovered Tile Raced', purchasePrice: '30', sellingPrice: '40', minStock: '5', stock: '50' },
    });
    assert.equal(racedUpd.status, 'conflict', 'Concurrent stock mutation during updateOwnerProduct must fail closed with conflict');
    assert.equal(h.sqlite.prepare(`SELECT quantity_micro FROM owner_mvp_product_stock WHERE product_id=?`).get(coreOnly.id).quantity_micro, 20_000_000);

    // 4. Stock History completeness: includes Purchase Return (-), Batch Sales Return (+), and Vendor Issue (-) / Return Received (+).
    const pur = h.seedCreditPurchase({
      supplierId: supId, cashSequence: cs, date: TODAY,
      items: [{ productId: coreOnly.id, productName: 'Recovered Tile', unit: 'Piece', qtyMicro: 10_000_000, unitPricePaisa: 3000, sellPricePaisa: 4000, unitRevision: 0 }],
    });
    const sale = h.seedCashSale({
      cashSequence: cs, lotSequence: 1, productId: coreOnly.id, productName: 'Recovered Tile', unitName: 'Piece',
      qtyMicro: 5_000_000, unitPricePaisa: 4000,
    });
    assert.equal((await completeOwnerPurchaseReturn(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: { purchaseId: pur.purchaseId, refundMethod: 'Supplier Credit', date: TODAY, reason: 'Broken', items: [{ productId: coreOnly.id, quantity: 2, unitCost: 30 }] },
    })).status, 'created');
    assert.equal((await completeOwnerReturnBatch(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: { invoiceId: sale.invoiceId, refundMethod: 'Cash', date: TODAY, reason: 'Excess', items: [{ productId: coreOnly.id, quantity: 1, unitRefund: 40 }] },
    })).status, 'created');
    const vnd = await addOwnerVendor(h.scope, { token: h.token, payload: { name: 'Hist Vendor' } });
    assert.equal((await recordOwnerVendorEntry(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, vendorId: vnd.id,
      entryType: 'Vendor Issue', items: [{ productId: coreOnly.id, quantity: 3, unitValue: 40 }], entryDate: TODAY,
    })).status, 'created');
    assert.equal((await recordOwnerVendorEntry(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, vendorId: vnd.id,
      entryType: 'Vendor Return Received', items: [{ productId: coreOnly.id, quantity: 1, unitValue: 40 }], entryDate: TODAY,
    })).status, 'created');

    const hist = await readOwnerStockHistory(h.shopDb, { productId: coreOnly.id });
    assert.ok(hist.movements.some(m => m.type === 'Return' && m.qtyDelta === -2 && m.reference.startsWith('PRT-')), 'Stock history must include Purchase Returns (-2)');
    assert.ok(hist.movements.some(m => m.type === 'Return' && m.qtyDelta === 1 && m.reference.startsWith('SRB-')), 'Stock history must include Sales Return Batches (+1)');
    assert.ok(hist.movements.some(m => m.type === 'Vendor' && m.qtyDelta === -3 && m.reference.startsWith('VLE-')), 'Stock history must include Vendor Issue (-3)');
    assert.ok(hist.movements.some(m => m.type === 'Vendor' && m.qtyDelta === 1 && m.reference.startsWith('VLE-')), 'Stock history must include Vendor Return Received (+1)');

    h.assertIntegrity();
  } finally {
    h.close();
  }
});

test('T12 RED/GREEN: readOwnerStockHistory filters productId in SQL before LIMIT 300 on returns and vendor ledger', async () => {
  const { addOwnerVendor } = await import('../src/db/m03-owner-staff-vendors.js');
  const h = await openRealOwnerShopDb();
  try {
    h.seedProduct({ productId: 'PRD-000001', name: 'Target SKU', unit: 'Bag' });
    h.seedProduct({ productId: 'PRD-000002', name: 'High Volume SKU', unit: 'Bag' });
    const supId = h.seedSupplier({ name: 'T12 Supplier' });
    const vnd = await addOwnerVendor(h.scope, { token: h.token, payload: { name: 'T12 Vendor' } });
    assert.equal(vnd.status, 'created');

    const oldTs = 1_700_000_000_000;
    const p1Items = JSON.stringify([{ productId: 'PRD-000001', quantity: 2, unitCost: 100, lineTotal: 200 }]);
    const p2Items = JSON.stringify([{ productId: 'PRD-000002', quantity: 1, unitCost: 100, lineTotal: 100 }]);

    h.sqlite.prepare(`
      INSERT INTO owner_purchase_returns(return_id, purchase_sequence, supplier_id, return_date, refund_method, total_paisa, items_json, reason_text, notes_text, status, actor_id, created_at_ms)
      VALUES ('PRT-TARGET01', 1, ?, '2026-11-01', 'Supplier Credit', 20000, ?, 'Old target PR', '', 'Active', 'google:owner-test-1', ?)
    `).run(supId, p1Items, oldTs);
    h.sqlite.prepare(`
      INSERT INTO owner_return_batches(batch_id, invoice_id, return_date, refund_method, total_paisa, items_json, reason_text, status, actor_id, created_at_ms)
      VALUES ('SRB-TARGET01', 'INV-000001', '2026-11-01', 'Cash', 20000, ?, 'Old target SRB', 'Active', 'google:owner-test-1', ?)
    `).run(p1Items, oldTs);
    h.sqlite.prepare(`
      INSERT INTO owner_vendor_ledger(entry_id, vendor_id, entry_date, entry_type, amount_paisa, payment_method, bank_account_id, items_json, notes_text, status, actor_id, created_at_ms)
      VALUES ('VLE-TARGET01', ?, '2026-11-01', 'Vendor Issue', 20000, '', '', ?, 'Old target VLE', 'Active', 'google:owner-test-1', ?)
    `).run(vnd.id, p1Items, oldTs);

    const insPr = h.sqlite.prepare(`
      INSERT INTO owner_purchase_returns(return_id, purchase_sequence, supplier_id, return_date, refund_method, total_paisa, items_json, reason_text, notes_text, status, actor_id, created_at_ms)
      VALUES (?, 1, ?, '2026-11-29', 'Supplier Credit', 10000, ?, 'Noise', '', 'Active', 'google:owner-test-1', ?)
    `);
    const insSrb = h.sqlite.prepare(`
      INSERT INTO owner_return_batches(batch_id, invoice_id, return_date, refund_method, total_paisa, items_json, reason_text, status, actor_id, created_at_ms)
      VALUES (?, 'INV-000001', '2026-11-29', 'Cash', 10000, ?, 'Noise', 'Active', 'google:owner-test-1', ?)
    `);
    const insVle = h.sqlite.prepare(`
      INSERT INTO owner_vendor_ledger(entry_id, vendor_id, entry_date, entry_type, amount_paisa, payment_method, bank_account_id, items_json, notes_text, status, actor_id, created_at_ms)
      VALUES (?, ?, '2026-11-29', 'Vendor Issue', 10000, '', '', ?, 'Noise', 'Active', 'google:owner-test-1', ?)
    `);
    for (let i = 1; i <= 305; i++) {
      const id = String(i).padStart(6, '0');
      const ts = oldTs + i * 1000;
      insPr.run('PRT-NO' + id, supId, p2Items, ts);
      insSrb.run('SRB-NO' + id, p2Items, ts);
      insVle.run('VLE-NO' + id, vnd.id, p2Items, ts);
    }

    const hist = await readOwnerStockHistory(h.shopDb, { productId: 'PRD-000001' });
    assert.ok(hist.movements.some(m => m.reference === 'PRT-TARGET01'), 'Must not drop target SKU purchase return behind 305 other-SKU rows');
    assert.ok(hist.movements.some(m => m.reference === 'SRB-TARGET01'), 'Must not drop target SKU sales return batch behind 305 other-SKU rows');
    assert.ok(hist.movements.some(m => m.reference === 'VLE-TARGET01'), 'Must not drop target SKU vendor entry behind 305 other-SKU rows');
    assert.equal(hist.movements.length, 3);

    h.assertIntegrity();
  } finally {
    h.close();
  }
});
