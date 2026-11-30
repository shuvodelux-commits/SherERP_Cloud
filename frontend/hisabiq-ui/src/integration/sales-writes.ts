import { ApiError } from './errors.ts';
import { requestJson } from './http.ts';
import type { ApiRequest } from './http.ts';
import {
  decodeSalesInvoiceDetail,
  type ServerSaleDetail,
} from './sales-invoice-detail.ts';
import {
  decodeSalesReturnHistory,
  type SalesReturnReason,
  type ServerSalesReturn,
} from './sales-return-history.ts';

/**
 * Phase 5C — Connected MOD-007 & MOD-009 write/action protocol, RBAC predicates,
 * and exact integer poisha / qty-milli calculations.
 *
 * Pure module (no React/DOM or preview-store imports). Every write uses the
 * shared same-origin bearer transport, caller-supplied ULID Idempotency-Key,
 * AbortSignal timeout handling, and strict response decoders.
 */

const ULID_RE = /^[0-7][0-9A-HJKMNP-TV-Z]{25}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_MONEY_MINOR = 900_000_000_000;
const MAX_QTY_MILLI = 1_000_000_000_000;
const RETURN_REASONS = new Set<SalesReturnReason>([
  'DAMAGED',
  'WRONG_ITEM',
  'CHANGED_MIND',
  'EXTRA_QUANTITY',
  'OTHER',
]);

// --- RBAC Permission Predicates ---

export function canCreateSale(permissions: readonly string[]): boolean {
  return permissions.includes('sale.invoice.create');
}

export function canViewSales(permissions: readonly string[]): boolean {
  return permissions.includes('sale.invoice.view');
}

export function canViewPosProducts(permissions: readonly string[]): boolean {
  return canViewSales(permissions);
}

export function canCreateSalesReturn(permissions: readonly string[]): boolean {
  return permissions.includes('sale.return.create');
}

export function canViewSalesReturns(permissions: readonly string[]): boolean {
  return canViewSales(permissions);
}

export function canViewSaleCosts(permissions: readonly string[]): boolean {
  return permissions.includes('inventory.cost.view');
}

export function hasAnyPosAccess(permissions: readonly string[]): boolean {
  return canCreateSale(permissions) && canViewSales(permissions);
}

export function hasAnySalesAccess(permissions: readonly string[]): boolean {
  return canViewSales(permissions);
}

/**
 * Canonical Worker money account wire format (matches worker/src/domain/moneyValidation.ts):
 * CASH accounts use `CASH:<id>`, while both BANK and MFS accounts use `BANK:<id>`.
 */
export function wireMoneyAccountCode(account: { id: string; type: string }): string {
  return account.type === 'CASH' ? `CASH:${account.id}` : `BANK:${account.id}`;
}

// --- Exact Integer Poisha & Qty-Milli Math (BigInt, zero float drift) ---

export function roundHalfUpDiv(numerator: bigint, denominator: bigint): number {
  if (denominator <= 0n) return 0;
  const q = (numerator + denominator / 2n) / denominator;
  const num = Number(q);
  return Number.isSafeInteger(num) ? num : 0;
}

/**
 * Parses a BDT taka decimal string ("125", "125.5", "125.50") into exact integer poisha.
 * Returns null on invalid, negative, >2 decimal places, or overflow input.
 */
export function parseTakaInputToMinor(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return 0;
  if (!/^\d+(?:\.\d{0,2})?$/.test(trimmed)) return null;
  const [wholePart, fracPart = ''] = trimmed.split('.');
  const paddedFrac = (fracPart + '00').slice(0, 2);
  const minorBig = BigInt(wholePart) * 100n + BigInt(paddedFrac);
  if (minorBig < 0n || minorBig > BigInt(MAX_MONEY_MINOR)) return null;
  return Number(minorBig);
}

export function formatMinorToTakaInput(minor: number): string {
  if (!Number.isSafeInteger(minor) || minor <= 0) return '0';
  const whole = Math.floor(minor / 100);
  const frac = minor % 100;
  return frac === 0 ? String(whole) : `${whole}.${String(frac).padStart(2, '0')}`;
}

