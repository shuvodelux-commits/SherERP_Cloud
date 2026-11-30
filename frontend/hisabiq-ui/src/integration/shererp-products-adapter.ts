/**
 * SherERP Live Products & Inventory Read Adapter (`/api/owner/catalog` + `/api/owner/products/lots`)
 * with Offline IndexedDB Snapshot Caching.
 *
 * - Uses HttpOnly cookie auth (`credentials: 'same-origin'`) with zero URL query parameters.
 * - Persists verified online snapshots into IndexedDB (`snapshots['products_catalog']`).
 * - Restores cached products & FIFO stock lots transparently when offline.
 * - Fails closed on `401`/`403` without serving stale cached data.
 */
import {
  getBrowserOfflineDb,
  type SherErpOfflineDb,
} from './shererp-offline-db.ts';

export const PRODUCTS_SNAPSHOT_KEY = 'products_catalog';

export interface SherErpCatalogProduct {
  readonly productId: string;
  readonly name: string;
  readonly nameBn: string;
  readonly sku: string;
  readonly barcode: string;
  readonly category: string;
  readonly brand: string;
  readonly unit: string;
  readonly listedPrice: number;
  readonly savedPurchasePrice: number | null;
  readonly stock: number;
  readonly minStock: number;
  readonly status: string;
  readonly productType: string;
  readonly isLowStock: boolean;
}

export interface SherErpStockLot {
  readonly lotId: string;
  readonly productId: string;
  readonly productName: string;
  readonly purchaseId: string;
  readonly purchasedOn: string;
  readonly receivedQty: number;
  readonly remainingQty: number;
  readonly unitCost: number | null;
  readonly sellPrice: number | null;
}

export interface SherErpProductsSummary {
  readonly totalProducts: number;
  readonly activeProducts: number;
  readonly lowStockCount: number;
  readonly totalStockUnits: number;
  readonly totalStockValue: number;
}

export interface SherErpProductsPayload {
  readonly products: readonly SherErpCatalogProduct[];
  readonly lots: readonly SherErpStockLot[];
  readonly lotsAvailable: boolean;
  readonly categories: readonly string[];
  readonly units: readonly string[];
  readonly brands: readonly string[];
  readonly summary: SherErpProductsSummary;
}

export type ProductsDataSource =
  | 'live'
  | 'offline-cache'
  | 'empty-offline'
  | 'unauthorized'
  | 'error';

export interface SherErpProductsResult {
  readonly source: ProductsDataSource;
  readonly data: SherErpProductsPayload | null;
  readonly updatedAtMs: number | null;
  readonly error?: string;
}

export interface FetchSherErpProductsOptions {
  readonly db?: SherErpOfflineDb;
  readonly fetchImpl?: typeof fetch;
  readonly isOnline?: () => boolean;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : value == null ? '' : String(value).trim();
}

function finiteNumber(value: unknown, fallback = 0): number {
  if (value === null || value === undefined || value === '') return fallback;
  const num = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(num) ? num : fallback;
}

function optionalNumber(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const num = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(num) ? num : null;
}

function uniqueSortedStrings(values: readonly string[]): string[] {
  return Array.from(new Set(values.map(v => v.trim()).filter(Boolean))).sort((a, b) =>
    a.localeCompare(b),
  );
}

export function computeProductsSummary(
  products: readonly SherErpCatalogProduct[],
): SherErpProductsSummary {
  let activeProducts = 0;
  let lowStockCount = 0;
  let totalStockUnits = 0;
  let totalStockValue = 0;

  for (const item of products) {
    const isInactive = item.status.toLowerCase() === 'inactive';
    if (!isInactive) {
      activeProducts += 1;
      if (item.isLowStock) lowStockCount += 1;
      totalStockUnits += item.stock;
      const unitValuation = item.savedPurchasePrice ?? item.listedPrice;
      if (item.stock > 0 && unitValuation > 0) {
        totalStockValue += item.stock * unitValuation;
      }
    }
  }

  return {
    totalProducts: products.length,
    activeProducts,
    lowStockCount,
    totalStockUnits: Math.round(totalStockUnits * 1000) / 1000,
    totalStockValue: Math.round(totalStockValue * 100) / 100,
  };
}

