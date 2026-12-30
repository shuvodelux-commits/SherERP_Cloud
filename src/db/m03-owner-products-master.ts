/**
 * M03/M05 Owner Products, Bilingual Metadata, Multi-Unit Configs, Stock Adjustments,
 * Categories/Units, Stock Lots & Chronological Stock History D1 adapter.
 * All mutations enforce SQL-time shop_identity + shop_owner_write_grant authority.
 */
import type {
  D1DatabaseLike,
  D1QueryResultLike,
} from '../types/worker-env.js';
import {
  resolveOwnerOrStaffAuthContext,
  type OwnerOrStaffWriteScopeLike,
  type ResolvedOwnerOrStaffAuthContext,
} from './m03-owner-sql-auth.ts';
import { nextOwnerRecordId } from './m03-owner-record-id.ts';
import { createOwnerProduct } from './m03-owner-product-create.ts';
import {
  normalizeOwnerTileSpec,
  type OwnerTileSpec,
} from '../modules/m05-owner-tile-calculator.ts';
import {
  normalizeUnitConfig,
  validateUnitShortName,
  formatCompoundStock,
  resolveCompoundQuantityToBase,
  resolveUnitDisplayMeta,
  type UnitConfigLike,
  type UnitDisplayOption,
} from '../modules/m05-product-unit-display.ts';
import {
  readLotSellingPriceMap,
  readV2StockHistoryEvents,
} from './m05-lot-pricing-and-draws.ts';

interface ProductMasterRow {
  readonly [key: string]: unknown;
  readonly allowed?: number;
  readonly name?: string;
  readonly nameBn?: string;
  readonly shortName?: string;
  readonly base_unit_name?: string;
  readonly unit_config_json?: string;
  readonly quantity_micro?: number;
  readonly stock_micro?: number;
  readonly current_micro?: number;
  readonly product_id?: string;
  readonly product_name?: string;
  readonly product_name_bn?: string;
  readonly sequence?: number;
  readonly purchase_sequence?: number;
  readonly purchase_id?: string;
  readonly received_micro?: number;
  readonly qty_micro?: number;
  readonly unit_cost_paisa?: number;
  readonly purchased_on?: string;
}

const PRODUCT_ID = /^PRD-[0-9]{6,}$/;
const LOT_ID = /^LOT-([0-9]{6,})$/;
const V2_LOT_ID = /^LOT-V2-([0-9]{6,})$/;
const CAT_ID = /^CAT-[A-Za-z0-9_-]{1,32}$/;
const UNIT_ID = /^UNT-[A-Za-z0-9_-]{1,32}$/;
const PRICE = /^\d{1,10}(?:\.\d{1,2})?$/;
const QUANTITY = /^\d{1,10}$/;
const STOCK_QTY = /^\d{1,10}(?:\.\d{1,6})?$/;
const MICRO = 1_000_000;

function toStockMicro(value: unknown): number | null {
  const s = String(value ?? '').trim();
  if (!STOCK_QTY.test(s)) return null;
  const [w, f = ''] = s.split('.');
  const micro = Number(w) * MICRO + Number(f.padEnd(6, '0'));
  return Number.isSafeInteger(micro) && micro >= 0 ? micro : null;
}

function cleanText(value: unknown, max = 120): string | null {
  if (typeof value !== 'string') return null;
  if (value.length > max || /[\u0000-\u001f\u007f]/.test(value)) return null;
  return value.trim();
}

function dhakaTodayIso(ms: number = Date.now()): string {
  return new Date(ms + 21_600_000).toISOString().slice(0, 10);
}

function toPaisa(value: unknown): number | null {
  const s = String(value ?? '').trim();
  if (!PRICE.test(s)) return null;
  const [w, f = ''] = s.split('.');
  const paisa = Number(w) * 100 + Number(f.padEnd(2, '0'));
  return Number.isSafeInteger(paisa) ? paisa : null;
}

async function authContext(scope: OwnerOrStaffWriteScopeLike | null | undefined, token: unknown): Promise<ResolvedOwnerOrStaffAuthContext | null> {
  return resolveOwnerOrStaffAuthContext(scope, token);
}

async function existingTables(db: D1DatabaseLike | null | undefined, names: readonly string[]): Promise<Set<string>> {
  if (!db) return new Set();
  try {
    const placeholders = names.map(() => '?').join(',');
    const res = await db.prepare(
      `SELECT name FROM sqlite_master WHERE type='table' AND name IN (${placeholders})`
    ).bind(...names).all();
    return new Set((res?.results || []).map((r: ProductMasterRow) => r?.name).filter((n): n is string => Boolean(n)));
  } catch {
    return new Set();
  }
}

async function loadUnitMetaMap(db: D1DatabaseLike): Promise<Map<string, UnitDisplayOption>> {
  const tables = await existingTables(db, ['owner_unit_metadata']);
  const sql = tables.has('owner_unit_metadata')
    ? `SELECT u.unit_name AS name, COALESCE(m.name_bn,'') AS nameBn, COALESCE(m.short_name,'') AS shortName
       FROM product_units u LEFT JOIN owner_unit_metadata m ON m.unit_id=u.unit_id`
    : `SELECT unit_name AS name, '' AS nameBn, '' AS shortName FROM product_units`;
  const map = new Map<string, UnitDisplayOption>();
  try {
    const res = await db.prepare(sql).all<ProductMasterRow>();
    for (const r of (res?.results || [])) {
      if (typeof r?.name !== 'string' || !r.name) continue;
      const fallback = resolveUnitDisplayMeta(r.name);
      map.set(String(r.name).trim().toLowerCase(), {
        name: r.name,
        nameBn: (typeof r.nameBn === 'string' && r.nameBn) || fallback.nameBn,
        shortName: (typeof r.shortName === 'string' && r.shortName) || fallback.shortName,
      });
    }
  } catch { /* fallback defaults apply */ }
  return map;
}

function parseUnitConfigSafe(raw: unknown): UnitConfigLike | null {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as UnitConfigLike) : null;
  } catch { return null; }
}

/**
 * Create a clean-Shop Standard Product with optional Bangla name & multi-unit configuration.
 * Uses the existing immutable owner_product_create_receipts -> products path, then upserts
 * additive owner_product_metadata (0027) while keeping products.current_unit_revision = 0.
 */
export async function createOwnerProductWithMetadata(
  scope: OwnerOrStaffWriteScopeLike | null | undefined,
  { token, ownerSubject, input: rawInput }: { readonly token?: unknown; readonly ownerSubject?: unknown; readonly input?: unknown } = {},
) {
  if (!rawInput || typeof rawInput !== 'object' || Array.isArray(rawInput)) {
    return { status: 'invalid', message: 'Invalid product payload.' };
  }
  const input = rawInput as Record<string, unknown>;
  if (false) {
    return { status: 'invalid', message: 'Invalid product payload.' };
  }
  const nameBn = input.nameBn !== undefined ? cleanText(String(input.nameBn ?? ''), 160) : '';
  if (nameBn === null) return { status: 'invalid', message: 'Invalid Bangla product name.' };

  const baseUnit = typeof input.unit === 'string' && input.unit.trim() ? input.unit.trim() : 'pcs';
  let normalizedConfig = null;
  try {
    normalizedConfig = normalizeUnitConfig(input.unitConfig ?? null, baseUnit);
  } catch (err) {
    return { status: 'invalid', message: err instanceof Error ? err.message : 'Invalid unit configuration.' };
  }

  let normalizedTileSpec: OwnerTileSpec | null = null;
  if (Object.hasOwn(input, 'tileSpec') && input.tileSpec !== null && input.tileSpec !== undefined) {
    try {
      normalizedTileSpec = normalizeOwnerTileSpec(input.tileSpec, String(input.unit ?? 'Pcs'));
    } catch (err) {
      return { status: 'invalid', message: err instanceof Error ? err.message : 'Invalid tile specification.' };
    }
  }

  const rawOpeningStock = input.stock !== undefined && input.stock !== null && String(input.stock).trim() !== ''
    ? String(input.stock).trim()
    : '0';
  const openingMicro = toStockMicro(rawOpeningStock);
  if (openingMicro === null) {
    return { status: 'invalid', message: 'Opening stock must be a valid non-negative number.' };
  }

  const coreDraft = {
    operationId: input.operationId,
    name: input.name,
    brand: input.brand ?? '',
    category: input.category ?? '',
    unit: input.unit ?? '',
    barcode: input.barcode ?? '',
    purchasePrice: String(input.purchasePrice ?? '0'),
    sellingPrice: String(input.sellingPrice ?? '0'),
    stock: '0',
    minStock: String(input.minStock ?? '0'),
    productType: input.productType ?? 'Standard',
    components: Array.isArray(input.components) ? input.components : [],
  };

  const created = await createOwnerProduct(scope, { token, ownerSubject, input: coreDraft });
  if (created.status !== 'created' && created.status !== 'replayed') {
    return created;
  }

  const tables = await existingTables(scope?.shopDb, ['owner_product_metadata', 'owner_mvp_product_stock', 'owner_stock_movements', 'owner_product_tile_specs']);
  const needMeta = tables.has('owner_product_metadata') && Boolean(nameBn || normalizedConfig);
  const needTileSpec = tables.has('owner_product_tile_specs') && Boolean(normalizedTileSpec);
  const needOpeningStock = openingMicro > 0 && tables.has('owner_mvp_product_stock');
  let persistedStockMicro = 0;
  if (needMeta || needTileSpec || needOpeningStock) {
    const auth = await authContext(scope, token);
    if (!auth) return { status: 'denied' };
    const nowMs = Date.now();
    const stmts = [];
    if (needMeta) {
      const unitConfigJson = normalizedConfig ? JSON.stringify(normalizedConfig) : '';
      stmts.push(
        auth.db.prepare(`
          INSERT INTO owner_product_metadata(product_id, name_bn, unit_config_json, updated_at_ms)
          SELECT ?, ?, ?, ? WHERE ${auth.sql}
            AND EXISTS(SELECT 1 FROM products WHERE product_id=? AND is_deleted=0)
          ON CONFLICT(product_id) DO NOTHING
        `).bind(created.id, nameBn, unitConfigJson, nowMs, ...auth.bindings, created.id)
      );
    }
    if (needTileSpec && normalizedTileSpec) {
      stmts.push(
        auth.db.prepare(`
          INSERT INTO owner_product_tile_specs(
            product_id, enabled, length_text, width_text, dimension_unit,
            pieces_per_box, box_unit_name, coverage_policy, manufacturer_sqft_per_box_text,
            default_fulfillment, selling_pricing_unit, purchase_pricing_unit,
            selling_sqft_price_paisa, purchase_sqft_price_paisa, updated_at_ms
          )
          SELECT ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
          WHERE ${auth.sql}
            AND EXISTS(SELECT 1 FROM products WHERE product_id=? AND is_deleted=0)
          ON CONFLICT(product_id) DO NOTHING
        `).bind(
          created.id,
          normalizedTileSpec.length,
          normalizedTileSpec.width,
          normalizedTileSpec.dimensionUnit,
          normalizedTileSpec.piecesPerBox,
          normalizedTileSpec.boxUnitName,
          normalizedTileSpec.coveragePolicy,
          normalizedTileSpec.manufacturerSqftPerBox || '',
          normalizedTileSpec.defaultFulfillment,
          normalizedTileSpec.sellingPricingUnit,
          normalizedTileSpec.purchasePricingUnit,
          normalizedTileSpec.sellingSqftPricePaisa,
          normalizedTileSpec.purchaseSqftPricePaisa,
          nowMs,
          ...auth.bindings,
          created.id,
        )
      );
    }
    if (needOpeningStock) {
      const hasMovements = tables.has('owner_stock_movements');
      const refId = 'OPN-' + String(input.operationId);
      const notAppliedSql = hasMovements
        ? `AND NOT EXISTS(SELECT 1 FROM owner_stock_movements WHERE product_id=? AND movement_type='Opening' AND reference_id=?)`
        : '';
      const notAppliedBinds = hasMovements ? [created.id, refId] : [];
      stmts.push(
        auth.db.prepare(`
          INSERT INTO owner_mvp_product_stock(product_id, quantity_micro)
          SELECT ?, ? WHERE ${auth.sql}
            AND EXISTS(SELECT 1 FROM products WHERE product_id=? AND is_deleted=0)
            AND NOT EXISTS(SELECT 1 FROM owner_mvp_product_stock WHERE product_id=?)
            ${notAppliedSql}
          ON CONFLICT(product_id) DO NOTHING
        `).bind(created.id, openingMicro, ...auth.bindings, created.id, created.id, ...notAppliedBinds)
      );
      if (hasMovements) {
        const moveDate = dhakaTodayIso(nowMs);
        const actorId = 'google:' + String(ownerSubject || 'owner');
        const unitCostPaisa = toPaisa(coreDraft.purchasePrice) ?? 0;
        stmts.push(
          auth.db.prepare(`
            INSERT INTO owner_stock_movements(
              product_id, movement_date, movement_type, qty_delta_micro, balance_after_micro,
              unit_cost_paisa, reference_id, reason_text, notes_text, actor_id, created_at_ms
            )
            SELECT ?, ?, 'Opening', ?, ?, ?, ?, 'Opening Stock', 'Opening stock on product creation', ?, ?
            WHERE ${auth.sql}
              AND EXISTS(SELECT 1 FROM products WHERE product_id=? AND is_deleted=0)
              AND EXISTS(SELECT 1 FROM owner_mvp_product_stock WHERE product_id=? AND quantity_micro=?)
              AND NOT EXISTS(SELECT 1 FROM owner_stock_movements WHERE product_id=? AND movement_type='Opening' AND reference_id=?)
          `).bind(
            created.id, moveDate, openingMicro, openingMicro, unitCostPaisa,
            refId, actorId, nowMs, ...auth.bindings, created.id, created.id, openingMicro, created.id, refId
          )
        );
      }
    }
    const stockReadSql = tables.has('owner_mvp_product_stock')
      ? `COALESCE((SELECT quantity_micro FROM owner_mvp_product_stock WHERE product_id=?), 0)`
      : `0`;
    const stockReadBinds = tables.has('owner_mvp_product_stock') ? [created.id] : [];
    stmts.push(
      auth.db.prepare(`SELECT ${auth.sql} AS allowed, ${stockReadSql} AS stock_micro`)
        .bind(...auth.bindings, ...stockReadBinds)
    );
    const results = await auth.db.batch<D1QueryResultLike<ProductMasterRow>>(stmts);
    const gate = results[results.length - 1];
    if (results.some(r => !r?.success)) throw new Error('Product metadata or opening stock save unavailable');
    if (gate.results?.[0]?.allowed !== 1) return { status: 'denied' };
    persistedStockMicro = Number(gate.results?.[0]?.stock_micro ?? 0);
  }

  return {
    status: created.status,
    id: created.id,
    nameBn,
    unitConfig: normalizedConfig,
    tileSpec: normalizedTileSpec,
    stock: persistedStockMicro / MICRO,
  };
}

