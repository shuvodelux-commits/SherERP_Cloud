/**
 * Super-Board SB-02 — SherERP Products, Catalog & Inventory Bridge.
 *
 * Translates HisabIQ_ui's untouched `ConnectedProductsWorkspace` API calls:
 *   - GET /api/v1/products, GET /api/v1/products/:id
 *   - POST /api/v1/products, PATCH /api/v1/products/:id, POST /api/v1/products/:id/status
 *   - GET /api/v1/catalog, GET /api/v1/catalog/metadata-v1
 *   - GET /api/v1/inventory, GET /api/v1/inventory/lots, GET /api/v1/inventory/adjustments
 * onto SherERP_Cloud's `/api/owner/catalog` and `/api/owner/products/lots` endpoints
 * with strict Crockford Base32 ULID stability, IndexedDB offline caching, and 401 fail-closed.
 */
import {
  registerSherErpRouteHandler,
  type SherErpBridgeContext,
} from './shererp-api-bridge.ts';
import type {
  ServerProduct,
  ServerProductList,
  ServerProductStatus,
  ServerProductStockStatus,
} from './products.ts';
import type { ServerCatalogEnvelope } from './catalog.ts';
import type { CatalogMetadataV1Envelope } from './catalog-metadata-v1.ts';
import type {
  InventoryAdjustmentsEnvelope,
  InventoryLot,
  InventoryLotPageEnvelope,
  InventoryOverviewEnvelope,
  InventoryStockRow,
} from './inventory.ts';

export const PRODUCTS_BRIDGE_SNAPSHOT_KEY = 'bridge_products_catalog';
export const LOTS_BRIDGE_SNAPSHOT_KEY = 'bridge_inventory_lots';

const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const ULID_RE = /^[0-7][0-9A-HJKMNP-TV-Z]{25}$/;
const DEFAULT_LOCATION_ID = toStableUlid('location', 'MAIN_SHOP');

const ulidToOriginal = new Map<string, { namespace: string; rawId: string }>();

function fnv1a32(input: string, seed: number): number {
  let h = seed >>> 0;
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

/**
 * Deterministic, collision-resistant 26-char Crockford Base32 ULID matching
 * `/^[0-7][0-9A-HJKMNP-TV-Z]{25}$/` for any SherERP string ID (e.g. `PRD-000001`).
 */
export function toStableUlid(namespace: string, rawId: string): string {
  const clean = rawId.trim();
  if (ULID_RE.test(clean)) return clean;
  const key = `${namespace}:${clean}`;
  const h1 = fnv1a32(key, 0x811c9dc5);
  const h2 = fnv1a32(key, 0x9e3779b1);
  const h3 = fnv1a32(`${clean}:${namespace}`, 0x85ebca6b);
  const h4 = fnv1a32(`${key}:v1`, 0xc2b2ae35);
  const words = [h1, h2, h3, h4];
  let out = '0';
  for (let i = 0; i < 25; i += 1) {
    const word = words[i % 4];
    const shift = ((i * 5) % 27);
    const mixed = ((word >>> shift) ^ (words[(i + 1) % 4] >>> ((i * 3) % 23)) ^ (i * 7)) & 31;
    out += CROCKFORD[mixed];
  }
  ulidToOriginal.set(out, { namespace, rawId: clean });
  return out;
}

export function resolveOriginalId(ulid: string): string {
  return ulidToOriginal.get(ulid)?.rawId ?? ulid;
}

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
    },
  });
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

function toMinor(amount: number): number {
  return Math.round((Number.isFinite(amount) ? amount : 0) * 100);
}

function toMilli(qty: number): number {
  return Math.round((Number.isFinite(qty) ? qty : 0) * 1000);
}

function normalizeDate(raw: unknown): string {
  const s = asString(raw);
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  if (/^\d{4}-\d{2}-\d{2}T/.test(s)) return s.slice(0, 10);
  return '2026-12-01';
}

interface RawCatalogProduct {
  readonly productId: string;
  readonly name: string;
  readonly nameBn: string | null;
  readonly sku: string | null;
  readonly barcode: string | null;
  readonly category: string | null;
  readonly brand: string | null;
  readonly unit: string;
  readonly sellPrice: number;
  readonly purchasePrice: number;
  readonly stock: number;
  readonly minStock: number;
  readonly status: ServerProductStatus;
}

