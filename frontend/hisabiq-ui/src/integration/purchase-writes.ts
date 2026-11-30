import { ApiError } from './errors.ts';
import { requestJson } from './http.ts';
import type { ApiRequest } from './http.ts';
import {
  decodePurchase,
  type ServerPurchase,
  type ServerPurchaseLandedCost,
} from './purchases.ts';
import {
  decodePurchaseReturnHistory,
  type ServerPurchaseReturn,
  type ServerPurchaseReturnReason,
} from './purchase-return-history.ts';
import {
  wireMoneyAccountCode,
  roundHalfUpDiv,
  parseTakaInputToMinor,
  formatMinorToTakaInput,
  parseQtyInputToMilli,
  formatQtyMilli,
} from './sales-writes.ts';

/**
 * Phase 5D — Connected MOD-008 & MOD-009 Purchases write/action protocol,
 * RBAC predicates, and exact integer poisha / qty-milli calculations.
 *
 * Pure module (zero React/DOM or preview-store imports). Every write uses the
 * shared same-origin bearer transport, caller-supplied ULID Idempotency-Key,
 * AbortSignal timeout handling, and strict fail-closed response decoders.
 */

export {
  wireMoneyAccountCode,
  roundHalfUpDiv,
  parseTakaInputToMinor,
  formatMinorToTakaInput,
  parseQtyInputToMilli,
  formatQtyMilli,
};

export type PurchaseLandedCostCategory = ServerPurchaseLandedCost['category'];
export type PurchaseLandedCostMethod = ServerPurchaseLandedCost['method'];

const ULID_RE = /^[0-7][0-9A-HJKMNP-TV-Z]{25}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_MONEY_MINOR = 900_000_000_000;
const MAX_QTY_MILLI = 1_000_000_000_000;
const MAX_VERSION = 2_147_483_646;

const LANDED_CATEGORIES = new Set<PurchaseLandedCostCategory>([
  'TRANSPORT',
  'LABOUR',
  'LOADING',
  'DELIVERY',
  'CUSTOMS',
  'OTHER',
]);
const LANDED_METHODS = new Set<PurchaseLandedCostMethod>(['BY_VALUE', 'BY_QTY', 'MANUAL']);
const RETURN_REASONS = new Set<ServerPurchaseReturnReason>([
  'DAMAGED',
  'WRONG_ITEM',
  'CHANGED_MIND',
  'EXTRA_QUANTITY',
  'OTHER',
]);

// --- Canonical RBAC Permission Predicates (1:1 with worker/src/tenant/purchaseStore.ts) ---

export function canViewPurchases(permissions: readonly string[]): boolean {
  return permissions.includes('purchase.bill.view');
}

export function canCreatePurchase(permissions: readonly string[]): boolean {
  return permissions.includes('purchase.bill.create');
}

export function canViewPurchaseSuppliers(permissions: readonly string[]): boolean {
  return permissions.includes('party.supplier.view');
}

export function canViewPurchaseProducts(permissions: readonly string[]): boolean {
  return permissions.includes('catalog.product.view');
}

export function canViewPurchaseDrafts(permissions: readonly string[]): boolean {
  return canViewPurchases(permissions) && canViewPurchaseCosts(permissions);
}

export function canSavePurchaseDraft(permissions: readonly string[]): boolean {
  return canCreatePurchase(permissions) && canViewPurchaseCosts(permissions);
}

export function canManagePurchaseDrafts(permissions: readonly string[]): boolean {
  return canViewPurchases(permissions) && canCreatePurchase(permissions) && canViewPurchaseCosts(permissions);
}

export function canAddPurchaseLandedCost(permissions: readonly string[]): boolean {
  return canCreatePurchase(permissions);
}

export function canVoidPurchase(permissions: readonly string[]): boolean {
  return canCreatePurchase(permissions);
}

