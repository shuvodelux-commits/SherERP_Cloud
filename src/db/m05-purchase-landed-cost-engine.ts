/**
 * M05 SB-PURCHASE-02: Pure Integer-Paisa By-Value Landed Cost Allocator,
 * Purchase Return Due-First/Landed-Cost Split Engine, and 3-Mode Lot Selling Price Resolver.
 *
 * Covers locked rules P01-P05, P09, P11.
 * Strictly erasable TypeScript (Node 22 strip-types safe), zero I/O, zero floating-point drift.
 */

export const PURCHASE_EXTRA_COSTS_TOGGLE_KEY = 'Enable Purchase Extra Costs' as const;
export const SHOW_PURCHASE_LOT_SELLING_PRICE_KEY = 'Show Purchase Lot Selling Price' as const;
export const PURCHASE_CHEQUE_ADVANCE_TOGGLE_KEY = 'Enable Purchase Cheque Advance' as const;

export const PURCHASE_TOGGLE_KEYS = Object.freeze([
  PURCHASE_EXTRA_COSTS_TOGGLE_KEY,
  SHOW_PURCHASE_LOT_SELLING_PRICE_KEY,
  PURCHASE_CHEQUE_ADVANCE_TOGGLE_KEY,
] as const);

export const PURCHASE_EXTRA_COST_CATEGORIES = Object.freeze([
  'Transport',
  'Labour',
  'Delivery',
  'Other',
] as const);

export const PURCHASE_EXTRA_COST_METHODS = Object.freeze([
  'Cash',
  'Bank',
  'Mobile Banking',
] as const);

export type PurchaseExtraCostCategory = (typeof PURCHASE_EXTRA_COST_CATEGORIES)[number];
export type PurchaseExtraCostMethod = (typeof PURCHASE_EXTRA_COST_METHODS)[number];
export type PurchaseLotSellingPriceMode = 'master_price' | 'per_lot_price' | 'latest_lot_price';

export interface PurchaseDiscountLineInput {
  readonly baseSubtotalPaisa: number;
}

export interface PurchaseExtraCostLineInput {
  readonly baseSubtotalPaisa?: number;
  readonly billDiscountPaisa?: number;
  readonly netInvoiceTotalPaisa?: number;
  readonly netLineTotalPaisa?: number;
}

export interface PurchaseLandedCostLineInput {
  readonly qtyMicro: number;
  readonly baseSubtotalPaisa: number;
}

export interface PurchaseLineLandedCostResult {
  readonly qtyMicro: number;
  readonly baseSubtotalPaisa: number;
  readonly billDiscountPaisa: number;
  readonly netInvoiceTotalPaisa: number;
  readonly allocatedExtraCostPaisa: number;
  readonly landedLineTotalPaisa: number;
  readonly netInvoiceUnitPaisa: number;
  readonly effectiveUnitCostPaisa: number;
}

export interface PurchaseReturnSplitInput {
  readonly returnedMicro: number;
  readonly lineQtyMicro: number;
  readonly netInvoiceTotalPaisa: number;
  readonly allocatedExtraCostPaisa: number;
  readonly openSupplierDuePaisa: number;
  readonly supplierReimbursesLandedCost?: boolean;
}

export interface PurchaseReturnSplitResult {
  readonly supplierInvoiceCreditPaisa: number;
  readonly landedCostReversedPaisa: number;
  readonly dueReducedPaisa: number;
  readonly excessSupplierRefundPaisa: number;
}

export interface LotSellingPriceActionInput {
  readonly mode?: unknown;
  readonly enteredSellPaisa?: number | null;
  readonly updateMasterSellingPrice?: boolean;
}

export interface LotSellingPriceActionResult {
  readonly mode: PurchaseLotSellingPriceMode;
  readonly saveLotPricing: boolean;
  readonly lotUnitSellPaisa: number | null;
  readonly updateMasterSellingPrice: boolean;
}

const MICRO_SCALE = 1_000_000n;

function assertNonNegSafeInt(value: unknown, label: string): bigint {
  if (typeof value !== 'number' || !Number.isFinite(value) || !Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(`${label} must be a non-negative safe integer.`);
  }
  return BigInt(value);
}

function assertPosSafeInt(value: unknown, label: string): bigint {
  if (typeof value !== 'number' || !Number.isFinite(value) || !Number.isSafeInteger(value) || value <= 0) {
    throw new RangeError(`${label} must be a positive safe integer.`);
  }
  return BigInt(value);
}