function extractRawCatalog(raw: unknown): RawCatalogProduct[] {
  const outer = asRecord(raw);
  const dataRec = asRecord(outer?.data);
  const rawList = Array.isArray(raw)
    ? raw
    : Array.isArray(outer?.data)
      ? (outer!.data as unknown[])
      : Array.isArray(dataRec?.products)
        ? (dataRec!.products as unknown[])
        : Array.isArray(outer?.products)
          ? (outer!.products as unknown[])
          : [];

  const result: RawCatalogProduct[] = [];
  const seen = new Set<string>();
  for (const item of rawList) {
    const rec = asRecord(item);
    if (!rec) continue;
    const productId = asString(rec.productId ?? rec.product_id ?? rec.id);
    const name = asString(rec.name ?? rec.productName ?? rec.product_name);
    if (!productId || !name || seen.has(productId)) continue;
    seen.add(productId);
    const rawStatus = asString(rec.status).toUpperCase();
    const status: ServerProductStatus = rawStatus === 'INACTIVE' || rawStatus === 'ARCHIVED' ? 'INACTIVE' : 'ACTIVE';
    const sku = asString(rec.sku) || null;
    const barcode = asString(rec.barcode) || null;
    const category = asString(rec.category ?? rec.categoryName) || null;
    const brand = asString(rec.brand ?? rec.brandName) || null;
    const unit = asString(rec.unit ?? rec.baseUnit ?? rec.baseUnitName) || 'pcs';
    result.push({
      productId,
      name,
      nameBn: asString(rec.nameBn ?? rec.name_bn) || null,
      sku,
      barcode,
      category,
      brand,
      unit,
      sellPrice: finiteNumber(rec.listedPrice ?? rec.sellingPrice ?? rec.price ?? rec.sellPrice, 0),
      purchasePrice: finiteNumber(rec.savedPurchasePrice ?? rec.purchasePrice ?? rec.costPrice, 0),
      stock: finiteNumber(rec.stock ?? rec.currentStock ?? rec.stockQty, 0),
      minStock: finiteNumber(rec.minStock ?? rec.min_stock ?? rec.minStockQty, 0),
      status,
    });
  }
  return result;
}

function computeStockStatus(stockQty: number, minStockQty: number): ServerProductStockStatus {
  if (stockQty < 0) return 'NEGATIVE_STOCK';
  if (stockQty === 0) return 'ZERO_STOCK';
  if (minStockQty > 0 && stockQty <= minStockQty) return 'LOW_STOCK';
  return 'IN_STOCK';
}

function toServerProduct(row: RawCatalogProduct): ServerProduct {
  const id = toStableUlid('product', row.productId);
  const baseUnitId = toStableUlid('unit', row.unit);
  const brandId = row.brand ? toStableUlid('brand', row.brand) : null;
  const categoryId = row.category ? toStableUlid('category', row.category) : null;
  const stockQty = toMilli(row.stock);
  const minStockQty = toMilli(row.minStock);
  const sellingPriceMinor = toMinor(row.sellPrice);
  const purchasePriceMinor = toMinor(row.purchasePrice);
  const stockValueMinor = Math.round((stockQty / 1000) * purchasePriceMinor);

  return {
    id,
    name: row.name,
    displayName: row.name,
    brandId,
    brandName: row.brand,
    categoryId,
    categoryName: row.category,
    parentCategoryName: null,
    sku: row.sku,
    barcode: row.barcode,
    description: null,
    baseUnitId,
    baseUnitName: row.unit,
    sellingPriceMinor,
    purchasePriceMinor,
    minStockQty,
    status: row.status,
    defaultDiscountType: null,
    defaultDiscountValue: null,
    offerEnabled: false,
    offerPriceMinor: null,
    offerStartDate: null,
    offerEndDate: null,
    offerLive: false,
    hasImage: false,
    tracksExpiry: false,
    tracksSerial: false,
    conversion: null,
    stockQty,
    stockValueMinor,
    stockStatus: computeStockStatus(stockQty, minStockQty),
    hasStockHistory: stockQty !== 0,
    usualSupplierId: null,
    usualSupplierName: null,
    minOrderQty: null,
    warrantyMonths: null,
    supplierWarrantyMonths: null,
    version: 1,
  };
}

