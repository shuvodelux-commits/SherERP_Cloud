/**
 * M06/M07 SB-SALES-02 Backend Engine:
 * - 4 granular Sales settings toggles (S30)
 * - Pure accounting calculators: rounding (S01), discount proration + override bounds (S07),
 *   bundle component share (S08), delivery cost return deduction (S34)
 * - Non-transactional pre-print Delivery/Courier/Address/Note snapshot updater (S35)
 * - Vendor pending replacement listing & atomic collection (S14)
 * - Store Credit balance/ledger reader, apply-to-invoice, and reversible refund void (S17)
 */
import type {
  D1DatabaseLike,
  D1PreparedStatementLike,
  D1QueryResultLike,
} from '../types/worker-env.js';
import {
  resolveOwnerOrStaffAuthContext,
  type OwnerOrStaffWriteScopeLike,
} from './m03-owner-sql-auth.ts';
import { nextOwnerRecordId } from './m03-owner-record-id.ts';
import { dhakaTodayIso } from './m03-owner-dhaka-date.ts';

export const SALES_TOGGLE_KEYS = Object.freeze([
  'Enable Installments',
  'Enable Local Delivery',
  'Enable Courier Booking Memo',
  'Enable Delivery Address Note',
] as const);

export type SalesToggleKey = (typeof SALES_TOGGLE_KEYS)[number];

export type DeliveryCostMode = 'shop_owner' | 'customer_add' | 'customer_direct';

export type VendorReturnMode =
  | 'own_shop'
  | 'vendor_due_reduce'
  | 'vendor_receivable'
  | 'vendor_replacement_due'
  | 'damaged';

export interface ProratedReturnLineInput {
  readonly invoiceSubtotalPaisa: number;
  readonly invoiceDiscountPaisa: number;
  readonly soldQtyMicro: number;
  readonly lineTotalPaisa: number;
  readonly priorReturnedQtyMicro: number;
  readonly priorReturnedNetPaisa: number;
  readonly returnQtyMicro: number;
}

export interface ProratedReturnLineResult {
  readonly grossReturnPaisa: number;
  readonly lineNetTotalPaisa: number;
  readonly proratedNetPaisa: number;
  readonly minOverridePaisa: number;
  readonly maxOverridePaisa: number;
}

export interface BundleComponentReturnShareInput {
  readonly bundleNetSoldPaisa: number;
  readonly componentWeightPaisa: number;
  readonly totalBundleWeightPaisa: number;
  readonly returnQtyMicro: number;
  readonly soldComponentQtyMicro: number;
}

export interface DeliveryReturnDeductionInput {
  readonly deliveryCostPaisa: number;
  readonly deliveryCostMode: DeliveryCostMode;
  readonly isFullReturn: boolean;
  readonly skipDeliveryDeduction: boolean;
  readonly partialReturnRatioNumerator?: number;
  readonly partialReturnRatioDenominator?: number;
}

export interface DeliveryReturnDeductionResult {
  readonly deductionPaisa: number;
  readonly distributedSharePaisa: number;
}

export interface SaleDeliveryInfoRecord {
  readonly invoiceId: string;
  readonly deliveryManPayeeId: string;
  readonly deliveryManName: string;
  readonly deliveryManPhone: string;
  readonly deliveryCost: number;
  readonly deliveryCostPaisa: number;
  readonly deliveryCostMode: DeliveryCostMode;
  readonly deliveryExpenseId: string;
  readonly courierName: string;
  readonly bookingMemoNo: string;
  readonly deliveryAddress: string;
  readonly invoiceNote: string;
  readonly version: number;
  readonly updatedAtMs: number;
}

export interface VendorReplacementItem {
  readonly replacementId: string;
  readonly vendorId: string;
  readonly vendorName: string;
  readonly productId: string;
  readonly productName: string;
  readonly returnId: string;
  readonly qty: number;
  readonly qtyMicro: number;
  readonly unitCost: number;
  readonly unitCostPaisa: number;
  readonly status: 'OPEN' | 'COLLECTED' | 'VOIDED';
  readonly collectedLotSequence: number;
  readonly notes: string;
  readonly createdAtMs: number;
  readonly updatedAtMs: number;
}

interface GenericRow {
  readonly [key: string]: unknown;
}

const INV_RE = /^[A-Za-z0-9_-]{4,48}$/;
const OP_RE = /^[A-Za-z0-9_:-]{8,64}$/;
const CUS_RE = /^CUS-[0-9]{6,}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MICRO = 1_000_000;
const MAX_PAISA = 1_000_000_000_000;

function cleanText(value: unknown, maxLen: number): string | null {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string') return null;
  const s = value.trim();
  if (s.length > maxLen || /[\u0000-\u001f\u007f]/.test(s)) return null;
  return s;
}

function toPaisa(value: unknown, { allowZero = false }: { readonly allowZero?: boolean } = {}): number | null {
  if (value === undefined || value === null || value === '') return allowZero ? 0 : null;
  const n = typeof value === 'number' ? value : Number(String(value).trim());
  if (!Number.isFinite(n) || n < 0) return null;
  const p = Math.round(n * 100);
  if (!Number.isSafeInteger(p) || p > MAX_PAISA) return null;
  if (!allowZero && p <= 0) return null;
  return p;
}

function formatActorId(ownerSubject: unknown, isStaff: boolean): string {
  const s = String(ownerSubject || (isStaff ? 'staff' : 'owner'));
  if (s.startsWith('staff:') || s.startsWith('google:')) return s;
  return (isStaff ? 'staff:' : 'google:') + s;
}

async function hasTable(db: D1DatabaseLike, name: string): Promise<boolean> {
  const row = await db
    .prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = ? LIMIT 1")
    .bind(name)
    .first<{ readonly ok?: number }>()
    .catch(() => null);
  return row?.ok === 1;
}

async function isCashSessionRequired(db: D1DatabaseLike): Promise<boolean> {
  const row = await db
    .prepare("SELECT value FROM settings WHERE key = 'Require Cash Session' LIMIT 1")
    .first<{ readonly value?: unknown }>()
    .catch(() => null);
  if (!row) return true;
  const raw = String(row.value ?? '').trim().toLowerCase();
  return !(raw === 'false' || raw === '0' || raw === 'no');
}

// ---------------------------------------------------------------------------
// Pure Accounting Calculators (S01, S07, S08, S34)
// ---------------------------------------------------------------------------

/** Rule S01: Nearest-Tk1 (100 paisa) rounding on new invoices. */
export function roundNewInvoicePaisa(paisa: number): number {
  if (!Number.isFinite(paisa) || paisa <= 0) return 0;
  return Math.round(paisa / 100) * 100;
}

/**
 * Rule S07: Partial Return Discount Proration with final-unit delta absorption.
 * Guarantees cumulative prorated returns equal exact net line total.
 */
