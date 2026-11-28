/**
 * M03/M05 Owner Products, Stock Adjustments, Categories/Units & Stock Lots D1 adapter.
 * All mutations enforce SQL-time shop_identity + shop_owner_write_grant authority.
 */
import { hashOpaqueSessionToken } from '../auth/session-token.js';
import { nextOwnerRecordId } from './m03-owner-record-id.js';

const PRODUCT_ID = /^PRD-[0-9]{6,}$/;
const LOT_ID = /^LOT-([0-9]{6,})$/;
const CAT_ID = /^CAT-[A-Za-z0-9_-]{1,32}$/;
const UNIT_ID = /^UNT-[A-Za-z0-9_-]{1,32}$/;
const PRICE = /^\d{1,10}(?:\.\d{1,2})?$/;
const QUANTITY = /^\d{1,10}$/;
const MICRO = 1_000_000;

const AUTH = `EXISTS(SELECT 1 FROM shop_identity i
  JOIN shop_owner_write_grant g ON g.singleton=i.singleton
  WHERE i.singleton=1 AND i.shop_id=? AND i.database_id=? AND i.database_marker=?
    AND g.enabled=1 AND g.token_hash=?
    AND g.expires_at_ms>CAST(unixepoch('subsec')*1000 AS INTEGER))`;

function cleanText(value, max = 120) {
  if (typeof value !== 'string') return null;
  if (value.length > max || /[\u0000-\u001f\u007f]/.test(value)) return null;
  return value.trim();
}

function toPaisa(value) {
  const s = String(value ?? '').trim();
  if (!PRICE.test(s)) return null;
  const [w, f = ''] = s.split('.');
  const paisa = Number(w) * 100 + Number(f.padEnd(2, '0'));
  return Number.isSafeInteger(paisa) ? paisa : null;
}

async function authContext(scope, token) {
  if (typeof scope?.shopDb?.batch !== 'function') return null;
  const digest = await hashOpaqueSessionToken(token);
  if (!digest) return null;
  return {
    db: scope.shopDb,
    bindings: [scope.shopId, scope.databaseId, scope.databaseMarker, digest],
  };
}

export async function updateOwnerProduct(scope, { token, productId, payload } = {}) {
  if (typeof productId !== 'string' || !PRODUCT_ID.test(productId)) return { status: 'invalid', message: 'Invalid product ID.' };
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return { status: 'invalid', message: 'Invalid product payload.' };

  const name = cleanText(payload.name ?? payload['Product Name'], 120);
  if (!name) return { status: 'invalid', message: 'Product name is required.' };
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

  const auth = await authContext(scope, token);
  if (!auth) return { status: 'denied' };

  const [upd, existing, gate] = await auth.db.batch([
    auth.db.prepare(`
      UPDATE products
      SET product_name=?, brand_text=?, category_name=?,
          barcode_text=?, purchase_price_text=?, selling_price_text=?,
          minimum_stock_text=?, record_version=record_version+1
      WHERE product_id=? AND is_deleted=0
        AND (? IS NULL OR base_unit_name=?)
        AND ${AUTH}
      RETURNING product_id
    `).bind(name, brand, category, barcode, purchasePrice, sellingPrice, minStock, productId, requestedUnit, requestedUnit, ...auth.bindings),
    auth.db.prepare(`SELECT base_unit_name FROM products WHERE product_id=? AND is_deleted=0 LIMIT 1`).bind(productId),
    auth.db.prepare(`SELECT ${AUTH} AS allowed`).bind(...auth.bindings),
  ]);
  if (!upd?.success || !existing?.success || !gate?.success) throw new Error('Product update unavailable');
  if (gate.results?.[0]?.allowed !== 1) return { status: 'denied' };
  if (!upd.results?.length) {
    if (existing.results?.length && requestedUnit !== null) {
      return { status: 'conflict', message: 'Base stock unit is sealed and cannot be changed directly.' };
    }
    return { status: 'not-found' };
  }
  return { status: 'updated', productId };
}