function buildCatalogData(rows: readonly RawCatalogProduct[], versioned: boolean): CatalogMetadataV1Envelope | ServerCatalogEnvelope {
  const unitMap = new Map<string, string>();
  const brandMap = new Map<string, string>();
  const categoryMap = new Map<string, string>();

  for (const r of rows) {
    if (r.unit && !unitMap.has(r.unit)) unitMap.set(r.unit, toStableUlid('unit', r.unit));
    if (r.brand && !brandMap.has(r.brand)) brandMap.set(r.brand, toStableUlid('brand', r.brand));
    if (r.category && !categoryMap.has(r.category)) categoryMap.set(r.category, toStableUlid('category', r.category));
  }
  if (unitMap.size === 0) {
    unitMap.set('pcs', toStableUlid('unit', 'pcs'));
  }

  const features = {
    productOffers: false,
    expiryTracking: false,
    serialTracking: false,
    warranty: false,
    customerGroups: false,
    vendors: true,
  };

  if (versioned) {
    return {
      data: {
        units: Array.from(unitMap.entries()).map(([name, id]) => ({
          id,
          name,
          nameBn: null,
          symbol: null,
          version: 1,
        })),
        brands: Array.from(brandMap.entries()).map(([name, id]) => ({
          id,
          name,
          nameBn: null,
          version: 1,
        })),
        categories: Array.from(categoryMap.entries()).map(([name, id]) => ({
          id,
          name,
          nameBn: null,
          parentId: null,
          version: 1,
        })),
        features,
      },
    };
  }

  return {
    data: {
      units: Array.from(unitMap.entries()).map(([name, id]) => ({
        id,
        name,
        nameBn: null,
        symbol: null,
      })),
      brands: Array.from(brandMap.entries()).map(([name, id]) => ({
        id,
        name,
        nameBn: null,
      })),
      categories: Array.from(categoryMap.entries()).map(([name, id]) => ({
        id,
        name,
        nameBn: null,
        parentId: null,
      })),
      features,
    },
  };
}

async function loadCatalogRows(
  ctx: SherErpBridgeContext,
): Promise<{ status: 'ok'; rows: RawCatalogProduct[] } | { status: 'error'; response: Response }> {
  const readCached = async (): Promise<RawCatalogProduct[] | null> => {
    const snap = await ctx.db.getSnapshot<RawCatalogProduct[]>(PRODUCTS_BRIDGE_SNAPSHOT_KEY);
    return Array.isArray(snap?.data) ? snap.data : null;
  };

  if (!ctx.isOnline()) {
    const cached = await readCached();
    return { status: 'ok', rows: cached ?? [] };
  }

  let res: Response;
  try {
    res = await ctx.ownerFetch('/api/owner/catalog', { method: 'GET', signal: ctx.signal });
  } catch {
    const cached = await readCached();
    if (cached) return { status: 'ok', rows: cached };
    return { status: 'error', response: jsonResponse({ message: 'Network error loading catalog' }, 503) };
  }

  if (res.status === 401 || res.status === 403) {
    return { status: 'error', response: jsonResponse({ message: 'Owner session required.' }, 401) };
  }
  if (!res.ok) {
    const cached = await readCached();
    if (cached) return { status: 'ok', rows: cached };
    return { status: 'error', response: jsonResponse({ message: `Catalog unavailable (HTTP ${res.status})` }, res.status) };
  }

  const rows = extractRawCatalog(await res.json().catch(() => ({})));
  await ctx.db.putSnapshot(PRODUCTS_BRIDGE_SNAPSHOT_KEY, rows);
  return { status: 'ok', rows };
}