export async function updateOwnerProduct(
  scope: OwnerOrStaffWriteScopeLike | null | undefined,
  { token, ownerSubject, productId, payload: rawPayload }: { readonly token?: unknown; readonly ownerSubject?: unknown; readonly productId?: unknown; readonly payload?: unknown } = {},
) {
  if (typeof productId !== 'string' || !PRODUCT_ID.test(productId)) return { status: 'invalid', message: 'Invalid product ID.' };
  if (!rawPayload || typeof rawPayload !== 'object' || Array.isArray(rawPayload)) return { status: 'invalid', message: 'Invalid product payload.' };
  const payload = rawPayload as Record<string, unknown>;

  const name = cleanText(payload.name ?? payload['Product Name'], 120);
  if (!name) return { status: 'invalid', message: 'Product name is required.' };
  const hasNameBn = payload.nameBn !== undefined || payload['Product Name BN'] !== undefined;
  const nameBn = hasNameBn ? cleanText(String(payload.nameBn ?? payload['Product Name BN'] ?? ''), 160) : null;
  if (hasNameBn && nameBn === null) return { status: 'invalid', message: 'Invalid Bangla product name.' };

  const brand = cleanText(payload.brand ?? payload.Brand ?? '', 120);
  const category = cleanText(payload.category ?? payload.Category ?? 'Uncategorized', 120) || 'Uncategorized';
  const rawUnit = payload.unit !== undefined ? payload.unit : payload.Unit;
  const parsedUnit = rawUnit === undefined || rawUnit === null ? '' : cleanText(rawUnit, 80);
  const requestedUnit = parsedUnit ? parsedUnit : null;
  const barcode = cleanText(payload.barcode ?? payload.Barcode ?? '', 120);
  const purchasePrice = String(payload.purchasePrice ?? payload['Purchase Price'] ?? '0').trim();
  const sellingPrice = String(payload.sellingPrice ?? payload['Selling Price'] ?? '0').trim();
  const minStock = String(payload.minStock ?? payload['Minimum Stock'] ?? '0').trim();
  if (brand === null || parsedUnit === null || barcode === null || !PRICE.test(purchasePrice) || !PRICE.test(sellingPrice) || !QUANTITY.test(minStock)) {
    return { status: 'invalid', message: 'Invalid product fields or prices.' };
  }

  const rawStockVal = payload.stock !== undefined ? payload.stock : payload['Current Stock'];
  const hasStockInput = rawStockVal !== undefined && rawStockVal !== null && String(rawStockVal).trim() !== '';
  const targetStockMicro = hasStockInput ? toStockMicro(rawStockVal) : null;
  if (hasStockInput && targetStockMicro === null) {
    return { status: 'invalid', message: 'Opening / current stock must be a valid non-negative number.' };
  }

  const hasUnitConfig = Object.hasOwn(payload, 'unitConfig');
  const hasTileSpec = Object.hasOwn(payload, 'tileSpec');
  const auth = await authContext(scope, token);
  if (!auth) return { status: 'denied' };

  const tables = await existingTables(auth.db, ['owner_product_metadata', 'owner_mvp_product_stock', 'owner_stock_movements', 'owner_product_tile_specs']);
  let normalizedConfig = null;
  if (hasUnitConfig && payload.unitConfig !== null) {
    let baseForValidation = requestedUnit;
    if (!baseForValidation) {
      const existingRow = await auth.db.prepare(
        `SELECT base_unit_name FROM products WHERE product_id=? AND is_deleted=0 LIMIT 1`
      ).bind(productId).first<ProductMasterRow>().catch(() => null);
      baseForValidation = (typeof existingRow?.base_unit_name === 'string' && existingRow.base_unit_name) || 'pcs';
    }
    try {
      normalizedConfig = normalizeUnitConfig(payload.unitConfig, baseForValidation);
    } catch (err) {
      return { status: 'invalid', message: err instanceof Error ? err.message : 'Invalid unit configuration.' };
    }
  }

  let normalizedTileSpec: OwnerTileSpec | null = null;
  if (hasTileSpec && payload.tileSpec !== null && payload.tileSpec !== undefined) {
    let baseForTile: string = requestedUnit || '';
    if (!baseForTile) {
      const existingRow = await auth.db.prepare(
        `SELECT base_unit_name FROM products WHERE product_id=? AND is_deleted=0 LIMIT 1`
      ).bind(productId).first<ProductMasterRow>().catch(() => null);
      baseForTile = (typeof existingRow?.base_unit_name === 'string' && existingRow.base_unit_name) || 'pcs';
    }
    try {
      normalizedTileSpec = normalizeOwnerTileSpec(payload.tileSpec, baseForTile);
    } catch (err) {
      return { status: 'invalid', message: err instanceof Error ? err.message : 'Invalid tile specification.' };
    }
  }

  let currentMicro = 0;
  let stockDeltaMicro = 0;
  let shouldUpdateStock = false;
  if (hasStockInput && targetStockMicro !== null && tables.has('owner_mvp_product_stock')) {
    const curRow = await auth.db.prepare(
      `SELECT quantity_micro FROM owner_mvp_product_stock WHERE product_id=? LIMIT 1`
    ).bind(productId).first<ProductMasterRow>().catch(() => null);
    currentMicro = Number(curRow?.quantity_micro ?? 0);
    stockDeltaMicro = targetStockMicro - currentMicro;
    if (stockDeltaMicro !== 0) shouldUpdateStock = true;
  }

  const stockCasSql = shouldUpdateStock
    ? `AND COALESCE((SELECT s.quantity_micro FROM owner_mvp_product_stock s WHERE s.product_id=?), 0) = ?`
    : '';
  const stockCasBinds = shouldUpdateStock ? [productId, currentMicro] : [];
  const existingStockCol = shouldUpdateStock
    ? `, COALESCE((SELECT s.quantity_micro FROM owner_mvp_product_stock s WHERE s.product_id=products.product_id), 0) AS current_micro`
    : '';

  const stmts = [
    auth.db.prepare(`
      UPDATE products
      SET product_name=?, brand_text=?, category_name=?,
          barcode_text=?, purchase_price_text=?, selling_price_text=?,
          minimum_stock_text=?, record_version=record_version+1
      WHERE product_id=? AND is_deleted=0
        AND (? IS NULL OR base_unit_name=?)
        ${stockCasSql}
        AND ${auth.sql}
      RETURNING product_id
    `).bind(name, brand, category, barcode, purchasePrice, sellingPrice, minStock, productId, requestedUnit, requestedUnit, ...stockCasBinds, ...auth.bindings),
    auth.db.prepare(`SELECT base_unit_name${existingStockCol} FROM products WHERE product_id=? AND is_deleted=0 LIMIT 1`).bind(productId),
    auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings),
  ];

  if (tables.has('owner_product_tile_specs') && hasTileSpec) {
    const nowMs = Date.now();
    if (normalizedTileSpec) {
      stmts.push(
        auth.db.prepare(`
          INSERT INTO owner_product_tile_specs(
            product_id, enabled, length_text, width_text, dimension_unit,
            pieces_per_box, box_unit_name, coverage_policy, manufacturer_sqft_per_box_text,
            default_fulfillment, selling_pricing_unit, purchase_pricing_unit,
            selling_sqft_price_paisa, purchase_sqft_price_paisa, updated_at_ms
          )
          SELECT ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
          WHERE ${auth.sql}
            AND EXISTS(SELECT 1 FROM products WHERE product_id=? AND is_deleted=0 AND (? IS NULL OR base_unit_name=?))
            ${stockCasSql}
          ON CONFLICT(product_id) DO UPDATE SET
            enabled = 1,
            length_text = excluded.length_text,
            width_text = excluded.width_text,
            dimension_unit = excluded.dimension_unit,
            pieces_per_box = excluded.pieces_per_box,
            box_unit_name = excluded.box_unit_name,
            coverage_policy = excluded.coverage_policy,
            manufacturer_sqft_per_box_text = excluded.manufacturer_sqft_per_box_text,
            default_fulfillment = excluded.default_fulfillment,
            selling_pricing_unit = excluded.selling_pricing_unit,
            purchase_pricing_unit = excluded.purchase_pricing_unit,
            selling_sqft_price_paisa = excluded.selling_sqft_price_paisa,
            purchase_sqft_price_paisa = excluded.purchase_sqft_price_paisa,
            updated_at_ms = excluded.updated_at_ms
          WHERE ${auth.sql} ${stockCasSql}
        `).bind(
          productId,
          normalizedTileSpec.length,
          normalizedTileSpec.width,
          normalizedTileSpec.dimensionUnit,
          normalizedTileSpec.piecesPerBox,
          normalizedTileSpec.boxUnitName,
          normalizedTileSpec.coveragePolicy,
          normalizedTileSpec.manufacturerSqftPerBox || '',
          normalizedTileSpec.defaultFulfillment,
          normalizedTileSpec.sellingPricingUnit,
          normalizedTileSpec.purchasePricingUnit,
          normalizedTileSpec.sellingSqftPricePaisa,
          normalizedTileSpec.purchaseSqftPricePaisa,
          nowMs,
          ...auth.bindings, productId, requestedUnit, requestedUnit, ...stockCasBinds,
          ...auth.bindings, ...stockCasBinds,
        )
      );
    } else {
      stmts.push(
        auth.db.prepare(`
          DELETE FROM owner_product_tile_specs
          WHERE product_id=? AND ${auth.sql} ${stockCasSql}
        `).bind(productId, ...auth.bindings, ...stockCasBinds)
      );
    }
  }

  if (tables.has('owner_product_metadata') && (hasNameBn || hasUnitConfig)) {
    const nowMs = Date.now();
    const nextBn = hasNameBn ? nameBn : null;
    const nextCfgJson = hasUnitConfig ? (normalizedConfig ? JSON.stringify(normalizedConfig) : '') : null;
    stmts.push(
      auth.db.prepare(`
        INSERT INTO owner_product_metadata(product_id, name_bn, unit_config_json, updated_at_ms)
        SELECT ?, COALESCE(?, ''), COALESCE(?, ''), ?
        WHERE ${auth.sql}
          AND EXISTS(SELECT 1 FROM products WHERE product_id=? AND is_deleted=0 AND (? IS NULL OR base_unit_name=?))
          ${stockCasSql}
        ON CONFLICT(product_id) DO UPDATE
          SET name_bn = COALESCE(?, owner_product_metadata.name_bn),
              unit_config_json = COALESCE(?, owner_product_metadata.unit_config_json),
              updated_at_ms = excluded.updated_at_ms
          WHERE ${auth.sql} ${stockCasSql}
      `).bind(
        productId, nextBn, nextCfgJson, nowMs,
        ...auth.bindings, productId, requestedUnit, requestedUnit, ...stockCasBinds,
        nextBn, nextCfgJson, ...auth.bindings, ...stockCasBinds
      )
    );
  }

  if (shouldUpdateStock) {
    const nowMs = Date.now();
    if (tables.has('owner_stock_movements')) {
      const refId = nextOwnerRecordId('ADJ-');
      const moveDate = dhakaTodayIso(nowMs);
      const actorId = 'google:' + String(ownerSubject || 'owner');
      const unitCostPaisa = toPaisa(purchasePrice) ?? 0;
      stmts.push(
        auth.db.prepare(`
          INSERT INTO owner_stock_movements(
            product_id, movement_date, movement_type, qty_delta_micro, balance_after_micro,
            unit_cost_paisa, reference_id, reason_text, notes_text, actor_id, created_at_ms
          )
          SELECT ?, ?, 'Adjustment', ?, ?, ?, ?, 'Product Edit', 'Stock updated via Edit Product', ?, ?
          WHERE ${auth.sql}
            AND EXISTS(SELECT 1 FROM products WHERE product_id=? AND is_deleted=0 AND (? IS NULL OR base_unit_name=?))
            ${stockCasSql}
        `).bind(
          productId, moveDate, stockDeltaMicro, targetStockMicro, unitCostPaisa,
          refId, actorId, nowMs, ...auth.bindings, productId, requestedUnit, requestedUnit, ...stockCasBinds
        )
      );
    }
    stmts.push(
      auth.db.prepare(`
        INSERT INTO owner_mvp_product_stock(product_id, quantity_micro)
        SELECT ?, ?
        WHERE ${auth.sql}
          AND EXISTS(SELECT 1 FROM products WHERE product_id=? AND is_deleted=0 AND (? IS NULL OR base_unit_name=?))
          ${stockCasSql}
        ON CONFLICT(product_id) DO UPDATE
          SET quantity_micro = excluded.quantity_micro
          WHERE ${auth.sql} AND owner_mvp_product_stock.quantity_micro = ?
      `).bind(
        productId, targetStockMicro,
        ...auth.bindings, productId, requestedUnit, requestedUnit, ...stockCasBinds,
        ...auth.bindings, currentMicro
      )
    );
  }

  const results = await auth.db.batch<D1QueryResultLike<ProductMasterRow>>(stmts);
  const [upd, existing, gate] = results;
  if (results.some(r => !r?.success)) throw new Error('Product update unavailable');
  if (gate.results?.[0]?.allowed !== 1) return { status: 'denied' };
  if (!upd.results?.length) {
    const existingRow = existing.results?.[0];
    if (existingRow) {
      if (requestedUnit !== null && existingRow.base_unit_name !== requestedUnit) {
        return { status: 'conflict', message: 'Base stock unit is sealed and cannot be changed directly.' };
      }
      if (shouldUpdateStock && Number(existingRow.current_micro) !== currentMicro) {
        return { status: 'conflict', message: 'Product stock changed concurrently; reload and try again.' };
      }
      if (requestedUnit !== null) {
        return { status: 'conflict', message: 'Base stock unit is sealed and cannot be changed directly.' };
      }
    }
    return { status: 'not-found' };
  }
  return { status: 'updated', productId, ...(shouldUpdateStock && targetStockMicro !== null ? { stock: targetStockMicro / MICRO } : {}) };
}

