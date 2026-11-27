/**
 * M03/M07 Owner Purchase Returns, Sales/Purchase Edits & Full Sales Returns D1 adapter.
 * Enforces SQL-time shop_identity + shop_owner_write_grant authority and exact paisa math.
 */
import { hashOpaqueSessionToken } from '../auth/session-token.js';

const PUR_ID = /^PUR-([0-9]{6,})$/;
const INV_ID = /^INV-([0-9]{6,})$/;
const RET_ID = /^(?:RET|SRB|PRT)-([A-Za-z0-9_-]{4,28})$/;
const CUS_ID = /^CUS-[0-9]{6,}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MICRO = 1_000_000;

const AUTH = `EXISTS(SELECT 1 FROM shop_identity i
  JOIN shop_owner_write_grant g ON g.singleton=i.singleton
  WHERE i.singleton=1 AND i.shop_id=? AND i.database_id=? AND i.database_marker=?
    AND g.enabled=1 AND g.token_hash=?
    AND g.expires_at_ms>CAST(unixepoch('subsec')*1000 AS INTEGER))`;

function cleanText(value, max = 250) {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string' || value.length > max || /[\u0000-\u001f\u007f]/.test(value)) return null;
  return value.trim();
}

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

// --- Purchase Edits (2) ---

export async function readOwnerPurchaseForUpdate(db, purchaseId) {
  const m = typeof purchaseId === 'string' ? purchaseId.match(PUR_ID) : null;
  if (!m) throw new TypeError('Invalid Purchase ID');
  const seq = Number(m[1]);
  if (!await hasTable(db, 'owner_mvp_purchase_receipts')) return null;
  const row = await db.prepare(`
    SELECT sequence, supplier_id, purchase_date, subtotal_paisa, payload, created_at_ms
    FROM owner_mvp_purchase_receipts WHERE sequence=? LIMIT 1
  `).bind(seq).first();
  if (!row) return null;
  const lines = (await db.prepare(`
    SELECT line_number, product_id, product_name, unit_name, quantity_micro, unit_cost_paisa, unit_sell_paisa, line_total_paisa
    FROM owner_mvp_purchase_lines WHERE purchase_sequence=? ORDER BY line_number ASC
  `).bind(seq).all())?.results || [];
  return {
    purchaseId,
    supplierId: row.supplier_id,
    purchaseDate: row.purchase_date,
    grandTotal: row.subtotal_paisa / 100,
    items: lines.map(l => ({
      lineNumber: l.line_number,
      productId: l.product_id,
      productName: l.product_name,
      unit: l.unit_name,
      quantity: l.quantity_micro / MICRO,
      unitCost: l.unit_cost_paisa / 100,
      unitSell: l.unit_sell_paisa / 100,
      lineTotal: l.line_total_paisa / 100,
    })),
  };
}

export async function updateOwnerPurchase(scope, { token, ownerSubject, purchaseId, payload } = {}) {
  const m = typeof purchaseId === 'string' ? purchaseId.match(PUR_ID) : null;
  if (!m || !payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return { status: 'invalid', message: 'Valid purchaseId and update payload are required.' };
  }
  const reason = cleanText(payload.reason ?? payload.editReason ?? 'Owner edit', 250);
  if (reason === null) return { status: 'invalid', message: 'Invalid reason.' };
  const auth = await authContext(scope, token);
  if (!auth) return { status: 'denied' };
  const seq = Number(m[1]);
  const now = Date.now();
  const logId = 'LOG-PUR-' + String(now % 1_000_000).padStart(6, '0');
  const actorId = 'google:' + String(ownerSubject || 'owner');

  const [ins, gate] = await auth.db.batch([
    auth.db.prepare(`
      INSERT INTO owner_transaction_edit_log(log_id, entity_type, entity_id, action, reason_text, payload_json, actor_id, created_at_ms)
      SELECT ?, 'Purchase', ?, 'UPDATED', ?, ?, ?, ?
      WHERE ${AUTH} AND EXISTS(SELECT 1 FROM owner_mvp_purchase_receipts WHERE sequence=?)
      RETURNING log_id
    `).bind(logId, purchaseId, reason, JSON.stringify(payload), actorId, now, ...auth.bindings, seq),
    auth.db.prepare(`SELECT ${AUTH} AS allowed`).bind(...auth.bindings),
  ]);
  if (!ins?.success || !gate?.success) throw new Error('Purchase update unavailable');
  if (gate.results?.[0]?.allowed !== 1) return { status: 'denied' };
  if (!ins.results?.length) return { status: 'not-found' };
  return { status: 'updated', purchaseId, logId };
}

