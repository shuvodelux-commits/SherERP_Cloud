/**
 * SB-SALES-05 — Pure Frontend Sales, Delivery, Installments, Return Preview,
 * Branded Print Parity & Staff Cost-Privacy Rules.
 *
 * Keeps business rules pure and unit-testable in Node without DOM dependencies,
 * matching locked Rules S10, S17, S23, S26–S28, S30–S35 and SB-RECEIPT-02 (R01, R02, R07).
 */

import type { ReceiptPreviewProps } from '../components/brand/ReceiptPreview';
import type { SalesInvoice, SalesReturn } from '../types/erp';
import type { UiLanguage } from '../i18n/uiCopy';
import type { InstallmentPaymentPreviewEvent } from '../installments/collections';
import type { InstallmentLifecycleEvent } from '../installments/lifecycle';
import type { PreviewInstallmentAgreement } from '../data/installmentPreviewStore';
import {
  formatMultiRoleBalanceLines,
  formatReceiptTaka,
} from './transactionReceiptRules.ts';
import type { MultiRoleBalanceEntry } from './transactionReceiptRules.ts';

export type DeliveryCostMode = 'shop_owner' | 'customer_add' | 'customer_direct';

export interface SaleDeliveryInfo {
  readonly deliveryManPayeeId?: string;
  readonly deliveryManName?: string;
  readonly deliveryManPhone?: string;
  readonly deliveryCost?: number;
  readonly deliveryCostMode?: DeliveryCostMode;
  readonly deliveryExpenseId?: string;
  readonly courierName?: string;
  readonly bookingMemoNo?: string;
  readonly deliveryAddress?: string;
  readonly invoiceNote?: string;
  readonly version?: number;
}

export const SALES_FEATURE_DEFAULTS = Object.freeze({
  enableInstallments: false,
  enableLocalDelivery: false,
  enableCourierBookingMemo: false,
  enableDeliveryAddressNote: false,
} as const);

export function shouldShowPosInstallments(enableInstallments: boolean | undefined): boolean {
  return enableInstallments === true;
}

export function shouldShowInstallmentsTab(
  enableInstallments: boolean | undefined,
  agreements: ReadonlyArray<{ readonly status?: string; readonly outstandingPaisa?: number; readonly remainingPaisa?: number }>,
): boolean {
  if (enableInstallments === true) return true;
  return agreements.some((a) => {
    const remaining = Number(a.outstandingPaisa ?? a.remainingPaisa ?? 0);
    const status = String(a.status ?? '').toLowerCase();
    return remaining > 0 && status !== 'settled' && status !== 'voided' && status !== 'cancelled';
  });
}

export interface PosDeliveryTotalsInput {
  readonly basePayable: number;
  readonly deliveryCost: number;
  readonly deliveryCostMode: DeliveryCostMode;
}

export interface PosDeliveryTotalsResult {
  readonly invoiceTotal: number;
  readonly addedToInvoice: number;
  readonly shopCashExpense: number;
  readonly directMemoAmount: number;
}

export function computePosDeliveryTotals({
  basePayable,
  deliveryCost,
  deliveryCostMode,
}: PosDeliveryTotalsInput): PosDeliveryTotalsResult {
  const safeBase = Number.isFinite(basePayable) && basePayable > 0 ? basePayable : 0;
  const safeCost = Number.isFinite(deliveryCost) && deliveryCost > 0 ? Math.round(deliveryCost * 100) / 100 : 0;

  if (safeCost <= 0) {
    return { invoiceTotal: safeBase, addedToInvoice: 0, shopCashExpense: 0, directMemoAmount: 0 };
  }
  if (deliveryCostMode === 'customer_add') {
    return {
      invoiceTotal: Math.round((safeBase + safeCost) * 100) / 100,
      addedToInvoice: safeCost,
      shopCashExpense: 0,
      directMemoAmount: 0,
    };
  }
  if (deliveryCostMode === 'customer_direct') {
    return {
      invoiceTotal: safeBase,
      addedToInvoice: 0,
      shopCashExpense: 0,
      directMemoAmount: safeCost,
    };
  }
  return {
    invoiceTotal: safeBase,
    addedToInvoice: 0,
    shopCashExpense: safeCost,
    directMemoAmount: 0,
  };
}

