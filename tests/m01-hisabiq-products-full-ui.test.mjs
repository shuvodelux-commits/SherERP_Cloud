import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  COLUMN_DEFINITIONS,
  LOCKED_COLUMNS,
  formatCompoundStockDisplay,
  formatUnitSummary,
  computeProductsSummary,
  buildProductsCsv,
} from '../src/ui/hisabiq/product-table.mjs';

test('Slice 2 RED/GREEN: compound stock formatter renders "1 Box 5 pcs", 3-tier "1 CT 1 Box 5 pcs", and custom short names', () => {
  const unitMetaMap = new Map([
    ['piece', { name: 'Piece', nameBn: 'পিস', shortName: 'pcs' }],
    ['box', { name: 'Box', nameBn: 'বক্স', shortName: 'Box' }],
    ['carton', { name: 'Carton', nameBn: 'কার্টন', shortName: 'CT' }],
  ]);
  const product = {
    'Product ID': 'PRD-000001',
    'Product Name': 'RAK Floor Tile 16x16',
    'Product Name BN': 'আরএকে ফ্লোর টাইলস ১৬x১৬',
    Unit: 'Piece',
    'Unit Short Name': 'pcs',
    'Current Stock': 17,
    'Minimum Stock': 12,
    'Purchase Price': '30',
    'Selling Price': '38',
    Status: 'Active',
    'Unit Config': {
      stockViewUnit: 'Box',
      conversions: [
        { unitName: 'Box', relationQty: 12, relationUnitName: 'Piece', factorToBase: 12, sellingPriceOverride: '440' },
        { unitName: 'Carton', relationQty: 10, relationUnitName: 'Box', factorToBase: 120, sellingPriceOverride: '4300' },
      ],
    },
  };

  assert.equal(formatCompoundStockDisplay(product, 17, unitMetaMap), '1 Box 5 pcs');
  assert.equal(formatCompoundStockDisplay(product, 12, unitMetaMap), '1 Box');
  assert.equal(formatCompoundStockDisplay(product, 5, unitMetaMap), '5 pcs');
  assert.equal(formatCompoundStockDisplay(product, 0, unitMetaMap), '0 pcs');
  assert.equal(formatCompoundStockDisplay(product, -17, unitMetaMap), '-1 Box 5 pcs');

  const ctProduct = {
    ...product,
    'Unit Config': { ...product['Unit Config'], stockViewUnit: 'Carton' },
  };
  assert.equal(formatCompoundStockDisplay(ctProduct, 137, unitMetaMap), '1 CT 1 Box 5 pcs');

  const unitSummary = formatUnitSummary(product, unitMetaMap);
  assert.equal(unitSummary.primary, 'Box / Piece');
  assert.match(unitSummary.conversionText, /1 Box = 12 pcs/);
  assert.equal(unitSummary.stockViewUnit, 'Box');
});

test('Slice 2 RED/GREEN: summary cards and CSV export include bilingual names, short unit names, and stock value', () => {
  const rows = [
    { 'Product ID': 'P1', 'Product Name': 'Tile A', 'Product Name BN': 'টাইলস এ', Category: 'Tiles', 'Category Name BN': 'টাইলস', Unit: 'Piece', 'Unit Short Name': 'pcs', 'Current Stock': 17, 'Minimum Stock': 12, 'Purchase Price': '30', 'Selling Price': '38', Status: 'Active', 'Stock Display': '1 Box 5 pcs' },
    { 'Product ID': 'P2', 'Product Name': 'Switch', Category: 'Electrical', Unit: 'Pcs', 'Current Stock': 2, 'Minimum Stock': 5, 'Purchase Price': '20', 'Selling Price': '35', Status: 'Active' },
    { 'Product ID': 'P3', 'Product Name': 'Motor', Category: 'Electrical', Unit: 'Pcs', 'Current Stock': 0, 'Minimum Stock': 2, 'Purchase Price': '5000', 'Selling Price': '6500', Status: 'Active' },
    { 'Product ID': 'P4', 'Product Name': 'Archived', Category: 'Steel', Unit: 'Pcs', 'Current Stock': 0, 'Minimum Stock': 1, 'Purchase Price': '100', 'Selling Price': '150', Status: 'Inactive' },
  ];
  const summary = computeProductsSummary(rows);
  assert.equal(summary.total, 4);
  assert.equal(summary.active, 3);
  assert.equal(summary.lowStock, 1);
  assert.equal(summary.outOfStock, 1);
  assert.equal(summary.stockValue, 17 * 30 + 2 * 20);

  const csv = buildProductsCsv(rows);
  assert.match(csv, /Bangla name/);
  assert.match(csv, /টাইলস এ/);
  assert.match(csv, /1 Box 5 pcs/);
  assert.deepEqual(COLUMN_DEFINITIONS.map(c => c.id), ['index', 'product', 'category', 'stock', 'stockValue', 'unit', 'purchase', 'selling', 'status']);
  assert.deepEqual(LOCKED_COLUMNS, ['product', 'stock', 'selling']);
});