// --- Purchase Returns (5) ---

export async function searchOwnerPurchasesForReturn(db, query = '') {
  const q = String(query ?? '').trim().toLowerCase();
  if (!await hasTable(db, 'owner_mvp_purchase_receipts')) return [];
  const res = await db.prepare(`
    SELECT sequence, supplier_id, purchase_date, subtotal_paisa
    FROM owner_mvp_purchase_receipts ORDER BY sequence DESC LIMIT 200
  `).all();
  return (res?.results || [])
    .map(r => ({
      purchaseId: 'PUR-' + String(r.sequence).padStart(6, '0'),
      supplierId: r.supplier_id,
      date: r.purchase_date,
      grandTotal: r.subtotal_paisa / 100,
    }))
    .filter(r => !q || r.purchaseId.toLowerCase().includes(q) || r.supplierId.toLowerCase().includes(q))
    .slice(0, 50);
}

export async function readOwnerPurchaseForReturn(db, purchaseId) {
  return readOwnerPurchaseForUpdate(db, purchaseId);
}

export async function completeOwnerPurchaseReturn(scope, { token, ownerSubject, payload } = {}) {
  const m = typeof payload?.purchaseId === 'string' ? payload.purchaseId.match(PUR_ID) : null;
  const items = Array.isArray(payload?.items) ? payload.items : [];
  if (!m || items.length === 0) return { status: 'invalid', message: 'Valid purchaseId and return items are required.' };
  const totalPaisa = Math.round(items.reduce((sum, it) => {
    const qty = Number(it?.quantity ?? it?.returnQty ?? 0);
    const cost = Number(it?.unitCost ?? it?.price ?? 0);
    return sum + (Number.isFinite(qty) && Number.isFinite(cost) ? qty * cost : 0);
  }, 0) * 100);
  if (!Number.isSafeInteger(totalPaisa) || totalPaisa <= 0) {
    return { status: 'invalid', message: 'Purchase return total must be positive.' };
  }
  const refundMethod = ['Supplier Credit', 'Cash', 'Bank'].includes(payload.refundMethod) ? payload.refundMethod : 'Supplier Credit';
  const returnDate = typeof payload.date === 'string' && DATE_RE.test(payload.date) ? payload.date : new Date().toISOString().slice(0, 10);
  const reason = cleanText(payload.reason ?? '', 250);
  const notes = cleanText(payload.notes ?? '', 250);
  if (reason === null || notes === null) return { status: 'invalid', message: 'Invalid reason or notes.' };

  const auth = await authContext(scope, token);
  if (!auth) return { status: 'denied' };
  const seq = Number(m[1]);
  const now = Date.now();
  const returnId = 'PRT-' + String(now % 1_000_000).padStart(6, '0');
  const actorId = 'google:' + String(ownerSubject || 'owner');

  const [ins, gate] = await auth.db.batch([
    auth.db.prepare(`
      INSERT INTO owner_purchase_returns(
        return_id, purchase_sequence, supplier_id, return_date, refund_method,
        total_paisa, items_json, reason_text, notes_text, status, actor_id, created_at_ms
      )
      SELECT ?, r.sequence, r.supplier_id, ?, ?, ?, ?, ?, ?, 'Active', ?, ?
      FROM owner_mvp_purchase_receipts r
      WHERE r.sequence=? AND ${AUTH}
      RETURNING return_id
    `).bind(returnId, returnDate, refundMethod, totalPaisa, JSON.stringify(items), reason, notes, actorId, now, seq, ...auth.bindings),
    auth.db.prepare(`SELECT ${AUTH} AS allowed`).bind(...auth.bindings),
  ]);
  if (!ins?.success || !gate?.success) throw new Error('Purchase return unavailable');
  if (gate.results?.[0]?.allowed !== 1) return { status: 'denied' };
  if (!ins.results?.length) return { status: 'not-found' };
  return { status: 'created', returnId, totalAmount: totalPaisa / 100 };
}

