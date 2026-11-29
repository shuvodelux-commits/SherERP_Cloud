/**
 * M03/M07 Owner Purchase Returns, Sales/Purchase Edits & Full Sales Returns D1 adapter.
 * Enforces SQL-time shop_identity + shop_owner_write_grant authority and exact paisa math.
 */
import { hashOpaqueSessionToken } from '../auth/session-token.js';
import { nextOwnerRecordId } from './m03-owner-record-id.js';

const PUR_ID = /^PUR-([0-9]{6,})$/;
const INV_ID = /^INV-([0-9]{6,})$/;
const RET_ID = /^(?:RET|SRB|PRT)-([A-Za-z0-9_-]{4,28})$/;
const CUS_ID = /^CUS-[0-9]{6,}$/;
const BANK_ID = /^BNK-[A-Za-z0-9_-]{4,28}$/;
const PRODUCT_ID = /^PRD-[0-9]{6,}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MONEY_RE = /^(?:0|[1-9]\d{0,11})(?:\.\d{1,2})?$/;
const QTY_RE = /^(?:0|[1-9]\d{0,8})(?:\.\d{1,6})?$/;
const MICRO = 1_000_000;
const ITEM_QTY_MICRO_SQL = `CAST(ROUND(CAST(COALESCE(json_extract(j.value, '$.quantity'), json_extract(j.value, '$.returnQty'), json_extract(j.value, '$.qty'), 0) AS REAL) * 1000000) AS INTEGER)`;
const IMMUTABLE_FINANCIAL_KEYS = Object.freeze([
  'items', 'amount', 'totalAmount', 'grandTotal', 'subtotal',
  'discount', 'discountAmount', 'paidAmount', 'dueAmount',
  'paymentMethod', 'method', 'refundMethod', 'unitPrice',
  'unitCost', 'unitRefund', 'quantity', 'qty',
  'bankAccountId', 'supplierId', 'customerId',
]);

function hasImmutableFinancialMutation(payload) {
  return IMMUTABLE_FINANCIAL_KEYS.some(k => payload[k] !== undefined);
}

function dhakaTodayIso(ms = Date.now()) {
  return new Date(ms + 21_600_000).toISOString().slice(0, 10);
}

function parseNonNegPaisa(value) {
  const s = String(value ?? '').trim();
  if (!MONEY_RE.test(s)) return null;
  const [w, f = ''] = s.split('.');
  const p = Number(w) * 100 + Number(f.padEnd(2, '0'));
  return Number.isSafeInteger(p) && p >= 0 ? p : null;
}

function parseMicroQty(value) {
  const s = String(value ?? '').trim();
  if (!QTY_RE.test(s)) return null;
  const [w, f = ''] = s.split('.');
  const micro = Number(w) * MICRO + Number(f.padEnd(6, '0'));
  return Number.isSafeInteger(micro) && micro > 0 ? micro : null;
}