export async function setOwnerProductStatus(
  scope: OwnerOrStaffWriteScopeLike | null | undefined,
  { token, productId, status }: { readonly token?: unknown; readonly productId?: unknown; readonly status?: unknown } = {},
) {
  if (typeof productId !== 'string' || !PRODUCT_ID.test(productId) || (status !== 'Active' && status !== 'Inactive')) {
    return { status: 'invalid', message: 'Invalid product ID or status.' };
  }
  const auth = await authContext(scope, token);
  if (!auth) return { status: 'denied' };

  const [upd, gate] = await auth.db.batch<D1QueryResultLike<ProductMasterRow>>([
    auth.db.prepare(`
      UPDATE products SET status=?, record_version=record_version+1
      WHERE product_id=? AND is_deleted=0 AND ${auth.sql}
      RETURNING product_id
    `).bind(status, productId, ...auth.bindings),
    auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings),
  ]);
  if (!upd?.success || !gate?.success) throw new Error('Product status update unavailable');
  if (gate.results?.[0]?.allowed !== 1) return { status: 'denied' };
  if (!upd.results?.length) return { status: 'not-found' };
  return { status: 'updated', productId, productStatus: status };
}

export async function adjustOwnerProductStock(
  scope: OwnerOrStaffWriteScopeLike | null | undefined,
  { token, ownerSubject = 'owner', productId, delta, parts = null, reason = 'Manual Adjustment', movementType = 'Adjustment', note = '' }: {
    readonly token?: unknown;
    readonly ownerSubject?: unknown;
    readonly productId?: unknown;
    readonly delta?: unknown;
    readonly parts?: unknown;
    readonly reason?: unknown;
    readonly movementType?: string;
    readonly note?: unknown;
  } = {},
) {
  if (typeof productId !== 'string' || !PRODUCT_ID.test(productId)) return { status: 'invalid', message: 'Invalid product ID.' };
  const cleanNote = cleanText(String(note ?? ''), 250);
  const cleanReason = cleanText(String(reason ?? 'Manual Adjustment'), 120) || 'Manual Adjustment';
  const safeMoveType = ['Opening', 'Adjustment', 'Damage', 'Audit'].includes(movementType) ? movementType : 'Adjustment';
  if (cleanNote === null || cleanReason === null) return { status: 'invalid', message: 'Invalid adjustment note or reason.' };

  const auth = await authContext(scope, token);
  if (!auth) return { status: 'denied' };

  const tables = await existingTables(auth.db, ['owner_product_metadata', 'owner_stock_movements']);

  let numDelta = Number(delta);
  if (parts && typeof parts === 'object' && !Array.isArray(parts)) {
    let baseUnit = 'pcs';
    let unitConfig = null;
    try {
      const prodRow = await auth.db.prepare(
        tables.has('owner_product_metadata')
          ? `SELECT p.base_unit_name, COALESCE(m.unit_config_json,'') AS unit_config_json
             FROM products p LEFT JOIN owner_product_metadata m ON m.product_id=p.product_id
             WHERE p.product_id=? AND p.is_deleted=0 LIMIT 1`
          : `SELECT base_unit_name, '' AS unit_config_json FROM products WHERE product_id=? AND is_deleted=0 LIMIT 1`
      ).bind(productId).first();
      if (!prodRow) {
        const [gate] = await auth.db.batch<D1QueryResultLike<ProductMasterRow>>([auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings)]);
        return gate?.results?.[0]?.allowed === 1
          ? { status: 'conflict', message: 'Product missing or deleted.' }
          : { status: 'denied' };
      }
      baseUnit = String(prodRow.base_unit_name || 'pcs');
      unitConfig = parseUnitConfigSafe(prodRow.unit_config_json);
      numDelta = resolveCompoundQuantityToBase(parts, { baseUnit, unitConfig });
    } catch (err) {
      return { status: 'invalid', message: err instanceof Error ? err.message : 'Invalid compound quantity.' };
    }
  }

  if (!Number.isFinite(numDelta) || numDelta === 0) return { status: 'invalid', message: 'Stock adjustment delta must be non-zero.' };
  const deltaMicro = Math.round(numDelta * MICRO);
  if (!Number.isSafeInteger(deltaMicro) || deltaMicro === 0) return { status: 'invalid', message: 'Invalid stock delta.' };

  const nowMs = Date.now();
  const moveDate = dhakaTodayIso(nowMs);
  const refId = nextOwnerRecordId('ADJ-');
  const actorId = 'google:' + String(ownerSubject || 'owner');
  const hasMovements = tables.has('owner_stock_movements');

  const stmts = [];
  let updIndex = 0;
  if (deltaMicro > 0) {
    stmts.push(
      auth.db.prepare(`
        INSERT INTO owner_mvp_product_stock(product_id, quantity_micro)
        SELECT ?, ? WHERE ${auth.sql}
          AND EXISTS(SELECT 1 FROM products WHERE product_id=? AND is_deleted=0)
        ON CONFLICT(product_id) DO UPDATE
          SET quantity_micro = quantity_micro + excluded.quantity_micro
          WHERE ${auth.sql}
        RETURNING quantity_micro
      `).bind(productId, deltaMicro, ...auth.bindings, productId, ...auth.bindings)
    );
    if (hasMovements) {
      stmts.push(
        auth.db.prepare(`
          INSERT INTO owner_stock_movements(
            product_id, movement_date, movement_type, qty_delta_micro, balance_after_micro,
            unit_cost_paisa, reference_id, reason_text, notes_text, actor_id, created_at_ms
          )
          SELECT s.product_id, ?, ?, ?, s.quantity_micro, 0, ?, ?, ?, ?, ?
          FROM owner_mvp_product_stock s
          WHERE s.product_id=?
            AND EXISTS(SELECT 1 FROM products WHERE product_id=? AND is_deleted=0)
            AND ${auth.sql}
        `).bind(moveDate, safeMoveType, deltaMicro, refId, cleanReason, cleanNote, actorId, nowMs, productId, productId, ...auth.bindings)
      );
    }
  } else if (hasMovements) {
    stmts.push(
      auth.db.prepare(`
        INSERT INTO owner_stock_movements(
          product_id, movement_date, movement_type, qty_delta_micro, balance_after_micro,
          unit_cost_paisa, reference_id, reason_text, notes_text, actor_id, created_at_ms
        )
        SELECT s.product_id, ?, ?, ?, s.quantity_micro + ?, 0, ?, ?, ?, ?, ?
        FROM owner_mvp_product_stock s
        WHERE s.product_id=?
          AND s.quantity_micro + ? >= 0
          AND EXISTS(SELECT 1 FROM products WHERE product_id=? AND is_deleted=0)
          AND ${auth.sql}
      `).bind(moveDate, safeMoveType, deltaMicro, deltaMicro, refId, cleanReason, cleanNote, actorId, nowMs, productId, deltaMicro, productId, ...auth.bindings)
    );
    updIndex = 1;
    stmts.push(
      auth.db.prepare(`
        UPDATE owner_mvp_product_stock
        SET quantity_micro = CASE WHEN product_id=? THEN quantity_micro + ? ELSE quantity_micro END
        WHERE product_id=?
          AND quantity_micro + ? >= 0
          AND EXISTS(SELECT 1 FROM products WHERE product_id=? AND is_deleted=0)
          AND EXISTS(SELECT 1 FROM owner_stock_movements WHERE reference_id=?)
          AND ${auth.sql}
        RETURNING quantity_micro
      `).bind(productId, deltaMicro, productId, deltaMicro, productId, refId, ...auth.bindings)
    );
  } else {
    stmts.push(
      auth.db.prepare(`
        UPDATE owner_mvp_product_stock
        SET quantity_micro = CASE WHEN product_id=? THEN quantity_micro + ? ELSE quantity_micro END
        WHERE product_id=?
          AND quantity_micro + ? >= 0
          AND EXISTS(SELECT 1 FROM products WHERE product_id=? AND is_deleted=0)
          AND ${auth.sql}
        RETURNING quantity_micro
      `).bind(productId, deltaMicro, productId, deltaMicro, productId, ...auth.bindings)
    );
  }
  stmts.push(auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings));

  const results = await auth.db.batch<D1QueryResultLike<ProductMasterRow>>(stmts);
  if (results.some(r => !r?.success)) throw new Error('Stock adjustment unavailable');
  const gate = results[results.length - 1];
  const upd = results[updIndex];
  if (gate.results?.[0]?.allowed !== 1) return { status: 'denied' };
  if (!upd.results?.length) return { status: 'conflict', message: 'Product missing or adjustment would drop stock below zero.' };

  const newMicro = Number(upd.results[0].quantity_micro ?? 0);
  return { status: 'adjusted', productId, stock: newMicro / MICRO, referenceId: refId };
}

