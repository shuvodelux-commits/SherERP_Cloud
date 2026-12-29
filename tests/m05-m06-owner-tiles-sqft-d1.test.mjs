import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { openRealOwnerShopDb } from './fixtures/m03-owner-real-sqlite-harness.mjs';
import {
  applyWastageExact,
  computeOwnerTileLine,
  normalizeOwnerTileSpec,
  projectOwnerTileStock,
} from '../src/modules/m05-owner-tile-calculator.ts';
import {
  addOwnerProductCategory,
  addOwnerProductUnit,
  createOwnerProductWithMetadata,
  updateOwnerProduct,
} from '../src/db/m03-owner-products-master.ts';
import { readCleanOwnerCatalog } from '../src/db/m03-owner-catalog-read.ts';
import {
  postOwnerFullSaleV2,
  readOwnerFullSalesV2,
} from '../src/db/m03-owner-full-transactions-v2.ts';
import {
  convertOwnerQuotationToSaleV2,
  readOwnerQuotations,
  saveOwnerQuotation,
} from '../src/db/m06-owner-quotations.ts';
import { loadShopBootstrapSql } from '../scripts/build-admin-control-deploy.mjs';

const EXTRA_MIGRATIONS = [
  'staging-migrations/shop-owner-write/0027_owner_products_bilingual_and_units.sql',
  'staging-migrations/shop-owner-write/0030_owner_staff_auth_sessions.sql',
  'staging-migrations/shop-owner-write/0031_owner_warranty_and_serials.sql',
  'staging-migrations/shop-owner-write/0032_owner_import_and_purchase_drafts.sql',
  'staging-migrations/shop-owner-write/0033_owner_audit_recycle_and_alerts.sql',
  'staging-migrations/shop-owner-write/0034_owner_full_transactions_v2.sql',
  'staging-migrations/shop-owner-write/0035_owner_quotations_and_cheques.sql',
  'staging-migrations/shop-owner-write/0036_owner_tile_measurements.sql',
];

async function openTileShop() {
  const h = await openRealOwnerShopDb();
  for (const file of EXTRA_MIGRATIONS) {
    const sql = readFileSync(file, 'utf8');
    h.sqlite.exec(sql);
    // Verify idempotency on re-apply
    h.sqlite.exec(sql);
  }
  return h;
}

test('Owner Tile Calculator: exact BigInt wastage, 8x12/12x24/24x24, loose vs box-only, manufacturer coverage & Sqft/Box/Pcs pricing', () => {
  assert.equal(applyWastageExact('100', '5'), '105');
  assert.equal(applyWastageExact('35.50', '10'), '39.05');
  assert.throws(() => applyWastageExact('0', '5'));
  assert.throws(() => applyWastageExact('10', '101'));

  const spec8x12 = normalizeOwnerTileSpec({
    length: '12',
    width: '8',
    dimensionUnit: 'in',
    piecesPerBox: 25,
    boxUnitName: 'Box',
    coveragePolicy: 'nominal',
    defaultFulfillment: 'loose',
    sellingPricingUnit: 'Sqft',
    sellingSqftPrice: 38,
  }, 'Pcs');

  // 8x12" => 2/3 Sqft/pc; 35.50 Sqft loose => ceil(35.50 / (2/3)) = 54 pcs = 2 Box + 4 Pcs = 36.00 Sqft
  const looseCalc = computeOwnerTileLine('T-8X12', spec8x12, {
    mode: 'area',
    requestedSqft: '35.50',
    fulfillment: 'loose',
  });
  assert.equal(looseCalc.pieces, 54);
  assert.equal(looseCalc.qtyMicro, 54_000_000);
  assert.equal(looseCalc.snapshot.boxes, 2);
  assert.equal(looseCalc.snapshot.extraPieces, 4);
  assert.equal(looseCalc.snapshot.displaySqft, '36.00');
  assert.equal(looseCalc.lineTotalPaisa, 136800); // 36 * 38 = 1368.00 Tk

  // Same 35.50 Sqft in box-only => 3 Boxes = 75 Pcs = 50.00 Sqft => 1900.00 Tk
  const boxOnlyCalc = computeOwnerTileLine('T-8X12', spec8x12, {
    mode: 'area',
    requestedSqft: '35.50',
    fulfillment: 'box-only',
  });
  assert.equal(boxOnlyCalc.pieces, 75);
  assert.equal(boxOnlyCalc.snapshot.boxes, 3);
  assert.equal(boxOnlyCalc.snapshot.extraPieces, 0);
  assert.equal(boxOnlyCalc.snapshot.displaySqft, '50.00');
  assert.equal(boxOnlyCalc.lineTotalPaisa, 190000);

  // 24x24" (4 Pcs/Box = 16 Sqft/Box), 100 Sqft + 5% wastage = 105 Sqft => ceil(105/4) = 27 pcs = 6 Box + 3 Pcs = 108.00 Sqft
  const spec24 = normalizeOwnerTileSpec({
    length: '24',
    width: '24',
    dimensionUnit: 'in',
    piecesPerBox: 4,
    sellingPricingUnit: 'Sqft',
    sellingSqftPrice: 85,
  }, 'Pcs');
  const wasteCalc = computeOwnerTileLine('T-24X24', spec24, {
    mode: 'area',
    requestedSqft: '100',
    wastagePct: '5',
    fulfillment: 'loose',
  });
  assert.equal(wasteCalc.pieces, 27);
  assert.equal(wasteCalc.snapshot.boxes, 6);
  assert.equal(wasteCalc.snapshot.extraPieces, 3);
  assert.equal(wasteCalc.snapshot.effectiveRequestedSqft, '105');
  assert.equal(wasteCalc.snapshot.displaySqft, '108.00');
  assert.equal(wasteCalc.lineTotalPaisa, 918000); // 108 * 85 = 9180.00 Tk

  // Pack mode: 2 Box + 3 Pcs of 8x12" = 53 Pcs = 106/3 Sqft @ 38/Sqft = 1342.67 Tk (134267 paisa)
  const packCalc = computeOwnerTileLine('T-8X12', spec8x12, {
    mode: 'pack',
    boxes: 2,
    extraPieces: 3,
    pricingUnit: 'Sqft',
  });
  assert.equal(packCalc.pieces, 53);
  assert.equal(packCalc.snapshot.displaySqft, '35.33');
  assert.equal(packCalc.lineTotalPaisa, 134267);
  assert.equal(packCalc.snapshot.displayQuantityAmountDeltaMinor, 13);

  // Reject non-Pcs base unit
  assert.throws(() => normalizeOwnerTileSpec({ length: '12', width: '12', piecesPerBox: 10 }, 'Kg'), /Pcs/i);

  // Stock projection
  const stockView = projectOwnerTileStock('T-24X24', spec24, 27_000_000);
  assert.equal(stockView.boxes, 6);
  assert.equal(stockView.extraPieces, 3);
  assert.equal(stockView.displaySqft, '108.00');
  assert.equal(stockView.sqftPerBoxDisplay, '16.00');
  assert.equal(stockView.sqftPerPieceDisplay, '4.00');
});

