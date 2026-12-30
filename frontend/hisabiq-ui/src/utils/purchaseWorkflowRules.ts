import type { ReceiptLine, ReceiptPayment, ReceiptPreviewProps } from '../components/brand/ReceiptPreview';
import type { UiLanguage } from '../i18n/uiCopy';
import type { PaymentSplit } from '../types/erp';
import { formatMultiRoleBalanceLines } from './transactionReceiptRules.ts';
import type { MultiRoleBalanceEntry } from './transactionReceiptRules.ts';

export type PurchaseExtraCostCategory = 'Transport' | 'Labour' | 'Delivery' | 'Other';
export type PurchaseExtraCostMethod = 'Cash' | 'Bank' | 'Mobile Banking';

export const PURCHASE_EXTRA_COST_CATEGORIES: readonly PurchaseExtraCostCategory[] = [
  'Transport',
  'Labour',
  'Delivery',
  'Other',
];

export const PURCHASE_EXTRA_COST_METHODS: readonly PurchaseExtraCostMethod[] = [
  'Cash',
  'Bank',
  'Mobile Banking',
];

export type PurchaseExtraCostItem = {
  id: string;
  category: PurchaseExtraCostCategory;
  amount: number;
  method: PurchaseExtraCostMethod;
  bankAccountId?: string;
  accountName?: string;
  payeeName?: string;
  notes?: string;
};

export type PurchaseExtraCostRow = {
  id: string;
  category: PurchaseExtraCostCategory;
  amount: string;
  method: PurchaseExtraCostMethod;
  bankAccountId?: string;
  accountName?: string;
  payeeName?: string;
  notes?: string;
};

export type PurchaseFeatureFlags = {
  enablePurchaseExtraCosts: boolean;
  showPurchaseLotSellingPrice: boolean;
  enablePurchaseChequeAdvance: boolean;
};

export const DEFAULT_PURCHASE_FEATURE_FLAGS: PurchaseFeatureFlags = {
  enablePurchaseExtraCosts: false,
  showPurchaseLotSellingPrice: false,
  enablePurchaseChequeAdvance: false,
};

const toPaisa = (value: number): number => {
  if (!Number.isFinite(value) || value <= 0) return 0;
  return Math.round((value + Number.EPSILON) * 100);
};

const fromPaisa = (paisa: number): number => Math.round(paisa) / 100;

/**
 * Largest-line remainder proportional integer-paisa allocator (Rule P04):
 * Ensures sum(allocated) === totalPaisa with 0 paisa drift, absorbing any
 * rounding remainder on the largest weighted line (tie-break by earliest index).
 */
function allocateProportionalPaisa(weightsPaisa: readonly number[], totalPaisa: number): number[] {
  const count = weightsPaisa.length;
  if (count === 0 || totalPaisa <= 0) return new Array(count).fill(0);
  const sumWeights = weightsPaisa.reduce((s, w) => s + Math.max(0, w), 0);
  if (sumWeights <= 0) {
    const out = new Array(count).fill(0);
    out[0] = totalPaisa;
    return out;
  }

  let largestIdx = 0;
  for (let i = 1; i < count; i++) {
    if (weightsPaisa[i] > weightsPaisa[largestIdx]) largestIdx = i;
  }

  const allocated = weightsPaisa.map((w) => Math.floor((totalPaisa * Math.max(0, w)) / sumWeights));
  const assigned = allocated.reduce((s, v) => s + v, 0);
  const remainder = totalPaisa - assigned;
  allocated[largestIdx] += remainder;
  return allocated;
}

export type PurchaseUiLandedLineInput = {
  id: string;
  baseQty: number;
  baseUnitCost: number;
  grossLineTotal?: number;
};

export type PurchaseUiLandedLineResult = {
  id: string;
  baseQty: number;
  baseUnitCost: number;
  grossPaisa: number;
  allocatedDiscountPaisa: number;
  netInvoicePaisa: number;
  allocatedExtraCostPaisa: number;
  landedLineTotalPaisa: number;
  effectiveLandedUnitCost: number;
  proratedDiscountPerUnit: number;
  allocatedExtraPerUnit: number;
};

export type PurchaseUiLandedPreview = {
  supplierSubtotal: number;
  billDiscount: number;
  supplierPayableTotal: number;
  extraCostTotal: number;
  totalLandedInventoryValue: number;
  lines: PurchaseUiLandedLineResult[];
};