export async function addOwnerProductCategory(
  scope: OwnerOrStaffWriteScopeLike | null | undefined,
  { token, name, nameBn = '' }: { readonly token?: unknown; readonly name?: unknown; readonly nameBn?: unknown } = {},
) {
  const cleanName = cleanText(name, 120);
  const cleanBn = cleanText(String(nameBn ?? ''), 160);
  if (!cleanName || cleanBn === null) return { status: 'invalid', message: 'Valid category name is required.' };
  const auth = await authContext(scope, token);
  if (!auth) return { status: 'denied' };

  const id = nextOwnerRecordId('CAT-');
  const now = new Date().toISOString();
  const tables = await existingTables(auth.db, ['owner_category_metadata']);
  const stmts = [
    auth.db.prepare(`
      INSERT INTO product_categories(category_id, category_name, status, created_at)
      SELECT ?, ?, 'Active', ? WHERE ${auth.sql}
        AND NOT EXISTS(SELECT 1 FROM product_categories WHERE lower(category_name)=lower(?))
      RETURNING category_id
    `).bind(id, cleanName, now, ...auth.bindings, cleanName),
    auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings),
  ];
  if (tables.has('owner_category_metadata') && cleanBn) {
    stmts.push(
      auth.db.prepare(`
        INSERT INTO owner_category_metadata(category_id, name_bn, updated_at_ms)
        SELECT ?, ?, ? WHERE ${auth.sql}
          AND EXISTS(SELECT 1 FROM product_categories WHERE category_id=?)
      `).bind(id, cleanBn, Date.now(), ...auth.bindings, id)
    );
  }
  const results = await auth.db.batch<D1QueryResultLike<ProductMasterRow>>(stmts);
  const [ins, gate] = results;
  if (results.some(r => !r?.success)) throw new Error('Category create unavailable');
  if (gate.results?.[0]?.allowed !== 1) return { status: 'denied' };
  if (!ins.results?.length) return { status: 'conflict', message: 'Category already exists.' };
  return { status: 'created', id, name: cleanName, nameBn: cleanBn };
}

export async function updateOwnerProductCategory(
  scope: OwnerOrStaffWriteScopeLike | null | undefined,
  { token, categoryId, name, nameBn = '' }: { readonly token?: unknown; readonly categoryId?: unknown; readonly name?: unknown; readonly nameBn?: unknown } = {},
) {
  if (typeof categoryId !== 'string' || !CAT_ID.test(categoryId)) {
    return { status: 'invalid', message: 'Invalid category ID.' };
  }
  const cleanName = cleanText(name, 120);
  const cleanBn = cleanText(String(nameBn ?? ''), 160);
  if (!cleanName || cleanBn === null) return { status: 'invalid', message: 'Valid category name and Bangla name are required.' };
  const auth = await authContext(scope, token);
  if (!auth) return { status: 'denied' };

  const tables = await existingTables(auth.db, ['owner_category_metadata']);
  const existing = await auth.db.prepare(
    `SELECT category_name FROM product_categories WHERE category_id=? LIMIT 1`
  ).bind(categoryId).first().catch(() => null);
  const oldName = existing?.category_name || '';

  const stmts = [
    auth.db.prepare(`
      UPDATE product_categories SET category_name=?
      WHERE category_id=? AND ${auth.sql}
        AND NOT EXISTS(SELECT 1 FROM product_categories WHERE lower(category_name)=lower(?) AND category_id<>?)
      RETURNING category_id
    `).bind(cleanName, categoryId, ...auth.bindings, cleanName, categoryId),
    auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings),
  ];
  if (oldName && oldName !== cleanName) {
    stmts.push(
      auth.db.prepare(`
        UPDATE products SET category_name=?
        WHERE category_name=? AND is_deleted=0 AND ${auth.sql}
          AND EXISTS(SELECT 1 FROM product_categories WHERE category_id=? AND category_name=?)
      `).bind(cleanName, oldName, ...auth.bindings, categoryId, cleanName)
    );
  }
  if (tables.has('owner_category_metadata')) {
    stmts.push(
      auth.db.prepare(`
        INSERT INTO owner_category_metadata(category_id, name_bn, updated_at_ms)
        SELECT ?, ?, ? WHERE ${auth.sql}
          AND EXISTS(SELECT 1 FROM product_categories WHERE category_id=?)
        ON CONFLICT(category_id) DO UPDATE
          SET name_bn = excluded.name_bn, updated_at_ms = excluded.updated_at_ms
          WHERE ${auth.sql}
      `).bind(categoryId, cleanBn, Date.now(), ...auth.bindings, categoryId, ...auth.bindings)
    );
  }
  const results = await auth.db.batch<D1QueryResultLike<ProductMasterRow>>(stmts);
  const [upd, gate] = results;
  if (results.some(r => !r?.success)) throw new Error('Category update unavailable');
  if (gate.results?.[0]?.allowed !== 1) return { status: 'denied' };
  if (!upd.results?.length) {
    return existing ? { status: 'conflict', message: 'Another category with this name already exists.' } : { status: 'not-found' };
  }
  return { status: 'updated', id: categoryId, name: cleanName, nameBn: cleanBn };
}

export async function setOwnerProductCategoryStatus(
  scope: OwnerOrStaffWriteScopeLike | null | undefined,
  { token, categoryId, status }: { readonly token?: unknown; readonly categoryId?: unknown; readonly status?: unknown } = {},
) {
  if (typeof categoryId !== 'string' || !CAT_ID.test(categoryId) || (status !== 'Active' && status !== 'Inactive')) {
    return { status: 'invalid', message: 'Invalid category ID or status.' };
  }
  const auth = await authContext(scope, token);
  if (!auth) return { status: 'denied' };

  const [upd, gate] = await auth.db.batch<D1QueryResultLike<ProductMasterRow>>([
    auth.db.prepare(`UPDATE product_categories SET status=? WHERE category_id=? AND ${auth.sql} RETURNING category_id`)
      .bind(status, categoryId, ...auth.bindings),
    auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings),
  ]);
  if (!upd?.success || !gate?.success) throw new Error('Category status update unavailable');
  if (gate.results?.[0]?.allowed !== 1) return { status: 'denied' };
  if (!upd.results?.length) return { status: 'not-found' };
  return { status: 'updated', id: categoryId, categoryStatus: status };
}

export async function deleteOwnerProductCategory(
  scope: OwnerOrStaffWriteScopeLike | null | undefined,
  { token, categoryId }: { readonly token?: unknown; readonly categoryId?: unknown } = {},
) {
  if (typeof categoryId !== 'string' || !CAT_ID.test(categoryId)) {
    return { status: 'invalid', message: 'Invalid category ID.' };
  }
  const auth = await authContext(scope, token);
  if (!auth) return { status: 'denied' };

  const tables = await existingTables(auth.db, ['owner_category_metadata']);
  const stmts = [];
  if (tables.has('owner_category_metadata')) {
    stmts.push(
      auth.db.prepare(`DELETE FROM owner_category_metadata WHERE category_id=? AND ${auth.sql}`)
        .bind(categoryId, ...auth.bindings)
    );
  }
  const delIndex = stmts.length;
  stmts.push(
    auth.db.prepare(`DELETE FROM product_categories WHERE category_id=? AND ${auth.sql} RETURNING category_id`)
      .bind(categoryId, ...auth.bindings),
    auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings)
  );
  const results = await auth.db.batch<D1QueryResultLike<ProductMasterRow>>(stmts);
  const del = results[delIndex];
  const gate = results[delIndex + 1];
  if (results.some(r => !r?.success)) throw new Error('Category delete unavailable');
  if (gate.results?.[0]?.allowed !== 1) return { status: 'denied' };
  if (!del.results?.length) return { status: 'not-found' };
  return { status: 'updated', id: categoryId, deleted: true };
}

