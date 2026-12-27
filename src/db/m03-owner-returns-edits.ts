/**
 * M03/M07 Owner Purchase Returns, Sales/Purchase Edits & Full Sales Returns D1 adapter.
 * Enforces SQL-time shop_identity + shop_owner_write_grant authority and exact paisa math.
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
import { updateOwnerPurchaseV2 } from './m03-owner-full-transactions-v2.ts';
import {
  planExactReturnLotRestorations,
  readSaleLotDrawsForInvoiceProduct,
  type AvailableLotCandidate,
} from './m05-lot-pricing-and-draws.ts';
import {
  readOwnerSaleForUpdateV2,
  updateOwnerSaleV2,
} from './m06-owner-sale-edit-and-customer-rules.ts';

interface ReturnsEditsRow {
  readonly [key: string]: unknown;
  readonly allowed?: number;
  readonly ok?: number;
  readonly value?: unknown;
  readonly sequence?: number;
  readonly supplier_id?: string;
  readonly purchase_date?: string;
  readonly subtotal_paisa?: number;
  readonly payload?: string;
  readonly created_at_ms?: number;
  readonly line_number?: number;
  readonly product_id?: string;
  readonly product_name?: string;
  readonly unit_name?: string;
  readonly quantity_micro?: number;
  readonly unit_cost_paisa?: number;
  readonly unit_sell_paisa?: number;
  readonly line_total_paisa?: number;
  readonly purchase_id?: string;
  readonly supplier_name?: string;
  readonly total_paisa?: number;
  readonly paid_paisa?: number;
  readonly due_paisa?: number;
  readonly payment_method?: string;
  readonly notes_text?: string;
  readonly status?: string;
  readonly items_json?: string;
  readonly return_id?: string;
  readonly purchase_sequence?: number;
  readonly return_date?: string;
  readonly refund_method?: string;
  readonly reason_text?: string;
  readonly bank_account_id?: string;
  readonly customer_id?: string;
  readonly customer_name?: string;
  readonly customer_phone?: string;
  readonly display_name?: string;
  readonly phone?: string;
  readonly invoice_id?: string;
  readonly sale_date?: string;
  readonly sale_sequence?: number;
  readonly unit_price_paisa?: number;
  readonly batch_id?: string;
  readonly received_micro?: number;
  readonly qty_micro?: number;
  readonly purchased_on?: string;
  readonly session_ok?: number;
  readonly bank_ok?: number;
  readonly stock_ok?: number;
  readonly sup_ok?: number;
  readonly cus_ok?: number;
  readonly pur_ok?: number;
  readonly inv_ok?: number;
}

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

function hasImmutableFinancialMutation(payload: Record<string, unknown>): boolean {
  return IMMUTABLE_FINANCIAL_KEYS.some(k => payload[k] !== undefined);
}

function dhakaTodayIso(ms: number = Date.now()): string {
  return new Date(ms + 21_600_000).toISOString().slice(0, 10);
}

function parseNonNegPaisa(value: unknown): number | null {
  const s = String(value ?? '').trim();
  if (!MONEY_RE.test(s)) return null;
  const [w, f = ''] = s.split('.');
  const p = Number(w) * 100 + Number(f.padEnd(2, '0'));
  return Number.isSafeInteger(p) && p >= 0 ? p : null;
}

function parseMicroQty(value: unknown): number | null {
  const s = String(value ?? '').trim();
  if (!QTY_RE.test(s)) return null;
  const [w, f = ''] = s.split('.');
  const micro = Number(w) * MICRO + Number(f.padEnd(6, '0'));
  return Number.isSafeInteger(micro) && micro > 0 ? micro : null;
}

function parseReturnItems(items: unknown, priceKeys: readonly string[]) {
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

function cleanText(value: unknown, max = 250): string | null {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string' || value.length > max || /[\u0000-\u001f\u007f]/.test(value)) return null;
  return value.trim();
}

async function hasTable(db: D1DatabaseLike, name: string): Promise<boolean> {
  const row = await db.prepare(
    `SELECT 1 AS ok FROM sqlite_master WHERE type='table' AND name=? LIMIT 1`
  ).bind(name).first();
  return row?.ok === 1;
}

/**
 * Honors explicit `Require Cash Session = false` in Shop `settings` while
 * preserving strict default-ON behavior when the setting has not been configured.
 */
async function isCashSessionRequired(db: D1DatabaseLike): Promise<boolean> {
  try {
    const row = await db.prepare(
      'SELECT value FROM settings WHERE key = ? LIMIT 1',
    ).bind('Require Cash Session').first();
    if (!row) return true;
    const raw = String(row.value ?? '').trim().toLowerCase();
    if (raw === 'false' || raw === '0' || raw === 'no') return false;
    return true;
  } catch {
    return true;
  }
}

async function authContext(scope: OwnerOrStaffWriteScopeLike | null | undefined, token: unknown): Promise<ResolvedOwnerOrStaffAuthContext | null> {
  return resolveOwnerOrStaffAuthContext(scope, token);
}

// --- Purchase Edits (2) ---

export async function readOwnerPurchaseForUpdate(db: D1DatabaseLike | null | undefined, purchaseId: unknown) {
  const m = typeof purchaseId === 'string' ? purchaseId.match(PUR_ID) : null;
  if (!m) throw new TypeError('Invalid Purchase ID');
  const seq = Number(m[1]);
  if (!db || !await hasTable(db, 'owner_mvp_purchase_receipts')) return null;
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
    grandTotal: Number(row.subtotal_paisa || 0) / 100,
    items: (lines as readonly ReturnsEditsRow[]).map((l) => ({
      lineNumber: l.line_number,
      productId: l.product_id,
      productName: l.product_name,
      unit: l.unit_name,
      quantity: Number(l.quantity_micro || 0) / MICRO,
      unitCost: Number(l.unit_cost_paisa || 0) / 100,
      unitSell: Number(l.unit_sell_paisa || 0) / 100,
      lineTotal: Number(l.line_total_paisa || 0) / 100,
    })),
  };
}

export async function updateOwnerPurchase(
  scope: OwnerOrStaffWriteScopeLike | null | undefined,
  { token, ownerSubject, purchaseId, payload: rawPayload }: { readonly token?: unknown; readonly ownerSubject?: unknown; readonly purchaseId?: unknown; readonly payload?: unknown } = {},
) {
  if (typeof purchaseId === 'string' && /^PUR-V2-[A-Za-z0-9_-]{3,40}$/.test(purchaseId)) {
    return updateOwnerPurchaseV2(scope, { token, ownerSubject, purchaseId, payload: rawPayload });
  }
  const m = typeof purchaseId === 'string' ? purchaseId.match(PUR_ID) : null;
  if (!m || !rawPayload || typeof rawPayload !== 'object' || Array.isArray(rawPayload)) {
    return { status: 'invalid', message: 'Valid purchaseId and update payload are required.' };
  }
  const payload = rawPayload as Record<string, unknown>;
  const reason = cleanText(payload.reason ?? payload.editReason ?? 'Owner edit', 250);
  if (reason === null) return { status: 'invalid', message: 'Invalid reason.' };
  const auth = await authContext(scope, token);
  if (!auth) return { status: 'denied' };
  if (hasImmutableFinancialMutation(payload)) {
    const [gate] = await auth.db.batch<D1QueryResultLike<ReturnsEditsRow>>([auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings)]);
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

  const [ins, gate] = await auth.db.batch<D1QueryResultLike<ReturnsEditsRow>>([
    auth.db.prepare(`
      INSERT INTO owner_transaction_edit_log(log_id, entity_type, entity_id, action, reason_text, payload_json, actor_id, created_at_ms)
      SELECT ?, 'Purchase', ?, 'UPDATED', ?, ?, ?, ?
      WHERE ${auth.sql} AND EXISTS(SELECT 1 FROM owner_mvp_purchase_receipts WHERE sequence=?)
      RETURNING log_id
    `).bind(logId, purchaseId, reason, JSON.stringify(payload), actorId, now, ...auth.bindings, seq),
    auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings),
  ]);
  if (!ins?.success || !gate?.success) throw new Error('Purchase update unavailable');
  if (gate.results?.[0]?.allowed !== 1) return { status: 'denied' };
  if (!ins.results?.length) return { status: 'not-found' };
  return { status: 'updated', purchaseId, logId };
}

// --- Purchase Returns (6) ---

const V2_PUR_ID = /^PUR-V2-[A-Za-z0-9_-]{3,40}$/;
const PRT_ID = /^PRT-[A-Za-z0-9_-]{4,28}$/;
const ALLOWED_PURCHASE_REFUND_METHODS = new Set(['Supplier Credit', 'Cash', 'Bank', 'Mobile Banking']);

function buildPurchaseReturnCautions(purchaseId: string, totalPaisa: number, paidPaisa: number, duePaisa: number, paymentMethod: string) {
  const cautions = [];
  if (totalPaisa > 0 && duePaisa >= totalPaisa) {
    cautions.push({
      code: 'PURCHASE_FULL_DUE',
      purchaseId,
      message: `Purchase ${purchaseId} has full due (${(duePaisa / 100).toFixed(2)}). Do you want to continue return?`,
    });
  } else if (duePaisa > 0 && paidPaisa > 0) {
    cautions.push({
      code: 'PURCHASE_PARTIAL_DUE',
      purchaseId,
      message: `Purchase ${purchaseId} has partial due (${(duePaisa / 100).toFixed(2)} due, ${(paidPaisa / 100).toFixed(2)} paid). Do you want to continue return?`,
    });
  }
  if (paymentMethod === 'Multiple' || paymentMethod === 'Split') {
    cautions.push({
      code: 'PURCHASE_SPLIT_PAYMENT',
      purchaseId,
      message: `Purchase ${purchaseId} used split payments (${paymentMethod}). Confirm refund allocation before continuing.`,
    });
  }
  return cautions;
}

export async function searchOwnerPurchasesForReturn(db: D1DatabaseLike, query: unknown = '') {
  const q = String(query ?? '').trim().toLowerCase();
  const [hasV1, hasV2] = await Promise.all([
    hasTable(db, 'owner_mvp_purchase_receipts'),
    hasTable(db, 'owner_v2_purchases'),
  ]);
  const [v1Res, v2Res] = await Promise.all([
    hasV1
      ? db.prepare(`
          SELECT sequence, supplier_id, purchase_date, subtotal_paisa, created_at_ms
          FROM owner_mvp_purchase_receipts ORDER BY sequence DESC LIMIT 200
        `).all()
      : { results: [] },
    hasV2
      ? db.prepare(`
          SELECT sequence, purchase_id, supplier_id, supplier_name, purchase_date,
                 total_paisa, paid_paisa, due_paisa, payment_method, created_at_ms
          FROM owner_v2_purchases WHERE status='Posted' ORDER BY sequence DESC LIMIT 200
        `).all()
      : { results: [] },
  ]);
  const combined = [
    ...((v1Res?.results || []) as readonly ReturnsEditsRow[]).map((r) => ({
      purchaseId: 'PUR-' + String(r.sequence).padStart(6, '0'),
      supplierId: String(r.supplier_id || ''),
      supplierName: String(r.supplier_id || ''),
      date: String(r.purchase_date || ''),
      grandTotal: Number(r.subtotal_paisa || 0) / 100,
      paidAmount: 0,
      dueAmount: Number(r.subtotal_paisa || 0) / 100,
      paymentMethod: 'Credit',
      _sortMs: Number(r.created_at_ms || 0),
    })),
    ...((v2Res?.results || []) as readonly ReturnsEditsRow[]).map((r) => ({
      purchaseId: String(r.purchase_id || ''),
      supplierId: String(r.supplier_id || ''),
      supplierName: String(r.supplier_name || r.supplier_id || ''),
      date: String(r.purchase_date || ''),
      grandTotal: Number(r.total_paisa || 0) / 100,
      paidAmount: Number(r.paid_paisa || 0) / 100,
      dueAmount: Number(r.due_paisa || 0) / 100,
      paymentMethod: String(r.payment_method || 'Credit'),
      _sortMs: Number(r.created_at_ms || 0),
    })),
  ];
  combined.sort((a, b) => (b.date === a.date ? b._sortMs - a._sortMs : String(b.date || '').localeCompare(String(a.date || ''))));
  return combined
    .filter(r => !q
      || r.purchaseId.toLowerCase().includes(q)
      || r.supplierId.toLowerCase().includes(q)
      || r.supplierName.toLowerCase().includes(q))
    .slice(0, 50)
    .map(({ _sortMs, ...rest }) => rest);
}