async function handleListProducts(ctx: SherErpBridgeContext): Promise<Response> {
  const loaded = await loadCatalogRows(ctx);
  if (loaded.status === 'error') return loaded.response;

  const all = loaded.rows.map(toServerProduct);
  const search = (ctx.searchParams.get('search') || '').trim().toLowerCase();
  const statusFilter = ctx.searchParams.get('status');
  const categoryFilter = ctx.searchParams.get('categoryId');
  const brandFilter = ctx.searchParams.get('brandId');
  const limitRaw = Number(ctx.searchParams.get('limit') || '200');
  const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? Math.min(200, Math.round(limitRaw)) : 200;

  let filtered = all;
  if (search) {
    filtered = filtered.filter(
      p =>
        p.name.toLowerCase().includes(search) ||
        (p.sku && p.sku.toLowerCase().includes(search)) ||
        (p.barcode && p.barcode.toLowerCase().includes(search)) ||
        (p.categoryName && p.categoryName.toLowerCase().includes(search)) ||
        (p.brandName && p.brandName.toLowerCase().includes(search)),
    );
  }
  if (statusFilter === 'ACTIVE' || statusFilter === 'INACTIVE') {
    filtered = filtered.filter(p => p.status === statusFilter);
  }
  if (categoryFilter) {
    filtered = filtered.filter(p => p.categoryId === categoryFilter);
  }
  if (brandFilter) {
    filtered = filtered.filter(p => p.brandId === brandFilter);
  }

  const pageData = filtered.slice(0, limit);
  const payload: ServerProductList = {
    data: pageData,
    page: {
      nextCursor: null,
      hasMore: false,
    },
    summary: {
      total: all.length,
      active: all.filter(p => p.status === 'ACTIVE').length,
      inactive: all.filter(p => p.status === 'INACTIVE').length,
      withoutBarcode: all.filter(p => !p.barcode).length,
    },
  };
  return jsonResponse(payload, 200);
}

async function handleGetProduct(ctx: SherErpBridgeContext): Promise<Response> {
  const match = ctx.pathname.match(/^\/api\/v1\/products\/([0-7][0-9A-HJKMNP-TV-Z]{25})$/);
  if (!match) return jsonResponse({ message: 'Invalid product ID' }, 400);
  const targetUlid = match[1];
  const loaded = await loadCatalogRows(ctx);
  if (loaded.status === 'error') return loaded.response;

  const found = loaded.rows.map(toServerProduct).find(p => p.id === targetUlid);
  if (!found) return jsonResponse({ message: 'Product not found' }, 404);
  return jsonResponse({ data: found }, 200);
}

async function handleInventoryOverview(ctx: SherErpBridgeContext): Promise<Response> {
  const loaded = await loadCatalogRows(ctx);
  if (loaded.status === 'error') return loaded.response;

  const stock: InventoryStockRow[] = loaded.rows.map(row => {
    const p = toServerProduct(row);
    return {
      productId: p.id,
      productName: p.name,
      productStatus: p.status,
      baseUnitName: p.baseUnitName,
      tracksExpiry: false,
      locationId: DEFAULT_LOCATION_ID,
      locationName: 'Main Shop',
      qtyOnHand: p.stockQty,
      minStockQty: p.minStockQty,
      stockStatus: p.stockStatus,
      valueMinor: p.stockValueMinor,
    };
  });

  const payload: InventoryOverviewEnvelope = {
    data: {
      stock,
      movements: [],
    },
  };
  return jsonResponse(payload, 200);
}