export async function addOwnerProductUnit(
  scope: OwnerOrStaffWriteScopeLike | null | undefined,
  { token, name, nameBn = '', shortName = '' }: { readonly token?: unknown; readonly name?: unknown; readonly nameBn?: unknown; readonly shortName?: unknown } = {},
) {
  const cleanName = cleanText(name, 80);
  const cleanBn = cleanText(String(nameBn ?? ''), 160);
  const cleanShort = validateUnitShortName(shortName);
  if (!cleanName || cleanBn === null || cleanShort === null) {
    return { status: 'invalid', message: 'Unit name is required and short name must be 1–8 non-whitespace characters.' };
  }
  const auth = await authContext(scope, token);
  if (!auth) return { status: 'denied' };

  const id = nextOwnerRecordId('UNT-');
  const now = new Date().toISOString();
  const tables = await existingTables(auth.db, ['owner_unit_metadata']);
  const stmts = [
    auth.db.prepare(`
      INSERT INTO product_units(unit_id, unit_name, status, created_at)
      SELECT ?, ?, 'Active', ? WHERE ${auth.sql}
        AND NOT EXISTS(SELECT 1 FROM product_units WHERE lower(unit_name)=lower(?))
      RETURNING unit_id
    `).bind(id, cleanName, now, ...auth.bindings, cleanName),
    auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings),
  ];
  if (tables.has('owner_unit_metadata') && (cleanBn || cleanShort)) {
    stmts.push(
      auth.db.prepare(`
        INSERT INTO owner_unit_metadata(unit_id, name_bn, short_name, updated_at_ms)
        SELECT ?, ?, ?, ? WHERE ${auth.sql}
          AND EXISTS(SELECT 1 FROM product_units WHERE unit_id=?)
      `).bind(id, cleanBn, cleanShort, Date.now(), ...auth.bindings, id)
    );
  }
  const results = await auth.db.batch<D1QueryResultLike<ProductMasterRow>>(stmts);
  const [ins, gate] = results;
  if (results.some(r => !r?.success)) throw new Error('Unit create unavailable');
  if (gate.results?.[0]?.allowed !== 1) return { status: 'denied' };
  if (!ins.results?.length) return { status: 'conflict', message: 'Unit already exists.' };
  const fallback = resolveUnitDisplayMeta(cleanName);
  return {
    status: 'created',
    id,
    name: cleanName,
    nameBn: cleanBn || fallback.nameBn,
    shortName: cleanShort || fallback.shortName,
  };
}

export async function updateOwnerProductUnit(
  scope: OwnerOrStaffWriteScopeLike | null | undefined,
  { token, unitId, name, nameBn = '', shortName = '' }: { readonly token?: unknown; readonly unitId?: unknown; readonly name?: unknown; readonly nameBn?: unknown; readonly shortName?: unknown } = {},
) {
  if (typeof unitId !== 'string' || !UNIT_ID.test(unitId)) {
    return { status: 'invalid', message: 'Invalid unit ID.' };
  }
  const cleanName = cleanText(name, 80);
  const cleanBn = cleanText(String(nameBn ?? ''), 160);
  const cleanShort = validateUnitShortName(shortName);
  if (!cleanName || cleanBn === null || cleanShort === null) {
    return { status: 'invalid', message: 'Valid unit name and short name (1–8 non-whitespace chars) are required.' };
  }
  const auth = await authContext(scope, token);
  if (!auth) return { status: 'denied' };

  const tables = await existingTables(auth.db, ['owner_unit_metadata']);
  const existing = await auth.db.prepare(
    `SELECT unit_name FROM product_units WHERE unit_id=? LIMIT 1`
  ).bind(unitId).first().catch(() => null);

  const stmts = [
    auth.db.prepare(`
      UPDATE product_units SET unit_name=?
      WHERE unit_id=? AND ${auth.sql}
        AND NOT EXISTS(SELECT 1 FROM product_units WHERE lower(unit_name)=lower(?) AND unit_id<>?)
      RETURNING unit_id
    `).bind(cleanName, unitId, ...auth.bindings, cleanName, unitId),
    auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings),
  ];
  // Note: products.base_unit_name is sealed by trg_products_catalog_source_sealed;
  // product_units intentionally has no FK to products (see 0001_core_catalog.sql).
  if (tables.has('owner_unit_metadata')) {
    stmts.push(
      auth.db.prepare(`
        INSERT INTO owner_unit_metadata(unit_id, name_bn, short_name, updated_at_ms)
        SELECT ?, ?, ?, ? WHERE ${auth.sql}
          AND EXISTS(SELECT 1 FROM product_units WHERE unit_id=?)
        ON CONFLICT(unit_id) DO UPDATE
          SET name_bn = excluded.name_bn,
              short_name = excluded.short_name,
              updated_at_ms = excluded.updated_at_ms
          WHERE ${auth.sql}
      `).bind(unitId, cleanBn, cleanShort, Date.now(), ...auth.bindings, unitId, ...auth.bindings)
    );
  }
  const results = await auth.db.batch<D1QueryResultLike<ProductMasterRow>>(stmts);
  const [upd, gate] = results;
  if (results.some(r => !r?.success)) throw new Error('Unit update unavailable');
  if (gate.results?.[0]?.allowed !== 1) return { status: 'denied' };
  if (!upd.results?.length) {
    return existing ? { status: 'conflict', message: 'Another unit with this name already exists.' } : { status: 'not-found' };
  }
  const fallback = resolveUnitDisplayMeta(cleanName);
  return {
    status: 'updated',
    id: unitId,
    name: cleanName,
    nameBn: cleanBn || fallback.nameBn,
    shortName: cleanShort || fallback.shortName,
  };
}

export async function setOwnerProductUnitStatus(
  scope: OwnerOrStaffWriteScopeLike | null | undefined,
  { token, unitId, status }: { readonly token?: unknown; readonly unitId?: unknown; readonly status?: unknown } = {},
) {
  if (typeof unitId !== 'string' || !UNIT_ID.test(unitId) || (status !== 'Active' && status !== 'Inactive')) {
    return { status: 'invalid', message: 'Invalid unit ID or status.' };
  }
  const auth = await authContext(scope, token);
  if (!auth) return { status: 'denied' };

  const [upd, gate] = await auth.db.batch<D1QueryResultLike<ProductMasterRow>>([
    auth.db.prepare(`UPDATE product_units SET status=? WHERE unit_id=? AND ${auth.sql} RETURNING unit_id`)
      .bind(status, unitId, ...auth.bindings),
    auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings),
  ]);
  if (!upd?.success || !gate?.success) throw new Error('Unit status update unavailable');
  if (gate.results?.[0]?.allowed !== 1) return { status: 'denied' };
  if (!upd.results?.length) return { status: 'not-found' };
  return { status: 'updated', id: unitId, unitStatus: status };
}

export async function deleteOwnerProductUnit(
  scope: OwnerOrStaffWriteScopeLike | null | undefined,
  { token, unitId }: { readonly token?: unknown; readonly unitId?: unknown } = {},
) {
  if (typeof unitId !== 'string' || !UNIT_ID.test(unitId)) {
    return { status: 'invalid', message: 'Invalid unit ID.' };
  }
  const auth = await authContext(scope, token);
  if (!auth) return { status: 'denied' };

  const tables = await existingTables(auth.db, ['owner_unit_metadata']);
  const stmts = [];
  if (tables.has('owner_unit_metadata')) {
    stmts.push(
      auth.db.prepare(`DELETE FROM owner_unit_metadata WHERE unit_id=? AND ${auth.sql}`)
        .bind(unitId, ...auth.bindings)
    );
  }
  const delIndex = stmts.length;
  stmts.push(
    auth.db.prepare(`DELETE FROM product_units WHERE unit_id=? AND ${auth.sql} RETURNING unit_id`)
      .bind(unitId, ...auth.bindings),
    auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings)
  );
  const results = await auth.db.batch<D1QueryResultLike<ProductMasterRow>>(stmts);
  const del = results[delIndex];
  const gate = results[delIndex + 1];
  if (results.some(r => !r?.success)) throw new Error('Unit delete unavailable');
  if (gate.results?.[0]?.allowed !== 1) return { status: 'denied' };
  if (!del.results?.length) return { status: 'not-found' };
  return { status: 'updated', id: unitId, deleted: true };
}

async function hasLotCostCorrectionsTable(db: D1DatabaseLike): Promise<boolean> {
  try {
    const res = await db.prepare(
      `SELECT name FROM sqlite_master WHERE type='table' AND name='owner_stock_lot_cost_corrections' LIMIT 1`
    ).all();
    return res?.success === true && Array.isArray(res.results) &&
      res.results.some((r: ProductMasterRow) => r?.name === 'owner_stock_lot_cost_corrections');
  } catch {
    return false;
  }
}

const EFFECTIVE_LOT_COST_SQL = `COALESCE(
  (SELECT c.new_unit_cost_paisa FROM owner_stock_lot_cost_corrections c
   WHERE c.lot_sequence=l.sequence ORDER BY c.sequence DESC LIMIT 1),
  l.unit_cost_paisa
)`;

export async function readOwnerProductLots(db: D1DatabaseLike, productId: unknown) {
  if (typeof productId !== 'string' || !PRODUCT_ID.test(productId)) {
    throw new TypeError('Invalid product ID');
  }
  const [hasCorrections, extraTables, lotSellPriceMap] = await Promise.all([
    hasLotCostCorrectionsTable(db),
    existingTables(db, ['owner_v2_stock_lots']),
    readLotSellingPriceMap(db, productId),
  ]);
  const res = await db.prepare(hasCorrections ? `
    SELECT l.sequence, l.purchase_sequence, l.product_id, l.received_micro, l.qty_micro,
           ${EFFECTIVE_LOT_COST_SQL} AS unit_cost_paisa, l.purchased_on
    FROM owner_mvp_stock_lots l
    WHERE l.product_id=?
    ORDER BY l.sequence ASC LIMIT 500
  ` : `
    SELECT sequence, purchase_sequence, product_id, received_micro, qty_micro, unit_cost_paisa, purchased_on
    FROM owner_mvp_stock_lots
    WHERE product_id=?
    ORDER BY sequence ASC LIMIT 500
  `).bind(productId).all();
  if (res?.success !== true || !Array.isArray(res.results)) throw new Error('Product lots unavailable');

  const combined = (res.results as readonly ProductMasterRow[]).map((r) => {
    const seq = Number(r.sequence || 0);
    const sellPaisa = lotSellPriceMap.get(`v1:${seq}`) ?? 0;
    return {
      lotId: 'LOT-' + String(r.sequence).padStart(6, '0'),
      purchaseId: 'PUR-' + String(r.purchase_sequence).padStart(6, '0'),
      productId: String(r.product_id || ''),
      receivedQty: Number(r.received_micro || 0) / MICRO,
      remainingQty: Number(r.qty_micro || 0) / MICRO,
      unitCost: Number(r.unit_cost_paisa || 0) / 100,
      unitSell: sellPaisa / 100,
      purchasedOn: String(r.purchased_on || ''),
      isUnpriced: Number(r.unit_cost_paisa || 0) === 0,
      _origin: 0,
      _seq: seq,
    };
  });

  if (extraTables.has('owner_v2_stock_lots')) {
    const v2Res = await db.prepare(`
      SELECT sequence, purchase_id, product_id, received_micro, qty_micro, unit_cost_paisa, purchased_on
      FROM owner_v2_stock_lots
      WHERE product_id=? AND status='Active'
      ORDER BY purchased_on ASC, sequence ASC LIMIT 500
    `).bind(productId).all();
    if (v2Res?.success === true && Array.isArray(v2Res.results)) {
      for (const r of v2Res.results as readonly ProductMasterRow[]) {
        const seq = Number(r.sequence || 0);
        const sellPaisa = lotSellPriceMap.get(`v2:${seq}`) ?? 0;
        combined.push({
          lotId: 'LOT-V2-' + String(r.sequence).padStart(6, '0'),
          purchaseId: String(r.purchase_id || ''),
          productId: String(r.product_id || ''),
          receivedQty: Number(r.received_micro || 0) / MICRO,
          remainingQty: Number(r.qty_micro || 0) / MICRO,
          unitCost: Number(r.unit_cost_paisa || 0) / 100,
          unitSell: sellPaisa / 100,
          purchasedOn: String(r.purchased_on || ''),
          isUnpriced: Number(r.unit_cost_paisa || 0) === 0,
          _origin: 1,
          _seq: seq,
        });
      }
    }
  }

  combined.sort((a, b) => {
    const d = String(a.purchasedOn || '').localeCompare(String(b.purchasedOn || ''));
    if (d !== 0) return d;
    if (a._origin !== b._origin) return a._origin - b._origin;
    return a._seq - b._seq;
  });
  return combined.slice(0, 500).map(({ _origin, _seq, ...lot }) => lot);
}