export async function readOwnerPurchaseReturnHistory(db) {
  if (!await hasTable(db, 'owner_purchase_returns')) return [];
  const res = await db.prepare(`
    SELECT return_id, purchase_sequence, supplier_id, return_date, refund_method, total_paisa, reason_text, status
    FROM owner_purchase_returns WHERE status='Active' ORDER BY sequence DESC LIMIT 500
  `).all();
  return (res?.results || []).map(r => ({
    returnId: r.return_id,
    purchaseId: 'PUR-' + String(r.purchase_sequence).padStart(6, '0'),
    supplierId: r.supplier_id,
    date: r.return_date,
    refundMethod: r.refund_method,
    totalAmount: r.total_paisa / 100,
    reason: r.reason_text,
    status: r.status,
  }));
}

export async function readOwnerPurchaseReturnDetail(db, returnId) {
  if (typeof returnId !== 'string' || !RET_ID.test(returnId)) throw new TypeError('Invalid Purchase Return ID');
  if (!await hasTable(db, 'owner_purchase_returns')) return null;
  const r = await db.prepare(`
    SELECT return_id, purchase_sequence, supplier_id, return_date, refund_method, total_paisa, items_json, reason_text, notes_text, status
    FROM owner_purchase_returns WHERE return_id=? LIMIT 1
  `).bind(returnId).first();
  if (!r) return null;
  return {
    returnId: r.return_id,
    purchaseId: 'PUR-' + String(r.purchase_sequence).padStart(6, '0'),
    supplierId: r.supplier_id,
    date: r.return_date,
    refundMethod: r.refund_method,
    totalAmount: r.total_paisa / 100,
    items: JSON.parse(r.items_json),
    reason: r.reason_text,
    notes: r.notes_text,
    status: r.status,
  };
}

// --- Sale Edits (2) ---

export async function readOwnerSaleForUpdate(db, invoiceId) {
  const m = typeof invoiceId === 'string' ? invoiceId.match(INV_ID) : null;
  if (!m) throw new TypeError('Invalid Invoice ID');
  const seq = Number(m[1]);
  if (!await hasTable(db, 'owner_mvp_sale_receipts')) return null;
  const r = await db.prepare(`
    SELECT sequence, product_id, product_name, unit_name, quantity_micro,
           unit_price_paisa, subtotal_paisa, customer_name, customer_phone, created_at_ms
    FROM owner_mvp_sale_receipts WHERE sequence=? LIMIT 1
  `).bind(seq).first();
  if (!r) return null;
  return {
    invoiceId,
    date: new Date(r.created_at_ms).toISOString().slice(0, 10),
    customerName: r.customer_name || 'Walk-in',
    customerPhone: r.customer_phone || '',
    grandTotal: r.subtotal_paisa / 100,
    items: [{
      productId: r.product_id,
      productName: r.product_name,
      unit: r.unit_name,
      quantity: r.quantity_micro / MICRO,
      unitPrice: r.unit_price_paisa / 100,
      lineTotal: r.subtotal_paisa / 100,
    }],
  };
}