/**
 * Pure UI Landed Cost & Bill Discount preview matching backend Rules P04 & P05:
 * - Extra costs ALWAYS capitalize By Value (proportional to net line value).
 * - Extra costs NEVER inflate Supplier Payable / Supplier Due.
 * - Integer-paisa conservation holds with 0 paisa drift.
 */
export function computePurchaseUiLandedPreview(input: {
  lines: readonly PurchaseUiLandedLineInput[];
  billDiscount: number;
  extraCosts?: readonly PurchaseExtraCostItem[];
}): PurchaseUiLandedPreview {
  const grossList = input.lines.map((line) => {
    const gross =
      typeof line.grossLineTotal === 'number' && Number.isFinite(line.grossLineTotal)
        ? line.grossLineTotal
        : Math.max(0, line.baseQty) * Math.max(0, line.baseUnitCost);
    return toPaisa(gross);
  });

  const subtotalPaisa = grossList.reduce((s, v) => s + v, 0);
  const discountPaisa = Math.min(subtotalPaisa, toPaisa(input.billDiscount));
  const discountAlloc = allocateProportionalPaisa(grossList, discountPaisa);
  const netList = grossList.map((g, i) => Math.max(0, g - discountAlloc[i]));
  const payablePaisa = netList.reduce((s, v) => s + v, 0);

  const extraCostPaisa = (input.extraCosts ?? []).reduce((s, row) => s + toPaisa(row.amount), 0);
  const extraAlloc = allocateProportionalPaisa(netList, extraCostPaisa);

  const lines: PurchaseUiLandedLineResult[] = input.lines.map((line, i) => {
    const qty = Math.max(0, Number(line.baseQty) || 0);
    const landedLineTotalPaisa = netList[i] + extraAlloc[i];
    const effectiveUnitPaisa = qty > 0 ? Math.round(landedLineTotalPaisa / qty) : 0;
    const discPerUnit = qty > 0 ? Math.round(discountAlloc[i] / qty) / 100 : 0;
    const extraPerUnit = qty > 0 ? Math.round(extraAlloc[i] / qty) / 100 : 0;

    return {
      id: line.id,
      baseQty: qty,
      baseUnitCost: Math.max(0, Number(line.baseUnitCost) || 0),
      grossPaisa: grossList[i],
      allocatedDiscountPaisa: discountAlloc[i],
      netInvoicePaisa: netList[i],
      allocatedExtraCostPaisa: extraAlloc[i],
      landedLineTotalPaisa,
      effectiveLandedUnitCost: fromPaisa(effectiveUnitPaisa),
      proratedDiscountPerUnit: discPerUnit,
      allocatedExtraPerUnit: extraPerUnit,
    };
  });

  return {
    supplierSubtotal: fromPaisa(subtotalPaisa),
    billDiscount: fromPaisa(discountPaisa),
    supplierPayableTotal: fromPaisa(payablePaisa),
    extraCostTotal: fromPaisa(extraCostPaisa),
    totalLandedInventoryValue: fromPaisa(payablePaisa + extraCostPaisa),
    lines,
  };
}

export function shouldShowLotSellingPriceColumn(showPurchaseLotSellingPrice?: boolean): boolean {
  return showPurchaseLotSellingPrice === true;
}

/** Quick +% Margin helper computed strictly on Effective Landed Unit Cost (Rule P02). */
export function computeMarginSellPrice(effectiveLandedUnitCost: number, marginPct: number): number {
  if (!Number.isFinite(effectiveLandedUnitCost) || effectiveLandedUnitCost <= 0) return 0;
  if (!Number.isFinite(marginPct) || marginPct < 0) return fromPaisa(toPaisa(effectiveLandedUnitCost));
  const costPaisa = toPaisa(effectiveLandedUnitCost);
  const sellPaisa = Math.round((costPaisa * (100 + marginPct)) / 100 + Number.EPSILON);
  return fromPaisa(sellPaisa);
}

/** Rule P11: 'Update master selling price' checkbox only shown in master_price mode. */
export function shouldShowUpdateMasterCheckbox(lotSellingPriceMode?: string): boolean {
  return lotSellingPriceMode === 'master_price';
}

export type PurchaseExtendedPaymentMethod =
  | 'Cash'
  | 'Bank'
  | 'bKash'
  | 'Nagad'
  | 'Card'
  | 'Mobile Banking'
  | 'Cheque'
  | 'Supplier Advance';