/**
 * Parses a decimal quantity string ("2", "1.5", "0.250") into scale-3 integer milli-units.
 * Returns null on invalid, negative, >3 decimal places, or overflow input.
 */
export function parseQtyInputToMilli(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return 0;
  if (!/^\d+(?:\.\d{0,3})?$/.test(trimmed)) return null;
  const [wholePart, fracPart = ''] = trimmed.split('.');
  const paddedFrac = (fracPart + '000').slice(0, 3);
  const milliBig = BigInt(wholePart) * 1000n + BigInt(paddedFrac);
  if (milliBig < 0n || milliBig > BigInt(MAX_QTY_MILLI)) return null;
  return Number(milliBig);
}

export function formatQtyMilli(qtyMilli: number): string {
  if (!Number.isSafeInteger(qtyMilli)) return '0';
  const neg = qtyMilli < 0;
  const abs = Math.abs(qtyMilli);
  const whole = Math.floor(abs / 1000);
  const frac = abs % 1000;
  if (frac === 0) return `${neg ? '−' : ''}${whole}`;
  const trimmedFrac = String(frac).padStart(3, '0').replace(/0+$/, '');
  return `${neg ? '−' : ''}${whole}.${trimmedFrac}`;
}

export function computeCartLineNetMinor(
  qtyMilli: number,
  unitPriceMinor: number,
  lineDiscountMinor: number,
): { lineTotalMinor: number; netMinor: number } {
  const safeQty = Math.max(0, Math.trunc(qtyMilli));
  const safePrice = Math.max(0, Math.trunc(unitPriceMinor));
  const lineTotalMinor = roundHalfUpDiv(BigInt(safeQty) * BigInt(safePrice), 1000n);
  const safeDisc = Math.max(0, Math.min(lineTotalMinor, Math.trunc(lineDiscountMinor)));
  return {
    lineTotalMinor,
    netMinor: lineTotalMinor - safeDisc,
  };
}

export interface CartTotalsPreview {
  itemsTotalMinor: number;
  lineDiscountTotalMinor: number;
  invoiceDiscountMinor: number;
  roundingMinor: number;
  grandTotalMinor: number;
}

export function computeCartTotals(
  lines: ReadonlyArray<{ qtyMilli: number; unitPriceMinor: number; lineDiscountMinor: number }>,
  invoiceDiscountMinor: number,
  applyRounding: boolean,
): CartTotalsPreview {
  let itemsTotalMinor = 0;
  let lineDiscountTotalMinor = 0;
  let afterLineDiscount = 0;
  for (const line of lines) {
    const { lineTotalMinor, netMinor } = computeCartLineNetMinor(
      line.qtyMilli,
      line.unitPriceMinor,
      line.lineDiscountMinor,
    );
    itemsTotalMinor += lineTotalMinor;
    lineDiscountTotalMinor += lineTotalMinor - netMinor;
    afterLineDiscount += netMinor;
  }
  const safeInvoiceDisc = Math.max(0, Math.min(afterLineDiscount, Math.trunc(invoiceDiscountMinor)));
  const preRounding = afterLineDiscount - safeInvoiceDisc;
  let roundingMinor = 0;
  if (applyRounding && preRounding > 0) {
    const rem = preRounding % 100;
    if (rem !== 0) {
      roundingMinor = rem >= 50 ? 100 - rem : -rem;
    }
  }
  const grandTotalMinor = Math.max(0, preRounding + roundingMinor);
  return {
    itemsTotalMinor,
    lineDiscountTotalMinor,
    invoiceDiscountMinor: safeInvoiceDisc,
    roundingMinor,
    grandTotalMinor,
  };
}

// --- Wire Request & Response Contracts ---

export interface PostSaleLineInput {
  productId: string;
  qtyMilli: number;
  unitId?: string | null;
  unitPriceMinor: number;
  lineDiscountMinor?: number;
  displayName?: string | null;
}