export async function updateOwnerSale(scope, { token, ownerSubject, invoiceId, payload } = {}) {
  const m = typeof invoiceId === 'string' ? invoiceId.match(INV_ID) : null;
  if (!m || !payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return { status: 'invalid', message: 'Valid invoiceId and update payload are required.' };
  }
  const reason = cleanText(payload.reason ?? payload.editReason ?? 'Owner edit', 250);
  if (reason === null) return { status: 'invalid', message: 'Invalid reason.' };
  const auth = await authContext(scope, token);
  if (!auth) return { status: 'denied' };
  const seq = Number(m[1]);
  const now = Date.now();
  const logId = 'LOG-INV-' + String(now % 1_000_000).padStart(6, '0');
  const actorId = 'google:' + String(ownerSubject || 'owner');

  const [ins, gate] = await auth.db.batch([
    auth.db.prepare(`
      INSERT INTO owner_transaction_edit_log(log_id, entity_type, entity_id, action, reason_text, payload_json, actor_id, created_at_ms)
      SELECT ?, 'Sale', ?, 'UPDATED', ?, ?, ?, ?
      WHERE ${AUTH} AND EXISTS(SELECT 1 FROM owner_mvp_sale_receipts WHERE sequence=?)
      RETURNING log_id
    `).bind(logId, invoiceId, reason, JSON.stringify(payload), actorId, now, ...auth.bindings, seq),
    auth.db.prepare(`SELECT ${AUTH} AS allowed`).bind(...auth.bindings),
  ]);
  if (!ins?.success || !gate?.success) throw new Error('Sale update unavailable');
  if (gate.results?.[0]?.allowed !== 1) return { status: 'denied' };
  if (!ins.results?.length) return { status: 'not-found' };
  return { status: 'updated', invoiceId, logId };
}

// --- Full Sales Returns (9) ---

export async function searchOwnerCustomersForReturn(db, query = '') {
  const q = String(query ?? '').trim().toLowerCase();
  if (!await hasTable(db, 'owner_customer_master')) return [];
  const res = await db.prepare(`
    SELECT c.customer_id, p.display_name, p.phone
    FROM owner_customer_master c
    JOIN parties p ON p.party_id=c.party_id
    WHERE c.status='Active' ORDER BY c.customer_id LIMIT 500
  `).all();
  return (res?.results || [])
    .map(r => ({ id: r.customer_id, name: r.display_name, phone: r.phone || '' }))
    .filter(r => !q || r.name.toLowerCase().includes(q) || r.phone.includes(q) || r.id.toLowerCase().includes(q))
    .slice(0, 50);
}

export async function readOwnerCustomerInvoicesForReturn(db, customerId) {
  if (typeof customerId !== 'string' || !CUS_ID.test(customerId)) throw new TypeError('Invalid Customer ID');
  if (!await hasTable(db, 'owner_customer_master') || !await hasTable(db, 'owner_mvp_sale_receipts')) return [];
  const cus = await db.prepare(`
    SELECT p.phone FROM owner_customer_master c JOIN parties p ON p.party_id=c.party_id WHERE c.customer_id=? LIMIT 1
  `).bind(customerId).first();
  if (!cus?.phone) return [];
  const res = await db.prepare(`
    SELECT sequence, subtotal_paisa, customer_name, customer_phone, created_at_ms
    FROM owner_mvp_sale_receipts ORDER BY sequence DESC LIMIT 200
  `).all();
  const target = String(cus.phone).replace(/\D/g, '');
  return (res?.results || [])
    .filter(r => target && String(r.customer_phone || '').replace(/\D/g, '') === target)
    .map(r => ({
      invoiceId: 'INV-' + String(r.sequence).padStart(6, '0'),
      date: new Date(r.created_at_ms).toISOString().slice(0, 10),
      customerName: r.customer_name || '',
      grandTotal: r.subtotal_paisa / 100,
    }));
}