export async function readOwnerPurchaseForReturn(db: D1DatabaseLike, purchaseId: unknown) {
  if (typeof purchaseId === 'string' && V2_PUR_ID.test(purchaseId)) {
    if (!await hasTable(db, 'owner_v2_purchases')) return null;
    const pur = await db.prepare(`
      SELECT sequence, purchase_id, purchase_date, supplier_id, supplier_name,
             total_paisa, paid_paisa, due_paisa, payment_method, notes_text, status
      FROM owner_v2_purchases WHERE purchase_id=? LIMIT 1
    `).bind(purchaseId).first();
    if (!pur || pur.status !== 'Posted') return null;
    const lines = (await db.prepare(`
      SELECT line_number, product_id, product_name, quantity_micro, unit_cost_paisa, line_total_paisa
      FROM owner_v2_purchase_lines WHERE purchase_sequence=? ORDER BY line_number ASC
    `).bind(pur.sequence).all())?.results || [];
    const returnedByProd = new Map();
    if (await hasTable(db, 'owner_purchase_returns')) {
      const priorRows = (await db.prepare(`
        SELECT items_json FROM owner_purchase_returns
        WHERE purchase_sequence=? AND status='Active'
      `).bind(pur.sequence).all())?.results || [];
      for (const pr of priorRows) {
        let items = [];
        try { items = JSON.parse(String(pr.items_json || '[]')); } catch { items = []; }
        for (const it of items) {
          if (it?.purchaseId !== purchaseId) continue;
          const pid = String(it?.productId || '');
          const q = Math.round(Number(it?.quantity || 0) * 1_000_000);
          if (pid && q > 0) returnedByProd.set(pid, (returnedByProd.get(pid) || 0) + q);
        }
      }
    }
    const totalPaisa = Number(pur.total_paisa || 0);
    const paidPaisa = Number(pur.paid_paisa || 0);
    const duePaisa = Number(pur.due_paisa || 0);
    return {
      purchaseId: pur.purchase_id,
      date: pur.purchase_date,
      supplierId: pur.supplier_id || '',
      supplierName: pur.supplier_name || pur.supplier_id || '',
      grandTotal: totalPaisa / 100,
      paidAmount: paidPaisa / 100,
      dueAmount: duePaisa / 100,
      paymentMethod: pur.payment_method || 'Credit',
      cautions: buildPurchaseReturnCautions(String(pur.purchase_id || ''), totalPaisa, paidPaisa, duePaisa, String(pur.payment_method || 'Credit')),
      items: (lines as readonly ReturnsEditsRow[]).map((l) => {
        const retMicro = returnedByProd.get(l.product_id) || 0;
        const availMicro = Math.max(0, Number(l.quantity_micro || 0) - retMicro);
        return {
          lineNumber: l.line_number,
          productId: l.product_id,
          productName: l.product_name,
          quantity: Number(l.quantity_micro || 0) / 1_000_000,
          returnedQuantity: retMicro / 1_000_000,
          returnableQuantity: availMicro / 1_000_000,
          unitCost: Number(l.unit_cost_paisa || 0) / 100,
          lineTotal: Number(l.line_total_paisa || 0) / 100,
        };
      }),
    };
  }
  return readOwnerPurchaseForUpdate(db, purchaseId);
}