export function normalizeSherErpCatalog(raw: unknown): {
  products: SherErpCatalogProduct[];
  categories: string[];
  units: string[];
  brands: string[];
} {
  const outer = asRecord(raw);
  const rawList = Array.isArray(raw)
    ? raw
    : Array.isArray(outer?.data)
      ? outer.data
      : Array.isArray(asRecord(outer?.data)?.products)
        ? (asRecord(outer?.data)!.products as unknown[])
        : [];

  const products: SherErpCatalogProduct[] = [];
  for (const entry of rawList) {
    const rec = asRecord(entry);
    if (!rec) continue;
    const productId = asString(rec.productId ?? rec.product_id ?? rec.id);
    const name = asString(rec.name ?? rec.productName ?? rec.product_name);
    if (!productId && !name) continue;

    const status = asString(rec.status) || 'Active';
    const stock =
      rec.stock !== undefined && rec.stock !== null && rec.stock !== ''
        ? finiteNumber(rec.stock)
        : rec.currentStock !== undefined && rec.currentStock !== null && rec.currentStock !== ''
          ? finiteNumber(rec.currentStock)
          : finiteNumber(rec.stockAtBackup);
    const minStock = finiteNumber(rec.minStock ?? rec.minimumStock ?? rec.minimum_stock_text, 0);
    const listedPrice = finiteNumber(rec.listedPrice ?? rec.sellingPrice ?? rec.selling_price_text, 0);
    const savedPurchasePrice = optionalNumber(
      rec.savedPurchasePrice ?? rec.purchasePrice ?? rec.purchase_price_text,
    );
    const isInactive = status.toLowerCase() === 'inactive';
    const isLowStock = !isInactive && ((minStock > 0 && stock <= minStock) || stock <= 0);

    products.push({
      productId: productId || name,
      name: name || productId,
      nameBn: asString(rec.nameBn ?? rec.name_bn),
      sku: asString(rec.sku ?? rec.skuCode),
      barcode: asString(rec.barcode ?? rec.barcode_text),
      category: asString(rec.category ?? rec.categoryName ?? rec.category_name),
      brand: asString(rec.brand ?? rec.brandName ?? rec.brand_name),
      unit: asString(rec.unit ?? rec.baseUnit ?? rec.base_unit_name) || 'pcs',
      listedPrice,
      savedPurchasePrice,
      stock,
      minStock,
      status,
      productType: asString(rec.productType ?? rec.product_type_text) || 'Standard',
      isLowStock,
    });
  }

  const extraMeta = (key: string): string[] => {
    const arr = outer?.[key];
    if (!Array.isArray(arr)) return [];
    return arr
      .map(item => (typeof item === 'string' ? item : asString(asRecord(item)?.name)))
      .filter(Boolean);
  };

  return {
    products,
    categories: uniqueSortedStrings([...products.map(p => p.category), ...extraMeta('categories')]),
    units: uniqueSortedStrings([...products.map(p => p.unit), ...extraMeta('units')]),
    brands: uniqueSortedStrings([...products.map(p => p.brand), ...extraMeta('brands')]),
  };
}

export function normalizeSherErpStockLots(raw: unknown): SherErpStockLot[] {
  const outer = asRecord(raw);
  const dataRec = asRecord(outer?.data);
  const rawLots = Array.isArray(raw)
    ? raw
    : Array.isArray(dataRec?.lots)
      ? (dataRec!.lots as unknown[])
      : Array.isArray(outer?.lots)
        ? (outer!.lots as unknown[])
        : Array.isArray(outer?.data)
          ? (outer!.data as unknown[])
          : [];

  const lots: SherErpStockLot[] = [];
  for (const entry of rawLots) {
    const rec = asRecord(entry);
    if (!rec) continue;
    const lotId = asString(rec.lotId ?? rec.lot_id ?? rec.id ?? rec.sequence);
    const productId = asString(rec.productId ?? rec.product_id);
    if (!lotId && !productId) continue;

    const receivedQty =
      rec.receivedQty !== undefined
        ? finiteNumber(rec.receivedQty)
        : rec.received_micro !== undefined
          ? finiteNumber(rec.received_micro) / 1_000_000
          : finiteNumber(rec.initialQty);
    const remainingQty =
      rec.remainingQty !== undefined
        ? finiteNumber(rec.remainingQty)
        : rec.qty_micro !== undefined
          ? finiteNumber(rec.qty_micro) / 1_000_000
          : finiteNumber(rec.remaining_qty_text ?? rec.qty);
    const unitCost =
      rec.unitCost !== undefined
        ? optionalNumber(rec.unitCost)
        : rec.unit_cost_paisa !== undefined
          ? finiteNumber(rec.unit_cost_paisa) / 100
          : optionalNumber(rec.purchasePrice ?? rec.purchase_price_text);
    const sellPrice =
      rec.sellPrice !== undefined
        ? optionalNumber(rec.sellPrice)
        : rec.unit_sell_paisa !== undefined
          ? finiteNumber(rec.unit_sell_paisa) / 100
          : optionalNumber(rec.listedPrice);

    lots.push({
      lotId: lotId || `${productId}-lot`,
      productId,
      productName: asString(rec.productName ?? rec.product_name),
      purchaseId: asString(rec.purchaseId ?? rec.purchase_id ?? rec.purchaseSequence ?? rec.purchase_sequence),
      purchasedOn: asString(rec.purchasedOn ?? rec.purchased_on ?? rec.date),
      receivedQty,
      remainingQty,
      unitCost,
      sellPrice,
    });
  }
  return lots;
}