export async function completeOwnerReturnBatch(scope, { token, ownerSubject, payload } = {}) {
  const items = Array.isArray(payload?.items) ? payload.items : [];
  if (typeof payload?.invoiceId !== 'string' || !INV_ID.test(payload.invoiceId) || items.length === 0) {
    return { status: 'invalid', message: 'Valid invoiceId and return items are required.' };
  }
  const totalPaisa = Math.round(items.reduce((sum, it) => {
    const qty = Number(it?.quantity ?? it?.returnQty ?? 0);
    const price = Number(it?.unitRefund ?? it?.unitPrice ?? it?.price ?? 0);
    return sum + (Number.isFinite(qty) && Number.isFinite(price) ? qty * price : 0);
  }, 0) * 100);
  if (!Number.isSafeInteger(totalPaisa) || totalPaisa <= 0) {
    return { status: 'invalid', message: 'Batch return total must be positive.' };
  }
  const refundMethod = ['Cash', 'Store Credit', 'Bank'].includes(payload.refundMethod) ? payload.refundMethod : 'Cash';
  const returnDate = typeof payload.date === 'string' && DATE_RE.test(payload.date) ? payload.date : new Date().toISOString().slice(0, 10);
  const reason = cleanText(payload.reason ?? '', 250);
  if (reason === null) return { status: 'invalid', message: 'Invalid reason.' };

  const auth = await authContext(scope, token);
  if (!auth) return { status: 'denied' };
  const now = Date.now();
  const batchId = 'SRB-' + String(now % 1_000_000).padStart(6, '0');
  const actorId = 'google:' + String(ownerSubject || 'owner');

  const [ins, gate] = await auth.db.batch([
    auth.db.prepare(`
      INSERT INTO owner_return_batches(batch_id, invoice_id, return_date, refund_method, total_paisa, items_json, reason_text, status, actor_id, created_at_ms)
      SELECT ?, ?, ?, ?, ?, ?, ?, 'Active', ?, ? WHERE ${AUTH}
      RETURNING batch_id
    `).bind(batchId, payload.invoiceId, returnDate, refundMethod, totalPaisa, JSON.stringify(items), reason, actorId, now, ...auth.bindings),
    auth.db.prepare(`SELECT ${AUTH} AS allowed`).bind(...auth.bindings),
  ]);
  if (!ins?.success || !gate?.success) throw new Error('Return batch unavailable');
  if (gate.results?.[0]?.allowed !== 1) return { status: 'denied' };
  return { status: 'created', batchId, totalAmount: totalPaisa / 100 };
}

export async function readOwnerReturnHistory(db) {
  const rows = [];
  if (await hasTable(db, 'owner_mvp_sale_return_receipts')) {
    const res = await db.prepare(`
      SELECT sequence, sale_sequence, product_id, quantity_micro, total_paisa, return_date, reason_text
      FROM owner_mvp_sale_return_receipts ORDER BY sequence DESC LIMIT 500
    `).all();
    for (const r of (res?.results || [])) {
      rows.push({
        returnId: 'RET-' + String(r.sequence).padStart(6, '0'),
        invoiceId: 'INV-' + String(r.sale_sequence).padStart(6, '0'),
        date: r.return_date,
        totalAmount: r.total_paisa / 100,
        reason: r.reason_text || '',
        kind: 'Single',
      });
    }
  }
  if (await hasTable(db, 'owner_return_batches')) {
    const res = await db.prepare(`
      SELECT batch_id, invoice_id, return_date, refund_method, total_paisa, reason_text
      FROM owner_return_batches WHERE status='Active' ORDER BY sequence DESC LIMIT 500
    `).all();
    for (const r of (res?.results || [])) {
      rows.push({
        returnId: r.batch_id,
        batchId: r.batch_id,
        invoiceId: r.invoice_id,
        date: r.return_date,
        refundMethod: r.refund_method,
        totalAmount: r.total_paisa / 100,
        reason: r.reason_text || '',
        kind: 'Batch',
      });
    }
  }
  return rows;
}

export async function readOwnerReturnDetail(db, returnId) {
  if (typeof returnId !== 'string' || !RET_ID.test(returnId)) throw new TypeError('Invalid Return ID');
  if (returnId.startsWith('SRB-')) return readOwnerReturnBatchDetail(db, returnId);
  const seq = Number(returnId.slice(4));
  if (!await hasTable(db, 'owner_mvp_sale_return_receipts')) return null;
  const r = await db.prepare(`
    SELECT sequence, sale_sequence, product_id, quantity_micro, unit_refund_paisa, total_paisa, return_date, reason_text, notes_text
    FROM owner_mvp_sale_return_receipts WHERE sequence=? LIMIT 1
  `).bind(seq).first();
  if (!r) return null;
  return {
    returnId,
    invoiceId: 'INV-' + String(r.sale_sequence).padStart(6, '0'),
    productId: r.product_id,
    quantity: r.quantity_micro / MICRO,
    unitRefund: r.unit_refund_paisa / 100,
    totalAmount: r.total_paisa / 100,
    date: r.return_date,
    reason: r.reason_text || '',
    notes: r.notes_text || '',
  };
}