export function calculateProratedReturnLinePaisa(
  input: ProratedReturnLineInput,
): ProratedReturnLineResult {
  const subtotal = Math.max(0, Math.round(input.invoiceSubtotalPaisa));
  const invDiscount = Math.min(subtotal, Math.max(0, Math.round(input.invoiceDiscountPaisa)));
  const soldMicro = Math.max(1, Math.round(input.soldQtyMicro));
  const lineTotal = Math.max(0, Math.round(input.lineTotalPaisa));
  const priorQty = Math.max(0, Math.round(input.priorReturnedQtyMicro));
  const priorNet = Math.max(0, Math.round(input.priorReturnedNetPaisa));
  const retQty = Math.max(0, Math.min(soldMicro - priorQty, Math.round(input.returnQtyMicro)));

  const lineDiscountPaisa =
    subtotal > 0 ? Math.round((lineTotal * invDiscount) / subtotal) : 0;
  const lineNetTotalPaisa = Math.max(0, lineTotal - lineDiscountPaisa);
  const grossReturnPaisa = Number(
    (BigInt(retQty) * BigInt(lineTotal) + BigInt(Math.floor(soldMicro / 2))) / BigInt(soldMicro),
  );

  let proratedNetPaisa: number;
  if (priorQty + retQty >= soldMicro) {
    proratedNetPaisa = Math.max(0, lineNetTotalPaisa - priorNet);
  } else {
    proratedNetPaisa = Number(
      (BigInt(retQty) * BigInt(lineNetTotalPaisa) + BigInt(Math.floor(soldMicro / 2))) / BigInt(soldMicro),
    );
  }

  return {
    grossReturnPaisa,
    lineNetTotalPaisa,
    proratedNetPaisa,
    minOverridePaisa: 0,
    maxOverridePaisa: grossReturnPaisa,
  };
}

/**
 * Rule S08: Bundle Individual Component Return Share.
 * Computes the proportional share of the bundle's sold net price for a returned component.
 */
export function calculateBundleComponentReturnSharePaisa(
  input: BundleComponentReturnShareInput,
): number {
  const bundleNet = Math.max(0, Math.round(input.bundleNetSoldPaisa));
  const compWeight = Math.max(0, Math.round(input.componentWeightPaisa));
  const totalWeight = Math.max(1, Math.round(input.totalBundleWeightPaisa));
  const soldCompMicro = Math.max(1, Math.round(input.soldComponentQtyMicro));
  const retMicro = Math.max(0, Math.min(soldCompMicro, Math.round(input.returnQtyMicro)));

  const componentBundleSharePaisa = Number(
    (BigInt(bundleNet) * BigInt(compWeight) + BigInt(Math.floor(totalWeight / 2))) / BigInt(totalWeight),
  );
  return Number(
    (BigInt(componentBundleSharePaisa) * BigInt(retMicro) + BigInt(Math.floor(soldCompMicro / 2))) /
      BigInt(soldCompMicro),
  );
}

/**
 * Rule S34: Delivery Cost Return Distribution & Full-Return Deduction.
 * On partial return, distributes delivery cost proportionally across products (non-refunded by default).
 * On full return + refund claim, deducts delivery cost from customer refund by default unless
 * `skipDeliveryDeduction` (goodwill full refund toggle) is true.
 */
export function calculateDeliveryReturnDeductionPaisa(
  input: DeliveryReturnDeductionInput,
): DeliveryReturnDeductionResult {
  const cost = Math.max(0, Math.round(input.deliveryCostPaisa));
  if (cost <= 0 || input.deliveryCostMode === 'customer_direct') {
    return { deductionPaisa: 0, distributedSharePaisa: 0 };
  }
  const num = Math.max(0, Math.round(input.partialReturnRatioNumerator ?? (input.isFullReturn ? 1 : 0)));
  const den = Math.max(1, Math.round(input.partialReturnRatioDenominator ?? 1));
  const distributedSharePaisa = input.isFullReturn
    ? cost
    : Math.min(cost, Math.round((cost * num) / den));

  if (input.isFullReturn) {
    return {
      deductionPaisa: input.skipDeliveryDeduction ? 0 : cost,
      distributedSharePaisa: cost,
    };
  }
  return {
    deductionPaisa: 0,
    distributedSharePaisa,
  };
}

// ---------------------------------------------------------------------------
// Pre-Print Non-Transactional Delivery / Courier / Address / Note Snapshot (S35)
// ---------------------------------------------------------------------------

export async function readOwnerSaleDeliveryInfoMap(
  db: D1DatabaseLike,
): Promise<Map<string, SaleDeliveryInfoRecord>> {
  const map = new Map<string, SaleDeliveryInfoRecord>();
  if (!(await hasTable(db, 'owner_v2_sale_delivery_info'))) return map;
  const res = await db
    .prepare(`
      SELECT invoice_id, delivery_man_payee_id, delivery_man_name, delivery_man_phone,
             delivery_cost_paisa, delivery_cost_mode, delivery_expense_id,
             courier_name, booking_memo_no, delivery_address, invoice_note,
             version, updated_at_ms
      FROM owner_v2_sale_delivery_info
      ORDER BY updated_at_ms DESC
      LIMIT 1000
    `)
    .all<GenericRow>();
  for (const r of res?.results || []) {
    const invoiceId = String(r.invoice_id || '');
    if (!invoiceId) continue;
    const costPaisa = Number(r.delivery_cost_paisa || 0);
    map.set(invoiceId, {
      invoiceId,
      deliveryManPayeeId: String(r.delivery_man_payee_id || ''),
      deliveryManName: String(r.delivery_man_name || ''),
      deliveryManPhone: String(r.delivery_man_phone || ''),
      deliveryCost: Math.round(costPaisa) / 100,
      deliveryCostPaisa: costPaisa,
      deliveryCostMode: (r.delivery_cost_mode as DeliveryCostMode) || 'customer_direct',
      deliveryExpenseId: String(r.delivery_expense_id || ''),
      courierName: String(r.courier_name || ''),
      bookingMemoNo: String(r.booking_memo_no || ''),
      deliveryAddress: String(r.delivery_address || ''),
      invoiceNote: String(r.invoice_note || ''),
      version: Number(r.version || 1),
      updatedAtMs: Number(r.updated_at_ms || 0),
    });
  }
  return map;
}

