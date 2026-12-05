import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  applyWastageExact as backendWastage,
  computeOwnerTileLine,
  normalizeOwnerTileSpec,
  projectOwnerTileStock,
} from '../src/modules/m05-owner-tile-calculator.js';
import {
  applyWastageExact as frontendWastage,
  computeTileLine,
  formatTilePackLabel,
  formatTileSpecSummary,
  projectTileStock,
  TILE_SIZE_PRESETS,
} from '../frontend/hisabiq-ui/src/utils/tileMath.ts';

test('tileMath.ts matches m05-owner-tile-calculator.js to the exact piece, Sqft fraction, and paisa', () => {
  assert.ok(TILE_SIZE_PRESETS.length >= 6);
  for (const [req, wast] of [['100', '5'], ['35.50', '10'], ['240.25', '7.5'], ['18', '0']]) {
    assert.equal(frontendWastage(req, wast), backendWastage(req, wast));
  }

  const cases = [
    {
      spec: {
        length: '12', width: '8', dimensionUnit: 'in', piecesPerBox: 25,
        boxUnitName: 'Box', coveragePolicy: 'nominal', defaultFulfillment: 'loose',
        sellingPricingUnit: 'Sqft', sellingSqftPrice: 38,
      },
      requests: [
        { mode: 'area', requestedSqft: '35.50', fulfillment: 'loose', pricingUnit: 'Sqft' },
        { mode: 'area', requestedSqft: '35.50', fulfillment: 'box-only', pricingUnit: 'Sqft' },
        { mode: 'pack', boxes: 2, extraPieces: 3, pricingUnit: 'Sqft' },
        { mode: 'pack', boxes: 2, extraPieces: 3, pricingUnit: 'Box', unitRate: 100 },
        { mode: 'pack', boxes: 2, extraPieces: 3, pricingUnit: 'Pcs', unitRate: 25.5 },
      ],
    },
    {
      spec: {
        length: '24', width: '24', dimensionUnit: 'in', piecesPerBox: 4,
        boxUnitName: 'Box', coveragePolicy: 'nominal', defaultFulfillment: 'loose',
        sellingPricingUnit: 'Sqft', sellingSqftPrice: 85,
      },
      requests: [
        { mode: 'area', requestedSqft: '100', wastagePct: '5', fulfillment: 'loose', pricingUnit: 'Sqft' },
        { mode: 'area', requestedSqft: '100', wastagePct: '10', fulfillment: 'box-only', pricingUnit: 'Sqft' },
      ],
    },
    {
      spec: {
        length: '304.8', width: '203.2', dimensionUnit: 'mm', piecesPerBox: 25,
        boxUnitName: 'Carton', coveragePolicy: 'manufacturer', manufacturerSqftPerBox: '16.668',
        defaultFulfillment: 'loose', sellingPricingUnit: 'Sqft', sellingSqftPrice: 42,
      },
      requests: [
        { mode: 'pack', boxes: 18, extraPieces: 0, pricingUnit: 'Sqft' },
      ],
    },
  ];

  for (const { spec, requests } of cases) {
    const backendSpec = normalizeOwnerTileSpec(spec, 'Pcs');
    const frontendSpec = {
      ...spec,
      enabled: true,
      sellingSqftPricePaisa: Math.round(spec.sellingSqftPrice * 100),
    };

    const backStock = projectOwnerTileStock('T-PARITY', backendSpec, 53_000_000);
    const frontStock = projectTileStock(frontendSpec, 53);
    assert.deepEqual(frontStock, backStock);

    for (const req of requests) {
      const back = computeOwnerTileLine('T-PARITY', backendSpec, req);
      const front = computeTileLine(frontendSpec, req);
      assert.ok(front, `Expected valid frontend tile line for ${JSON.stringify(req)}`);
      assert.equal(front.pieces, back.pieces);
      assert.equal(front.boxes, back.snapshot.boxes);
      assert.equal(front.extraPieces, back.snapshot.extraPieces);
      assert.deepEqual(front.actualSqft, back.snapshot.actualSqft);
      assert.equal(front.displaySqft, back.snapshot.displaySqft);
      assert.equal(front.lineTotalPaisa, back.lineTotalPaisa);
      assert.equal(front.displayQuantityAmountDeltaMinor, back.snapshot.displayQuantityAmountDeltaMinor);
    }
  }

  assert.equal(formatTilePackLabel(6, 3, 'Box'), '6 Box + 3 Pcs');
  assert.equal(formatTilePackLabel(4, 0, 'Box'), '4 Box');
  assert.equal(formatTilePackLabel(0, 5, 'Box'), '5 Pcs');
  assert.match(
    formatTileSpecSummary({
      enabled: true, length: '24', width: '24', dimensionUnit: 'in', piecesPerBox: 4,
      boxUnitName: 'Box', coveragePolicy: 'nominal', defaultFulfillment: 'loose',
      sellingPricingUnit: 'Sqft', sellingSqftPrice: 85,
    }) || '',
    /24×24".*16\.00 Sqft\/Box.*৳85\/Sqft/,
  );
});

test('PR #1001 UI wiring: Product Tile Editor, Stock Display, POS Calculator, Live Store & Unified hisabiq_ui InvoiceDocument', () => {
  const otherOptions = readFileSync(new URL('../frontend/hisabiq-ui/src/components/products/form/OtherOptionsPanel.tsx', import.meta.url), 'utf8');
  const unitsTs = readFileSync(new URL('../frontend/hisabiq-ui/src/utils/units.ts', import.meta.url), 'utf8');
  const cartTable = readFileSync(new URL('../frontend/hisabiq-ui/src/components/pos/CartTable.tsx', import.meta.url), 'utf8');
  const liveStore = readFileSync(new URL('../frontend/hisabiq-ui/src/integration/shererp-live-store.ts', import.meta.url), 'utf8');
  const invoiceAdapter = readFileSync(new URL('../frontend/hisabiq-ui/src/documents/InvoiceDocument.tsx', import.meta.url), 'utf8');
  const invoiceDoc = readFileSync(new URL('../frontend/hisabiq-ui/src/settings/magic/invoice/InvoiceDocument.tsx', import.meta.url), 'utf8');
  const receiptPreview = readFileSync(new URL('../frontend/hisabiq-ui/src/components/brand/ReceiptPreview.tsx', import.meta.url), 'utf8');

  assert.match(otherOptions, /TileSettings/);
  assert.match(otherOptions, /pf-tile-toggle/);
  assert.match(unitsTs, /projectTileStock/);
  assert.match(cartTable, /TileQuantityControl/);
  assert.match(liveStore, /tileSpec/);
  assert.match(liveStore, /tileRequest/);
  assert.match(liveStore, /tileSnapshot/);
  assert.match(invoiceAdapter, /settings\/magic\/invoice\/InvoiceDocument/);
  assert.match(invoiceDoc, /data-invoice-tile-spec/);
  assert.match(invoiceDoc, /data-invoice-tile-qty/);
  assert.match(receiptPreview, /l\.tileSnapshot/);
});