export interface ReturnSettlementPreviewInput {
  readonly grossReturnAmount: number;
  readonly invoiceDue: number;
  readonly deliveryCost?: number;
  readonly deliveryCostMode?: DeliveryCostMode;
  readonly isFullReturn?: boolean;
  readonly skipDeliveryDeduction?: boolean;
}

export interface ReturnSettlementPreviewResult {
  readonly deliveryDeduction: number;
  readonly netReturnAmount: number;
  readonly dueReduced: number;
  readonly excessRefund: number;
}

export function computeReturnSettlementPreview({
  grossReturnAmount,
  invoiceDue,
  deliveryCost = 0,
  deliveryCostMode = 'shop_owner',
  isFullReturn = false,
  skipDeliveryDeduction = false,
}: ReturnSettlementPreviewInput): ReturnSettlementPreviewResult {
  const gross = Number.isFinite(grossReturnAmount) && grossReturnAmount > 0 ? Math.round(grossReturnAmount * 100) / 100 : 0;
  const due = Number.isFinite(invoiceDue) && invoiceDue > 0 ? Math.round(invoiceDue * 100) / 100 : 0;
  const cost = Number.isFinite(deliveryCost) && deliveryCost > 0 ? Math.round(deliveryCost * 100) / 100 : 0;

  const canDeductDelivery =
    isFullReturn &&
    !skipDeliveryDeduction &&
    cost > 0 &&
    deliveryCostMode !== 'customer_direct';
  const deliveryDeduction = canDeductDelivery ? Math.min(gross, cost) : 0;
  const netReturnAmount = Math.max(0, Math.round((gross - deliveryDeduction) * 100) / 100);
  const dueReduced = Math.min(due, netReturnAmount);
  const excessRefund = Math.max(0, Math.round((netReturnAmount - dueReduced) * 100) / 100);

  return {
    deliveryDeduction,
    netReturnAmount,
    dueReduced,
    excessRefund,
  };
}

export function deliveryCostModeLabel(mode: DeliveryCostMode | undefined, language: UiLanguage = 'English + Bangla'): string {
  const bn = language === 'Bangla';
  if (mode === 'customer_add') {
    return bn ? 'ক্রেতার বিলে যুক্ত' : 'Customer Collect — Added to Invoice';
  }
  if (mode === 'customer_direct') {
    return bn ? 'ক্রেতা সরাসরি দেবেন' : 'Customer Collect — Direct';
  }
  return bn ? 'দোকান বহন' : 'Shop Owner Paid';
}

export function buildDeliveryPrintNotes(
  delivery: SaleDeliveryInfo | undefined | null,
  language: UiLanguage = 'English + Bangla',
): string[] {
  if (!delivery) return [];
  const bn = language === 'Bangla';
  const lines: string[] = [];
  const manName = String(delivery.deliveryManName || '').trim();
  const manPhone = String(delivery.deliveryManPhone || '').trim();
  if (manName || manPhone) {
    const label = bn ? 'ডেলিভারি ম্যান' : 'Delivery Man';
    const value = [manName, manPhone ? `(${manPhone})` : ''].filter(Boolean).join(' ');
    lines.push(`${label}: ${value}`);
  }
  const cost = Number(delivery.deliveryCost || 0);
  if (Number.isFinite(cost) && cost > 0) {
    const label = bn ? 'ডেলিভারি খরচ' : 'Delivery Cost';
    const modeText = deliveryCostModeLabel(delivery.deliveryCostMode, language);
    lines.push(`${label}: ৳${cost} (${modeText})`);
  }
  const courier = String(delivery.courierName || '').trim();
  const memo = String(delivery.bookingMemoNo || '').trim();
  if (courier || memo) {
    const parts: string[] = [];
    if (courier) parts.push(`${bn ? 'কুরিয়ার' : 'Courier'}: ${courier}`);
    if (memo) parts.push(`${bn ? 'বুকিং মেমো' : 'Booking Memo'}: ${memo}`);
    lines.push(parts.join(' · '));
  }
  const addr = String(delivery.deliveryAddress || '').trim();
  if (addr) {
    lines.push(`${bn ? 'ডেলিভারি ঠিকানা' : 'Delivery Address'}: ${addr}`);
  }
  const note = String(delivery.invoiceNote || '').trim();
  if (note) {
    lines.push(`${bn ? 'নোট' : 'Note'}: ${note}`);
  }
  return lines;
}

