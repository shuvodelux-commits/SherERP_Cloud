/**
 * M03/M06 Owner POS Drafts, Phone Sales History & FIFO Profit Preview D1 adapter.
 * Drafts are non-financial and guarded by SQL-time shop_identity + shop_owner_write_grant.
 */
import { hashOpaqueSessionToken } from '../auth/session-token.js';
import { nextOwnerRecordSuffix } from './m03-owner-record-id.js';
import { dhakaTodayIso } from './m03-owner-dhaka-date.js';

const DRAFT_ID = /^DRF-[0-9]{6,}$/;
const MICRO = 1_000_000;

const AUTH = `EXISTS(SELECT 1 FROM shop_identity i
  JOIN shop_owner_write_grant g ON g.singleton=i.singleton
  WHERE i.singleton=1 AND i.shop_id=? AND i.database_id=? AND i.database_marker=?
    AND g.enabled=1 AND g.token_hash=?
    AND g.expires_at_ms>CAST(unixepoch('subsec')*1000 AS INTEGER))`;

async function hasTable(db, name) {
  const row = await db.prepare(
    `SELECT 1 AS ok FROM sqlite_master WHERE type='table' AND name=? LIMIT 1`
  ).bind(name).first();
  return row?.ok === 1;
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

function summarizeDraftPayload(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
  const items = Array.isArray(payload.items) ? payload.items : [];
  if (items.length === 0 || items.length > 200) return null;
  const subtotal = items.reduce((sum, it) => {
    const qty = Number(it?.quantity ?? it?.qty ?? 0);
    const price = Number(it?.unitPrice ?? it?.price ?? 0);
    return sum + (Number.isFinite(qty) && Number.isFinite(price) ? qty * price : 0);
  }, 0);
  const discount = Math.max(0, Number(payload.discount ?? 0) || 0);
  const grandTotal = Math.max(0, subtotal - discount);
  const grandTotalPaisa = Math.round(grandTotal * 100);
  if (!Number.isSafeInteger(grandTotalPaisa) || grandTotalPaisa < 0) return null;
  const customerName = String(payload.customerName ?? payload.customer?.name ?? '').trim().slice(0, 120);
  const customerPhone = String(payload.customerPhone ?? payload.customer?.phone ?? '').trim().slice(0, 40);
  return {
    items,
    itemCount: items.length,
    subtotal: Math.round(subtotal * 100) / 100,
    discount: Math.round(discount * 100) / 100,
    grandTotal: grandTotalPaisa / 100,
    grandTotalPaisa,
    customerName,
    customerPhone,
    payloadJson: JSON.stringify(payload),
  };
}

export async function listOwnerSalesDrafts(db) {
  if (!await hasTable(db, 'owner_sales_drafts')) return [];
  const res = await db.prepare(`
    SELECT draft_id, draft_no, version, customer_name, customer_phone,
           item_count, grand_total_paisa, created_at_ms, updated_at_ms
    FROM owner_sales_drafts
    WHERE status = 'Active'
    ORDER BY updated_at_ms DESC, sequence DESC
    LIMIT 200
  `).all();
  if (res?.success !== true || !Array.isArray(res.results)) throw new Error('Draft list unavailable');
  return res.results.map(r => ({
    draftId: r.draft_id,
    draftNo: r.draft_no,
    version: r.version,
    customerName: r.customer_name || 'Walk-in',
    customerPhone: r.customer_phone || '',
    itemCount: r.item_count,
    grandTotal: r.grand_total_paisa / 100,
    createdAt: new Date(r.created_at_ms).toISOString(),
    updatedAt: new Date(r.updated_at_ms).toISOString(),
  }));
}

export async function readOwnerSalesDraft(db, draftId) {
  if (typeof draftId !== 'string' || !DRAFT_ID.test(draftId)) throw new TypeError('Invalid draft ID');
  if (!await hasTable(db, 'owner_sales_drafts')) return null;
  const row = await db.prepare(`
    SELECT draft_id, draft_no, version, customer_name, customer_phone,
           item_count, grand_total_paisa, payload_json, created_at_ms, updated_at_ms
    FROM owner_sales_drafts
    WHERE draft_id = ? AND status = 'Active'
    LIMIT 1
  `).bind(draftId).first();
  if (!row) return null;
  const payload = JSON.parse(row.payload_json);
  return {
    draftId: row.draft_id,
    draftNo: row.draft_no,
    version: row.version,
    customerName: row.customer_name || 'Walk-in',
    customerPhone: row.customer_phone || '',
    itemCount: row.item_count,
    grandTotal: row.grand_total_paisa / 100,
    payload,
    createdAt: new Date(row.created_at_ms).toISOString(),
    updatedAt: new Date(row.updated_at_ms).toISOString(),
  };
}

export async function readOwnerSalesDraftPreview(db, draftId) {
  const draft = await readOwnerSalesDraft(db, draftId);
  if (!draft) return null;
  const summary = summarizeDraftPayload(draft.payload);
  return {
    draftId: draft.draftId,
    draftNo: draft.draftNo,
    version: draft.version,
    customerName: draft.customerName,
    customerPhone: draft.customerPhone,
    items: summary?.items || [],
    subtotal: summary?.subtotal ?? draft.grandTotal,
    discount: summary?.discount ?? 0,
    grandTotal: draft.grandTotal,
    createdAt: draft.createdAt,
    updatedAt: draft.updatedAt,
  };
}

export async function saveOwnerSalesDraft(scope, { token, ownerSubject, payload } = {}) {
  const summary = summarizeDraftPayload(payload);
  if (!summary) return { status: 'invalid', message: 'Draft requires at least one valid item.' };
  const auth = await authContext(scope, token);
  if (!auth) return { status: 'denied' };
  const now = Date.now();
  const seqHint = nextOwnerRecordSuffix(now);
  const draftId = 'DRF-' + seqHint;
  const draftNo = 'DRAFT-' + seqHint;
  const actorId = 'google:' + String(ownerSubject || 'owner');

  const [ins, gate] = await auth.db.batch([
    auth.db.prepare(`
      INSERT INTO owner_sales_drafts(
        draft_id, draft_no, version, actor_id, customer_name, customer_phone,
        item_count, grand_total_paisa, payload_json, status, created_at_ms, updated_at_ms
      )
      SELECT ?, ?, 1, ?, ?, ?, ?, ?, ?, 'Active', ?, ?
      WHERE ${AUTH}
      RETURNING draft_id, draft_no, version
    `).bind(
      draftId, draftNo, actorId, summary.customerName, summary.customerPhone,
      summary.itemCount, summary.grandTotalPaisa, summary.payloadJson, now, now,
      ...auth.bindings
    ),
    auth.db.prepare(`SELECT ${AUTH} AS allowed`).bind(...auth.bindings),
  ]);
  if (!ins?.success || !gate?.success) throw new Error('Draft save unavailable');
  if (gate.results?.[0]?.allowed !== 1) return { status: 'denied' };
  const created = ins.results?.[0];
  if (!created) throw new Error('Draft save not confirmed');
  return { status: 'created', draftId: created.draft_id, draftNo: created.draft_no, version: created.version };
}

export async function updateOwnerSalesDraft(scope, { token, draftId, expectedVersion, payload } = {}) {
  if (typeof draftId !== 'string' || !DRAFT_ID.test(draftId)) return { status: 'invalid', message: 'Invalid draft ID.' };
  const ver = Number(expectedVersion);
  if (!Number.isSafeInteger(ver) || ver < 1) return { status: 'invalid', message: 'Valid draft version is required.' };
  const summary = summarizeDraftPayload(payload);
  if (!summary) return { status: 'invalid', message: 'Draft requires at least one valid item.' };
  const auth = await authContext(scope, token);
  if (!auth) return { status: 'denied' };
  const now = Date.now();

  const [upd, gate] = await auth.db.batch([
    auth.db.prepare(`
      UPDATE owner_sales_drafts
      SET version = version + 1, customer_name = ?, customer_phone = ?,
          item_count = ?, grand_total_paisa = ?, payload_json = ?, updated_at_ms = ?
      WHERE draft_id = ? AND version = ? AND status = 'Active' AND ${AUTH}
      RETURNING draft_id, draft_no, version
    `).bind(
      summary.customerName, summary.customerPhone, summary.itemCount,
      summary.grandTotalPaisa, summary.payloadJson, now, draftId, ver, ...auth.bindings
    ),
    auth.db.prepare(`SELECT ${AUTH} AS allowed`).bind(...auth.bindings),
  ]);
  if (!upd?.success || !gate?.success) throw new Error('Draft update unavailable');
  if (gate.results?.[0]?.allowed !== 1) return { status: 'denied' };
  const updated = upd.results?.[0];
  if (!updated) return { status: 'conflict', message: 'Draft was modified or deleted elsewhere. Reload and try again.' };
  return { status: 'updated', draftId: updated.draft_id, draftNo: updated.draft_no, version: updated.version };
}

export async function deleteOwnerSalesDraft(scope, { token, draftId, expectedVersion, reason = '' } = {}) {
  if (typeof draftId !== 'string' || !DRAFT_ID.test(draftId)) return { status: 'invalid', message: 'Invalid draft ID.' };
  const ver = Number(expectedVersion);
  if (!Number.isSafeInteger(ver) || ver < 1) return { status: 'invalid', message: 'Valid draft version is required.' };
  const cleanReason = String(reason ?? '').trim().slice(0, 250);
  const auth = await authContext(scope, token);
  if (!auth) return { status: 'denied' };
  const now = Date.now();

  const [del, gate] = await auth.db.batch([
    auth.db.prepare(`
      UPDATE owner_sales_drafts
      SET status = 'Deleted', deleted_reason = ?, updated_at_ms = ?
      WHERE draft_id = ? AND version = ? AND status = 'Active' AND ${AUTH}
      RETURNING draft_id
    `).bind(cleanReason, now, draftId, ver, ...auth.bindings),
    auth.db.prepare(`SELECT ${AUTH} AS allowed`).bind(...auth.bindings),
  ]);
  if (!del?.success || !gate?.success) throw new Error('Draft delete unavailable');
  if (gate.results?.[0]?.allowed !== 1) return { status: 'denied' };
  if (!del.results?.length) return { status: 'conflict', message: 'Draft version changed or already removed.' };
  return { status: 'deleted', draftId };
}

export async function findOwnerSalesByPhone(db, { phone = '' } = {}) {
  const digits = String(phone ?? '').replace(/\D/g, '');
  if (digits.length < 4 || digits.length > 20) return [];
  if (!await hasTable(db, 'owner_mvp_sale_receipts')) return [];
  const res = await db.prepare(`
    SELECT sequence, product_name, quantity_micro, subtotal_paisa,
           customer_name, customer_phone, created_at_ms
    FROM owner_mvp_sale_receipts
    ORDER BY sequence DESC
    LIMIT 500
  `).all();
  if (res?.success !== true || !Array.isArray(res.results)) throw new Error('Phone sales history unavailable');
  return res.results
    .filter(r => String(r.customer_phone || '').replace(/\D/g, '').includes(digits))
    .slice(0, 50)
    .map(r => ({
      invoiceId: 'INV-' + String(r.sequence).padStart(6, '0'),
      date: dhakaTodayIso(r.created_at_ms),
      customerName: r.customer_name || 'Walk-in',
      customerPhone: r.customer_phone || '',
      grandTotal: r.subtotal_paisa / 100,
      paidAmount: r.subtotal_paisa / 100,
      dueAmount: 0,
      paymentType: 'Cash',
    }));
}

export async function previewOwnerPosProfit(db, payload) {
  const items = Array.isArray(payload?.items) ? payload.items : [];
  if (items.length === 0) {
    return { totalRevenue: 0, totalCost: 0, grossProfit: 0, marginPercent: 0, lines: [] };
  }
  const hasLots = await hasTable(db, 'owner_mvp_stock_lots');
  const lotRows = hasLots
    ? (await db.prepare(`
        SELECT product_id, qty_micro, unit_cost_paisa
        FROM owner_mvp_stock_lots
        WHERE qty_micro > 0
        ORDER BY sequence ASC LIMIT 5000
      `).all())?.results || []
    : [];

  const lotsByProduct = new Map();
  for (const r of lotRows) {
    if (!lotsByProduct.has(r.product_id)) lotsByProduct.set(r.product_id, []);
    lotsByProduct.get(r.product_id).push({ remaining: r.qty_micro / MICRO, unitCost: r.unit_cost_paisa / 100 });
  }

  let totalRevenue = 0;
  let totalCost = 0;
  const lines = [];
  for (const it of items) {
    const productId = String(it?.productId || '');
    const qty = Math.max(0, Number(it?.quantity ?? it?.qty ?? 0) || 0);
    const unitPrice = Math.max(0, Number(it?.unitPrice ?? it?.price ?? 0) || 0);
    const lineRevenue = Math.round(qty * unitPrice * 100) / 100;
    let remainingToDraw = qty;
    let lineCost = 0;
    const pool = lotsByProduct.get(productId) || [];
    for (const lot of pool) {
      if (remainingToDraw <= 0) break;
      const take = Math.min(lot.remaining, remainingToDraw);
      lineCost += take * lot.unitCost;
      lot.remaining -= take;
      remainingToDraw -= take;
    }
    lineCost = Math.round(lineCost * 100) / 100;
    totalRevenue += lineRevenue;
    totalCost += lineCost;
    lines.push({
      productId,
      quantity: qty,
      revenue: lineRevenue,
      estimatedCost: lineCost,
      profit: Math.round((lineRevenue - lineCost) * 100) / 100,
    });
  }
  const discount = Math.max(0, Number(payload?.discount ?? 0) || 0);
  totalRevenue = Math.max(0, Math.round((totalRevenue - discount) * 100) / 100);
  totalCost = Math.round(totalCost * 100) / 100;
  const grossProfit = Math.round((totalRevenue - totalCost) * 100) / 100;
  const marginPercent = totalRevenue > 0 ? Math.round((grossProfit / totalRevenue) * 10000) / 100 : 0;
  return { totalRevenue, totalCost, grossProfit, marginPercent, lines };
}