export const BASE_PURCHASE_PAYMENT_METHODS: readonly PurchaseExtendedPaymentMethod[] = [
  'Cash',
  'Bank',
  'bKash',
  'Nagad',
  'Card',
];

export function purchasePaymentMethodsForToggle(
  enablePurchaseChequeAdvance?: boolean,
): PurchaseExtendedPaymentMethod[] {
  if (enablePurchaseChequeAdvance === true) {
    return [...BASE_PURCHASE_PAYMENT_METHODS, 'Cheque', 'Supplier Advance'];
  }
  return [...BASE_PURCHASE_PAYMENT_METHODS];
}

export type PurchasePaymentValidationInput = {
  method: string;
  amount: number | string;
  chequeNumber?: string;
  bankName?: string;
  chequeDate?: string;
};

export function validatePurchasePaymentExtras(
  rows: readonly PurchasePaymentValidationInput[],
): string | null {
  for (const row of rows) {
    const amt = Number(row.amount) || 0;
    if (amt <= 0) continue;
    if (row.method === 'Cheque') {
      if (!row.chequeNumber?.trim()) {
        return 'Enter a cheque number for every Cheque payment leg.';
      }
      if (!row.bankName?.trim()) {
        return 'Enter the issuing bank name for every Cheque payment leg.';
      }
      if (!row.chequeDate?.trim()) {
        return 'Select a cheque date for every Cheque payment leg.';
      }
    }
  }
  return null;
}

export type PurchaseReturnLinePreviewInput = {
  originalQty: number;
  returnQty: number;
  netInvoiceLineTotal: number;
  allocatedExtraCost?: number;
};

export type PurchaseReturnUiPreview = {
  supplierInvoiceCredit: number;
  dueReduction: number;
  excessSupplierSettlement: number;
  proratedLandedCostReversal: number;
  totalReturnInventoryValue: number;
};

/**
 * Rule P09 Purchase Return preview:
 * - Supplier Net Invoice Rate reduces Supplier Due first; excess becomes Cash/Bank refund or Supplier Advance.
 * - Prorated Landed Cost reverses back to the original Cash/Bank account unless supplierReimbursesLandedCost=true.
 */
export function computePurchaseReturnUiPreview(input: {
  lines: readonly PurchaseReturnLinePreviewInput[];
  purchaseDue: number;
  supplierReimbursesLandedCost?: boolean;
}): PurchaseReturnUiPreview {
  let invoiceCreditPaisa = 0;
  let landedExtraPaisa = 0;

  for (const line of input.lines) {
    const orig = Math.max(0, Number(line.originalQty) || 0);
    const ret = Math.max(0, Math.min(orig, Number(line.returnQty) || 0));
    if (orig <= 0 || ret <= 0) continue;
    invoiceCreditPaisa += Math.round((toPaisa(line.netInvoiceLineTotal) * ret) / orig);
    landedExtraPaisa += Math.round((toPaisa(line.allocatedExtraCost ?? 0) * ret) / orig);
  }

  const totalInventoryPaisa = invoiceCreditPaisa + landedExtraPaisa;
  const effectiveSupplierCreditPaisa = input.supplierReimbursesLandedCost
    ? totalInventoryPaisa
    : invoiceCreditPaisa;
  const cashBankLandedReversalPaisa = input.supplierReimbursesLandedCost ? 0 : landedExtraPaisa;

  const duePaisa = toPaisa(input.purchaseDue);
  const dueReductionPaisa = Math.min(effectiveSupplierCreditPaisa, duePaisa);
  const excessPaisa = Math.max(0, effectiveSupplierCreditPaisa - dueReductionPaisa);

  return {
    supplierInvoiceCredit: fromPaisa(effectiveSupplierCreditPaisa),
    dueReduction: fromPaisa(dueReductionPaisa),
    excessSupplierSettlement: fromPaisa(excessPaisa),
    proratedLandedCostReversal: fromPaisa(cashBankLandedReversalPaisa),
    totalReturnInventoryValue: fromPaisa(totalInventoryPaisa),
  };
}

export type PurchaseGuardCode =
  | 'SOLD_LOT'
  | 'ACTIVE_RETURN'
  | 'CLEARED_CHEQUE'
  | 'QTY_BELOW_CONSUMED'
  | 'LOCK_DATE'
  | 'VERSION_CONFLICT'
  | 'SESSION_REQUIRED'
  | 'GENERIC';

