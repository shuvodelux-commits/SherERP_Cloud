/**
 * M03/M06 Owner POS Drafts, Phone Sales History & FIFO Profit Preview D1 adapter.
 * Drafts are non-financial and guarded by SQL-time shop_identity + shop_owner_write_grant.
 */
import { resolveOwnerOrStaffAuthContext } from './m03-owner-sql-auth.ts';
import { nextOwnerRecordSuffix } from './m03-owner-record-id.ts';
import { dhakaTodayIso } from './m03-owner-dhaka-date.ts';

const DRAFT_ID = /^DRF-[0-9]{6,}$/;
const CUSTOMER_ID_RE = /^[A-Za-z0-9_-]{3,64}$/;
const MICRO = 1_000_000;

async function hasTable(db, name) {
  const row = await db.prepare(
    `SELECT 1 AS ok FROM sqlite_master WHERE type='table' AND name=? LIMIT 1`
  ).bind(name).first();
  return row?.ok === 1;
}

async function authContext(scope, token) {
  return resolveOwnerOrStaffAuthContext(scope, token);
}

function summarizeDraftPayload(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
  const items = Array.isArray(payload.items) ? payload.items : [];
  if (items.length === 0 || items.length > 200) return null;
  let subtotal = 0;
  for (const it of items) {
    if (!it || typeof it !== 'object' || Array.isArray(it)) return null;
    const qty = Number(it.quantity ?? it.qty);
    const price = Number(it.unitPrice ?? it.rate ?? it.price ?? 0);
    if (!Number.isFinite(qty) || qty <= 0 || !Number.isFinite(price) || price < 0) {
      return null;
    }
    subtotal += qty * price;
  }
  const rawDiscount = payload.discount === undefined || payload.discount === null || payload.discount === ''
    ? 0
    : Number(payload.discount);
  if (!Number.isFinite(rawDiscount) || rawDiscount < 0 || rawDiscount > subtotal + 0.0001) {
    return null;
  }
  const discount = Math.min(subtotal, Math.max(0, rawDiscount));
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
      WHERE ${auth.sql}
      RETURNING draft_id, draft_no, version
    `).bind(
      draftId, draftNo, actorId, summary.customerName, summary.customerPhone,
      summary.itemCount, summary.grandTotalPaisa, summary.payloadJson, now, now,
      ...auth.bindings
    ),
    auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings),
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
      WHERE draft_id = ? AND version = ? AND status = 'Active' AND ${auth.sql}
      RETURNING draft_id, draft_no, version
    `).bind(
      summary.customerName, summary.customerPhone, summary.itemCount,
      summary.grandTotalPaisa, summary.payloadJson, now, draftId, ver, ...auth.bindings
    ),
    auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings),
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
      WHERE draft_id = ? AND version = ? AND status = 'Active' AND ${auth.sql}
      RETURNING draft_id
    `).bind(cleanReason, now, draftId, ver, ...auth.bindings),
    auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings),
  ]);
  if (!del?.success || !gate?.success) throw new Error('Draft delete unavailable');
  if (gate.results?.[0]?.allowed !== 1) return { status: 'denied' };
  if (!del.results?.length) return { status: 'conflict', message: 'Draft version changed or already removed.' };
  return { status: 'deleted', draftId };
}

export async function findOwnerSalesByPhone(db, { phone = '', customerId = '' } = {}) {
  const digits = String(phone ?? '').replace(/\D/g, '');
  const hasPhone = digits.length >= 4 && digits.length <= 20;
  const cleanCusId = typeof customerId === 'string' && CUSTOMER_ID_RE.test(customerId.trim())
    ? customerId.trim()
    : '';
  if (!hasPhone && !cleanCusId) return [];

  const [hasV1, hasV2] = await Promise.all([
    hasTable(db, 'owner_mvp_sale_receipts'),
    hasTable(db, 'owner_v2_sales'),
  ]);
  if (!hasV1 && !hasV2) return [];

  const combined = [];
  if (hasV1 && hasPhone) {
    const res = await db.prepare(`
      SELECT sequence, product_name, quantity_micro, subtotal_paisa,
             customer_name, customer_phone, created_at_ms
      FROM owner_mvp_sale_receipts
      ORDER BY sequence DESC
      LIMIT 500
    `).all();
    if (res?.success !== true || !Array.isArray(res.results)) throw new Error('Phone sales history unavailable');
    for (const r of res.results) {
      if (!String(r.customer_phone || '').replace(/\D/g, '').includes(digits)) continue;
      combined.push({
        invoiceId: 'INV-' + String(r.sequence).padStart(6, '0'),
        date: dhakaTodayIso(r.created_at_ms),
        customerName: r.customer_name || 'Walk-in',
        customerPhone: r.customer_phone || '',
        grandTotal: r.subtotal_paisa / 100,
        paidAmount: r.subtotal_paisa / 100,
        dueAmount: 0,
        paymentType: 'Cash',
        _sortMs: Number(r.created_at_ms || 0),
      });
    }
  }

  if (hasV2) {
    const v2Res = await db.prepare(`
      SELECT sequence, invoice_id, sale_date, customer_id, customer_name, customer_phone,
             total_paisa, paid_paisa, due_paisa, payment_method, created_at_ms
      FROM owner_v2_sales
      WHERE status = 'Posted'
      ORDER BY sale_date DESC, sequence DESC
      LIMIT 500
    `).all();
    if (v2Res?.success === true && Array.isArray(v2Res.results)) {
      for (const r of v2Res.results) {
        const phoneMatch = hasPhone && String(r.customer_phone || '').replace(/\D/g, '').includes(digits);
        const cusMatch = cleanCusId && r.customer_id === cleanCusId;
        if (!phoneMatch && !cusMatch) continue;
        const duePaisa = Number(r.due_paisa || 0);
        combined.push({
          invoiceId: r.invoice_id,
          date: r.sale_date || dhakaTodayIso(r.created_at_ms),
          customerName: r.customer_name || 'Walk-in',
          customerPhone: r.customer_phone || '',
          grandTotal: Number(r.total_paisa || 0) / 100,
          paidAmount: Number(r.paid_paisa || 0) / 100,
          dueAmount: duePaisa / 100,
          paymentType: r.payment_method || (duePaisa > 0 ? 'Credit' : 'Cash'),
          _sortMs: Number(r.created_at_ms || 0),
        });
      }
    }
  }

  combined.sort((a, b) => (
    b.date === a.date
      ? b._sortMs - a._sortMs
      : String(b.date || '').localeCompare(String(a.date || ''))
  ));
  return combined.slice(0, 50).map(({ _sortMs, ...rest }) => rest);
}

export async function previewOwnerPosProfit(db, payload) {
  const items = Array.isArray(payload?.items) ? payload.items : [];
  if (items.length === 0) {
    return { totalRevenue: 0, totalCost: 0, grossProfit: 0, marginPercent: 0, lines: [] };
  }
  const [hasLots, hasV2Lots, hasProducts] = await Promise.all([
    hasTable(db, 'owner_mvp_stock_lots'),
    hasTable(db, 'owner_v2_stock_lots'),
    hasTable(db, 'products'),
  ]);
  const [v1LotRes, v2LotRes, prodRes] = await Promise.all([
    hasLots
      ? db.prepare(`
          SELECT sequence, product_id, qty_micro, unit_cost_paisa, purchased_on
          FROM owner_mvp_stock_lots
          WHERE qty_micro > 0
          ORDER BY purchased_on ASC, sequence ASC LIMIT 5000
        `).all()
      : { results: [] },
    hasV2Lots
      ? db.prepare(`
          SELECT sequence, product_id, qty_micro, unit_cost_paisa, purchased_on
          FROM owner_v2_stock_lots
          WHERE status = 'Active' AND qty_micro > 0
          ORDER BY purchased_on ASC, sequence ASC LIMIT 5000
        `).all()
      : { results: [] },
    hasProducts
      ? db.prepare(`
          SELECT product_id, purchase_price_text
          FROM products
          WHERE is_deleted = 0 LIMIT 5000
        `).all()
      : { results: [] },
  ]);

  const combinedLots = [
    ...(v1LotRes?.results || []).map(r => ({ ...r, origin: 'v1' })),
    ...(v2LotRes?.results || []).map(r => ({ ...r, origin: 'v2' })),
  ];
  combinedLots.sort((a, b) => {
    const d = String(a.purchased_on || '').localeCompare(String(b.purchased_on || ''));
    if (d !== 0) return d;
    if (a.origin !== b.origin) return a.origin === 'v1' ? -1 : 1;
    return Number(a.sequence || 0) - Number(b.sequence || 0);
  });

  const lotsByProduct = new Map();
  for (const r of combinedLots) {
    if (!lotsByProduct.has(r.product_id)) lotsByProduct.set(r.product_id, []);
    lotsByProduct.get(r.product_id).push({
      remaining: Number(r.qty_micro || 0) / MICRO,
      unitCost: Number(r.unit_cost_paisa || 0) / 100,
    });
  }

  const fallbackCostByProduct = new Map();
  for (const p of prodRes?.results || []) {
    const cost = Number(p.purchase_price_text ?? 0);
    if (Number.isFinite(cost) && cost > 0) {
      fallbackCostByProduct.set(p.product_id, cost);
    }
  }

  let totalRevenue = 0;
  let totalCost = 0;
  const lines = [];
  for (const it of items) {
    const productId = String(it?.productId || '');
    const qty = Math.max(0, Number(it?.quantity ?? it?.qty ?? 0) || 0);
    const unitPrice = Math.max(0, Number(it?.unitPrice ?? it?.rate ?? it?.price ?? 0) || 0);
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
    if (remainingToDraw > 0) {
      const fallbackCost = fallbackCostByProduct.get(productId) || 0;
      if (fallbackCost > 0) {
        lineCost += remainingToDraw * fallbackCost;
      }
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