function parseReturnItems(items, priceKeys) {
  if (!Array.isArray(items) || items.length === 0 || items.length > 50) return null;
  const seen = new Set();
  const normalized = [];
  let totalPaisa = 0;
  for (const it of items) {
    if (!it || typeof it !== 'object' || Array.isArray(it)) return null;
    const productId = typeof it.productId === 'string' ? it.productId.trim() : '';
    if (!PRODUCT_ID.test(productId) || seen.has(productId)) return null;
    seen.add(productId);
    const qtyMicro = parseMicroQty(it.quantity ?? it.returnQty ?? it.qty);
    let rawUnit;
    for (const k of priceKeys) {
      if (it[k] !== undefined && it[k] !== null && it[k] !== '') { rawUnit = it[k]; break; }
    }
    const unitPaisa = parseNonNegPaisa(rawUnit);
    if (qtyMicro === null || unitPaisa === null) return null;
    const linePaisa = Number((BigInt(qtyMicro) * BigInt(unitPaisa) + 500_000n) / 1_000_000n);
    if (!Number.isSafeInteger(linePaisa) || linePaisa < 0) return null;
    totalPaisa += linePaisa;
    normalized.push({
      productId,
      qtyMicro,
      quantity: qtyMicro / MICRO,
      unitPrice: unitPaisa / 100,
      lineTotal: linePaisa / 100,
    });
  }
  if (!Number.isSafeInteger(totalPaisa) || totalPaisa <= 0 || totalPaisa > 1_000_000_000_000) return null;
  return { items: normalized, totalPaisa };
}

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
  if (hasImmutableFinancialMutation(payload)) {
    const [gate] = await auth.db.batch([auth.db.prepare(`SELECT ${AUTH} AS allowed`).bind(...auth.bindings)]);
    if (gate?.results?.[0]?.allowed !== 1) return { status: 'denied' };
    return {
      status: 'conflict',
      message: 'Immutable MVP purchase receipts cannot have financial or item fields edited directly; use purchase returns or offsetting entries.',
    };
  }
  const seq = Number(m[1]);
  const now = Date.now();
  const logId = nextOwnerRecordId('LOG-PUR-', now);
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
  const parsed = parseReturnItems(payload?.items, ['unitCost', 'unitPrice', 'price']);
  if (!m || !parsed) return { status: 'invalid', message: 'Valid purchaseId and unique priced return items are required.' };
  const totalPaisa = parsed.totalPaisa;
  const rawMethod = payload?.refundMethod;
  const refundMethod = rawMethod === 'Cash'
    ? 'Cash'
    : (rawMethod === 'Bank' || rawMethod === 'Mobile Banking' ? 'Bank' : 'Supplier Credit');
  const bankAccountId = refundMethod === 'Bank' ? cleanText(payload?.bankAccountId ?? '', 40) : '';
  const returnDate = typeof payload.date === 'string' && DATE_RE.test(payload.date) ? payload.date : dhakaTodayIso();
  const reason = cleanText(payload.reason ?? '', 250);
  const notes = cleanText(payload.notes ?? '', 250);
  if (reason === null || notes === null || bankAccountId === null) {
    return { status: 'invalid', message: 'Invalid reason, notes, or bankAccountId.' };
  }
  if (refundMethod === 'Bank' && !BANK_ID.test(bankAccountId)) {
    return { status: 'invalid', message: 'Valid active bank account is required for Bank purchase return.' };
  }

  const auth = await authContext(scope, token);
  if (!auth) return { status: 'denied' };
  const hasCashBook = refundMethod === 'Cash' ? await hasTable(auth.db, 'owner_cash_book') : false;
  if (refundMethod === 'Cash' && !hasCashBook) {
    return { status: 'conflict', message: 'Cash Book table is required for Cash purchase return.' };
  }
  const seq = Number(m[1]);
  const now = Date.now();
  const returnId = nextOwnerRecordId('PRT-', now);
  const actorId = 'google:' + String(ownerSubject || 'owner');
  const itemsJson = JSON.stringify(parsed.items.map(({ productId, quantity, unitPrice, lineTotal }) => ({
    productId, quantity, unitCost: unitPrice, lineTotal,
  })));

  const priorPurPaisaSql = `COALESCE((SELECT SUM(pr.total_paisa) FROM owner_purchase_returns pr WHERE pr.purchase_sequence=r.sequence AND pr.status='Active'), 0)`;
  const priorPurQtySql = `COALESCE((
    SELECT SUM(${ITEM_QTY_MICRO_SQL})
    FROM owner_purchase_returns pr, json_each(pr.items_json) j
    WHERE pr.purchase_sequence=r.sequence AND pr.status='Active'
      AND json_type(pr.items_json)='array' AND json_type(j.value)='object'
      AND json_extract(j.value, '$.productId')=pl.product_id
  ), 0)`;

  const extraConds = [`(r.subtotal_paisa - ${priorPurPaisaSql}) >= ?`];
  const extraBinds = [totalPaisa];
  for (const it of parsed.items) {
    extraConds.push(
      `EXISTS(SELECT 1 FROM owner_mvp_purchase_lines pl WHERE pl.purchase_sequence=r.sequence AND pl.product_id=? AND (pl.quantity_micro - ${priorPurQtySql}) >= ?)`,
      `EXISTS(SELECT 1 FROM owner_mvp_product_stock s WHERE s.product_id=? AND s.quantity_micro >= ?)`
    );
    extraBinds.push(it.productId, it.qtyMicro, it.productId, it.qtyMicro);
  }
  if (refundMethod === 'Supplier Credit') {
    extraConds.push(`EXISTS(SELECT 1 FROM owner_supplier_master sm WHERE sm.supplier_id=r.supplier_id AND sm.current_due_paisa >= ?)`);
    extraBinds.push(totalPaisa);
  } else if (refundMethod === 'Cash') {
    extraConds.push(`EXISTS(SELECT 1 FROM owner_mvp_cash_sessions WHERE status='Open')`);
  } else {
    extraConds.push(`EXISTS(SELECT 1 FROM owner_bank_accounts WHERE account_id=? AND status='Active')`);
    extraBinds.push(bankAccountId);
  }

  const stmts = [
    auth.db.prepare(`
      INSERT INTO owner_purchase_returns(
        return_id, purchase_sequence, supplier_id, return_date, refund_method,
        total_paisa, items_json, reason_text, notes_text, status, actor_id, created_at_ms
      )
      SELECT ?, r.sequence, r.supplier_id, ?, ?, ?, ?, ?, ?, 'Active', ?, ?
      FROM owner_mvp_purchase_receipts r
      WHERE r.sequence=? AND ${extraConds.join(' AND ')} AND ${AUTH}
      RETURNING return_id
    `).bind(returnId, returnDate, refundMethod, totalPaisa, itemsJson, reason, notes, actorId, now, seq, ...extraBinds, ...auth.bindings),
  ];

  for (const it of parsed.items) {
    stmts.push(
      auth.db.prepare(`
        UPDATE owner_mvp_product_stock
        SET quantity_micro = quantity_micro - ?
        WHERE product_id=? AND quantity_micro >= ?
          AND ${AUTH} AND EXISTS(SELECT 1 FROM owner_purchase_returns WHERE return_id=?)
      `).bind(it.qtyMicro, it.productId, it.qtyMicro, ...auth.bindings, returnId)
    );
  }

  if (refundMethod === 'Supplier Credit') {
    stmts.push(
      auth.db.prepare(`
        UPDATE owner_supplier_master
        SET current_due_paisa = current_due_paisa - ?
        WHERE supplier_id=(SELECT supplier_id FROM owner_purchase_returns WHERE return_id=?)
          AND current_due_paisa >= ? AND ${AUTH}
      `).bind(totalPaisa, returnId, totalPaisa, ...auth.bindings)
    );
  } else if (refundMethod === 'Cash') {
    const cashEntryId = nextOwnerRecordId('CSH-', now);
    stmts.push(
      auth.db.prepare(`
        INSERT INTO owner_cash_book(
          entry_id, operation_id, cash_sequence, entry_date, source_module, source_id,
          debit_paisa, credit_paisa, description_text, notes_text, actor_id, created_at_ms
        )
        SELECT ?, NULL, s.sequence, ?, 'Purchase Return', ?, 0, ?, ?, ?, ?, ?
        FROM owner_mvp_cash_sessions s
        WHERE s.status='Open' AND ${AUTH}
          AND EXISTS(SELECT 1 FROM owner_purchase_returns WHERE return_id=?)
        ORDER BY s.sequence DESC LIMIT 1
      `).bind(cashEntryId, returnDate, returnId, totalPaisa, 'Purchase return ' + payload.purchaseId, notes, actorId, now, ...auth.bindings, returnId)
    );
  } else {
    const bankEntryId = nextOwnerRecordId('BKE-', now);
    stmts.push(
      auth.db.prepare(`
        INSERT INTO owner_bank_book(
          entry_id, bank_account_id, entry_date, entry_type, debit_paisa, credit_paisa,
          reference_text, description_text, notes_text, actor_id, created_at_ms
        )
        SELECT ?, ?, ?, 'Purchase Return', 0, ?, ?, ?, ?, ?, ?
        WHERE ${AUTH} AND EXISTS(SELECT 1 FROM owner_purchase_returns WHERE return_id=?)
      `).bind(bankEntryId, bankAccountId, returnDate, totalPaisa, returnId, 'Purchase return ' + payload.purchaseId, notes, actorId, now, ...auth.bindings, returnId),
      auth.db.prepare(`
        UPDATE owner_bank_accounts
        SET current_balance_paisa = current_balance_paisa + ?
        WHERE account_id=? AND status='Active' AND ${AUTH}
          AND EXISTS(SELECT 1 FROM owner_bank_book WHERE entry_id=?)
      `).bind(totalPaisa, bankAccountId, ...auth.bindings, bankEntryId)
    );
  }

  stmts.push(
    auth.db.prepare(`
      SELECT ${AUTH} AS allowed,
        EXISTS(SELECT 1 FROM owner_mvp_purchase_receipts WHERE sequence=?) AS purchase_ok,
        EXISTS(SELECT 1 FROM owner_mvp_cash_sessions WHERE status='Open') AS session_ok,
        EXISTS(SELECT 1 FROM owner_bank_accounts WHERE account_id=? AND status='Active') AS bank_ok
    `).bind(...auth.bindings, seq, bankAccountId)
  );

  let results;
  try {
    results = await auth.db.batch(stmts);
  } catch (err) {
    if (/OWNER_CASH_SESSION_REQUIRED/.test(String(err?.message || ''))) {
      return { status: 'session-required', message: 'Start Day before recording a Cash purchase return.' };
    }
    throw err;
  }
  if (results.some(r => r?.success !== true)) throw new Error('Purchase return unavailable');
  const gateRow = results[results.length - 1]?.results?.[0];
  if (gateRow?.allowed !== 1) return { status: 'denied' };
  if (!results[0]?.results?.length) {
    if (gateRow.purchase_ok === 0) return { status: 'not-found' };
    if (refundMethod === 'Cash' && gateRow.session_ok === 0) {
      return { status: 'session-required', message: 'Start Day before recording a Cash purchase return.' };
    }
    if (refundMethod === 'Bank' && gateRow.bank_ok === 0) {
      return { status: 'conflict', message: 'Selected bank account is inactive or missing.' };
    }
    return { status: 'conflict', message: 'Insufficient stock or supplier due for purchase return.' };
  }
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
  if (hasImmutableFinancialMutation(payload)) {
    const [gate] = await auth.db.batch([auth.db.prepare(`SELECT ${AUTH} AS allowed`).bind(...auth.bindings)]);
    if (gate?.results?.[0]?.allowed !== 1) return { status: 'denied' };
    return {
      status: 'conflict',
      message: 'Immutable MVP sale receipts cannot have financial or item fields edited directly; use sales returns or offsetting entries.',
    };
  }
  const seq = Number(m[1]);
  const now = Date.now();
  const logId = nextOwnerRecordId('LOG-INV-', now);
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
  const m = typeof payload?.invoiceId === 'string' ? payload.invoiceId.match(INV_ID) : null;
  const parsed = parseReturnItems(payload?.items, ['unitRefund', 'unitPrice', 'price']);
  if (!m || !parsed) {
    return { status: 'invalid', message: 'Valid invoiceId and unique priced return items are required.' };
  }
  const totalPaisa = parsed.totalPaisa;
  const rawMethod = payload?.refundMethod;
  const refundMethod = rawMethod === 'Store Credit'
    ? 'Store Credit'
    : (rawMethod === 'Bank' || rawMethod === 'Mobile Banking' ? 'Bank' : 'Cash');
  const bankAccountId = refundMethod === 'Bank' ? cleanText(payload?.bankAccountId ?? '', 40) : '';
  const customerId = typeof payload?.customerId === 'string' && CUS_ID.test(payload.customerId) ? payload.customerId : '';
  const returnDate = typeof payload.date === 'string' && DATE_RE.test(payload.date) ? payload.date : dhakaTodayIso();
  const reason = cleanText(payload.reason ?? '', 250);
  if (reason === null || bankAccountId === null) return { status: 'invalid', message: 'Invalid reason or bankAccountId.' };
  if (refundMethod === 'Bank' && !BANK_ID.test(bankAccountId)) {
    return { status: 'invalid', message: 'Valid active bank account is required for Bank return.' };
  }
  if (refundMethod === 'Store Credit' && !customerId) {
    return { status: 'invalid', message: 'Valid active customerId is required for Store Credit return.' };
  }

  const auth = await authContext(scope, token);
  if (!auth) return { status: 'denied' };
  const hasCashBook = refundMethod === 'Cash' ? await hasTable(auth.db, 'owner_cash_book') : false;
  if (refundMethod === 'Cash' && !hasCashBook) {
    return { status: 'conflict', message: 'Cash Book table is required for Cash sales return.' };
  }
  const hasCustomerLedger = refundMethod === 'Store Credit' ? await hasTable(auth.db, 'owner_customer_ledger') : false;
  if (refundMethod === 'Store Credit' && !hasCustomerLedger) {
    return { status: 'conflict', message: 'Customer Ledger table is required for Store Credit return.' };
  }
  const seq = Number(m[1]);
  const now = Date.now();
  const batchId = nextOwnerRecordId('SRB-', now);
  const actorId = 'google:' + String(ownerSubject || 'owner');
  const itemsJson = JSON.stringify(parsed.items.map(({ productId, quantity, unitPrice, lineTotal }) => ({
    productId, quantity, unitRefund: unitPrice, lineTotal,
  })));

  const hasSingleReturns = await hasTable(auth.db, 'owner_mvp_sale_return_receipts');
  const priorSingleSql = hasSingleReturns
    ? `COALESCE((SELECT SUM(sr.total_paisa) FROM owner_mvp_sale_return_receipts sr WHERE sr.sale_sequence=r.sequence), 0)`
    : `0`;
  const priorBatchSql = `COALESCE((SELECT SUM(rb.total_paisa) FROM owner_return_batches rb WHERE rb.invoice_id=? AND rb.status='Active'), 0)`;
  const priorSingleQtySql = hasSingleReturns
    ? `COALESCE((SELECT SUM(sr.quantity_micro) FROM owner_mvp_sale_return_receipts sr WHERE sr.sale_sequence=r.sequence AND sr.product_id=r.product_id), 0)`
    : `0`;
  const priorBatchQtySql = `COALESCE((
    SELECT SUM(${ITEM_QTY_MICRO_SQL})
    FROM owner_return_batches rb, json_each(rb.items_json) j
    WHERE rb.invoice_id=? AND rb.status='Active'
      AND json_type(rb.items_json)='array' AND json_type(j.value)='object'
      AND json_extract(j.value, '$.productId')=r.product_id
  ), 0)`;

  const extraConds = [`(r.subtotal_paisa - (${priorSingleSql} + ${priorBatchSql})) >= ?`];
  const extraBinds = [payload.invoiceId, totalPaisa];
  for (const it of parsed.items) {
    extraConds.push(
      `r.product_id = ? AND (r.quantity_micro - (${priorSingleQtySql} + ${priorBatchQtySql})) >= ?`,
      `EXISTS(SELECT 1 FROM products p WHERE p.product_id=? AND p.is_deleted=0)`
    );
    extraBinds.push(it.productId, payload.invoiceId, it.qtyMicro, it.productId);
  }
  if (refundMethod === 'Cash') {
    extraConds.push(`EXISTS(SELECT 1 FROM owner_mvp_cash_sessions WHERE status='Open')`);
  } else if (refundMethod === 'Bank') {
    extraConds.push(`EXISTS(SELECT 1 FROM owner_bank_accounts WHERE account_id=? AND status='Active')`);
    extraBinds.push(bankAccountId);
  } else {
    extraConds.push(`EXISTS(SELECT 1 FROM owner_customer_master WHERE customer_id=? AND status='Active')`);
    extraBinds.push(customerId);
  }

  const stmts = [
    auth.db.prepare(`
      INSERT INTO owner_return_batches(batch_id, invoice_id, return_date, refund_method, total_paisa, items_json, reason_text, status, actor_id, created_at_ms)
      SELECT ?, ?, ?, ?, ?, ?, ?, 'Active', ?, ?
      FROM owner_mvp_sale_receipts r
      WHERE r.sequence=? AND ${extraConds.join(' AND ')} AND ${AUTH}
      RETURNING batch_id
    `).bind(batchId, payload.invoiceId, returnDate, refundMethod, totalPaisa, itemsJson, reason, actorId, now, seq, ...extraBinds, ...auth.bindings),
  ];

  for (const it of parsed.items) {
    stmts.push(
      auth.db.prepare(`
        INSERT INTO owner_mvp_product_stock(product_id, quantity_micro)
        SELECT ?, ?
        WHERE ${AUTH} AND EXISTS(SELECT 1 FROM owner_return_batches WHERE batch_id=?)
        ON CONFLICT(product_id) DO UPDATE
          SET quantity_micro = owner_mvp_product_stock.quantity_micro + excluded.quantity_micro
      `).bind(it.productId, it.qtyMicro, ...auth.bindings, batchId)
    );
  }

  if (refundMethod === 'Cash') {
    const cashEntryId = nextOwnerRecordId('CSH-', now);
    stmts.push(
      auth.db.prepare(`
        INSERT INTO owner_cash_book(
          entry_id, operation_id, cash_sequence, entry_date, source_module, source_id,
          debit_paisa, credit_paisa, description_text, notes_text, actor_id, created_at_ms
        )
        SELECT ?, NULL, s.sequence, ?, 'Sales Return Batch', ?, ?, 0, ?, ?, ?, ?
        FROM owner_mvp_cash_sessions s
        WHERE s.status='Open' AND ${AUTH}
          AND EXISTS(SELECT 1 FROM owner_return_batches WHERE batch_id=?)
        ORDER BY s.sequence DESC LIMIT 1
      `).bind(cashEntryId, returnDate, batchId, totalPaisa, 'Sales return ' + payload.invoiceId, reason, actorId, now, ...auth.bindings, batchId)
    );
  } else if (refundMethod === 'Bank') {
    const bankEntryId = nextOwnerRecordId('BKE-', now);
    stmts.push(
      auth.db.prepare(`
        INSERT INTO owner_bank_book(
          entry_id, bank_account_id, entry_date, entry_type, debit_paisa, credit_paisa,
          reference_text, description_text, notes_text, actor_id, created_at_ms
        )
        SELECT ?, ?, ?, 'Sales Return Batch', ?, 0, ?, ?, ?, ?, ?
        WHERE ${AUTH} AND EXISTS(SELECT 1 FROM owner_return_batches WHERE batch_id=?)
      `).bind(bankEntryId, bankAccountId, returnDate, totalPaisa, batchId, 'Sales return ' + payload.invoiceId, reason, actorId, now, ...auth.bindings, batchId),
      auth.db.prepare(`
        UPDATE owner_bank_accounts
        SET current_balance_paisa = current_balance_paisa - ?
        WHERE account_id=? AND status='Active' AND ${AUTH}
          AND EXISTS(SELECT 1 FROM owner_bank_book WHERE entry_id=?)
      `).bind(totalPaisa, bankAccountId, ...auth.bindings, bankEntryId)
    );
  } else {
    const cusEntryId = nextOwnerRecordId('CRT-', now);
    const scNotes = reason ? `[${batchId}] ${reason}` : `[${batchId}]`;
    stmts.push(
      auth.db.prepare(`
        INSERT INTO owner_customer_ledger(
          entry_id, customer_id, entry_date, entry_type, debit_paisa, credit_paisa,
          discount_paisa, payment_method, bank_account_id, invoice_id, notes_text,
          status, actor_id, created_at_ms
        )
        SELECT ?, ?, ?, 'Return', 0, ?, 0, 'Store Credit', '', ?, ?, 'Active', ?, ?
        WHERE ${AUTH} AND EXISTS(SELECT 1 FROM owner_return_batches WHERE batch_id=?)
      `).bind(cusEntryId, customerId, returnDate, totalPaisa, payload.invoiceId, scNotes, actorId, now, ...auth.bindings, batchId)
    );
  }

  stmts.push(
    auth.db.prepare(`
      SELECT ${AUTH} AS allowed,
        EXISTS(SELECT 1 FROM owner_mvp_sale_receipts WHERE sequence=?) AS sale_ok,
        EXISTS(SELECT 1 FROM owner_mvp_cash_sessions WHERE status='Open') AS session_ok,
        EXISTS(SELECT 1 FROM owner_bank_accounts WHERE account_id=? AND status='Active') AS bank_ok
    `).bind(...auth.bindings, seq, bankAccountId)
  );

  let results;
  try {
    results = await auth.db.batch(stmts);
  } catch (err) {
    const msg = String(err?.message || '');
    if (/OWNER_CASH_INSUFFICIENT_DRAWER/.test(msg)) {
      return { status: 'insufficient-drawer', message: 'Insufficient cash in active Cash Session drawer for return refund.' };
    }
    if (/OWNER_CASH_SESSION_REQUIRED/.test(msg)) {
      return { status: 'session-required', message: 'Start Day before processing a Cash sales return.' };
    }
    throw err;
  }
  if (results.some(r => r?.success !== true)) throw new Error('Return batch unavailable');
  const gateRow = results[results.length - 1]?.results?.[0];
  if (gateRow?.allowed !== 1) return { status: 'denied' };
  if (!results[0]?.results?.length) {
    if (gateRow.sale_ok === 0) return { status: 'not-found' };
    if (refundMethod === 'Cash' && gateRow.session_ok === 0) {
      return { status: 'session-required', message: 'Start Day before processing a Cash sales return.' };
    }
    if (refundMethod === 'Bank' && gateRow.bank_ok === 0) {
      return { status: 'conflict', message: 'Selected bank account is inactive or missing.' };
    }
    return { status: 'conflict', message: 'Return exceeds net collected invoice amount or references invalid product.' };
  }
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
  if (hasImmutableFinancialMutation(payload)) {
    const [gate] = await auth.db.batch([auth.db.prepare(`SELECT ${AUTH} AS allowed`).bind(...auth.bindings)]);
    if (gate?.results?.[0]?.allowed !== 1) return { status: 'denied' };
    return {
      status: 'conflict',
      message: 'Sales return financial and item fields cannot be edited directly; delete and re-record the return batch.',
    };
  }
  const now = Date.now();
  const logId = nextOwnerRecordId('LOG-RET-', now);
  const actorId = 'google:' + String(ownerSubject || 'owner');

  const stmts = [];
  if (returnId.startsWith('SRB-')) {
    stmts.push(
      auth.db.prepare(`
        INSERT INTO owner_transaction_edit_log(log_id, entity_type, entity_id, action, reason_text, payload_json, actor_id, created_at_ms)
        SELECT ?, 'SalesReturn', ?, 'UPDATED', ?, ?, ?, ?
        WHERE ${AUTH}
          AND EXISTS(SELECT 1 FROM owner_return_batches WHERE batch_id=? AND status='Active')
        RETURNING log_id
      `).bind(logId, returnId, reason, JSON.stringify(payload), actorId, now, ...auth.bindings, returnId),
      auth.db.prepare(`
        UPDATE owner_return_batches SET reason_text=?
        WHERE batch_id=? AND status='Active' AND ${AUTH}
          AND EXISTS(SELECT 1 FROM owner_transaction_edit_log WHERE log_id=?)
      `).bind(reason, returnId, ...auth.bindings, logId)
    );
  } else {
    const rm = returnId.match(/^RET-([0-9]{6,})$/);
    if (!rm) {
      const [gate] = await auth.db.batch([auth.db.prepare(`SELECT ${AUTH} AS allowed`).bind(...auth.bindings)]);
      return gate?.results?.[0]?.allowed === 1 ? { status: 'not-found' } : { status: 'denied' };
    }
    const seq = Number(rm[1]);
    stmts.push(
      auth.db.prepare(`
        INSERT INTO owner_transaction_edit_log(log_id, entity_type, entity_id, action, reason_text, payload_json, actor_id, created_at_ms)
        SELECT ?, 'SalesReturn', ?, 'UPDATED', ?, ?, ?, ?
        WHERE ${AUTH}
          AND EXISTS(SELECT 1 FROM owner_mvp_sale_return_receipts WHERE sequence=?)
        RETURNING log_id
      `).bind(logId, returnId, reason, JSON.stringify(payload), actorId, now, ...auth.bindings, seq)
    );
  }
  stmts.push(auth.db.prepare(`SELECT ${AUTH} AS allowed`).bind(...auth.bindings));

  const results = await auth.db.batch(stmts);
  if (results.some(r => r?.success !== true)) throw new Error('Sales return update unavailable');
  const gate = results[results.length - 1];
  if (gate.results?.[0]?.allowed !== 1) return { status: 'denied' };
  if (!results[0]?.results?.length) return { status: 'not-found' };
  return { status: 'updated', returnId, logId };
}