export type PurchaseGuardDescription = {
  code: PurchaseGuardCode;
  badgeEn: string;
  badgeBn: string;
  en: string;
  bn: string;
};

/** Translates backend 409 / 403 purchase guardrail errors into bilingual UI notices (Rules P07, P08, P13, P14). */
export function describePurchaseGuardError(rawMessage: string): PurchaseGuardDescription {
  const msg = String(rawMessage || '');
  if (/already sold|sold lot|qty_micro < received|stock.*sold/i.test(msg)) {
    return {
      code: 'SOLD_LOT',
      badgeEn: 'Stock Already Sold',
      badgeBn: 'পণ্য বিক্রি হয়ে গেছে',
      en: 'Cannot delete this purchase because stock from its lot has already been sold. Return or void the sale first.',
      bn: 'এই ক্রয়ের লট থেকে পণ্য ইতিমধ্যে বিক্রি হয়েছে, তাই এটি মুছে ফেলা যাবে না। আগে বিক্রিটি ফেরত বা বাতিল করুন।',
    };
  }
  if (/active.*return|purchase return/i.test(msg)) {
    return {
      code: 'ACTIVE_RETURN',
      badgeEn: 'Active Purchase Return',
      badgeBn: 'সক্রিয় ক্রয় ফেরত আছে',
      en: 'Cannot delete this purchase while an active purchase return is linked. Delete the purchase return first.',
      bn: 'এই ক্রয়ের সাথে সক্রিয় ক্রয় ফেরত যুক্ত আছে। আগে ক্রয় ফেরতটি বাতিল করুন।',
    };
  }
  if (/cleared.*cheque|cheque.*cleared/i.test(msg)) {
    return {
      code: 'CLEARED_CHEQUE',
      badgeEn: 'Cleared Supplier Cheque',
      badgeBn: 'চেক ক্লিয়ার হয়ে গেছে',
      en: 'Cannot delete this purchase because a linked supplier cheque is already CLEARED. Reverse the cheque first.',
      bn: 'এই ক্রয়ের সাথে যুক্ত সরবরাহকারীর চেক ইতিমধ্যে ক্লিয়ার হয়েছে। আগে চেকটি রিভার্স করুন।',
    };
  }
  if (/QTY_BELOW_CONSUMED|below sold|sold \+ returned/i.test(msg)) {
    return {
      code: 'QTY_BELOW_CONSUMED',
      badgeEn: 'Quantity Floor Reached',
      badgeBn: 'ন্যূনতম পরিমাণের সীমা',
      en: 'Cannot reduce purchase quantity below units already sold or returned.',
      bn: 'ইতিমধ্যে বিক্রি বা ফেরত দেওয়া পরিমাণের চেয়ে ক্রয়ের পরিমাণ কমানো যাবে না।',
    };
  }
  if (/lock.?date|accounting.*lock/i.test(msg)) {
    return {
      code: 'LOCK_DATE',
      badgeEn: 'Locked Accounting Period',
      badgeBn: 'হিসাব লক তারিখ',
      en: 'This purchase falls on or before the accounting Lock Date. Only the Owner can override with an audit reason.',
      bn: 'এই ক্রয়ের তারিখ অ্যাকাউন্টিং লক তারিখের মধ্যে পড়েছে। শুধুমাত্র মালিক অডিট কারণসহ পরিবর্তন করতে পারবেন।',
    };
  }
  if (/VERSION_CONFLICT|stale version|expectedVersion/i.test(msg)) {
    return {
      code: 'VERSION_CONFLICT',
      badgeEn: 'Updated Elsewhere',
      badgeBn: 'অন্য কোথাও পরিবর্তিত',
      en: 'This purchase was modified by another session. Reload the bill and apply your changes again.',
      bn: 'এই ক্রয় বিলটি অন্য সেশনে পরিবর্তিত হয়েছে। বিলটি রিফ্রেশ করে আবার চেষ্টা করুন।',
    };
  }
  if (/session-required|cash session/i.test(msg)) {
    return {
      code: 'SESSION_REQUIRED',
      badgeEn: 'Cash Session Closed',
      badgeBn: 'ক্যাশ সেশন বন্ধ',
      en: "Open today's Cash Session before posting a Cash purchase, edit delta, or refund.",
      bn: 'নগদ ক্রয়, সংশোধন বা ফেরতের আগে আজকের ক্যাশ সেশন চালু করুন।',
    };
  }
  return {
    code: 'GENERIC',
    badgeEn: 'Action Blocked',
    badgeBn: 'কার্যক্রম অনুমোদিত নয়',
    en: msg || 'Could not complete this purchase action.',
    bn: msg || 'এই ক্রয় কার্যক্রমটি সম্পন্ন করা যায়নি।',
  };
}