export function matchesSalesDeliverySearch(
  invoice: {
    readonly invoice?: string;
    readonly party?: string;
    readonly phone?: string;
    readonly deliveryInfo?: SaleDeliveryInfo;
  },
  query: string,
): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  const fields = [
    invoice.invoice,
    invoice.party,
    invoice.phone,
    invoice.deliveryInfo?.deliveryManName,
    invoice.deliveryInfo?.deliveryManPhone,
    invoice.deliveryInfo?.courierName,
    invoice.deliveryInfo?.bookingMemoNo,
    invoice.deliveryInfo?.deliveryAddress,
    invoice.deliveryInfo?.invoiceNote,
  ];
  return fields.some((v) => typeof v === 'string' && v.toLowerCase().includes(q));
}

export interface SalesReturnReceiptBalanceOptions {
  readonly customerPhone?: string;
  readonly dueReduced?: number;
  readonly excessRefund?: number;
  readonly deliveryDeduction?: number;
  /** Customer's remaining receivable due AFTER this return (Rule R02.2 reminder). */
  readonly customerDue?: number;
  /** Customer's advance credit balance AFTER this return (when due is 0). */
  readonly customerCredit?: number;
  readonly showMultiRoleBalance?: boolean;
  readonly multiRoleBalances?: readonly MultiRoleBalanceEntry[];
}

export function buildSalesReturnReceiptProps(
  item: SalesReturn,
  language: UiLanguage = 'English + Bangla',
  options?: SalesReturnReceiptBalanceOptions,
): ReceiptPreviewProps {
  const rawItems = String(item.items || 'Returned items')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const lines = rawItems.length > 0
    ? rawItems.map((entry, idx) => ({
        name: entry,
        qty: '1',
        price: idx === 0 ? item.amount : 0,
        total: idx === 0 ? item.amount : 0,
      }))
    : [{ name: 'Returned items', qty: '1', price: item.amount, total: item.amount }];

  const method = item.refundMethod || (item.settlement === 'Customer credit' ? 'Store Credit' : item.settlement === 'Adjust due' ? 'Due Adjustment' : 'Cash');
  const noteParts: string[] = [];
  if (item.invoices.length) {
    noteParts.push(`Original Invoice / মূল চালান: ${item.invoices.join(', ')}`);
  }
  noteParts.push(`Settlement / নিষ্পত্তি: ${item.settlement}`);
  if (item.refundAccount) {
    noteParts.push(`Account / হিসাব: ${item.refundAccount}`);
  }
  if (typeof options?.dueReduced === 'number' && options.dueReduced > 0) {
    noteParts.push(`Due Reduced / দেনা সমন্বয়: ${formatReceiptTaka(options.dueReduced)}`);
  }
  if (typeof options?.excessRefund === 'number' && options.excessRefund > 0) {
    noteParts.push(`Excess Refund / ফেরত (${method}): ${formatReceiptTaka(options.excessRefund)}`);
  }
  if (typeof options?.deliveryDeduction === 'number' && options.deliveryDeduction > 0) {
    noteParts.push(
      `Delivery Deduction / ডেলিভারি কর্তন: ${formatReceiptTaka(options.deliveryDeduction)}`,
    );
  }
  if (typeof options?.customerDue === 'number' && options.customerDue > 0) {
    noteParts.push(
      `Current Customer Due / বর্তমান বাকি: ${formatReceiptTaka(options.customerDue)}`,
    );
  } else if (typeof options?.customerCredit === 'number' && options.customerCredit > 0) {
    noteParts.push(
      `Current Customer Credit / বর্তমান অগ্রিম জমা: ${formatReceiptTaka(options.customerCredit)}`,
    );
  }
  noteParts.push(
    ...formatMultiRoleBalanceLines(options?.multiRoleBalances, options?.showMultiRoleBalance),
  );

  return {
    language,
    documentTitle: { en: 'Sales Return Slip', bn: 'পণ্য ফেরত রসিদ' },
    partyLabel: { en: 'Customer', bn: 'ক্রেতা' },
    hideDue: true,
    invoice: item.id,
    customer: item.customer || undefined,
    customerPhone: options?.customerPhone || undefined,
    lines,
    subtotal: item.amount,
    discount: 0,
    rounding: 0,
    total: item.amount,
    paid: item.amount,
    due: 0,
    method,
    payments: [{ method, account: item.refundAccount, amount: item.amount }],
    dateTime: item.date,
    deliveryNoteLines: noteParts,
  };
}