export async function completeOwnerPurchaseReturn(
  scope: OwnerOrStaffWriteScopeLike | null | undefined,
  { token, ownerSubject, payload: rawPayload }: { readonly token?: unknown; readonly ownerSubject?: unknown; readonly payload?: unknown } = {},
) {
  const payload = rawPayload && typeof rawPayload === 'object' && !Array.isArray(rawPayload) ? (rawPayload as Record<string, unknown>) : null;
  const rawPurId = typeof payload?.purchaseId === 'string' ? payload.purchaseId.trim() : '';
  const mV1 = rawPurId.match(PUR_ID);
  const isV2 = !mV1 && V2_PUR_ID.test(rawPurId);
  const parsed = parseReturnItems(payload?.items, ['unitCost', 'unitPrice', 'price']);
  if ((!mV1 && !isV2) || !parsed) {
    return { status: 'invalid', message: 'Valid purchaseId and unique priced return items are required.' };
  }
  const totalPaisa = parsed.totalPaisa;
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return { status: 'invalid', message: 'Invalid purchase return payload.' };
  }
  const rawMethod = payload.refundMethod;
  if (rawMethod !== undefined && rawMethod !== null && rawMethod !== '' && (typeof rawMethod !== 'string' || !ALLOWED_PURCHASE_REFUND_METHODS.has(rawMethod))) {
    return { status: 'invalid', message: 'Invalid refundMethod. Allowed: Supplier Credit, Cash, Bank, Mobile Banking.' };
  }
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
  const requireCashSession = refundMethod === 'Cash' ? await isCashSessionRequired(auth.db) : false;
  const hasCashBook = refundMethod === 'Cash' ? await hasTable(auth.db, 'owner_cash_book') : false;
  if (refundMethod === 'Cash' && requireCashSession && !hasCashBook) {
    return { status: 'conflict', message: 'Cash Book table is required for Cash purchase return.' };
  }
  const now = Date.now();
  const returnId = nextOwnerRecordId('PRT-', now);
  const actorId = 'google:' + String(ownerSubject || 'owner');

  if (isV2) {
    if (!await hasTable(auth.db, 'owner_v2_purchases')) return { status: 'not-found' };
    const pur = await auth.db.prepare(`
      SELECT sequence, purchase_id, supplier_id, supplier_name, total_paisa, paid_paisa, due_paisa, payment_method, status
      FROM owner_v2_purchases WHERE purchase_id=? LIMIT 1
    `).bind(rawPurId).first();
    if (!pur) {
      const gate = await auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings).first();
      return gate?.allowed === 1 ? { status: 'not-found' } : { status: 'denied' };
    }
    if (pur.status !== 'Posted') return { status: 'conflict', message: 'Cannot return items on a voided purchase.' };

    const cautions = buildPurchaseReturnCautions(
      String(pur.purchase_id || ''), Number(pur.total_paisa || 0), Number(pur.paid_paisa || 0),
      Number(pur.due_paisa || 0), String(pur.payment_method || 'Credit'),
    );
    if (payload.requireCautionConfirmation === true && payload.confirmCaution !== true && cautions.length > 0) {
      return {
        status: 'caution-required',
        cautions,
        message: cautions.map(c => c.message).join(' '),
      };
    }

    const itemsJson = JSON.stringify(parsed.items.map(({ productId, quantity, unitPrice, lineTotal }) => ({
      purchaseId: rawPurId, productId, quantity, unitCost: unitPrice, lineTotal,
    })));
    const priorV2PurPaisaSql = `COALESCE((
      SELECT SUM(pr.total_paisa) FROM owner_purchase_returns pr
      WHERE pr.purchase_sequence=r.sequence AND pr.status='Active'
        AND json_extract(pr.items_json, '$[0].purchaseId')=r.purchase_id
    ), 0)`;
    const priorV2PurQtyForProdSql = `COALESCE((
      SELECT SUM(${ITEM_QTY_MICRO_SQL})
      FROM owner_purchase_returns pr, json_each(pr.items_json) j
      WHERE pr.purchase_sequence=r.sequence AND pr.status='Active'
        AND json_type(pr.items_json)='array' AND json_type(j.value)='object'
        AND json_extract(j.value, '$.purchaseId')=r.purchase_id
        AND json_extract(j.value, '$.productId')=?
    ), 0)`;

    const extraConds = [`(r.total_paisa - ${priorV2PurPaisaSql}) >= ?`];
    const extraBinds: unknown[] = [totalPaisa];
    for (const it of parsed.items) {
      extraConds.push(
        `(COALESCE((SELECT SUM(pl.quantity_micro) FROM owner_v2_purchase_lines pl WHERE pl.purchase_sequence=r.sequence AND pl.product_id=?), 0) - ${priorV2PurQtyForProdSql}) >= ?`,
        `EXISTS(SELECT 1 FROM owner_mvp_product_stock s WHERE s.product_id=? AND s.quantity_micro >= ?)`
      );
      extraBinds.push(it.productId, it.productId, it.qtyMicro, it.productId, it.qtyMicro);
    }
    if (refundMethod === 'Supplier Credit' && pur.supplier_id) {
      extraConds.push(`EXISTS(SELECT 1 FROM owner_supplier_master sm WHERE sm.supplier_id=r.supplier_id AND sm.current_due_paisa >= ?)`);
      extraBinds.push(totalPaisa);
    } else if (refundMethod === 'Cash' && requireCashSession) {
      extraConds.push(`EXISTS(SELECT 1 FROM owner_mvp_cash_sessions WHERE status='Open')`);
    } else if (refundMethod === 'Bank') {
      extraConds.push(`EXISTS(SELECT 1 FROM owner_bank_accounts WHERE account_id=? AND status='Active')`);
      extraBinds.push(bankAccountId);
    }

    const stmts = [
      auth.db.prepare(`
        INSERT INTO owner_purchase_returns(
          return_id, purchase_sequence, supplier_id, return_date, refund_method,
          total_paisa, items_json, reason_text, notes_text, status, actor_id, created_at_ms
        )
        SELECT ?, r.sequence, COALESCE(NULLIF(r.supplier_id, ''), 'WALKIN-SUP'), ?, ?, ?, ?, ?, ?, 'Active', ?, ?
        FROM owner_v2_purchases r
        WHERE r.sequence=? AND r.status='Posted' AND ${extraConds.join(' AND ')} AND ${auth.sql}
        RETURNING return_id
      `).bind(returnId, returnDate, refundMethod, totalPaisa, itemsJson, reason, notes, actorId, now, pur.sequence, ...extraBinds, ...auth.bindings),
    ];

    const hasV2Lots = await hasTable(auth.db, 'owner_v2_stock_lots');
    for (const it of parsed.items) {
      stmts.push(
        auth.db.prepare(`
          UPDATE owner_mvp_product_stock
          SET quantity_micro = quantity_micro - ?
          WHERE product_id=? AND quantity_micro >= ?
            AND ${auth.sql} AND EXISTS(SELECT 1 FROM owner_purchase_returns WHERE return_id=?)
        `).bind(it.qtyMicro, it.productId, it.qtyMicro, ...auth.bindings, returnId)
      );
      // Allocate V2 stock lot deduction sequentially per lot row so duplicate product lines never double-deduct
      if (hasV2Lots) {
        const lotsRes = await auth.db.prepare(`
          SELECT sequence, qty_micro
          FROM owner_v2_stock_lots
          WHERE purchase_sequence=? AND product_id=? AND status='Active' AND qty_micro > 0
          ORDER BY line_number ASC, sequence ASC
        `).bind(pur.sequence, it.productId).all();
        let remaining = it.qtyMicro;
        for (const lot of lotsRes?.results || []) {
          if (remaining <= 0) break;
          const take = Math.min(remaining, Number(lot.qty_micro || 0));
          if (take <= 0) continue;
          remaining -= take;
          stmts.push(
            auth.db.prepare(`
              UPDATE owner_v2_stock_lots
              SET qty_micro = MAX(0, qty_micro - ?)
              WHERE sequence=? AND status='Active'
                AND ${auth.sql} AND EXISTS(SELECT 1 FROM owner_purchase_returns WHERE return_id=?)
            `).bind(take, lot.sequence, ...auth.bindings, returnId)
          );
        }
      }
    }

    if (refundMethod === 'Supplier Credit' && pur.supplier_id) {
      stmts.push(
        auth.db.prepare(`
          UPDATE owner_supplier_master
          SET current_due_paisa = current_due_paisa - ?
          WHERE supplier_id=? AND current_due_paisa >= ? AND ${auth.sql}
            AND EXISTS(SELECT 1 FROM owner_purchase_returns WHERE return_id=?)
        `).bind(totalPaisa, pur.supplier_id, totalPaisa, ...auth.bindings, returnId)
      );
    } else if (refundMethod === 'Cash' && hasCashBook) {
      const cashEntryId = nextOwnerRecordId('CSH-', now);
      stmts.push(
        auth.db.prepare(`
          INSERT INTO owner_cash_book(
            entry_id, operation_id, cash_sequence, entry_date, source_module, source_id,
            debit_paisa, credit_paisa, description_text, notes_text, actor_id, created_at_ms
          )
          SELECT ?, NULL, s.sequence, ?, 'Purchase Return', ?, 0, ?, ?, ?, ?, ?
          FROM owner_mvp_cash_sessions s
          WHERE s.status='Open' AND ${auth.sql}
            AND EXISTS(SELECT 1 FROM owner_purchase_returns WHERE return_id=?)
          ORDER BY s.sequence DESC LIMIT 1
        `).bind(cashEntryId, returnDate, returnId, totalPaisa, 'Purchase return ' + rawPurId, notes, actorId, now, ...auth.bindings, returnId)
      );
    } else if (refundMethod === 'Bank') {
      const bankEntryId = nextOwnerRecordId('BKE-', now);
      stmts.push(
        auth.db.prepare(`
          INSERT INTO owner_bank_book(
            entry_id, bank_account_id, entry_date, entry_type, debit_paisa, credit_paisa,
            reference_text, description_text, notes_text, actor_id, created_at_ms
          )
          SELECT ?, ?, ?, 'Purchase Return', 0, ?, ?, ?, ?, ?, ?
          WHERE ${auth.sql} AND EXISTS(SELECT 1 FROM owner_purchase_returns WHERE return_id=?)
        `).bind(bankEntryId, bankAccountId, returnDate, totalPaisa, returnId, 'Purchase return ' + rawPurId, notes, actorId, now, ...auth.bindings, returnId),
        auth.db.prepare(`
          UPDATE owner_bank_accounts
          SET current_balance_paisa = current_balance_paisa + ?
          WHERE account_id=? AND status='Active' AND ${auth.sql}
            AND EXISTS(SELECT 1 FROM owner_bank_book WHERE entry_id=?)
        `).bind(totalPaisa, bankAccountId, ...auth.bindings, bankEntryId)
      );
    }

    stmts.push(
      auth.db.prepare(`
        SELECT ${auth.sql} AS allowed,
          EXISTS(SELECT 1 FROM owner_mvp_cash_sessions WHERE status='Open') AS session_ok,
          EXISTS(SELECT 1 FROM owner_bank_accounts WHERE account_id=? AND status='Active') AS bank_ok
      `).bind(...auth.bindings, bankAccountId)
    );

    let results;
    try {
      results = await auth.db.batch<D1QueryResultLike<ReturnsEditsRow>>(stmts);
    } catch (err) {
      if (/OWNER_CASH_SESSION_REQUIRED/.test((err instanceof Error ? err.message : String(err ?? '')))) {
        return { status: 'session-required', message: 'Start Day before recording a Cash purchase return.' };
      }
      throw err;
    }
    if (results.some(r => r?.success !== true)) throw new Error('Purchase return unavailable');
    const gateRow = results[results.length - 1]?.results?.[0];
    if (gateRow?.allowed !== 1) return { status: 'denied' };
    if (!results[0]?.results?.length) {
      if (refundMethod === 'Cash' && requireCashSession && gateRow.session_ok === 0) {
        return { status: 'session-required', message: 'Start Day before recording a Cash purchase return.' };
      }
      if (refundMethod === 'Bank' && gateRow.bank_ok === 0) {
        return { status: 'conflict', message: 'Selected bank account is inactive or missing.' };
      }
      return { status: 'conflict', message: 'Insufficient returnable quantity, stock, or supplier due for purchase return.' };
    }
    return { status: 'created', returnId, purchaseId: rawPurId, totalAmount: totalPaisa / 100, cautions };
  }

  if (!mV1) return { status: 'invalid', message: 'Valid purchaseId is required.' };
  const seq = Number(mV1[1]);
  const itemsJson = JSON.stringify(parsed.items.map(({ productId, quantity, unitPrice, lineTotal }) => ({
    productId, quantity, unitCost: unitPrice, lineTotal,
  })));

  const priorPurPaisaSql = `COALESCE((SELECT SUM(pr.total_paisa) FROM owner_purchase_returns pr WHERE pr.purchase_sequence=r.sequence AND pr.status='Active' AND json_extract(pr.items_json, '$[0].purchaseId') IS NULL), 0)`;
  const priorPurQtySql = `COALESCE((
    SELECT SUM(${ITEM_QTY_MICRO_SQL})
    FROM owner_purchase_returns pr, json_each(pr.items_json) j
    WHERE pr.purchase_sequence=r.sequence AND pr.status='Active'
      AND json_type(pr.items_json)='array' AND json_type(j.value)='object'
      AND json_extract(j.value, '$.purchaseId') IS NULL
      AND json_extract(j.value, '$.productId')=pl.product_id
  ), 0)`;

  const extraConds = [`(r.subtotal_paisa - ${priorPurPaisaSql}) >= ?`];
  const extraBinds: unknown[] = [totalPaisa];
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
  } else if (refundMethod === 'Cash' && requireCashSession) {
    extraConds.push(`EXISTS(SELECT 1 FROM owner_mvp_cash_sessions WHERE status='Open')`);
  } else if (refundMethod === 'Bank') {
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
      WHERE r.sequence=? AND ${extraConds.join(' AND ')} AND ${auth.sql}
      RETURNING return_id
    `).bind(returnId, returnDate, refundMethod, totalPaisa, itemsJson, reason, notes, actorId, now, seq, ...extraBinds, ...auth.bindings),
  ];

  for (const it of parsed.items) {
    stmts.push(
      auth.db.prepare(`
        UPDATE owner_mvp_product_stock
        SET quantity_micro = quantity_micro - ?
        WHERE product_id=? AND quantity_micro >= ?
          AND ${auth.sql} AND EXISTS(SELECT 1 FROM owner_purchase_returns WHERE return_id=?)
      `).bind(it.qtyMicro, it.productId, it.qtyMicro, ...auth.bindings, returnId)
    );
  }

  if (refundMethod === 'Supplier Credit') {
    stmts.push(
      auth.db.prepare(`
        UPDATE owner_supplier_master
        SET current_due_paisa = current_due_paisa - ?
        WHERE supplier_id=(SELECT supplier_id FROM owner_purchase_returns WHERE return_id=?)
          AND current_due_paisa >= ? AND ${auth.sql}
      `).bind(totalPaisa, returnId, totalPaisa, ...auth.bindings)
    );
  } else if (refundMethod === 'Cash' && hasCashBook) {
    const cashEntryId = nextOwnerRecordId('CSH-', now);
    stmts.push(
      auth.db.prepare(`
        INSERT INTO owner_cash_book(
          entry_id, operation_id, cash_sequence, entry_date, source_module, source_id,
          debit_paisa, credit_paisa, description_text, notes_text, actor_id, created_at_ms
        )
        SELECT ?, NULL, s.sequence, ?, 'Purchase Return', ?, 0, ?, ?, ?, ?, ?
        FROM owner_mvp_cash_sessions s
        WHERE s.status='Open' AND ${auth.sql}
          AND EXISTS(SELECT 1 FROM owner_purchase_returns WHERE return_id=?)
        ORDER BY s.sequence DESC LIMIT 1
      `).bind(cashEntryId, returnDate, returnId, totalPaisa, 'Purchase return ' + rawPurId, notes, actorId, now, ...auth.bindings, returnId)
    );
  } else if (refundMethod === 'Bank') {
    const bankEntryId = nextOwnerRecordId('BKE-', now);
    stmts.push(
      auth.db.prepare(`
        INSERT INTO owner_bank_book(
          entry_id, bank_account_id, entry_date, entry_type, debit_paisa, credit_paisa,
          reference_text, description_text, notes_text, actor_id, created_at_ms
        )
        SELECT ?, ?, ?, 'Purchase Return', 0, ?, ?, ?, ?, ?, ?
        WHERE ${auth.sql} AND EXISTS(SELECT 1 FROM owner_purchase_returns WHERE return_id=?)
      `).bind(bankEntryId, bankAccountId, returnDate, totalPaisa, returnId, 'Purchase return ' + rawPurId, notes, actorId, now, ...auth.bindings, returnId),
      auth.db.prepare(`
        UPDATE owner_bank_accounts
        SET current_balance_paisa = current_balance_paisa + ?
        WHERE account_id=? AND status='Active' AND ${auth.sql}
          AND EXISTS(SELECT 1 FROM owner_bank_book WHERE entry_id=?)
      `).bind(totalPaisa, bankAccountId, ...auth.bindings, bankEntryId)
    );
  }

  stmts.push(
    auth.db.prepare(`
      SELECT ${auth.sql} AS allowed,
        EXISTS(SELECT 1 FROM owner_mvp_purchase_receipts WHERE sequence=?) AS purchase_ok,
        EXISTS(SELECT 1 FROM owner_mvp_cash_sessions WHERE status='Open') AS session_ok,
        EXISTS(SELECT 1 FROM owner_bank_accounts WHERE account_id=? AND status='Active') AS bank_ok
    `).bind(...auth.bindings, seq, bankAccountId)
  );

  let results;
  try {
    results = await auth.db.batch<D1QueryResultLike<ReturnsEditsRow>>(stmts);
  } catch (err) {
    if (/OWNER_CASH_SESSION_REQUIRED/.test((err instanceof Error ? err.message : String(err ?? '')))) {
      return { status: 'session-required', message: 'Start Day before recording a Cash purchase return.' };
    }
    throw err;
  }
  if (results.some(r => r?.success !== true)) throw new Error('Purchase return unavailable');
  const gateRow = results[results.length - 1]?.results?.[0];
  if (gateRow?.allowed !== 1) return { status: 'denied' };
  if (!results[0]?.results?.length) {
    if (gateRow.purchase_ok === 0) return { status: 'not-found' };
    if (refundMethod === 'Cash' && requireCashSession && gateRow.session_ok === 0) {
      return { status: 'session-required', message: 'Start Day before recording a Cash purchase return.' };
    }
    if (refundMethod === 'Bank' && gateRow.bank_ok === 0) {
      return { status: 'conflict', message: 'Selected bank account is inactive or missing.' };
    }
    return { status: 'conflict', message: 'Insufficient stock or supplier due for purchase return.' };
  }
  return { status: 'created', returnId, purchaseId: rawPurId, totalAmount: totalPaisa / 100 };
}

export async function deleteOwnerPurchaseReturn(
  scope: OwnerOrStaffWriteScopeLike | null | undefined,
  { token, ownerSubject, returnId, reason = '' }: { readonly token?: unknown; readonly ownerSubject?: unknown; readonly returnId?: unknown; readonly reason?: unknown } = {},
) {
  const cleanId = cleanText(returnId ?? '', 36);
  const cleanReason = cleanText(reason ?? '', 250);
  if (!cleanId || !PRT_ID.test(cleanId) || cleanReason === null) {
    return { status: 'invalid', message: 'Valid purchase returnId (PRT-*) is required.' };
  }
  const auth = await authContext(scope, token);
  if (!auth) return { status: 'denied' };

  if (!await hasTable(auth.db, 'owner_purchase_returns')) return { status: 'not-found' };
  const pr = await auth.db.prepare(`
    SELECT sequence, return_id, purchase_sequence, supplier_id, return_date,
           refund_method, total_paisa, items_json, reason_text, status
    FROM owner_purchase_returns WHERE return_id=? LIMIT 1
  `).bind(cleanId).first();
  if (!pr) {
    const gate = await auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings).first();
    return gate?.allowed === 1 ? { status: 'not-found' } : { status: 'denied' };
  }
  if (pr.status !== 'Active') return { status: 'conflict', message: 'Purchase return is already deleted.' };

  let items = [];
  try { items = JSON.parse(String(pr.items_json || '[]')); } catch { items = []; }
  const restoreByProd = new Map();
  let v2PurId = '';
  for (const it of items) {
    if (!v2PurId && typeof it?.purchaseId === 'string' && V2_PUR_ID.test(it.purchaseId)) {
      v2PurId = it.purchaseId;
    }
    const pid = String(it?.productId || '');
    const qtyMicro = Math.round(Number(it?.quantity || 0) * 1_000_000);
    if (pid && qtyMicro > 0) restoreByProd.set(pid, (restoreByProd.get(pid) || 0) + qtyMicro);
  }

  const now = Date.now();
  const today = dhakaTodayIso(now);
  const delId = nextOwnerRecordId('DEL-PR-', now);
  const actorId = 'google:' + String(ownerSubject || 'owner');
  const requireCashSession = pr.refund_method === 'Cash' ? await isCashSessionRequired(auth.db) : false;
  const hasDeleteLog = await hasTable(auth.db, 'owner_delete_log');
  const hasCashBook = pr.refund_method === 'Cash' ? await hasTable(auth.db, 'owner_cash_book') : false;
  const hasBankBook = pr.refund_method === 'Bank' ? await hasTable(auth.db, 'owner_bank_book') : false;
  const hasV2Lots = v2PurId ? await hasTable(auth.db, 'owner_v2_stock_lots') : false;
  const origBankRow = hasBankBook
    ? await auth.db.prepare(`SELECT bank_account_id FROM owner_bank_book WHERE reference_text=? AND entry_type='Purchase Return' LIMIT 1`).bind(cleanId).first()
    : null;

  const delGuard = hasDeleteLog
    ? 'EXISTS(SELECT 1 FROM owner_delete_log WHERE delete_id=?)'
    : "EXISTS(SELECT 1 FROM owner_purchase_returns WHERE return_id=? AND status='Deleted')";
  const delGuardBinds = hasDeleteLog ? [delId] : [cleanId];

  const extraConds = [];
  if (pr.refund_method === 'Cash' && requireCashSession) {
    extraConds.push("EXISTS(SELECT 1 FROM owner_mvp_cash_sessions WHERE status='Open')");
  }

  const stmts = [
    auth.db.prepare(`
      UPDATE owner_purchase_returns SET status='Deleted'
      WHERE return_id=? AND status='Active' ${extraConds.length ? 'AND ' + extraConds.join(' AND ') : ''} AND ${auth.sql}
      RETURNING return_id
    `).bind(cleanId, ...auth.bindings),
  ];

  if (hasDeleteLog) {
    stmts.push(
      auth.db.prepare(`
        INSERT INTO owner_delete_log(
          delete_id, module_key, record_id, record_date, amount_paisa, display_name,
          reason_text, snapshot_json, actor_id, created_at_ms
        )
        SELECT ?, 'purchase-return', ?, ?, ?, ?, ?, ?, ?, ?
        WHERE ${auth.sql}
          AND EXISTS(SELECT 1 FROM owner_purchase_returns WHERE return_id=? AND status='Deleted')
          AND NOT EXISTS(SELECT 1 FROM owner_delete_log WHERE module_key='purchase-return' AND record_id=?)
      `).bind(
        delId, cleanId, pr.return_date || today, Number(pr.total_paisa || 0),
        `${cleanId} · ${v2PurId || ('PUR-' + String(pr.purchase_sequence).padStart(6, '0'))}`,
        cleanReason, JSON.stringify(pr), actorId, now, ...auth.bindings, cleanId, cleanId,
      )
    );
  }

  for (const [pid, qtyMicro] of restoreByProd.entries()) {
    stmts.push(
      auth.db.prepare(`
        UPDATE owner_mvp_product_stock
        SET quantity_micro = quantity_micro + ?
        WHERE product_id=? AND ${auth.sql} AND ${delGuard}
      `).bind(qtyMicro, pid, ...auth.bindings, ...delGuardBinds)
    );
    if (hasV2Lots) {
      const lotsRes = await auth.db.prepare(`
        SELECT sequence, received_micro, qty_micro
        FROM owner_v2_stock_lots
        WHERE purchase_sequence=? AND product_id=? AND status='Active' AND qty_micro < received_micro
        ORDER BY line_number DESC, sequence DESC
      `).bind(pr.purchase_sequence, pid).all();
      let remaining = qtyMicro;
      for (const lot of lotsRes?.results || []) {
        if (remaining <= 0) break;
        const capacity = Math.max(0, Number(lot.received_micro || 0) - Number(lot.qty_micro || 0));
        const addMicro = Math.min(remaining, capacity);
        if (addMicro <= 0) continue;
        remaining -= addMicro;
        stmts.push(
          auth.db.prepare(`
            UPDATE owner_v2_stock_lots
            SET qty_micro = MIN(received_micro, qty_micro + ?)
            WHERE sequence=? AND status='Active' AND ${auth.sql} AND ${delGuard}
          `).bind(addMicro, lot.sequence, ...auth.bindings, ...delGuardBinds)
        );
      }
    }
  }

  const totalPaisa = Number(pr.total_paisa || 0);
  if (pr.refund_method === 'Supplier Credit' && pr.supplier_id && pr.supplier_id !== 'WALKIN-SUP') {
    stmts.push(
      auth.db.prepare(`
        UPDATE owner_supplier_master
        SET current_due_paisa = current_due_paisa + ?
        WHERE supplier_id=? AND ${auth.sql} AND ${delGuard}
      `).bind(totalPaisa, pr.supplier_id, ...auth.bindings, ...delGuardBinds)
    );
  } else if (pr.refund_method === 'Cash' && hasCashBook) {
    const cashEntryId = nextOwnerRecordId('CSH-DPR-', now);
    stmts.push(
      auth.db.prepare(`
        INSERT INTO owner_cash_book(
          entry_id, operation_id, cash_sequence, entry_date, source_module, source_id,
          debit_paisa, credit_paisa, description_text, notes_text, actor_id, created_at_ms
        )
        SELECT ?, NULL, s.sequence, ?, 'Return Reversal', ?, ?, 0, ?, ?, ?, ?
        FROM owner_mvp_cash_sessions s
        WHERE s.status='Open' AND ${auth.sql} AND ${delGuard}
        ORDER BY s.sequence DESC LIMIT 1
      `).bind(cashEntryId, today, cleanId, totalPaisa, 'Delete Purchase Return ' + cleanId, cleanReason, actorId, now, ...auth.bindings, ...delGuardBinds)
    );
  } else if (pr.refund_method === 'Bank' && hasBankBook && origBankRow?.bank_account_id) {
    const bankEntryId = nextOwnerRecordId('BKE-DPR-', now);
    stmts.push(
      auth.db.prepare(`
        INSERT INTO owner_bank_book(
          entry_id, bank_account_id, entry_date, entry_type, debit_paisa, credit_paisa,
          reference_text, description_text, notes_text, actor_id, created_at_ms
        )
        SELECT ?, ?, ?, 'Purchase Return Reversal', ?, 0, ?, ?, ?, ?, ?
        WHERE ${auth.sql} AND ${delGuard}
      `).bind(bankEntryId, origBankRow.bank_account_id, today, totalPaisa, cleanId, 'Delete Purchase Return ' + cleanId, cleanReason, actorId, now, ...auth.bindings, ...delGuardBinds),
      auth.db.prepare(`
        UPDATE owner_bank_accounts
        SET current_balance_paisa = current_balance_paisa - ?
        WHERE account_id=? AND ${auth.sql} AND EXISTS(SELECT 1 FROM owner_bank_book WHERE entry_id=?)
      `).bind(totalPaisa, origBankRow.bank_account_id, ...auth.bindings, bankEntryId)
    );
  }

  stmts.push(
    auth.db.prepare(`
      SELECT ${auth.sql} AS allowed,
        EXISTS(SELECT 1 FROM owner_mvp_cash_sessions WHERE status='Open') AS session_ok
    `).bind(...auth.bindings)
  );

  let results;
  try {
    results = await auth.db.batch<D1QueryResultLike<ReturnsEditsRow>>(stmts);
  } catch (err) {
    if (/OWNER_CASH_INSUFFICIENT_DRAWER/.test((err instanceof Error ? err.message : String(err ?? '')))) {
      return { status: 'insufficient-drawer', message: 'Insufficient cash in open drawer to delete this Cash purchase return.' };
    }
    throw err;
  }
  const gateRow = results[results.length - 1]?.results?.[0];
  if (gateRow?.allowed !== 1) return { status: 'denied' };
  if (!results[0]?.results?.length) {
    if (pr.refund_method === 'Cash' && requireCashSession && gateRow.session_ok === 0) {
      return { status: 'session-required', message: 'Start Day before deleting a Cash purchase return.' };
    }
    return { status: 'conflict', message: 'Purchase return is already deleted.' };
  }
  return { status: 'deleted', deleteId: delId, returnId: cleanId, moduleKey: 'purchase-return' };
}

export async function readOwnerPurchaseReturnHistory(db: D1DatabaseLike) {
  if (!await hasTable(db, 'owner_purchase_returns')) return [];
  const res = await db.prepare(`
    SELECT return_id, purchase_sequence, supplier_id, return_date, refund_method, total_paisa, items_json, reason_text, status
    FROM owner_purchase_returns WHERE status='Active' ORDER BY sequence DESC LIMIT 500
  `).all();
  return ((res?.results || []) as readonly ReturnsEditsRow[]).map((r) => {
    let purId = 'PUR-' + String(r.purchase_sequence).padStart(6, '0');
    try {
      const items = JSON.parse(String(r.items_json || '[]'));
      if (typeof items[0]?.purchaseId === 'string' && V2_PUR_ID.test(items[0].purchaseId)) {
        purId = items[0].purchaseId;
      }
    } catch { /* fallback V1 */ }
    return {
      returnId: r.return_id,
      purchaseId: purId,
      supplierId: r.supplier_id,
      date: r.return_date,
      refundMethod: r.refund_method,
      totalAmount: Number(r.total_paisa || 0) / 100,
      reason: r.reason_text,
      status: r.status,
    };
  });
}

export async function readOwnerPurchaseReturnDetail(db: D1DatabaseLike, returnId: unknown) {
  if (typeof returnId !== 'string' || !RET_ID.test(returnId)) throw new TypeError('Invalid Purchase Return ID');
  if (!await hasTable(db, 'owner_purchase_returns')) return null;
  const r = await db.prepare(`
    SELECT return_id, purchase_sequence, supplier_id, return_date, refund_method, total_paisa, items_json, reason_text, notes_text, status
    FROM owner_purchase_returns WHERE return_id=? LIMIT 1
  `).bind(returnId).first();
  if (!r) return null;
  const items = JSON.parse(String(r.items_json || '[]'));
  const purId = (typeof items?.[0]?.purchaseId === 'string' && V2_PUR_ID.test(items[0].purchaseId))
    ? items[0].purchaseId
    : 'PUR-' + String(r.purchase_sequence).padStart(6, '0');
  return {
    returnId: r.return_id,
    purchaseId: purId,
    supplierId: r.supplier_id,
    date: r.return_date,
    refundMethod: r.refund_method,
    totalAmount: Number(r.total_paisa || 0) / 100,
    items,
    reason: r.reason_text,
    notes: r.notes_text,
    status: r.status,
  };
}

// --- Sale Edits (2) ---

export async function readOwnerSaleForUpdate(db: D1DatabaseLike | null | undefined, invoiceId: unknown) {
  if (typeof invoiceId === 'string' && /^INV-V2-[A-Za-z0-9_-]{3,40}$/.test(invoiceId)) {
    return readOwnerSaleForUpdateV2(db, invoiceId);
  }
  const m = typeof invoiceId === 'string' ? invoiceId.match(INV_ID) : null;
  if (!m) throw new TypeError('Invalid Invoice ID');
  const seq = Number(m[1]);
  if (!db || !await hasTable(db, 'owner_mvp_sale_receipts')) return null;
  const r = await db.prepare(`
    SELECT sequence, product_id, product_name, unit_name, quantity_micro,
           unit_price_paisa, subtotal_paisa, customer_name, customer_phone, created_at_ms
    FROM owner_mvp_sale_receipts WHERE sequence=? LIMIT 1
  `).bind(seq).first();
  if (!r) return null;
  return {
    invoiceId,
    date: dhakaTodayIso(Number(r.created_at_ms || Date.now())),
    customerName: r.customer_name || 'Walk-in',
    customerPhone: r.customer_phone || '',
    grandTotal: Number(r.subtotal_paisa || 0) / 100,
    items: [{
      productId: r.product_id,
      productName: r.product_name,
      unit: r.unit_name,
      quantity: Number(r.quantity_micro || 0) / MICRO,
      unitPrice: Number(r.unit_price_paisa || 0) / 100,
      lineTotal: Number(r.subtotal_paisa || 0) / 100,
    }],
  };
}

export async function updateOwnerSale(
  scope: OwnerOrStaffWriteScopeLike | null | undefined,
  { token, ownerSubject, isStaff = false, invoiceId, payload: rawPayload, nowMs }: { readonly token?: unknown; readonly ownerSubject?: unknown; readonly isStaff?: boolean; readonly invoiceId?: unknown; readonly payload?: unknown; readonly nowMs?: number } = {},
) {
  if (typeof invoiceId === 'string' && /^INV-V2-[A-Za-z0-9_-]{3,40}$/.test(invoiceId)) {
    return updateOwnerSaleV2(scope, { token, ownerSubject, isStaff, invoiceId, payload: rawPayload, nowMs });
  }
  const m = typeof invoiceId === 'string' ? invoiceId.match(INV_ID) : null;
  if (!m || !rawPayload || typeof rawPayload !== 'object' || Array.isArray(rawPayload)) {
    return { status: 'invalid', message: 'Valid invoiceId and update payload are required.' };
  }
  const payload = rawPayload as Record<string, unknown>;
  const reason = cleanText(payload.reason ?? payload.editReason ?? 'Owner edit', 250);
  if (reason === null) return { status: 'invalid', message: 'Invalid reason.' };
  const auth = await authContext(scope, token);
  if (!auth) return { status: 'denied' };
  if (hasImmutableFinancialMutation(payload)) {
    const [gate] = await auth.db.batch<D1QueryResultLike<ReturnsEditsRow>>([auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings)]);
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

  const [ins, gate] = await auth.db.batch<D1QueryResultLike<ReturnsEditsRow>>([
    auth.db.prepare(`
      INSERT INTO owner_transaction_edit_log(log_id, entity_type, entity_id, action, reason_text, payload_json, actor_id, created_at_ms)
      SELECT ?, 'Sale', ?, 'UPDATED', ?, ?, ?, ?
      WHERE ${auth.sql} AND EXISTS(SELECT 1 FROM owner_mvp_sale_receipts WHERE sequence=?)
      RETURNING log_id
    `).bind(logId, invoiceId, reason, JSON.stringify(payload), actorId, now, ...auth.bindings, seq),
    auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings),
  ]);
  if (!ins?.success || !gate?.success) throw new Error('Sale update unavailable');
  if (gate.results?.[0]?.allowed !== 1) return { status: 'denied' };
  if (!ins.results?.length) return { status: 'not-found' };
  return { status: 'updated', invoiceId, logId };
}

// --- Full Sales Returns (9) ---

export async function searchOwnerCustomersForReturn(db: D1DatabaseLike, query: unknown = '') {
  const q = String(query ?? '').trim().toLowerCase();
  if (!await hasTable(db, 'owner_customer_master')) return [];
  const res = await db.prepare(`
    SELECT c.customer_id, p.display_name, p.phone
    FROM owner_customer_master c
    JOIN parties p ON p.party_id=c.party_id
    WHERE c.status='Active' ORDER BY c.customer_id LIMIT 500
  `).all();
  return ((res?.results || []) as readonly ReturnsEditsRow[])
    .map((r) => ({ id: String(r.customer_id || ''), name: String(r.display_name || ''), phone: String(r.phone || '') }))
    .filter((r) => !q || r.name.toLowerCase().includes(q) || r.phone.includes(q) || r.id.toLowerCase().includes(q))
    .slice(0, 50);
}

const ANY_INV_ID = /^[A-Za-z0-9_-]{4,48}$/;
const ALLOWED_SALES_REFUND_METHODS = new Set(['Cash', 'Bank', 'Mobile Banking', 'Store Credit']);

function buildInvoiceCautions({ invoiceId, totalPaisa, paidPaisa, duePaisa, paymentMethod }: { readonly invoiceId: string; readonly totalPaisa: number; readonly paidPaisa: number; readonly duePaisa: number; readonly paymentMethod: string }) {
  const cautions = [];
  const total = Math.round(Number(totalPaisa || 0)) / 100;
  const paid = Math.round(Number(paidPaisa || 0)) / 100;
  const due = Math.round(Number(duePaisa || 0)) / 100;
  if (duePaisa > 0 && paidPaisa <= 0) {
    cautions.push({
      code: 'INVOICE_FULL_DUE',
      invoiceId,
      total,
      paid,
      due,
      message: `Invoice ${invoiceId} has full due (unpaid ৳${due}). Do you want to continue return?`,
    });
  } else if (duePaisa > 0 && paidPaisa > 0) {
    cautions.push({
      code: 'INVOICE_PARTIAL_DUE',
      invoiceId,
      total,
      paid,
      due,
      message: `Invoice ${invoiceId} has partial due (paid ৳${paid}, due ৳${due}). Do you want to continue return?`,
    });
  }
  if (paymentMethod === 'Multiple') {
    cautions.push({
      code: 'INVOICE_SPLIT_PAYMENT',
      invoiceId,
      total,
      paid,
      due,
      message: `Invoice ${invoiceId} was settled with split payments.`,
    });
  }
  return cautions;
}

function normalizeReturnRefundMethod(rawMethod: unknown): string | null {
  if (rawMethod === undefined || rawMethod === null || rawMethod === '') return 'Cash';
  if (typeof rawMethod !== 'string' || !ALLOWED_SALES_REFUND_METHODS.has(rawMethod)) return null;
  if (rawMethod === 'Store Credit') return 'Store Credit';
  if (rawMethod === 'Bank' || rawMethod === 'Mobile Banking') return 'Bank';
  return 'Cash';
}

export async function readOwnerCustomerInvoicesForReturn(db: D1DatabaseLike, customerId: unknown) {
  if (typeof customerId !== 'string' || !CUS_ID.test(customerId)) throw new TypeError('Invalid Customer ID');
  if (!await hasTable(db, 'owner_customer_master')) return [];
  const cus = await db.prepare(`
    SELECT p.phone FROM owner_customer_master c JOIN parties p ON p.party_id=c.party_id WHERE c.customer_id=? LIMIT 1
  `).bind(customerId).first();
  const targetPhone = cus?.phone ? String(cus.phone).replace(/\D/g, '') : '';

  const hasV1 = await hasTable(db, 'owner_mvp_sale_receipts');
  const hasV2 = await hasTable(db, 'owner_v2_sales');
  const hasSingleRet = await hasTable(db, 'owner_mvp_sale_return_receipts');
  const hasBatchRet = await hasTable(db, 'owner_return_batches');

  // Pre-aggregate prior active returned quantities by (invoiceId, productId)
  const returnedMicroByKey = new Map();
  const addRet = (invId: string, pid: string, qtyMicro: unknown) => {
    const k = `${invId}::${pid}`;
    returnedMicroByKey.set(k, (returnedMicroByKey.get(k) || 0) + Number(qtyMicro || 0));
  };
  if (hasSingleRet) {
    const srRes = await db.prepare(`
      SELECT sale_sequence, product_id, SUM(quantity_micro) AS qty_micro
      FROM owner_mvp_sale_return_receipts GROUP BY sale_sequence, product_id
    `).all();
    for (const r of (srRes?.results || [])) {
      addRet('INV-' + String(r.sale_sequence).padStart(6, '0'), String(r.product_id || ''), r.qty_micro);
    }
  }
  if (hasBatchRet) {
    const rbRes = await db.prepare(`
      SELECT rb.invoice_id, rb.items_json FROM owner_return_batches rb WHERE rb.status='Active'
    `).all();
    for (const rb of (rbRes?.results || [])) {
      try {
        const items = JSON.parse(String(rb.items_json || '[]'));
        if (!Array.isArray(items)) continue;
        for (const it of items) {
          const itemInv = typeof it?.invoiceId === 'string' && it.invoiceId ? it.invoiceId : rb.invoice_id;
          const pid = typeof it?.productId === 'string' ? it.productId : '';
          const q = parseMicroQty(it?.quantity ?? it?.returnQty ?? it?.qty);
          if (itemInv && pid && q !== null) addRet(itemInv, pid, q);
        }
      } catch { /* ignore corrupt legacy rows */ }
    }
  }

  const out = [];
  if (hasV1 && targetPhone) {
    const res = await db.prepare(`
      SELECT sequence, product_id, product_name, quantity_micro, unit_price_paisa, subtotal_paisa, customer_name, customer_phone, created_at_ms
      FROM owner_mvp_sale_receipts ORDER BY sequence DESC LIMIT 200
    `).all();
    for (const r of (res?.results || [])) {
      if (String(r.customer_phone || '').replace(/\D/g, '') !== targetPhone) continue;
      const invId = 'INV-' + String(r.sequence).padStart(6, '0');
      const retMicro = returnedMicroByKey.get(`${invId}::${r.product_id}`) || 0;
      const returnableMicro = Math.max(0, Number(r.quantity_micro || 0) - retMicro);
      out.push({
        invoiceId: invId,
        date: dhakaTodayIso(Number(r.created_at_ms || Date.now())),
        customerName: r.customer_name || '',
        grandTotal: Number(r.subtotal_paisa || 0) / 100,
        total: Number(r.subtotal_paisa || 0) / 100,
        paid: Number(r.subtotal_paisa || 0) / 100,
        due: 0,
        paymentMethod: 'Cash',
        cautions: [],
        items: [{
          productId: r.product_id,
          productName: r.product_name || r.product_id,
          soldQty: Number(r.quantity_micro || 0) / MICRO,
          returnedQty: retMicro / MICRO,
          returnableQty: returnableMicro / MICRO,
          unitPrice: Number(r.unit_price_paisa || 0) / 100,
        }],
      });
    }
  }

  if (hasV2) {
    const v2Res = await db.prepare(`
      SELECT sequence, invoice_id, sale_date, customer_id, customer_name, customer_phone,
             total_paisa, paid_paisa, due_paisa, payment_method
      FROM owner_v2_sales
      WHERE status='Posted'
      ORDER BY sale_date DESC, sequence DESC LIMIT 200
    `).all();
    const matchedV2 = ((v2Res?.results || []) as readonly ReturnsEditsRow[]).filter((r) =>
      r.customer_id === customerId ||
      (targetPhone && String(r.customer_phone || '').replace(/\D/g, '') === targetPhone)
    );
    if (matchedV2.length > 0) {
      const seqs = matchedV2.map((r) => Number(r.sequence || 0));
      const linesRes = await db.prepare(`
        SELECT sale_sequence, product_id, product_name, quantity_micro, unit_price_paisa
        FROM owner_v2_sale_lines
        ORDER BY sale_sequence DESC, line_number ASC LIMIT 2000
      `).all();
      const linesBySeq = new Map();
      for (const l of (linesRes?.results || []) as readonly ReturnsEditsRow[]) {
        if (!seqs.includes(Number(l.sale_sequence || 0))) continue;
        const arr = linesBySeq.get(l.sale_sequence) || [];
        arr.push(l);
        linesBySeq.set(l.sale_sequence, arr);
      }
      for (const r of matchedV2) {
        const byProd = new Map();
        for (const l of (linesBySeq.get(r.sequence) || [])) {
          const cur = byProd.get(l.product_id) || { productId: l.product_id, productName: l.product_name || l.product_id, soldMicro: 0, unitPricePaisa: Number(l.unit_price_paisa || 0) };
          cur.soldMicro += Number(l.quantity_micro || 0);
          byProd.set(l.product_id, cur);
        }
        const items = [...byProd.values()].map(it => {
          const retMicro = returnedMicroByKey.get(`${r.invoice_id}::${it.productId}`) || 0;
          return {
            productId: it.productId,
            productName: it.productName,
            soldQty: it.soldMicro / MICRO,
            returnedQty: retMicro / MICRO,
            returnableQty: Math.max(0, it.soldMicro - retMicro) / MICRO,
            unitPrice: it.unitPricePaisa / 100,
          };
        });
        out.push({
          invoiceId: r.invoice_id,
          date: r.sale_date,
          customerName: r.customer_name || '',
          grandTotal: Number(r.total_paisa || 0) / 100,
          total: Number(r.total_paisa || 0) / 100,
          paid: Number(r.paid_paisa || 0) / 100,
          due: Number(r.due_paisa || 0) / 100,
          paymentMethod: r.payment_method || 'Cash',
          cautions: buildInvoiceCautions({
            invoiceId: String(r.invoice_id || ''),
            totalPaisa: Number(r.total_paisa || 0),
            paidPaisa: Number(r.paid_paisa || 0),
            duePaisa: Number(r.due_paisa || 0),
            paymentMethod: String(r.payment_method || 'Cash'),
          }),
          items,
        });
      }
    }
  }
  return out;
}

export async function completeOwnerReturnBatch(
  scope: OwnerOrStaffWriteScopeLike | null | undefined,
  { token, ownerSubject, payload: rawPayload }: { readonly token?: unknown; readonly ownerSubject?: unknown; readonly payload?: unknown } = {},
) {
  if (!rawPayload || typeof rawPayload !== 'object' || Array.isArray(rawPayload)) {
    return { status: 'invalid', message: 'Invalid sales return payload.' };
  }
  const payload = rawPayload as Record<string, unknown>;
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return { status: 'invalid', message: 'Valid return batch payload is required.' };
  }
  const refundMethod = normalizeReturnRefundMethod(payload.refundMethod);
  if (!refundMethod) {
    return { status: 'invalid', message: 'Unsupported refundMethod. Use Cash, Bank, Mobile Banking, or Store Credit.' };
  }

  // Normalize single-invoice OR multi-invoice (`payload.invoices`) requests into invoice entries
  const invoiceGroups = [];
  if (Array.isArray(payload.invoices) && payload.invoices.length > 0) {
    if (payload.invoices.length > 25) {
      return { status: 'invalid', message: 'Maximum 25 invoices per return batch.' };
    }
    const seenInv = new Set();
    for (const grp of payload.invoices) {
      if (!grp || typeof grp !== 'object' || Array.isArray(grp)) {
        return { status: 'invalid', message: 'Invalid invoice group in return batch.' };
      }
      const invId = typeof grp.invoiceId === 'string' ? grp.invoiceId.trim() : '';
      const parsedGrp = parseReturnItems(grp.items, ['unitRefund', 'unitPrice', 'price']);
      if (!ANY_INV_ID.test(invId) || seenInv.has(invId) || !parsedGrp) {
        return { status: 'invalid', message: 'Each invoice group requires a unique valid invoiceId and unique priced return items.' };
      }
      seenInv.add(invId);
      invoiceGroups.push({ invoiceId: invId, items: parsedGrp.items, totalPaisa: parsedGrp.totalPaisa });
    }
  } else {
    const invId = typeof payload.invoiceId === 'string' ? payload.invoiceId.trim() : '';
    const parsed = parseReturnItems(payload.items, ['unitRefund', 'unitPrice', 'price']);
    if (!ANY_INV_ID.test(invId) || !parsed) {
      return { status: 'invalid', message: 'Valid invoiceId and unique priced return items are required.' };
    }
    invoiceGroups.push({ invoiceId: invId, items: parsed.items, totalPaisa: parsed.totalPaisa });
  }

  const totalPaisa = invoiceGroups.reduce((s, g) => s + g.totalPaisa, 0);
  if (!Number.isSafeInteger(totalPaisa) || totalPaisa <= 0 || totalPaisa > 1_000_000_000_000) {
    return { status: 'invalid', message: 'Return total must be positive.' };
  }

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
  const requireCashSession = refundMethod === 'Cash' ? await isCashSessionRequired(auth.db) : false;
  const hasCashBook = refundMethod === 'Cash' ? await hasTable(auth.db, 'owner_cash_book') : false;
  if (refundMethod === 'Cash' && requireCashSession && !hasCashBook) {
    return { status: 'conflict', message: 'Cash Book table is required for Cash sales return.' };
  }
  const hasCustomerLedger = refundMethod === 'Store Credit' ? await hasTable(auth.db, 'owner_customer_ledger') : false;
  if (refundMethod === 'Store Credit' && !hasCustomerLedger) {
    return { status: 'conflict', message: 'Customer Ledger table is required for Store Credit return.' };
  }

  const hasV1 = await hasTable(auth.db, 'owner_mvp_sale_receipts');
  const hasV2 = await hasTable(auth.db, 'owner_v2_sales');
  const hasSingleReturns = await hasTable(auth.db, 'owner_mvp_sale_return_receipts');
  const hasV2Lots = await hasTable(auth.db, 'owner_v2_stock_lots');
  const hasV1Lots = await hasTable(auth.db, 'owner_mvp_stock_lots');
  const hasSaleLotDraws = await hasTable(auth.db, 'owner_v2_sale_lot_draws');
  const hasReturnRestorations = await hasTable(auth.db, 'owner_return_lot_restorations');

  // Resolve each invoice (V1 or V2) and collect freedom-mode cautions (full due, partial due, split payment)
  const resolvedGroups = [];
  const cautions = [];
  for (const grp of invoiceGroups) {
    const v1Match = grp.invoiceId.match(INV_ID);
    let kind = null;
    let v1Seq = null;
    if (v1Match && hasV1) {
      const seq = Number(v1Match[1]);
      const r1 = await auth.db.prepare(
        'SELECT sequence, subtotal_paisa FROM owner_mvp_sale_receipts WHERE sequence=? LIMIT 1',
      ).bind(seq).first();
      if (r1) {
        kind = 'v1';
        v1Seq = seq;
      }
    }
    if (!kind && hasV2) {
      const r2 = await auth.db.prepare(
        "SELECT sequence, invoice_id, total_paisa, paid_paisa, due_paisa, payment_method FROM owner_v2_sales WHERE invoice_id=? AND status='Posted' LIMIT 1",
      ).bind(grp.invoiceId).first();
      if (r2) {
        kind = 'v2';
        cautions.push(...buildInvoiceCautions({
          invoiceId: String(r2.invoice_id || ''),
          totalPaisa: Number(r2.total_paisa || 0),
          paidPaisa: Number(r2.paid_paisa || 0),
          duePaisa: Number(r2.due_paisa || 0),
          paymentMethod: String(r2.payment_method || 'Cash'),
        }));
      }
    }
    if (!kind) {
      const gate = await auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings).first();
      return gate?.allowed === 1 ? { status: 'not-found', message: `Invoice ${grp.invoiceId} not found.` } : { status: 'denied' };
    }
    resolvedGroups.push({ ...grp, kind, v1Seq });
  }

  // Freedom-mode caution gate: if caller asked for confirmation before posting due/split invoice returns, prompt first
  if (payload.requireCautionConfirmation === true && payload.confirmCaution !== true && cautions.length > 0) {
    const gate = await auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings).first();
    if (gate?.allowed !== 1) return { status: 'denied' };
    return {
      status: 'caution-required',
      cautions,
      message: cautions[0].message,
    };
  }

  const now = Date.now();
  const batchId = nextOwnerRecordId('SRB-', now);
  const actorId = 'google:' + String(ownerSubject || 'owner');
  const invoiceIds = resolvedGroups.map(g => g.invoiceId);
  const batchInvoiceId = invoiceIds.length === 1 ? invoiceIds[0] : 'MULTI';

  const flatItems = [];
  const stockByProduct = new Map();
  for (const grp of resolvedGroups) {
    for (const it of grp.items) {
      flatItems.push({
        invoiceId: grp.invoiceId,
        productId: it.productId,
        quantity: it.quantity,
        unitRefund: it.unitPrice,
        lineTotal: it.lineTotal,
      });
      stockByProduct.set(it.productId, (stockByProduct.get(it.productId) || 0) + it.qtyMicro);
    }
  }
  const itemsJson = JSON.stringify(flatItems);

  // SQL-time returnable quantity guard per (invoiceId, productId) across V1 & V2 and single/multi batches
  const priorBatchQtyForInvProdSql = `COALESCE((
    SELECT SUM(${ITEM_QTY_MICRO_SQL})
    FROM owner_return_batches rb, json_each(rb.items_json) j
    WHERE rb.status='Active'
      AND json_type(rb.items_json)='array' AND json_type(j.value)='object'
      AND COALESCE(json_extract(j.value, '$.invoiceId'), rb.invoice_id) = ?
      AND json_extract(j.value, '$.productId') = ?
  ), 0)`;
  const priorSingleQtySql = hasSingleReturns
    ? `COALESCE((SELECT SUM(sr.quantity_micro) FROM owner_mvp_sale_return_receipts sr WHERE sr.sale_sequence=? AND sr.product_id=?), 0)`
    : `0`;

  const extraConds = [];
  const extraBinds: unknown[] = [];
  for (const grp of resolvedGroups) {
    for (const it of grp.items) {
      extraConds.push(`EXISTS(SELECT 1 FROM products p WHERE p.product_id=? AND p.is_deleted=0)`);
      extraBinds.push(it.productId);
      if (grp.kind === 'v1') {
        extraConds.push(
          `EXISTS(SELECT 1 FROM owner_mvp_sale_receipts r WHERE r.sequence=? AND r.product_id=? AND (r.quantity_micro - (${priorSingleQtySql} + ${priorBatchQtyForInvProdSql})) >= ?)`
        );
        extraBinds.push(grp.v1Seq, it.productId);
        if (hasSingleReturns) extraBinds.push(grp.v1Seq, it.productId);
        extraBinds.push(grp.invoiceId, it.productId, it.qtyMicro);
      } else {
        extraConds.push(
          `EXISTS(SELECT 1 FROM owner_v2_sales s WHERE s.invoice_id=? AND s.status='Posted' AND (COALESCE((SELECT SUM(l.quantity_micro) FROM owner_v2_sale_lines l WHERE l.sale_sequence=s.sequence AND l.product_id=?), 0) - ${priorBatchQtyForInvProdSql}) >= ?)`
        );
        extraBinds.push(grp.invoiceId, it.productId, grp.invoiceId, it.productId, it.qtyMicro);
      }
    }
  }
  if (refundMethod === 'Cash' && requireCashSession) {
    extraConds.push(`EXISTS(SELECT 1 FROM owner_mvp_cash_sessions WHERE status='Open')`);
  } else if (refundMethod === 'Bank') {
    extraConds.push(`EXISTS(SELECT 1 FROM owner_bank_accounts WHERE account_id=? AND status='Active')`);
    extraBinds.push(bankAccountId);
  } else if (refundMethod === 'Store Credit') {
    extraConds.push(`EXISTS(SELECT 1 FROM owner_customer_master WHERE customer_id=? AND status='Active')`);
    extraBinds.push(customerId);
  }

  const stmts = [
    auth.db.prepare(`
      INSERT INTO owner_return_batches(batch_id, invoice_id, return_date, refund_method, total_paisa, items_json, reason_text, status, actor_id, created_at_ms)
      SELECT ?, ?, ?, ?, ?, ?, ?, 'Active', ?, ?
      WHERE ${extraConds.join(' AND ')} AND ${auth.sql}
      RETURNING batch_id
    `).bind(batchId, batchInvoiceId, returnDate, refundMethod, totalPaisa, itemsJson, reason, actorId, now, ...extraBinds, ...auth.bindings),
  ];

  for (const [productId, qtyMicro] of stockByProduct.entries()) {
    stmts.push(
      auth.db.prepare(`
        INSERT INTO owner_mvp_product_stock(product_id, quantity_micro)
        SELECT ?, ?
        WHERE ${auth.sql} AND EXISTS(SELECT 1 FROM owner_return_batches WHERE batch_id=?)
        ON CONFLICT(product_id) DO UPDATE
          SET quantity_micro = owner_mvp_product_stock.quantity_micro + excluded.quantity_micro
      `).bind(productId, qtyMicro, ...auth.bindings, batchId)
    );
  }

  // Restore FIFO stock lots per (invoiceId, productId):
  // Prefer exact lot pinning from `owner_v2_sale_lot_draws` so returned stock (e.g. LOT-101 @ 550)
  // always returns to its exact original lot and cost, falling back to reverse-FIFO only for legacy pre-0039 sales.
  if (hasV2Lots || hasV1Lots) {
    const fallbackUsedByLotKey = new Map<string, number>();
    for (const grp of resolvedGroups) {
      for (const it of grp.items) {
        const saleDraws = hasSaleLotDraws && grp.kind === 'v2'
          ? await readSaleLotDrawsForInvoiceProduct(auth.db, grp.invoiceId, it.productId)
          : [];
        const fallbackCandidates: AvailableLotCandidate[] = [];
        if (saleDraws.length === 0) {
          if (hasV2Lots) {
            const v2Res = await auth.db.prepare(`
              SELECT sequence, received_micro, qty_micro, unit_cost_paisa, purchased_on
              FROM owner_v2_stock_lots
              WHERE product_id=? AND status='Active' AND qty_micro < received_micro
              ORDER BY purchased_on DESC, sequence DESC LIMIT 50
            `).bind(it.productId).all();
            for (const r of v2Res?.results || []) {
              const key = `v2:${Number(r.sequence)}`;
              const alreadyAdded = fallbackUsedByLotKey.get(key) || 0;
              fallbackCandidates.push({
                origin: 'v2',
                sequence: Number(r.sequence),
                productId: it.productId,
                purchasedOn: String(r.purchased_on || ''),
                receivedMicro: Number(r.received_micro || 0),
                qtyMicro: Math.min(Number(r.received_micro || 0), Number(r.qty_micro || 0) + alreadyAdded),
                unitCostPaisa: Number(r.unit_cost_paisa || 0),
                unitSellPaisa: 0,
              });
            }
          }
          if (hasV1Lots) {
            const v1Res = await auth.db.prepare(`
              SELECT sequence, received_micro, qty_micro, unit_cost_paisa, purchased_on
              FROM owner_mvp_stock_lots
              WHERE product_id=? AND qty_micro < received_micro
              ORDER BY purchased_on DESC, sequence DESC LIMIT 50
            `).bind(it.productId).all();
            for (const r of v1Res?.results || []) {
              const key = `v1:${Number(r.sequence)}`;
              const alreadyAdded = fallbackUsedByLotKey.get(key) || 0;
              fallbackCandidates.push({
                origin: 'v1',
                sequence: Number(r.sequence),
                productId: it.productId,
                purchasedOn: String(r.purchased_on || ''),
                receivedMicro: Number(r.received_micro || 0),
                qtyMicro: Math.min(Number(r.received_micro || 0), Number(r.qty_micro || 0) + alreadyAdded),
                unitCostPaisa: Number(r.unit_cost_paisa || 0),
                unitSellPaisa: 0,
              });
            }
          }
        }
        const plan = planExactReturnLotRestorations(saleDraws, it.qtyMicro, fallbackCandidates);
        for (const step of plan) {
          const lotKey = `${step.lotOrigin}:${step.lotSequence}`;
          if (!step.exactPinned) {
            fallbackUsedByLotKey.set(lotKey, (fallbackUsedByLotKey.get(lotKey) || 0) + step.restoreMicro);
          }
          if (step.lotOrigin === 'v2' && hasV2Lots) {
            stmts.push(
              auth.db.prepare(`
                UPDATE owner_v2_stock_lots
                SET qty_micro = MIN(received_micro, qty_micro + ?)
                WHERE sequence=? AND status='Active' AND ${auth.sql}
                  AND EXISTS(SELECT 1 FROM owner_return_batches WHERE batch_id=?)
              `).bind(step.restoreMicro, step.lotSequence, ...auth.bindings, batchId)
            );
          } else if (step.lotOrigin === 'v1' && hasV1Lots) {
            stmts.push(
              auth.db.prepare(`
                UPDATE owner_mvp_stock_lots
                SET qty_micro = MIN(received_micro, qty_micro + ?)
                WHERE sequence=? AND ${auth.sql}
                  AND EXISTS(SELECT 1 FROM owner_return_batches WHERE batch_id=?)
              `).bind(step.restoreMicro, step.lotSequence, ...auth.bindings, batchId)
            );
          }
          if (hasSaleLotDraws && step.saleDrawSequence > 0) {
            stmts.push(
              auth.db.prepare(`
                UPDATE owner_v2_sale_lot_draws
                SET returned_micro = MIN(qty_micro, returned_micro + ?)
                WHERE sequence=? AND ${auth.sql}
                  AND EXISTS(SELECT 1 FROM owner_return_batches WHERE batch_id=?)
              `).bind(step.restoreMicro, step.saleDrawSequence, ...auth.bindings, batchId)
            );
          }
          if (hasReturnRestorations) {
            stmts.push(
              auth.db.prepare(`
                INSERT INTO owner_return_lot_restorations(
                  batch_id, invoice_id, product_id, sale_draw_sequence,
                  lot_origin, lot_sequence, qty_micro, unit_cost_paisa, status, created_at_ms
                )
                SELECT ?, ?, ?, ?, ?, ?, ?, ?, 'Active', ?
                WHERE ${auth.sql} AND EXISTS(SELECT 1 FROM owner_return_batches WHERE batch_id=?)
              `).bind(
                batchId, grp.invoiceId, it.productId, step.saleDrawSequence,
                step.lotOrigin, step.lotSequence, step.restoreMicro, step.unitCostPaisa,
                now, ...auth.bindings, batchId
              )
            );
          }
        }
      }
    }
  }

  if (refundMethod === 'Cash' && hasCashBook) {
    const cashEntryId = nextOwnerRecordId('CSH-', now);
    stmts.push(
      auth.db.prepare(`
        INSERT INTO owner_cash_book(
          entry_id, operation_id, cash_sequence, entry_date, source_module, source_id,
          debit_paisa, credit_paisa, description_text, notes_text, actor_id, created_at_ms
        )
        SELECT ?, NULL, s.sequence, ?, 'Sales Return Batch', ?, ?, 0, ?, ?, ?, ?
        FROM owner_mvp_cash_sessions s
        WHERE s.status='Open' AND ${auth.sql}
          AND EXISTS(SELECT 1 FROM owner_return_batches WHERE batch_id=?)
        ORDER BY s.sequence DESC LIMIT 1
      `).bind(cashEntryId, returnDate, batchId, totalPaisa, 'Sales return ' + batchInvoiceId, reason, actorId, now, ...auth.bindings, batchId)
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
        WHERE ${auth.sql} AND EXISTS(SELECT 1 FROM owner_return_batches WHERE batch_id=?)
      `).bind(bankEntryId, bankAccountId, returnDate, totalPaisa, batchId, 'Sales return ' + batchInvoiceId, reason, actorId, now, ...auth.bindings, batchId),
      auth.db.prepare(`
        UPDATE owner_bank_accounts
        SET current_balance_paisa = current_balance_paisa - ?
        WHERE account_id=? AND status='Active' AND ${auth.sql}
          AND EXISTS(SELECT 1 FROM owner_bank_book WHERE entry_id=?)
      `).bind(totalPaisa, bankAccountId, ...auth.bindings, bankEntryId)
    );
  } else if (refundMethod === 'Store Credit') {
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
        WHERE ${auth.sql} AND EXISTS(SELECT 1 FROM owner_return_batches WHERE batch_id=?)
      `).bind(cusEntryId, customerId, returnDate, totalPaisa, batchInvoiceId, scNotes, actorId, now, ...auth.bindings, batchId)
    );
  }

  stmts.push(
    auth.db.prepare(`
      SELECT ${auth.sql} AS allowed,
        EXISTS(SELECT 1 FROM owner_mvp_cash_sessions WHERE status='Open') AS session_ok,
        EXISTS(SELECT 1 FROM owner_bank_accounts WHERE account_id=? AND status='Active') AS bank_ok
    `).bind(...auth.bindings, bankAccountId)
  );

  let results;
  try {
    results = await auth.db.batch<D1QueryResultLike<ReturnsEditsRow>>(stmts);
  } catch (err) {
    const msg = (err instanceof Error ? err.message : String(err ?? ''));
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
    if (refundMethod === 'Cash' && requireCashSession && gateRow.session_ok === 0) {
      return { status: 'session-required', message: 'Start Day before processing a Cash sales return.' };
    }
    if (refundMethod === 'Bank' && gateRow.bank_ok === 0) {
      return { status: 'conflict', message: 'Selected bank account is inactive or missing.' };
    }
    return { status: 'conflict', message: 'Return exceeds returnable quantity or references invalid product.' };
  }
  return { status: 'created', batchId, totalAmount: totalPaisa / 100, invoiceIds, cautions };
}

export async function readOwnerReturnHistory(db: D1DatabaseLike) {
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
        totalAmount: Number(r.total_paisa || 0) / 100,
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
        totalAmount: Number(r.total_paisa || 0) / 100,
        reason: r.reason_text || '',
        kind: 'Batch',
      });
    }
  }
  return rows;
}

export async function readOwnerReturnDetail(db: D1DatabaseLike, returnId: unknown) {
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
    quantity: Number(r.quantity_micro || 0) / MICRO,
    unitRefund: Number(r.unit_refund_paisa || 0) / 100,
    totalAmount: Number(r.total_paisa || 0) / 100,
    date: r.return_date,
    reason: r.reason_text || '',
    notes: r.notes_text || '',
  };
}

export async function readOwnerReturnBatchDetail(db: D1DatabaseLike, batchId: unknown) {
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
    totalAmount: Number(r.total_paisa || 0) / 100,
    items: JSON.parse(String(r.items_json || '[]')),
    reason: r.reason_text || '',
    status: r.status,
  };
}

export async function updateOwnerSalesReturn(
  scope: OwnerOrStaffWriteScopeLike | null | undefined,
  { token, ownerSubject, payload: rawPayload }: { readonly token?: unknown; readonly ownerSubject?: unknown; readonly payload?: unknown } = {},
) {
  if (!rawPayload || typeof rawPayload !== 'object' || Array.isArray(rawPayload)) {
    return { status: 'invalid', message: 'Valid returnId is required.' };
  }
  const payload = rawPayload as Record<string, unknown>;
  const returnId = payload.returnId;
  if (typeof returnId !== 'string' || !RET_ID.test(returnId)) return { status: 'invalid', message: 'Valid returnId is required.' };
  const reason = cleanText(payload?.reason ?? 'Owner edit', 250);
  if (reason === null) return { status: 'invalid', message: 'Invalid reason.' };
  const auth = await authContext(scope, token);
  if (!auth) return { status: 'denied' };
  if (hasImmutableFinancialMutation(payload)) {
    const [gate] = await auth.db.batch<D1QueryResultLike<ReturnsEditsRow>>([auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings)]);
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
        WHERE ${auth.sql}
          AND EXISTS(SELECT 1 FROM owner_return_batches WHERE batch_id=? AND status='Active')
        RETURNING log_id
      `).bind(logId, returnId, reason, JSON.stringify(payload), actorId, now, ...auth.bindings, returnId),
      auth.db.prepare(`
        UPDATE owner_return_batches SET reason_text=?
        WHERE batch_id=? AND status='Active' AND ${auth.sql}
          AND EXISTS(SELECT 1 FROM owner_transaction_edit_log WHERE log_id=?)
      `).bind(reason, returnId, ...auth.bindings, logId)
    );
  } else {
    const rm = returnId.match(/^RET-([0-9]{6,})$/);
    if (!rm) {
      const [gate] = await auth.db.batch<D1QueryResultLike<ReturnsEditsRow>>([auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings)]);
      return gate?.results?.[0]?.allowed === 1 ? { status: 'not-found' } : { status: 'denied' };
    }
    const seq = Number(rm[1]);
    stmts.push(
      auth.db.prepare(`
        INSERT INTO owner_transaction_edit_log(log_id, entity_type, entity_id, action, reason_text, payload_json, actor_id, created_at_ms)
        SELECT ?, 'SalesReturn', ?, 'UPDATED', ?, ?, ?, ?
        WHERE ${auth.sql}
          AND EXISTS(SELECT 1 FROM owner_mvp_sale_return_receipts WHERE sequence=?)
        RETURNING log_id
      `).bind(logId, returnId, reason, JSON.stringify(payload), actorId, now, ...auth.bindings, seq)
    );
  }
  stmts.push(auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings));

  const results = await auth.db.batch<D1QueryResultLike<ReturnsEditsRow>>(stmts);
  if (results.some(r => r?.success !== true)) throw new Error('Sales return update unavailable');
  const gate = results[results.length - 1];
  if (gate.results?.[0]?.allowed !== 1) return { status: 'denied' };
  if (!results[0]?.results?.length) return { status: 'not-found' };
  return { status: 'updated', returnId, logId };
}