export async function updateOwnerSaleDeliveryNote(
  scope: OwnerOrStaffWriteScopeLike | null | undefined,
  {
    token,
    ownerSubject,
    isStaff = false,
    invoiceId,
    expectedVersion,
    operationId,
    courierName,
    bookingMemoNo,
    deliveryAddress,
    invoiceNote,
    nowMs = Date.now(),
  }: {
    readonly token?: unknown;
    readonly ownerSubject?: unknown;
    readonly isStaff?: boolean;
    readonly invoiceId?: unknown;
    readonly expectedVersion?: unknown;
    readonly operationId?: unknown;
    readonly courierName?: unknown;
    readonly bookingMemoNo?: unknown;
    readonly deliveryAddress?: unknown;
    readonly invoiceNote?: unknown;
    readonly nowMs?: number;
  } = {},
) {
  const cleanInv = cleanText(invoiceId, 48);
  if (!cleanInv || !INV_RE.test(cleanInv)) {
    return { status: 'invalid', message: 'Valid invoiceId is required.' };
  }
  const cleanOp = cleanText(operationId ?? '', 64) || crypto.randomUUID();
  if (!OP_RE.test(cleanOp)) {
    return { status: 'invalid', message: 'Invalid operationId.' };
  }
  const cleanCourier = courierName === undefined ? undefined : cleanText(courierName, 180);
  const cleanMemo = bookingMemoNo === undefined ? undefined : cleanText(bookingMemoNo, 120);
  const cleanAddr = deliveryAddress === undefined ? undefined : cleanText(deliveryAddress, 300);
  const cleanNote = invoiceNote === undefined ? undefined : cleanText(invoiceNote, 500);
  if (
    cleanCourier === null ||
    cleanMemo === null ||
    cleanAddr === null ||
    cleanNote === null
  ) {
    return { status: 'invalid', message: 'Invalid delivery note text field.' };
  }
  const parsedExpectedVer =
    expectedVersion === undefined || expectedVersion === null || expectedVersion === ''
      ? null
      : Number(expectedVersion);
  if (
    parsedExpectedVer !== null &&
    (!Number.isSafeInteger(parsedExpectedVer) || parsedExpectedVer < 1)
  ) {
    return { status: 'invalid', message: 'expectedVersion must be a positive integer.' };
  }

  const auth = await resolveOwnerOrStaffAuthContext(scope, token);
  if (!auth) return { status: 'denied' };
  const [preGate] = await auth.db.batch<D1QueryResultLike<{ readonly allowed?: number }>>([
    auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings),
  ]);
  if (preGate?.results?.[0]?.allowed !== 1) return { status: 'denied' };

  if (!(await hasTable(auth.db, 'owner_v2_sale_delivery_info'))) {
    return { status: 'conflict', message: 'Migration 0040 delivery info table is not enabled.' };
  }

  const sale = await auth.db
    .prepare('SELECT sequence, invoice_id, status FROM owner_v2_sales WHERE invoice_id = ? LIMIT 1')
    .bind(cleanInv)
    .first<{ readonly sequence?: number; readonly invoice_id?: string; readonly status?: string }>();
  if (!sale) {
    const gate = await auth.db
      .prepare(`SELECT ${auth.sql} AS allowed`)
      .bind(...auth.bindings)
      .first<{ readonly allowed?: number }>();
    return gate?.allowed === 1
      ? { status: 'not-found', message: 'Sale invoice not found.' }
      : { status: 'denied' };
  }

  const existing = await auth.db
    .prepare(`
      SELECT invoice_id, courier_name, booking_memo_no, delivery_address, invoice_note,
             last_operation_id, version, updated_at_ms
      FROM owner_v2_sale_delivery_info
      WHERE invoice_id = ? LIMIT 1
    `)
    .bind(cleanInv)
    .first<GenericRow>();

  // Idempotent replay check
  const hasOps = await hasTable(auth.db, 'owner_store_credit_operations');
  if (hasOps) {
    const prevOp = await auth.db
      .prepare("SELECT payload_json FROM owner_store_credit_operations WHERE operation_id = ? AND op_kind = 'DELIVERY_NOTE' LIMIT 1")
      .bind(cleanOp)
      .first<{ readonly payload_json?: string }>();
    if (prevOp?.payload_json) {
      const gate = await auth.db
        .prepare(`SELECT ${auth.sql} AS allowed`)
        .bind(...auth.bindings)
        .first<{ readonly allowed?: number }>();
      if (gate?.allowed !== 1) return { status: 'denied' };
      try {
        const snap = JSON.parse(prevOp.payload_json) as Record<string, unknown>;
        return { status: 'replayed', ...snap };
      } catch {
        return { status: 'replayed', invoiceId: cleanInv, version: Number(existing?.version || 1) };
      }
    }
  }
  if (existing && String(existing.last_operation_id || '') === cleanOp) {
    return {
      status: 'replayed',
      invoiceId: cleanInv,
      courierName: String(existing.courier_name || ''),
      bookingMemoNo: String(existing.booking_memo_no || ''),
      deliveryAddress: String(existing.delivery_address || ''),
      invoiceNote: String(existing.invoice_note || ''),
      version: Number(existing.version || 1),
    };
  }

  const nextCourier = cleanCourier !== undefined ? cleanCourier : String(existing?.courier_name || '');
  const nextMemo = cleanMemo !== undefined ? cleanMemo : String(existing?.booking_memo_no || '');
  const nextAddr = cleanAddr !== undefined ? cleanAddr : String(existing?.delivery_address || '');
  const nextNote = cleanNote !== undefined ? cleanNote : String(existing?.invoice_note || '');
  const actorId = formatActorId(ownerSubject, isStaff);

  const stmts: D1PreparedStatementLike[] = [];
  let targetVersion = 1;

  if (existing) {
    const currentVer = Number(existing.version || 1);
    if (parsedExpectedVer !== null && parsedExpectedVer !== currentVer) {
      const gate = await auth.db
        .prepare(`SELECT ${auth.sql} AS allowed`)
        .bind(...auth.bindings)
        .first<{ readonly allowed?: number }>();
      if (gate?.allowed !== 1) return { status: 'denied' };
      return {
        status: 'conflict',
        message: 'Delivery note snapshot was updated elsewhere. Reload and try again.',
      };
    }
    targetVersion = currentVer + 1;
    stmts.push(
      auth.db
        .prepare(`
          UPDATE owner_v2_sale_delivery_info
          SET courier_name = ?, booking_memo_no = ?, delivery_address = ?, invoice_note = ?,
              last_operation_id = ?, version = version + 1, updated_at_ms = ?
          WHERE invoice_id = ? AND version = ? AND ${auth.sql}
          RETURNING invoice_id, version
        `)
        .bind(
          nextCourier,
          nextMemo,
          nextAddr,
          nextNote,
          cleanOp,
          nowMs,
          cleanInv,
          currentVer,
          ...auth.bindings,
        ),
    );
  } else {
    if (parsedExpectedVer !== null && parsedExpectedVer !== 1) {
      const gate = await auth.db
        .prepare(`SELECT ${auth.sql} AS allowed`)
        .bind(...auth.bindings)
        .first<{ readonly allowed?: number }>();
      if (gate?.allowed !== 1) return { status: 'denied' };
      return {
        status: 'conflict',
        message: 'Delivery note snapshot version conflict.',
      };
    }
    targetVersion = parsedExpectedVer !== null ? 2 : 1;
    stmts.push(
      auth.db
        .prepare(`
          INSERT INTO owner_v2_sale_delivery_info(
            invoice_id, sale_sequence, courier_name, booking_memo_no, delivery_address,
            invoice_note, last_operation_id, version, updated_at_ms
          )
          SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?
          WHERE ${auth.sql}
            AND NOT EXISTS(SELECT 1 FROM owner_v2_sale_delivery_info WHERE invoice_id = ?)
          RETURNING invoice_id, version
        `)
        .bind(
          cleanInv,
          Number(sale.sequence || 0),
          nextCourier,
          nextMemo,
          nextAddr,
          nextNote,
          cleanOp,
          targetVersion,
          nowMs,
          ...auth.bindings,
          cleanInv,
        ),
    );
  }

  const snapPayload = {
    invoiceId: cleanInv,
    courierName: nextCourier,
    bookingMemoNo: nextMemo,
    deliveryAddress: nextAddr,
    invoiceNote: nextNote,
    version: targetVersion,
  };

  if (hasOps) {
    stmts.push(
      auth.db
        .prepare(`
          INSERT INTO owner_store_credit_operations(
            operation_id, op_kind, reference_id, customer_id, invoice_id, amount_paisa,
            payload_json, actor_id, created_at_ms
          )
          SELECT ?, 'DELIVERY_NOTE', ?, '', ?, 0, ?, ?, ?
          WHERE ${auth.sql}
            AND EXISTS(SELECT 1 FROM owner_v2_sale_delivery_info WHERE invoice_id = ? AND last_operation_id = ?)
        `)
        .bind(
          cleanOp,
          cleanInv,
          cleanInv,
          JSON.stringify(snapPayload),
          actorId,
          nowMs,
          ...auth.bindings,
          cleanInv,
          cleanOp,
        ),
    );
  }

  stmts.push(auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings));
  const results = await auth.db.batch<D1QueryResultLike<GenericRow>>(stmts);
  if (results.some((r) => r?.success !== true)) {
    throw new Error('Delivery note update unavailable');
  }
  if (results[results.length - 1]?.results?.[0]?.allowed !== 1) return { status: 'denied' };
  const row = results[0]?.results?.[0];
  if (!row) {
    return {
      status: 'conflict',
      message: 'Delivery note snapshot was updated concurrently. Reload and try again.',
    };
  }
  return {
    status: 'updated',
    invoiceId: cleanInv,
    courierName: nextCourier,
    bookingMemoNo: nextMemo,
    deliveryAddress: nextAddr,
    invoiceNote: nextNote,
    version: Number(row.version || targetVersion),
  };
}