test('D1 Tile Lifecycle: Product tileSpec CRUD, Catalog tileStock, V2 Sale Sqft FIFO deduction, and Quotation -> V2 Sale snapshot invariance', async () => {
  const h = await openTileShop();
  try {
    const cusId = h.seedCustomer({ name: 'Padma Ceramics Buyer' });
    h.seedOpenCashSession();
    await addOwnerProductCategory(h.scope, { token: h.token, name: 'Tiles', nameBn: 'টাইলস' });
    await addOwnerProductUnit(h.scope, { token: h.token, name: 'Pcs', nameBn: 'পিস', shortName: 'Pcs' });

    // 1. Create Tile Product with opening stock (100 Pcs = 25 Boxes = 400.00 Sqft for 24x24")
    const created = await createOwnerProductWithMetadata(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      input: {
        operationId: '22222222-2222-4222-8222-222222222001',
        name: 'Star Ceramics 24x24 Floor Tile',
        nameBn: 'স্টার সিরামিকস ২৪x২৪ ফ্লোর টাইলস',
        category: 'Tiles',
        unit: 'Pcs',
        purchasePrice: '280',
        sellingPrice: '340',
        stock: '100',
        minStock: '16',
        productType: 'Standard',
        components: [],
        tileSpec: {
          length: '24',
          width: '24',
          dimensionUnit: 'in',
          piecesPerBox: 4,
          boxUnitName: 'Box',
          coveragePolicy: 'nominal',
          defaultFulfillment: 'loose',
          sellingPricingUnit: 'Sqft',
          sellingSqftPrice: 85,
          purchaseSqftPrice: 70,
        },
      },
    });
    assert.equal(created.status, 'created');
    assert.equal(created.tileSpec.piecesPerBox, 4);
    assert.equal(created.tileSpec.sellingSqftPrice, 85);

    // 2. Catalog read returns tileSpec & projected tileStock (25 Box + 0 Pcs = 400.00 Sqft)
    const cat = await readCleanOwnerCatalog(h.scope.shopDb, { withMvpStock: true });
    const tileProd = cat.data.find(p => p.productId === created.id);
    assert.ok(tileProd, 'Tile product must appear in catalog');
    assert.equal(tileProd.tileSpec.length, '24');
    assert.equal(tileProd.tileStock.boxes, 25);
    assert.equal(tileProd.tileStock.extraPieces, 0);
    assert.equal(tileProd.tileStock.displaySqft, '400.00');

    // 3. Post V2 Sale using Sqft area + 5% wastage (100 Sqft + 5% = 105 -> 27 Pcs = 108.00 Sqft @ 85 = 9180 Tk)
    const saleRes = await postOwnerFullSaleV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'op-tile-sale-001',
        date: '2026-12-05',
        customerId: cusId,
        customerName: 'Padma Ceramics Buyer',
        paid: 9180,
        paymentMethod: 'Cash',
        items: [
          {
            productId: created.id,
            name: 'Star Ceramics 24x24 Floor Tile',
            tileRequest: {
              mode: 'area',
              requestedSqft: '100',
              wastagePct: '5',
              fulfillment: 'loose',
              pricingUnit: 'Sqft',
            },
          },
        ],
      },
    });
    assert.equal(saleRes.status, 'created');
    assert.equal(saleRes.total, 9180);

    // Verify exact integer Pcs deducted from stock: 100 - 27 = 73 Pcs (18 Box + 1 Pcs = 292.00 Sqft)
    const stockAfterSale = h.sqlite.prepare('SELECT quantity_micro FROM owner_mvp_product_stock WHERE product_id = ?').get(created.id);
    assert.equal(stockAfterSale.quantity_micro, 73_000_000);

    const sales = await readOwnerFullSalesV2(h.scope.shopDb, 10);
    const savedSale = sales.find(s => s.invoiceId === saleRes.invoiceId);
    assert.ok(savedSale);
    assert.equal(savedSale.items[0].qty, 27);
    assert.equal(savedSale.items[0].unit, 'Pcs');
    assert.equal(savedSale.items[0].lineTotal, 9180);
    assert.equal(savedSale.items[0].tileSnapshot.displaySqft, '108.00');
    assert.equal(savedSale.items[0].tileSnapshot.boxes, 6);
    assert.equal(savedSale.items[0].tileSnapshot.extraPieces, 3);
    assert.equal(savedSale.items[0].tileSnapshot.wastagePct, 5);

    // 4. Create Quotation by Sqft (box-only: 50 Sqft => ceil(50/16)=4 Boxes = 16 Pcs = 64.00 Sqft @ 85 = 5440 Tk)
    const quoteRes = await saveOwnerQuotation(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        number: 'QT-TILE-001',
        date: '2026-12-05',
        validUntil: '2026-12-20',
        partyId: cusId,
        customerName: 'Padma Ceramics Buyer',
        lines: [
          {
            productId: created.id,
            name: 'Star Ceramics 24x24 Floor Tile',
            tileRequest: {
              mode: 'area',
              requestedSqft: '50',
              fulfillment: 'box-only',
              pricingUnit: 'Sqft',
            },
          },
        ],
      },
    });
    assert.equal(quoteRes.status, 'created');
    assert.equal(quoteRes.total, 5440);

    const quotes = await readOwnerQuotations(h.scope.shopDb, 10);
    const savedQuote = quotes.find(q => q.id === quoteRes.quoteId);
    assert.equal(savedQuote.lines[0].quantity, 16);
    assert.equal(savedQuote.lines[0].tileSnapshot.boxes, 4);
    assert.equal(savedQuote.lines[0].tileSnapshot.displaySqft, '64.00');

    // 5. Update product tileSpec price to 95/Sqft AFTER quotation was issued
    const updRes = await updateOwnerProduct(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      productId: created.id,
      payload: {
        name: 'Star Ceramics 24x24 Floor Tile',
        category: 'Tiles',
        purchasePrice: '280',
        sellingPrice: '380',
        minStock: '16',
        tileSpec: {
          length: '24',
          width: '24',
          dimensionUnit: 'in',
          piecesPerBox: 4,
          sellingPricingUnit: 'Sqft',
          sellingSqftPrice: 95,
        },
      },
    });
    assert.equal(updRes.status, 'updated');

    // 6. Convert Quotation -> V2 Sale must preserve exact quoted 5440 Tk, 16 Pcs, and 85/Sqft tileSnapshot
    const convRes = await convertOwnerQuotationToSaleV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      quoteId: quoteRes.quoteId,
      payload: { date: '2026-12-10', paid: 5440, paymentMethod: 'Cash' },
    });
    assert.equal(convRes.status, 'converted');
    assert.equal(convRes.total, 5440);

    const salesAfterConv = await readOwnerFullSalesV2(h.scope.shopDb, 10);
    const convSale = salesAfterConv.find(s => s.invoiceId === convRes.invoiceId);
    assert.equal(convSale.items[0].qty, 16);
    assert.equal(convSale.items[0].lineTotal, 5440);
    assert.equal(convSale.items[0].tileSnapshot.unitRate, 85);
    assert.equal(convSale.items[0].tileSnapshot.boxes, 4);
    assert.equal(convSale.items[0].tileSnapshot.displaySqft, '64.00');

    // Stock now 73 - 16 = 57 Pcs
    const stockFinal = h.sqlite.prepare('SELECT quantity_micro FROM owner_mvp_product_stock WHERE product_id = ?').get(created.id);
    assert.equal(stockFinal.quantity_micro, 57_000_000);

    // 7. Bootstrap SQL automatically includes 0036_owner_tile_measurements.sql
    const boot = await loadShopBootstrapSql();
    assert.ok(boot.schemaSql.some(s => s.includes('owner_product_tile_specs')));
    assert.ok(boot.upgradeSql.some(s => s.includes('owner_v2_sale_line_tiles')));
  } finally {
    h.close();
  }
});