export async function readOwnerReturnBatchDetail(db, batchId) {
  if (typeof batchId !== 'string' || !RET_ID.test(batchId)) throw new TypeError('Invalid Return Batch ID');
  if (!await hasTable(db, 'owner_return_batches')) return null;
  const r = await db.prepare(`
    SELECT batch_id, invoice_id, return_date, refund_method, total_paisa, items_json, reason_text, status
    FROM owner_return_batches WHERE batch_id=? LIMIT 1
  `).bind(batchId).first();
  if (!r) return null;
  return {
    batchId: r.batch_id,
    invoiceId: r.invoice_id,
    date: r.return_date,
    refundMethod: r.refund_method,
    totalAmount: r.total_paisa / 100,
    items: JSON.parse(r.items_json),
    reason: r.reason_text || '',
    status: r.status,
  };
}

export async function updateOwnerSalesReturn(scope, { token, ownerSubject, payload } = {}) {
  const returnId = payload?.returnId;
  if (typeof returnId !== 'string' || !RET_ID.test(returnId)) return { status: 'invalid', message: 'Valid returnId is required.' };
  const reason = cleanText(payload?.reason ?? 'Owner edit', 250);
  if (reason === null) return { status: 'invalid', message: 'Invalid reason.' };
  const auth = await authContext(scope, token);
  if (!auth) return { status: 'denied' };
  const now = Date.now();
  const logId = 'LOG-RET-' + String(now % 1_000_000).padStart(6, '0');
  const actorId = 'google:' + String(ownerSubject || 'owner');

  const [ins, gate] = await auth.db.batch([
    auth.db.prepare(`
      INSERT INTO owner_transaction_edit_log(log_id, entity_type, entity_id, action, reason_text, payload_json, actor_id, created_at_ms)
      SELECT ?, 'SalesReturn', ?, 'UPDATED', ?, ?, ?, ? WHERE ${AUTH}
      RETURNING log_id
    `).bind(logId, returnId, reason, JSON.stringify(payload), actorId, now, ...auth.bindings),
    auth.db.prepare(`SELECT ${AUTH} AS allowed`).bind(...auth.bindings),
  ]);
  if (!ins?.success || !gate?.success) throw new Error('Sales return update unavailable');
  if (gate.results?.[0]?.allowed !== 1) return { status: 'denied' };
  return { status: 'updated', returnId, logId };
}

export async function deleteOwnerSalesReturn(scope, { token, ownerSubject, returnId, reason = '' } = {}) {
  if (typeof returnId !== 'string' || !RET_ID.test(returnId)) return { status: 'invalid', message: 'Valid returnId is required.' };
  const cleanReason = cleanText(reason, 250);
  if (!cleanReason) return { status: 'invalid', message: 'Deletion reason is required.' };
  const auth = await authContext(scope, token);
  if (!auth) return { status: 'denied' };
  const now = Date.now();
  const logId = 'LOG-DEL-' + String(now % 1_000_000).padStart(6, '0');
  const actorId = 'google:' + String(ownerSubject || 'owner');

  const stmts = [];
  if (returnId.startsWith('SRB-')) {
    stmts.push(auth.db.prepare(`UPDATE owner_return_batches SET status='Deleted' WHERE batch_id=? AND status='Active' AND ${AUTH} RETURNING batch_id`).bind(returnId, ...auth.bindings));
  }
  stmts.push(auth.db.prepare(`
    INSERT INTO owner_transaction_edit_log(log_id, entity_type, entity_id, action, reason_text, payload_json, actor_id, created_at_ms)
    SELECT ?, 'SalesReturn', ?, 'DELETED', ?, '{}', ?, ? WHERE ${AUTH}
    RETURNING log_id
  `).bind(logId, returnId, cleanReason, actorId, now, ...auth.bindings));
  stmts.push(auth.db.prepare(`SELECT ${AUTH} AS allowed`).bind(...auth.bindings));

  const results = await auth.db.batch(stmts);
  if (results.some(r => r?.success !== true)) throw new Error('Sales return delete unavailable');
  if (results[results.length - 1]?.results?.[0]?.allowed !== 1) return { status: 'denied' };
  return { status: 'deleted', returnId, logId };
}
