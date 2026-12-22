/**
 * M03 Owner Catalog & Clean-Shop Operational Catalog D1 readers (M13-DB3 TypeScript).
 */
import type {
  D1DatabaseLike,
  D1PreparedStatementLike,
  D1QueryResultLike,
} from '../types/worker-env.js';
import { CLEAN_PRODUCT_SOURCE } from './m03-owner-product-create.ts';
import {
  formatCompoundStock,
  resolveUnitDisplayMeta,
  type UnitConfigLike,
  type UnitDisplayOption,
} from '../modules/m05-product-unit-display.ts';
import {
  formatTileSpecRow,
  projectOwnerTileStock,
  type OwnerTileSpec,
  type TileStockProjection,
} from '../modules/m05-owner-tile-calculator.ts';

export interface OwnerBackupCatalogItem {
  readonly productId: string;
  readonly name: string;
  readonly brand: string;
  readonly category: string;
  readonly unit: string;
  readonly listedPrice: string;
  readonly savedPurchasePrice: string | null;
  readonly stockAtBackup: string | null;
}

export interface OwnerCatalogUnitItem {
  readonly id: string;
  readonly name: string;
  readonly nameBn: string;
  readonly shortName: string;
  readonly status: string;
  readonly usageCount: number;
}

export interface OwnerCatalogCategoryItem {
  readonly id: string;
  readonly name: string;
  readonly nameBn: string;
  readonly status: string;
  readonly usageCount: number;
}

export interface OwnerOperationalCatalogItem {
  readonly productId: string;
  readonly name: string;
  readonly brand: string;
  readonly category: string;
  readonly unit: string;
  readonly barcode: string;
  readonly listedPrice: string;
  readonly savedPurchasePrice: string;
  readonly minStock: string;
  readonly status: string;
  readonly stockAtBackup: null;
  readonly createdAtMs: number;
  readonly createdAt?: string;
  readonly nameBn: string;
  readonly categoryNameBn: string;
  readonly unitNameBn: string;
  readonly unitShortName: string;
  readonly stock: number | string;
  readonly stockDisplay: ReturnType<typeof formatCompoundStock>;
  readonly unitConfig: UnitConfigLike | null;
  readonly tileSpec?: OwnerTileSpec;
  readonly tileStock?: TileStockProjection | null;
}

export interface CleanOwnerCatalogResult {
  readonly mode: 'operational';
  readonly data: OwnerOperationalCatalogItem[];
  readonly units: OwnerCatalogUnitItem[];
  readonly categories: OwnerCatalogCategoryItem[];
  readonly allUnits: OwnerCatalogUnitItem[];
  readonly allCategories: OwnerCatalogCategoryItem[];
}

interface MetadataTablePresence {
  readonly productMeta: boolean;
  readonly categoryMeta: boolean;
  readonly unitMeta: boolean;
  readonly tileSpecs: boolean;
}

interface SqliteTableNameRow {
  readonly name?: string;
}

interface BackupCatalogDbRow {
  readonly productId: string;
  readonly name: string;
  readonly brand: string;
  readonly category: string;
  readonly unit: string;
  readonly listedPrice: string;
  readonly savedPurchasePrice?: string | null;
  readonly stockAtBackup?: string | null;
  readonly productType?: string | null;
}

interface CleanScopeRow {
  readonly clean?: number;
  readonly hasReceipts?: number;
}

interface OperationalProductDbRow {
  readonly productId: string;
  readonly name: string;
  readonly brand: string;
  readonly category: string;
  readonly unit: string;
  readonly barcode: string;
  readonly listedPrice: string;
  readonly savedPurchasePrice: string;
  readonly minStock: string;
  readonly status: string;
  readonly stockAtBackup: null;
  readonly createdAtMs?: number | null;
  readonly stock?: string;
  readonly stockMicro?: number | null;
  readonly nameBn?: string | null;
  readonly unitConfigJson?: string | null;
}

interface RawUnitDbRow {
  readonly id: string;
  readonly name: string;
  readonly nameBn?: string | null;
  readonly shortName?: string | null;
  readonly status?: string | null;
}

