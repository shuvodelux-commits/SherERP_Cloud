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
  computePurchaseReturnSplit,
} from './m05-purchase-landed-cost-engine.ts';
import {
  readOwnerSaleForUpdateV2,
  updateOwnerSaleV2,
} from './m06-owner-sale-edit-and-customer-rules.ts';
import {
  formatTileSpecRow,
  computeOwnerTileLine,
} from '../modules/m05-owner-tile-calculator.ts';
import {
  calculateDeliveryReturnDeductionPaisa,
  calculateProratedReturnLinePaisa,
  type DeliveryCostMode,
  type VendorReturnMode,
} from './m06-sales-returns-delivery-engine.ts';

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

interface ParsedReturnPaymentLeg {
  readonly method: string;
  readonly isCash: boolean;
  readonly bankAccountId: string;
  readonly amountPaisa: number;
}

interface ParsedReturnPaymentsSummary {
  readonly cashPaisa: number;
  readonly bankPaisa: number;
  readonly totalPaisa: number;
  readonly bankLegs: readonly ParsedReturnPaymentLeg[];
  readonly uniqueBankIds: readonly string[];
}

function parseReturnPaymentLegs(
  rawPayments: unknown,
):
  | { readonly ok: true; readonly summary: ParsedReturnPaymentsSummary }
  | { readonly ok: false; readonly status: 'invalid' | 'conflict'; readonly code?: string; readonly message: string } {
  if (!Array.isArray(rawPayments) || rawPayments.length === 0 || rawPayments.length > 20) {
    return { ok: false, status: 'invalid', message: 'Provide 1 to 20 return payment legs.' };
  }
  let cashPaisa = 0;
  let bankPaisa = 0;
  const bankLegs: ParsedReturnPaymentLeg[] = [];
  for (const raw of rawPayments) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return { ok: false, status: 'invalid', message: 'Invalid return payment leg.' };
    }
    const r = raw as Record<string, unknown>;
    const rawMethod = cleanText(r.method ?? r.paymentMethod ?? 'Cash', 40);
    const amountPaisa = parseNonNegPaisa(r.amount);
    if (!rawMethod || amountPaisa === null || amountPaisa <= 0) {
      return { ok: false, status: 'invalid', message: 'Each return payment leg requires a method and positive amount.' };
    }
    const isCash = rawMethod.toLowerCase() === 'cash';
    if (isCash) {
      cashPaisa += amountPaisa;
    } else {
      const bankAccountId = cleanText(r.bankAccountId ?? '', 40);
      if (bankAccountId === null || !BANK_ID.test(bankAccountId)) {
        return {
          ok: false,
          status: 'conflict',
          code: 'ACTIVE_BANK_ACCOUNT_REQUIRED',
          message: 'Valid active bank/MFS account is required for non-cash return leg.',
        };
      }
      bankPaisa += amountPaisa;
      bankLegs.push({ method: rawMethod, isCash: false, bankAccountId, amountPaisa });
    }
  }
  const totalPaisa = cashPaisa + bankPaisa;
  if (!Number.isSafeInteger(totalPaisa) || totalPaisa <= 0 || totalPaisa > 1_000_000_000_000) {
    return { ok: false, status: 'invalid', message: 'Return payment total must be positive.' };
  }
  return {
    ok: true,
    summary: {
      cashPaisa,
      bankPaisa,
      totalPaisa,
      bankLegs,
      uniqueBankIds: Array.from(new Set(bankLegs.map((l) => l.bankAccountId))),
    },
  };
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
  { token, ownerSubject, isStaff = false, purchaseId, expectedVersion, payload: rawPayload }: { readonly token?: unknown; readonly ownerSubject?: unknown; readonly isStaff?: boolean; readonly purchaseId?: unknown; readonly expectedVersion?: unknown; readonly payload?: unknown } = {},
) {
  if (typeof purchaseId === 'string' && /^PUR-V2-[A-Za-z0-9_-]{3,40}$/.test(purchaseId)) {
    return updateOwnerPurchaseV2(scope, { token, ownerSubject, isStaff, purchaseId, expectedVersion, payload: rawPayload });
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
const ALLOWED_PURCHASE_REFUND_METHODS = new Set(['Supplier Credit', 'Supplier Advance', 'Cash', 'Bank', 'Mobile Banking']);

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
  const hasSplitPayments = Array.isArray(payload.payments) && payload.payments.length > 0;
  let splitPay: ParsedReturnPaymentsSummary | null = null;
  if (hasSplitPayments) {
    const parsedLegs = parseReturnPaymentLegs(payload.payments);
    if (!parsedLegs.ok) {
      return {
        status: parsedLegs.status,
        ...(parsedLegs.code ? { code: parsedLegs.code } : {}),
        message: parsedLegs.message,
      };
    }
    splitPay = parsedLegs.summary;
  }
  if (!hasSplitPayments && rawMethod !== undefined && rawMethod !== null && rawMethod !== '' && (typeof rawMethod !== 'string' || !ALLOWED_PURCHASE_REFUND_METHODS.has(rawMethod))) {
    return { status: 'invalid', message: 'Invalid refundMethod. Allowed: Supplier Credit, Supplier Advance, Cash, Bank, Mobile Banking.' };
  }
  const refundMethod = splitPay
    ? (splitPay.bankPaisa > 0 ? 'Bank' : 'Cash')
    : (rawMethod === 'Cash'
        ? 'Cash'
        : (rawMethod === 'Bank' || rawMethod === 'Mobile Banking' ? 'Bank' : 'Supplier Credit'));
  const bankAccountId = splitPay
    ? (splitPay.bankLegs[0]?.bankAccountId || '')
    : (refundMethod === 'Bank' ? cleanText(payload?.bankAccountId ?? '', 40) : '');
  const returnDate = typeof payload.date === 'string' && DATE_RE.test(payload.date) ? payload.date : dhakaTodayIso();
  const reason = cleanText(payload.reason ?? '', 250);
  const notes = cleanText(payload.notes ?? '', 250);
  const rawOpId = payload.operationId !== undefined && payload.operationId !== null && payload.operationId !== ''
    ? cleanText(payload.operationId, 64)
    : '';
  if (reason === null || notes === null || bankAccountId === null || rawOpId === null) {
    return { status: 'invalid', message: 'Invalid reason, notes, operationId, or bankAccountId.' };
  }
  if (rawOpId && !/^[A-Za-z0-9_.:-]{8,64}$/.test(rawOpId)) {
    return { status: 'invalid', message: 'Invalid operationId format.' };
  }
  if (!splitPay && refundMethod === 'Bank' && !BANK_ID.test(bankAccountId)) {
    return { status: 'invalid', message: 'Valid active bank account is required for Bank purchase return.' };
  }
  const supplierReimbursesLandedCost = payload.supplierReimbursesLandedCost === true;

  const auth = await authContext(scope, token);
  if (!auth) return { status: 'denied' };
  const [preAuthPr] = await auth.db.batch<D1QueryResultLike<ReturnsEditsRow>>([
    auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings),
  ]);
  if (preAuthPr?.results?.[0]?.allowed !== 1) return { status: 'denied' };

  const now = Date.now();
  const returnId = nextOwnerRecordId('PRT-', now);
  const actorId = 'google:' + String(ownerSubject || 'owner');

  if (isV2) {
    if (!await hasTable(auth.db, 'owner_v2_purchases')) return { status: 'not-found' };
    const hasPrExt = await hasTable(auth.db, 'owner_purchase_return_extensions');
    if (rawOpId && hasPrExt) {
      const priorExt = await auth.db.prepare(`
        SELECT e.return_id, e.purchase_id, e.due_reduced_paisa, e.excess_refund_paisa,
               e.supplier_invoice_credit_paisa, e.landed_cost_reversed_paisa, pr.total_paisa
        FROM owner_purchase_return_extensions e
        JOIN owner_purchase_returns pr ON pr.return_id = e.return_id
        WHERE e.operation_id = ? LIMIT 1
      `).bind(rawOpId).first<ReturnsEditsRow>();
      if (priorExt?.return_id) {
        return {
          status: 'replayed',
          returnId: String(priorExt.return_id),
          purchaseId: String(priorExt.purchase_id || rawPurId),
          totalAmount: Number(priorExt.total_paisa || 0) / 100,
          dueReduced: Number(priorExt.due_reduced_paisa || 0) / 100,
          excessRefund: Number(priorExt.excess_refund_paisa || 0) / 100,
          supplierInvoiceCredit: Number(priorExt.supplier_invoice_credit_paisa || 0) / 100,
          landedCostReversed: Number(priorExt.landed_cost_reversed_paisa || 0) / 100,
          cautions: [],
        };
      }
    }

    const pur = await auth.db.prepare(`
      SELECT sequence, purchase_id, supplier_id, supplier_name, total_paisa, paid_paisa, due_paisa, payment_method, status
      FROM owner_v2_purchases WHERE purchase_id=? LIMIT 1
    `).bind(rawPurId).first();
    if (!pur) return { status: 'not-found' };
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

    // Rule P09: Cap returnable qty strictly at unsold lot.qty_micro for this purchase
    const hasV2Lots = await hasTable(auth.db, 'owner_v2_stock_lots');
    if (hasV2Lots) {
      for (const it of parsed.items) {
        const lotSumRow = await auth.db.prepare(`
          SELECT COALESCE(SUM(qty_micro), 0) AS avail_micro
          FROM owner_v2_stock_lots
          WHERE purchase_sequence = ? AND product_id = ? AND status = 'Active'
        `).bind(pur.sequence, it.productId).first<{ readonly avail_micro?: number }>();
        const availMicro = Number(lotSumRow?.avail_micro || 0);
        if (availMicro < it.qtyMicro) {
          return {
            status: 'conflict',
            code: 'EXCEEDS_UNSOLD_LOT_QTY',
            message: `Cannot return ${it.qtyMicro / MICRO} of ${it.productId}; only ${availMicro / MICRO} unsold units remain in this purchase lot.`,
          };
        }
      }
    }

    // Rule P09: Read landed cost allocations & extra cost payment channels (if 0042 tables exist)
    const hasLineAllocTbl = await hasTable(auth.db, 'owner_v2_purchase_line_cost_allocations');
    const hasExtraCostsTbl = await hasTable(auth.db, 'owner_v2_purchase_extra_costs');
    const lineAllocRows = hasLineAllocTbl
      ? (
          (await auth.db.prepare(`
            SELECT line_number, product_id, qty_micro, base_subtotal_paisa, bill_discount_paisa,
                   allocated_extra_cost_paisa, landed_total_paisa, net_invoice_unit_paisa, effective_unit_cost_paisa
            FROM owner_v2_purchase_line_cost_allocations
            WHERE purchase_sequence = ?
            ORDER BY line_number ASC
          `).bind(pur.sequence).all())?.results || []
        )
      : [];
    const extraCostRows = hasExtraCostsTbl
      ? (
          (await auth.db.prepare(`
            SELECT category, amount_paisa, method, bank_account_id
            FROM owner_v2_purchase_extra_costs
            WHERE purchase_sequence = ? AND status = 'Active'
          `).bind(pur.sequence).all())?.results || []
        )
      : [];
    const totalPurchaseExtraCostPaisa = extraCostRows.reduce((s, r) => s + Number(r.amount_paisa || 0), 0);

    let supplierInvoiceCreditPaisa = totalPaisa;
    let landedCostReversedPaisa = 0;
    const hasLandedOrDiscountAlloc = lineAllocRows.some(
      (r) => Number(r.allocated_extra_cost_paisa || 0) > 0 || Number(r.bill_discount_paisa || 0) > 0,
    );
    if (hasLandedOrDiscountAlloc) {
      let invSum = 0;
      let extraSum = 0;
      for (const it of parsed.items) {
        const matchingAllocs = lineAllocRows.filter((r) => String(r.product_id) === it.productId);
        const totalLineMicro = matchingAllocs.reduce((s, r) => s + Number(r.qty_micro || 0), 0);
        if (totalLineMicro > 0 && it.qtyMicro <= totalLineMicro) {
          const netInvTot = matchingAllocs.reduce(
            (s, r) => s + Math.max(0, Number(r.base_subtotal_paisa || 0) - Number(r.bill_discount_paisa || 0)),
            0,
          );
          const allocExtraTot = matchingAllocs.reduce(
            (s, r) => s + Number(r.allocated_extra_cost_paisa || 0),
            0,
          );
          const sp = computePurchaseReturnSplit({
            returnedMicro: it.qtyMicro,
            lineQtyMicro: totalLineMicro,
            netInvoiceTotalPaisa: netInvTot,
            allocatedExtraCostPaisa: allocExtraTot,
            openSupplierDuePaisa: 0,
            supplierReimbursesLandedCost,
          });
          invSum += sp.supplierInvoiceCreditPaisa;
          extraSum += sp.landedCostReversedPaisa;
        } else {
          invSum += Math.round(it.lineTotal * 100);
        }
      }
      supplierInvoiceCreditPaisa = invSum;
      landedCostReversedPaisa = extraSum;
    }

    // F-04: Cap cumulative landed-cost reversal across partial returns so rounding can never exceed totalPurchaseExtraCostPaisa
    if (hasPrExt && landedCostReversedPaisa > 0) {
      const priorLcRow = await auth.db.prepare(`
        SELECT COALESCE(SUM(landed_cost_reversed_paisa), 0) AS reversed_so_far
        FROM owner_purchase_return_extensions
        WHERE purchase_id = ? AND status = 'Active'
      `).bind(rawPurId).first<{ readonly reversed_so_far?: number }>();
      const remainingLcCap = Math.max(0, totalPurchaseExtraCostPaisa - Number(priorLcRow?.reversed_so_far || 0));
      landedCostReversedPaisa = Math.min(landedCostReversedPaisa, remainingLcCap);
    }

    // Rule P09 / F-04: Supplier Due-First settlement split
    // On pre-0042 shops without owner_purchase_return_extensions, Cash/Bank returns settle 100% on their
    // requested channel so deleteOwnerPurchaseReturn (which has no extRow) reverses the exact same channel.
    const supDueRow = pur.supplier_id
      ? await auth.db
          .prepare('SELECT current_due_paisa FROM owner_supplier_master WHERE supplier_id = ? LIMIT 1')
          .bind(pur.supplier_id)
          .first<{ readonly current_due_paisa?: number }>()
      : null;
    const openSupplierDuePaisa = pur.supplier_id
      ? Math.min(Math.max(0, Number(pur.due_paisa || 0)), Math.max(0, Number(supDueRow?.current_due_paisa || 0)))
      : 0;
    const supplierPoolPaisa = supplierReimbursesLandedCost
      ? supplierInvoiceCreditPaisa + landedCostReversedPaisa
      : supplierInvoiceCreditPaisa;
    const applyDueFirst = hasPrExt || refundMethod === 'Supplier Credit';
    const dueReducedPaisa = applyDueFirst ? Math.min(openSupplierDuePaisa, supplierPoolPaisa) : 0;
    const excessRefundPaisa = Math.max(0, supplierPoolPaisa - dueReducedPaisa);
    const recordedReturnTotalPaisa = supplierPoolPaisa;
    if (!Number.isSafeInteger(recordedReturnTotalPaisa) || recordedReturnTotalPaisa <= 0) {
      return { status: 'invalid', message: 'Return amount must be positive.' };
    }

    // Resolve landed cost reversal channel (defaults to original Extra Cost Cash/Bank account)
    let landedCostRefundMethod: '' | 'Cash' | 'Bank' | 'Mobile Banking' | 'Supplier' = '';
    let landedCostBankAccountId = '';
    if (landedCostReversedPaisa > 0) {
      if (supplierReimbursesLandedCost) {
        landedCostRefundMethod = 'Supplier';
      } else {
        const reqLcMethod = typeof payload.landedCostRefundMethod === 'string' ? payload.landedCostRefundMethod.trim() : '';
        const reqLcBankId = cleanText(payload.landedCostBankAccountId ?? '', 48) || '';
        if (reqLcMethod === 'Bank' || reqLcMethod === 'Mobile Banking') {
          landedCostRefundMethod = reqLcMethod;
          landedCostBankAccountId = reqLcBankId;
        } else if (reqLcMethod === 'Cash') {
          landedCostRefundMethod = 'Cash';
        } else {
          let ecCash = 0;
          let ecBank = 0;
          let ecPrimaryBankId = '';
          let ecPrimaryMethod: 'Bank' | 'Mobile Banking' = 'Bank';
          for (const ec of extraCostRows) {
            const amt = Number(ec.amount_paisa || 0);
            if (String(ec.method) === 'Cash') {
              ecCash += amt;
            } else {
              ecBank += amt;
              if (!ecPrimaryBankId && typeof ec.bank_account_id === 'string' && ec.bank_account_id) {
                ecPrimaryBankId = ec.bank_account_id;
                ecPrimaryMethod = String(ec.method) === 'Mobile Banking' ? 'Mobile Banking' : 'Bank';
              }
            }
          }
          if (ecBank > ecCash && ecPrimaryBankId) {
            landedCostRefundMethod = ecPrimaryMethod;
            landedCostBankAccountId = ecPrimaryBankId;
          } else {
            landedCostRefundMethod = 'Cash';
          }
        }
        if ((landedCostRefundMethod === 'Bank' || landedCostRefundMethod === 'Mobile Banking') && !BANK_ID.test(landedCostBankAccountId)) {
          return { status: 'invalid', message: 'Valid active bank account is required for Bank landed cost refund.' };
        }
      }
    }

    if (splitPay) {
      if (splitPay.totalPaisa !== excessRefundPaisa) {
        return {
          status: 'invalid',
          message: `Split refund legs (${(splitPay.totalPaisa / 100).toFixed(2)}) must equal excess purchase return refund (${(excessRefundPaisa / 100).toFixed(2)}).`,
        };
      }
      if (splitPay.uniqueBankIds.length > 0) {
        const activeBanks = await auth.db
          .prepare(`SELECT account_id FROM owner_bank_accounts WHERE account_id IN (${splitPay.uniqueBankIds.map(() => '?').join(',')}) AND status='Active'`)
          .bind(...splitPay.uniqueBankIds)
          .all<{ readonly account_id: string }>();
        const activeSet = new Set((activeBanks?.results || []).map((r) => r.account_id));
        for (const bid of splitPay.uniqueBankIds) {
          if (!activeSet.has(bid)) {
            return {
              status: 'conflict',
              code: 'ACTIVE_BANK_ACCOUNT_REQUIRED',
              message: 'Selected bank account is inactive or missing.',
            };
          }
        }
      }
    }

    const excessCashRefundPaisa = splitPay ? splitPay.cashPaisa : (refundMethod === 'Cash' ? excessRefundPaisa : 0);
    const excessBankLegs: readonly ParsedReturnPaymentLeg[] = splitPay
      ? splitPay.bankLegs
      : (refundMethod === 'Bank' && excessRefundPaisa > 0
          ? [{ method: 'Bank', isCash: false, bankAccountId, amountPaisa: excessRefundPaisa }]
          : []);
    const excessBankIds = Array.from(new Set(excessBankLegs.map((l) => l.bankAccountId)));

    const totalCashRefundPaisa =
      excessCashRefundPaisa +
      (!supplierReimbursesLandedCost && landedCostRefundMethod === 'Cash' ? landedCostReversedPaisa : 0);
    const requireCashSession = totalCashRefundPaisa > 0 ? await isCashSessionRequired(auth.db) : false;
    const hasCashBook = totalCashRefundPaisa > 0 ? await hasTable(auth.db, 'owner_cash_book') : false;
    if (totalCashRefundPaisa > 0 && requireCashSession && !hasCashBook) {
      return { status: 'conflict', message: 'Cash Book table is required for Cash purchase return.' };
    }
    const todayIso = dhakaTodayIso(now);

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

    const maxReturnableBaseSql = supplierReimbursesLandedCost
      ? `(r.total_paisa + ? - ${priorV2PurPaisaSql}) >= ?`
      : `(r.total_paisa - ${priorV2PurPaisaSql}) >= ?`;
    const extraConds = [maxReturnableBaseSql];
    const extraBinds: unknown[] = supplierReimbursesLandedCost
      ? [totalPurchaseExtraCostPaisa, recordedReturnTotalPaisa]
      : [recordedReturnTotalPaisa];
    for (const it of parsed.items) {
      extraConds.push(
        `(COALESCE((SELECT SUM(pl.quantity_micro) FROM owner_v2_purchase_lines pl WHERE pl.purchase_sequence=r.sequence AND pl.product_id=?), 0) - ${priorV2PurQtyForProdSql}) >= ?`,
        `EXISTS(SELECT 1 FROM owner_mvp_product_stock s WHERE s.product_id=? AND s.quantity_micro >= ?)`,
      );
      extraBinds.push(it.productId, it.productId, it.qtyMicro, it.productId, it.qtyMicro);
      if (hasV2Lots) {
        extraConds.push(
          `COALESCE((SELECT SUM(l.qty_micro) FROM owner_v2_stock_lots l WHERE l.purchase_sequence=r.sequence AND l.product_id=? AND l.status='Active'), 0) >= ?`,
        );
        extraBinds.push(it.productId, it.qtyMicro);
      }
    }
    if (dueReducedPaisa > 0) {
      extraConds.push(`r.due_paisa >= ?`);
      extraBinds.push(dueReducedPaisa);
      if (pur.supplier_id) {
        extraConds.push(`EXISTS(SELECT 1 FROM owner_supplier_master sm WHERE sm.supplier_id=r.supplier_id AND sm.current_due_paisa >= ?)`);
        extraBinds.push(dueReducedPaisa);
      }
    }
    if (hasPrExt && landedCostReversedPaisa > 0) {
      extraConds.push(
        `(COALESCE((SELECT SUM(e.landed_cost_reversed_paisa) FROM owner_purchase_return_extensions e WHERE e.purchase_id=r.purchase_id AND e.status='Active'), 0) + ?) <= ?`,
      );
      extraBinds.push(landedCostReversedPaisa, totalPurchaseExtraCostPaisa);
    }
    if (totalCashRefundPaisa > 0 && requireCashSession) {
      extraConds.push(`EXISTS(SELECT 1 FROM owner_mvp_cash_sessions WHERE status='Open')`);
    }
    for (const bid of excessBankIds) {
      extraConds.push(`EXISTS(SELECT 1 FROM owner_bank_accounts WHERE account_id=? AND status='Active')`);
      extraBinds.push(bid);
    }
    if (!supplierReimbursesLandedCost && (landedCostRefundMethod === 'Bank' || landedCostRefundMethod === 'Mobile Banking') && landedCostReversedPaisa > 0) {
      extraConds.push(`EXISTS(SELECT 1 FROM owner_bank_accounts WHERE account_id=? AND status='Active')`);
      extraBinds.push(landedCostBankAccountId);
    }

    const prGuard = 'EXISTS(SELECT 1 FROM owner_purchase_returns WHERE return_id=?)';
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
      `).bind(returnId, returnDate, refundMethod, recordedReturnTotalPaisa, itemsJson, reason, notes, actorId, now, pur.sequence, ...extraBinds, ...auth.bindings),
    ];

    if (hasPrExt) {
      stmts.push(
        auth.db.prepare(`
          INSERT INTO owner_purchase_return_extensions(
            return_id, purchase_id, operation_id, due_reduced_paisa, excess_refund_paisa,
            supplier_invoice_credit_paisa, landed_cost_reversed_paisa, landed_cost_refund_method,
            landed_cost_bank_account_id, supplier_reimburses_landed_cost, status, updated_at_ms
          )
          SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Active', ?
          WHERE ${auth.sql} AND ${prGuard}
        `).bind(
          returnId, rawPurId, rawOpId || null, dueReducedPaisa, excessRefundPaisa,
          supplierInvoiceCreditPaisa, landedCostReversedPaisa, landedCostRefundMethod,
          landedCostBankAccountId, supplierReimbursesLandedCost ? 1 : 0, now,
          ...auth.bindings, returnId,
        ),
      );
    }

    for (const it of parsed.items) {
      stmts.push(
        auth.db.prepare(`
          UPDATE owner_mvp_product_stock
          SET quantity_micro = quantity_micro - ?
          WHERE product_id=? AND quantity_micro >= ?
            AND ${auth.sql} AND ${prGuard}
        `).bind(it.qtyMicro, it.productId, it.qtyMicro, ...auth.bindings, returnId),
      );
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
              WHERE sequence=? AND status='Active' AND qty_micro >= ?
                AND ${auth.sql} AND ${prGuard}
            `).bind(take, lot.sequence, take, ...auth.bindings, returnId),
          );
        }
      }
    }

    // Apply Due-First reduction on purchase & supplier master (plus Supplier Advance if excessRefund via Supplier Credit)
    const supplierDueReductionTotalPaisa =
      dueReducedPaisa + (refundMethod === 'Supplier Credit' ? excessRefundPaisa : 0);
    if (pur.supplier_id && supplierDueReductionTotalPaisa > 0) {
      stmts.push(
        auth.db.prepare(`
          UPDATE owner_supplier_master
          SET current_due_paisa = current_due_paisa - ?
          WHERE supplier_id=? AND ${auth.sql} AND ${prGuard}
        `).bind(supplierDueReductionTotalPaisa, pur.supplier_id, ...auth.bindings, returnId),
      );
    }
    if (dueReducedPaisa > 0) {
      stmts.push(
        auth.db.prepare(`
          UPDATE owner_v2_purchases
          SET due_paisa = MAX(0, due_paisa - ?), updated_at_ms = ?
          WHERE sequence=? AND status='Posted' AND ${auth.sql} AND ${prGuard}
        `).bind(dueReducedPaisa, now, pur.sequence, ...auth.bindings, returnId),
      );
    }

    // Cash refund (excess supplier refund + optional Cash landed cost reversal, booked into today's open Cash Session)
    if (totalCashRefundPaisa > 0 && hasCashBook) {
      const cashEntryId = nextOwnerRecordId('CSH-', now);
      stmts.push(
        auth.db.prepare(`
          INSERT INTO owner_cash_book(
            entry_id, operation_id, cash_sequence, entry_date, source_module, source_id,
            debit_paisa, credit_paisa, description_text, notes_text, actor_id, created_at_ms
          )
          SELECT ?, NULL, s.sequence, ?, 'Purchase Return', ?, 0, ?, ?, ?, ?, ?
          FROM owner_mvp_cash_sessions s
          WHERE s.status='Open' AND ${auth.sql} AND ${prGuard}
          ORDER BY s.sequence DESC LIMIT 1
        `).bind(cashEntryId, todayIso, returnId, totalCashRefundPaisa, 'Purchase return ' + rawPurId, notes, actorId, now, ...auth.bindings, returnId),
      );
    }

    // Bank refund(s) for excess supplier refund (single or multi-leg Bank/MFS)
    for (let i = 0; i < excessBankLegs.length; i += 1) {
      const bLeg = excessBankLegs[i];
      const bankEntryId = nextOwnerRecordId('BKE-', now + i);
      stmts.push(
        auth.db.prepare(`
          INSERT INTO owner_bank_book(
            entry_id, bank_account_id, entry_date, entry_type, debit_paisa, credit_paisa,
            reference_text, description_text, notes_text, actor_id, created_at_ms
          )
          SELECT ?, ?, ?, 'Purchase Return', 0, ?, ?, ?, ?, ?, ?
          WHERE ${auth.sql} AND ${prGuard}
        `).bind(bankEntryId, bLeg.bankAccountId, returnDate, bLeg.amountPaisa, returnId, 'Purchase return ' + rawPurId, notes, actorId, now, ...auth.bindings, returnId),
        auth.db.prepare(`
          UPDATE owner_bank_accounts
          SET current_balance_paisa = current_balance_paisa + ?
          WHERE account_id=? AND status='Active' AND ${auth.sql}
            AND EXISTS(SELECT 1 FROM owner_bank_book WHERE entry_id=?)
        `).bind(bLeg.amountPaisa, bLeg.bankAccountId, ...auth.bindings, bankEntryId),
      );
    }

    // Bank refund for prorated Landed Cost reversal (separate from Supplier Ledger)
    if (!supplierReimbursesLandedCost && (landedCostRefundMethod === 'Bank' || landedCostRefundMethod === 'Mobile Banking') && landedCostReversedPaisa > 0 && landedCostBankAccountId) {
      const lcBankEntryId = nextOwnerRecordId('BKE-LC-', now + 1);
      stmts.push(
        auth.db.prepare(`
          INSERT INTO owner_bank_book(
            entry_id, bank_account_id, entry_date, entry_type, debit_paisa, credit_paisa,
            reference_text, description_text, notes_text, actor_id, created_at_ms
          )
          SELECT ?, ?, ?, 'Purchase Return Landed Cost', 0, ?, ?, ?, ?, ?, ?
          WHERE ${auth.sql} AND ${prGuard}
        `).bind(lcBankEntryId, landedCostBankAccountId, returnDate, landedCostReversedPaisa, returnId, 'Purchase return landed cost ' + rawPurId, notes, actorId, now, ...auth.bindings, returnId),
        auth.db.prepare(`
          UPDATE owner_bank_accounts
          SET current_balance_paisa = current_balance_paisa + ?
          WHERE account_id=? AND status='Active' AND ${auth.sql}
            AND EXISTS(SELECT 1 FROM owner_bank_book WHERE entry_id=?)
        `).bind(landedCostReversedPaisa, landedCostBankAccountId, ...auth.bindings, lcBankEntryId),
      );
    }

    const needExcessBankCheck = refundMethod === 'Bank' && excessRefundPaisa > 0;
    const needLcBankCheck =
      !supplierReimbursesLandedCost &&
      (landedCostRefundMethod === 'Bank' || landedCostRefundMethod === 'Mobile Banking') &&
      landedCostReversedPaisa > 0;

    stmts.push(
      auth.db.prepare(`
        SELECT ${auth.sql} AS allowed,
          EXISTS(SELECT 1 FROM owner_mvp_cash_sessions WHERE status='Open') AS session_ok,
          (? = 0 OR EXISTS(SELECT 1 FROM owner_bank_accounts WHERE account_id=? AND status='Active')) AS bank_ok,
          (? = 0 OR EXISTS(SELECT 1 FROM owner_bank_accounts WHERE account_id=? AND status='Active')) AS lc_bank_ok
      `).bind(
        ...auth.bindings,
        needExcessBankCheck ? 1 : 0,
        bankAccountId,
        needLcBankCheck ? 1 : 0,
        landedCostBankAccountId,
      ),
    );

    let results;
    try {
      results = await auth.db.batch<D1QueryResultLike<ReturnsEditsRow>>(stmts);
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err ?? '');
      if (/OWNER_CASH_SESSION_REQUIRED/.test(errMsg)) {
        return { status: 'session-required', message: 'Start Day before recording a Cash purchase return.' };
      }
      if (/UNIQUE constraint failed.*operation_id/i.test(errMsg) && rawOpId && hasPrExt) {
        const winner = await auth.db.prepare(`
          SELECT e.return_id, e.purchase_id, e.due_reduced_paisa, e.excess_refund_paisa,
                 e.supplier_invoice_credit_paisa, e.landed_cost_reversed_paisa, pr.total_paisa
          FROM owner_purchase_return_extensions e
          JOIN owner_purchase_returns pr ON pr.return_id = e.return_id
          WHERE e.operation_id = ? LIMIT 1
        `).bind(rawOpId).first<ReturnsEditsRow>();
        if (winner?.return_id) {
          return {
            status: 'replayed',
            returnId: String(winner.return_id),
            purchaseId: String(winner.purchase_id || rawPurId),
            totalAmount: Number(winner.total_paisa || 0) / 100,
            dueReduced: Number(winner.due_reduced_paisa || 0) / 100,
            excessRefund: Number(winner.excess_refund_paisa || 0) / 100,
            supplierInvoiceCredit: Number(winner.supplier_invoice_credit_paisa || 0) / 100,
            landedCostReversed: Number(winner.landed_cost_reversed_paisa || 0) / 100,
            cautions: [],
          };
        }
      }
      throw err;
    }
    if (results.some(r => r?.success !== true)) throw new Error('Purchase return unavailable');
    const gateRow = results[results.length - 1]?.results?.[0];
    if (gateRow?.allowed !== 1) return { status: 'denied' };
    if (!results[0]?.results?.length) {
      if (totalCashRefundPaisa > 0 && requireCashSession && gateRow.session_ok === 0) {
        return { status: 'session-required', message: 'Start Day before recording a Cash purchase return.' };
      }
      if ((needExcessBankCheck && gateRow.bank_ok === 0) || (needLcBankCheck && gateRow.lc_bank_ok === 0)) {
        return { status: 'conflict', message: 'Selected bank account is inactive or missing.' };
      }
      return { status: 'conflict', message: 'Insufficient returnable quantity, unsold lot stock, or supplier due for purchase return.' };
    }
    return {
      status: 'created',
      returnId,
      purchaseId: rawPurId,
      totalAmount: recordedReturnTotalPaisa / 100,
      dueReduced: dueReducedPaisa / 100,
      excessRefund: excessRefundPaisa / 100,
      supplierInvoiceCredit: supplierInvoiceCreditPaisa / 100,
      landedCostReversed: landedCostReversedPaisa / 100,
      cautions,
    };
  }

  const requireCashSession = refundMethod === 'Cash' ? await isCashSessionRequired(auth.db) : false;
  const hasCashBook = refundMethod === 'Cash' ? await hasTable(auth.db, 'owner_cash_book') : false;
  if (refundMethod === 'Cash' && requireCashSession && !hasCashBook) {
    return { status: 'conflict', message: 'Cash Book table is required for Cash purchase return.' };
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
  const [preAuthDpr] = await auth.db.batch<D1QueryResultLike<ReturnsEditsRow>>([
    auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings),
  ]);
  if (preAuthDpr?.results?.[0]?.allowed !== 1) return { status: 'denied' };

  if (!await hasTable(auth.db, 'owner_purchase_returns')) return { status: 'not-found' };
  const pr = await auth.db.prepare(`
    SELECT sequence, return_id, purchase_sequence, supplier_id, return_date,
           refund_method, total_paisa, items_json, reason_text, status
    FROM owner_purchase_returns WHERE return_id=? LIMIT 1
  `).bind(cleanId).first();
  if (!pr) return { status: 'not-found' };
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
  const hasPrExt = await hasTable(auth.db, 'owner_purchase_return_extensions');
  const extRow = hasPrExt
    ? await auth.db.prepare(`
        SELECT return_id, purchase_id, due_reduced_paisa, excess_refund_paisa,
               supplier_invoice_credit_paisa, landed_cost_reversed_paisa,
               landed_cost_refund_method, landed_cost_bank_account_id,
               supplier_reimburses_landed_cost
        FROM owner_purchase_return_extensions
        WHERE return_id = ? AND status = 'Active' LIMIT 1
      `).bind(cleanId).first<{
        readonly return_id?: string;
        readonly purchase_id?: string;
        readonly due_reduced_paisa?: number;
        readonly excess_refund_paisa?: number;
        readonly supplier_invoice_credit_paisa?: number;
        readonly landed_cost_reversed_paisa?: number;
        readonly landed_cost_refund_method?: string;
        readonly landed_cost_bank_account_id?: string;
        readonly supplier_reimburses_landed_cost?: number;
      }>()
    : null;

  const totalPaisa = Number(pr.total_paisa || 0);
  const extDueReduced = extRow ? Number(extRow.due_reduced_paisa || 0) : (pr.refund_method === 'Supplier Credit' ? totalPaisa : 0);
  const extExcessRefund = extRow ? Number(extRow.excess_refund_paisa || 0) : (pr.refund_method === 'Supplier Credit' ? 0 : totalPaisa);
  const extLcReversed = extRow && Number(extRow.supplier_reimburses_landed_cost || 0) === 0
    ? Number(extRow.landed_cost_reversed_paisa || 0)
    : 0;
  const extLcMethod = extRow ? String(extRow.landed_cost_refund_method || '') : '';
  const extLcBankId = extRow ? String(extRow.landed_cost_bank_account_id || '') : '';

  const hasCashBookTable = await hasTable(auth.db, 'owner_cash_book');
  const hasBankBookTable = await hasTable(auth.db, 'owner_bank_book');
  const origCashRow = hasCashBookTable
    ? await auth.db
        .prepare(`SELECT COALESCE(SUM(credit_paisa), 0) AS total_cash FROM owner_cash_book WHERE source_module='Purchase Return' AND source_id=?`)
        .bind(cleanId)
        .first<{ readonly total_cash?: number | null }>()
    : null;
  const origBankRows = hasBankBookTable
    ? (
        await auth.db
          .prepare(`SELECT entry_id, bank_account_id, credit_paisa FROM owner_bank_book WHERE reference_text=? AND entry_type='Purchase Return' AND is_reversed=0 ORDER BY sequence ASC`)
          .bind(cleanId)
          .all<{ readonly entry_id: string; readonly bank_account_id: string; readonly credit_paisa: number }>()
      )?.results || []
    : [];

  const legacyCashReversePaisa =
    (pr.refund_method === 'Cash' ? extExcessRefund : 0) +
    (extLcMethod === 'Cash' ? extLcReversed : 0);
  const cashReversePaisa =
    origCashRow && Number(origCashRow.total_cash || 0) > 0
      ? Number(origCashRow.total_cash || 0)
      : legacyCashReversePaisa;
  const bankExcessReversePaisa =
    origBankRows.length > 0
      ? origBankRows.reduce((s, r) => s + Number(r.credit_paisa || 0), 0)
      : (pr.refund_method === 'Bank' ? extExcessRefund : 0);
  const bankLcReversePaisa = (extLcMethod === 'Bank' || extLcMethod === 'Mobile Banking') && extLcBankId ? extLcReversed : 0;

  const requireCashSession = cashReversePaisa > 0 ? await isCashSessionRequired(auth.db) : false;
  const hasDeleteLog = await hasTable(auth.db, 'owner_delete_log');
  const hasCashBook = cashReversePaisa > 0 && hasCashBookTable;
  const hasBankBook = (bankExcessReversePaisa > 0 || bankLcReversePaisa > 0) && hasBankBookTable;
  const hasAuditPr = origBankRows.length > 0 ? await hasTable(auth.db, 'owner_audit_events') : false;
  const hasV2Lots = v2PurId ? await hasTable(auth.db, 'owner_v2_stock_lots') : false;

  const delGuard = hasDeleteLog
    ? 'EXISTS(SELECT 1 FROM owner_delete_log WHERE delete_id=?)'
    : "EXISTS(SELECT 1 FROM owner_purchase_returns WHERE return_id=? AND status='Deleted')";
  const delGuardBinds = hasDeleteLog ? [delId] : [cleanId];

  const extraConds = [];
  if (cashReversePaisa > 0 && requireCashSession) {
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
        delId, cleanId, pr.return_date || today, totalPaisa,
        `${cleanId} · ${v2PurId || ('PUR-' + String(pr.purchase_sequence).padStart(6, '0'))}`,
        cleanReason, JSON.stringify(pr), actorId, now, ...auth.bindings, cleanId, cleanId,
      )
    );
  }

  if (extRow && hasPrExt) {
    stmts.push(
      auth.db.prepare(`
        UPDATE owner_purchase_return_extensions
        SET status = 'Deleted', updated_at_ms = ?
        WHERE return_id = ? AND status = 'Active' AND ${auth.sql} AND ${delGuard}
      `).bind(now, cleanId, ...auth.bindings, ...delGuardBinds),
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

  // Rule P10: Restore Supplier Due + reverse Supplier Advance (booking exact Supplier Payable shortfall if Advance was already spent)
  const supplierDueRestoreTotalPaisa =
    extDueReduced + (pr.refund_method === 'Supplier Credit' ? extExcessRefund : 0);
  if (supplierDueRestoreTotalPaisa > 0 && pr.supplier_id && pr.supplier_id !== 'WALKIN-SUP') {
    stmts.push(
      auth.db.prepare(`
        UPDATE owner_supplier_master
        SET current_due_paisa = current_due_paisa + ?
        WHERE supplier_id=? AND ${auth.sql} AND ${delGuard}
      `).bind(supplierDueRestoreTotalPaisa, pr.supplier_id, ...auth.bindings, ...delGuardBinds)
    );
  }
  if (extDueReduced > 0 && v2PurId && (await hasTable(auth.db, 'owner_v2_purchases'))) {
    stmts.push(
      auth.db.prepare(`
        UPDATE owner_v2_purchases
        SET due_paisa = due_paisa + ?, updated_at_ms = ?
        WHERE sequence=? AND status='Posted' AND ${auth.sql} AND ${delGuard}
      `).bind(extDueReduced, now, pr.purchase_sequence, ...auth.bindings, ...delGuardBinds),
    );
  }

  if (cashReversePaisa > 0 && hasCashBook) {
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
      `).bind(cashEntryId, today, cleanId, cashReversePaisa, 'Delete Purchase Return ' + cleanId, cleanReason, actorId, now, ...auth.bindings, ...delGuardBinds)
    );
  }

  if (hasBankBook && origBankRows.length > 0) {
    for (let i = 0; i < origBankRows.length; i += 1) {
      const ob = origBankRows[i];
      const legAmt = Number(ob.credit_paisa || 0);
      if (legAmt <= 0) continue;
      const bankEntryId = nextOwnerRecordId('BKE-DPR-', now + i);
      stmts.push(
        auth.db.prepare(`
          UPDATE owner_bank_book SET is_reversed=1
          WHERE entry_id=? AND is_reversed=0 AND ${auth.sql} AND ${delGuard}
        `).bind(ob.entry_id, ...auth.bindings, ...delGuardBinds),
        auth.db.prepare(`
          INSERT INTO owner_bank_book(
            entry_id, bank_account_id, entry_date, entry_type, debit_paisa, credit_paisa,
            reference_text, description_text, notes_text, reversal_of, actor_id, created_at_ms
          )
          SELECT ?, ?, ?, 'Purchase Return Reversal', ?, 0, ?, ?, ?, ?, ?, ?
          WHERE ${auth.sql} AND ${delGuard}
        `).bind(bankEntryId, ob.bank_account_id, today, legAmt, cleanId, 'Delete Purchase Return ' + cleanId, cleanReason, ob.entry_id, actorId, now, ...auth.bindings, ...delGuardBinds),
        auth.db.prepare(`
          UPDATE owner_bank_accounts
          SET current_balance_paisa = current_balance_paisa - ?
          WHERE account_id=? AND ${auth.sql} AND EXISTS(SELECT 1 FROM owner_bank_book WHERE entry_id=?)
        `).bind(legAmt, ob.bank_account_id, ...auth.bindings, bankEntryId),
      );
      if (hasAuditPr) {
        stmts.push(
          auth.db.prepare(`
            INSERT INTO owner_audit_events(
              event_id, source_module, action, reference_id, actor_id, summary_text, payload_json, created_at_ms
            )
            SELECT ?, 'purchase_return', 'HISTORICAL_INACTIVE_BANK_REVERSAL', ?, ?, ?, ?, ?
            WHERE ${auth.sql} AND EXISTS(SELECT 1 FROM owner_bank_book WHERE entry_id=?)
              AND EXISTS(SELECT 1 FROM owner_bank_accounts WHERE account_id=? AND status='Inactive')
          `).bind(
            nextOwnerRecordId('AUD-PRBR-', now + i + 10),
            cleanId,
            actorId,
            `Purchase return delete ${cleanId} reversed into inactive bank ${ob.bank_account_id}`,
            JSON.stringify({ returnId: cleanId, bankAccountId: ob.bank_account_id, amountPaisa: legAmt }),
            now,
            ...auth.bindings,
            bankEntryId,
            ob.bank_account_id,
          ),
        );
      }
    }
  }

  if (bankLcReversePaisa > 0 && hasBankBook && extLcBankId) {
    const lcBankEntryId = nextOwnerRecordId('BKE-DPL-', now + 1);
    stmts.push(
      auth.db.prepare(`
        INSERT INTO owner_bank_book(
          entry_id, bank_account_id, entry_date, entry_type, debit_paisa, credit_paisa,
          reference_text, description_text, notes_text, actor_id, created_at_ms
        )
        SELECT ?, ?, ?, 'Purchase Return Landed Cost Reversal', ?, 0, ?, ?, ?, ?, ?
        WHERE ${auth.sql} AND ${delGuard}
      `).bind(lcBankEntryId, extLcBankId, today, bankLcReversePaisa, cleanId, 'Delete Purchase Return Landed Cost ' + cleanId, cleanReason, actorId, now, ...auth.bindings, ...delGuardBinds),
      auth.db.prepare(`
        UPDATE owner_bank_accounts
        SET current_balance_paisa = current_balance_paisa - ?
        WHERE account_id=? AND ${auth.sql} AND EXISTS(SELECT 1 FROM owner_bank_book WHERE entry_id=?)
      `).bind(bankLcReversePaisa, extLcBankId, ...auth.bindings, lcBankEntryId),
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
    if (cashReversePaisa > 0 && requireCashSession && gateRow.session_ok === 0) {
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

const OP_RE_RET = /^[A-Za-z0-9_:-]{8,64}$/;
const VENDOR_RETURN_MODES: ReadonlySet<string> = new Set([
  'own_shop',
  'vendor_due_reduce',
  'vendor_receivable',
  'vendor_replacement_due',
  'damaged',
]);

interface ParsedSalesReturnItem {
  productId: string;
  bundleComponentId: string;
  qtyMicro: number;
  quantity: number;
  unitPricePaisa: number | null;
  unitPrice: number;
  lineTotalPaisa: number;
  lineTotal: number;
  overridePricePaisa: number | null;
  restock: boolean;
  vendorId: string;
  vendorReturnMode: VendorReturnMode;
  unitCostPaisa: number | null;
  returnedSerials: string[];
  tileReturn: Record<string, unknown> | null;
  tileSnapshot: object | null;
}

function parseSalesReturnItemList(rawItems: unknown): ParsedSalesReturnItem[] | null {
  if (!Array.isArray(rawItems) || rawItems.length === 0 || rawItems.length > 50) return null;
  const seen = new Set<string>();
  const out: ParsedSalesReturnItem[] = [];
  for (const rawIt of rawItems) {
    if (!rawIt || typeof rawIt !== 'object' || Array.isArray(rawIt)) return null;
    const it = rawIt as Record<string, unknown>;
    const productId = typeof it.productId === 'string' ? it.productId.trim() : '';
    if (!PRODUCT_ID.test(productId)) return null;
    const bundleComponentId = typeof it.bundleComponentId === 'string' ? it.bundleComponentId.trim() : '';
    if (bundleComponentId && !PRODUCT_ID.test(bundleComponentId)) return null;
    const key = `${productId}::${bundleComponentId}`;
    if (seen.has(key)) return null;
    seen.add(key);

    const tileReturn =
      it.tileReturn && typeof it.tileReturn === 'object' && !Array.isArray(it.tileReturn)
        ? (it.tileReturn as Record<string, unknown>)
        : null;

    const qtyMicro = tileReturn ? 0 : parseMicroQty(it.quantity ?? it.returnQty ?? it.qty);
    if (!tileReturn && qtyMicro === null) return null;

    let rawUnit: unknown = undefined;
    for (const k of ['unitRefund', 'unitPrice', 'price']) {
      if (it[k] !== undefined && it[k] !== null && it[k] !== '') {
        rawUnit = it[k];
        break;
      }
    }
    const unitPricePaisa = rawUnit !== undefined ? parseNonNegPaisa(rawUnit) : null;
    if (rawUnit !== undefined && unitPricePaisa === null) return null;

    let overridePricePaisa: number | null = null;
    if (it.overridePrice !== undefined && it.overridePrice !== null && it.overridePrice !== '') {
      overridePricePaisa = parseNonNegPaisa(it.overridePrice);
      if (overridePricePaisa === null) return null;
    }

    const rawVendorMode =
      it.vendorReturnMode === undefined || it.vendorReturnMode === null || it.vendorReturnMode === ''
        ? 'own_shop'
        : String(it.vendorReturnMode).trim();
    if (!VENDOR_RETURN_MODES.has(rawVendorMode)) return null;
    const vendorReturnMode = rawVendorMode as VendorReturnMode;

    const vendorId = cleanText(it.vendorId ?? '', 48);
    if (vendorId === null) return null;
    if (
      ['vendor_due_reduce', 'vendor_receivable', 'vendor_replacement_due'].includes(vendorReturnMode) &&
      !vendorId
    ) {
      return null;
    }

    let unitCostPaisa: number | null = null;
    if (it.unitCost !== undefined && it.unitCost !== null && it.unitCost !== '') {
      unitCostPaisa = parseNonNegPaisa(it.unitCost);
      if (unitCostPaisa === null) return null;
    }

    const restock =
      it.restock === false || it.damaged === true || vendorReturnMode === 'damaged' ? false : true;

    const returnedSerials: string[] = [];
    if (it.returnedSerials !== undefined && it.returnedSerials !== null) {
      if (!Array.isArray(it.returnedSerials)) return null;
      const seenSer = new Set<string>();
      for (const s of it.returnedSerials) {
        const cleanSer = cleanText(s, 120);
        if (!cleanSer || seenSer.has(cleanSer)) return null;
        seenSer.add(cleanSer);
        returnedSerials.push(cleanSer);
      }
    }

    const safeQtyMicro = qtyMicro ?? 0;
    const lineTotalPaisa =
      overridePricePaisa !== null
        ? overridePricePaisa
        : unitPricePaisa !== null && safeQtyMicro > 0
          ? Number((BigInt(safeQtyMicro) * BigInt(unitPricePaisa) + 500_000n) / 1_000_000n)
          : 0;

    out.push({
      productId,
      bundleComponentId,
      qtyMicro: safeQtyMicro,
      quantity: safeQtyMicro / MICRO,
      unitPricePaisa,
      unitPrice: (unitPricePaisa ?? 0) / 100,
      lineTotalPaisa,
      lineTotal: lineTotalPaisa / 100,
      overridePricePaisa,
      restock,
      vendorId,
      vendorReturnMode,
      unitCostPaisa,
      returnedSerials,
      tileReturn,
      tileSnapshot: null,
    });
  }
  return out;
}

async function readCustomerDerivedNetDuePaisa(db: D1DatabaseLike, customerId: string): Promise<number> {
  if (!customerId || !(await hasTable(db, 'owner_customer_master'))) return 0;
  const hasLedger = await hasTable(db, 'owner_customer_ledger');
  const hasOpenings = await hasTable(db, 'owner_customer_openings');
  const openExpr = hasOpenings
    ? 'COALESCE((SELECT o.signed_opening_paisa FROM owner_customer_openings o WHERE o.customer_id=c.customer_id), c.opening_paisa)'
    : 'c.opening_paisa';
  const netExpr = hasLedger
    ? `(${openExpr}) + COALESCE((SELECT SUM(l.debit_paisa - l.credit_paisa) FROM owner_customer_ledger l WHERE l.customer_id=c.customer_id AND l.status='Active'), 0)`
    : openExpr;
  const row = await db
    .prepare(`SELECT (${netExpr}) AS net_due_paisa FROM owner_customer_master c WHERE c.customer_id=? LIMIT 1`)
    .bind(customerId)
    .first<ReturnsEditsRow>();
  return Number(row?.net_due_paisa || 0);
}

interface StockReversalShortfall {
  readonly productId: string;
  readonly shortfallQty: number;
  readonly shortfallMicro: number;
  readonly status: 'OVERSOLD';
}

/**
 * S15 Stock Reversal with FIFO Spillover -> OVERSOLD Shortfall Conservation.
 * Deducts from original restored lots first, spills over to next FIFO lots of the same product,
 * deducts from aggregate stock down to 0, and records OVERSOLD shortfalls only when total stock is insufficient.
 */
async function buildShortfallSafeStockReversalStmts(
  auth: ResolvedOwnerOrStaffAuthContext,
  {
    batchId,
    deductByProduct,
    exactRestorations,
    guardSql,
    guardBinds,
    actorId,
    reason,
    now,
    markRestorationsDeleted,
  }: {
    readonly batchId: string;
    readonly deductByProduct: Map<string, number>;
    readonly exactRestorations: readonly ReturnsEditsRow[];
    readonly guardSql: string;
    readonly guardBinds: readonly unknown[];
    readonly actorId: string;
    readonly reason: string;
    readonly now: number;
    readonly markRestorationsDeleted: boolean;
  },
): Promise<{
  readonly stmts: ReturnType<D1DatabaseLike['prepare']>[];
  readonly oversoldShortfalls: StockReversalShortfall[];
}> {
  const stmts: ReturnType<D1DatabaseLike['prepare']>[] = [];
  const oversoldShortfalls: StockReversalShortfall[] = [];
  const hasStock = await hasTable(auth.db, 'owner_mvp_product_stock');
  const hasV2Lots = await hasTable(auth.db, 'owner_v2_stock_lots');
  const hasV1Lots = await hasTable(auth.db, 'owner_mvp_stock_lots');
  const hasSaleLotDraws = await hasTable(auth.db, 'owner_v2_sale_lot_draws');
  const hasShortfalls = await hasTable(auth.db, 'owner_return_stock_shortfalls');

  if (markRestorationsDeleted && exactRestorations.length > 0) {
    stmts.push(
      auth.db
        .prepare(`
          UPDATE owner_return_lot_restorations
          SET status='Deleted'
          WHERE batch_id=? AND status='Active' AND ${auth.sql} AND ${guardSql}
        `)
        .bind(batchId, ...auth.bindings, ...guardBinds),
    );
    if (hasSaleLotDraws) {
      for (const r of exactRestorations) {
        const dMicro = Number(r.qty_micro || 0);
        if (dMicro > 0 && Number(r.sale_draw_sequence || 0) > 0) {
          stmts.push(
            auth.db
              .prepare(`
                UPDATE owner_v2_sale_lot_draws
                SET returned_micro = MAX(0, returned_micro - ?)
                WHERE sequence=? AND ${auth.sql} AND ${guardSql}
              `)
              .bind(dMicro, r.sale_draw_sequence, ...auth.bindings, ...guardBinds),
          );
        }
      }
    }
  }

  const restorationsByProd = new Map<string, ReturnsEditsRow[]>();
  for (const r of exactRestorations) {
    const pid = String(r.product_id || '');
    if (!pid) continue;
    const arr = restorationsByProd.get(pid) || [];
    arr.push(r);
    restorationsByProd.set(pid, arr);
  }

  const liveLotRemaining = new Map<string, number>();

  for (const [productId, totalDeductMicro] of deductByProduct.entries()) {
    if (totalDeductMicro <= 0) continue;

    // Track aggregate stock shortfall
    let currentStockMicro = 0;
    if (hasStock) {
      const sRow = await auth.db
        .prepare('SELECT quantity_micro FROM owner_mvp_product_stock WHERE product_id=? LIMIT 1')
        .bind(productId)
        .first<ReturnsEditsRow>();
      currentStockMicro = Math.max(0, Number(sRow?.quantity_micro || 0));
      const actualStockDeduct = Math.min(currentStockMicro, totalDeductMicro);
      if (actualStockDeduct > 0) {
        stmts.push(
          auth.db
            .prepare(`
              UPDATE owner_mvp_product_stock
              SET quantity_micro = MAX(0, quantity_micro - ?)
              WHERE product_id=? AND ${auth.sql} AND ${guardSql}
            `)
            .bind(actualStockDeduct, productId, ...auth.bindings, ...guardBinds),
        );
      }
    }

    let remainingToDeduct = totalDeductMicro;

    // Step 1: Deduct from original restored lot(s) first (capped by live qty_micro)
    const prodRestorations = restorationsByProd.get(productId) || [];
    for (const r of prodRestorations) {
      if (remainingToDeduct <= 0) break;
      const origin = r.lot_origin === 'v1' ? 'v1' : 'v2';
      const lotSeq = Number(r.lot_sequence || 0);
      if (lotSeq <= 0) continue;
      const lotKey = `${origin}:${lotSeq}`;
      let avail = liveLotRemaining.get(lotKey);
      if (avail === undefined) {
        const tbl = origin === 'v2' ? 'owner_v2_stock_lots' : 'owner_mvp_stock_lots';
        const hasTbl = origin === 'v2' ? hasV2Lots : hasV1Lots;
        if (!hasTbl) continue;
        const lr = await auth.db
          .prepare(`SELECT qty_micro FROM ${tbl} WHERE sequence=? LIMIT 1`)
          .bind(lotSeq)
          .first<ReturnsEditsRow>();
        avail = Math.max(0, Number(lr?.qty_micro || 0));
      }
      const want = Math.min(remainingToDeduct, Number(r.qty_micro || remainingToDeduct));
      const take = Math.min(want, avail);
      if (take <= 0) continue;
      liveLotRemaining.set(lotKey, avail - take);
      remainingToDeduct -= take;
      const tbl = origin === 'v2' ? 'owner_v2_stock_lots' : 'owner_mvp_stock_lots';
      const statusClause = origin === 'v2' ? "AND status='Active'" : '';
      stmts.push(
        auth.db
          .prepare(`
            UPDATE ${tbl}
            SET qty_micro = MAX(0, qty_micro - ?)
            WHERE sequence=? ${statusClause} AND ${auth.sql} AND ${guardSql}
          `)
          .bind(take, lotSeq, ...auth.bindings, ...guardBinds),
      );
    }

    // Step 2: Spill over to next available FIFO lots of the same product
    if (remainingToDeduct > 0 && (hasV1Lots || hasV2Lots)) {
      const fifoLots: (ReturnsEditsRow & { readonly origin: 'v1' | 'v2' })[] = [];
      if (hasV1Lots) {
        const v1Res = await auth.db
          .prepare(`
            SELECT sequence, qty_micro, purchased_on
            FROM owner_mvp_stock_lots
            WHERE product_id=? AND qty_micro > 0
            ORDER BY purchased_on ASC, sequence ASC LIMIT 50
          `)
          .bind(productId)
          .all<ReturnsEditsRow>();
        for (const r of v1Res?.results || []) fifoLots.push({ ...r, origin: 'v1' });
      }
      if (hasV2Lots) {
        const v2Res = await auth.db
          .prepare(`
            SELECT sequence, qty_micro, purchased_on
            FROM owner_v2_stock_lots
            WHERE product_id=? AND status='Active' AND qty_micro > 0
            ORDER BY purchased_on ASC, sequence ASC LIMIT 50
          `)
          .bind(productId)
          .all<ReturnsEditsRow>();
        for (const r of v2Res?.results || []) fifoLots.push({ ...r, origin: 'v2' });
      }
      fifoLots.sort((a, b) => {
        const d = String(a.purchased_on || '').localeCompare(String(b.purchased_on || ''));
        if (d !== 0) return d;
        if (a.origin !== b.origin) return a.origin === 'v1' ? -1 : 1;
        return Number(a.sequence || 0) - Number(b.sequence || 0);
      });
      for (const lot of fifoLots) {
        if (remainingToDeduct <= 0) break;
        const lotSeq = Number(lot.sequence || 0);
        const lotKey = `${lot.origin}:${lotSeq}`;
        const avail = liveLotRemaining.has(lotKey)
          ? Number(liveLotRemaining.get(lotKey) || 0)
          : Math.max(0, Number(lot.qty_micro || 0));
        const take = Math.min(remainingToDeduct, avail);
        if (take <= 0) continue;
        liveLotRemaining.set(lotKey, avail - take);
        remainingToDeduct -= take;
        const tbl = lot.origin === 'v2' ? 'owner_v2_stock_lots' : 'owner_mvp_stock_lots';
        const statusClause = lot.origin === 'v2' ? "AND status='Active'" : '';
        stmts.push(
          auth.db
            .prepare(`
              UPDATE ${tbl}
              SET qty_micro = MAX(0, qty_micro - ?)
              WHERE sequence=? ${statusClause} AND ${auth.sql} AND ${guardSql}
            `)
            .bind(take, lotSeq, ...auth.bindings, ...guardBinds),
        );
      }
    }

    // Step 3: Record OVERSOLD shortfall only if total shop stock was insufficient
    const shortfallMicro = hasStock
      ? Math.max(0, totalDeductMicro - currentStockMicro)
      : remainingToDeduct;
    if (shortfallMicro > 0) {
      oversoldShortfalls.push({
        productId,
        shortfallQty: shortfallMicro / MICRO,
        shortfallMicro,
        status: 'OVERSOLD',
      });
      if (hasShortfalls) {
        const sfId = nextOwnerRecordId('OSF-', now);
        stmts.push(
          auth.db
            .prepare(`
              INSERT INTO owner_return_stock_shortfalls(
                shortfall_id, return_id, product_id, shortfall_micro, unit_cost_paisa,
                status, reason_text, actor_id, created_at_ms
              )
              SELECT ?, ?, ?, ?, 0, 'OVERSOLD', ?, ?, ?
              WHERE ${auth.sql} AND ${guardSql}
            `)
            .bind(sfId, batchId, productId, shortfallMicro, reason, actorId, now, ...auth.bindings, ...guardBinds),
        );
      }
    }
  }

  return { stmts, oversoldShortfalls };
}

export async function completeOwnerReturnBatch(
  scope: OwnerOrStaffWriteScopeLike | null | undefined,
  { token, ownerSubject, payload: rawPayload }: { readonly token?: unknown; readonly ownerSubject?: unknown; readonly payload?: unknown } = {},
) {
  if (!rawPayload || typeof rawPayload !== 'object' || Array.isArray(rawPayload)) {
    return { status: 'invalid', message: 'Invalid sales return payload.' };
  }
  const payload = rawPayload as Record<string, unknown>;
  const hasSplitPayments = Array.isArray(payload.payments) && payload.payments.length > 0;
  let splitPay: ParsedReturnPaymentsSummary | null = null;
  if (hasSplitPayments) {
    const parsedLegs = parseReturnPaymentLegs(payload.payments);
    if (!parsedLegs.ok) {
      return {
        status: parsedLegs.status,
        ...(parsedLegs.code ? { code: parsedLegs.code } : {}),
        message: parsedLegs.message,
      };
    }
    splitPay = parsedLegs.summary;
  }
  const refundMethod = splitPay
    ? (splitPay.bankPaisa > 0 ? 'Bank' : 'Cash')
    : normalizeReturnRefundMethod(payload.refundMethod);
  if (!refundMethod) {
    return { status: 'invalid', message: 'Unsupported refundMethod. Use Cash, Bank, Mobile Banking, or Store Credit.' };
  }
  const operationId = cleanText(payload.operationId ?? '', 64);
  if (operationId === null || (operationId && !OP_RE_RET.test(operationId))) {
    return { status: 'invalid', message: 'Invalid operationId.' };
  }

  // Normalize single-invoice OR multi-invoice (`payload.invoices`) requests into invoice entries
  const invoiceGroups: {
    invoiceId: string;
    items: ParsedSalesReturnItem[];
  }[] = [];
  if (Array.isArray(payload.invoices) && payload.invoices.length > 0) {
    if (payload.invoices.length > 25) {
      return { status: 'invalid', message: 'Maximum 25 invoices per return batch.' };
    }
    const seenInv = new Set<string>();
    for (const grp of payload.invoices) {
      if (!grp || typeof grp !== 'object' || Array.isArray(grp)) {
        return { status: 'invalid', message: 'Invalid invoice group in return batch.' };
      }
      const grpRec = grp as Record<string, unknown>;
      const invId = typeof grpRec.invoiceId === 'string' ? grpRec.invoiceId.trim() : '';
      const parsedGrp = parseSalesReturnItemList(grpRec.items);
      if (!ANY_INV_ID.test(invId) || seenInv.has(invId) || !parsedGrp) {
        return { status: 'invalid', message: 'Each invoice group requires a unique valid invoiceId and valid return items.' };
      }
      seenInv.add(invId);
      invoiceGroups.push({ invoiceId: invId, items: parsedGrp });
    }
  } else {
    const invId = typeof payload.invoiceId === 'string' ? payload.invoiceId.trim() : '';
    const parsed = parseSalesReturnItemList(payload.items);
    if (!ANY_INV_ID.test(invId) || !parsed) {
      return { status: 'invalid', message: 'Valid invoiceId and return items are required.' };
    }
    invoiceGroups.push({ invoiceId: invId, items: parsed });
  }

  const bankAccountId = splitPay
    ? (splitPay.bankLegs[0]?.bankAccountId || '')
    : (refundMethod === 'Bank' ? cleanText(payload?.bankAccountId ?? '', 40) : '');
  const rawCustomerId = typeof payload?.customerId === 'string' && CUS_ID.test(payload.customerId) ? payload.customerId : '';
  const returnDate = typeof payload.date === 'string' && DATE_RE.test(payload.date) ? payload.date : dhakaTodayIso();
  const reason = cleanText(payload.reason ?? '', 250);
  if (reason === null || bankAccountId === null) return { status: 'invalid', message: 'Invalid reason or bankAccountId.' };
  if (!splitPay && refundMethod === 'Bank' && !BANK_ID.test(bankAccountId)) {
    return { status: 'invalid', message: 'Valid active bank account is required for Bank return.' };
  }
  if (refundMethod === 'Store Credit' && !rawCustomerId) {
    return { status: 'invalid', code: 'customer-required', message: 'Valid active customerId is required for Store Credit return.' };
  }

  const auth = await authContext(scope, token);
  if (!auth) return { status: 'denied' };
  const [preAuthRet] = await auth.db.batch<D1QueryResultLike<ReturnsEditsRow>>([
    auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings),
  ]);
  if (preAuthRet?.results?.[0]?.allowed !== 1) return { status: 'denied' };

  const hasBatchExt = await hasTable(auth.db, 'owner_return_batch_extensions');
  const hasLineExt = await hasTable(auth.db, 'owner_return_line_extensions');
  const hasVendorRepl = await hasTable(auth.db, 'owner_vendor_replacements');
  const hasVendors = await hasTable(auth.db, 'owner_vendors');
  const hasVendorLedger = await hasTable(auth.db, 'owner_vendor_ledger');
  const hasSerials = await hasTable(auth.db, 'owner_product_serials');
  const hasTileSpecs = await hasTable(auth.db, 'owner_product_tile_specs');
  const hasDeliveryInfo = await hasTable(auth.db, 'owner_v2_sale_delivery_info');

  // Idempotent operationId replay check
  if (operationId && hasBatchExt) {
    const prevExt = await auth.db
      .prepare(`
        SELECT e.batch_id, e.due_reduced_paisa, e.excess_refund_paisa, e.delivery_deduction_paisa,
               b.total_paisa, b.invoice_id
        FROM owner_return_batch_extensions e
        JOIN owner_return_batches b ON b.batch_id = e.batch_id
        WHERE e.operation_id = ? LIMIT 1
      `)
      .bind(operationId)
      .first<ReturnsEditsRow>();
    if (prevExt?.batch_id) {
      const gate = await auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings).first<ReturnsEditsRow>();
      if (gate?.allowed !== 1) return { status: 'denied' };
      return {
        status: 'replayed',
        batchId: String(prevExt.batch_id),
        totalAmount: Number(prevExt.total_paisa || 0) / 100,
        invoiceIds: [String(prevExt.invoice_id || '')],
        dueReduced: Number(prevExt.due_reduced_paisa || 0) / 100,
        excessRefund: Number(prevExt.excess_refund_paisa || 0) / 100,
        deliveryDeduction: Number(prevExt.delivery_deduction_paisa || 0) / 100,
        cautions: [],
      };
    }
  }

  const hasV1 = await hasTable(auth.db, 'owner_mvp_sale_receipts');
  const hasV2 = await hasTable(auth.db, 'owner_v2_sales');
  const hasSingleReturns = await hasTable(auth.db, 'owner_mvp_sale_return_receipts');
  const hasV2Lots = await hasTable(auth.db, 'owner_v2_stock_lots');
  const hasV1Lots = await hasTable(auth.db, 'owner_mvp_stock_lots');
  const hasSaleLotDraws = await hasTable(auth.db, 'owner_v2_sale_lot_draws');
  const hasReturnRestorations = await hasTable(auth.db, 'owner_return_lot_restorations');

  // Resolve each invoice (V1 or V2), tileReturn math (S09), discount proration & override bounds (S07), serials (S13), vendor checks (S14)
  const resolvedGroups: {
    invoiceId: string;
    items: ParsedSalesReturnItem[];
    kind: 'v1' | 'v2';
    v1Seq: number | null;
    v2Sale: ReturnsEditsRow | null;
  }[] = [];
  const cautions: ReturnType<typeof buildInvoiceCautions> = [];
  const vendorDueTotals = new Map<string, number>();

  for (const grp of invoiceGroups) {
    const v1Match = grp.invoiceId.match(INV_ID);
    let kind: 'v1' | 'v2' | null = null;
    let v1Seq: number | null = null;
    let v2Sale: ReturnsEditsRow | null = null;
    let v2Lines: ReturnsEditsRow[] = [];

    if (v1Match && hasV1) {
      const seq = Number(v1Match[1]);
      const r1 = await auth.db
        .prepare('SELECT sequence, subtotal_paisa FROM owner_mvp_sale_receipts WHERE sequence=? LIMIT 1')
        .bind(seq)
        .first<ReturnsEditsRow>();
      if (r1) {
        kind = 'v1';
        v1Seq = seq;
      }
    }
    if (!kind && hasV2) {
      const r2 = await auth.db
        .prepare(`
          SELECT sequence, invoice_id, customer_id, subtotal_paisa, discount_paisa,
                 total_paisa, paid_paisa, due_paisa, payment_method
          FROM owner_v2_sales WHERE invoice_id=? AND status='Posted' LIMIT 1
        `)
        .bind(grp.invoiceId)
        .first<ReturnsEditsRow>();
      if (r2) {
        kind = 'v2';
        v2Sale = r2;
        const lRes = await auth.db
          .prepare(`
            SELECT product_id, quantity_micro, unit_price_paisa, unit_cost_paisa, line_total_paisa, serial_number
            FROM owner_v2_sale_lines WHERE sale_sequence=? ORDER BY line_number ASC
          `)
          .bind(r2.sequence)
          .all<ReturnsEditsRow>();
        v2Lines = [...(lRes?.results || [])];
        cautions.push(
          ...buildInvoiceCautions({
            invoiceId: String(r2.invoice_id || ''),
            totalPaisa: Number(r2.total_paisa || 0),
            paidPaisa: Number(r2.paid_paisa || 0),
            duePaisa: Number(r2.due_paisa || 0),
            paymentMethod: String(r2.payment_method || 'Cash'),
          }),
        );
      }
    }
    if (!kind) {
      const gate = await auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings).first<ReturnsEditsRow>();
      return gate?.allowed === 1
        ? { status: 'not-found', message: `Invoice ${grp.invoiceId} not found.` }
        : { status: 'denied' };
    }

    for (const it of grp.items) {
      // S09: Loose / partial Tile return math via m05-owner-tile-calculator
      if (it.tileReturn) {
        if (!hasTileSpecs) {
          return { status: 'invalid', message: 'Tile measurement specs table is not enabled.' };
        }
        const specRow = await auth.db
          .prepare(`
            SELECT product_id, enabled, length_text, width_text, dimension_unit,
                   pieces_per_box, box_unit_name, coverage_policy, manufacturer_sqft_per_box_text,
                   default_fulfillment, selling_pricing_unit, purchase_pricing_unit,
                   selling_sqft_price_paisa, purchase_sqft_price_paisa
            FROM owner_product_tile_specs WHERE product_id = ? AND enabled = 1 LIMIT 1
          `)
          .bind(it.productId)
          .first<ReturnsEditsRow>();
        const spec = formatTileSpecRow(specRow);
        if (!spec) {
          return { status: 'invalid', message: `Tile specification not found for ${it.productId}.` };
        }
        try {
          const calc = computeOwnerTileLine(it.productId, spec, it.tileReturn, it.unitPricePaisa);
          it.qtyMicro = calc.qtyMicro;
          it.quantity = calc.qtyMicro / MICRO;
          it.unitPricePaisa = calc.effectiveUnitPricePerPiecePaisa;
          it.unitPrice = calc.effectiveUnitPricePerPiecePaisa / 100;
          if (it.overridePricePaisa === null) {
            it.lineTotalPaisa = calc.lineTotalPaisa;
            it.lineTotal = calc.lineTotalPaisa / 100;
          }
          it.tileSnapshot = calc.snapshot;
        } catch (err) {
          return {
            status: 'invalid',
            message: err instanceof Error ? err.message : 'Invalid tile return parameters.',
          };
        }
      }

      // S07: V2 invoice proration & override bounds 0..grossLineTotal
      const matchingLines = v2Lines.filter((l) => String(l.product_id || '') === it.productId);
      const soldMicro = matchingLines.reduce((s, l) => s + Number(l.quantity_micro || 0), 0);
      const soldGrossPaisa = matchingLines.reduce((s, l) => s + Number(l.line_total_paisa || 0), 0);

      if (kind === 'v2' && soldMicro > 0 && v2Sale) {
        // F-06: Query prior active returns for this (invoiceId, productId) so sequential returns absorb rounding delta in D1
        const priorRow = await auth.db
          .prepare(`
            SELECT
              COALESCE(SUM(${ITEM_QTY_MICRO_SQL}), 0) AS prior_qty_micro,
              COALESCE(SUM(CAST(ROUND(CAST(COALESCE(json_extract(j.value, '$.lineTotal'), 0) AS REAL) * 100) AS INTEGER)), 0) AS prior_net_paisa
            FROM owner_return_batches rb, json_each(rb.items_json) j
            WHERE rb.status = 'Active'
              AND json_type(rb.items_json) = 'array' AND json_type(j.value) = 'object'
              AND COALESCE(json_extract(j.value, '$.invoiceId'), rb.invoice_id) = ?
              AND json_extract(j.value, '$.productId') = ?
          `)
          .bind(grp.invoiceId, it.productId)
          .first<ReturnsEditsRow>();
        const prorated = calculateProratedReturnLinePaisa({
          invoiceSubtotalPaisa: Number(v2Sale.subtotal_paisa || soldGrossPaisa),
          invoiceDiscountPaisa: Number(v2Sale.discount_paisa || 0),
          soldQtyMicro: soldMicro,
          lineTotalPaisa: soldGrossPaisa,
          priorReturnedQtyMicro: Number(priorRow?.prior_qty_micro || 0),
          priorReturnedNetPaisa: Number(priorRow?.prior_net_paisa || 0),
          returnQtyMicro: it.qtyMicro,
        });
        if (it.overridePricePaisa !== null) {
          if (it.overridePricePaisa < prorated.minOverridePaisa || it.overridePricePaisa > prorated.maxOverridePaisa) {
            return {
              status: 'invalid',
              message: `Return price override exceeds original gross line total for ${it.productId}.`,
            };
          }
          it.lineTotalPaisa = it.overridePricePaisa;
          it.lineTotal = it.overridePricePaisa / 100;
          it.unitPricePaisa = it.qtyMicro > 0 ? Math.round((it.overridePricePaisa * MICRO) / it.qtyMicro) : 0;
          it.unitPrice = it.unitPricePaisa / 100;
        } else if (it.unitPricePaisa === null && !it.tileReturn) {
          it.lineTotalPaisa = prorated.proratedNetPaisa;
          it.lineTotal = prorated.proratedNetPaisa / 100;
          it.unitPricePaisa = it.qtyMicro > 0 ? Math.round((prorated.proratedNetPaisa * MICRO) / it.qtyMicro) : 0;
          it.unitPrice = it.unitPricePaisa / 100;
        }
      } else if (it.unitPricePaisa === null && it.overridePricePaisa === null && !it.tileReturn) {
        return { status: 'invalid', message: `Return price is required for ${it.productId}.` };
      }

      // S13: Mandatory Serial/IMEI validation when sold lines carry serial numbers
      if (kind === 'v2') {
        const soldSerials = matchingLines
          .map((l) => String(l.serial_number || '').trim())
          .filter(Boolean);
        if (soldSerials.length > 0) {
          const expectedCount = Math.round(it.qtyMicro / MICRO);
          if (it.returnedSerials.length !== expectedCount || expectedCount <= 0) {
            return {
              status: 'invalid',
              message: `Must select exactly ${expectedCount} sold Serial/IMEI(s) for ${it.productId}.`,
            };
          }
          const soldSet = new Set(soldSerials);
          for (const ser of it.returnedSerials) {
            if (!soldSet.has(ser)) {
              return { status: 'invalid', message: `Serial/IMEI ${ser} was not sold on invoice ${grp.invoiceId}.` };
            }
            if (hasSerials) {
              const serRow = await auth.db
                .prepare('SELECT status, sale_invoice_id FROM owner_product_serials WHERE serial_number=? LIMIT 1')
                .bind(ser)
                .first<ReturnsEditsRow>();
              if (serRow && (serRow.status !== 'Sold' || String(serRow.sale_invoice_id || '') !== grp.invoiceId)) {
                return { status: 'conflict', message: `Serial/IMEI ${ser} is no longer in Sold status for ${grp.invoiceId}.` };
              }
            }
          }
        }
      }

      // S14: Vendor cost & payable pre-validation
      if (['vendor_due_reduce', 'vendor_receivable', 'vendor_replacement_due'].includes(it.vendorReturnMode)) {
        if (!hasVendors) {
          return { status: 'conflict', message: 'Vendors table is not enabled.' };
        }
        const vRow = await auth.db
          .prepare("SELECT vendor_id, payable_paisa, receivable_paisa FROM owner_vendors WHERE vendor_id=? AND status='Active' LIMIT 1")
          .bind(it.vendorId)
          .first<ReturnsEditsRow>();
        if (!vRow) {
          const gate = await auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings).first<ReturnsEditsRow>();
          if (gate?.allowed !== 1) return { status: 'denied' };
          return { status: 'conflict', message: `Active vendor ${it.vendorId} not found.` };
        }
        const fallbackUnitCost = matchingLines.length > 0 ? Number(matchingLines[0].unit_cost_paisa || 0) : (it.unitPricePaisa ?? 0);
        const effUnitCost = it.unitCostPaisa ?? fallbackUnitCost;
        it.unitCostPaisa = effUnitCost;
        const vendorLineCostPaisa = Number((BigInt(it.qtyMicro) * BigInt(effUnitCost) + 500_000n) / 1_000_000n);
        if (it.vendorReturnMode === 'vendor_due_reduce') {
          const acc = (vendorDueTotals.get(it.vendorId) || 0) + vendorLineCostPaisa;
          vendorDueTotals.set(it.vendorId, acc);
          if (Number(vRow.payable_paisa || 0) < acc) {
            const gate = await auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings).first<ReturnsEditsRow>();
            if (gate?.allowed !== 1) return { status: 'denied' };
            return {
              status: 'conflict',
              code: 'VENDOR_ALREADY_PAID',
              message: 'Vendor obligation is already paid. Choose vendor_receivable or vendor_replacement_due instead.',
            };
          }
        }
      }
    }

    resolvedGroups.push({ invoiceId: grp.invoiceId, items: grp.items, kind, v1Seq, v2Sale });
  }

  // S34: Delivery Cost deduction on full return (with goodwill skipDeliveryDeduction toggle)
  let deliveryDeductionPaisa = 0;
  const skipDeliveryDeduction = payload.skipDeliveryDeduction === true;
  const isFullReturnFlag = payload.isFullReturn === true;
  if (resolvedGroups.length === 1 && resolvedGroups[0].kind === 'v2' && hasDeliveryInfo) {
    const dRow = await auth.db
      .prepare('SELECT delivery_cost_paisa, delivery_cost_mode FROM owner_v2_sale_delivery_info WHERE invoice_id=? LIMIT 1')
      .bind(resolvedGroups[0].invoiceId)
      .first<ReturnsEditsRow>();
    if (dRow && Number(dRow.delivery_cost_paisa || 0) > 0) {
      const ded = calculateDeliveryReturnDeductionPaisa({
        deliveryCostPaisa: Number(dRow.delivery_cost_paisa || 0),
        deliveryCostMode: (String(dRow.delivery_cost_mode || 'customer_direct') as DeliveryCostMode),
        isFullReturn: isFullReturnFlag,
        skipDeliveryDeduction,
      });
      deliveryDeductionPaisa = ded.deductionPaisa;
    }
  }

  const grossReturnPaisa = resolvedGroups.reduce(
    (s, g) => s + g.items.reduce((ls, it) => ls + it.lineTotalPaisa, 0),
    0,
  );
  const totalPaisa = Math.max(0, grossReturnPaisa - deliveryDeductionPaisa);
  if (!Number.isSafeInteger(totalPaisa) || totalPaisa <= 0 || totalPaisa > 1_000_000_000_000) {
    return { status: 'invalid', message: 'Return total must be positive.' };
  }

  // S10: Due-first settlement split on V2 invoice with remaining Due
  const settlementMode = payload.settlementMode === 'due_first' ? 'due_first' : 'standard';
  const singleV2 = resolvedGroups.length === 1 && resolvedGroups[0].kind === 'v2' ? resolvedGroups[0].v2Sale : null;
  const effectiveCustomerId = rawCustomerId || (singleV2?.customer_id ? String(singleV2.customer_id) : '');
  const openInvoiceDuePaisa = singleV2 ? Math.max(0, Number(singleV2.due_paisa || 0)) : 0;
  const dueReducedPaisa =
    settlementMode === 'due_first' && singleV2 && openInvoiceDuePaisa > 0
      ? Math.min(openInvoiceDuePaisa, totalPaisa)
      : 0;
  const excessRefundPaisa = Math.max(0, totalPaisa - dueReducedPaisa);
  const expectedMoneyRefundPaisa = settlementMode === 'due_first' ? excessRefundPaisa : totalPaisa;
  if (splitPay) {
    if (splitPay.totalPaisa !== expectedMoneyRefundPaisa) {
      return {
        status: 'invalid',
        message: `Split refund legs (${(splitPay.totalPaisa / 100).toFixed(2)}) must equal refundable amount (${(expectedMoneyRefundPaisa / 100).toFixed(2)}).`,
      };
    }
    if (splitPay.uniqueBankIds.length > 0) {
      const activeBanks = await auth.db
        .prepare(`SELECT account_id FROM owner_bank_accounts WHERE account_id IN (${splitPay.uniqueBankIds.map(() => '?').join(',')}) AND status='Active'`)
        .bind(...splitPay.uniqueBankIds)
        .all<{ readonly account_id: string }>();
      const activeSet = new Set((activeBanks?.results || []).map((r) => r.account_id));
      for (const bid of splitPay.uniqueBankIds) {
        if (!activeSet.has(bid)) {
          return {
            status: 'conflict',
            code: 'ACTIVE_BANK_ACCOUNT_REQUIRED',
            message: 'Selected bank account is inactive or missing.',
          };
        }
      }
    }
  }
  const cashRefundPaisa = splitPay
    ? splitPay.cashPaisa
    : (refundMethod === 'Cash' ? expectedMoneyRefundPaisa : 0);
  const bankRefundLegs: readonly ParsedReturnPaymentLeg[] = splitPay
    ? splitPay.bankLegs
    : (refundMethod === 'Bank' && expectedMoneyRefundPaisa > 0
        ? [{ method: 'Bank', isCash: false, bankAccountId, amountPaisa: expectedMoneyRefundPaisa }]
        : []);
  const bankRefundPaisa = bankRefundLegs.reduce((s, l) => s + l.amountPaisa, 0);
  const bankRefundIds = Array.from(new Set(bankRefundLegs.map((l) => l.bankAccountId)));

  const requireCashSession = cashRefundPaisa > 0 ? await isCashSessionRequired(auth.db) : false;
  const hasCashBook = cashRefundPaisa > 0 ? await hasTable(auth.db, 'owner_cash_book') : false;
  if (cashRefundPaisa > 0 && requireCashSession && !hasCashBook) {
    return { status: 'conflict', message: 'Cash Book table is required for Cash sales return.' };
  }
  const needsCustomerLedger = refundMethod === 'Store Credit' || dueReducedPaisa > 0;
  const hasCustomerLedger = needsCustomerLedger ? await hasTable(auth.db, 'owner_customer_ledger') : false;
  if (refundMethod === 'Store Credit' && !hasCustomerLedger) {
    return { status: 'conflict', message: 'Customer Ledger table is required for Store Credit return.' };
  }

  // Freedom-mode caution gate
  if (payload.requireCautionConfirmation === true && payload.confirmCaution !== true && cautions.length > 0) {
    const gate = await auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings).first<ReturnsEditsRow>();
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
  const invoiceIds = resolvedGroups.map((g) => g.invoiceId);
  const batchInvoiceId = invoiceIds.length === 1 ? invoiceIds[0] : 'MULTI';

  const flatItems: Record<string, unknown>[] = [];
  const restockByProduct = new Map<string, number>();
  for (const grp of resolvedGroups) {
    for (const it of grp.items) {
      flatItems.push({
        invoiceId: grp.invoiceId,
        productId: it.productId,
        ...(it.bundleComponentId ? { bundleComponentId: it.bundleComponentId } : {}),
        quantity: it.quantity,
        unitRefund: it.unitPrice,
        lineTotal: it.lineTotal,
        restock: it.restock,
        vendorReturnMode: it.vendorReturnMode,
        ...(it.vendorId ? { vendorId: it.vendorId } : {}),
        ...(it.returnedSerials.length > 0 ? { returnedSerials: it.returnedSerials } : {}),
        ...(it.tileSnapshot ? { tileSnapshot: it.tileSnapshot } : {}),
      });
      // Only sellable own_shop lines restock inventory (S12 & S14); bundle component restocks component SKU (S08)
      if (it.restock && it.vendorReturnMode === 'own_shop') {
        const restockTargetId = it.bundleComponentId || it.productId;
        restockByProduct.set(restockTargetId, (restockByProduct.get(restockTargetId) || 0) + it.qtyMicro);
      }
    }
  }
  const itemsJson = JSON.stringify(flatItems);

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

  const extraConds: string[] = [];
  const extraBinds: unknown[] = [];
  for (const grp of resolvedGroups) {
    // Aggregate requested qty per productId on this invoice so bundle component returns respect sold qty cleanly
    const reqByProd = new Map<string, number>();
    for (const it of grp.items) {
      extraConds.push(`EXISTS(SELECT 1 FROM products p WHERE p.product_id=? AND p.is_deleted=0)`);
      extraBinds.push(it.productId);
      if (it.bundleComponentId) {
        extraConds.push(`EXISTS(SELECT 1 FROM products p WHERE p.product_id=? AND p.is_deleted=0)`);
        extraBinds.push(it.bundleComponentId);
      }
      reqByProd.set(it.productId, (reqByProd.get(it.productId) || 0) + it.qtyMicro);
    }
    for (const [prodId, reqMicro] of reqByProd.entries()) {
      if (grp.kind === 'v1') {
        extraConds.push(
          `EXISTS(SELECT 1 FROM owner_mvp_sale_receipts r WHERE r.sequence=? AND r.product_id=? AND (r.quantity_micro - (${priorSingleQtySql} + ${priorBatchQtyForInvProdSql})) >= ?)`,
        );
        extraBinds.push(grp.v1Seq, prodId);
        if (hasSingleReturns) extraBinds.push(grp.v1Seq, prodId);
        extraBinds.push(grp.invoiceId, prodId, reqMicro);
      } else {
        extraConds.push(
          `EXISTS(SELECT 1 FROM owner_v2_sales s WHERE s.invoice_id=? AND s.status='Posted' AND (COALESCE((SELECT SUM(l.quantity_micro) FROM owner_v2_sale_lines l WHERE l.sale_sequence=s.sequence AND l.product_id=?), 0) - ${priorBatchQtyForInvProdSql}) >= ?)`,
        );
        extraBinds.push(grp.invoiceId, prodId, grp.invoiceId, prodId, reqMicro);
      }
    }
  }
  if (cashRefundPaisa > 0 && requireCashSession) {
    extraConds.push(`EXISTS(SELECT 1 FROM owner_mvp_cash_sessions WHERE status='Open')`);
  }
  for (const bid of bankRefundIds) {
    extraConds.push(`EXISTS(SELECT 1 FROM owner_bank_accounts WHERE account_id=? AND status='Active')`);
    extraBinds.push(bid);
  }
  if (refundMethod === 'Store Credit') {
    extraConds.push(`EXISTS(SELECT 1 FROM owner_customer_master WHERE customer_id=? AND status='Active')`);
    extraBinds.push(rawCustomerId);
  }
  // F-07: Enforce due_paisa and vendor payable_paisa atomically inside SQL WHERE
  if (dueReducedPaisa > 0 && singleV2) {
    extraConds.push(`EXISTS(SELECT 1 FROM owner_v2_sales s2 WHERE s2.invoice_id=? AND s2.status='Posted' AND s2.due_paisa >= ?)`);
    extraBinds.push(String(singleV2.invoice_id), dueReducedPaisa);
  }
  for (const [vId, reqPayablePaisa] of vendorDueTotals.entries()) {
    if (reqPayablePaisa > 0) {
      extraConds.push(`EXISTS(SELECT 1 FROM owner_vendors v WHERE v.vendor_id=? AND v.status='Active' AND v.payable_paisa >= ?)`);
      extraBinds.push(vId, reqPayablePaisa);
    }
  }

  const batchGuard = `EXISTS(SELECT 1 FROM owner_return_batches WHERE batch_id=?)`;
  const stmts = [
    auth.db
      .prepare(`
        INSERT INTO owner_return_batches(batch_id, invoice_id, return_date, refund_method, total_paisa, items_json, reason_text, status, actor_id, created_at_ms)
        SELECT ?, ?, ?, ?, ?, ?, ?, 'Active', ?, ?
        WHERE ${extraConds.join(' AND ')} AND ${auth.sql}
        RETURNING batch_id
      `)
      .bind(batchId, batchInvoiceId, returnDate, refundMethod, totalPaisa, itemsJson, reason, actorId, now, ...extraBinds, ...auth.bindings),
  ];

  // Persist 0040 batch & line extensions
  if (hasBatchExt) {
    stmts.push(
      auth.db
        .prepare(`
          INSERT INTO owner_return_batch_extensions(
            batch_id, operation_id, last_edit_operation_id, version, customer_id, bank_account_id,
            settlement_mode, due_reduced_paisa, excess_refund_paisa,
            delivery_deduction_paisa, skip_delivery_deduction, is_full_return, updated_at_ms
          )
          SELECT ?, ?, '', 1, ?, ?, ?, ?, ?, ?, ?, ?, ?
          WHERE ${auth.sql} AND ${batchGuard}
        `)
        .bind(
          batchId,
          operationId || null,
          effectiveCustomerId,
          bankAccountId,
          settlementMode,
          dueReducedPaisa,
          excessRefundPaisa,
          deliveryDeductionPaisa,
          skipDeliveryDeduction ? 1 : 0,
          isFullReturnFlag ? 1 : 0,
          now,
          ...auth.bindings,
          batchId,
        ),
    );
  }

  let lineIdx = 0;
  for (const grp of resolvedGroups) {
    for (const it of grp.items) {
      if (hasLineExt) {
        stmts.push(
          auth.db
            .prepare(`
              INSERT INTO owner_return_line_extensions(
                batch_id, line_index, invoice_id, product_id, bundle_component_id,
                restock_flag, vendor_id, vendor_return_mode, delivery_deduction_paisa,
                override_price_paisa, returned_serials_json, tile_return_json,
                unit_cost_paisa, qty_micro, status, created_at_ms
              )
              SELECT ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, 'Active', ?
              WHERE ${auth.sql} AND ${batchGuard}
            `)
            .bind(
              batchId,
              lineIdx,
              grp.invoiceId,
              it.productId,
              it.bundleComponentId,
              it.restock ? 1 : 0,
              it.vendorId,
              it.vendorReturnMode,
              it.overridePricePaisa,
              JSON.stringify(it.returnedSerials),
              JSON.stringify(it.tileSnapshot || {}),
              it.unitCostPaisa ?? 0,
              it.qtyMicro,
              now,
              ...auth.bindings,
              batchId,
            ),
        );
      }

      // S13: Flip returned serials SOLD -> In Stock (sellable) or Defective (damaged)
      if (hasSerials && it.returnedSerials.length > 0) {
        const targetSerStatus = it.restock ? 'In Stock' : 'Defective';
        for (const ser of it.returnedSerials) {
          stmts.push(
            auth.db
              .prepare(`
                UPDATE owner_product_serials
                SET status=?, sale_invoice_id='', customer_name='', customer_phone='',
                    actor_id=?, updated_at_ms=?
                WHERE serial_number=? AND status='Sold' AND ${auth.sql} AND ${batchGuard}
              `)
              .bind(targetSerStatus, actorId, now, ser, ...auth.bindings, batchId),
          );
        }
      }

      // S14: Vendor 3-way return handling
      if (['vendor_due_reduce', 'vendor_receivable', 'vendor_replacement_due'].includes(it.vendorReturnMode)) {
        const effUnitCost = it.unitCostPaisa ?? 0;
        const vCostPaisa = Number((BigInt(it.qtyMicro) * BigInt(effUnitCost) + 500_000n) / 1_000_000n);
        if (it.vendorReturnMode === 'vendor_due_reduce' && hasVendors) {
          stmts.push(
            auth.db
              .prepare(`
                UPDATE owner_vendors
                SET payable_paisa = MAX(0, payable_paisa - ?)
                WHERE vendor_id=? AND status='Active' AND ${auth.sql} AND ${batchGuard}
              `)
              .bind(vCostPaisa, it.vendorId, ...auth.bindings, batchId),
          );
          if (hasVendorLedger) {
            const vleId = nextOwnerRecordId('VLE-RT-', now + lineIdx);
            stmts.push(
              auth.db
                .prepare(`
                  INSERT INTO owner_vendor_ledger(
                    entry_id, vendor_id, entry_date, entry_type, amount_paisa,
                    payment_method, bank_account_id, items_json, notes_text, status, actor_id, created_at_ms
                  )
                  SELECT ?, ?, ?, 'Vendor Return', ?, '', '', ?, ?, 'Active', ?, ?
                  WHERE ${auth.sql} AND ${batchGuard}
                `)
                .bind(
                  vleId,
                  it.vendorId,
                  returnDate,
                  vCostPaisa,
                  JSON.stringify([{ productId: it.productId, qty: it.quantity, unitCost: effUnitCost / 100 }]),
                  `[${batchId}] Vendor due reduction`,
                  actorId,
                  now,
                  ...auth.bindings,
                  batchId,
                ),
            );
          }
        } else if (it.vendorReturnMode === 'vendor_receivable' && hasVendors) {
          stmts.push(
            auth.db
              .prepare(`
                UPDATE owner_vendors
                SET receivable_paisa = receivable_paisa + ?
                WHERE vendor_id=? AND status='Active' AND ${auth.sql} AND ${batchGuard}
              `)
              .bind(vCostPaisa, it.vendorId, ...auth.bindings, batchId),
          );
          if (hasVendorLedger) {
            const vleId = nextOwnerRecordId('VLE-RR-', now + lineIdx);
            stmts.push(
              auth.db
                .prepare(`
                  INSERT INTO owner_vendor_ledger(
                    entry_id, vendor_id, entry_date, entry_type, amount_paisa,
                    payment_method, bank_account_id, items_json, notes_text, status, actor_id, created_at_ms
                  )
                  SELECT ?, ?, ?, 'Vendor Return', ?, '', '', ?, ?, 'Active', ?, ?
                  WHERE ${auth.sql} AND ${batchGuard}
                `)
                .bind(
                  vleId,
                  it.vendorId,
                  returnDate,
                  vCostPaisa,
                  JSON.stringify([{ productId: it.productId, qty: it.quantity, unitCost: effUnitCost / 100 }]),
                  `[${batchId}] Vendor receivable credit`,
                  actorId,
                  now,
                  ...auth.bindings,
                  batchId,
                ),
            );
          }
        } else if (it.vendorReturnMode === 'vendor_replacement_due' && hasVendorRepl) {
          const repId = nextOwnerRecordId('VRP-', now + lineIdx);
          stmts.push(
            auth.db
              .prepare(`
                INSERT INTO owner_vendor_replacements(
                  replacement_id, vendor_id, product_id, return_id, qty_micro, unit_cost_paisa,
                  status, collected_lot_sequence, collected_at_ms, notes_text, actor_id, created_at_ms, updated_at_ms
                )
                SELECT ?, ?, ?, ?, ?, ?, 'OPEN', 0, 0, ?, ?, ?, ?
                WHERE ${auth.sql} AND ${batchGuard}
              `)
              .bind(
                repId,
                it.vendorId,
                it.productId,
                batchId,
                it.qtyMicro,
                effUnitCost,
                reason || `Pending replacement from ${batchId}`,
                actorId,
                now,
                now,
                ...auth.bindings,
                batchId,
              ),
          );
        }
      }
      lineIdx += 1;
    }
  }

  for (const [productId, qtyMicro] of restockByProduct.entries()) {
    stmts.push(
      auth.db
        .prepare(`
          INSERT INTO owner_mvp_product_stock(product_id, quantity_micro)
          SELECT ?, ?
          WHERE ${auth.sql} AND ${batchGuard}
          ON CONFLICT(product_id) DO UPDATE
            SET quantity_micro = owner_mvp_product_stock.quantity_micro + excluded.quantity_micro
        `)
        .bind(productId, qtyMicro, ...auth.bindings, batchId),
    );
  }

  // Restore FIFO stock lots only for restockable own_shop items (exact draw pinning + fallback)
  if (hasV2Lots || hasV1Lots) {
    const fallbackUsedByLotKey = new Map<string, number>();
    for (const grp of resolvedGroups) {
      for (const it of grp.items) {
        if (!it.restock || it.vendorReturnMode !== 'own_shop') continue;
        const targetProductId = it.bundleComponentId || it.productId;
        const saleDraws =
          hasSaleLotDraws && grp.kind === 'v2'
            ? await readSaleLotDrawsForInvoiceProduct(auth.db, grp.invoiceId, targetProductId)
            : [];
        const fallbackCandidates: AvailableLotCandidate[] = [];
        if (saleDraws.length === 0) {
          if (hasV2Lots) {
            const v2Res = await auth.db
              .prepare(`
                SELECT sequence, received_micro, qty_micro, unit_cost_paisa, purchased_on
                FROM owner_v2_stock_lots
                WHERE product_id=? AND status='Active' AND qty_micro < received_micro
                ORDER BY purchased_on DESC, sequence DESC LIMIT 50
              `)
              .bind(targetProductId)
              .all();
            for (const r of v2Res?.results || []) {
              const key = `v2:${Number(r.sequence)}`;
              const alreadyAdded = fallbackUsedByLotKey.get(key) || 0;
              fallbackCandidates.push({
                origin: 'v2',
                sequence: Number(r.sequence),
                productId: targetProductId,
                purchasedOn: String(r.purchased_on || ''),
                receivedMicro: Number(r.received_micro || 0),
                qtyMicro: Math.min(Number(r.received_micro || 0), Number(r.qty_micro || 0) + alreadyAdded),
                unitCostPaisa: Number(r.unit_cost_paisa || 0),
                unitSellPaisa: 0,
              });
            }
          }
          if (hasV1Lots) {
            const v1Res = await auth.db
              .prepare(`
                SELECT sequence, received_micro, qty_micro, unit_cost_paisa, purchased_on
                FROM owner_mvp_stock_lots
                WHERE product_id=? AND qty_micro < received_micro
                ORDER BY purchased_on DESC, sequence DESC LIMIT 50
              `)
              .bind(targetProductId)
              .all();
            for (const r of v1Res?.results || []) {
              const key = `v1:${Number(r.sequence)}`;
              const alreadyAdded = fallbackUsedByLotKey.get(key) || 0;
              fallbackCandidates.push({
                origin: 'v1',
                sequence: Number(r.sequence),
                productId: targetProductId,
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
              auth.db
                .prepare(`
                  UPDATE owner_v2_stock_lots
                  SET qty_micro = MIN(received_micro, qty_micro + ?)
                  WHERE sequence=? AND status='Active' AND ${auth.sql} AND ${batchGuard}
                `)
                .bind(step.restoreMicro, step.lotSequence, ...auth.bindings, batchId),
            );
          } else if (step.lotOrigin === 'v1' && hasV1Lots) {
            stmts.push(
              auth.db
                .prepare(`
                  UPDATE owner_mvp_stock_lots
                  SET qty_micro = MIN(received_micro, qty_micro + ?)
                  WHERE sequence=? AND ${auth.sql} AND ${batchGuard}
                `)
                .bind(step.restoreMicro, step.lotSequence, ...auth.bindings, batchId),
            );
          }
          if (hasSaleLotDraws && step.saleDrawSequence > 0) {
            stmts.push(
              auth.db
                .prepare(`
                  UPDATE owner_v2_sale_lot_draws
                  SET returned_micro = MIN(qty_micro, returned_micro + ?)
                  WHERE sequence=? AND ${auth.sql} AND ${batchGuard}
                `)
                .bind(step.restoreMicro, step.saleDrawSequence, ...auth.bindings, batchId),
            );
          }
          if (hasReturnRestorations) {
            stmts.push(
              auth.db
                .prepare(`
                  INSERT INTO owner_return_lot_restorations(
                    batch_id, invoice_id, product_id, sale_draw_sequence,
                    lot_origin, lot_sequence, qty_micro, unit_cost_paisa, status, created_at_ms
                  )
                  SELECT ?, ?, ?, ?, ?, ?, ?, ?, 'Active', ?
                  WHERE ${auth.sql} AND ${batchGuard}
                `)
                .bind(
                  batchId,
                  grp.invoiceId,
                  targetProductId,
                  step.saleDrawSequence,
                  step.lotOrigin,
                  step.lotSequence,
                  step.restoreMicro,
                  step.unitCostPaisa,
                  now,
                  ...auth.bindings,
                  batchId,
                ),
            );
          }
        }
      }
    }
  }

  // S10: Reduce open V2 invoice due first when settlementMode === 'due_first'
  if (dueReducedPaisa > 0 && singleV2) {
    stmts.push(
      auth.db
        .prepare(`
          UPDATE owner_v2_sales
          SET due_paisa = MAX(0, due_paisa - ?), updated_at_ms = ?
          WHERE invoice_id=? AND status='Posted' AND ${auth.sql} AND ${batchGuard}
        `)
        .bind(dueReducedPaisa, now, String(singleV2.invoice_id), ...auth.bindings, batchId),
    );
    if (effectiveCustomerId && hasCustomerLedger && refundMethod !== 'Store Credit') {
      const dueLedId = nextOwnerRecordId('CRD-', now);
      const dueNotes = reason ? `[${batchId}] Due reduction — ${reason}` : `[${batchId}] Due reduction`;
      stmts.push(
        auth.db
          .prepare(`
            INSERT INTO owner_customer_ledger(
              entry_id, customer_id, entry_date, entry_type, debit_paisa, credit_paisa,
              discount_paisa, payment_method, bank_account_id, invoice_id, notes_text,
              status, actor_id, created_at_ms
            )
            SELECT ?, ?, ?, 'Return', 0, ?, 0, '', '', ?, ?, 'Active', ?, ?
            WHERE ${auth.sql} AND ${batchGuard}
          `)
          .bind(dueLedId, effectiveCustomerId, returnDate, dueReducedPaisa, batchInvoiceId, dueNotes, actorId, now, ...auth.bindings, batchId),
      );
    }
  }

  if (cashRefundPaisa > 0 && hasCashBook) {
    const cashEntryId = nextOwnerRecordId('CSH-', now);
    stmts.push(
      auth.db
        .prepare(`
          INSERT INTO owner_cash_book(
            entry_id, operation_id, cash_sequence, entry_date, source_module, source_id,
            debit_paisa, credit_paisa, description_text, notes_text, actor_id, created_at_ms
          )
          SELECT ?, NULL, s.sequence, ?, 'Sales Return Batch', ?, ?, 0, ?, ?, ?, ?
          FROM owner_mvp_cash_sessions s
          WHERE s.status='Open' AND ${auth.sql} AND ${batchGuard}
          ORDER BY s.sequence DESC LIMIT 1
        `)
        .bind(cashEntryId, returnDate, batchId, cashRefundPaisa, 'Sales return ' + batchInvoiceId, reason, actorId, now, ...auth.bindings, batchId),
    );
  }
  for (let i = 0; i < bankRefundLegs.length; i += 1) {
    const bLeg = bankRefundLegs[i];
    const bankEntryId = nextOwnerRecordId('BKE-', now + i);
    stmts.push(
      auth.db
        .prepare(`
          INSERT INTO owner_bank_book(
            entry_id, bank_account_id, entry_date, entry_type, debit_paisa, credit_paisa,
            reference_text, description_text, notes_text, actor_id, created_at_ms
          )
          SELECT ?, ?, ?, 'Sales Return Batch', ?, 0, ?, ?, ?, ?, ?
          WHERE ${auth.sql} AND ${batchGuard}
        `)
        .bind(bankEntryId, bLeg.bankAccountId, returnDate, bLeg.amountPaisa, batchId, 'Sales return ' + batchInvoiceId, reason, actorId, now, ...auth.bindings, batchId),
      auth.db
        .prepare(`
          UPDATE owner_bank_accounts
          SET current_balance_paisa = current_balance_paisa - ?
          WHERE account_id=? AND status='Active' AND ${auth.sql}
            AND EXISTS(SELECT 1 FROM owner_bank_book WHERE entry_id=?)
        `)
        .bind(bLeg.amountPaisa, bLeg.bankAccountId, ...auth.bindings, bankEntryId),
    );
  }
  if (refundMethod === 'Store Credit') {
    const cusEntryId = nextOwnerRecordId('CRT-', now);
    const scNotes = reason ? `[${batchId}] ${reason}` : `[${batchId}]`;
    stmts.push(
      auth.db
        .prepare(`
          INSERT INTO owner_customer_ledger(
            entry_id, customer_id, entry_date, entry_type, debit_paisa, credit_paisa,
            discount_paisa, payment_method, bank_account_id, invoice_id, notes_text,
            status, actor_id, created_at_ms
          )
          SELECT ?, ?, ?, 'Return', 0, ?, 0, 'Store Credit', '', ?, ?, 'Active', ?, ?
          WHERE ${auth.sql} AND ${batchGuard}
        `)
        .bind(cusEntryId, rawCustomerId, returnDate, totalPaisa, batchInvoiceId, scNotes, actorId, now, ...auth.bindings, batchId),
    );
  }

  stmts.push(
    auth.db
      .prepare(`
        SELECT ${auth.sql} AS allowed,
          EXISTS(SELECT 1 FROM owner_mvp_cash_sessions WHERE status='Open') AS session_ok,
          EXISTS(SELECT 1 FROM owner_bank_accounts WHERE account_id=? AND status='Active') AS bank_ok
      `)
      .bind(...auth.bindings, bankAccountId),
  );

  let results;
  try {
    results = await auth.db.batch<D1QueryResultLike<ReturnsEditsRow>>(stmts);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err ?? '');
    if (/UNIQUE constraint failed.*operation_id/i.test(msg) && operationId && hasBatchExt) {
      const winner = await auth.db
        .prepare(`
          SELECT e.batch_id, e.due_reduced_paisa, e.excess_refund_paisa, e.delivery_deduction_paisa,
                 b.total_paisa, b.invoice_id
          FROM owner_return_batch_extensions e
          JOIN owner_return_batches b ON b.batch_id = e.batch_id
          WHERE e.operation_id = ? LIMIT 1
        `)
        .bind(operationId)
        .first<ReturnsEditsRow>();
      if (winner?.batch_id) {
        return {
          status: 'replayed',
          batchId: String(winner.batch_id),
          totalAmount: Number(winner.total_paisa || 0) / 100,
          invoiceIds: [String(winner.invoice_id || '')],
          dueReduced: Number(winner.due_reduced_paisa || 0) / 100,
          excessRefund: Number(winner.excess_refund_paisa || 0) / 100,
          deliveryDeduction: Number(winner.delivery_deduction_paisa || 0) / 100,
          cautions: [],
        };
      }
    }
    if (/OWNER_CASH_INSUFFICIENT_DRAWER/.test(msg)) {
      return { status: 'insufficient-drawer', message: 'Insufficient cash in active Cash Session drawer for return refund.' };
    }
    if (/OWNER_CASH_SESSION_REQUIRED/.test(msg)) {
      return { status: 'session-required', message: 'Start Day before processing a Cash sales return.' };
    }
    throw err;
  }
  if (results.some((r) => r?.success !== true)) throw new Error('Return batch unavailable');
  const gateRow = results[results.length - 1]?.results?.[0];
  if (gateRow?.allowed !== 1) return { status: 'denied' };
  if (!results[0]?.results?.length) {
    if (cashRefundPaisa > 0 && requireCashSession && gateRow.session_ok === 0) {
      return { status: 'session-required', message: 'Start Day before processing a Cash sales return.' };
    }
    if (bankRefundPaisa > 0 && gateRow.bank_ok === 0) {
      return { status: 'conflict', message: 'Selected bank account is inactive or missing.' };
    }
    return { status: 'conflict', message: 'Return exceeds returnable quantity or references invalid product.' };
  }
  return {
    status: 'created',
    batchId,
    totalAmount: totalPaisa / 100,
    invoiceIds,
    cautions,
    dueReduced: dueReducedPaisa / 100,
    excessRefund: excessRefundPaisa / 100,
    deliveryDeduction: deliveryDeductionPaisa / 100,
  };
}

export async function readOwnerReturnHistory(db: D1DatabaseLike) {
  const rows = [];
  if (await hasTable(db, 'owner_mvp_sale_return_receipts')) {
    const res = await db
      .prepare(`
        SELECT sequence, sale_sequence, product_id, quantity_micro, total_paisa, return_date, reason_text
        FROM owner_mvp_sale_return_receipts ORDER BY sequence DESC LIMIT 500
      `)
      .all();
    for (const r of res?.results || []) {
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
    const res = await db
      .prepare(`
        SELECT batch_id, invoice_id, return_date, refund_method, total_paisa, reason_text
        FROM owner_return_batches WHERE status='Active' ORDER BY sequence DESC LIMIT 500
      `)
      .all();
    for (const r of res?.results || []) {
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
  if (!(await hasTable(db, 'owner_mvp_sale_return_receipts'))) return null;
  const r = await db
    .prepare(`
      SELECT sequence, sale_sequence, product_id, quantity_micro, unit_refund_paisa, total_paisa, return_date, reason_text, notes_text
      FROM owner_mvp_sale_return_receipts WHERE sequence=? LIMIT 1
    `)
    .bind(seq)
    .first();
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
  if (!(await hasTable(db, 'owner_return_batches'))) return null;
  const r = await db
    .prepare(`
      SELECT batch_id, invoice_id, return_date, refund_method, total_paisa, items_json, reason_text, status
      FROM owner_return_batches WHERE batch_id=? LIMIT 1
    `)
    .bind(batchId)
    .first<ReturnsEditsRow>();
  if (!r) return null;

  let extensions: Record<string, unknown> | undefined;
  if (await hasTable(db, 'owner_return_batch_extensions')) {
    const ext = await db
      .prepare(`
        SELECT version, customer_id, bank_account_id, settlement_mode, due_reduced_paisa,
               excess_refund_paisa, delivery_deduction_paisa, skip_delivery_deduction, is_full_return
        FROM owner_return_batch_extensions WHERE batch_id=? LIMIT 1
      `)
      .bind(batchId)
      .first<ReturnsEditsRow>();
    const lineRows = (await hasTable(db, 'owner_return_line_extensions'))
      ? (
          await db
            .prepare(`
              SELECT line_index, invoice_id, product_id, bundle_component_id, restock_flag,
                     vendor_id, vendor_return_mode, delivery_deduction_paisa, override_price_paisa,
                     returned_serials_json, tile_return_json, unit_cost_paisa, qty_micro
              FROM owner_return_line_extensions WHERE batch_id=? AND status='Active'
              ORDER BY line_index ASC
            `)
            .bind(batchId)
            .all<ReturnsEditsRow>()
        )?.results || []
      : [];
    if (ext || lineRows.length > 0) {
      extensions = {
        version: Number(ext?.version || 1),
        customerId: String(ext?.customer_id || ''),
        bankAccountId: String(ext?.bank_account_id || ''),
        settlementMode: String(ext?.settlement_mode || 'standard'),
        dueReduced: Number(ext?.due_reduced_paisa || 0) / 100,
        excessRefund: Number(ext?.excess_refund_paisa || 0) / 100,
        deliveryDeduction: Number(ext?.delivery_deduction_paisa || 0) / 100,
        skipDeliveryDeduction: Number(ext?.skip_delivery_deduction || 0) === 1,
        isFullReturn: Number(ext?.is_full_return || 0) === 1,
        lines: lineRows.map((l) => ({
          lineIndex: Number(l.line_index || 0),
          invoiceId: String(l.invoice_id || ''),
          productId: String(l.product_id || ''),
          bundleComponentId: String(l.bundle_component_id || ''),
          restock: Number(l.restock_flag ?? 1) === 1,
          vendorId: String(l.vendor_id || ''),
          vendorReturnMode: String(l.vendor_return_mode || 'own_shop'),
          overridePrice: l.override_price_paisa !== null && l.override_price_paisa !== undefined ? Number(l.override_price_paisa) / 100 : null,
          returnedSerials: JSON.parse(String(l.returned_serials_json || '[]')),
          tileSnapshot: JSON.parse(String(l.tile_return_json || '{}')),
        })),
      };
    }
  }

  return {
    batchId: r.batch_id,
    invoiceId: r.invoice_id,
    date: r.return_date,
    refundMethod: r.refund_method,
    totalAmount: Number(r.total_paisa || 0) / 100,
    items: JSON.parse(String(r.items_json || '[]')),
    reason: r.reason_text || '',
    status: r.status,
    ...(extensions ? { version: Number(extensions.version || 1), extensions } : {}),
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
  const [preAuthUpd] = await auth.db.batch<D1QueryResultLike<ReturnsEditsRow>>([
    auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings),
  ]);
  if (preAuthUpd?.results?.[0]?.allowed !== 1) return { status: 'denied' };

  // S16: Full atomic Return Edit on active SRB- batch when items array is provided (with expectedVersion CAS + operationId)
  const isFullAtomicEdit = returnId.startsWith('SRB-') && Array.isArray(payload.items);

  if (!isFullAtomicEdit) {
    if (hasImmutableFinancialMutation(payload)) {
      const [gate] = await auth.db.batch<D1QueryResultLike<ReturnsEditsRow>>([
        auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings),
      ]);
      if (gate?.results?.[0]?.allowed !== 1) return { status: 'denied' };
      return {
        status: 'conflict',
        message: 'Sales return financial and item fields cannot be edited directly without a full return edit items payload.',
      };
    }
    const now = Date.now();
    const logId = nextOwnerRecordId('LOG-RET-', now);
    const actorId = 'google:' + String(ownerSubject || 'owner');

    const stmts = [];
    if (returnId.startsWith('SRB-')) {
      stmts.push(
        auth.db
          .prepare(`
            INSERT INTO owner_transaction_edit_log(log_id, entity_type, entity_id, action, reason_text, payload_json, actor_id, created_at_ms)
            SELECT ?, 'SalesReturn', ?, 'UPDATED', ?, ?, ?, ?
            WHERE ${auth.sql}
              AND EXISTS(SELECT 1 FROM owner_return_batches WHERE batch_id=? AND status='Active')
            RETURNING log_id
          `)
          .bind(logId, returnId, reason, JSON.stringify(payload), actorId, now, ...auth.bindings, returnId),
        auth.db
          .prepare(`
            UPDATE owner_return_batches SET reason_text=?
            WHERE batch_id=? AND status='Active' AND ${auth.sql}
              AND EXISTS(SELECT 1 FROM owner_transaction_edit_log WHERE log_id=?)
          `)
          .bind(reason, returnId, ...auth.bindings, logId),
      );
    } else {
      const rm = returnId.match(/^RET-([0-9]{6,})$/);
      if (!rm) {
        const [gate] = await auth.db.batch<D1QueryResultLike<ReturnsEditsRow>>([
          auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings),
        ]);
        return gate?.results?.[0]?.allowed === 1 ? { status: 'not-found' } : { status: 'denied' };
      }
      const seq = Number(rm[1]);
      stmts.push(
        auth.db
          .prepare(`
            INSERT INTO owner_transaction_edit_log(log_id, entity_type, entity_id, action, reason_text, payload_json, actor_id, created_at_ms)
            SELECT ?, 'SalesReturn', ?, 'UPDATED', ?, ?, ?, ?
            WHERE ${auth.sql}
              AND EXISTS(SELECT 1 FROM owner_mvp_sale_return_receipts WHERE sequence=?)
            RETURNING log_id
          `)
          .bind(logId, returnId, reason, JSON.stringify(payload), actorId, now, ...auth.bindings, seq),
      );
    }
    stmts.push(auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings));

    const results = await auth.db.batch<D1QueryResultLike<ReturnsEditsRow>>(stmts);
    if (results.some((r) => r?.success !== true)) throw new Error('Sales return update unavailable');
    const gate = results[results.length - 1];
    if (gate.results?.[0]?.allowed !== 1) return { status: 'denied' };
    if (!results[0]?.results?.length) return { status: 'not-found' };
    return { status: 'updated', returnId, logId };
  }

  // --- Full Atomic Return Edit Engine (S16) ---
  const operationId = cleanText(payload.operationId ?? '', 64) || crypto.randomUUID();
  if (!OP_RE_RET.test(operationId)) return { status: 'invalid', message: 'Invalid operationId.' };
  const parsedNewItems = parseSalesReturnItemList(payload.items);
  if (!parsedNewItems) return { status: 'invalid', message: 'Valid return items are required for Return Edit.' };

  const batch = await auth.db
    .prepare(`
      SELECT batch_id, invoice_id, return_date, refund_method, total_paisa, items_json, reason_text, status, created_at_ms
      FROM owner_return_batches WHERE batch_id=? LIMIT 1
    `)
    .bind(returnId)
    .first<ReturnsEditsRow>();
  if (!batch) {
    const gate = await auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings).first<ReturnsEditsRow>();
    return gate?.allowed === 1 ? { status: 'not-found' } : { status: 'denied' };
  }
  if (batch.status !== 'Active') {
    const gate = await auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings).first<ReturnsEditsRow>();
    if (gate?.allowed !== 1) return { status: 'denied' };
    return { status: 'conflict', message: 'Deleted return batch cannot be edited.' };
  }

  const hasBatchExt = await hasTable(auth.db, 'owner_return_batch_extensions');
  const hasLineExt = await hasTable(auth.db, 'owner_return_line_extensions');
  const hasReturnRestorations = await hasTable(auth.db, 'owner_return_lot_restorations');
  const hasSaleLotDraws = await hasTable(auth.db, 'owner_v2_sale_lot_draws');
  const hasV2Lots = await hasTable(auth.db, 'owner_v2_stock_lots');
  const hasV1Lots = await hasTable(auth.db, 'owner_mvp_stock_lots');
  const hasCustomerLedger = await hasTable(auth.db, 'owner_customer_ledger');
  const hasCashBook = await hasTable(auth.db, 'owner_cash_book');
  const hasBankBook = await hasTable(auth.db, 'owner_bank_book');

  const batchExt = hasBatchExt
    ? await auth.db
        .prepare(`
          SELECT version, last_edit_operation_id, customer_id, bank_account_id,
                 settlement_mode, due_reduced_paisa, excess_refund_paisa
          FROM owner_return_batch_extensions WHERE batch_id=? LIMIT 1
        `)
        .bind(returnId)
        .first<ReturnsEditsRow>()
    : null;

  const currentVersion = Number(batchExt?.version || 1);
  if (batchExt && String(batchExt.last_edit_operation_id || '') === operationId) {
    return {
      status: 'replayed',
      returnId,
      version: currentVersion,
      totalAmount: Number(batch.total_paisa || 0) / 100,
    };
  }
  if (payload.expectedVersion !== undefined && payload.expectedVersion !== null && payload.expectedVersion !== '') {
    const expVer = Number(payload.expectedVersion);
    if (!Number.isSafeInteger(expVer) || expVer < 1) {
      return { status: 'invalid', message: 'Valid expectedVersion is required.' };
    }
    if (expVer !== currentVersion) {
      const gate = await auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings).first<ReturnsEditsRow>();
      if (gate?.allowed !== 1) return { status: 'denied' };
      return { status: 'conflict', message: 'Return batch was modified elsewhere. Reload and try again.' };
    }
  }

  const hasEditSplitPayments = Array.isArray(payload.payments) && payload.payments.length > 0;
  let editSplitPay: ParsedReturnPaymentsSummary | null = null;
  if (hasEditSplitPayments) {
    const parsedEditLegs = parseReturnPaymentLegs(payload.payments);
    if (!parsedEditLegs.ok) {
      return {
        status: parsedEditLegs.status,
        ...(parsedEditLegs.code ? { code: parsedEditLegs.code } : {}),
        message: parsedEditLegs.message,
      };
    }
    editSplitPay = parsedEditLegs.summary;
  }
  const newRefundMethod = editSplitPay
    ? (editSplitPay.bankPaisa > 0 ? 'Bank' : 'Cash')
    : normalizeReturnRefundMethod(payload.refundMethod ?? batch.refund_method);
  if (!newRefundMethod) return { status: 'invalid', message: 'Invalid refundMethod.' };
  const newCustomerId =
    typeof payload.customerId === 'string' && CUS_ID.test(payload.customerId)
      ? payload.customerId
      : String(batchExt?.customer_id || '');
  const newBankAccountId = editSplitPay
    ? (editSplitPay.bankLegs[0]?.bankAccountId || '')
    : (newRefundMethod === 'Bank'
        ? cleanText(payload.bankAccountId ?? batchExt?.bank_account_id ?? '', 40)
        : '');
  if (newBankAccountId === null) return { status: 'invalid', message: 'Invalid bankAccountId.' };
  if (newRefundMethod === 'Store Credit' && !newCustomerId) {
    return { status: 'invalid', code: 'customer-required', message: 'Customer is required for Store Credit.' };
  }
  if (!editSplitPay && newRefundMethod === 'Bank' && !BANK_ID.test(newBankAccountId)) {
    return { status: 'invalid', message: 'Valid active bankAccountId is required.' };
  }

  const newTotalPaisa = parsedNewItems.reduce((s, it) => s + it.lineTotalPaisa, 0);
  if (!Number.isSafeInteger(newTotalPaisa) || newTotalPaisa <= 0) {
    return { status: 'invalid', message: 'Return total must be positive.' };
  }
  if (editSplitPay) {
    if (editSplitPay.totalPaisa !== newTotalPaisa) {
      return { status: 'invalid', message: 'Split refund legs sum must match edited return total.' };
    }
    if (editSplitPay.uniqueBankIds.length > 0) {
      const activeBanks = await auth.db
        .prepare(`SELECT account_id FROM owner_bank_accounts WHERE account_id IN (${editSplitPay.uniqueBankIds.map(() => '?').join(',')}) AND status='Active'`)
        .bind(...editSplitPay.uniqueBankIds)
        .all<{ readonly account_id: string }>();
      const activeSet = new Set((activeBanks?.results || []).map((r) => r.account_id));
      for (const bid of editSplitPay.uniqueBankIds) {
        if (!activeSet.has(bid)) {
          return { status: 'conflict', code: 'ACTIVE_BANK_ACCOUNT_REQUIRED', message: 'Selected bank account is inactive or missing.' };
        }
      }
    }
  }

  // Compute old vs new restocked quantities per product so net delta uses S15 FIFO spillover -> OVERSOLD
  const oldRestockByProd = new Map<string, number>();
  const oldLineExts = hasLineExt
    ? (
        await auth.db
          .prepare("SELECT product_id, bundle_component_id, restock_flag, vendor_return_mode, qty_micro FROM owner_return_line_extensions WHERE batch_id=? AND status='Active'")
          .bind(returnId)
          .all<ReturnsEditsRow>()
      )?.results || []
    : [];
  if (oldLineExts.length > 0) {
    for (const l of oldLineExts) {
      if (Number(l.restock_flag ?? 1) === 1 && String(l.vendor_return_mode || 'own_shop') === 'own_shop') {
        const target = String(l.bundle_component_id || '') || String(l.product_id || '');
        if (target) oldRestockByProd.set(target, (oldRestockByProd.get(target) || 0) + Number(l.qty_micro || 0));
      }
    }
  } else {
    try {
      const parsedOld = JSON.parse(String(batch.items_json || '[]'));
      if (Array.isArray(parsedOld)) {
        for (const it of parsedOld) {
          const pid = typeof it?.productId === 'string' ? it.productId.trim() : '';
          const q = parseMicroQty(it?.quantity ?? it?.returnQty ?? it?.qty);
          if (pid && q !== null && it?.restock !== false) {
            oldRestockByProd.set(pid, (oldRestockByProd.get(pid) || 0) + q);
          }
        }
      }
    } catch { /* ignore */ }
  }

  const newRestockByProd = new Map<string, number>();
  const newFlatItems: Record<string, unknown>[] = [];
  for (const it of parsedNewItems) {
    newFlatItems.push({
      invoiceId: String(batch.invoice_id || ''),
      productId: it.productId,
      ...(it.bundleComponentId ? { bundleComponentId: it.bundleComponentId } : {}),
      quantity: it.quantity,
      unitRefund: it.unitPrice,
      lineTotal: it.lineTotal,
      restock: it.restock,
      vendorReturnMode: it.vendorReturnMode,
    });
    if (it.restock && it.vendorReturnMode === 'own_shop') {
      const target = it.bundleComponentId || it.productId;
      newRestockByProd.set(target, (newRestockByProd.get(target) || 0) + it.qtyMicro);
    }
  }

  const deductByProd = new Map<string, number>();
  const addByProd = new Map<string, number>();
  const allProds = new Set([...oldRestockByProd.keys(), ...newRestockByProd.keys()]);
  for (const pid of allProds) {
    const oldQ = oldRestockByProd.get(pid) || 0;
    const newQ = newRestockByProd.get(pid) || 0;
    if (newQ < oldQ) deductByProd.set(pid, oldQ - newQ);
    else if (newQ > oldQ) addByProd.set(pid, newQ - oldQ);
  }

  const exactRestorations = hasReturnRestorations
    ? (
        await auth.db
          .prepare("SELECT sequence, sale_draw_sequence, product_id, lot_origin, lot_sequence, qty_micro, unit_cost_paisa FROM owner_return_lot_restorations WHERE batch_id=? AND status='Active' ORDER BY sequence ASC")
          .bind(returnId)
          .all<ReturnsEditsRow>()
      )?.results || []
    : [];

  const now = Date.now();
  const today = dhakaTodayIso(now);
  const logId = nextOwnerRecordId('LOG-RET-', now);
  const actorId = 'google:' + String(ownerSubject || 'owner');
  const nextVersion = currentVersion + 1;
  const logGuard = `EXISTS(SELECT 1 FROM owner_transaction_edit_log WHERE log_id=?)`;

  const oldTotalPaisa = Number(batch.total_paisa || 0);
  const oldRefundMethod = String(batch.refund_method || 'Cash');

  const priorCashRow = hasCashBook
    ? await auth.db
        .prepare(`SELECT COALESCE(SUM(debit_paisa - credit_paisa), 0) AS net_cash FROM owner_cash_book WHERE source_id=? AND source_module IN ('Sales Return Batch','Return Reversal')`)
        .bind(returnId)
        .first<{ readonly net_cash?: number | null }>()
    : null;
  const origBankRowsEdit = hasBankBook
    ? (
        await auth.db
          .prepare("SELECT entry_id, bank_account_id, debit_paisa FROM owner_bank_book WHERE reference_text=? AND entry_type='Sales Return Batch' AND is_reversed=0 ORDER BY sequence ASC")
          .bind(returnId)
          .all<{ readonly entry_id: string; readonly bank_account_id: string; readonly debit_paisa: number }>()
      )?.results || []
    : [];
  const oldCashOutPaisa =
    priorCashRow && Number(priorCashRow.net_cash || 0) > 0
      ? Number(priorCashRow.net_cash || 0)
      : (oldRefundMethod === 'Cash' && origBankRowsEdit.length === 0 ? oldTotalPaisa : 0);
  const newCashOutPaisa = editSplitPay
    ? editSplitPay.cashPaisa
    : (newRefundMethod === 'Cash' ? newTotalPaisa : 0);
  const newBankLegsEdit: readonly ParsedReturnPaymentLeg[] = editSplitPay
    ? editSplitPay.bankLegs
    : (newRefundMethod === 'Bank' && newTotalPaisa > 0
        ? [{ method: 'Bank', isCash: false, bankAccountId: newBankAccountId, amountPaisa: newTotalPaisa }]
        : []);
  const newBankIdsEdit = Array.from(new Set(newBankLegsEdit.map((l) => l.bankAccountId)));

  const cashDeltaEdit = newCashOutPaisa - oldCashOutPaisa;
  const needsCashSession =
    cashDeltaEdit !== 0 && (await isCashSessionRequired(auth.db));

  // F-01: Build SQL-time returnable-qty ceiling, active bank/customer, and cash session guards
  const editConds: string[] = [];
  const editBinds: unknown[] = [];
  if (needsCashSession) {
    editConds.push("EXISTS(SELECT 1 FROM owner_mvp_cash_sessions WHERE status='Open')");
  }
  for (const bid of newBankIdsEdit) {
    editConds.push("EXISTS(SELECT 1 FROM owner_bank_accounts WHERE account_id=? AND status='Active')");
    editBinds.push(bid);
  }
  if (newRefundMethod === 'Store Credit') {
    editConds.push("EXISTS(SELECT 1 FROM owner_customer_master WHERE customer_id=? AND status='Active')");
    editBinds.push(newCustomerId);
  }

  const hasV1Sales = await hasTable(auth.db, 'owner_mvp_sale_receipts');
  const hasSingleRet = await hasTable(auth.db, 'owner_mvp_sale_return_receipts');
  const editInvId = String(batch.invoice_id || '');
  const v1MatchEdit = editInvId.match(INV_ID);
  const isV1Edit = Boolean(
    v1MatchEdit &&
      hasV1Sales &&
      (await auth.db
        .prepare('SELECT 1 AS ok FROM owner_mvp_sale_receipts WHERE sequence=? LIMIT 1')
        .bind(Number(v1MatchEdit[1]))
        .first<ReturnsEditsRow>())?.ok === 1,
  );
  const otherBatchQtySql = `COALESCE((
    SELECT SUM(${ITEM_QTY_MICRO_SQL})
    FROM owner_return_batches rb, json_each(rb.items_json) j
    WHERE rb.status='Active' AND rb.batch_id <> ?
      AND json_type(rb.items_json)='array' AND json_type(j.value)='object'
      AND COALESCE(json_extract(j.value, '$.invoiceId'), rb.invoice_id) = ?
      AND json_extract(j.value, '$.productId') = ?
  ), 0)`;
  const singleRetSqlEdit = hasSingleRet
    ? `COALESCE((SELECT SUM(sr.quantity_micro) FROM owner_mvp_sale_return_receipts sr WHERE sr.sale_sequence=? AND sr.product_id=?), 0)`
    : '0';

  const editReqByProd = new Map<string, number>();
  for (const it of parsedNewItems) {
    editConds.push('EXISTS(SELECT 1 FROM products p WHERE p.product_id=? AND p.is_deleted=0)');
    editBinds.push(it.productId);
    if (it.bundleComponentId) {
      editConds.push('EXISTS(SELECT 1 FROM products p WHERE p.product_id=? AND p.is_deleted=0)');
      editBinds.push(it.bundleComponentId);
    }
    editReqByProd.set(it.productId, (editReqByProd.get(it.productId) || 0) + it.qtyMicro);
  }
  if (editInvId && editInvId !== 'MULTI') {
    for (const [prodId, reqMicro] of editReqByProd.entries()) {
      if (isV1Edit && v1MatchEdit) {
        const v1Seq = Number(v1MatchEdit[1]);
        editConds.push(
          `EXISTS(SELECT 1 FROM owner_mvp_sale_receipts r WHERE r.sequence=? AND r.product_id=? AND (r.quantity_micro - (${singleRetSqlEdit} + ${otherBatchQtySql})) >= ?)`,
        );
        editBinds.push(v1Seq, prodId);
        if (hasSingleRet) editBinds.push(v1Seq, prodId);
        editBinds.push(returnId, editInvId, prodId, reqMicro);
      } else {
        editConds.push(
          `EXISTS(SELECT 1 FROM owner_v2_sales s WHERE s.invoice_id=? AND s.status='Posted' AND (COALESCE((SELECT SUM(l.quantity_micro) FROM owner_v2_sale_lines l WHERE l.sale_sequence=s.sequence AND l.product_id=?), 0) - ${otherBatchQtySql}) >= ?)`,
        );
        editBinds.push(editInvId, prodId, returnId, editInvId, prodId, reqMicro);
      }
    }
  }
  const extraEditGuardSql = editConds.length > 0 ? `AND ${editConds.join(' AND ')}` : '';
  const newItemsJson = JSON.stringify(newFlatItems);

  // F-01: Airtight CAS — Statement 1 atomically claims (batch_id, version -> nextVersion, last_edit_operation_id = operationId)
  // before Statement 2 (owner_return_batches) and Statement 3 (owner_transaction_edit_log), so a failed CAS NEVER flips logGuard!
  const stmts: ReturnType<D1DatabaseLike['prepare']>[] = [];
  if (hasBatchExt) {
    if (batchExt) {
      stmts.push(
        auth.db
          .prepare(`
            UPDATE owner_return_batch_extensions
            SET version = version + 1, last_edit_operation_id=?, customer_id=?, bank_account_id=?, updated_at_ms=?
            WHERE batch_id=? AND version=?
              AND EXISTS(SELECT 1 FROM owner_return_batches WHERE batch_id=? AND status='Active')
              ${extraEditGuardSql} AND ${auth.sql}
            RETURNING batch_id, version
          `)
          .bind(operationId, newCustomerId, newBankAccountId, now, returnId, currentVersion, returnId, ...editBinds, ...auth.bindings),
      );
    } else {
      stmts.push(
        auth.db
          .prepare(`
            INSERT INTO owner_return_batch_extensions(
              batch_id, operation_id, last_edit_operation_id, version, customer_id, bank_account_id,
              settlement_mode, due_reduced_paisa, excess_refund_paisa, delivery_deduction_paisa,
              skip_delivery_deduction, is_full_return, updated_at_ms
            )
            SELECT ?, NULL, ?, ?, ?, ?, 'standard', 0, ?, 0, 0, 0, ?
            WHERE NOT EXISTS(SELECT 1 FROM owner_return_batch_extensions WHERE batch_id=?)
              AND EXISTS(SELECT 1 FROM owner_return_batches WHERE batch_id=? AND status='Active')
              ${extraEditGuardSql} AND ${auth.sql}
            RETURNING batch_id, version
          `)
          .bind(returnId, operationId, nextVersion, newCustomerId, newBankAccountId, newTotalPaisa, now, returnId, returnId, ...editBinds, ...auth.bindings),
      );
    }
    const casGuard = `EXISTS(SELECT 1 FROM owner_return_batch_extensions e WHERE e.batch_id=? AND e.last_edit_operation_id=? AND e.version=?)`;
    stmts.push(
      auth.db
        .prepare(`
          UPDATE owner_return_batches
          SET refund_method=?, total_paisa=?, items_json=?, reason_text=?
          WHERE batch_id=? AND status='Active' AND ${casGuard} AND ${auth.sql}
          RETURNING batch_id
        `)
        .bind(newRefundMethod, newTotalPaisa, newItemsJson, reason, returnId, returnId, operationId, nextVersion, ...auth.bindings),
      auth.db
        .prepare(`
          INSERT INTO owner_transaction_edit_log(log_id, entity_type, entity_id, action, reason_text, payload_json, actor_id, created_at_ms)
          SELECT ?, 'SalesReturn', ?, 'UPDATED', ?, ?, ?, ?
          WHERE ${auth.sql} AND ${casGuard}
          RETURNING log_id
        `)
        .bind(logId, returnId, reason, JSON.stringify({ version: nextVersion, totalPaisa: newTotalPaisa, refundMethod: newRefundMethod }), actorId, now, ...auth.bindings, returnId, operationId, nextVersion),
    );
  } else {
    stmts.push(
      auth.db
        .prepare(`
          UPDATE owner_return_batches
          SET refund_method=?, total_paisa=?, items_json=?, reason_text=?
          WHERE batch_id=? AND status='Active' ${extraEditGuardSql} AND ${auth.sql}
          RETURNING batch_id
        `)
        .bind(newRefundMethod, newTotalPaisa, newItemsJson, reason, returnId, ...editBinds, ...auth.bindings),
      auth.db
        .prepare(`
          INSERT INTO owner_transaction_edit_log(log_id, entity_type, entity_id, action, reason_text, payload_json, actor_id, created_at_ms)
          SELECT ?, 'SalesReturn', ?, 'UPDATED', ?, ?, ?, ?
          WHERE ${auth.sql}
            AND EXISTS(SELECT 1 FROM owner_return_batches WHERE batch_id=? AND status='Active' AND refund_method=? AND total_paisa=? AND items_json=? AND reason_text=?)
          RETURNING log_id
        `)
        .bind(logId, returnId, reason, JSON.stringify({ version: nextVersion, totalPaisa: newTotalPaisa, refundMethod: newRefundMethod }), actorId, now, ...auth.bindings, returnId, newRefundMethod, newTotalPaisa, newItemsJson, reason),
    );
  }

  // Stock/lot net deductions using S15 FIFO spillover -> OVERSOLD engine
  const revPlan = await buildShortfallSafeStockReversalStmts(auth, {
    batchId: returnId,
    deductByProduct: deductByProd,
    exactRestorations,
    guardSql: logGuard,
    guardBinds: [logId],
    actorId,
    reason,
    now,
    markRestorationsDeleted: false,
  });
  stmts.push(...revPlan.stmts);

  // Sync owner_return_lot_restorations & sale_draw returned_micro for reduced qty
  if (deductByProd.size > 0 && exactRestorations.length > 0) {
    for (const [pid, dMicro] of deductByProd.entries()) {
      let rem = dMicro;
      for (const r of exactRestorations) {
        if (rem <= 0 || String(r.product_id || '') !== pid) continue;
        const take = Math.min(rem, Number(r.qty_micro || 0));
        if (take <= 0) continue;
        rem -= take;
        if (take >= Number(r.qty_micro || 0)) {
          stmts.push(
            auth.db
              .prepare(`UPDATE owner_return_lot_restorations SET status='Deleted' WHERE sequence=? AND ${auth.sql} AND ${logGuard}`)
              .bind(r.sequence, ...auth.bindings, logId),
          );
        } else {
          stmts.push(
            auth.db
              .prepare(`UPDATE owner_return_lot_restorations SET qty_micro = qty_micro - ? WHERE sequence=? AND ${auth.sql} AND ${logGuard}`)
              .bind(take, r.sequence, ...auth.bindings, logId),
          );
        }
        if (hasSaleLotDraws && Number(r.sale_draw_sequence || 0) > 0) {
          stmts.push(
            auth.db
              .prepare(`UPDATE owner_v2_sale_lot_draws SET returned_micro = MAX(0, returned_micro - ?) WHERE sequence=? AND ${auth.sql} AND ${logGuard}`)
              .bind(take, r.sale_draw_sequence, ...auth.bindings, logId),
          );
        }
      }
    }
  }

  // Stock/lot net additions when edited qty increased
  for (const [pid, aMicro] of addByProd.entries()) {
    stmts.push(
      auth.db
        .prepare(`
          INSERT INTO owner_mvp_product_stock(product_id, quantity_micro)
          SELECT ?, ?
          WHERE ${auth.sql} AND ${logGuard}
          ON CONFLICT(product_id) DO UPDATE
            SET quantity_micro = owner_mvp_product_stock.quantity_micro + excluded.quantity_micro
        `)
        .bind(pid, aMicro, ...auth.bindings, logId),
    );
    if (hasV2Lots || hasV1Lots) {
      const saleDraws = hasSaleLotDraws
        ? await readSaleLotDrawsForInvoiceProduct(auth.db, String(batch.invoice_id || ''), pid)
        : [];
      const plan = planExactReturnLotRestorations(saleDraws, aMicro, []);
      for (const step of plan) {
        const tbl = step.lotOrigin === 'v2' ? 'owner_v2_stock_lots' : 'owner_mvp_stock_lots';
        const statusClause = step.lotOrigin === 'v2' ? "AND status='Active'" : '';
        stmts.push(
          auth.db
            .prepare(`UPDATE ${tbl} SET qty_micro = MIN(received_micro, qty_micro + ?) WHERE sequence=? ${statusClause} AND ${auth.sql} AND ${logGuard}`)
            .bind(step.restoreMicro, step.lotSequence, ...auth.bindings, logId),
        );
      }
    }
  }

  // Update line extensions
  if (hasLineExt) {
    stmts.push(
      auth.db
        .prepare(`UPDATE owner_return_line_extensions SET status='Deleted' WHERE batch_id=? AND status='Active' AND ${auth.sql} AND ${logGuard}`)
        .bind(returnId, ...auth.bindings, logId),
    );
    for (let idx = 0; idx < parsedNewItems.length; idx += 1) {
      const it = parsedNewItems[idx];
      stmts.push(
        auth.db
          .prepare(`
            INSERT INTO owner_return_line_extensions(
              batch_id, line_index, invoice_id, product_id, bundle_component_id,
              restock_flag, vendor_id, vendor_return_mode, delivery_deduction_paisa,
              override_price_paisa, returned_serials_json, tile_return_json,
              unit_cost_paisa, qty_micro, status, created_at_ms
            )
            SELECT ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, '{}', ?, ?, 'Active', ?
            WHERE ${auth.sql} AND ${logGuard}
          `)
          .bind(
            returnId,
            idx,
            String(batch.invoice_id || ''),
            it.productId,
            it.bundleComponentId,
            it.restock ? 1 : 0,
            it.vendorId,
            it.vendorReturnMode,
            it.overridePricePaisa,
            JSON.stringify(it.returnedSerials),
            it.unitCostPaisa ?? 0,
            it.qtyMicro,
            now,
            ...auth.bindings,
            logId,
          ),
      );
    }
  }

  // Financial settlement delta (Cash / Bank / Store Credit + S15 Customer Due Shortfall)
  let customerDueShortfallPaisa = 0;
  if (oldRefundMethod === 'Store Credit' && hasCustomerLedger) {
    const oldLed = await auth.db
      .prepare(`
        SELECT entry_id, customer_id, credit_paisa FROM owner_customer_ledger
        WHERE entry_type='Return' AND payment_method='Store Credit' AND status='Active'
          AND (notes_text LIKE ? OR (invoice_id=? AND credit_paisa=? AND created_at_ms=?))
        ORDER BY sequence ASC LIMIT 1
      `)
      .bind(`[${returnId}]%`, batch.invoice_id, oldTotalPaisa, batch.created_at_ms)
      .first<ReturnsEditsRow>();
    if (oldLed?.entry_id) {
      const ledCusId = String(oldLed.customer_id || newCustomerId);
      const oldNetDue = await readCustomerDerivedNetDuePaisa(auth.db, ledCusId);
      const newCreditDelta = newRefundMethod === 'Store Credit' && ledCusId === newCustomerId ? newTotalPaisa : 0;
      const projectedDue = oldNetDue + Number(oldLed.credit_paisa || 0) - newCreditDelta;
      if (projectedDue > Math.max(0, oldNetDue)) {
        customerDueShortfallPaisa = projectedDue - Math.max(0, oldNetDue);
      }
      stmts.push(
        auth.db
          .prepare(`UPDATE owner_customer_ledger SET status='Cancelled' WHERE entry_id=? AND status='Active' AND ${auth.sql} AND ${logGuard}`)
          .bind(oldLed.entry_id, ...auth.bindings, logId),
      );
    }
  }

  if (cashDeltaEdit !== 0 && hasCashBook) {
    const cId = nextOwnerRecordId('CSH-ED-', now);
    stmts.push(
      auth.db
        .prepare(`
          INSERT INTO owner_cash_book(
            entry_id, operation_id, cash_sequence, entry_date, source_module, source_id,
            debit_paisa, credit_paisa, description_text, notes_text, actor_id, created_at_ms
          )
          SELECT ?, NULL, s.sequence, ?, ?, ?, ?, ?, ?, ?, ?, ?
          FROM owner_mvp_cash_sessions s
          WHERE s.status='Open' AND ${auth.sql} AND ${logGuard}
          ORDER BY s.sequence DESC LIMIT 1
        `)
        .bind(
          cId,
          today,
          cashDeltaEdit > 0 ? 'Sales Return Batch' : 'Return Reversal',
          returnId,
          cashDeltaEdit > 0 ? cashDeltaEdit : 0,
          cashDeltaEdit < 0 ? -cashDeltaEdit : 0,
          'Sales return edit ' + returnId,
          reason,
          actorId,
          now,
          ...auth.bindings,
          logId,
        ),
    );
  }
  if (origBankRowsEdit.length > 0 && hasBankBook) {
    const hasAudit = await hasTable(auth.db, 'owner_audit_events');
    for (let i = 0; i < origBankRowsEdit.length; i += 1) {
      const origBank = origBankRowsEdit[i];
      const legAmt = Number(origBank.debit_paisa || 0);
      if (legAmt <= 0) continue;
      const revId = nextOwnerRecordId('BKE-ER-', now + i);
      stmts.push(
        auth.db
          .prepare(`UPDATE owner_bank_book SET is_reversed=1 WHERE entry_id=? AND is_reversed=0 AND ${auth.sql} AND ${logGuard}`)
          .bind(origBank.entry_id, ...auth.bindings, logId),
        auth.db
          .prepare(`
            INSERT INTO owner_bank_book(
              entry_id, bank_account_id, entry_date, entry_type, debit_paisa, credit_paisa,
              reference_text, description_text, notes_text, reversal_of, actor_id, created_at_ms
            )
            SELECT ?, ?, ?, 'Return Reversal', 0, ?, ?, ?, ?, ?, ?, ?
            WHERE ${auth.sql} AND ${logGuard}
          `)
          .bind(revId, origBank.bank_account_id, today, legAmt, returnId, 'Sales return edit reversal ' + returnId, reason, origBank.entry_id, actorId, now, ...auth.bindings, logId),
        auth.db
          .prepare(`UPDATE owner_bank_accounts SET current_balance_paisa = current_balance_paisa + ? WHERE account_id=? AND ${auth.sql} AND EXISTS(SELECT 1 FROM owner_bank_book WHERE entry_id=?)`)
          .bind(legAmt, origBank.bank_account_id, ...auth.bindings, revId),
        ...(hasAudit
          ? [
              auth.db
                .prepare(`
                  INSERT INTO owner_audit_events(
                    event_id, source_module, action, reference_id, actor_id, summary_text, payload_json, created_at_ms
                  )
                  SELECT ?, 'returns_edit', 'HISTORICAL_INACTIVE_BANK_REVERSAL', ?, ?, ?, ?, ?
                  WHERE ${auth.sql} AND EXISTS(SELECT 1 FROM owner_bank_book WHERE entry_id=?)
                    AND EXISTS(SELECT 1 FROM owner_bank_accounts WHERE account_id=? AND status='Inactive')
                `)
                .bind(
                  nextOwnerRecordId('AUD-RIBR-', now + i + 20),
                  returnId,
                  actorId,
                  `Return edit reversal ${returnId} posted to inactive bank ${origBank.bank_account_id}`,
                  JSON.stringify({ returnId, bankAccountId: origBank.bank_account_id }),
                  now,
                  ...auth.bindings,
                  revId,
                  origBank.bank_account_id,
                ),
            ]
          : []),
      );
    }
  }
  if (newBankLegsEdit.length > 0 && hasBankBook) {
    for (let i = 0; i < newBankLegsEdit.length; i += 1) {
      const bLeg = newBankLegsEdit[i];
      const bNew = nextOwnerRecordId('BKE-EN-', now + i + 1);
      stmts.push(
        auth.db
          .prepare(`
            INSERT INTO owner_bank_book(
              entry_id, bank_account_id, entry_date, entry_type, debit_paisa, credit_paisa,
              reference_text, description_text, notes_text, actor_id, created_at_ms
            )
            SELECT ?, ?, ?, 'Sales Return Batch', ?, 0, ?, ?, ?, ?, ?
            WHERE ${auth.sql} AND ${logGuard}
          `)
          .bind(bNew, bLeg.bankAccountId, today, bLeg.amountPaisa, returnId, 'Sales return edit ' + returnId, reason, actorId, now, ...auth.bindings, logId),
        auth.db
          .prepare(`UPDATE owner_bank_accounts SET current_balance_paisa = current_balance_paisa - ? WHERE account_id=? AND status='Active' AND ${auth.sql} AND EXISTS(SELECT 1 FROM owner_bank_book WHERE entry_id=?)`)
          .bind(bLeg.amountPaisa, bLeg.bankAccountId, ...auth.bindings, bNew),
      );
    }
  }

  if (newRefundMethod === 'Store Credit' && newCustomerId && hasCustomerLedger) {
    const newLedId = nextOwnerRecordId('CRT-ED-', now);
    stmts.push(
      auth.db
        .prepare(`
          INSERT INTO owner_customer_ledger(
            entry_id, customer_id, entry_date, entry_type, debit_paisa, credit_paisa,
            discount_paisa, payment_method, bank_account_id, invoice_id, notes_text,
            status, actor_id, created_at_ms
          )
          SELECT ?, ?, ?, 'Return', 0, ?, 0, 'Store Credit', '', ?, ?, 'Active', ?, ?
          WHERE ${auth.sql} AND ${logGuard}
        `)
        .bind(newLedId, newCustomerId, today, newTotalPaisa, String(batch.invoice_id || ''), `[${returnId}] ${reason}`, actorId, now, ...auth.bindings, logId),
    );
  }

  stmts.push(auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings));
  let results;
  try {
    results = await auth.db.batch<D1QueryResultLike<ReturnsEditsRow>>(stmts);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err ?? '');
    if (/OWNER_CASH_INSUFFICIENT_DRAWER/.test(msg)) {
      return { status: 'insufficient-drawer', message: 'Insufficient cash in active Cash Session drawer for return edit.' };
    }
    if (/OWNER_CASH_SESSION_REQUIRED/.test(msg)) {
      return { status: 'session-required', message: 'Start Day before editing a Cash sales return.' };
    }
    throw err;
  }
  if (results.some((r) => r?.success !== true)) throw new Error('Sales return update unavailable');
  if (results[results.length - 1]?.results?.[0]?.allowed !== 1) return { status: 'denied' };
  if (!results[0]?.results?.length) {
    return { status: 'conflict', message: 'Return batch version changed, exceeds returnable quantity, invalid bank/customer, or cash session closed.' };
  }
  return {
    status: 'updated',
    returnId,
    logId,
    version: nextVersion,
    totalAmount: newTotalPaisa / 100,
    oversoldShortfalls: revPlan.oversoldShortfalls,
    customerDueShortfall: customerDueShortfallPaisa / 100,
  };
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
  const [preAuthDel] = await auth.db.batch<D1QueryResultLike<ReturnsEditsRow>>([
    auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings),
  ]);
  if (preAuthDel?.results?.[0]?.allowed !== 1) return { status: 'denied' };
  const now = Date.now();
  const logId = nextOwnerRecordId('LOG-DEL-', now);
  const actorId = 'google:' + String(ownerSubject || 'owner');
  const today = dhakaTodayIso(now);

  if (!returnId.startsWith('SRB-')) {
    const allowedRow = await auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings).first();
    if (allowedRow?.allowed !== 1) return { status: 'denied' };
    return { status: 'conflict', message: 'Immutable MVP sales return receipts cannot be deleted.' };
  }

  const batch = await auth.db
    .prepare(`
      SELECT batch_id, invoice_id, return_date, refund_method, total_paisa, items_json, status, created_at_ms
      FROM owner_return_batches WHERE batch_id=? LIMIT 1
    `)
    .bind(returnId)
    .first<ReturnsEditsRow>();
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

  const parsedItems: { productId: string; qtyMicro: number; restock: boolean }[] = [];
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
        const restock = it?.restock !== false && (!it?.vendorReturnMode || it.vendorReturnMode === 'own_shop');
        const targetId = typeof it?.bundleComponentId === 'string' && PRODUCT_ID.test(it.bundleComponentId)
          ? it.bundleComponentId
          : productId;
        parsedItems.push({ productId: targetId, qtyMicro, restock });
      }
    }
  } catch {
    itemsValid = false;
  }
  if (!itemsValid) {
    const allowedRow = await auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings).first();
    if (allowedRow?.allowed !== 1) return { status: 'denied' };
    return { status: 'conflict', message: 'Corrupt or empty return batch items; stock reversal aborted.' };
  }

  const hasBatchExt = await hasTable(auth.db, 'owner_return_batch_extensions');
  const hasLineExt = await hasTable(auth.db, 'owner_return_line_extensions');
  const hasVendorRepl = await hasTable(auth.db, 'owner_vendor_replacements');
  const hasVendors = await hasTable(auth.db, 'owner_vendors');
  const hasSerials = await hasTable(auth.db, 'owner_product_serials');
  const hasReturnRestorations = await hasTable(auth.db, 'owner_return_lot_restorations');

  const batchExt = hasBatchExt
    ? await auth.db
        .prepare('SELECT customer_id, settlement_mode, due_reduced_paisa, excess_refund_paisa FROM owner_return_batch_extensions WHERE batch_id=? LIMIT 1')
        .bind(returnId)
        .first<ReturnsEditsRow>()
    : null;
  const lineExts = hasLineExt
    ? (
        await auth.db
          .prepare("SELECT product_id, bundle_component_id, restock_flag, vendor_id, vendor_return_mode, returned_serials_json, unit_cost_paisa, qty_micro, invoice_id FROM owner_return_line_extensions WHERE batch_id=? AND status='Active'")
          .bind(returnId)
          .all<ReturnsEditsRow>()
      )?.results || []
    : [];

  const totalPaisa = Number(batch.total_paisa || 0);
  const dueReducedPaisa = Number(batchExt?.due_reduced_paisa || 0);
  const isDueFirst = String(batchExt?.settlement_mode || '') === 'due_first';
  const isCash = batch.refund_method === 'Cash';
  const isStoreCredit = batch.refund_method === 'Store Credit';

  const hasCashBookTableDel = await hasTable(auth.db, 'owner_cash_book');
  const hasBankBookTableDel = await hasTable(auth.db, 'owner_bank_book');
  const origCashRowDel = hasCashBookTableDel
    ? await auth.db
        .prepare(`SELECT COALESCE(SUM(debit_paisa - credit_paisa), 0) AS net_cash FROM owner_cash_book WHERE source_id=? AND source_module IN ('Sales Return Batch','Return Reversal')`)
        .bind(returnId)
        .first<{ readonly net_cash?: number | null }>()
    : null;
  const origBankRowsDel = hasBankBookTableDel
    ? (
        await auth.db
          .prepare("SELECT entry_id, bank_account_id, debit_paisa FROM owner_bank_book WHERE reference_text=? AND entry_type='Sales Return Batch' AND is_reversed=0 ORDER BY sequence ASC")
          .bind(returnId)
          .all<{ readonly entry_id: string; readonly bank_account_id: string; readonly debit_paisa: number }>()
      )?.results || []
    : [];

  const legacyCashToReversePaisa = isCash ? (isDueFirst ? Number(batchExt?.excess_refund_paisa || 0) : totalPaisa) : 0;
  const cashToReversePaisa =
    origCashRowDel && Number(origCashRowDel.net_cash || 0) > 0
      ? Number(origCashRowDel.net_cash || 0)
      : (origBankRowsDel.length === 0 ? legacyCashToReversePaisa : 0);

  const requireCashSession = cashToReversePaisa > 0 ? await isCashSessionRequired(auth.db) : false;
  const hasCashBook = cashToReversePaisa > 0 && hasCashBookTableDel;
  if (cashToReversePaisa > 0 && requireCashSession && !hasCashBook) {
    const allowedRow = await auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings).first();
    if (allowedRow?.allowed !== 1) return { status: 'denied' };
    return { status: 'conflict', message: 'Cash Book table is required to reverse a Cash sales return.' };
  }
  const hasCustomerLedger = (isStoreCredit || dueReducedPaisa > 0) ? await hasTable(auth.db, 'owner_customer_ledger') : false;
  if (isStoreCredit && totalPaisa > 0 && !hasCustomerLedger) {
    const allowedRow = await auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings).first();
    if (allowedRow?.allowed !== 1) return { status: 'denied' };
    return { status: 'conflict', message: 'Customer Ledger table is required to reverse a Store Credit return.' };
  }
  const hasAuditDel = origBankRowsDel.length > 0 ? await hasTable(auth.db, 'owner_audit_events') : false;

  const exactRestorations = hasReturnRestorations
    ? (
        await auth.db
          .prepare("SELECT sequence, sale_draw_sequence, product_id, lot_origin, lot_sequence, qty_micro FROM owner_return_lot_restorations WHERE batch_id=? AND status='Active' ORDER BY sequence ASC")
          .bind(returnId)
          .all<ReturnsEditsRow>()
      )?.results || []
    : [];

  const stockByProduct = new Map<string, number>();
  for (const it of parsedItems) {
    if (!it.restock) continue;
    stockByProduct.set(it.productId, (stockByProduct.get(it.productId) || 0) + it.qtyMicro);
  }

  // S15: Do NOT hard-block return deletion when stock was resold; FIFO spillover -> OVERSOLD shortfall preserves conservation!
  const updConds = [`batch_id=?`, `status='Active'`];
  const updBinds: unknown[] = [returnId];
  if (cashToReversePaisa > 0 && requireCashSession) {
    updConds.push(`EXISTS(SELECT 1 FROM owner_mvp_cash_sessions WHERE status='Open')`);
  }
  updConds.push(auth.sql);
  updBinds.push(...auth.bindings);

  const logGuard = `EXISTS(SELECT 1 FROM owner_transaction_edit_log WHERE log_id=?)`;
  const stmts = [
    auth.db
      .prepare(`
        UPDATE owner_return_batches SET status='Deleted'
        WHERE ${updConds.join(' AND ')}
        RETURNING batch_id
      `)
      .bind(...updBinds),
    auth.db
      .prepare(`
        INSERT INTO owner_transaction_edit_log(log_id, entity_type, entity_id, action, reason_text, payload_json, actor_id, created_at_ms)
        SELECT ?, 'SalesReturn', ?, 'DELETED', ?, '{}', ?, ?
        WHERE ${auth.sql}
          AND EXISTS(SELECT 1 FROM owner_return_batches WHERE batch_id=? AND status='Deleted')
          AND NOT EXISTS(SELECT 1 FROM owner_transaction_edit_log WHERE entity_type='SalesReturn' AND entity_id=? AND action='DELETED')
        RETURNING log_id
      `)
      .bind(logId, returnId, cleanReason, actorId, now, ...auth.bindings, returnId, returnId),
  ];

  // S15 Stock & FIFO Lot reversal with spillover -> OVERSOLD shortfall
  const revPlan = await buildShortfallSafeStockReversalStmts(auth, {
    batchId: returnId,
    deductByProduct: stockByProduct,
    exactRestorations,
    guardSql: logGuard,
    guardBinds: [logId],
    actorId,
    reason: cleanReason,
    now,
    markRestorationsDeleted: true,
  });
  stmts.push(...revPlan.stmts);

  // Mark line extensions deleted, reverse serials & vendor adjustments
  if (hasLineExt && lineExts.length > 0) {
    stmts.push(
      auth.db
        .prepare(`UPDATE owner_return_line_extensions SET status='Deleted' WHERE batch_id=? AND status='Active' AND ${auth.sql} AND ${logGuard}`)
        .bind(returnId, ...auth.bindings, logId),
    );
    for (const l of lineExts) {
      if (hasSerials) {
        try {
          const sers = JSON.parse(String(l.returned_serials_json || '[]'));
          if (Array.isArray(sers)) {
            for (const ser of sers) {
              stmts.push(
                auth.db
                  .prepare(`
                    UPDATE owner_product_serials
                    SET status='Sold', sale_invoice_id=?, actor_id=?, updated_at_ms=?
                    WHERE serial_number=? AND status IN ('In Stock','Defective') AND ${auth.sql} AND ${logGuard}
                  `)
                  .bind(String(l.invoice_id || batch.invoice_id || ''), actorId, now, String(ser), ...auth.bindings, logId),
              );
            }
          }
        } catch { /* ignore */ }
      }
      const mode = String(l.vendor_return_mode || 'own_shop');
      const vId = String(l.vendor_id || '');
      const vCostPaisa = Number((BigInt(Number(l.qty_micro || 0)) * BigInt(Number(l.unit_cost_paisa || 0)) + 500_000n) / 1_000_000n);
      if (vId && hasVendors && mode === 'vendor_due_reduce' && vCostPaisa > 0) {
        stmts.push(
          auth.db
            .prepare(`UPDATE owner_vendors SET payable_paisa = payable_paisa + ? WHERE vendor_id=? AND ${auth.sql} AND ${logGuard}`)
            .bind(vCostPaisa, vId, ...auth.bindings, logId),
        );
      } else if (vId && hasVendors && mode === 'vendor_receivable' && vCostPaisa > 0) {
        stmts.push(
          auth.db
            .prepare(`UPDATE owner_vendors SET receivable_paisa = MAX(0, receivable_paisa - ?) WHERE vendor_id=? AND ${auth.sql} AND ${logGuard}`)
            .bind(vCostPaisa, vId, ...auth.bindings, logId),
        );
      }
    }
  }
  if (hasVendorRepl) {
    stmts.push(
      auth.db
        .prepare(`UPDATE owner_vendor_replacements SET status='VOIDED', updated_at_ms=? WHERE return_id=? AND status='OPEN' AND ${auth.sql} AND ${logGuard}`)
        .bind(now, returnId, ...auth.bindings, logId),
    );
  }

  // Reverse due-first reduction on V2 sale
  if (dueReducedPaisa > 0 && batch.invoice_id && batch.invoice_id !== 'MULTI') {
    stmts.push(
      auth.db
        .prepare(`UPDATE owner_v2_sales SET due_paisa = due_paisa + ?, updated_at_ms=? WHERE invoice_id=? AND status='Posted' AND ${auth.sql} AND ${logGuard}`)
        .bind(dueReducedPaisa, now, batch.invoice_id, ...auth.bindings, logId),
    );
  }

  if (cashToReversePaisa > 0 && hasCashBook) {
    const cashEntryId = nextOwnerRecordId('CSH-', now);
    stmts.push(
      auth.db
        .prepare(`
          INSERT INTO owner_cash_book(
            entry_id, operation_id, cash_sequence, entry_date, source_module, source_id,
            debit_paisa, credit_paisa, description_text, notes_text, actor_id, created_at_ms
          )
          SELECT ?, NULL, s.sequence, ?, 'Return Reversal', ?, 0, ?, ?, ?, ?, ?
          FROM owner_mvp_cash_sessions s
          WHERE s.status='Open' AND ${auth.sql} AND ${logGuard}
          ORDER BY s.sequence DESC LIMIT 1
        `)
        .bind(cashEntryId, today, returnId, cashToReversePaisa, 'Sales return delete ' + returnId, cleanReason, actorId, now, ...auth.bindings, logId),
    );
  }
  for (let i = 0; i < origBankRowsDel.length; i += 1) {
    const ob = origBankRowsDel[i];
    const legAmt = Number(ob.debit_paisa || 0);
    if (legAmt <= 0) continue;
    const revId = nextOwnerRecordId('BKE-REV-', now + i);
    stmts.push(
      auth.db
        .prepare(`
          UPDATE owner_bank_book SET is_reversed=1
          WHERE entry_id=? AND is_reversed=0 AND ${auth.sql} AND ${logGuard}
        `)
        .bind(ob.entry_id, ...auth.bindings, logId),
      auth.db
        .prepare(`
          INSERT INTO owner_bank_book(
            entry_id, bank_account_id, entry_date, entry_type, debit_paisa, credit_paisa,
            reference_text, description_text, notes_text, reversal_of, actor_id, created_at_ms
          )
          SELECT ?, ?, ?, 'Return Reversal', 0, ?, ?, ?, ?, ?, ?, ?
          WHERE ${auth.sql} AND ${logGuard}
        `)
        .bind(revId, ob.bank_account_id, today, legAmt, returnId, 'Sales return delete ' + returnId, cleanReason, ob.entry_id, actorId, now, ...auth.bindings, logId),
      auth.db
        .prepare(`
          UPDATE owner_bank_accounts
          SET current_balance_paisa = current_balance_paisa + ?
          WHERE account_id=? AND ${auth.sql} AND EXISTS(SELECT 1 FROM owner_bank_book WHERE entry_id=?)
        `)
        .bind(legAmt, ob.bank_account_id, ...auth.bindings, revId),
      ...(hasAuditDel
        ? [
            auth.db
              .prepare(`
                INSERT INTO owner_audit_events(
                  event_id, source_module, action, reference_id, actor_id, summary_text, payload_json, created_at_ms
                )
                SELECT ?, 'returns_delete', 'HISTORICAL_INACTIVE_BANK_REVERSAL', ?, ?, ?, ?, ?
                WHERE ${auth.sql} AND EXISTS(SELECT 1 FROM owner_bank_book WHERE entry_id=?)
                  AND EXISTS(SELECT 1 FROM owner_bank_accounts WHERE account_id=? AND status='Inactive')
              `)
              .bind(
                nextOwnerRecordId('AUD-RDBR-', now + i + 20),
                returnId,
                actorId,
                `Sales return delete ${returnId} reversed into inactive bank ${ob.bank_account_id}`,
                JSON.stringify({ returnId, bankAccountId: ob.bank_account_id, amountPaisa: legAmt }),
                now,
                ...auth.bindings,
                revId,
                ob.bank_account_id,
              ),
          ]
        : []),
    );
  }

  // S15: Cancel Store Credit / Due-reduction Return ledger row and compute spent Store Credit -> Customer Due shortfall
  let customerDueShortfallPaisa = 0;
  if ((isStoreCredit || dueReducedPaisa > 0) && hasCustomerLedger) {
    const ledRow = await auth.db
      .prepare(`
        SELECT entry_id, customer_id, credit_paisa
        FROM owner_customer_ledger
        WHERE entry_type='Return' AND status='Active'
          AND (notes_text LIKE ? OR (payment_method='Store Credit' AND invoice_id=? AND credit_paisa=? AND created_at_ms=?))
        ORDER BY sequence ASC LIMIT 1
      `)
      .bind(`[${returnId}]%`, batch.invoice_id, totalPaisa, batch.created_at_ms)
      .first<ReturnsEditsRow>();
    if (ledRow?.entry_id) {
      if (isStoreCredit && ledRow.customer_id) {
        const oldNetDue = await readCustomerDerivedNetDuePaisa(auth.db, String(ledRow.customer_id));
        const newNetDue = oldNetDue + Number(ledRow.credit_paisa || 0);
        if (newNetDue > Math.max(0, oldNetDue)) {
          customerDueShortfallPaisa = newNetDue - Math.max(0, oldNetDue);
        }
      }
      stmts.push(
        auth.db
          .prepare(`
            UPDATE owner_customer_ledger
            SET status='Cancelled'
            WHERE entry_id=? AND status='Active' AND ${auth.sql} AND ${logGuard}
          `)
          .bind(ledRow.entry_id, ...auth.bindings, logId),
      );
    }
  }

  if (await hasTable(auth.db, 'owner_delete_log')) {
    const delId = nextOwnerRecordId('DEL-', now);
    stmts.push(
      auth.db
        .prepare(`
          INSERT INTO owner_delete_log(
            delete_id, module_key, record_id, record_date, amount_paisa, display_name,
            reason_text, snapshot_json, actor_id, created_at_ms
          )
          SELECT ?, 'sales_return', ?, ?, ?, ?, ?, ?, ?, ?
          WHERE ${auth.sql} AND ${logGuard}
        `)
        .bind(delId, returnId, batch.return_date || today, totalPaisa, batch.invoice_id || returnId, cleanReason, JSON.stringify(batch), actorId, now, ...auth.bindings, logId),
    );
  }

  stmts.push(
    auth.db
      .prepare(`
        SELECT ${auth.sql} AS allowed,
          EXISTS(SELECT 1 FROM owner_mvp_cash_sessions WHERE status='Open') AS session_ok
      `)
      .bind(...auth.bindings),
  );

  const results = await auth.db.batch<D1QueryResultLike<ReturnsEditsRow>>(stmts);
  if (results.some((r) => r?.success !== true)) throw new Error('Sales return delete unavailable');
  const gateRow = results[results.length - 1]?.results?.[0];
  if (gateRow?.allowed !== 1) return { status: 'denied' };
  if (!results[0]?.results?.length) {
    if (cashToReversePaisa > 0 && requireCashSession && gateRow.session_ok === 0) {
      return { status: 'session-required', message: 'Start Day before deleting a Cash sales return.' };
    }
    return { status: 'conflict', message: 'Sales return batch could not be deleted or was already deleted.' };
  }
  return {
    status: 'deleted',
    returnId,
    logId,
    oversoldShortfalls: revPlan.oversoldShortfalls,
    customerDueShortfall: customerDueShortfallPaisa / 100,
  };
}