// ---------------------------------------------------------------------------
// Pending Vendor Replacements (S14)
// ---------------------------------------------------------------------------

export async function listOwnerVendorReplacements(
  db: D1DatabaseLike,
  { vendorId = '', status = '' }: { readonly vendorId?: unknown; readonly status?: unknown } = {},
): Promise<VendorReplacementItem[]> {
  if (!(await hasTable(db, 'owner_vendor_replacements'))) return [];
  const cleanVendor = typeof vendorId === 'string' ? vendorId.trim() : '';
  const cleanStatus = typeof status === 'string' ? status.trim().toUpperCase() : '';
  const conds: string[] = [];
  const binds: unknown[] = [];
  if (cleanVendor) {
    conds.push('r.vendor_id = ?');
    binds.push(cleanVendor);
  }
  if (cleanStatus && ['OPEN', 'COLLECTED', 'VOIDED'].includes(cleanStatus)) {
    conds.push('r.status = ?');
    binds.push(cleanStatus);
  }
  const where = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
  const hasVendors = await hasTable(db, 'owner_vendors');
  const hasProducts = await hasTable(db, 'products');
  const sql = `
    SELECT r.replacement_id, r.vendor_id, r.product_id, r.return_id, r.qty_micro,
           r.unit_cost_paisa, r.status, r.collected_lot_sequence, r.notes_text,
           r.created_at_ms, r.updated_at_ms
           ${hasVendors ? ", COALESCE(v.vendor_name, '') AS vendor_name" : ", '' AS vendor_name"}
           ${hasProducts ? ", COALESCE(p.product_name, '') AS product_name" : ", '' AS product_name"}
    FROM owner_vendor_replacements r
    ${hasVendors ? 'LEFT JOIN owner_vendors v ON v.vendor_id = r.vendor_id' : ''}
    ${hasProducts ? 'LEFT JOIN products p ON p.product_id = r.product_id' : ''}
    ${where}
    ORDER BY r.created_at_ms DESC
    LIMIT 200
  `;
  const res = await db.prepare(sql).bind(...binds).all<GenericRow>();
  return (res?.results || []).map((r) => ({
    replacementId: String(r.replacement_id || ''),
    vendorId: String(r.vendor_id || ''),
    vendorName: String(r.vendor_name || ''),
    productId: String(r.product_id || ''),
    productName: String(r.product_name || r.product_id || ''),
    returnId: String(r.return_id || ''),
    qty: Number(r.qty_micro || 0) / MICRO,
    qtyMicro: Number(r.qty_micro || 0),
    unitCost: Math.round(Number(r.unit_cost_paisa || 0)) / 100,
    unitCostPaisa: Number(r.unit_cost_paisa || 0),
    status: (String(r.status || 'OPEN') as 'OPEN' | 'COLLECTED' | 'VOIDED'),
    collectedLotSequence: Number(r.collected_lot_sequence || 0),
    notes: String(r.notes_text || ''),
    createdAtMs: Number(r.created_at_ms || 0),
    updatedAtMs: Number(r.updated_at_ms || 0),
  }));
}