export async function readOwnerAllStockLots(db: D1DatabaseLike, { productId = '' }: { readonly productId?: unknown } = {}) {
  const filterProd = typeof productId === 'string' && productId.trim() ? productId.trim() : '';
  if (filterProd && !PRODUCT_ID.test(filterProd)) {
    throw new TypeError('Invalid product ID filter');
  }
  const tables = await existingTables(db, ['owner_stock_lot_cost_corrections', 'owner_product_metadata', 'owner_v2_stock_lots']);
  const costExpr = tables.has('owner_stock_lot_cost_corrections') ? EFFECTIVE_LOT_COST_SQL : 'l.unit_cost_paisa';
  const metaFields = tables.has('owner_product_metadata')
    ? `, COALESCE(pm.name_bn,'') AS product_name_bn, COALESCE(pm.unit_config_json,'') AS unit_config_json`
    : `, '' AS product_name_bn, '' AS unit_config_json`;
  const metaJoin = tables.has('owner_product_metadata')
    ? `LEFT JOIN owner_product_metadata pm ON pm.product_id=p.product_id`
    : '';
  const whereClause = filterProd ? `WHERE l.product_id=?` : '';
  const sql = `
    SELECT l.sequence, l.purchase_sequence, l.product_id, p.product_name, p.base_unit_name,
           l.received_micro, l.qty_micro, ${costExpr} AS unit_cost_paisa, l.purchased_on${metaFields}
    FROM owner_mvp_stock_lots l
    JOIN products p ON p.product_id=l.product_id AND p.is_deleted=0
    ${metaJoin}
    ${whereClause}
    ORDER BY l.sequence DESC LIMIT 500
  `;
  const res = filterProd
    ? await db.prepare(sql).bind(filterProd).all()
    : await db.prepare(sql).all();
  if (res?.success !== true || !Array.isArray(res.results)) throw new Error('Stock lots unavailable');

  const [unitMetaMap, lotSellPriceMap] = await Promise.all([
    loadUnitMetaMap(db),
    readLotSellingPriceMap(db, filterProd),
  ]);
  const formatLotRow = (r: ProductMasterRow, isV2: boolean) => {
    const unitConfig = parseUnitConfigSafe(r.unit_config_json);
    const receivedQty = Number(r.received_micro || 0) / MICRO;
    const remainingQty = Number(r.qty_micro || 0) / MICRO;
    const unitCost = Number(r.unit_cost_paisa || 0) / 100;
    const seq = Number(r.sequence || 0);
    const unitSell = (lotSellPriceMap.get(`${isV2 ? 'v2' : 'v1'}:${seq}`) ?? 0) / 100;
    const baseUnit = String(r.base_unit_name || '');
    return {
      lotId: (isV2 ? 'LOT-V2-' : 'LOT-') + String(r.sequence).padStart(6, '0'),
      purchaseId: isV2 ? String(r.purchase_id || '') : ('PUR-' + String(r.purchase_sequence).padStart(6, '0')),
      productId: String(r.product_id || ''),
      productName: String(r.product_name || ''),
      productNameBn: String(r.product_name_bn || ''),
      baseUnit,
      receivedQty,
      remainingQty,
      receivedDisplay: formatCompoundStock(receivedQty, { baseUnit, unitConfig, unitMetaMap }),
      remainingDisplay: formatCompoundStock(remainingQty, { baseUnit, unitConfig, unitMetaMap }),
      unitCost,
      unitSell,
      totalValue: Number((remainingQty * unitCost).toFixed(2)),
      purchasedOn: String(r.purchased_on || ''),
      isUnpriced: Number(r.unit_cost_paisa || 0) === 0,
      _origin: isV2 ? 1 : 0,
      _seq: seq,
    };
  };

  const combined = (res.results as readonly ProductMasterRow[]).map((r) => formatLotRow(r, false));

  if (tables.has('owner_v2_stock_lots')) {
    const v2Where = filterProd ? `WHERE l.status='Active' AND l.product_id=?` : `WHERE l.status='Active'`;
    const v2Sql = `
      SELECT l.sequence, l.purchase_id, l.product_id, p.product_name, p.base_unit_name,
             l.received_micro, l.qty_micro, l.unit_cost_paisa, l.purchased_on${metaFields}
      FROM owner_v2_stock_lots l
      JOIN products p ON p.product_id=l.product_id AND p.is_deleted=0
      ${metaJoin}
      ${v2Where}
      ORDER BY l.purchased_on DESC, l.sequence DESC LIMIT 500
    `;
    const v2Res = filterProd
      ? await db.prepare(v2Sql).bind(filterProd).all()
      : await db.prepare(v2Sql).all();
    if (v2Res?.success === true && Array.isArray(v2Res.results)) {
      for (const r of v2Res.results) {
        combined.push(formatLotRow(r, true));
      }
    }
  }

  combined.sort((a, b) => {
    const d = String(b.purchasedOn || '').localeCompare(String(a.purchasedOn || ''));
    if (d !== 0) return d;
    if (a._origin !== b._origin) return b._origin - a._origin;
    return b._seq - a._seq;
  });

  const lots = combined.slice(0, 500).map(({ _origin, _seq, ...lot }) => lot);
  return {
    lots,
    count: lots.length,
    unpricedCount: lots.filter(l => l.isUnpriced).length,
    totalRemainingValue: Number(lots.reduce((sum, l) => sum + l.totalValue, 0).toFixed(2)),
  };
}