export async function deleteOwnerSalesReturn(
  scope: OwnerOrStaffWriteScopeLike | null | undefined,
  { token, ownerSubject, returnId, reason = '' }: { readonly token?: unknown; readonly ownerSubject?: unknown; readonly returnId?: unknown; readonly reason?: unknown } = {},
) {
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
    const allowedRow = await auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings).first();
    if (allowedRow?.allowed !== 1) return { status: 'denied' };
    return { status: 'conflict', message: 'Immutable MVP sales return receipts cannot be deleted.' };
  }

  const batch = await auth.db.prepare(`
    SELECT batch_id, invoice_id, return_date, refund_method, total_paisa, items_json, status, created_at_ms
    FROM owner_return_batches WHERE batch_id=? LIMIT 1
  `).bind(returnId).first();
  if (!batch) {
    const allowedRow = await auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings).first();
    if (allowedRow?.allowed !== 1) return { status: 'denied' };
    return { status: 'not-found' };
  }
  if (batch.status !== 'Active') {
    const allowedRow = await auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings).first();
    if (allowedRow?.allowed !== 1) return { status: 'denied' };
    return { status: 'conflict', message: 'Sales return batch was already deleted.' };
  }

  const parsedItems = [];
  let itemsValid = true;
  try {
    const raw = JSON.parse(String(batch.items_json || '[]'));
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
    const allowedRow = await auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings).first();
    if (allowedRow?.allowed !== 1) return { status: 'denied' };
    return { status: 'conflict', message: 'Corrupt or empty return batch items; stock reversal aborted.' };
  }

  const totalPaisa = Number(batch.total_paisa || 0);
  const isCash = batch.refund_method === 'Cash';
  const isBank = batch.refund_method === 'Bank';
  const isStoreCredit = batch.refund_method === 'Store Credit';
  const requireCashSession = isCash ? await isCashSessionRequired(auth.db) : false;
  const hasCashBook = isCash ? await hasTable(auth.db, 'owner_cash_book') : false;
  if (isCash && requireCashSession && totalPaisa > 0 && !hasCashBook) {
    const allowedRow = await auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings).first();
    if (allowedRow?.allowed !== 1) return { status: 'denied' };
    return { status: 'conflict', message: 'Cash Book table is required to reverse a Cash sales return.' };
  }
  const hasCustomerLedger = isStoreCredit ? await hasTable(auth.db, 'owner_customer_ledger') : false;
  if (isStoreCredit && totalPaisa > 0 && !hasCustomerLedger) {
    const allowedRow = await auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings).first();
    if (allowedRow?.allowed !== 1) return { status: 'denied' };
    return { status: 'conflict', message: 'Customer Ledger table is required to reverse a Store Credit return.' };
  }
  const origBank = isBank && await hasTable(auth.db, 'owner_bank_book')
    ? await auth.db.prepare(`
        SELECT entry_id, bank_account_id FROM owner_bank_book
        WHERE reference_text=? AND entry_type='Sales Return Batch' AND is_reversed=0 LIMIT 1
      `).bind(returnId).first()
    : null;
  const hasV2Lots = await hasTable(auth.db, 'owner_v2_stock_lots');
  const hasV1Lots = await hasTable(auth.db, 'owner_mvp_stock_lots');
  const hasReturnRestorations = await hasTable(auth.db, 'owner_return_lot_restorations');
  const hasSaleLotDraws = await hasTable(auth.db, 'owner_v2_sale_lot_draws');
  const exactRestorations = hasReturnRestorations
    ? (await auth.db.prepare(`
        SELECT sequence, sale_draw_sequence, lot_origin, lot_sequence, qty_micro
        FROM owner_return_lot_restorations
        WHERE batch_id=? AND status='Active'
        ORDER BY sequence ASC
      `).bind(returnId).all())?.results || []
    : [];

  const stockByProduct = new Map();
  for (const it of parsedItems) {
    stockByProduct.set(it.productId, (stockByProduct.get(it.productId) || 0) + it.qtyMicro);
  }

  const updConds = [`batch_id=?`, `status='Active'`];
  const updBinds = [returnId];
  for (const [productId, qtyMicro] of stockByProduct.entries()) {
    updConds.push(`EXISTS(SELECT 1 FROM owner_mvp_product_stock s WHERE s.product_id=? AND s.quantity_micro >= ?)`);
    updBinds.push(productId, qtyMicro);
  }
  if (isCash && requireCashSession) {
    updConds.push(`EXISTS(SELECT 1 FROM owner_mvp_cash_sessions WHERE status='Open')`);
  }
  updConds.push(auth.sql);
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
      WHERE ${auth.sql}
        AND EXISTS(SELECT 1 FROM owner_return_batches WHERE batch_id=? AND status='Deleted')
        AND NOT EXISTS(SELECT 1 FROM owner_transaction_edit_log WHERE entity_type='SalesReturn' AND entity_id=? AND action='DELETED')
      RETURNING log_id
    `).bind(logId, returnId, cleanReason, actorId, now, ...auth.bindings, returnId, returnId),
  ];

  const logGuard = `EXISTS(SELECT 1 FROM owner_transaction_edit_log WHERE log_id=?)`;
  for (const [productId, qtyMicro] of stockByProduct.entries()) {
    stmts.push(
      auth.db.prepare(`
        UPDATE owner_mvp_product_stock
        SET quantity_micro = quantity_micro - ?
        WHERE product_id=? AND quantity_micro >= ? AND ${auth.sql} AND ${logGuard}
      `).bind(qtyMicro, productId, qtyMicro, ...auth.bindings, logId)
    );
  }

  // Deduct restored FIFO stock lots symmetrically on sales return delete:
  // Prefer exact `owner_return_lot_restorations` rows when present, else FIFO fallback for legacy pre-0039 batches.
  if (exactRestorations.length > 0) {
    stmts.push(
      auth.db.prepare(`
        UPDATE owner_return_lot_restorations
        SET status='Deleted'
        WHERE batch_id=? AND status='Active' AND ${auth.sql} AND ${logGuard}
      `).bind(returnId, ...auth.bindings, logId)
    );
    for (const r of exactRestorations) {
      const deductMicro = Number(r.qty_micro || 0);
      if (deductMicro <= 0) continue;
      if (r.lot_origin === 'v2' && hasV2Lots) {
        stmts.push(
          auth.db.prepare(`
            UPDATE owner_v2_stock_lots
            SET qty_micro = MAX(0, qty_micro - ?)
            WHERE sequence=? AND status='Active' AND ${auth.sql} AND ${logGuard}
          `).bind(deductMicro, r.lot_sequence, ...auth.bindings, logId)
        );
      } else if (r.lot_origin === 'v1' && hasV1Lots) {
        stmts.push(
          auth.db.prepare(`
            UPDATE owner_mvp_stock_lots
            SET qty_micro = MAX(0, qty_micro - ?)
            WHERE sequence=? AND ${auth.sql} AND ${logGuard}
          `).bind(deductMicro, r.lot_sequence, ...auth.bindings, logId)
        );
      }
      if (hasSaleLotDraws && Number(r.sale_draw_sequence || 0) > 0) {
        stmts.push(
          auth.db.prepare(`
            UPDATE owner_v2_sale_lot_draws
            SET returned_micro = MAX(0, returned_micro - ?)
            WHERE sequence=? AND ${auth.sql} AND ${logGuard}
          `).bind(deductMicro, r.sale_draw_sequence, ...auth.bindings, logId)
        );
      }
    }
  } else if (hasV2Lots || hasV1Lots) {
    for (const [productId, qtyMicro] of stockByProduct.entries()) {
      const lots: (ReturnsEditsRow & { readonly origin: 'v1' | 'v2' })[] = [];
      if (hasV1Lots) {
        const v1Res = await auth.db.prepare(`
          SELECT sequence, qty_micro, purchased_on
          FROM owner_mvp_stock_lots
          WHERE product_id=? AND qty_micro > 0
          ORDER BY purchased_on ASC, sequence ASC LIMIT 50
        `).bind(productId).all();
        for (const r of v1Res?.results || []) lots.push({ ...r, origin: 'v1' });
      }
      if (hasV2Lots) {
        const v2Res = await auth.db.prepare(`
          SELECT sequence, qty_micro, purchased_on
          FROM owner_v2_stock_lots
          WHERE product_id=? AND status='Active' AND qty_micro > 0
          ORDER BY purchased_on ASC, sequence ASC LIMIT 50
        `).bind(productId).all();
        for (const r of v2Res?.results || []) lots.push({ ...r, origin: 'v2' });
      }
      lots.sort((a, b) => {
        const d = String(a.purchased_on || '').localeCompare(String(b.purchased_on || ''));
        if (d !== 0) return d;
        if (a.origin !== b.origin) return a.origin === 'v1' ? -1 : 1;
        return Number(a.sequence || 0) - Number(b.sequence || 0);
      });
      let remaining = qtyMicro;
      for (const lot of lots) {
        if (remaining <= 0) break;
        const take = Math.min(remaining, Number(lot.qty_micro || 0));
        if (take <= 0) continue;
        remaining -= take;
        if (lot.origin === 'v2') {
          stmts.push(
            auth.db.prepare(`
              UPDATE owner_v2_stock_lots
              SET qty_micro = MAX(0, qty_micro - ?)
              WHERE sequence=? AND status='Active' AND ${auth.sql} AND ${logGuard}
            `).bind(take, lot.sequence, ...auth.bindings, logId)
          );
        } else {
          stmts.push(
            auth.db.prepare(`
              UPDATE owner_mvp_stock_lots
              SET qty_micro = MAX(0, qty_micro - ?)
              WHERE sequence=? AND ${auth.sql} AND ${logGuard}
            `).bind(take, lot.sequence, ...auth.bindings, logId)
          );
        }
      }
    }
  }

  if (isCash && totalPaisa > 0 && hasCashBook) {
    const cashEntryId = nextOwnerRecordId('CSH-', now);
    stmts.push(
      auth.db.prepare(`
        INSERT INTO owner_cash_book(
          entry_id, operation_id, cash_sequence, entry_date, source_module, source_id,
          debit_paisa, credit_paisa, description_text, notes_text, actor_id, created_at_ms
        )
        SELECT ?, NULL, s.sequence, ?, 'Return Reversal', ?, 0, ?, ?, ?, ?, ?
        FROM owner_mvp_cash_sessions s
        WHERE s.status='Open' AND ${auth.sql} AND ${logGuard}
        ORDER BY s.sequence DESC LIMIT 1
      `).bind(cashEntryId, today, returnId, totalPaisa, 'Sales return delete ' + returnId, cleanReason, actorId, now, ...auth.bindings, logId)
    );
  } else if (origBank && totalPaisa > 0) {
    const revId = nextOwnerRecordId('BKE-REV-', now);
    stmts.push(
      auth.db.prepare(`
        UPDATE owner_bank_book SET is_reversed=1
        WHERE entry_id=? AND is_reversed=0 AND ${auth.sql} AND ${logGuard}
      `).bind(origBank.entry_id, ...auth.bindings, logId),
      auth.db.prepare(`
        INSERT INTO owner_bank_book(
          entry_id, bank_account_id, entry_date, entry_type, debit_paisa, credit_paisa,
          reference_text, description_text, notes_text, reversal_of, actor_id, created_at_ms
        )
        SELECT ?, ?, ?, 'Return Reversal', 0, ?, ?, ?, ?, ?, ?, ?
        WHERE ${auth.sql} AND ${logGuard}
      `).bind(revId, origBank.bank_account_id, today, totalPaisa, returnId, 'Sales return delete ' + returnId, cleanReason, origBank.entry_id, actorId, now, ...auth.bindings, logId),
      auth.db.prepare(`
        UPDATE owner_bank_accounts
        SET current_balance_paisa = current_balance_paisa + ?
        WHERE account_id=? AND ${auth.sql} AND EXISTS(SELECT 1 FROM owner_bank_book WHERE entry_id=?)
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
        ) AND status='Active' AND ${auth.sql} AND ${logGuard}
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
        WHERE ${auth.sql} AND ${logGuard}
      `).bind(delId, returnId, batch.return_date || today, totalPaisa, batch.invoice_id || returnId, cleanReason, JSON.stringify(batch), actorId, now, ...auth.bindings, logId)
    );
  }

  stmts.push(
    auth.db.prepare(`
      SELECT ${auth.sql} AS allowed,
        EXISTS(SELECT 1 FROM owner_mvp_cash_sessions WHERE status='Open') AS session_ok
    `).bind(...auth.bindings)
  );

  const results = await auth.db.batch<D1QueryResultLike<ReturnsEditsRow>>(stmts);
  if (results.some(r => r?.success !== true)) throw new Error('Sales return delete unavailable');
  const gateRow = results[results.length - 1]?.results?.[0];
  if (gateRow?.allowed !== 1) return { status: 'denied' };
  if (!results[0]?.results?.length) {
    if (isCash && requireCashSession && gateRow.session_ok === 0) {
      return { status: 'session-required', message: 'Start Day before deleting a Cash sales return.' };
    }
    return { status: 'conflict', message: 'Insufficient stock to reverse return or batch already deleted.' };
  }
  return { status: 'deleted', returnId, logId };
}