export interface PostSalePaymentInput {
  accountCode: string;
  amountMinor: number;
}

export interface PostSaleInput {
  partyId: string | null;
  businessDate: string;
  dueDate?: string | null;
  notes?: string | null;
  discountMinor?: number;
  applyRounding?: boolean;
  overpaymentMode?: 'CHANGE' | 'ADVANCE';
  draftId?: string | null;
  lines: PostSaleLineInput[];
  payments: PostSalePaymentInput[];
}

export interface VoidSaleInput {
  expectedVersion: number;
  reason: string;
}

export interface PostSalesReturnLineInput {
  saleLineId: string;
  qty: number;
}

export interface PostSalesReturnInput {
  saleId: string;
  businessDate?: string | null;
  reason: SalesReturnReason;
  note?: string | null;
  refundMinor: number;
  refundAccountCode?: string | null;
  lines: PostSalesReturnLineInput[];
}

function protocol(message = 'Sales request or response could not be verified'): never {
  throw new ApiError('protocol', message);
}

function isRecord(x: unknown): x is Record<string, unknown> {
  return x !== null && typeof x === 'object' && !Array.isArray(x);
}

function isUlid(x: unknown): x is string {
  return typeof x === 'string' && ULID_RE.test(x);
}

function isCalendarDate(x: unknown): x is string {
  if (typeof x !== 'string' || !DATE_RE.test(x)) return false;
  const parsed = new Date(`${x}T00:00:00.000Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === x;
}

function isSafeInt(x: unknown, min: number, max: number): x is number {
  return typeof x === 'number' && Number.isSafeInteger(x) && x >= min && x <= max;
}

function assertTokenAndTimeout(accessToken: string, timeoutMs: number): void {
  if (typeof accessToken !== 'string' || !accessToken.trim() || /\s/.test(accessToken)) {
    protocol('Invalid access token');
  }
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 120_000) {
    protocol('Invalid timeout');
  }
}

async function sendJson<T>(
  method: ApiRequest['method'],
  path: ApiRequest['path'],
  accessToken: string,
  decode: (raw: unknown) => T,
  options: { body?: unknown; operationId?: string; signal?: AbortSignal; timeoutMs?: number } = {},
): Promise<T> {
  const timeoutMs = options.timeoutMs ?? 15_000;
  assertTokenAndTimeout(accessToken, timeoutMs);
  if (options.signal?.aborted) {
    throw new ApiError('network', 'Request was aborted');
  }
  const controller = new AbortController();
  const abort = () => controller.abort();
  options.signal?.addEventListener('abort', abort, { once: true });
  const timer = globalThis.setTimeout(abort, timeoutMs);
  try {
    return await requestJson(
      {
        method,
        path,
        accessToken,
        ...(options.body !== undefined ? { body: options.body } : {}),
        ...(options.operationId !== undefined ? { operationId: options.operationId } : {}),
        signal: controller.signal,
      },
      decode,
    );
  } finally {
    globalThis.clearTimeout(timer);
    options.signal?.removeEventListener('abort', abort);
  }
}

export function decodeDeleteSaleDraftReceipt(raw: unknown, expectedId: string): { deleted: true; id: string } {
  if (!isRecord(raw) || Object.keys(raw).length !== 1 || !isRecord(raw.data)) {
    protocol('Invalid sale draft delete response');
  }
  const d = raw.data;
  if (
    Object.keys(d).length !== 2 ||
    d.deleted !== true ||
    !isUlid(d.id) ||
    d.id !== expectedId
  ) {
    protocol('Invalid sale draft delete receipt');
  }
  return { deleted: true, id: d.id };
}

export function decodeSalesReturnEnvelope(raw: unknown): ServerSalesReturn {
  if (!isRecord(raw) || Object.keys(raw).length !== 1 || !isRecord(raw.data)) {
    protocol('Invalid sales return response envelope');
  }
  const item = raw.data;
  const val = typeof item.returnValueMinor === 'number' ? item.returnValueMinor : -1;
  const ref = typeof item.refundMinor === 'number' ? item.refundMinor : -1;
  // Delegate exact 17-key & line-level structural checks to the canonical strict history decoder.
  const validated = decodeSalesReturnHistory({
    returns: [item],
    nextCursor: null,
    totalValueMinor: val,
    totalRefundMinor: ref,
  });
  const parsed = validated.returns[0];
  if (!parsed) protocol('Invalid sales return entry');
  return parsed;
}

export async function postConnectedSale(
  accessToken: string,
  input: PostSaleInput,
  operationId: string,
  signal?: AbortSignal,
  timeoutMs?: number,
): Promise<ServerSaleDetail> {
  if (!isUlid(operationId)) protocol('Invalid sale operationId');
  if (input.partyId !== null && !isUlid(input.partyId)) protocol('Invalid customer partyId');
  if (!isCalendarDate(input.businessDate)) protocol('Invalid sale businessDate');
  if (input.dueDate !== undefined && input.dueDate !== null && !isCalendarDate(input.dueDate)) {
    protocol('Invalid sale dueDate');
  }
  if (!Array.isArray(input.lines) || input.lines.length < 1 || input.lines.length > 200) {
    protocol('Sale requires 1..200 lines');
  }
  const lines = input.lines.map((line) => {
    if (!isUlid(line.productId)) protocol('Invalid sale line productId');
    if (!isSafeInt(line.qtyMilli, 1, MAX_QTY_MILLI)) protocol('Invalid sale line qtyMilli');
    if (!isSafeInt(line.unitPriceMinor, 0, MAX_MONEY_MINOR)) protocol('Invalid sale line unitPriceMinor');
    const lineDiscountMinor = line.lineDiscountMinor ?? 0;
    if (!isSafeInt(lineDiscountMinor, 0, MAX_MONEY_MINOR)) protocol('Invalid sale line discount');
    if (line.unitId !== undefined && line.unitId !== null && !isUlid(line.unitId)) {
      protocol('Invalid sale line unitId');
    }
    return {
      productId: line.productId,
      qtyMilli: line.qtyMilli,
      ...(line.unitId ? { unitId: line.unitId } : {}),
      unitPriceMinor: line.unitPriceMinor,
      ...(lineDiscountMinor > 0 ? { lineDiscountMinor } : {}),
      ...(line.displayName ? { displayName: line.displayName.trim() } : {}),
    };
  });

  if (!Array.isArray(input.payments) || input.payments.length > 10) {
    protocol('Sale payments must have at most 10 entries');
  }
  const payments = input.payments.map((p) => {
    if (typeof p.accountCode !== 'string' || !p.accountCode.trim()) protocol('Invalid payment accountCode');
    if (!isSafeInt(p.amountMinor, 1, MAX_MONEY_MINOR)) protocol('Invalid payment amountMinor');
    return { accountCode: p.accountCode.trim(), amountMinor: p.amountMinor };
  });

  const discountMinor = input.discountMinor ?? 0;
  if (!isSafeInt(discountMinor, 0, MAX_MONEY_MINOR)) protocol('Invalid invoice discountMinor');
  if (input.draftId !== undefined && input.draftId !== null && !isUlid(input.draftId)) {
    protocol('Invalid draftId');
  }

  const body: Record<string, unknown> = {
    partyId: input.partyId,
    businessDate: input.businessDate,
    ...(input.dueDate ? { dueDate: input.dueDate } : {}),
    ...(input.notes && input.notes.trim() ? { notes: input.notes.trim() } : {}),
    ...(discountMinor > 0 ? { discountMinor } : {}),
    ...(typeof input.applyRounding === 'boolean' ? { applyRounding: input.applyRounding } : {}),
    ...(input.overpaymentMode ? { overpaymentMode: input.overpaymentMode } : {}),
    ...(input.draftId ? { draftId: input.draftId } : {}),
    lines,
    payments,
  };

  const envelope = await sendJson('POST', '/api/v1/sales', accessToken, decodeSalesInvoiceDetail, {
    body,
    operationId,
    signal,
    timeoutMs,
  });
  return envelope.data;
}

export async function voidConnectedSale(
  accessToken: string,
  saleId: string,
  input: VoidSaleInput,
  signal?: AbortSignal,
  timeoutMs?: number,
): Promise<ServerSaleDetail> {
  if (!isUlid(saleId)) protocol('Invalid saleId');
  if (!isSafeInt(input.expectedVersion, 1, 2_147_483_646)) protocol('Invalid expectedVersion');
  const reason = typeof input.reason === 'string' ? input.reason.trim() : '';
  if (!reason || reason.length > 250) protocol('Void reason must be 1..250 characters');

  const envelope = await sendJson(
    'POST',
    (`/api/v1/sales/${saleId}/void`) as ApiRequest['path'],
    accessToken,
    (raw) => {
      const parsed = decodeSalesInvoiceDetail(raw);
      if (parsed.data.id !== saleId || parsed.data.status !== 'VOIDED') {
        protocol('Voided sale response mismatch');
      }
      return parsed;
    },
    {
      body: { expectedVersion: input.expectedVersion, reason },
      signal,
      timeoutMs,
    },
  );
  return envelope.data;
}

export async function deleteConnectedSaleDraft(
  accessToken: string,
  draftId: string,
  signal?: AbortSignal,
  timeoutMs?: number,
): Promise<{ deleted: true; id: string }> {
  if (!isUlid(draftId)) protocol('Invalid draftId');
  return sendJson(
    'DELETE',
    (`/api/v1/sales/drafts/${draftId}`) as ApiRequest['path'],
    accessToken,
    (raw) => decodeDeleteSaleDraftReceipt(raw, draftId),
    { signal, timeoutMs },
  );
}

export async function postConnectedSalesReturn(
  accessToken: string,
  input: PostSalesReturnInput,
  operationId: string,
  signal?: AbortSignal,
  timeoutMs?: number,
): Promise<ServerSalesReturn> {
  if (!isUlid(operationId)) protocol('Invalid return operationId');
  if (!isUlid(input.saleId)) protocol('Invalid return saleId');
  if (input.businessDate !== undefined && input.businessDate !== null && !isCalendarDate(input.businessDate)) {
    protocol('Invalid return businessDate');
  }
  if (!RETURN_REASONS.has(input.reason)) protocol('Invalid return reason');
  if (!isSafeInt(input.refundMinor, 0, MAX_MONEY_MINOR)) protocol('Invalid refundMinor');
  if (input.refundMinor > 0 && (!input.refundAccountCode || !input.refundAccountCode.trim())) {
    protocol('refundAccountCode is required when refundMinor > 0');
  }
  if (!Array.isArray(input.lines) || input.lines.length < 1 || input.lines.length > 200) {
    protocol('Sales return requires 1..200 lines');
  }
  const seen = new Set<string>();
  const lines = input.lines.map((l) => {
    if (!isUlid(l.saleLineId) || seen.has(l.saleLineId)) protocol('Invalid or duplicate saleLineId');
    seen.add(l.saleLineId);
    if (!isSafeInt(l.qty, 1, MAX_QTY_MILLI)) protocol('Invalid return line qty');
    return { saleLineId: l.saleLineId, qty: l.qty };
  });

  const body: Record<string, unknown> = {
    saleId: input.saleId,
    ...(input.businessDate ? { businessDate: input.businessDate } : {}),
    reason: input.reason,
    ...(input.note && input.note.trim() ? { note: input.note.trim() } : {}),
    refundMinor: input.refundMinor,
    ...(input.refundMinor > 0 && input.refundAccountCode
      ? { refundAccountCode: input.refundAccountCode.trim() }
      : {}),
    lines,
  };

  return sendJson('POST', '/api/v1/sales-returns', accessToken, decodeSalesReturnEnvelope, {
    body,
    operationId,
    signal,
    timeoutMs,
  });
}