function divRoundHalfUp(numerator: bigint, denominator: bigint): bigint {
  if (denominator <= 0n) return 0n;
  if (numerator <= 0n) return 0n;
  return (numerator + denominator / 2n) / denominator;
}

function toSafeNumber(value: bigint, label: string): number {
  if (value < 0n || value > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new RangeError(`${label} exceeds safe integer range.`);
  }
  return Number(value);
}

/**
 * Largest-line proportional integer-paisa allocator using exact BigInt division.
 * Guarantees sum(allocations) === totalPaisa (0 paisa drift).
 * When `capAtWeight` is true (bill discounts), remainder spills to remaining lines in
 * descending weight order if adding the entire remainder to the largest line would exceed its weight.
 */
function allocateByWeights(
  weights: readonly bigint[],
  total: bigint,
  capAtWeight: boolean,
): bigint[] {
  const n = weights.length;
  if (n === 0) {
    if (total > 0n) {
      throw new RangeError('Cannot allocate a positive amount across zero purchase lines.');
    }
    return [];
  }
  if (total === 0n) {
    return Array.from({ length: n }, () => 0n);
  }

  let sumWeights = 0n;
  let largestIdx = 0;
  let largestWeight = -1n;
  for (let i = 0; i < n; i += 1) {
    const w = weights[i] > 0n ? weights[i] : 0n;
    sumWeights += w;
    if (w > largestWeight) {
      largestWeight = w;
      largestIdx = i;
    }
  }

  if (capAtWeight && total > sumWeights) {
    throw new RangeError('Allocated bill discount cannot exceed purchase subtotal.');
  }

  if (sumWeights === 0n) {
    const out = Array.from({ length: n }, () => 0n);
    out[0] = total;
    return out;
  }

  const shares: bigint[] = [];
  let allocated = 0n;
  for (let i = 0; i < n; i += 1) {
    const w = weights[i] > 0n ? weights[i] : 0n;
    const floorShare = (total * w) / sumWeights;
    shares.push(floorShare);
    allocated += floorShare;
  }

  let remainder = total - allocated;
  if (remainder > 0n) {
    if (!capAtWeight) {
      shares[largestIdx] += remainder;
      remainder = 0n;
    } else {
      const order = Array.from({ length: n }, (_, idx) => idx).sort((a, b) => {
        if (weights[b] > weights[a]) return 1;
        if (weights[b] < weights[a]) return -1;
        return a - b;
      });
      for (const idx of order) {
        if (remainder === 0n) break;
        const room = weights[idx] - shares[idx];
        if (room <= 0n) continue;
        const add = remainder <= room ? remainder : room;
        shares[idx] += add;
        remainder -= add;
      }
    }
  }

  return shares;
}

/**
 * Rule P04/P05: Allocates a bill-level discount across purchase lines proportionally
 * to `baseSubtotalPaisa`, placing any integer-paisa remainder on the largest line while
 * ensuring `0 <= discount_i <= baseSubtotalPaisa_i` and `sum === billDiscountPaisa`.
 */
export function allocateBillDiscountByValue(
  lines: readonly PurchaseDiscountLineInput[],
  billDiscountPaisa: number,
): number[] {
  if (!Array.isArray(lines)) {
    throw new TypeError('lines must be an array.');
  }
  const discount = assertNonNegSafeInt(billDiscountPaisa, 'billDiscountPaisa');
  const weights = lines.map((line, idx) =>
    assertNonNegSafeInt(line?.baseSubtotalPaisa, `lines[${idx}].baseSubtotalPaisa`),
  );
  const shares = allocateByWeights(weights, discount, true);
  return shares.map((s, idx) => toSafeNumber(s, `discount[${idx}]`));
}

/**
 * Rule P04: Allocates extra purchase landed costs (Transport, Labour, Delivery, Other)
 * strictly proportional to net line value (`baseSubtotalPaisa - billDiscountPaisa`),
 * placing the exact integer-paisa remainder on the largest net line (`sum === totalExtraCostPaisa`).
 */