export function canCreatePurchaseReturn(permissions: readonly string[]): boolean {
  return permissions.includes('purchase.return.create') && canViewPurchaseCosts(permissions);
}

export function canViewPurchaseReturns(permissions: readonly string[]): boolean {
  return (
    (permissions.includes('purchase.bill.view') || permissions.includes('purchase.return.create')) &&
    canViewPurchaseCosts(permissions)
  );
}

export function canViewPurchaseCosts(permissions: readonly string[]): boolean {
  return permissions.includes('inventory.cost.view');
}

export function hasAnyPurchasesAccess(permissions: readonly string[]): boolean {
  return (
    canViewPurchases(permissions) ||
    canCreatePurchase(permissions) ||
    canCreatePurchaseReturn(permissions)
  );
}

// --- Exact Integer Math & Formatters (BigInt, zero float drift) ---

/**
 * Formats scale-4 `actualUnitCost` (e.g. 1000000 -> "100.00", 12550 -> "1.255") without floats.
 */
export function formatActualUnitCost(costSubminor: number): string {
  if (!Number.isSafeInteger(costSubminor) || costSubminor < 0) return '0.00';
  const whole = Math.floor(costSubminor / 10_000);
  const frac = String(costSubminor % 10_000).padStart(4, '0');
  const trimmed = frac.replace(/0+$/, '');
  const displayFrac = trimmed.length <= 2 ? frac.slice(0, 2) : trimmed;
  return `${whole.toLocaleString('en-US')}.${displayFrac}`;
}

export function computePurchaseLineTotalMinor(qtyMilli: number, unitPriceMinor: number): number {
  const safeQty = Math.max(0, Math.trunc(qtyMilli));
  const safePrice = Math.max(0, Math.trunc(unitPriceMinor));
  return roundHalfUpDiv(BigInt(safeQty) * BigInt(safePrice), 1000n);
}

export interface PurchaseTotalsPreview {
  itemsTotalMinor: number;
  discountMinor: number;
  extraCostMinor: number;
  paidLandedCostMinor: number;
  supplierBilledExtraCostMinor: number;
  totalInventoryCostMinor: number;
  supplierGrandTotalMinor: number;
  paidTotalMinor: number;
  dueMinor: number;
  advanceMinor: number;
}

/**
 * Mirrors worker/src/tenant/purchaseStore.ts exact purchase accounting:
 * - Directly paid landed costs (`paidAccountCode !== null`) credit Cash/Bank/MFS directly
 *   and increase Inventory Cost without inflating Supplier Accounts Payable.
 * - Accrued landed costs (`paidAccountCode === null`) add to Supplier Bill Grand Total (AP).
 */
export function computePurchaseTotals(
  lines: ReadonlyArray<{ qtyMilli: number; unitPriceMinor: number }>,
  discountMinor: number,
  landedCosts: ReadonlyArray<{ amountMinor: number; paidAccountCode: string | null }>,
  payments: ReadonlyArray<{ amountMinor: number }>,
): PurchaseTotalsPreview {
  let itemsTotalMinor = 0;
  for (const line of lines) {
    itemsTotalMinor += computePurchaseLineTotalMinor(line.qtyMilli, line.unitPriceMinor);
  }
  const safeDisc = Math.max(0, Math.min(itemsTotalMinor, Math.trunc(discountMinor)));

  let extraCostMinor = 0;
  let paidLandedCostMinor = 0;
  let supplierBilledExtraCostMinor = 0;
  for (const lc of landedCosts) {
    const amt = Math.max(0, Math.trunc(lc.amountMinor));
    extraCostMinor += amt;
    if (lc.paidAccountCode) {
      paidLandedCostMinor += amt;
    } else {
      supplierBilledExtraCostMinor += amt;
    }
  }

  const totalInventoryCostMinor = Math.max(0, itemsTotalMinor - safeDisc + extraCostMinor);
  const supplierGrandTotalMinor = Math.max(0, itemsTotalMinor - safeDisc + supplierBilledExtraCostMinor);

  let paidTotalMinor = 0;
  for (const p of payments) {
    paidTotalMinor += Math.max(0, Math.trunc(p.amountMinor));
  }

  const dueMinor = Math.max(0, supplierGrandTotalMinor - paidTotalMinor);
  const advanceMinor = Math.max(0, paidTotalMinor - supplierGrandTotalMinor);

  return {
    itemsTotalMinor,
    discountMinor: safeDisc,
    extraCostMinor,
    paidLandedCostMinor,
    supplierBilledExtraCostMinor,
    totalInventoryCostMinor,
    supplierGrandTotalMinor,
    paidTotalMinor,
    dueMinor,
    advanceMinor,
  };
}