export async function deleteOwnerSalesReturn(scope, { token, ownerSubject, returnId, reason = '' } = {}) {
  if (typeof returnId !== 'string' || !RET_ID.test(returnId)) return { status: 'invalid', message: 'Valid returnId is required.' };
  const cleanReason = cleanText(reason, 250);
  if (!cleanReason) return { status: 'invalid', message: 'Deletion reason is required.' };
  const auth = await authContext(scope, token);
  if (!auth) return { status: 'denied' };
  const now = Date.now();
  const logId = nextOwnerRecordId('LOG-DEL-', now);
  const actorId = 'google:' + String(ownerSubject || 'owner');
  const today = dhakaTodayIso(now);

  if (!returnId.startsWith('SRB-')) {
    const allowedRow = await auth.db.prepare(`SELECT ${AUTH} AS allowed`).bind(...auth.bindings).first();
    if (allowedRow?.allowed !== 1) return { status: 'denied' };
    return { status: 'conflict', message: 'Immutable MVP sales return receipts cannot be deleted.' };
  }

  const batch = await auth.db.prepare(`
    SELECT batch_id, invoice_id, return_date, refund_method, total_paisa, items_json, status, created_at_ms
    FROM owner_return_batches WHERE batch_id=? LIMIT 1
  `).bind(returnId).first();
  if (!batch) {
    const allowedRow = await auth.db.prepare(`SELECT ${AUTH} AS allowed`).bind(...auth.bindings).first();
    if (allowedRow?.allowed !== 1) return { status: 'denied' };
    return { status: 'not-found' };
  }
  if (batch.status !== 'Active') {
    const allowedRow = await auth.db.prepare(`SELECT ${AUTH} AS allowed`).bind(...auth.bindings).first();
    if (allowedRow?.allowed !== 1) return { status: 'denied' };
    return { status: 'conflict', message: 'Sales return batch was already deleted.' };
  }

  const parsedItems = [];
  let itemsValid = true;
  try {
    const raw = JSON.parse(batch.items_json || '[]');
    if (!Array.isArray(raw) || raw.length === 0) {
      itemsValid = false;
    } else {
      for (const it of raw) {
        const productId = typeof it?.productId === 'string' ? it.productId.trim() : '';
        const qtyMicro = parseMicroQty(it?.quantity ?? it?.returnQty ?? it?.qty);
        if (!PRODUCT_ID.test(productId) || qtyMicro === null) {
          itemsValid = false;
          break;
        }
        parsedItems.push({ productId, qtyMicro });
      }
    }
  } catch { itemsValid = false; }
  if (!itemsValid) {
    const allowedRow = await auth.db.prepare(`SELECT ${AUTH} AS allowed`).bind(...auth.bindings).first();
    if (allowedRow?.allowed !== 1) return { status: 'denied' };
    return { status: 'conflict', message: 'Corrupt or empty return batch items; stock reversal aborted.' };
  }

  const totalPaisa = Number(batch.total_paisa || 0);
  const isCash = batch.refund_method === 'Cash';
  const isBank = batch.refund_method === 'Bank';
  const isStoreCredit = batch.refund_method === 'Store Credit';
  const hasCashBook = isCash ? await hasTable(auth.db, 'owner_cash_book') : false;
  if (isCash && totalPaisa > 0 && !hasCashBook) {
    const allowedRow = await auth.db.prepare(`SELECT ${AUTH} AS allowed`).bind(...auth.bindings).first();
    if (allowedRow?.allowed !== 1) return { status: 'denied' };
    return { status: 'conflict', message: 'Cash Book table is required to reverse a Cash sales return.' };
  }
  const hasCustomerLedger = isStoreCredit ? await hasTable(auth.db, 'owner_customer_ledger') : false;
  if (isStoreCredit && totalPaisa > 0 && !hasCustomerLedger) {
    const allowedRow = await auth.db.prepare(`SELECT ${AUTH} AS allowed`).bind(...auth.bindings).first();
    if (allowedRow?.allowed !== 1) return { status: 'denied' };
    return { status: 'conflict', message: 'Customer Ledger table is required to reverse a Store Credit return.' };
  }
  const origBank = isBank && await hasTable(auth.db, 'owner_bank_book')
    ? await auth.db.prepare(`
        SELECT entry_id, bank_account_id FROM owner_bank_book
        WHERE reference_text=? AND entry_type='Sales Return Batch' AND is_reversed=0 LIMIT 1
      `).bind(returnId).first()
    : null;

  const updConds = [`batch_id=?`, `status='Active'`];
  const updBinds = [returnId];
  for (const it of parsedItems) {
    updConds.push(`EXISTS(SELECT 1 FROM owner_mvp_product_stock s WHERE s.product_id=? AND s.quantity_micro >= ?)`);
    updBinds.push(it.productId, it.qtyMicro);
  }
  if (isCash) {
    updConds.push(`EXISTS(SELECT 1 FROM owner_mvp_cash_sessions WHERE status='Open')`);
  }
  updConds.push(AUTH);
  updBinds.push(...auth.bindings);

  const stmts = [
    auth.db.prepare(`
      UPDATE owner_return_batches SET status='Deleted'
      WHERE ${updConds.join(' AND ')}
      RETURNING batch_id
    `).bind(...updBinds),
    auth.db.prepare(`
      INSERT INTO owner_transaction_edit_log(log_id, entity_type, entity_id, action, reason_text, payload_json, actor_id, created_at_ms)
      SELECT ?, 'SalesReturn', ?, 'DELETED', ?, '{}', ?, ?
      WHERE ${AUTH}
        AND EXISTS(SELECT 1 FROM owner_return_batches WHERE batch_id=? AND status='Deleted')
        AND NOT EXISTS(SELECT 1 FROM owner_transaction_edit_log WHERE entity_type='SalesReturn' AND entity_id=? AND action='DELETED')
      RETURNING log_id
    `).bind(logId, returnId, cleanReason, actorId, now, ...auth.bindings, returnId, returnId),
  ];

  const logGuard = `EXISTS(SELECT 1 FROM owner_transaction_edit_log WHERE log_id=?)`;
  for (const it of parsedItems) {
    stmts.push(
      auth.db.prepare(`
        UPDATE owner_mvp_product_stock
        SET quantity_micro = quantity_micro - ?
        WHERE product_id=? AND quantity_micro >= ? AND ${AUTH} AND ${logGuard}
      `).bind(it.qtyMicro, it.productId, it.qtyMicro, ...auth.bindings, logId)
    );
  }

  if (isCash && totalPaisa > 0) {
    const cashEntryId = nextOwnerRecordId('CSH-', now);
    stmts.push(
      auth.db.prepare(`
        INSERT INTO owner_cash_book(
          entry_id, operation_id, cash_sequence, entry_date, source_module, source_id,
          debit_paisa, credit_paisa, description_text, notes_text, actor_id, created_at_ms
        )
        SELECT ?, NULL, s.sequence, ?, 'Return Reversal', ?, 0, ?, ?, ?, ?, ?
        FROM owner_mvp_cash_sessions s
        WHERE s.status='Open' AND ${AUTH} AND ${logGuard}
        ORDER BY s.sequence DESC LIMIT 1
      `).bind(cashEntryId, today, returnId, totalPaisa, 'Sales return delete ' + returnId, cleanReason, actorId, now, ...auth.bindings, logId)
    );
  } else if (origBank && totalPaisa > 0) {
    const revId = nextOwnerRecordId('BKE-REV-', now);
    stmts.push(
      auth.db.prepare(`
        UPDATE owner_bank_book SET is_reversed=1
        WHERE entry_id=? AND is_reversed=0 AND ${AUTH} AND ${logGuard}
      `).bind(origBank.entry_id, ...auth.bindings, logId),
      auth.db.prepare(`
        INSERT INTO owner_bank_book(
          entry_id, bank_account_id, entry_date, entry_type, debit_paisa, credit_paisa,
          reference_text, description_text, notes_text, reversal_of, actor_id, created_at_ms
        )
        SELECT ?, ?, ?, 'Return Reversal', 0, ?, ?, ?, ?, ?, ?, ?
        WHERE ${AUTH} AND ${logGuard}
      `).bind(revId, origBank.bank_account_id, today, totalPaisa, returnId, 'Sales return delete ' + returnId, cleanReason, origBank.entry_id, actorId, now, ...auth.bindings, logId),
      auth.db.prepare(`
        UPDATE owner_bank_accounts
        SET current_balance_paisa = current_balance_paisa + ?
        WHERE account_id=? AND ${AUTH} AND EXISTS(SELECT 1 FROM owner_bank_book WHERE entry_id=?)
      `).bind(totalPaisa, origBank.bank_account_id, ...auth.bindings, revId)
    );
  } else if (isStoreCredit && totalPaisa > 0) {
    stmts.push(
      auth.db.prepare(`
        UPDATE owner_customer_ledger
        SET status='Cancelled'
        WHERE entry_id = (
          SELECT entry_id FROM owner_customer_ledger
          WHERE entry_type='Return' AND payment_method='Store Credit'
            AND invoice_id=? AND credit_paisa=? AND status='Active'
            AND (notes_text LIKE ? OR created_at_ms=?)
          ORDER BY sequence ASC LIMIT 1
        ) AND status='Active' AND ${AUTH} AND ${logGuard}
      `).bind(batch.invoice_id, totalPaisa, `[${returnId}]%`, batch.created_at_ms, ...auth.bindings, logId)
    );
  }

  if (await hasTable(auth.db, 'owner_delete_log')) {
    const delId = nextOwnerRecordId('DEL-', now);
    stmts.push(
      auth.db.prepare(`
        INSERT INTO owner_delete_log(
          delete_id, module_key, record_id, record_date, amount_paisa, display_name,
          reason_text, snapshot_json, actor_id, created_at_ms
        )
        SELECT ?, 'sales_return', ?, ?, ?, ?, ?, ?, ?, ?
        WHERE ${AUTH} AND ${logGuard}
      `).bind(delId, returnId, batch.return_date || today, totalPaisa, batch.invoice_id || returnId, cleanReason, JSON.stringify(batch), actorId, now, ...auth.bindings, logId)
    );
  }

  stmts.push(
    auth.db.prepare(`
      SELECT ${AUTH} AS allowed,
        EXISTS(SELECT 1 FROM owner_mvp_cash_sessions WHERE status='Open') AS session_ok
    `).bind(...auth.bindings)
  );

  const results = await auth.db.batch(stmts);
  if (results.some(r => r?.success !== true)) throw new Error('Sales return delete unavailable');
  const gateRow = results[results.length - 1]?.results?.[0];
  if (gateRow?.allowed !== 1) return { status: 'denied' };
  if (!results[0]?.results?.length) {
    if (isCash && gateRow.session_ok === 0) {
      return { status: 'session-required', message: 'Start Day before deleting a Cash sales return.' };
    }
    return { status: 'conflict', message: 'Insufficient stock to reverse return or batch already deleted.' };
  }
  return { status: 'deleted', returnId, logId };
}