export async function collectOwnerVendorReplacement(
  scope: OwnerOrStaffWriteScopeLike | null | undefined,
  {
    token,
    ownerSubject,
    isStaff = false,
    replacementId,
    operationId,
    notes = '',
    nowMs = Date.now(),
  }: {
    readonly token?: unknown;
    readonly ownerSubject?: unknown;
    readonly isStaff?: boolean;
    readonly replacementId?: unknown;
    readonly operationId?: unknown;
    readonly notes?: unknown;
    readonly nowMs?: number;
  } = {},
) {
  const cleanId = cleanText(replacementId, 48);
  const cleanOp = cleanText(operationId ?? '', 64) || crypto.randomUUID();
  const cleanNotes = cleanText(notes ?? '', 300);
  if (!cleanId || !OP_RE.test(cleanOp) || cleanNotes === null) {
    return { status: 'invalid', message: 'Valid replacementId and operationId are required.' };
  }
  const auth = await resolveOwnerOrStaffAuthContext(scope, token);
  if (!auth) return { status: 'denied' };
  const [preGate] = await auth.db.batch<D1QueryResultLike<{ readonly allowed?: number }>>([
    auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings),
  ]);
  if (preGate?.results?.[0]?.allowed !== 1) return { status: 'denied' };

  if (!(await hasTable(auth.db, 'owner_vendor_replacements'))) {
    return { status: 'conflict', message: 'Vendor replacements table is not enabled.' };
  }

  const hasOps = await hasTable(auth.db, 'owner_store_credit_operations');
  if (hasOps) {
    const prev = await auth.db
      .prepare("SELECT payload_json FROM owner_store_credit_operations WHERE operation_id = ? AND op_kind = 'COLLECT_VENDOR_REPLACEMENT' LIMIT 1")
      .bind(cleanOp)
      .first<{ readonly payload_json?: string }>();
    if (prev?.payload_json) {
      const gate = await auth.db
        .prepare(`SELECT ${auth.sql} AS allowed`)
        .bind(...auth.bindings)
        .first<{ readonly allowed?: number }>();
      if (gate?.allowed !== 1) return { status: 'denied' };
      try {
        return { status: 'replayed', ...(JSON.parse(prev.payload_json) as Record<string, unknown>) };
      } catch {
        return { status: 'replayed', replacementId: cleanId };
      }
    }
  }

  const rep = await auth.db
    .prepare(`
      SELECT replacement_id, vendor_id, product_id, return_id, qty_micro, unit_cost_paisa, status
      FROM owner_vendor_replacements WHERE replacement_id = ? LIMIT 1
    `)
    .bind(cleanId)
    .first<GenericRow>();
  if (!rep) {
    const gate = await auth.db
      .prepare(`SELECT ${auth.sql} AS allowed`)
      .bind(...auth.bindings)
      .first<{ readonly allowed?: number }>();
    return gate?.allowed === 1
      ? { status: 'not-found', message: 'Vendor replacement record not found.' }
      : { status: 'denied' };
  }
  if (rep.status !== 'OPEN') {
    const gate = await auth.db
      .prepare(`SELECT ${auth.sql} AS allowed`)
      .bind(...auth.bindings)
      .first<{ readonly allowed?: number }>();
    if (gate?.allowed !== 1) return { status: 'denied' };
    return { status: 'conflict', message: `Vendor replacement is already ${String(rep.status)}.` };
  }

  const actorId = formatActorId(ownerSubject, isStaff);
  const today = dhakaTodayIso(nowMs);
  const productId = String(rep.product_id);
  const qtyMicro = Number(rep.qty_micro || 0);
  const unitCostPaisa = Number(rep.unit_cost_paisa || 0);
  const purchaseId = nextOwnerRecordId('PUR-VR-', nowMs);
  const hasV2Purchases = await hasTable(auth.db, 'owner_v2_purchases');
  const hasV2Lots = await hasTable(auth.db, 'owner_v2_stock_lots');
  const hasStock = await hasTable(auth.db, 'owner_mvp_product_stock');
  const hasVendorLedger = await hasTable(auth.db, 'owner_vendor_ledger');

  const collectedGuard = "EXISTS(SELECT 1 FROM owner_vendor_replacements WHERE replacement_id = ? AND status = 'COLLECTED' AND updated_at_ms = ?)";
  const stmts: D1PreparedStatementLike[] = [
    auth.db
      .prepare(`
        UPDATE owner_vendor_replacements
        SET status = 'COLLECTED', collected_at_ms = ?, notes_text = ?, actor_id = ?, updated_at_ms = ?
        WHERE replacement_id = ? AND status = 'OPEN' AND ${auth.sql}
        RETURNING replacement_id
      `)
      .bind(nowMs, cleanNotes, actorId, nowMs, cleanId, ...auth.bindings),
  ];

  if (hasStock) {
    stmts.push(
      auth.db
        .prepare(`
          INSERT INTO owner_mvp_product_stock(product_id, quantity_micro)
          SELECT ?, ?
          WHERE ${auth.sql} AND ${collectedGuard}
          ON CONFLICT(product_id) DO UPDATE
            SET quantity_micro = owner_mvp_product_stock.quantity_micro + excluded.quantity_micro
        `)
        .bind(productId, qtyMicro, ...auth.bindings, cleanId, nowMs),
    );
  }

  if (hasV2Purchases && hasV2Lots) {
    const purOpId = `vrep:${cleanOp}`.slice(0, 64);
    stmts.push(
      auth.db
        .prepare(`
          INSERT INTO owner_v2_purchases(
            purchase_id, operation_id, purchase_date, supplier_id, supplier_name,
            supplier_bill_ref, subtotal_paisa, discount_paisa, total_paisa, paid_paisa, due_paisa,
            payment_method, payments_json, notes_text, backdate_reason, status, actor_id,
            created_at_ms, updated_at_ms
          )
          SELECT ?, ?, ?, '', 'Vendor Replacement', ?, 0, 0, 0, 0, 0, 'Vendor Replacement', '[]', ?, '', 'Posted', ?, ?, ?
          WHERE ${auth.sql} AND ${collectedGuard}
        `)
        .bind(
          purchaseId,
          purOpId,
          today,
          cleanId,
          cleanNotes || `Collected replacement ${cleanId}`,
          actorId,
          nowMs,
          nowMs,
          ...auth.bindings,
          cleanId,
          nowMs,
        ),
      auth.db
        .prepare(`
          INSERT INTO owner_v2_stock_lots(
            purchase_sequence, purchase_id, line_number, product_id,
            received_micro, qty_micro, unit_cost_paisa, purchased_on, status, created_at_ms
          )
          SELECT p.sequence, p.purchase_id, 1, ?, ?, ?, ?, ?, 'Active', ?
          FROM owner_v2_purchases p
          WHERE p.purchase_id = ? AND ${auth.sql} AND ${collectedGuard}
        `)
        .bind(
          productId,
          qtyMicro,
          qtyMicro,
          unitCostPaisa,
          today,
          nowMs,
          purchaseId,
          ...auth.bindings,
          cleanId,
          nowMs,
        ),
      auth.db
        .prepare(`
          UPDATE owner_vendor_replacements
          SET collected_lot_sequence = COALESCE((
            SELECT l.sequence FROM owner_v2_stock_lots l WHERE l.purchase_id = ? LIMIT 1
          ), 0)
          WHERE replacement_id = ? AND ${auth.sql} AND ${collectedGuard}
        `)
        .bind(purchaseId, cleanId, ...auth.bindings, cleanId, nowMs),
    );
  }

  if (hasVendorLedger) {
    const vleId = nextOwnerRecordId('VLE-RP-', nowMs);
    stmts.push(
      auth.db
        .prepare(`
          INSERT INTO owner_vendor_ledger(
            entry_id, vendor_id, entry_date, entry_type, amount_paisa, payment_method,
            bank_account_id, items_json, notes_text, status, actor_id, created_at_ms
          )
          SELECT ?, ?, ?, 'Vendor Return Received', 0, '', '', ?, ?, 'Active', ?, ?
          WHERE ${auth.sql} AND ${collectedGuard}
        `)
        .bind(
          vleId,
          String(rep.vendor_id),
          today,
          JSON.stringify([{ productId, qty: qtyMicro / MICRO, unitCost: unitCostPaisa / 100 }]),
          cleanNotes || `Collected vendor replacement ${cleanId}`,
          actorId,
          nowMs,
          ...auth.bindings,
          cleanId,
          nowMs,
        ),
    );
  }

  const outPayload = {
    replacementId: cleanId,
    vendorId: String(rep.vendor_id),
    productId,
    qty: qtyMicro / MICRO,
    unitCost: Math.round(unitCostPaisa) / 100,
  };

  if (hasOps) {
    stmts.push(
      auth.db
        .prepare(`
          INSERT INTO owner_store_credit_operations(
            operation_id, op_kind, reference_id, customer_id, invoice_id, amount_paisa,
            payload_json, actor_id, created_at_ms
          )
          SELECT ?, 'COLLECT_VENDOR_REPLACEMENT', ?, '', '', ?, ?, ?, ?
          WHERE ${auth.sql} AND ${collectedGuard}
        `)
        .bind(
          cleanOp,
          cleanId,
          Math.round((qtyMicro / MICRO) * unitCostPaisa),
          JSON.stringify(outPayload),
          actorId,
          nowMs,
          ...auth.bindings,
          cleanId,
          nowMs,
        ),
    );
  }

  stmts.push(auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings));
  const results = await auth.db.batch<D1QueryResultLike<GenericRow>>(stmts);
  if (results.some((r) => r?.success !== true)) {
    throw new Error('Vendor replacement collection unavailable');
  }
  if (results[results.length - 1]?.results?.[0]?.allowed !== 1) return { status: 'denied' };
  if (!results[0]?.results?.length) {
    return { status: 'conflict', message: 'Vendor replacement was already collected or voided.' };
  }
  return { status: 'collected', ...outPayload };
}

// ---------------------------------------------------------------------------
// Store Credit Lifecycle: Read, Apply to Open Due Invoice, Reversible Refund Void (S17)
// ---------------------------------------------------------------------------