export function computePurchaseReturnLineValue(
  line: {
    qtyReceived: number;
    qtyReturnable: number;
    billedNetMinor: number;
    valueReturnedMinor: number;
  },
  returnQtyMilli: number,
): number {
  const safeQty = Math.max(0, Math.trunc(returnQtyMilli));
  if (safeQty <= 0 || line.qtyReceived <= 0 || line.qtyReturnable <= 0) return 0;
  const remainingBilledValue = Math.max(0, line.billedNetMinor - line.valueReturnedMinor);
  if (safeQty >= line.qtyReturnable) return remainingBilledValue;
  return Math.min(
    remainingBilledValue,
    roundHalfUpDiv(BigInt(line.billedNetMinor) * BigInt(safeQty), BigInt(line.qtyReceived)),
  );
}

// --- Wire Request & Response Contracts ---

export interface PostPurchaseLineInput {
  productId: string;
  qty: number; // scale-3 integer milli-units in selected purchaseUnitId (or base unit)
  purchaseUnitId?: string | null;
  unitPriceMinor: number;
  expiryDate?: string | null;
}

export interface PostPurchaseInlineLandedCostInput {
  category: PurchaseLandedCostCategory;
  method: PurchaseLandedCostMethod;
  amountMinor: number;
  description?: string | null;
  paidAccountCode?: string | null;
  allocations?: Array<{ lineIndex: number; amountMinor: number }>;
}

export interface PostPurchasePaymentInput {
  accountCode: string;
  amountMinor: number;
}

export interface PostPurchaseInput {
  supplierPartyId: string;
  supplierBillRef?: string | null;
  businessDate?: string | null;
  dueDate?: string | null;
  notes?: string | null;
  discountMinor?: number;
  lines: PostPurchaseLineInput[];
  landedCosts?: PostPurchaseInlineLandedCostInput[];
  payments?: PostPurchasePaymentInput[];
  draftId?: string | null;
}

export interface AddPurchaseLandedCostInput {
  category: PurchaseLandedCostCategory;
  method: PurchaseLandedCostMethod;
  amountMinor: number;
  businessDate?: string | null;
  description?: string | null;
  paidAccountCode?: string | null;
  allocations?: Array<{ purchaseLineId: string; amountMinor: number }>;
}

export interface VoidPurchaseInput {
  expectedVersion: number;
  reason: string;
}

export interface ServerReturnablePurchaseLine {
  purchaseLineId: string;
  productId: string;
  productName: string;
  unitName: string;
  lotId: string;
  qtyReceived: number;
  qtyReturned: number;
  valueReturnedMinor: number;
  costReturnedMinor: number;
  qtyReturnable: number;
  qtyRemainingInLot: number;
  billedNetMinor: number;
  actualUnitCost: number;
}

export interface ServerReturnablePurchase {
  purchaseId: string;
  number: string;
  businessDate: string;
  supplierName: string;
  supplierPartyId: string;
  grandTotalMinor: number;
  outstandingMinor: number;
  lines: ServerReturnablePurchaseLine[];
}

export interface PostPurchaseReturnLineInput {
  purchaseLineId: string;
  qty: number;
}