export async function readOwnerStockHistory(db: D1DatabaseLike, { productId = '', type = '' }: { readonly productId?: unknown; readonly type?: unknown } = {}) {
  const filterProd = typeof productId === 'string' && productId.trim() ? productId.trim() : '';
  if (filterProd && !PRODUCT_ID.test(filterProd)) {
    throw new TypeError('Invalid product ID filter');
  }
  const filterType = typeof type === 'string' ? type.trim() : '';
  const rowLimit = filterProd ? 2000 : 300;
  const outputLimit = filterProd ? 2000 : 500;

  const tables = await existingTables(db, [
    'owner_product_metadata',
    'owner_mvp_product_stock',
    'owner_stock_movements',
    'owner_mvp_purchase_lines',
    'owner_mvp_purchase_receipts',
    'owner_mvp_sale_receipts',
    'owner_mvp_sale_return_receipts',
    'owner_purchase_returns',
    'owner_return_batches',
    'owner_vendor_ledger',
  ]);

  const prodMetaMap = new Map();
  const prodSql = tables.has('owner_product_metadata')
    ? `SELECT p.product_id, p.product_name, p.base_unit_name, COALESCE(m.name_bn,'') AS name_bn, COALESCE(m.unit_config_json,'') AS unit_config_json
       FROM products p LEFT JOIN owner_product_metadata m ON m.product_id=p.product_id WHERE p.is_deleted=0`
    : `SELECT product_id, product_name, base_unit_name, '' AS name_bn, '' AS unit_config_json FROM products WHERE is_deleted=0`;
  const prodRes = await db.prepare(prodSql).all();
  for (const r of (prodRes?.results || [])) {
    prodMetaMap.set(r.product_id, {
      name: r.product_name,
      nameBn: r.name_bn || '',
      baseUnit: r.base_unit_name,
      unitConfig: parseUnitConfigSafe(r.unit_config_json),
    });
  }
  const unitMetaMap = await loadUnitMetaMap(db);
  const events: {
    readonly id: string;
    readonly productId: string;
    readonly date: string;
    readonly type: string;
    readonly qtyDelta: number;
    balanceAfter: number | null;
    readonly reference: string;
    readonly lotId?: string;
    readonly unitCost?: number | null;
    readonly note: string;
    readonly createdAtMs: number;
  }[] = [];

  if (tables.has('owner_mvp_purchase_lines') && tables.has('owner_mvp_purchase_receipts')) {
    const sql = `
      SELECT pl.purchase_sequence, pl.product_id, pl.quantity_micro, pl.unit_cost_paisa,
             pr.purchase_date, pr.supplier_id, pr.created_at_ms
      FROM owner_mvp_purchase_lines pl
      JOIN owner_mvp_purchase_receipts pr ON pr.sequence=pl.purchase_sequence
      ${filterProd ? 'WHERE pl.product_id=?' : ''}
      ORDER BY pr.created_at_ms DESC LIMIT ${rowLimit}
    `;
    const r = filterProd
      ? await db.prepare(sql).bind(filterProd).all()
      : await db.prepare(sql).all();
    for (const row of (r?.results || []) as readonly ProductMasterRow[]) {
      events.push({
        id: `PUR-${String(row.purchase_sequence)}-${String(row.product_id)}`,
        productId: String(row.product_id || ''),
        date: String(row.purchase_date || ''),
        type: 'Purchase',
        qtyDelta: Number(row.quantity_micro || 0) / MICRO,
        balanceAfter: null,
        reference: 'PUR-' + String(row.purchase_sequence).padStart(6, '0'),
        note: 'Supplier ' + String(row.supplier_id || ''),
        createdAtMs: Number(row.created_at_ms || 0),
      });
    }
  }

  if (tables.has('owner_mvp_sale_receipts')) {
    const sql = `
      SELECT sequence, product_id, quantity_micro, customer_name, created_at_ms
      FROM owner_mvp_sale_receipts
      ${filterProd ? 'WHERE product_id=?' : ''}
      ORDER BY created_at_ms DESC LIMIT ${rowLimit}
    `;
    const r = filterProd
      ? await db.prepare(sql).bind(filterProd).all()
      : await db.prepare(sql).all();
    for (const row of (r?.results || []) as readonly ProductMasterRow[]) {
      events.push({
        id: `INV-${String(row.sequence)}`,
        productId: String(row.product_id || ''),
        date: dhakaTodayIso(Number(row.created_at_ms || Date.now())),
        type: 'Sale',
        qtyDelta: -(Number(row.quantity_micro || 0) / MICRO),
        balanceAfter: null,
        reference: 'INV-' + String(row.sequence).padStart(6, '0'),
        note: String(row.customer_name || 'Cash sale'),
        createdAtMs: Number(row.created_at_ms || 0),
      });
    }
  }

  if (tables.has('owner_mvp_sale_return_receipts')) {
    const sql = `
      SELECT sequence, product_id, quantity_micro, return_date, reason_text, notes_text, created_at_ms
      FROM owner_mvp_sale_return_receipts
      ${filterProd ? 'WHERE product_id=?' : ''}
      ORDER BY created_at_ms DESC LIMIT ${rowLimit}
    `;
    const r = filterProd
      ? await db.prepare(sql).bind(filterProd).all()
      : await db.prepare(sql).all();
    for (const row of (r?.results || []) as readonly ProductMasterRow[]) {
      events.push({
        id: `RET-${String(row.sequence)}`,
        productId: String(row.product_id || ''),
        date: String(row.return_date || ''),
        type: 'Return',
        qtyDelta: Number(row.quantity_micro || 0) / MICRO,
        balanceAfter: null,
        reference: 'RET-' + String(row.sequence).padStart(6, '0'),
        note: [row.reason_text, row.notes_text].filter(Boolean).join(' · '),
        createdAtMs: Number(row.created_at_ms || 0),
      });
    }
  }

  const itemProductFilterSql = filterProd
    ? ` AND json_type(items_json)='array' AND EXISTS(
        SELECT 1 FROM json_each(items_json) j
        WHERE json_type(j.value)='object'
          AND json_type(j.value, '$.productId')='text'
          AND trim(json_extract(j.value, '$.productId'))=?
      )`
    : '';

  if (tables.has('owner_purchase_returns')) {
    const sql = `
      SELECT return_id, return_date, items_json, reason_text, created_at_ms
      FROM owner_purchase_returns
      WHERE status='Active'${itemProductFilterSql}
      ORDER BY created_at_ms DESC LIMIT ${rowLimit}
    `;
    const r = filterProd
      ? await db.prepare(sql).bind(filterProd).all()
      : await db.prepare(sql).all();
    for (const row of (r?.results || []) as readonly ProductMasterRow[]) {
      let items: Record<string, unknown>[] = [];
      try { const p: unknown = JSON.parse(String(row.items_json || '[]')); items = Array.isArray(p) ? (p as Record<string, unknown>[]) : []; } catch { items = []; }
      for (const it of items) {
        const pid = typeof it?.productId === 'string' ? it.productId.trim() : '';
        const qty = Number(it?.quantity ?? it?.returnQty ?? it?.qty ?? 0);
        if (!pid || !Number.isFinite(qty) || qty <= 0) continue;
        if (filterProd && pid !== filterProd) continue;
        events.push({
          id: `PRT-${String(row.return_id)}-${pid}`,
          productId: pid,
          date: String(row.return_date || ''),
          type: 'Return',
          qtyDelta: -qty,
          balanceAfter: null,
          reference: String(row.return_id || ''),
          note: ['Purchase return', row.reason_text].filter(Boolean).join(' · '),
          createdAtMs: Number(row.created_at_ms || 0),
        });
      }
    }
  }

  if (tables.has('owner_return_batches')) {
    const v2HistoryEvents = await readV2StockHistoryEvents(db, { productId: filterProd, limit: rowLimit });
    const exactReturnBatchProductKeys = new Set<string>();
    for (const ev of v2HistoryEvents) {
      if (ev.type === 'Purchase' || ev.type === 'Sale') {
        events.push(ev);
      } else if (ev.type === 'Return' && ev.lotId) {
        exactReturnBatchProductKeys.add(`${ev.reference}::${ev.productId}`);
        events.push(ev);
      }
    }
    const sql = `
      SELECT batch_id, return_date, items_json, reason_text, created_at_ms
      FROM owner_return_batches
      WHERE status='Active'${itemProductFilterSql}
      ORDER BY created_at_ms DESC LIMIT ${rowLimit}
    `;
    const r = filterProd
      ? await db.prepare(sql).bind(filterProd).all()
      : await db.prepare(sql).all();
    for (const row of (r?.results || []) as readonly ProductMasterRow[]) {
      let items: Record<string, unknown>[] = [];
      try { const p: unknown = JSON.parse(String(row.items_json || '[]')); items = Array.isArray(p) ? (p as Record<string, unknown>[]) : []; } catch { items = []; }
      for (const it of items) {
        const pid = typeof it?.productId === 'string' ? it.productId.trim() : '';
        const qty = Number(it?.quantity ?? it?.returnQty ?? it?.qty ?? 0);
        if (!pid || !Number.isFinite(qty) || qty <= 0) continue;
        if (filterProd && pid !== filterProd) continue;
        if (exactReturnBatchProductKeys.has(`${String(row.batch_id)}::${pid}`)) continue;
        events.push({
          id: `SRB-${String(row.batch_id)}-${pid}`,
          productId: pid,
          date: String(row.return_date || ''),
          type: 'Return',
          qtyDelta: qty,
          balanceAfter: null,
          reference: String(row.batch_id || ''),
          note: String(row.reason_text || 'Sales return batch'),
          createdAtMs: Number(row.created_at_ms || 0),
        });
      }
    }
  } else {
    const v2HistoryEvents = await readV2StockHistoryEvents(db, { productId: filterProd, limit: rowLimit });
    for (const ev of v2HistoryEvents) {
      if (ev.type === 'Purchase' || ev.type === 'Sale') {
        events.push(ev);
      }
    }
  }

  if (tables.has('owner_vendor_ledger')) {
    const sql = `
      SELECT entry_id, entry_date, entry_type, items_json, notes_text, created_at_ms
      FROM owner_vendor_ledger
      WHERE status='Active' AND entry_type IN ('Vendor Return','Vendor Issue','Vendor Return Received')${itemProductFilterSql}
      ORDER BY created_at_ms DESC LIMIT ${rowLimit}
    `;
    const r = filterProd
      ? await db.prepare(sql).bind(filterProd).all()
      : await db.prepare(sql).all();
    for (const row of (r?.results || []) as readonly ProductMasterRow[]) {
      let items: Record<string, unknown>[] = [];
      try { const p: unknown = JSON.parse(String(row.items_json || '[]')); items = Array.isArray(p) ? (p as Record<string, unknown>[]) : []; } catch { items = []; }
      const sign = row.entry_type === 'Vendor Return Received' ? 1 : -1;
      for (const it of items) {
        const pid = typeof it?.productId === 'string' ? it.productId.trim() : '';
        const qty = Number(it?.quantity ?? it?.qty ?? 0);
        if (!pid || !Number.isFinite(qty) || qty <= 0) continue;
        if (filterProd && pid !== filterProd) continue;
        events.push({
          id: `VLE-${String(row.entry_id)}-${pid}`,
          productId: pid,
          date: String(row.entry_date || ''),
          type: 'Vendor',
          qtyDelta: sign * qty,
          balanceAfter: null,
          reference: String(row.entry_id || ''),
          note: [row.entry_type, row.notes_text].filter(Boolean).join(' · '),
          createdAtMs: Number(row.created_at_ms || 0),
        });
      }
    }
  }

  if (tables.has('owner_stock_movements')) {
    const sql = `
      SELECT sequence, product_id, movement_date, movement_type, qty_delta_micro,
             balance_after_micro, reference_id, reason_text, notes_text, created_at_ms
      FROM owner_stock_movements
      ${filterProd ? 'WHERE product_id=?' : ''}
      ORDER BY sequence DESC LIMIT ${rowLimit}
    `;
    const r = filterProd
      ? await db.prepare(sql).bind(filterProd).all()
      : await db.prepare(sql).all();
    for (const row of (r?.results || []) as readonly ProductMasterRow[]) {
      events.push({
        id: `MOV-${String(row.sequence)}`,
        productId: String(row.product_id || ''),
        date: String(row.movement_date || ''),
        type: String(row.movement_type || ''),
        qtyDelta: Number(row.qty_delta_micro || 0) / MICRO,
        balanceAfter: Number(row.balance_after_micro || 0) / MICRO,
        reference: String(row.reference_id || ''),
        note: [row.reason_text, row.notes_text].filter(Boolean).join(' · '),
        createdAtMs: Number(row.created_at_ms || 0),
      });
    }
  }

  events.sort((a, b) => (b.createdAtMs - a.createdAtMs) || b.date.localeCompare(a.date) || b.id.localeCompare(a.id));

  // Reconstruct missing running balanceAfter per product (newest -> oldest) anchored to live stock
  // and authoritative owner_stock_movements balances, before applying type filters or output slicing.
  if (tables.has('owner_mvp_product_stock') && events.some(e => e.balanceAfter === null)) {
    const stockMapMicro = new Map<string, number>();
    const stockSql = filterProd
      ? 'SELECT product_id, quantity_micro FROM owner_mvp_product_stock WHERE product_id=?'
      : 'SELECT product_id, quantity_micro FROM owner_mvp_product_stock';
    const stockRes = filterProd
      ? await db.prepare(stockSql).bind(filterProd).all()
      : await db.prepare(stockSql).all();
    for (const s of (stockRes?.results || []) as readonly ProductMasterRow[]) {
      const pid = String(s.product_id || '');
      if (pid) stockMapMicro.set(pid, Number(s.quantity_micro || 0));
    }

    const byProd = new Map<string, typeof events>();
    for (const ev of events) {
      const arr = byProd.get(ev.productId);
      if (arr) arr.push(ev);
      else byProd.set(ev.productId, [ev]);
    }
    for (const [pid, prodEvents] of byProd.entries()) {
      if (!prodEvents.some(e => e.balanceAfter === null)) continue;
      let runningMicro = stockMapMicro.get(pid) ?? 0;
      for (const ev of prodEvents) {
        const deltaMicro = Math.round(ev.qtyDelta * MICRO);
        if (ev.balanceAfter !== null) {
          runningMicro = Math.round(ev.balanceAfter * MICRO) - deltaMicro;
        } else {
          ev.balanceAfter = Number((runningMicro / MICRO).toFixed(6));
          runningMicro -= deltaMicro;
        }
      }
    }
  }

  const filtered = filterType && filterType !== 'All'
    ? events.filter(e => e.type.toLowerCase() === filterType.toLowerCase())
    : events;

  const movements = filtered.slice(0, outputLimit).map(e => {
    const meta = prodMetaMap.get(e.productId) || { name: e.productId, nameBn: '', baseUnit: 'pcs', unitConfig: null };
    const absFmt = formatCompoundStock(Math.abs(e.qtyDelta), {
      baseUnit: meta.baseUnit,
      unitConfig: meta.unitConfig,
      unitMetaMap,
    });
    const deltaDisplay = (e.qtyDelta >= 0 ? '+' : '-') + absFmt;
    const balanceDisplay = e.balanceAfter === null
      ? '—'
      : formatCompoundStock(e.balanceAfter, { baseUnit: meta.baseUnit, unitConfig: meta.unitConfig, unitMetaMap });
    return {
      ...e,
      productName: meta.name,
      productNameBn: meta.nameBn,
      baseUnit: meta.baseUnit,
      deltaDisplay,
      balanceDisplay,
    };
  });

  return { movements, count: movements.length };
}