export async function readOwnerCustomerStoreCredits(
  db: D1DatabaseLike,
  customerId: unknown,
) {
  if (typeof customerId !== 'string' || !CUS_RE.test(customerId)) {
    throw new TypeError('Invalid Customer ID');
  }
  if (!(await hasTable(db, 'owner_customer_master'))) return null;
  const hasLedger = await hasTable(db, 'owner_customer_ledger');
  const hasOpenings = await hasTable(db, 'owner_customer_openings');
  const openExpr = hasOpenings
    ? 'COALESCE((SELECT o.signed_opening_paisa FROM owner_customer_openings o WHERE o.customer_id=c.customer_id), c.opening_paisa)'
    : 'c.opening_paisa';
  const netExpr = hasLedger
    ? `(${openExpr}) + COALESCE((SELECT SUM(l.debit_paisa - l.credit_paisa) FROM owner_customer_ledger l WHERE l.customer_id=c.customer_id AND l.status='Active'), 0)`
    : openExpr;

  const cus = await db
    .prepare(`
      SELECT c.customer_id, p.display_name, p.phone, (${netExpr}) AS net_due_paisa
      FROM owner_customer_master c
      JOIN parties p ON p.party_id = c.party_id
      WHERE c.customer_id = ? LIMIT 1
    `)
    .bind(customerId)
    .first<GenericRow>();
  if (!cus) return null;

  const netDuePaisa = Number(cus.net_due_paisa || 0);
  const availableCreditPaisa = netDuePaisa < 0 ? -netDuePaisa : 0;

  const ledgerRows = hasLedger
    ? (
        await db
          .prepare(`
            SELECT entry_id, entry_date, entry_type, debit_paisa, credit_paisa,
                   payment_method, bank_account_id, invoice_id, notes_text, status, created_at_ms
            FROM owner_customer_ledger
            WHERE customer_id = ? AND status = 'Active'
              AND (entry_type IN ('Return','Advance Refund','Payment') OR payment_method = 'Store Credit')
            ORDER BY sequence DESC
            LIMIT 200
          `)
          .bind(customerId)
          .all<GenericRow>()
      )?.results || []
    : [];

  return {
    customerId: String(cus.customer_id),
    customerName: String(cus.display_name || ''),
    phone: String(cus.phone || ''),
    availableCredit: Math.round(availableCreditPaisa) / 100,
    dueReceivable: netDuePaisa > 0 ? Math.round(netDuePaisa) / 100 : 0,
    netDue: Math.round(netDuePaisa) / 100,
    ledger: ledgerRows.map((r) => ({
      entryId: String(r.entry_id || ''),
      date: String(r.entry_date || ''),
      type: String(r.entry_type || ''),
      debit: Math.round(Number(r.debit_paisa || 0)) / 100,
      credit: Math.round(Number(r.credit_paisa || 0)) / 100,
      paymentMethod: String(r.payment_method || ''),
      bankAccountId: String(r.bank_account_id || ''),
      invoiceId: String(r.invoice_id || ''),
      notes: String(r.notes_text || ''),
      createdAtMs: Number(r.created_at_ms || 0),
    })),
  };
}

