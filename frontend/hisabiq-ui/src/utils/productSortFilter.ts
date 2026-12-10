import type { Product } from '../types/erp';

export type ProductSortKey =
  | 'created-desc'
  | 'created-asc'
  | 'name-asc'
  | 'name-desc'
  | 'stock-desc'
  | 'stock-asc'
  | 'price-desc'
  | 'price-asc'
  | 'value-desc'
  | 'value-asc';

export type ProductStatusFilter = 'all' | 'in' | 'low' | 'out' | 'active' | 'inactive';

export type ProductSortOption = {
  id: ProductSortKey;
  label: string;
  labelBn: string;
};

export const PRODUCT_SORT_OPTIONS: readonly ProductSortOption[] = [
  { id: 'created-desc', label: 'Created: Newest first', labelBn: 'নতুন আগে (তৈরির তারিখ)' },
  { id: 'created-asc', label: 'Created: Oldest first', labelBn: 'পুরোনো আগে (তৈরির তারিখ)' },
  { id: 'name-asc', label: 'Name: A → Z', labelBn: 'নাম: A → Z' },
  { id: 'name-desc', label: 'Name: Z → A', labelBn: 'নাম: Z → A' },
  { id: 'stock-desc', label: 'Stock: High → Low', labelBn: 'স্টক: বেশি → কম' },
  { id: 'stock-asc', label: 'Stock: Low → High', labelBn: 'স্টক: কম → বেশি' },
  { id: 'price-desc', label: 'Selling price: High → Low', labelBn: 'বিক্রয় মূল্য: বেশি → কম' },
  { id: 'price-asc', label: 'Selling price: Low → High', labelBn: 'বিক্রয় মূল্য: কম → বেশি' },
  { id: 'value-desc', label: 'Stock value: High → Low', labelBn: 'স্টক মূল্য: বেশি → কম' },
  { id: 'value-asc', label: 'Stock value: Low → High', labelBn: 'স্টক মূল্য: কম → বেশি' },
];

/**
 * Computes a deterministic creation rank for sorting by creation date.
 * Prefers explicit `createdAtMs` / `createdAt` from D1 receipts; falls back
 * to numeric ID sequence (e.g., `PRD-000125` -> `125`, `p12` -> `12`).
 */
export function productCreatedRank(product: Pick<Product, 'id' | 'createdAt' | 'createdAtMs'>, fallbackIndex = 0): number {
  if (typeof product.createdAtMs === 'number' && Number.isFinite(product.createdAtMs) && product.createdAtMs > 0) {
    return product.createdAtMs;
  }
  if (product.createdAt) {
    const parsed = Date.parse(product.createdAt);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  const match = /(\d+)(?!.*\d)/.exec(product.id);
  if (match) {
    const seq = Number(match[1]);
    if (Number.isFinite(seq)) return seq;
  }
  return fallbackIndex;
}

export function sortProducts<T extends Pick<Product, 'id' | 'name' | 'stock' | 'sellPrice' | 'purchasePrice' | 'createdAt' | 'createdAtMs'>>(
  products: readonly T[],
  sortKey: ProductSortKey,
  getStockValue: (product: T) => number = (p) => Math.max(0, p.stock) * p.purchasePrice,
): T[] {
  const indexed = products.map((product, index) => ({ product, index }));
  indexed.sort((a, b) => {
    const pa = a.product;
    const pb = b.product;
    let diff = 0;
    switch (sortKey) {
      case 'created-desc':
        diff = productCreatedRank(pb, b.index) - productCreatedRank(pa, a.index);
        break;
      case 'created-asc':
        diff = productCreatedRank(pa, a.index) - productCreatedRank(pb, b.index);
        break;
      case 'name-asc':
        diff = pa.name.localeCompare(pb.name, undefined, { numeric: true, sensitivity: 'base' });
        break;
      case 'name-desc':
        diff = pb.name.localeCompare(pa.name, undefined, { numeric: true, sensitivity: 'base' });
        break;
      case 'stock-desc':
        diff = pb.stock - pa.stock;
        break;
      case 'stock-asc':
        diff = pa.stock - pb.stock;
        break;
      case 'price-desc':
        diff = pb.sellPrice - pa.sellPrice;
        break;
      case 'price-asc':
        diff = pa.sellPrice - pb.sellPrice;
        break;
      case 'value-desc':
        diff = getStockValue(pb) - getStockValue(pa);
        break;
      case 'value-asc':
        diff = getStockValue(pa) - getStockValue(pb);
        break;
    }
    if (diff !== 0) return diff;
    return pa.name.localeCompare(pb.name, undefined, { numeric: true, sensitivity: 'base' });
  });
  return indexed.map((entry) => entry.product);
}

export function countActiveProductFilters(state: {
  category: string;
  brand: string;
  stockFilter: ProductStatusFilter;
}): number {
  let count = 0;
  if (state.category && state.category !== 'All') count += 1;
  if (state.brand && state.brand !== 'All') count += 1;
  if (state.stockFilter && state.stockFilter !== 'all') count += 1;
  return count;
}