export async function readOwnerUnpricedStockLots(db: D1DatabaseLike) {
  const [hasCorrections, extraTables] = await Promise.all([
    hasLotCostCorrectionsTable(db),
    existingTables(db, ['owner_v2_stock_lots']),
  ]);
  const res = await db.prepare(hasCorrections ? `
    SELECT l.sequence, l.purchase_sequence, l.product_id, p.product_name,
           l.received_micro, l.qty_micro, ${EFFECTIVE_LOT_COST_SQL} AS unit_cost_paisa, l.purchased_on
    FROM owner_mvp_stock_lots l
    JOIN products p ON p.product_id=l.product_id AND p.is_deleted=0
    WHERE ${EFFECTIVE_LOT_COST_SQL} = 0
    ORDER BY l.sequence ASC LIMIT 500
  ` : `
    SELECT l.sequence, l.purchase_sequence, l.product_id, p.product_name,
           l.received_micro, l.qty_micro, l.unit_cost_paisa, l.purchased_on
    FROM owner_mvp_stock_lots l
    JOIN products p ON p.product_id=l.product_id AND p.is_deleted=0
    WHERE l.unit_cost_paisa = 0
    ORDER BY l.sequence ASC LIMIT 500
  `).all();
  if (res?.success !== true || !Array.isArray(res.results)) throw new Error('Unpriced lots unavailable');
  const lots = (res.results as readonly ProductMasterRow[]).map((r) => ({
    lotId: 'LOT-' + String(r.sequence).padStart(6, '0'),
    purchaseId: 'PUR-' + String(r.purchase_sequence).padStart(6, '0'),
    productId: String(r.product_id || ''),
    productName: String(r.product_name || ''),
    receivedQty: Number(r.received_micro || 0) / MICRO,
    remainingQty: Number(r.qty_micro || 0) / MICRO,
    unitCost: 0,
    purchasedOn: String(r.purchased_on || ''),
  }));

  if (extraTables.has('owner_v2_stock_lots')) {
    const v2Res = await db.prepare(`
      SELECT l.sequence, l.purchase_id, l.product_id, p.product_name,
             l.received_micro, l.qty_micro, l.unit_cost_paisa, l.purchased_on
      FROM owner_v2_stock_lots l
      JOIN products p ON p.product_id=l.product_id AND p.is_deleted=0
      WHERE l.status='Active' AND l.unit_cost_paisa = 0
      ORDER BY l.sequence ASC LIMIT 500
    `).all();
    if (v2Res?.success === true && Array.isArray(v2Res.results)) {
      for (const r of v2Res.results as readonly ProductMasterRow[]) {
        lots.push({
          lotId: 'LOT-V2-' + String(r.sequence).padStart(6, '0'),
          purchaseId: String(r.purchase_id || ''),
          productId: String(r.product_id || ''),
          productName: String(r.product_name || ''),
          receivedQty: Number(r.received_micro || 0) / MICRO,
          remainingQty: Number(r.qty_micro || 0) / MICRO,
          unitCost: 0,
          purchasedOn: String(r.purchased_on || ''),
        });
      }
    }
  }
  return { lots, count: lots.length };
}

export async function correctOwnerStockLotCosts(
  scope: OwnerOrStaffWriteScopeLike | null | undefined,
  { token, ownerSubject, entries }: { readonly token?: unknown; readonly ownerSubject?: unknown; readonly entries?: unknown } = {},
) {
  if (scope?.isStaff === true) return { status: 'denied' };
  if (!Array.isArray(entries) || entries.length === 0 || entries.length > 100) {
    return { status: 'invalid', message: 'Provide 1 to 100 stock lot cost corrections.' };
  }
  const parsed: Array<{ readonly kind: 'v1' | 'v2'; readonly seq: number; readonly paisa: number; readonly reason: string }> = [];
  const seenLotKeys = new Set<string>();
  for (const item of entries) {
    const rawLotId = typeof item?.lotId === 'string' ? item.lotId : '';
    const mV1 = rawLotId.match(LOT_ID);
    const mV2 = !mV1 ? rawLotId.match(V2_LOT_ID) : null;
    const paisa = toPaisa(item?.newPurchasePrice);
    const reason = cleanText(item?.reason, 250);
    if ((!mV1 && !mV2) || paisa === null || paisa <= 0 || !reason || reason.trim().length < 3) {
      return { status: 'invalid', message: 'Each correction requires valid lotId, positive newPurchasePrice, and reason (at least 3 characters).' };
    }
    const kind: 'v1' | 'v2' = mV2 ? 'v2' : 'v1';
    const seq = Number((mV2 || mV1)![1]);
    const key = `${kind}:${seq}`;
    if (seenLotKeys.has(key)) {
      return { status: 'invalid', message: `Duplicate lotId ${rawLotId} in bulk lot cost correction.` };
    }
    seenLotKeys.add(key);
    parsed.push({ kind, seq, paisa, reason });
  }

  const auth = await resolveOwnerOrStaffAuthContext(scope, token, false);
  if (!auth) return { status: 'denied' };
  const actorId = 'google:' + String(ownerSubject || 'owner');
  const now = Date.now();

  // Rule P12: Check if 0042 owner_lot_cost_audit_events & owner_purchase_returns exist (safe on mock D1 stubs without .first)
  let hasLotCostAuditTbl = false;
  let hasPurchaseReturnsTbl = false;
  try {
    const tblRes = await auth.db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name IN ('owner_lot_cost_audit_events', 'owner_purchase_returns')")
      .all<ProductMasterRow>();
    const names = new Set((tblRes?.results || []).map((r) => String(r?.name || '')));
    hasLotCostAuditTbl = names.has('owner_lot_cost_audit_events');
    hasPurchaseReturnsTbl = names.has('owner_purchase_returns');
  } catch {
    hasLotCostAuditTbl = false;
    hasPurchaseReturnsTbl = false;
  }

  const stmts: unknown[] = [];
  const primaryEntries: Array<{ readonly stmtIdx: number; readonly cogsVariancePaisa: number }> = [];

  for (let i = 0; i < parsed.length; i += 1) {
    const { kind, seq, paisa, reason } = parsed[i];
    let priorLot: {
      readonly productId: string;
      readonly purchaseSequence: number;
      readonly purchaseId: string;
      readonly oldCostPaisa: number;
      readonly receivedMicro: number;
      readonly qtyMicro: number;
    } | null = null;
    if (hasLotCostAuditTbl) {
      try {
        const lotRes =
          kind === 'v2'
            ? await auth.db
                .prepare(
                  "SELECT product_id, purchase_sequence, purchase_id, unit_cost_paisa, received_micro, qty_micro FROM owner_v2_stock_lots WHERE sequence=? AND status='Active' LIMIT 1",
                )
                .bind(seq)
                .all<ProductMasterRow>()
            : await auth.db
                .prepare(
                  `SELECT l.product_id, l.purchase_sequence, ${EFFECTIVE_LOT_COST_SQL} AS unit_cost_paisa, l.received_micro, l.qty_micro FROM owner_mvp_stock_lots l WHERE l.sequence=? LIMIT 1`,
                )
                .bind(seq)
                .all<ProductMasterRow>();
        const row = lotRes?.results?.[0];
        if (row && typeof row.product_id === 'string' && row.product_id) {
          priorLot = {
            productId: row.product_id,
            purchaseSequence: Number(row.purchase_sequence || 0),
            purchaseId:
              kind === 'v2'
                ? String(row.purchase_id || '')
                : `PUR-${String(row.purchase_sequence || 0).padStart(6, '0')}`,
            oldCostPaisa: Number(row.unit_cost_paisa || 0),
            receivedMicro: Number(row.received_micro || 0),
            qtyMicro: Number(row.qty_micro || 0),
          };
        }
      } catch {
        priorLot = null;
      }
    }

    let returnedMicro = 0;
    if (hasLotCostAuditTbl && hasPurchaseReturnsTbl && priorLot && priorLot.purchaseSequence > 0) {
      try {
        const prRes = await auth.db
          .prepare("SELECT items_json FROM owner_purchase_returns WHERE purchase_sequence=? AND status='Active'")
          .bind(priorLot.purchaseSequence)
          .all<ProductMasterRow>();
        for (const pr of prRes?.results || []) {
          let prItems: Record<string, unknown>[] = [];
          try {
            const parsedItems = JSON.parse(String(pr?.items_json || '[]'));
            if (Array.isArray(parsedItems)) prItems = parsedItems as Record<string, unknown>[];
          } catch {
            prItems = [];
          }
          for (const it of prItems) {
            if (kind === 'v2' && typeof it?.purchaseId === 'string' && it.purchaseId !== priorLot.purchaseId) {
              continue;
            }
            if (String(it?.productId || '') !== priorLot.productId) continue;
            const qm = Math.round(Number(it?.quantity ?? it?.qty ?? 0) * 1_000_000);
            if (qm > 0) returnedMicro += qm;
          }
        }
      } catch {
        returnedMicro = 0;
      }
    }

    const soldMicro = priorLot
      ? Math.max(0, priorLot.receivedMicro - priorLot.qtyMicro - returnedMicro)
      : 0;
    const cogsVariancePaisa =
      priorLot && soldMicro > 0
        ? Math.round((soldMicro / 1_000_000) * (paisa - priorLot.oldCostPaisa))
        : 0;

    primaryEntries.push({ stmtIdx: stmts.length, cogsVariancePaisa });
    if (kind === 'v2') {
      stmts.push(
        auth.db.prepare(`
          UPDATE owner_v2_stock_lots
          SET unit_cost_paisa=?
          WHERE sequence=? AND status='Active' AND ${auth.sql}
          RETURNING sequence
        `).bind(paisa, seq, ...auth.bindings),
      );
    } else {
      stmts.push(
        auth.db.prepare(`
          INSERT INTO owner_stock_lot_cost_corrections(
            lot_sequence, old_unit_cost_paisa, new_unit_cost_paisa, reason_text, actor_id, created_at_ms
          )
          SELECT l.sequence, ${EFFECTIVE_LOT_COST_SQL}, ?, ?, ?, ?
          FROM owner_mvp_stock_lots l
          WHERE l.sequence=? AND ${auth.sql}
          RETURNING sequence
        `).bind(paisa, reason, actorId, now, seq, ...auth.bindings),
      );
    }

    if (hasLotCostAuditTbl && priorLot) {
      const auditId = nextOwnerRecordId('LCA-', now + i);
      const lotExistsSql =
        kind === 'v2'
          ? "EXISTS(SELECT 1 FROM owner_v2_stock_lots WHERE sequence=? AND status='Active')"
          : 'EXISTS(SELECT 1 FROM owner_mvp_stock_lots WHERE sequence=?)';
      stmts.push(
        auth.db.prepare(`
          INSERT INTO owner_lot_cost_audit_events(
            audit_id, lot_origin, lot_sequence, product_id, purchase_id,
            old_unit_cost_paisa, new_unit_cost_paisa, remaining_micro, sold_micro,
            cogs_variance_paisa, reason_text, actor_id, created_at_ms
          )
          SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
          WHERE ${auth.sql} AND ${lotExistsSql}
        `).bind(
          auditId,
          kind,
          seq,
          priorLot.productId,
          priorLot.purchaseId,
          priorLot.oldCostPaisa,
          paisa,
          priorLot.qtyMicro,
          soldMicro,
          cogsVariancePaisa,
          reason,
          actorId,
          now,
          ...auth.bindings,
          seq,
        ),
      );
    }
  }
  stmts.push(auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings));

  const results = await auth.db.batch<D1QueryResultLike<ProductMasterRow>>(stmts as never);
  if (results.some(r => r?.success !== true)) throw new Error('Stock lot cost correction unavailable');
  if (results[results.length - 1]?.results?.[0]?.allowed !== 1) return { status: 'denied' };

  let correctedCount = 0;
  let appliedCogsDeltaPaisa = 0;
  for (const entry of primaryEntries) {
    const matched = results[entry.stmtIdx]?.results?.length || 0;
    if (matched > 0) {
      correctedCount += matched;
      appliedCogsDeltaPaisa += entry.cogsVariancePaisa;
    }
  }
  if (correctedCount === 0) return { status: 'not-found' };
  return { status: 'corrected', correctedCount, historicalCogsDelta: appliedCogsDeltaPaisa / 100 };
}