export interface PostPurchaseReturnInput {
  purchaseId: string;
  businessDate?: string | null;
  reason: ServerPurchaseReturnReason;
  note?: string | null;
  receivedMinor: number;
  receiptAccountCode?: string | null;
  lines: PostPurchaseReturnLineInput[];
}

// --- Fail-Closed Validation & Strict Decoders ---

function protocol(message = 'Purchase request or response could not be verified'): never {
  throw new ApiError('protocol', message);
}

function isRecord(x: unknown): x is Record<string, unknown> {
  return x !== null && typeof x === 'object' && !Array.isArray(x);
}

function exactKeys(x: Record<string, unknown>, keys: readonly string[]): boolean {
  return (
    Object.keys(x).length === keys.length &&
    keys.every((key) => Object.prototype.hasOwnProperty.call(x, key))
  );
}

function isUlid(x: unknown): x is string {
  return typeof x === 'string' && ULID_RE.test(x);
}

function isCalendarDate(x: unknown): x is string {
  if (typeof x !== 'string' || !DATE_RE.test(x)) return false;
  const parsed = new Date(`${x}T00:00:00.000Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === x;
}

function isSafeNonNegInt(x: unknown, max = MAX_MONEY_MINOR): x is number {
  return typeof x === 'number' && Number.isSafeInteger(x) && x >= 0 && x <= max;
}

function isSafePosInt(x: unknown, max = MAX_MONEY_MINOR): x is number {
  return typeof x === 'number' && Number.isSafeInteger(x) && x >= 1 && x <= max;
}

function isNonLoanAccountCode(x: unknown): x is string {
  if (typeof x !== 'string') return false;
  const match = /^(CASH|BANK):(.+)$/.exec(x);
  if (!match) return false;
  const target = match[2];
  return ULID_RE.test(target) || (match[1] === 'CASH' && target === 'MAIN');
}

function assertBearerAndTimeout(accessToken: string, timeoutMs: number): void {
  if (
    typeof accessToken !== 'string' ||
    !accessToken.trim() ||
    /\s/.test(accessToken) ||
    !Number.isSafeInteger(timeoutMs) ||
    timeoutMs < 1 ||
    timeoutMs > 120_000
  ) {
    protocol('Invalid access token or timeout');
  }
}

async function callWithTimeout<T>(
  req: ApiRequest,
  decode: (raw: unknown) => T,
  signal?: AbortSignal,
  timeoutMs = 15_000,
): Promise<T> {
  const controller = new AbortController();
  const abort = () => controller.abort();
  if (signal?.aborted) abort();
  else signal?.addEventListener('abort', abort, { once: true });
  const deadline = globalThis.setTimeout(abort, timeoutMs);
  try {
    return await requestJson({ ...req, signal: controller.signal }, decode);
  } finally {
    globalThis.clearTimeout(deadline);
    signal?.removeEventListener('abort', abort);
  }
}

const RETURNABLE_LINE_KEYS = [
  'purchaseLineId',
  'productId',
  'productName',
  'unitName',
  'lotId',
  'qtyReceived',
  'qtyReturned',
  'valueReturnedMinor',
  'costReturnedMinor',
  'qtyReturnable',
  'qtyRemainingInLot',
  'billedNetMinor',
  'actualUnitCost',
] as const;

const RETURNABLE_PURCHASE_KEYS = [
  'purchaseId',
  'number',
  'businessDate',
  'supplierName',
  'supplierPartyId',
  'grandTotalMinor',
  'outstandingMinor',
  'lines',
] as const;

export function decodeReturnablePurchase(raw: unknown): { data: ServerReturnablePurchase } {
  if (!isRecord(raw) || !exactKeys(raw, ['data']) || !isRecord(raw.data)) {
    protocol('Invalid returnable purchase envelope');
  }
  const d = raw.data;
  if (
    !exactKeys(d, RETURNABLE_PURCHASE_KEYS) ||
    !isUlid(d.purchaseId) ||
    typeof d.number !== 'string' ||
    !d.number.trim() ||
    !isCalendarDate(d.businessDate) ||
    typeof d.supplierName !== 'string' ||
    !isUlid(d.supplierPartyId) ||
    !isSafeNonNegInt(d.grandTotalMinor) ||
    !isSafeNonNegInt(d.outstandingMinor) ||
    !Array.isArray(d.lines)
  ) {
    protocol('Invalid returnable purchase payload');
  }

  const seenLineIds = new Set<string>();
  for (const item of d.lines) {
    if (
      !isRecord(item) ||
      !exactKeys(item, RETURNABLE_LINE_KEYS) ||
      !isUlid(item.purchaseLineId) ||
      seenLineIds.has(item.purchaseLineId) ||
      !isUlid(item.productId) ||
      typeof item.productName !== 'string' ||
      typeof item.unitName !== 'string' ||
      !isUlid(item.lotId) ||
      !isSafePosInt(item.qtyReceived, MAX_QTY_MILLI) ||
      !isSafeNonNegInt(item.qtyReturned, MAX_QTY_MILLI) ||
      !isSafeNonNegInt(item.valueReturnedMinor) ||
      !isSafeNonNegInt(item.costReturnedMinor) ||
      !isSafeNonNegInt(item.qtyReturnable, MAX_QTY_MILLI) ||
      !isSafeNonNegInt(item.qtyRemainingInLot, MAX_QTY_MILLI) ||
      !isSafeNonNegInt(item.billedNetMinor) ||
      !isSafeNonNegInt(item.actualUnitCost, Number.MAX_SAFE_INTEGER)
    ) {
      protocol('Invalid returnable purchase line');
    }
    seenLineIds.add(item.purchaseLineId);
  }

  return raw as { data: ServerReturnablePurchase };
}

export function decodePurchaseReturnEnvelope(raw: unknown): { data: ServerPurchaseReturn } {
  if (!isRecord(raw) || !exactKeys(raw, ['data'])) {
    protocol('Invalid purchase return envelope');
  }
  // Reuse the strict single-entry validator from purchase-return-history.ts
  const wrapped = decodePurchaseReturnHistory({
    returns: [raw.data],
    nextCursor: null,
    totalValueMinor: 0,
    totalReceivedMinor: 0,
  });
  return { data: wrapped.returns[0] };
}

// --- Live Authenticated API Operations ---

export async function postConnectedPurchase(
  accessToken: string,
  input: PostPurchaseInput,
  operationId: string,
  signal?: AbortSignal,
  timeoutMs = 15_000,
): Promise<{ data: ServerPurchase }> {
  assertBearerAndTimeout(accessToken, timeoutMs);
  if (!isUlid(operationId)) protocol('Purchase operationId must be a valid ULID');
  if (!isUlid(input.supplierPartyId)) protocol('supplierPartyId must be a valid ULID');
  if (!Array.isArray(input.lines) || input.lines.length < 1 || input.lines.length > 200) {
    protocol('Purchase must include 1..200 lines');
  }

  const lines = input.lines.map((line) => {
    if (
      !isUlid(line.productId) ||
      !isSafePosInt(line.qty, MAX_QTY_MILLI) ||
      !isSafeNonNegInt(line.unitPriceMinor)
    ) {
      protocol('Invalid purchase line');
    }
    const payloadLine: Record<string, unknown> = {
      productId: line.productId,
      qty: line.qty,
      unitPriceMinor: line.unitPriceMinor,
    };
    if (line.purchaseUnitId !== undefined && line.purchaseUnitId !== null) {
      if (!isUlid(line.purchaseUnitId)) protocol('Invalid purchaseUnitId');
      payloadLine.purchaseUnitId = line.purchaseUnitId;
    }
    if (line.expiryDate !== undefined && line.expiryDate !== null && line.expiryDate !== '') {
      if (!isCalendarDate(line.expiryDate)) protocol('Invalid expiryDate');
      payloadLine.expiryDate = line.expiryDate;
    }
    return payloadLine;
  });

  const discountMinor = input.discountMinor ?? 0;
  if (!isSafeNonNegInt(discountMinor)) protocol('Invalid discountMinor');

  const body: Record<string, unknown> = {
    supplierPartyId: input.supplierPartyId,
    discountMinor,
    lines,
  };

  if (input.supplierBillRef !== undefined && input.supplierBillRef !== null) {
    const ref = input.supplierBillRef.trim();
    if (ref.length > 80) protocol('supplierBillRef exceeds 80 characters');
    if (ref.length > 0) body.supplierBillRef = ref;
  }
  if (input.businessDate !== undefined && input.businessDate !== null && input.businessDate !== '') {
    if (!isCalendarDate(input.businessDate)) protocol('Invalid businessDate');
    body.businessDate = input.businessDate;
  }
  if (input.dueDate !== undefined && input.dueDate !== null && input.dueDate !== '') {
    if (!isCalendarDate(input.dueDate)) protocol('Invalid dueDate');
    body.dueDate = input.dueDate;
  }
  if (input.notes !== undefined && input.notes !== null) {
    const trimmed = input.notes.trim();
    if (trimmed.length > 1000) protocol('notes exceeds 1000 characters');
    if (trimmed.length > 0) body.notes = trimmed;
  }
  if (input.draftId !== undefined && input.draftId !== null) {
    if (!isUlid(input.draftId)) protocol('Invalid draftId');
    body.draftId = input.draftId;
  }

  if (input.landedCosts && input.landedCosts.length > 0) {
    if (input.landedCosts.length > 20) protocol('At most 20 landed costs allowed');
    body.landedCosts = input.landedCosts.map((lc) => {
      if (
        !LANDED_CATEGORIES.has(lc.category) ||
        !LANDED_METHODS.has(lc.method) ||
        !isSafePosInt(lc.amountMinor)
      ) {
        protocol('Invalid landed cost entry');
      }
      const entry: Record<string, unknown> = {
        category: lc.category,
        method: lc.method,
        amountMinor: lc.amountMinor,
      };
      if (lc.description !== undefined && lc.description !== null) {
        const desc = lc.description.trim();
        if (desc.length > 200) protocol('Landed cost description exceeds 200 characters');
        if (desc.length > 0) entry.description = desc;
      }
      if (lc.paidAccountCode !== undefined && lc.paidAccountCode !== null && lc.paidAccountCode !== '') {
        if (!isNonLoanAccountCode(lc.paidAccountCode)) protocol('Invalid landed cost paidAccountCode');
        entry.paidAccountCode = lc.paidAccountCode;
      }
      if (lc.method === 'MANUAL') {
        if (!Array.isArray(lc.allocations) || lc.allocations.length < 1 || lc.allocations.length > lines.length) {
          protocol('MANUAL landed cost requires valid allocations');
        }
        const seen = new Set<number>();
        let sum = 0;
        entry.allocations = lc.allocations.map((a) => {
          if (
            !Number.isSafeInteger(a.lineIndex) ||
            a.lineIndex < 0 ||
            a.lineIndex >= lines.length ||
            seen.has(a.lineIndex) ||
            !isSafeNonNegInt(a.amountMinor)
          ) {
            protocol('Invalid MANUAL landed cost allocation');
          }
          seen.add(a.lineIndex);
          sum += a.amountMinor;
          return { lineIndex: a.lineIndex, amountMinor: a.amountMinor };
        });
        if (sum !== lc.amountMinor) {
          protocol('MANUAL landed cost allocations sum must equal amountMinor');
        }
      }
      return entry;
    });
  }

  if (input.payments && input.payments.length > 0) {
    if (input.payments.length > 10) protocol('At most 10 payment splits allowed');
    body.payments = input.payments.map((p) => {
      if (!isNonLoanAccountCode(p.accountCode) || !isSafePosInt(p.amountMinor)) {
        protocol('Invalid purchase payment entry');
      }
      return { accountCode: p.accountCode, amountMinor: p.amountMinor };
    });
  }

  return callWithTimeout(
    {
      method: 'POST',
      path: '/api/v1/purchases',
      accessToken,
      body,
      operationId,
    },
    decodePurchase,
    signal,
    timeoutMs,
  );
}

export async function addConnectedPurchaseLandedCost(
  accessToken: string,
  purchaseId: string,
  input: AddPurchaseLandedCostInput,
  operationId: string,
  signal?: AbortSignal,
  timeoutMs = 15_000,
): Promise<{ data: ServerPurchase }> {
  assertBearerAndTimeout(accessToken, timeoutMs);
  if (!isUlid(purchaseId)) protocol('Invalid purchaseId');
  if (!isUlid(operationId)) protocol('Landed cost operationId must be a valid ULID');
  if (
    !LANDED_CATEGORIES.has(input.category) ||
    !LANDED_METHODS.has(input.method) ||
    !isSafePosInt(input.amountMinor)
  ) {
    protocol('Invalid landed cost input');
  }

  const body: Record<string, unknown> = {
    category: input.category,
    method: input.method,
    amountMinor: input.amountMinor,
  };
  if (input.businessDate !== undefined && input.businessDate !== null && input.businessDate !== '') {
    if (!isCalendarDate(input.businessDate)) protocol('Invalid businessDate');
    body.businessDate = input.businessDate;
  }
  if (input.description !== undefined && input.description !== null) {
    const desc = input.description.trim();
    if (desc.length > 200) protocol('Description exceeds 200 characters');
    if (desc.length > 0) body.description = desc;
  }
  if (input.paidAccountCode !== undefined && input.paidAccountCode !== null && input.paidAccountCode !== '') {
    if (!isNonLoanAccountCode(input.paidAccountCode)) protocol('Invalid paidAccountCode');
    body.paidAccountCode = input.paidAccountCode;
  }
  if (input.method === 'MANUAL') {
    if (!Array.isArray(input.allocations) || input.allocations.length < 1 || input.allocations.length > 200) {
      protocol('MANUAL landed cost requires valid allocations');
    }
    const seen = new Set<string>();
    let sum = 0;
    body.allocations = input.allocations.map((a) => {
      if (!isUlid(a.purchaseLineId) || seen.has(a.purchaseLineId) || !isSafeNonNegInt(a.amountMinor)) {
        protocol('Invalid MANUAL landed cost allocation');
      }
      seen.add(a.purchaseLineId);
      sum += a.amountMinor;
      return { purchaseLineId: a.purchaseLineId, amountMinor: a.amountMinor };
    });
    if (sum !== input.amountMinor) {
      protocol('MANUAL landed cost allocations sum must equal amountMinor');
    }
  }

  return callWithTimeout(
    {
      method: 'POST',
      path: `/api/v1/purchases/${purchaseId}/landed-costs` as ApiRequest['path'],
      accessToken,
      body,
      operationId,
    },
    decodePurchase,
    signal,
    timeoutMs,
  );
}

export async function voidConnectedPurchase(
  accessToken: string,
  purchaseId: string,
  input: VoidPurchaseInput,
  signal?: AbortSignal,
  timeoutMs = 15_000,
): Promise<{ data: ServerPurchase }> {
  assertBearerAndTimeout(accessToken, timeoutMs);
  if (!isUlid(purchaseId)) protocol('Invalid purchaseId');
  if (!isSafePosInt(input.expectedVersion, MAX_VERSION)) {
    protocol('expectedVersion must be a positive safe integer');
  }
  const reason = typeof input.reason === 'string' ? input.reason.trim() : '';
  if (!reason || reason.length > 500) {
    protocol('Void reason must be 1..500 characters');
  }

  return callWithTimeout(
    {
      method: 'POST',
      path: `/api/v1/purchases/${purchaseId}/void` as ApiRequest['path'],
      accessToken,
      body: { expectedVersion: input.expectedVersion, reason },
    },
    (raw) => {
      const decoded = decodePurchase(raw);
      if (decoded.data.status !== 'VOIDED') {
        protocol('Void response did not return VOIDED status');
      }
      return decoded;
    },
    signal,
    timeoutMs,
  );
}

export async function readReturnablePurchase(
  accessToken: string,
  purchaseId: string,
  signal?: AbortSignal,
  timeoutMs = 12_000,
): Promise<{ data: ServerReturnablePurchase }> {
  assertBearerAndTimeout(accessToken, timeoutMs);
  if (!isUlid(purchaseId)) protocol('Invalid purchaseId');

  return callWithTimeout(
    {
      method: 'GET',
      path: `/api/v1/purchase-returns/returnable/${purchaseId}` as ApiRequest['path'],
      accessToken,
    },
    decodeReturnablePurchase,
    signal,
    timeoutMs,
  );
}

export async function postConnectedPurchaseReturn(
  accessToken: string,
  input: PostPurchaseReturnInput,
  operationId: string,
  signal?: AbortSignal,
  timeoutMs = 15_000,
): Promise<{ data: ServerPurchaseReturn }> {
  assertBearerAndTimeout(accessToken, timeoutMs);
  if (!isUlid(operationId)) protocol('Purchase return operationId must be a valid ULID');
  if (!isUlid(input.purchaseId)) protocol('Invalid purchaseId');
  if (!RETURN_REASONS.has(input.reason)) protocol('Invalid purchase return reason');
  if (!isSafeNonNegInt(input.receivedMinor)) protocol('Invalid receivedMinor');
  if (!Array.isArray(input.lines) || input.lines.length < 1 || input.lines.length > 200) {
    protocol('Purchase return must include 1..200 lines');
  }

  const seen = new Set<string>();
  const lines = input.lines.map((l) => {
    if (!isUlid(l.purchaseLineId) || seen.has(l.purchaseLineId) || !isSafePosInt(l.qty, MAX_QTY_MILLI)) {
      protocol('Invalid purchase return line');
    }
    seen.add(l.purchaseLineId);
    return { purchaseLineId: l.purchaseLineId, qty: l.qty };
  });

  const body: Record<string, unknown> = {
    purchaseId: input.purchaseId,
    reason: input.reason,
    receivedMinor: input.receivedMinor,
    lines,
  };

  if (input.businessDate !== undefined && input.businessDate !== null && input.businessDate !== '') {
    if (!isCalendarDate(input.businessDate)) protocol('Invalid businessDate');
    body.businessDate = input.businessDate;
  }
  if (input.note !== undefined && input.note !== null) {
    const trimmed = input.note.trim();
    if (trimmed.length > 500) protocol('Return note exceeds 500 characters');
    if (trimmed.length > 0) body.note = trimmed;
  }
  if (input.receivedMinor > 0) {
    if (!isNonLoanAccountCode(input.receiptAccountCode)) {
      protocol('receiptAccountCode is required when receivedMinor > 0');
    }
    body.receiptAccountCode = input.receiptAccountCode;
  } else {
    if (input.receiptAccountCode !== undefined && input.receiptAccountCode !== null) {
      protocol('receiptAccountCode must be null or omitted when receivedMinor is 0');
    }
    body.receiptAccountCode = null;
  }

  return callWithTimeout(
    {
      method: 'POST',
      path: '/api/v1/purchase-returns',
      accessToken,
      body,
      operationId,
    },
    decodePurchaseReturnEnvelope,
    signal,
    timeoutMs,
  );
}