export async function fetchSherErpProducts(
  options: FetchSherErpProductsOptions = {},
): Promise<SherErpProductsResult> {
  const db = options.db ?? getBrowserOfflineDb();
  const fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
  const checkOnline =
    options.isOnline ?? (() => (typeof navigator === 'undefined' ? true : navigator.onLine !== false));

  const readCached = async (): Promise<SherErpProductsResult> => {
    const cached = await db.getSnapshot<SherErpProductsPayload>(PRODUCTS_SNAPSHOT_KEY);
    if (cached && cached.data && Array.isArray(cached.data.products)) {
      const normalized = normalizeSherErpCatalog({
        data: cached.data.products,
        categories: cached.data.categories,
        units: cached.data.units,
        brands: cached.data.brands,
      });
      const lots = normalizeSherErpStockLots(cached.data.lots ?? []);
      return {
        source: 'offline-cache',
        data: {
          products: normalized.products,
          lots,
          lotsAvailable: Boolean(cached.data.lotsAvailable),
          categories: normalized.categories,
          units: normalized.units,
          brands: normalized.brands,
          summary: computeProductsSummary(normalized.products),
        },
        updatedAtMs: cached.updatedAtMs,
      };
    }
    return {
      source: 'empty-offline',
      data: null,
      updatedAtMs: null,
    };
  };

  if (!checkOnline()) {
    return readCached();
  }

  let catalogRes: Response;
  let lotsRes: Response | null = null;
  try {
    const [catResp, lotResp] = await Promise.all([
      fetchImpl('/api/owner/catalog', {
        method: 'GET',
        credentials: 'same-origin',
        headers: { Accept: 'application/json' },
      }),
      fetchImpl('/api/owner/products/lots', {
        method: 'GET',
        credentials: 'same-origin',
        headers: { Accept: 'application/json' },
      }).catch(() => null),
    ]);
    catalogRes = catResp;
    lotsRes = lotResp;
  } catch (err) {
    const cached = await readCached();
    if (cached.source === 'offline-cache') return cached;
    return {
      source: 'error',
      data: null,
      updatedAtMs: null,
      error: err instanceof Error ? err.message : 'Network error loading products catalog',
    };
  }

  if (
    catalogRes.status === 401 ||
    catalogRes.status === 403 ||
    lotsRes?.status === 401 ||
    lotsRes?.status === 403
  ) {
    return {
      source: 'unauthorized',
      data: null,
      updatedAtMs: null,
      error: 'Session expired. Sign in again to load live products & inventory.',
    };
  }

  if (!catalogRes.ok) {
    const cached = await readCached();
    if (cached.source === 'offline-cache') return cached;
    return {
      source: 'error',
      data: null,
      updatedAtMs: null,
      error: `Catalog unavailable (HTTP ${catalogRes.status})`,
    };
  }

  try {
    const catalogBody = await catalogRes.json();
    const normalizedCatalog = normalizeSherErpCatalog(catalogBody);

    let lots: SherErpStockLot[] = [];
    let lotsAvailable = false;
    if (lotsRes && lotsRes.ok) {
      try {
        const lotsBody = await lotsRes.json();
        lots = normalizeSherErpStockLots(lotsBody);
        lotsAvailable = true;
      } catch {
        lots = [];
        lotsAvailable = false;
      }
    }

    const payload: SherErpProductsPayload = {
      products: normalizedCatalog.products,
      lots,
      lotsAvailable,
      categories: normalizedCatalog.categories,
      units: normalizedCatalog.units,
      brands: normalizedCatalog.brands,
      summary: computeProductsSummary(normalizedCatalog.products),
    };

    const saved = await db.putSnapshot<SherErpProductsPayload>(PRODUCTS_SNAPSHOT_KEY, payload);
    return {
      source: 'live',
      data: payload,
      updatedAtMs: saved.updatedAtMs,
    };
  } catch (err) {
    const cached = await readCached();
    if (cached.source === 'offline-cache') return cached;
    return {
      source: 'error',
      data: null,
      updatedAtMs: null,
      error: err instanceof Error ? err.message : 'Invalid products catalog response',
    };
  }
}