export async function applyOwnerStoreCreditToInvoice(
  scope: OwnerOrStaffWriteScopeLike | null | undefined,
  {
    token,
    ownerSubject,
    isStaff = false,
    operationId,
    customerId,
    invoiceId,
    amount,
    payDate = '',
    note = '',
    nowMs = Date.now(),
  }: {
    readonly token?: unknown;
    readonly ownerSubject?: unknown;
    readonly isStaff?: boolean;
    readonly operationId?: unknown;
    readonly customerId?: unknown;
    readonly invoiceId?: unknown;
    readonly amount?: unknown;
    readonly payDate?: unknown;
    readonly note?: unknown;
    readonly nowMs?: number;
  } = {},
) {
  if (typeof customerId !== 'string' || !CUS_RE.test(customerId)) {
    return { status: 'invalid', message: 'Valid customerId is required.' };
  }
  const cleanInv = cleanText(invoiceId, 48);
  const amountPaisa = toPaisa(amount, { allowZero: false });
  const cleanOp = cleanText(operationId ?? '', 64) || crypto.randomUUID();
  const cleanNote = cleanText(note ?? '', 250);
  const date = typeof payDate === 'string' && DATE_RE.test(payDate) ? payDate : dhakaTodayIso(nowMs);
  if (!cleanInv || !INV_RE.test(cleanInv) || amountPaisa === null || !OP_RE.test(cleanOp) || cleanNote === null) {
    return { status: 'invalid', message: 'Valid customerId, invoiceId, positive amount, and operationId are required.' };
  }

  const auth = await resolveOwnerOrStaffAuthContext(scope, token);
  if (!auth) return { status: 'denied' };
  const [preGate] = await auth.db.batch<D1QueryResultLike<{ readonly allowed?: number }>>([
    auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings),
  ]);
  if (preGate?.results?.[0]?.allowed !== 1) return { status: 'denied' };

  const hasOps = await hasTable(auth.db, 'owner_store_credit_operations');
  if (hasOps) {
    const prev = await auth.db
      .prepare("SELECT payload_json FROM owner_store_credit_operations WHERE operation_id = ? AND op_kind = 'APPLY_INVOICE' LIMIT 1")
      .bind(cleanOp)
      .first<{ readonly payload_json?: string }>();
    if (prev?.payload_json) {
      try {
        return { status: 'replayed', ...(JSON.parse(prev.payload_json) as Record<string, unknown>) };
      } catch {
        return { status: 'replayed', customerId, invoiceId: cleanInv, amount: amountPaisa / 100 };
      }
    }
  }

  const sale = await auth.db
    .prepare("SELECT sequence, invoice_id, customer_id, paid_paisa, due_paisa, payments_json, status FROM owner_v2_sales WHERE invoice_id = ? LIMIT 1")
    .bind(cleanInv)
    .first<GenericRow>();
  if (!sale || sale.status !== 'Posted') {
    return { status: 'not-found', message: 'Posted invoice not found.' };
  }
  if (String(sale.customer_id || '') !== customerId) {
    return { status: 'conflict', message: 'Invoice does not belong to the selected customer.' };
  }
  const openDuePaisa = Number(sale.due_paisa || 0);
  if (amountPaisa > openDuePaisa) {
    return { status: 'conflict', message: 'Amount exceeds remaining invoice due.' };
  }

  const hasOpenings = await hasTable(auth.db, 'owner_customer_openings');
  const openExpr = hasOpenings
    ? 'COALESCE((SELECT o.signed_opening_paisa FROM owner_customer_openings o WHERE o.customer_id=c.customer_id), c.opening_paisa)'
    : 'c.opening_paisa';
  const netExpr = `(${openExpr}) + COALESCE((SELECT SUM(l.debit_paisa - l.credit_paisa) FROM owner_customer_ledger l WHERE l.customer_id=c.customer_id AND l.status='Active'), 0)`;
  const openSalesDueExpr = `COALESCE((SELECT SUM(s2.due_paisa) FROM owner_v2_sales s2 WHERE s2.customer_id=c.customer_id AND s2.status='Posted'), 0)`;
  const unallocatedPoolExpr = `(
    MAX(0, -(${openExpr}))
    + COALESCE((
        SELECT SUM(l.credit_paisa) FROM owner_customer_ledger l
        WHERE l.customer_id=c.customer_id AND l.status='Active'
          AND ((l.entry_type='Return' AND l.payment_method='Store Credit')
            OR (l.entry_type='Payment' AND (l.invoice_id='' OR l.entry_id LIKE 'CLD-SA-%')))
      ), 0)
    - COALESCE((
        SELECT SUM(l.debit_paisa) FROM owner_customer_ledger l
        WHERE l.customer_id=c.customer_id AND l.status='Active' AND l.entry_type='Advance Refund'
      ), 0)
    - COALESCE((
        SELECT SUM(CAST(COALESCE(json_extract(j.value, '$.amountPaisa'), 0) AS INTEGER))
        FROM owner_v2_sales s3, json_each(s3.payments_json) j
        WHERE s3.customer_id=c.customer_id AND s3.status='Posted'
          AND json_type(s3.payments_json)='array' AND json_type(j.value)='object'
          AND lower(COALESCE(json_extract(j.value, '$.method'), '')) IN ('customer credit','store credit','advance','customer advance')
      ), 0)
  )`;
  const creditGuard = `MIN(MAX(0, (${openSalesDueExpr}) - (${netExpr})), MAX(0, ${unallocatedPoolExpr})) >= ?`;

  let nextPayments: unknown[] = [];
  try {
    const parsed = JSON.parse(String(sale.payments_json || '[]'));
    if (Array.isArray(parsed)) nextPayments = [...parsed];
  } catch {
    nextPayments = [];
  }
  nextPayments.push({
    method: 'Store Credit',
    bankAccountId: '',
    accountLabel: 'Store Credit',
    amountPaisa,
    date,
    note: cleanNote,
    operationId: cleanOp,
  });

  const actorId = formatActorId(ownerSubject, isStaff);
  const entryId = nextOwnerRecordId('SCA-', nowMs);
  const outPayload = {
    entryId,
    customerId,
    invoiceId: cleanInv,
    amount: Math.round(amountPaisa) / 100,
    remainingDue: Math.round(openDuePaisa - amountPaisa) / 100,
  };

  const stmts: D1PreparedStatementLike[] = [
    auth.db
      .prepare(`
        UPDATE owner_v2_sales
        SET paid_paisa = paid_paisa + ?, due_paisa = due_paisa - ?, payments_json = ?, updated_at_ms = ?
        WHERE invoice_id = ? AND customer_id = ? AND status = 'Posted' AND due_paisa >= ?
          AND EXISTS(
            SELECT 1 FROM owner_customer_master c
            WHERE c.customer_id = ? AND c.status = 'Active' AND ${creditGuard}
          )
          AND ${auth.sql}
        RETURNING invoice_id, paid_paisa, due_paisa
      `)
      .bind(
        amountPaisa,
        amountPaisa,
        JSON.stringify(nextPayments),
        nowMs,
        cleanInv,
        customerId,
        amountPaisa,
        customerId,
        amountPaisa,
        ...auth.bindings,
      ),
    // Zero-net-balance allocation marker in customer ledger so net credit is never double-counted
    // while preserving an immutable, auditable allocation trail.
    auth.db
      .prepare(`
        INSERT INTO owner_customer_ledger(
          entry_id, customer_id, entry_date, entry_type, debit_paisa, credit_paisa,
          discount_paisa, payment_method, bank_account_id, invoice_id, notes_text,
          status, actor_id, created_at_ms
        )
        SELECT ?, ?, ?, 'Payment', ?, ?, 0, 'Store Credit', '', ?, ?, 'Active', ?, ?
        WHERE ${auth.sql}
          AND EXISTS(SELECT 1 FROM owner_v2_sales WHERE invoice_id = ? AND updated_at_ms = ?)
      `)
      .bind(
        entryId,
        customerId,
        date,
        amountPaisa,
        amountPaisa,
        cleanInv,
        cleanNote || `Applied Store Credit to ${cleanInv}`,
        actorId,
        nowMs,
        ...auth.bindings,
        cleanInv,
        nowMs,
      ),
  ];

  if (hasOps) {
    stmts.push(
      auth.db
        .prepare(`
          INSERT INTO owner_store_credit_operations(
            operation_id, op_kind, reference_id, customer_id, invoice_id, amount_paisa,
            payload_json, actor_id, created_at_ms
          )
          SELECT ?, 'APPLY_INVOICE', ?, ?, ?, ?, ?, ?, ?
          WHERE ${auth.sql}
            AND EXISTS(SELECT 1 FROM owner_v2_sales WHERE invoice_id = ? AND updated_at_ms = ?)
        `)
        .bind(
          cleanOp,
          entryId,
          customerId,
          cleanInv,
          amountPaisa,
          JSON.stringify(outPayload),
          actorId,
          nowMs,
          ...auth.bindings,
          cleanInv,
          nowMs,
        ),
    );
  }

  stmts.push(auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings));
  const results = await auth.db.batch<D1QueryResultLike<GenericRow>>(stmts);
  if (results.some((r) => r?.success !== true)) {
    throw new Error('Store Credit apply unavailable');
  }
  if (results[results.length - 1]?.results?.[0]?.allowed !== 1) return { status: 'denied' };
  if (!results[0]?.results?.length) {
    return { status: 'conflict', message: 'Insufficient available Store Credit or invoice due changed.' };
  }
  return { status: 'applied', ...outPayload };
}