export async function setOwnerProductStatus(scope, { token, productId, status } = {}) {
  if (typeof productId !== 'string' || !PRODUCT_ID.test(productId) || !['Active', 'Inactive'].includes(status)) {
    return { status: 'invalid', message: 'Invalid product ID or status.' };
  }
  const auth = await authContext(scope, token);
  if (!auth) return { status: 'denied' };

  const [upd, gate] = await auth.db.batch([
    auth.db.prepare(`
      UPDATE products SET status=?, record_version=record_version+1
      WHERE product_id=? AND is_deleted=0 AND ${AUTH}
      RETURNING product_id
    `).bind(status, productId, ...auth.bindings),
    auth.db.prepare(`SELECT ${AUTH} AS allowed`).bind(...auth.bindings),
  ]);
  if (!upd?.success || !gate?.success) throw new Error('Product status update unavailable');
  if (gate.results?.[0]?.allowed !== 1) return { status: 'denied' };
  if (!upd.results?.length) return { status: 'not-found' };
  return { status: 'updated', productId, productStatus: status };
}

export async function adjustOwnerProductStock(scope, { token, productId, delta, note = '' } = {}) {
  if (typeof productId !== 'string' || !PRODUCT_ID.test(productId)) return { status: 'invalid', message: 'Invalid product ID.' };
  const numDelta = Number(delta);
  if (!Number.isFinite(numDelta) || numDelta === 0) return { status: 'invalid', message: 'Stock adjustment delta must be non-zero.' };
  const deltaMicro = Math.round(numDelta * MICRO);
  if (!Number.isSafeInteger(deltaMicro) || deltaMicro === 0) return { status: 'invalid', message: 'Invalid stock delta.' };
  const cleanNote = cleanText(String(note ?? ''), 250);
  if (cleanNote === null) return { status: 'invalid', message: 'Invalid adjustment note.' };

  const auth = await authContext(scope, token);
  if (!auth) return { status: 'denied' };

  const [upd, gate] = await auth.db.batch([
    auth.db.prepare(`
      INSERT INTO owner_mvp_product_stock(product_id, quantity_micro)
      SELECT ?, ? WHERE ${AUTH} AND ? >= 0
        AND EXISTS(SELECT 1 FROM products WHERE product_id=? AND is_deleted=0)
      ON CONFLICT(product_id) DO UPDATE
        SET quantity_micro = quantity_micro + excluded.quantity_micro
        WHERE quantity_micro + excluded.quantity_micro >= 0 AND ${AUTH}
      RETURNING quantity_micro
    `).bind(productId, deltaMicro, ...auth.bindings, deltaMicro, productId, ...auth.bindings),
    auth.db.prepare(`SELECT ${AUTH} AS allowed`).bind(...auth.bindings),
  ]);
  if (!upd?.success || !gate?.success) throw new Error('Stock adjustment unavailable');
  if (gate.results?.[0]?.allowed !== 1) return { status: 'denied' };
  if (!upd.results?.length) return { status: 'conflict', message: 'Product missing or adjustment would drop stock below zero.' };
  return { status: 'adjusted', productId, stock: upd.results[0].quantity_micro / MICRO };
}

export async function addOwnerProductCategory(scope, { token, name } = {}) {
  const cleanName = cleanText(name, 120);
  if (!cleanName) return { status: 'invalid', message: 'Category name is required.' };
  const auth = await authContext(scope, token);
  if (!auth) return { status: 'denied' };

  const id = nextOwnerRecordId('CAT-');
  const now = new Date().toISOString();
  const [ins, gate] = await auth.db.batch([
    auth.db.prepare(`
      INSERT INTO product_categories(category_id, category_name, status, created_at)
      SELECT ?, ?, 'Active', ? WHERE ${AUTH}
        AND NOT EXISTS(SELECT 1 FROM product_categories WHERE lower(category_name)=lower(?))
      RETURNING category_id
    `).bind(id, cleanName, now, ...auth.bindings, cleanName),
    auth.db.prepare(`SELECT ${AUTH} AS allowed`).bind(...auth.bindings),
  ]);
  if (!ins?.success || !gate?.success) throw new Error('Category create unavailable');
  if (gate.results?.[0]?.allowed !== 1) return { status: 'denied' };
  if (!ins.results?.length) return { status: 'conflict', message: 'Category already exists.' };
  return { status: 'created', id, name: cleanName };
}