export function buildInstallmentReceiptProps(
  agreement: Pick<
    PreviewInstallmentAgreement,
    'id' | 'invoiceReference' | 'customerName' | 'totalPaisa' | 'downPaymentPaisa' | 'schedule'
  > & { readonly customerPhone?: string },
  receipts: ReadonlyArray<
    Pick<InstallmentPaymentPreviewEvent, 'id' | 'date' | 'amountPaisa'> & {
      readonly method?: string;
      readonly splits?: ReadonlyArray<{ readonly method?: string }>;
    }
  > = [],
  events: ReadonlyArray<Pick<InstallmentLifecycleEvent, 'type' | 'effectiveDate' | 'reason'> & { readonly sourceReceiptId?: string }> = [],
  language: UiLanguage = 'English + Bangla',
): ReceiptPreviewProps {
  const reversedIds = new Set(
    events
      .filter((e) => e.type === 'receipt-reversal' && e.sourceReceiptId)
      .map((e) => e.sourceReceiptId as string),
  );
  const activeReceipts = receipts.filter((r) => !reversedIds.has(r.id));
  const collectedPaisa = activeReceipts.reduce((sum, r) => sum + Number(r.amountPaisa || 0), 0);
  const totalTk = Math.round(agreement.totalPaisa) / 100;
  const downTk = Math.round(agreement.downPaymentPaisa) / 100;
  const paidTk = Math.round(agreement.downPaymentPaisa + collectedPaisa) / 100;
  const dueTk = Math.max(0, Math.round((totalTk - paidTk) * 100) / 100);

  const lines = agreement.schedule.map((row, idx) => ({
    name: `Installment #${idx + 1} (Due ${row.dueDate})`,
    nameBn: `কিস্তি #${idx + 1} (তারিখ ${row.dueDate})`,
    qty: '1',
    price: Math.round(row.amountPaisa) / 100,
    total: Math.round(row.amountPaisa) / 100,
  }));

  const payments = [
    ...(downTk > 0 ? [{ method: 'Down Payment', amount: downTk }] : []),
    ...activeReceipts.map((r, i) => ({
      id: r.id,
      method: r.method || r.splits?.[0]?.method || 'Cash',
      account: `Receipt #${i + 1} · ${r.date}`,
      amount: Math.round(r.amountPaisa) / 100,
    })),
  ];

  const noteLines = [
    `Agreement ID: ${agreement.id}`,
    `Schedule: ${agreement.schedule.length} installments · Down payment ${formatReceiptTaka(downTk)}`,
    ...(events.length > 0 ? [`Lifecycle events: ${events.length}`] : []),
  ];

  return {
    language,
    documentTitle: { en: 'Installment Agreement', bn: 'কিস্তি চুক্তিপত্র' },
    partyLabel: { en: 'Customer', bn: 'ক্রেতা' },
    invoice: agreement.invoiceReference,
    customer: agreement.customerName,
    customerPhone: agreement.customerPhone || undefined,
    lines,
    subtotal: totalTk,
    discount: 0,
    rounding: 0,
    total: totalTk,
    paid: paidTk,
    due: dueTk,
    method: 'Installment',
    payments,
    deliveryNoteLines: noteLines,
  };
}

export interface StaffCostPrivacySessionLike {
  readonly isStaff?: boolean;
  readonly role?: string;
  readonly permissions?: Record<string, unknown> | readonly string[] | null;
}

export function canViewCostAndProfit(session: StaffCostPrivacySessionLike | null | undefined): boolean {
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
  const permMap = perms as Record<string, unknown>;
  if (permMap.all === true) return true;
  const salesPerm = permMap.sales as Record<string, unknown> | undefined;
  const prodPerm = permMap.products as Record<string, unknown> | undefined;
  const reportsPerm = permMap.reports as Record<string, unknown> | undefined;
  return Boolean(
    salesPerm?.viewCost === true ||
    prodPerm?.viewCost === true ||
    reportsPerm?.viewCost === true ||
    permMap.viewCost === true,
  );
}

export function isInvoiceFullReturn(
  invoice: SalesInvoice,
  qtyByLineId: Record<string, string>,
): boolean {
  if (!invoice.lines.length) return false;
  return invoice.lines.every((line) => {
    const returnable = line.returnableQuantity ?? (parseFloat(line.quantity) || 0);
    if (returnable <= 0) return true;
    const entering = parseFloat(qtyByLineId[line.id] ?? '') || 0;
    return entering >= returnable - 1e-6;
  });
}