export function allocateExtraCostsByValue(
  lines: readonly PurchaseExtraCostLineInput[],
  totalExtraCostPaisa: number,
): number[] {
  if (!Array.isArray(lines)) {
    throw new TypeError('lines must be an array.');
  }
  const totalExtra = assertNonNegSafeInt(totalExtraCostPaisa, 'totalExtraCostPaisa');
  const netWeights = lines.map((line, idx) => {
    if (!line || typeof line !== 'object') {
      throw new TypeError(`lines[${idx}] must be an object.`);
    }
    if (line.netInvoiceTotalPaisa !== undefined) {
      return assertNonNegSafeInt(line.netInvoiceTotalPaisa, `lines[${idx}].netInvoiceTotalPaisa`);
    }
    if (line.netLineTotalPaisa !== undefined) {
      return assertNonNegSafeInt(line.netLineTotalPaisa, `lines[${idx}].netLineTotalPaisa`);
    }
    const base = assertNonNegSafeInt(line.baseSubtotalPaisa, `lines[${idx}].baseSubtotalPaisa`);
    const disc =
      line.billDiscountPaisa !== undefined
        ? assertNonNegSafeInt(line.billDiscountPaisa, `lines[${idx}].billDiscountPaisa`)
        : 0n;
    if (disc > base) {
      throw new RangeError(`lines[${idx}].billDiscountPaisa cannot exceed baseSubtotalPaisa.`);
    }
    return base - disc;
  });
  const shares = allocateByWeights(netWeights, totalExtra, false);
  return shares.map((s, idx) => toSafeNumber(s, `extraCost[${idx}]`));
}

/**
 * Rule P05: Computes exact Bill Discount proration, By-Value Extra Cost allocation,
 * landed line totals, net invoice unit cost, and effective landed unit cost per base unit
 * using exact `qtyMicro` (safe for Pcs, multi-unit Carton -> Pcs, and Tiles SqFt/Box).
 */
export function computePurchaseLineLandedCosts(
  lines: readonly PurchaseLandedCostLineInput[],
  billDiscountPaisa: number = 0,
  totalExtraCostPaisa: number = 0,
): PurchaseLineLandedCostResult[] {
  if (!Array.isArray(lines)) {
    throw new TypeError('lines must be an array.');
  }
  const validatedQtyMicros = lines.map((line, idx) =>
    assertPosSafeInt(line?.qtyMicro, `lines[${idx}].qtyMicro`),
  );
  const validatedBaseSubtotals = lines.map((line, idx) =>
    assertNonNegSafeInt(line?.baseSubtotalPaisa, `lines[${idx}].baseSubtotalPaisa`),
  );
  const discountShares = allocateBillDiscountByValue(
    lines.map((line) => ({ baseSubtotalPaisa: line.baseSubtotalPaisa })),
    billDiscountPaisa,
  );
  const netLineTotals = validatedBaseSubtotals.map((base, idx) => base - BigInt(discountShares[idx]));
  const extraShares = allocateExtraCostsByValue(
    netLineTotals.map((net) => ({ netInvoiceTotalPaisa: Number(net) })),
    totalExtraCostPaisa,
  );

  return lines.map((_, idx) => {
    const qtyMicroBig = validatedQtyMicros[idx];
    const baseBig = validatedBaseSubtotals[idx];
    const discBig = BigInt(discountShares[idx]);
    const netBig = baseBig - discBig;
    const extraBig = BigInt(extraShares[idx]);
    const landedBig = netBig + extraBig;
    const netInvoiceUnitBig = divRoundHalfUp(netBig * MICRO_SCALE, qtyMicroBig);
    const effectiveUnitCostBig = divRoundHalfUp(landedBig * MICRO_SCALE, qtyMicroBig);

    return {
      qtyMicro: toSafeNumber(qtyMicroBig, `result[${idx}].qtyMicro`),
      baseSubtotalPaisa: toSafeNumber(baseBig, `result[${idx}].baseSubtotalPaisa`),
      billDiscountPaisa: toSafeNumber(discBig, `result[${idx}].billDiscountPaisa`),
      netInvoiceTotalPaisa: toSafeNumber(netBig, `result[${idx}].netInvoiceTotalPaisa`),
      allocatedExtraCostPaisa: toSafeNumber(extraBig, `result[${idx}].allocatedExtraCostPaisa`),
      landedLineTotalPaisa: toSafeNumber(landedBig, `result[${idx}].landedLineTotalPaisa`),
      netInvoiceUnitPaisa: toSafeNumber(netInvoiceUnitBig, `result[${idx}].netInvoiceUnitPaisa`),
      effectiveUnitCostPaisa: toSafeNumber(effectiveUnitCostBig, `result[${idx}].effectiveUnitCostPaisa`),
    };
  });
}

/**
 * Rule P09: Splits a Purchase Return into Supplier Invoice Credit vs Prorated Landed Cost
 * Reversal using Supplier Due-First settlement.
 * - By default (`supplierReimbursesLandedCost = false`), only `supplierInvoiceCreditPaisa`
 *   reduces Supplier Due / issues Supplier Refund; `landedCostReversedPaisa` reverses to the
 *   original Extra Cost Cash/Bank account.
 * - When `supplierReimbursesLandedCost = true`, both amounts settle against Supplier Due-First.
 */