export async function setOwnerProductCategoryStatus(scope, { token, categoryId, status } = {}) {
  if (typeof categoryId !== 'string' || !CAT_ID.test(categoryId) || !['Active', 'Inactive'].includes(status)) {
    return { status: 'invalid', message: 'Invalid category ID or status.' };
  }
  const auth = await authContext(scope, token);
  if (!auth) return { status: 'denied' };

  const [upd, gate] = await auth.db.batch([
    auth.db.prepare(`UPDATE product_categories SET status=? WHERE category_id=? AND ${AUTH} RETURNING category_id`)
      .bind(status, categoryId, ...auth.bindings),
    auth.db.prepare(`SELECT ${AUTH} AS allowed`).bind(...auth.bindings),
  ]);
  if (!upd?.success || !gate?.success) throw new Error('Category status update unavailable');
  if (gate.results?.[0]?.allowed !== 1) return { status: 'denied' };
  if (!upd.results?.length) return { status: 'not-found' };
  return { status: 'updated', id: categoryId, categoryStatus: status };
}

export async function addOwnerProductUnit(scope, { token, name } = {}) {
  const cleanName = cleanText(name, 80);
  if (!cleanName) return { status: 'invalid', message: 'Unit name is required.' };
  const auth = await authContext(scope, token);
  if (!auth) return { status: 'denied' };

  const id = nextOwnerRecordId('UNT-');
  const now = new Date().toISOString();
  const [ins, gate] = await auth.db.batch([
    auth.db.prepare(`
      INSERT INTO product_units(unit_id, unit_name, status, created_at)
      SELECT ?, ?, 'Active', ? WHERE ${AUTH}
        AND NOT EXISTS(SELECT 1 FROM product_units WHERE lower(unit_name)=lower(?))
      RETURNING unit_id
    `).bind(id, cleanName, now, ...auth.bindings, cleanName),
    auth.db.prepare(`SELECT ${AUTH} AS allowed`).bind(...auth.bindings),
  ]);
  if (!ins?.success || !gate?.success) throw new Error('Unit create unavailable');
  if (gate.results?.[0]?.allowed !== 1) return { status: 'denied' };
  if (!ins.results?.length) return { status: 'conflict', message: 'Unit already exists.' };
  return { status: 'created', id, name: cleanName };
}

export async function setOwnerProductUnitStatus(scope, { token, unitId, status } = {}) {
  if (typeof unitId !== 'string' || !UNIT_ID.test(unitId) || !['Active', 'Inactive'].includes(status)) {
    return { status: 'invalid', message: 'Invalid unit ID or status.' };
  }
  const auth = await authContext(scope, token);
  if (!auth) return { status: 'denied' };

  const [upd, gate] = await auth.db.batch([
    auth.db.prepare(`UPDATE product_units SET status=? WHERE unit_id=? AND ${AUTH} RETURNING unit_id`)
      .bind(status, unitId, ...auth.bindings),
    auth.db.prepare(`SELECT ${AUTH} AS allowed`).bind(...auth.bindings),
  ]);
  if (!upd?.success || !gate?.success) throw new Error('Unit status update unavailable');
  if (gate.results?.[0]?.allowed !== 1) return { status: 'denied' };
  if (!upd.results?.length) return { status: 'not-found' };
  return { status: 'updated', id: unitId, unitStatus: status };
}

async function hasLotCostCorrectionsTable(db) {
  try {
    const res = await db.prepare(
      `SELECT name FROM sqlite_master WHERE type='table' AND name='owner_stock_lot_cost_corrections' LIMIT 1`
    ).all();
    return res?.success === true && Array.isArray(res.results) &&
      res.results.some(r => r?.name === 'owner_stock_lot_cost_corrections');
  } catch {
    return false;
  }
}