interface RawCategoryDbRow {
  readonly id: string;
  readonly name: string;
  readonly nameBn?: string | null;
  readonly status?: string | null;
}

const MAX_PRODUCTS = 1000;

function savedDecimal(value: unknown, { signed = false }: { readonly signed?: boolean } = {}): string | null {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  return /^-?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(text) &&
    Number.isFinite(Number(text)) &&
    (signed || Number(text) >= 0)
    ? text
    : null;
}

async function detectMetadataTables(DB: D1DatabaseLike): Promise<MetadataTablePresence> {
  try {
    const res = await DB.prepare(
      `SELECT name FROM sqlite_master WHERE type='table' AND name IN ('owner_product_metadata','owner_category_metadata','owner_unit_metadata','owner_product_tile_specs')`,
    ).all<SqliteTableNameRow>();
    const names = new Set((res?.results || []).map((r) => r?.name).filter((n): n is string => Boolean(n)));
    return {
      productMeta: names.has('owner_product_metadata'),
      categoryMeta: names.has('owner_category_metadata'),
      unitMeta: names.has('owner_unit_metadata'),
      tileSpecs: names.has('owner_product_tile_specs'),
    };
  } catch {
    return { productMeta: false, categoryMeta: false, unitMeta: false, tileSpecs: false };
  }
}

function parseUnitConfigJson(raw: unknown): UnitConfigLike | null {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as UnitConfigLike)
      : null;
  } catch {
    return null;
  }
}

// Saved master fields describe the backup. They are not lot valuation or live inventory.
export async function readOwnerCatalog(
  DB: D1DatabaseLike | null | undefined,
): Promise<OwnerBackupCatalogItem[]> {
  try {
    if (!DB || typeof DB.prepare !== 'function') {
      throw new Error('Incomplete catalog result');
    }
    const result = await DB.prepare(`SELECT product_id AS productId, product_name AS name,
      brand_text AS brand, category_text AS category, unit_text AS unit,
      selling_price_text AS listedPrice, purchase_price_text AS savedPurchasePrice,
      current_stock_text AS stockAtBackup, product_type_text AS productType
      FROM legacy_product_snapshots
      WHERE source_profile='canonical' AND upper(trim(is_deleted_text))<>'TRUE'
      ORDER BY legacy_sheet_row LIMIT ${MAX_PRODUCTS + 1}`).all<BackupCatalogDbRow>();
    if (result?.success !== true || !Array.isArray(result.results) || result.results.length > MAX_PRODUCTS) {
      throw new Error('Incomplete catalog result');
    }
    return result.results.map(({ productType, savedPurchasePrice, stockAtBackup, ...row }) => ({
      ...row,
      savedPurchasePrice: savedDecimal(savedPurchasePrice),
      stockAtBackup:
        productType?.trim().toLowerCase() === 'bundle'
          ? null
          : savedDecimal(stockAtBackup, { signed: true }),
    }));
  } catch {
    throw new Error('Owner catalog unavailable');
  }
}