export interface PurchaseCostSessionLike {
  readonly isStaff?: boolean;
  readonly role?: string;
  readonly permissions?: Record<string, unknown> | readonly string[] | null;
}

/** Rule P14: Hide purchase cost, landed cost, and margin for Staff lacking cost permission. */
export function canViewPurchaseCost(session: PurchaseCostSessionLike | null | undefined): boolean {
  if (!session || session.isStaff !== true) return true;
  if (session.role === 'Administrator' || session.role === 'Owner') return true;
  const perms = session.permissions;
  if (!perms) return false;
  if (Array.isArray(perms)) {
    return perms.some((p) => {
      const s = String(p).toLowerCase();
      return s === '*' || s === 'all' || s.includes('cost') || s.includes('profit');
    });
  }
  if (typeof perms !== 'object') return false;
  const map = perms as Record<string, unknown>;
  if (map.all === true || map.viewCost === true) return true;
  const purchasesPerm = map.purchases as Record<string, unknown> | undefined;
  const productsPerm = map.products as Record<string, unknown> | undefined;
  const reportsPerm = map.reports as Record<string, unknown> | undefined;
  return Boolean(
    purchasesPerm?.viewCost === true ||
      productsPerm?.viewCost === true ||
      reportsPerm?.viewCost === true,
  );
}