const EFFECTIVE_LOT_COST_SQL = `COALESCE(
  (SELECT c.new_unit_cost_paisa FROM owner_stock_lot_cost_corrections c
   WHERE c.lot_sequence=l.sequence ORDER BY c.sequence DESC LIMIT 1),
  l.unit_cost_paisa
)`;

export async function readOwnerProductLots(db, productId) {
  if (typeof productId !== 'string' || !PRODUCT_ID.test(productId)) {
    throw new TypeError('Invalid product ID');
  }
  const hasCorrections = await hasLotCostCorrectionsTable(db);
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
  return res.results.map(r => ({
    lotId: 'LOT-' + String(r.sequence).padStart(6, '0'),
    purchaseId: 'PUR-' + String(r.purchase_sequence).padStart(6, '0'),
    productId: r.product_id,
    receivedQty: r.received_micro / MICRO,
    remainingQty: r.qty_micro / MICRO,
    unitCost: r.unit_cost_paisa / 100,
    purchasedOn: r.purchased_on,
    isUnpriced: r.unit_cost_paisa === 0,
  }));
}

export async function readOwnerUnpricedStockLots(db) {
  const hasCorrections = await hasLotCostCorrectionsTable(db);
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
  const lots = res.results.map(r => ({
    lotId: 'LOT-' + String(r.sequence).padStart(6, '0'),
    purchaseId: 'PUR-' + String(r.purchase_sequence).padStart(6, '0'),
    productId: r.product_id,
    productName: r.product_name,
    receivedQty: r.received_micro / MICRO,
    remainingQty: r.qty_micro / MICRO,
    unitCost: 0,
    purchasedOn: r.purchased_on,
  }));
  return { lots, count: lots.length };
}

export async function correctOwnerStockLotCosts(scope, { token, ownerSubject, entries } = {}) {
  if (!Array.isArray(entries) || entries.length === 0 || entries.length > 100) {
    return { status: 'invalid', message: 'Provide 1 to 100 stock lot cost corrections.' };
  }
  const parsed = [];
  for (const item of entries) {
    const m = typeof item?.lotId === 'string' ? item.lotId.match(LOT_ID) : null;
    const paisa = toPaisa(item?.newPurchasePrice);
    const reason = cleanText(item?.reason, 250);
    if (!m || paisa === null || paisa <= 0 || !reason) {
      return { status: 'invalid', message: 'Each correction requires valid lotId, positive newPurchasePrice, and reason.' };
    }
    parsed.push({ seq: Number(m[1]), paisa, reason });
  }

  const auth = await authContext(scope, token);
  if (!auth) return { status: 'denied' };
  const actorId = 'google:' + String(ownerSubject || 'owner');
  const now = Date.now();

  const stmts = parsed.map(({ seq, paisa, reason }) =>
    auth.db.prepare(`
      INSERT INTO owner_stock_lot_cost_corrections(
        lot_sequence, old_unit_cost_paisa, new_unit_cost_paisa, reason_text, actor_id, created_at_ms
      )
      SELECT l.sequence, ${EFFECTIVE_LOT_COST_SQL}, ?, ?, ?, ?
      FROM owner_mvp_stock_lots l
      WHERE l.sequence=? AND ${AUTH}
      RETURNING sequence
    `).bind(paisa, reason, actorId, now, seq, ...auth.bindings)
  );
  stmts.push(auth.db.prepare(`SELECT ${AUTH} AS allowed`).bind(...auth.bindings));

  const results = await auth.db.batch(stmts);
  if (results.some(r => r?.success !== true)) throw new Error('Stock lot cost correction unavailable');
  if (results[results.length - 1]?.results?.[0]?.allowed !== 1) return { status: 'denied' };

  const correctedCount = results.slice(0, -1).reduce((sum, r) => sum + (r.results?.length || 0), 0);
  if (correctedCount === 0) return { status: 'not-found' };
  return { status: 'corrected', correctedCount, historicalCogsDelta: 0 };
}