// The clean-shop UI lists the complete operational catalog. A D1 fetch
// failure returns unavailable rather than a silently truncated list.
export async function readCleanOwnerCatalog(
  DB: D1DatabaseLike,
  { withMvpStock = false }: { readonly withMvpStock?: boolean } = {},
): Promise<CleanOwnerCatalogResult> {
  if (!DB || typeof DB.prepare !== 'function' || typeof DB.batch !== 'function') {
    throw new Error('Operational catalog unavailable');
  }
  // Keep the original nine-migration Shop catalog readable until an
  // explicitly enabled Purchase pilot has the operational stock tables.
  const meta = await detectMetadataTables(DB);
  const stockField = withMvpStock
    ? 'COALESCE(st.quantity_micro,0) AS stockMicro'
    : 'products.opening_stock_text AS stock';
  const stockJoin = withMvpStock
    ? 'LEFT JOIN owner_mvp_product_stock st ON st.product_id=products.product_id'
    : '';
  const prodMetaFields = meta.productMeta
    ? ", COALESCE(pm.name_bn, '') AS nameBn, COALESCE(pm.unit_config_json, '') AS unitConfigJson"
    : ", '' AS nameBn, '' AS unitConfigJson";
  const prodMetaJoin = meta.productMeta
    ? 'LEFT JOIN owner_product_metadata pm ON pm.product_id=products.product_id'
    : '';

  const unitsSql = meta.unitMeta
    ? `SELECT u.unit_id AS id, u.unit_name AS name, COALESCE(m.name_bn, '') AS nameBn,
        COALESCE(m.short_name, '') AS shortName, u.status AS status
       FROM product_units u
       LEFT JOIN owner_unit_metadata m ON m.unit_id=u.unit_id
       ORDER BY u.unit_name COLLATE NOCASE, u.unit_id`
    : `SELECT unit_id AS id, unit_name AS name, '' AS nameBn, '' AS shortName, status
       FROM product_units ORDER BY unit_name COLLATE NOCASE, unit_id`;

  const categoriesSql = meta.categoryMeta
    ? `SELECT c.category_id AS id, c.category_name AS name, COALESCE(m.name_bn, '') AS nameBn,
        c.status AS status
       FROM product_categories c
       LEFT JOIN owner_category_metadata m ON m.category_id=c.category_id
       ORDER BY c.category_name COLLATE NOCASE, c.category_id`
    : `SELECT category_id AS id, category_name AS name, '' AS nameBn, status
       FROM product_categories ORDER BY category_name COLLATE NOCASE, category_id`;

  const batchStmts: D1PreparedStatementLike[] = [
    DB.prepare(
      `SELECT (${CLEAN_PRODUCT_SOURCE}) AS clean, EXISTS(SELECT 1 FROM owner_product_create_receipts) AS hasReceipts`,
    ),
    DB.prepare(`SELECT products.product_id AS productId,products.product_name AS name,products.brand_text AS brand,
      products.category_name AS category,products.base_unit_name AS unit,products.barcode_text AS barcode,
      products.selling_price_text AS listedPrice,products.purchase_price_text AS savedPurchasePrice,
      products.minimum_stock_text AS minStock,products.status AS status,NULL AS stockAtBackup,
      COALESCE(pcr.created_at_ms,0) AS createdAtMs,${stockField}${prodMetaFields}
      FROM products
      LEFT JOIN owner_product_create_receipts pcr ON ('PRD-' || printf('%06d', pcr.sequence))=products.product_id
      ${stockJoin} ${prodMetaJoin}
      WHERE products.is_deleted=0 ORDER BY products.product_name COLLATE NOCASE,products.product_id`),
    DB.prepare(unitsSql),
    DB.prepare(categoriesSql),
  ];
  if (meta.tileSpecs) {
    batchStmts.push(
      DB.prepare(`SELECT product_id, enabled, length_text, width_text, dimension_unit,
        pieces_per_box, box_unit_name, coverage_policy, manufacturer_sqft_per_box_text,
        default_fulfillment, selling_pricing_unit, purchase_pricing_unit,
        selling_sqft_price_paisa, purchase_sqft_price_paisa
        FROM owner_product_tile_specs WHERE enabled=1`),
    );
  }
  const batchRes = await DB.batch<D1QueryResultLike>(batchStmts);
  const [scope, products, units, categories, tileSpecRes] = batchRes;
  if (
    ![scope, products, units, categories].every((result) => result?.success) ||
    (scope?.results?.[0] as CleanScopeRow | undefined)?.clean !== 1
  ) {
    throw new Error('Operational catalog unavailable');
  }

  const tileSpecMap = new Map<string, OwnerTileSpec>();
  if (tileSpecRes?.success) {
    for (const tRow of (tileSpecRes.results || []) as Record<string, unknown>[]) {
      const formatted = formatTileSpecRow(tRow);
      if (formatted && typeof tRow.product_id === 'string') {
        tileSpecMap.set(tRow.product_id, formatted);
      }
    }
  }

  const rawProducts = (products.results || []) as unknown as readonly OperationalProductDbRow[];
  const categoryUsage = new Map<string, number>();
  const unitUsage = new Map<string, number>();
  for (const row of rawProducts) {
    const cKey = String(row.category || '').trim().toLowerCase();
    if (cKey) categoryUsage.set(cKey, (categoryUsage.get(cKey) || 0) + 1);
    const uKey = String(row.unit || '').trim().toLowerCase();
    if (uKey) unitUsage.set(uKey, (unitUsage.get(uKey) || 0) + 1);
    const parsedCfg = parseUnitConfigJson(row.unitConfigJson);
    if (parsedCfg?.conversions) {
      for (const conv of parsedCfg.conversions) {
        const k = String(conv?.unitName || '').trim().toLowerCase();
        if (k) unitUsage.set(k, (unitUsage.get(k) || 0) + 1);
      }
    }
  }

  const allUnits: OwnerCatalogUnitItem[] = (
    (units.results || []) as unknown as readonly RawUnitDbRow[]
  ).map((u) => {
    const fallback = resolveUnitDisplayMeta(u.name);
    return {
      id: u.id,
      name: u.name,
      nameBn: u.nameBn || fallback.nameBn,
      shortName: u.shortName || fallback.shortName,
      status: u.status || 'Active',
      usageCount: unitUsage.get(String(u.name || '').trim().toLowerCase()) || 0,
    };
  });
  const unitMetaMap = new Map<string, UnitDisplayOption>();
  for (const u of allUnits) {
    unitMetaMap.set(String(u.name || '').trim().toLowerCase(), u);
  }

  const allCategories: OwnerCatalogCategoryItem[] = (
    (categories.results || []) as unknown as readonly RawCategoryDbRow[]
  ).map((c) => ({
    id: c.id,
    name: c.name,
    nameBn: c.nameBn || '',
    status: c.status || 'Active',
    usageCount: categoryUsage.get(String(c.name || '').trim().toLowerCase()) || 0,
  }));
  const categoryMetaMap = new Map<string, OwnerCatalogCategoryItem>();
  for (const c of allCategories) {
    categoryMetaMap.set(String(c.name || '').trim().toLowerCase(), c);
  }

  const activeUnits = allUnits.filter((u) => u.status === 'Active');
  const activeCategories = allCategories.filter((c) => c.status === 'Active');

  const enrichedProducts: OwnerOperationalCatalogItem[] = rawProducts.map(
    ({ stockMicro, unitConfigJson, ...row }) => {
      const stockVal: number | string = withMvpStock
        ? Number(stockMicro || 0) / 1_000_000
        : (row.stock ?? '');
      const unitConfig = parseUnitConfigJson(unitConfigJson);
      const unitInfo = resolveUnitDisplayMeta(row.unit, unitMetaMap);
      const catInfo = categoryMetaMap.get(String(row.category || '').trim().toLowerCase());
      const stockDisplay = formatCompoundStock(stockVal, {
        baseUnit: row.unit,
        unitConfig,
        unitMetaMap,
      });
      const tileSpec = tileSpecMap.get(row.productId) || null;
      const stockMicroNum = withMvpStock
        ? Number(stockMicro || 0)
        : Math.round(Number(stockVal || 0) * 1_000_000);
      const tileStock = tileSpec
        ? projectOwnerTileStock(row.productId, tileSpec, stockMicroNum)
        : null;
      const createdAtMs = Number(row.createdAtMs || 0);
      return {
        ...row,
        createdAtMs,
        ...(createdAtMs > 0 ? { createdAt: new Date(createdAtMs).toISOString() } : {}),
        nameBn: row.nameBn || '',
        categoryNameBn: catInfo?.nameBn || '',
        unitNameBn: unitInfo.nameBn || '',
        unitShortName: unitInfo.shortName || row.unit,
        stock: stockVal,
        stockDisplay,
        unitConfig,
        ...(tileSpec ? { tileSpec, tileStock } : {}),
      };
    },
  );

  return {
    mode: 'operational',
    data: enrichedProducts,
    units: activeUnits.length
      ? activeUnits
      : [{ id: '', name: 'pcs', nameBn: 'পিস', shortName: 'pcs', status: 'Active', usageCount: 0 }],
    categories: activeCategories,
    allUnits,
    allCategories,
  };
}