const formatMoneyText = (amount: number): string => {
  const n = Number.isFinite(amount) ? amount : 0;
  return `৳${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
};

/** Rule P16: Branded popup-free A4 / 80mm / 58mm Purchase Bill print payload builder. */
export function buildPurchaseBillReceiptProps(input: {
  ref: string;
  date: string;
  supplier: string;
  supplierPhone?: string;
  memoNo?: string;
  notes?: string;
  items: string;
  subtotal?: number;
  discount?: number;
  rounding?: number;
  total: number;
  paid: number;
  payments?: readonly PaymentSplit[];
  extraCosts?: readonly PurchaseExtraCostItem[];
  lines?: readonly {
    name: string;
    qty: string;
    unitCost: number;
    landedUnitCost?: number;
    total: number;
  }[];
  currentSupplierPayable?: number;
  showMultiRoleBalance?: boolean;
  multiRoleBalances?: readonly MultiRoleBalanceEntry[];
  language?: UiLanguage;
}): ReceiptPreviewProps {
  const subtotal = input.subtotal ?? input.total + (input.discount ?? 0) - (input.rounding ?? 0);
  const discount = input.discount ?? 0;
  const rounding = input.rounding ?? 0;
  const due = Math.max(0, Math.round((input.total - input.paid) * 100) / 100);

  const receiptLines: ReceiptLine[] =
    input.lines && input.lines.length > 0
      ? input.lines.map((l) => ({
          name:
            l.landedUnitCost && Math.abs(l.landedUnitCost - l.unitCost) > 0.001
              ? `${l.name} (Landed ${formatMoneyText(l.landedUnitCost)})`
              : l.name,
          qty: l.qty,
          price: l.unitCost,
          total: l.total,
        }))
      : [
          {
            name: input.items || 'Purchase items',
            qty: '1',
            price: subtotal,
            total: subtotal,
          },
        ];

  const receiptPayments: ReceiptPayment[] = (input.payments ?? []).map((p) => ({
    id: p.id,
    method: p.method,
    account: p.account,
    amount: p.amount,
  }));

  const noteLines: string[] = [];
  if (input.memoNo) {
    noteLines.push(`Supplier Memo / মেমো: ${input.memoNo}`);
  }
  const extraCosts = (input.extraCosts ?? []).filter((e) => Number(e.amount) > 0);
  if (extraCosts.length > 0) {
    const extraTotal = extraCosts.reduce((s, e) => s + Number(e.amount), 0);
    noteLines.push(`Landed Extra Costs / অতিরিক্ত খরচ (Cash/Bank): ${formatMoneyText(extraTotal)}`);
    for (const ec of extraCosts) {
      const payeePart = ec.payeeName ? ` · ${ec.payeeName}` : '';
      noteLines.push(`  • ${ec.category} (${ec.method}${payeePart}): ${formatMoneyText(Number(ec.amount))}`);
    }
    noteLines.push(
      `Total Landed Inventory Value: ${formatMoneyText(input.total + extraTotal)} (Supplier Payable: ${formatMoneyText(input.total)})`,
    );
  }
  if (typeof input.currentSupplierPayable === 'number' && input.currentSupplierPayable > 0) {
    noteLines.push(
      `Current Supplier Payable / বর্তমান দেনা: ${formatMoneyText(input.currentSupplierPayable)}`,
    );
  }
  if (input.notes) {
    noteLines.push(`Note / নোট: ${input.notes}`);
  }
  noteLines.push(
    ...formatMultiRoleBalanceLines(input.multiRoleBalances, input.showMultiRoleBalance),
  );

  return {
    language: input.language ?? 'English + Bangla',
    documentTitle: { en: 'Purchase Bill', bn: 'ক্রয় বিল' },
    partyLabel: { en: 'Supplier', bn: 'সরবরাহকারী' },
    invoice: input.ref,
    customer: input.supplier,
    customerPhone: input.supplierPhone,
    dateTime: input.date,
    lines: receiptLines,
    subtotal,
    discount,
    rounding,
    total: input.total,
    paid: input.paid,
    due,
    method: receiptPayments[0]?.method ?? (input.paid > 0 ? 'Cash' : 'Due'),
    payments: receiptPayments.length > 0 ? receiptPayments : undefined,
    deliveryNoteLines: noteLines.length > 0 ? noteLines : undefined,
  };
}

/** Rule P16 & R03: Branded popup-free A4 / 80mm / 58mm Purchase Return Slip print payload builder. */
export function buildPurchaseReturnReceiptProps(input: {
  returnId: string;
  purchaseRef: string;
  date: string;
  supplier: string;
  items: string;
  amount: number;
  dueReduction?: number;
  excessRefund?: number;
  proratedLandedCostReversal?: number;
  currentSupplierPayable?: number;
  showMultiRoleBalance?: boolean;
  multiRoleBalances?: readonly MultiRoleBalanceEntry[];
  method: string;
  reason?: string;
  language?: UiLanguage;
}): ReceiptPreviewProps {
  const noteLines: string[] = [`Original Purchase / মূল ক্রয়: ${input.purchaseRef}`];
  if (typeof input.dueReduction === 'number' && input.dueReduction > 0) {
    noteLines.push(`Supplier Due Reduced / দেনা সমন্বয়: ${formatMoneyText(input.dueReduction)}`);
  }
  if (typeof input.excessRefund === 'number' && input.excessRefund > 0) {
    noteLines.push(`Excess Refund / ফেরত (${input.method}): ${formatMoneyText(input.excessRefund)}`);
  }
  if (typeof input.proratedLandedCostReversal === 'number' && input.proratedLandedCostReversal > 0) {
    noteLines.push(
      `Prorated Landed Cost Reversal (Cash/Bank): ${formatMoneyText(input.proratedLandedCostReversal)}`,
    );
  }
  if (typeof input.currentSupplierPayable === 'number' && input.currentSupplierPayable > 0) {
    noteLines.push(
      `Current Supplier Payable / বর্তমান দেনা: ${formatMoneyText(input.currentSupplierPayable)}`,
    );
  }
  if (input.reason) {
    noteLines.push(`Reason / কারণ: ${input.reason}`);
  }
  noteLines.push(
    ...formatMultiRoleBalanceLines(input.multiRoleBalances, input.showMultiRoleBalance),
  );

  return {
    language: input.language ?? 'English + Bangla',
    documentTitle: { en: 'Purchase Return Slip', bn: 'ক্রয় ফেরত স্লিপ' },
    partyLabel: { en: 'Supplier', bn: 'সরবরাহকারী' },
    hideDue: true,
    invoice: input.returnId,
    customer: input.supplier,
    dateTime: input.date,
    lines: [
      {
        name: input.items || `Returned items (${input.purchaseRef})`,
        qty: '1',
        price: input.amount,
        total: input.amount,
      },
    ],
    subtotal: input.amount,
    discount: 0,
    rounding: 0,
    total: input.amount,
    paid: input.excessRefund ?? 0,
    due: 0,
    method: input.method,
    deliveryNoteLines: noteLines,
  };
}