export async function voidOwnerCustomerAdvanceRefund(
  scope: OwnerOrStaffWriteScopeLike | null | undefined,
  {
    token,
    ownerSubject,
    isStaff = false,
    operationId,
    entryId,
    reason = '',
    nowMs = Date.now(),
  }: {
    readonly token?: unknown;
    readonly ownerSubject?: unknown;
    readonly isStaff?: boolean;
    readonly operationId?: unknown;
    readonly entryId?: unknown;
    readonly reason?: unknown;
    readonly nowMs?: number;
  } = {},
) {
  const cleanEntry = cleanText(entryId, 40);
  const cleanOp = cleanText(operationId ?? '', 64) || crypto.randomUUID();
  const cleanReason = cleanText(reason ?? '', 250);
  if (!cleanEntry || !OP_RE.test(cleanOp) || cleanReason === null) {
    return { status: 'invalid', message: 'Valid entryId and operationId are required.' };
  }

  const auth = await resolveOwnerOrStaffAuthContext(scope, token);
  if (!auth) return { status: 'denied' };
  const [preGate] = await auth.db.batch<D1QueryResultLike<{ readonly allowed?: number }>>([
    auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings),
  ]);
  if (preGate?.results?.[0]?.allowed !== 1) return { status: 'denied' };

  const hasOps = await hasTable(auth.db, 'owner_store_credit_operations');
  if (hasOps) {
    const prev = await auth.db
      .prepare("SELECT payload_json FROM owner_store_credit_operations WHERE operation_id = ? AND op_kind = 'VOID_REFUND' LIMIT 1")
      .bind(cleanOp)
      .first<{ readonly payload_json?: string }>();
    if (prev?.payload_json) {
      const gate = await auth.db
        .prepare(`SELECT ${auth.sql} AS allowed`)
        .bind(...auth.bindings)
        .first<{ readonly allowed?: number }>();
      if (gate?.allowed !== 1) return { status: 'denied' };
      try {
        return { status: 'replayed', ...(JSON.parse(prev.payload_json) as Record<string, unknown>) };
      } catch {
        return { status: 'replayed', entryId: cleanEntry };
      }
    }
  }

  const entry = await auth.db
    .prepare(`
      SELECT entry_id, customer_id, entry_date, entry_type, debit_paisa, payment_method,
             bank_account_id, status
      FROM owner_customer_ledger
      WHERE entry_id = ? AND entry_type = 'Advance Refund' LIMIT 1
    `)
    .bind(cleanEntry)
    .first<GenericRow>();
  if (!entry) {
    const gate = await auth.db
      .prepare(`SELECT ${auth.sql} AS allowed`)
      .bind(...auth.bindings)
      .first<{ readonly allowed?: number }>();
    return gate?.allowed === 1
      ? { status: 'not-found', message: 'Advance refund entry not found.' }
      : { status: 'denied' };
  }
  if (entry.status !== 'Active') {
    const gate = await auth.db
      .prepare(`SELECT ${auth.sql} AS allowed`)
      .bind(...auth.bindings)
      .first<{ readonly allowed?: number }>();
    if (gate?.allowed !== 1) return { status: 'denied' };
    return { status: 'conflict', message: 'Advance refund entry is already voided.' };
  }

  const amountPaisa = Number(entry.debit_paisa || 0);
  const isCash = entry.payment_method === 'Cash';
  const isBank = entry.payment_method === 'Bank';
  const requireCashSession = isCash ? await isCashSessionRequired(auth.db) : false;
  const hasCashBook = isCash ? await hasTable(auth.db, 'owner_cash_book') : false;
  const hasBankBook = isBank ? await hasTable(auth.db, 'owner_bank_book') : false;
  const origBank =
    isBank && hasBankBook
      ? await auth.db
          .prepare("SELECT entry_id, bank_account_id FROM owner_bank_book WHERE reference_text = ? AND entry_type = 'Customer Advance Refund' AND is_reversed = 0 LIMIT 1")
          .bind(cleanEntry)
          .first<{ readonly entry_id?: string; readonly bank_account_id?: string }>()
      : null;

  const actorId = formatActorId(ownerSubject, isStaff);
  const today = dhakaTodayIso(nowMs);
  const sessionCond =
    isCash && requireCashSession
      ? "AND EXISTS(SELECT 1 FROM owner_mvp_cash_sessions WHERE status='Open')"
      : '';
  const voidedGuard = "EXISTS(SELECT 1 FROM owner_customer_ledger WHERE entry_id = ? AND status = 'Cancelled')";
  const stmts: D1PreparedStatementLike[] = [
    auth.db
      .prepare(`
        UPDATE owner_customer_ledger
        SET status = 'Cancelled'
        WHERE entry_id = ? AND entry_type = 'Advance Refund' AND status = 'Active'
          ${sessionCond} AND ${auth.sql}
        RETURNING entry_id
      `)
      .bind(cleanEntry, ...auth.bindings),
  ];

  if (isCash && amountPaisa > 0 && hasCashBook) {
    const cashId = nextOwnerRecordId('CSH-VR-', nowMs);
    stmts.push(
      auth.db
        .prepare(`
          INSERT INTO owner_cash_book(
            entry_id, operation_id, cash_sequence, entry_date, source_module, source_id,
            debit_paisa, credit_paisa, description_text, notes_text, actor_id, created_at_ms
          )
          SELECT ?, ?, s.sequence, ?, 'Customer Advance Refund', ?, 0, ?, ?, ?, ?, ?
          FROM owner_mvp_cash_sessions s
          WHERE s.status = 'Open' AND ${auth.sql} AND ${voidedGuard}
          ORDER BY s.sequence DESC LIMIT 1
        `)
        .bind(
          cashId,
          `void-adv-ref:${cleanOp}`.slice(0, 64),
          today,
          cleanEntry,
          amountPaisa,
          `Void Customer Advance Refund ${cleanEntry}`,
          cleanReason,
          actorId,
          nowMs,
          ...auth.bindings,
          cleanEntry,
        ),
    );
  } else if (isBank && amountPaisa > 0 && origBank?.entry_id && origBank.bank_account_id) {
    const revBankId = nextOwnerRecordId('BKE-VR-', nowMs);
    stmts.push(
      auth.db
        .prepare(`
          UPDATE owner_bank_book SET is_reversed = 1
          WHERE entry_id = ? AND is_reversed = 0 AND ${auth.sql} AND ${voidedGuard}
        `)
        .bind(origBank.entry_id, ...auth.bindings, cleanEntry),
      auth.db
        .prepare(`
          INSERT INTO owner_bank_book(
            entry_id, bank_account_id, entry_date, entry_type, debit_paisa, credit_paisa,
            reference_text, description_text, notes_text, reversal_of, actor_id, created_at_ms
          )
          SELECT ?, ?, ?, 'Customer Advance Refund Reversal', 0, ?, ?, ?, ?, ?, ?, ?
          WHERE ${auth.sql} AND ${voidedGuard}
        `)
        .bind(
          revBankId,
          origBank.bank_account_id,
          today,
          amountPaisa,
          cleanEntry,
          `Void Customer Advance Refund ${cleanEntry}`,
          cleanReason,
          origBank.entry_id,
          actorId,
          nowMs,
          ...auth.bindings,
          cleanEntry,
        ),
      auth.db
        .prepare(`
          UPDATE owner_bank_accounts
          SET current_balance_paisa = current_balance_paisa + ?
          WHERE account_id = ? AND ${auth.sql}
            AND EXISTS(SELECT 1 FROM owner_bank_book WHERE entry_id = ?)
        `)
        .bind(amountPaisa, origBank.bank_account_id, ...auth.bindings, revBankId),
    );
  }

  const outPayload = {
    entryId: cleanEntry,
    customerId: String(entry.customer_id || ''),
    amount: Math.round(amountPaisa) / 100,
  };
  if (hasOps) {
    stmts.push(
      auth.db
        .prepare(`
          INSERT INTO owner_store_credit_operations(
            operation_id, op_kind, reference_id, customer_id, invoice_id, amount_paisa,
            payload_json, actor_id, created_at_ms
          )
          SELECT ?, 'VOID_REFUND', ?, ?, '', ?, ?, ?, ?
          WHERE ${auth.sql} AND ${voidedGuard}
        `)
        .bind(
          cleanOp,
          cleanEntry,
          String(entry.customer_id || ''),
          amountPaisa,
          JSON.stringify(outPayload),
          actorId,
          nowMs,
          ...auth.bindings,
          cleanEntry,
        ),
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
  const results = await auth.db.batch<D1QueryResultLike<GenericRow>>(stmts);
  if (results.some((r) => r?.success !== true)) {
    throw new Error('Advance refund void unavailable');
  }
  const gate = results[results.length - 1]?.results?.[0];
  if (gate?.allowed !== 1) return { status: 'denied' };
  if (!results[0]?.results?.length) {
    if (isCash && requireCashSession && gate.session_ok === 0) {
      return { status: 'session-required', message: 'Open a Cash Session before voiding a Cash advance refund.' };
    }
    return { status: 'conflict', message: 'Advance refund could not be voided.' };
  }
  return { status: 'voided', ...outPayload };
}