export function computePurchaseReturnSplit({
  returnedMicro,
  lineQtyMicro,
  netInvoiceTotalPaisa,
  allocatedExtraCostPaisa,
  openSupplierDuePaisa,
  supplierReimbursesLandedCost = false,
}: PurchaseReturnSplitInput): PurchaseReturnSplitResult {
  const retMicro = assertNonNegSafeInt(returnedMicro, 'returnedMicro');
  const lineMicro = assertPosSafeInt(lineQtyMicro, 'lineQtyMicro');
  if (retMicro > lineMicro) {
    throw new RangeError('returnedMicro cannot exceed lineQtyMicro.');
  }
  const netInv = assertNonNegSafeInt(netInvoiceTotalPaisa, 'netInvoiceTotalPaisa');
  const allocExtra = assertNonNegSafeInt(allocatedExtraCostPaisa, 'allocatedExtraCostPaisa');
  const openDue = assertNonNegSafeInt(openSupplierDuePaisa, 'openSupplierDuePaisa');

  if (retMicro === 0n) {
    return {
      supplierInvoiceCreditPaisa: 0,
      landedCostReversedPaisa: 0,
      dueReducedPaisa: 0,
      excessSupplierRefundPaisa: 0,
    };
  }

  const supplierInvoiceCreditBig =
    retMicro === lineMicro ? netInv : divRoundHalfUp(netInv * retMicro, lineMicro);
  const landedCostReversedBig =
    retMicro === lineMicro ? allocExtra : divRoundHalfUp(allocExtra * retMicro, lineMicro);

  const supplierPoolBig = supplierReimbursesLandedCost
    ? supplierInvoiceCreditBig + landedCostReversedBig
    : supplierInvoiceCreditBig;

  const dueReducedBig = openDue <= supplierPoolBig ? openDue : supplierPoolBig;
  const excessRefundBig = supplierPoolBig - dueReducedBig;

  return {
    supplierInvoiceCreditPaisa: toSafeNumber(supplierInvoiceCreditBig, 'supplierInvoiceCreditPaisa'),
    landedCostReversedPaisa: toSafeNumber(landedCostReversedBig, 'landedCostReversedPaisa'),
    dueReducedPaisa: toSafeNumber(dueReducedBig, 'dueReducedPaisa'),
    excessSupplierRefundPaisa: toSafeNumber(excessRefundBig, 'excessSupplierRefundPaisa'),
  };
}

function normalizeMode(raw: unknown): PurchaseLotSellingPriceMode {
  if (raw === 'per_lot_price' || raw === 'latest_lot_price' || raw === 'master_price') {
    return raw;
  }
  return 'master_price';
}

/**
 * Rule P11: Enforces 3-mode Lot Selling Price sync rules on Purchase save.
 * - `master_price`: never writes `owner_v2_stock_lot_pricing`, and only updates master
 *   `products.selling_price_text` when `updateMasterSellingPrice === true`.
 * - `per_lot_price`: saves ONLY onto the new lot in `owner_v2_stock_lot_pricing` (never master).
 * - `latest_lot_price`: saves onto the new lot AND updates master active selling price.
 */
export function resolveLotSellingPriceAction({
  mode,
  enteredSellPaisa,
  updateMasterSellingPrice = false,
}: LotSellingPriceActionInput): LotSellingPriceActionResult {
  const normalizedMode = normalizeMode(mode);
  if (
    enteredSellPaisa === null ||
    enteredSellPaisa === undefined ||
    typeof enteredSellPaisa !== 'number' ||
    !Number.isFinite(enteredSellPaisa) ||
    !Number.isSafeInteger(enteredSellPaisa) ||
    enteredSellPaisa <= 0
  ) {
    return {
      mode: normalizedMode,
      saveLotPricing: false,
      lotUnitSellPaisa: null,
      updateMasterSellingPrice: false,
    };
  }

  if (normalizedMode === 'master_price') {
    return {
      mode: 'master_price',
      saveLotPricing: false,
      lotUnitSellPaisa: null,
      updateMasterSellingPrice: updateMasterSellingPrice === true,
    };
  }

  if (normalizedMode === 'per_lot_price') {
    return {
      mode: 'per_lot_price',
      saveLotPricing: true,
      lotUnitSellPaisa: enteredSellPaisa,
      updateMasterSellingPrice: false,
    };
  }

  return {
    mode: 'latest_lot_price',
    saveLotPricing: true,
    lotUnitSellPaisa: enteredSellPaisa,
    updateMasterSellingPrice: true,
  };
}