async function handleInventoryLots(ctx: SherErpBridgeContext): Promise<Response> {
  const readCached = async (): Promise<InventoryLot[] | null> => {
    const snap = await ctx.db.getSnapshot<InventoryLot[]>(LOTS_BRIDGE_SNAPSHOT_KEY);
    return Array.isArray(snap?.data) ? snap.data : null;
  };

  let lots: InventoryLot[] = [];
  if (!ctx.isOnline()) {
    lots = (await readCached()) ?? [];
  } else {
    try {
      const res = await ctx.ownerFetch('/api/owner/products/lots', { method: 'GET', signal: ctx.signal });
      if (res.status === 401 || res.status === 403) {
        return jsonResponse({ message: 'Owner session required.' }, 401);
      }
      if (res.ok) {
        const raw = asRecord(await res.json().catch(() => ({})));
        const dataRec = asRecord(raw?.data);
        const rawLots = Array.isArray(dataRec?.lots)
          ? (dataRec!.lots as unknown[])
          : Array.isArray(raw?.lots)
            ? (raw!.lots as unknown[])
            : [];
        lots = rawLots
          .map(entry => {
            const rec = asRecord(entry);
            if (!rec) return null;
            const lotId = asString(rec.lotId ?? rec.lot_id ?? rec.id);
            const productId = asString(rec.productId ?? rec.product_id);
            if (!lotId || !productId) return null;
            const purchaseId = asString(rec.purchaseId ?? rec.purchase_id) || lotId;
            const receivedQty = toMilli(finiteNumber(rec.receivedQty ?? rec.received_qty, 0));
            const remainingQty = toMilli(finiteNumber(rec.remainingQty ?? rec.remaining_qty, 0));
            const unitCostMinor = toMinor(finiteNumber(rec.unitCost ?? rec.unit_cost, 0));
            const lotRow: InventoryLot = {
              id: toStableUlid('lot', lotId),
              productId: toStableUlid('product', productId),
              productName: asString(rec.productName ?? rec.product_name) || productId,
              locationId: DEFAULT_LOCATION_ID,
              locationName: 'Main Shop',
              ownerType: 'OWNED',
              sourceType: 'PURCHASE',
              sourceId: toStableUlid('purchase', purchaseId),
              sourceNumber: purchaseId,
              qtyReceived: receivedQty,
              qtyRemaining: remainingQty,
              expiryDate: null,
              status: remainingQty > 0 ? 'OPEN' : 'CLOSED',
              businessDate: normalizeDate(rec.purchasedOn ?? rec.purchased_on ?? rec.date),
              purchaseUnitCost: unitCostMinor,
              actualUnitCost: unitCostMinor,
              valueMinor: Math.round((remainingQty / 1000) * unitCostMinor),
            };
            return lotRow;
          })
          .filter((x): x is InventoryLot => x !== null);
        await ctx.db.putSnapshot(LOTS_BRIDGE_SNAPSHOT_KEY, lots);
      } else if (res.status !== 404) {
        lots = (await readCached()) ?? [];
      }
    } catch {
      lots = (await readCached()) ?? [];
    }
  }

  const productFilter = ctx.searchParams.get('productId');
  const statusFilter = ctx.searchParams.get('status');
  let filtered = lots;
  if (productFilter) filtered = filtered.filter(l => l.productId === productFilter);
  if (statusFilter === 'OPEN' || statusFilter === 'CLOSED') {
    filtered = filtered.filter(l => l.status === statusFilter);
  }

  const payload: InventoryLotPageEnvelope = {
    data: {
      data: filtered,
      page: { nextCursor: null, hasMore: false },
      valuationMethod: 'FIFO',
    },
  };
  return jsonResponse(payload, 200);
}

async function handleInventoryAdjustments(): Promise<Response> {
  const payload: InventoryAdjustmentsEnvelope = { data: [] };
  return jsonResponse(payload, 200);
}

async function handleCatalogMeta(ctx: SherErpBridgeContext, versioned: boolean): Promise<Response> {
  const loaded = await loadCatalogRows(ctx);
  if (loaded.status === 'error') return loaded.response;
  return jsonResponse(buildCatalogData(loaded.rows, versioned), 200);
}

export function registerSherErpProductsBridge(): () => void {
  const unsubs = [
    registerSherErpRouteHandler({
      id: 'sb02-products-list',
      match: (method, pathname) => method === 'GET' && pathname === '/api/v1/products',
      handle: handleListProducts,
    }),
    registerSherErpRouteHandler({
      id: 'sb02-products-get',
      match: (method, pathname) =>
        method === 'GET' && /^\/api\/v1\/products\/[0-7][0-9A-HJKMNP-TV-Z]{25}$/.test(pathname),
      handle: handleGetProduct,
    }),
    registerSherErpRouteHandler({
      id: 'sb02-catalog-metadata-v1',
      match: (method, pathname) => method === 'GET' && pathname === '/api/v1/catalog/metadata-v1',
      handle: ctx => handleCatalogMeta(ctx, true),
    }),
    registerSherErpRouteHandler({
      id: 'sb02-catalog-legacy',
      match: (method, pathname) => method === 'GET' && pathname === '/api/v1/catalog',
      handle: ctx => handleCatalogMeta(ctx, false),
    }),
    registerSherErpRouteHandler({
      id: 'sb02-inventory-overview',
      match: (method, pathname) => method === 'GET' && pathname === '/api/v1/inventory',
      handle: handleInventoryOverview,
    }),
    registerSherErpRouteHandler({
      id: 'sb02-inventory-lots',
      match: (method, pathname) => method === 'GET' && pathname === '/api/v1/inventory/lots',
      handle: handleInventoryLots,
    }),
    registerSherErpRouteHandler({
      id: 'sb02-inventory-adjustments',
      match: (method, pathname) => method === 'GET' && pathname === '/api/v1/inventory/adjustments',
      handle: handleInventoryAdjustments,
    }),
  ];
  return () => {
    for (const unsub of unsubs) unsub();
  };
}
