import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  PRODUCT_SORT_OPTIONS,
  countActiveProductFilters,
  productCreatedRank,
  sortProducts,
} from '../frontend/hisabiq-ui/src/utils/productSortFilter.ts';

const readRepo = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');

test('Wave 11B productCreatedRank prioritizes createdAtMs, then createdAt ISO, then numeric ID sequence', () => {
  assert.equal(productCreatedRank({ id: 'PRD-000001', createdAtMs: 1700000005000, createdAt: '2020-01-01T00:00:00Z' }, 0), 1700000005000);
  assert.equal(productCreatedRank({ id: 'PRD-000001', createdAt: '2026-10-20T10:00:00Z' }, 0), Date.parse('2026-10-20T10:00:00Z'));
  assert.equal(productCreatedRank({ id: 'PRD-000125' }, 0), 125);
  assert.equal(productCreatedRank({ id: 'p42' }, 0), 42);
  assert.equal(productCreatedRank({ id: 'custom-sku' }, 7), 7);
});

test('Wave 11B sortProducts orders products accurately by created date, name, stock, selling price, and stock value', () => {
  const sample = [
    { id: 'PRD-000002', name: 'Beta Valve', stock: 10, sellPrice: 300, purchasePrice: 200, createdAtMs: 1700000002000 },
    { id: 'PRD-000001', name: 'Alpha Pipe', stock: 50, sellPrice: 120, purchasePrice: 100, createdAtMs: 1700000001000 },
    { id: 'PRD-000003', name: 'Gamma Elbow', stock: 0, sellPrice: 500, purchasePrice: 400, createdAtMs: 1700000003000 },
  ];

  assert.deepEqual(sortProducts(sample, 'created-desc').map((p) => p.id), ['PRD-000003', 'PRD-000002', 'PRD-000001']);
  assert.deepEqual(sortProducts(sample, 'created-asc').map((p) => p.id), ['PRD-000001', 'PRD-000002', 'PRD-000003']);
  assert.deepEqual(sortProducts(sample, 'name-asc').map((p) => p.id), ['PRD-000001', 'PRD-000002', 'PRD-000003']);
  assert.deepEqual(sortProducts(sample, 'name-desc').map((p) => p.id), ['PRD-000003', 'PRD-000002', 'PRD-000001']);
  assert.deepEqual(sortProducts(sample, 'stock-desc').map((p) => p.id), ['PRD-000001', 'PRD-000002', 'PRD-000003']);
  assert.deepEqual(sortProducts(sample, 'stock-asc').map((p) => p.id), ['PRD-000003', 'PRD-000002', 'PRD-000001']);
  assert.deepEqual(sortProducts(sample, 'price-desc').map((p) => p.id), ['PRD-000003', 'PRD-000002', 'PRD-000001']);
  assert.deepEqual(sortProducts(sample, 'price-asc').map((p) => p.id), ['PRD-000001', 'PRD-000002', 'PRD-000003']);
  // Stock value: Alpha=5000, Beta=2000, Gamma=0
  assert.deepEqual(sortProducts(sample, 'value-desc').map((p) => p.id), ['PRD-000001', 'PRD-000002', 'PRD-000003']);
  assert.deepEqual(sortProducts(sample, 'value-asc').map((p) => p.id), ['PRD-000003', 'PRD-000002', 'PRD-000001']);
  assert.equal(PRODUCT_SORT_OPTIONS.length, 10);
});

test('Wave 11B countActiveProductFilters counts category, brand, and status filters accurately', () => {
  assert.equal(countActiveProductFilters({ category: 'All', brand: 'All', stockFilter: 'all' }), 0);
  assert.equal(countActiveProductFilters({ category: 'Plumbing', brand: 'All', stockFilter: 'all' }), 1);
  assert.equal(countActiveProductFilters({ category: 'Plumbing', brand: 'RFL', stockFilter: 'low' }), 3);
});

test('Wave 11B wires D1 createdAtMs readback, live-store mapping, and Products Filters + Sort UI', () => {
  const catalogRead = readRepo('src/db/m03-owner-catalog-read.js');
  assert.match(catalogRead, /LEFT JOIN owner_product_create_receipts pcr/);
  assert.match(catalogRead, /COALESCE\(pcr\.created_at_ms,0\) AS createdAtMs/);

  const liveStore = readRepo('frontend/hisabiq-ui/src/integration/shererp-live-store.ts');
  assert.match(liveStore, /createdAtMs\s*=\s*num\(r\.createdAtMs/);

  const productsPage = readRepo('frontend/hisabiq-ui/src/pages/Products.tsx');
  assert.match(productsPage, /data-products-filters-trigger/);
  assert.match(productsPage, /data-products-filters-panel/);
  assert.match(productsPage, /data-products-sort-trigger/);
  assert.match(productsPage, /data-products-sort-panel/);
  assert.match(productsPage, /sortProducts\(matched,\s*sortBy/);
  // Wave 12: Compact Purchases-style collapsible filter bar with Filter funnel icon, themed FormSelect dropdowns, and no duplicate inline pills
  assert.match(productsPage, /<Filter className="size-4"/);
  assert.match(productsPage, /<FormSelect[\s\S]*aria-label=\{pl\('Category'\)\}/);
  assert.match(productsPage, /<RotateCcw className="size-4"/);
  assert.doesNotMatch(productsPage, /role="radiogroup"\s+aria-label=\{pl\("Stock filter"\)\}/);
  assert.doesNotMatch(productsPage, /aria-pressed=\{category === c\}/);
});