test('Slice 2 RED/GREEN: build-owner-frontend wires bilingual bootstrap fields and all new Slice 1 product endpoints', () => {
  const builder = readFileSync(new URL('../scripts/build-owner-frontend.mjs', import.meta.url), 'utf8');
  for (const endpoint of [
    '/api/owner/products/create',
    '/api/owner/products/categories/update',
    '/api/owner/products/units/update',
    '/api/owner/products/lots',
    '/api/owner/products/history',
  ]) {
    assert.ok(builder.includes(endpoint), 'Missing frontend bridge for ' + endpoint);
  }
  for (const field of ['Product Name BN', 'Category Name BN', 'Unit Name BN', 'Unit Short Name', 'Stock Display', 'Unit Config']) {
    assert.ok(builder.includes(field), 'Missing enriched bootstrap field: ' + field);
  }
});

test('T5 RED/GREEN: buildProductsCsv neutralizes formula injection, delete modal uses atomic clearStock, and unit editor preserves fractional stock when untouched', () => {
  const dangerous = [
    {
      'Product ID': 'PRD-000001',
      'Product Name': '=HYPERLINK("http://evil.example","Click")',
      'Product Name BN': '+SUM(A1:A2)',
      Barcode: '-10+20',
      Category: '@SUM(1,2)',
      Brand: '\t=1+1',
      Unit: 'Piece',
      'Current Stock': 5,
      'Minimum Stock': 1,
      'Purchase Price': '10',
      'Selling Price': '15',
      Status: 'Active',
    },
  ];
  const csv = buildProductsCsv(dangerous);
  const dataRow = csv.split('\r\n')[1];
  assert.match(dataRow, /'=HYPERLINK/);
  assert.match(dataRow, /'\+SUM\(A1:A2\)/);
  assert.match(dataRow, /'-10\+20/);
  assert.match(dataRow, /'@SUM\(1,2\)/);
  assert.match(dataRow, /'\t=1\+1/);

  const tableSrc = readFileSync(new URL('../src/ui/hisabiq/product-table.mjs', import.meta.url), 'utf8');
  const deleteModalFn = tableSrc.slice(tableSrc.indexOf('function openDeleteProductModal'));
  const deleteModalBody = deleteModalFn.slice(0, deleteModalFn.indexOf('function openDetailsModal'));
  assert.doesNotMatch(deleteModalBody, /serverCall\(\s*'adjustStock'/, 'Delete product modal must never call adjustStock before deleteProduct (risk of wiping stock on 409)');
  assert.match(deleteModalBody, /clearStock/, 'Delete product modal must pass atomic clearStock option to deleteProduct');

  const unitEditorSrc = readFileSync(new URL('../src/ui/hisabiq/add-product-unit-editor.mjs', import.meta.url), 'utf8');
  assert.match(unitEditorSrc, /stockDirty/, 'Unit editor must track stockDirty so untouched fractional stock is preserved on edit');
});
