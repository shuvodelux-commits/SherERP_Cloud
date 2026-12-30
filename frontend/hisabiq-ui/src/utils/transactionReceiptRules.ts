/**
 * SB-RECEIPT-02 — Unified Branded A4 / 80mm / 58mm Transaction Receipt Builders,
 * Universal Party Receivable / Balance Reminders & Opt-In ADR-007 Multi-Role Summary.
 *
 * Pure, erasable TypeScript with zero DOM dependencies so every receipt rule is
 * unit-testable directly in Node and shared across POS, Sales, Purchases, Parties,
 * Finance, and Expenses via the single popup-free `printReceipt(...)` pipeline.
 *
 * Locked Rules: R01–R08 (`docs/super-board/findings/collect-2026-12-30-receipts-and-party-photos.md`).
 */
import type {
  ReceiptLine,
  ReceiptPayment,
  ReceiptPreviewProps,
} from '../components/brand/ReceiptPreview';
import type { UiLanguage } from '../i18n/uiCopy';
import type { PaymentSplit } from '../types/erp';

export const SHOW_MULTI_ROLE_BALANCE_SETTING_KEY = 'Show Multi-Role Balance On Receipts' as const;

export type ReceiptPartyRole =
  | 'Customer'
  | 'Supplier'
  | 'Vendor'
  | 'Borrower'
  | 'Lender'
  | 'Payee'
  | 'Owner';

export interface MultiRoleBalanceEntry {
  readonly role: ReceiptPartyRole;
  /** Independent gross receivable (they owe us) for this role. Never auto-netted. */
  readonly receivable?: number;
  /** Independent gross payable (we owe them) for this role. Never auto-netted. */
  readonly payable?: number;
}

export interface MultiRoleReceiptOption {
  readonly showMultiRoleBalance?: boolean;
  readonly multiRoleBalances?: readonly MultiRoleBalanceEntry[];
}

const ROLE_RECEIVABLE_LABELS: Readonly<Record<ReceiptPartyRole, string>> = Object.freeze({
  Customer: 'Customer Receivable / ক্রেতার বাকি',
  Borrower: 'Borrower Receivable / ঋণগ্রহীতার পাওনা',
  Supplier: 'Supplier Advance / সরবরাহকারীর কাছে পাওনা',
  Vendor: 'Vendor Receivable (Given) / ভেন্ডরের কাছে পাওনা',
  Lender: 'Lender Advance / ঋণদাতার কাছে পাওনা',
  Payee: 'Payee Advance / প্রাপকের কাছে অগ্রিম',
  Owner: 'Owner Advance / মালিকের উত্তোলন জের',
});

const ROLE_PAYABLE_LABELS: Readonly<Record<ReceiptPartyRole, string>> = Object.freeze({
  Customer: 'Customer Advance Credit / ক্রেতার অগ্রিম জমা',
  Supplier: 'Supplier Payable / সরবরাহকারীর দেনা',
  Lender: 'Lender Payable / ঋণদাতার দেনা',
  Vendor: 'Vendor Payable (Taken) / ভেন্ডরের দেনা',
  Borrower: 'Borrower Credit / ঋণগ্রহীতার জমা',
  Payee: 'Payee Payable / প্রাপকের পাওনা',
  Owner: 'Owner Capital / মালিকের মূলধন',
});

const safePositive = (value: number | undefined): number => {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0.004) return 0;
  return Math.round((value + Number.EPSILON) * 100) / 100;
};

/** Consistent Taka currency formatter with thousands separators (e.g. `৳5,440.00`). */
export function formatReceiptTaka(amount: number): string {
  const n = Number.isFinite(amount) ? Math.round((amount + Number.EPSILON) * 100) / 100 : 0;
  return `৳${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/**
 * Rule R07 (ADR-007 Compliant): Formats an opt-in Multi-Role Balance Summary block.
 * - Strictly default-OFF (`enabled !== true` returns `[]`).
 * - Lists each active role's independent gross balance on its own line.
 * - Prints separate gross `Total Receivable` and `Total Payable` subtotals.
 * - NEVER auto-nets across roles into a single merged due.
 */
export function formatMultiRoleBalanceLines(
  entries: readonly MultiRoleBalanceEntry[] | undefined,
  enabled?: boolean,
): string[] {
  if (enabled !== true || !entries || entries.length === 0) return [];

  const detailLines: string[] = [];
  let totalReceivable = 0;
  let totalPayable = 0;

  for (const entry of entries) {
    const rec = safePositive(entry.receivable);
    const pay = safePositive(entry.payable);
    if (rec > 0) {
      totalReceivable = Math.round((totalReceivable + rec) * 100) / 100;
      detailLines.push(`  • ${ROLE_RECEIVABLE_LABELS[entry.role]}: ${formatReceiptTaka(rec)}`);
    }
    if (pay > 0) {
      totalPayable = Math.round((totalPayable + pay) * 100) / 100;
      detailLines.push(`  • ${ROLE_PAYABLE_LABELS[entry.role]}: ${formatReceiptTaka(pay)}`);
    }
  }

  if (detailLines.length === 0) return [];
  if (entries.length < 2 && detailLines.length < 2) return [];

  const out = ['All Role Balances / সকল ভূমিকার হিসাব:', ...detailLines];
  if (totalReceivable > 0) {
    out.push(`Total Receivable / মোট পাওনা: ${formatReceiptTaka(totalReceivable)}`);
  }
  if (totalPayable > 0) {
    out.push(`Total Payable / মোট দেনা: ${formatReceiptTaka(totalPayable)}`);
  }
  return out;
}

export interface CustomerDueReminderOptions extends MultiRoleReceiptOption {
  readonly isWalkIn?: boolean;
  /** Customer's unpaid receivable BEFORE this invoice. */
  readonly previousDue?: number;
  /** Customer's authoritative total receivable AFTER this invoice (defaults to `previousDue + props.due`). */
  readonly currentCustomerDue?: number;
  /** Customer's advance credit balance AFTER this invoice (when due is 0). */
  readonly customerCredit?: number;
}

/**
 * Rule R01 & R02.1: Appends Customer Receivable Reminder lines to any POS Sale Invoice
 * for a named customer (never on anonymous walk-in cash sales).
 */
export function appendCustomerDueReminderToReceipt(
  props: ReceiptPreviewProps,
  options: CustomerDueReminderOptions = {},
): ReceiptPreviewProps {
  const customerName = String(props.customer || '').trim();
  const isWalkIn =
    options.isWalkIn === true ||
    !customerName ||
    /^walk[-\s]?in$/i.test(customerName) ||
    customerName === 'নগদ ক্রেতা';
  if (isWalkIn) return props;

  const previousDue = safePositive(options.previousDue);
  const invoiceDue = safePositive(props.due);
  const totalReceivable =
    options.currentCustomerDue !== undefined
      ? safePositive(options.currentCustomerDue)
      : Math.round((previousDue + invoiceDue) * 100) / 100;
  const customerCredit = safePositive(options.customerCredit);

  const reminderLines: string[] = [];
  if (previousDue > 0) {
    reminderLines.push(`Previous Due / পূর্বের বাকি: ${formatReceiptTaka(previousDue)}`);
  }
  if (totalReceivable > 0 && (previousDue > 0 || invoiceDue !== totalReceivable)) {
    reminderLines.push(
      `Total Customer Receivable / মোট বাকি: ${formatReceiptTaka(totalReceivable)}`,
    );
  } else if (totalReceivable <= 0 && customerCredit > 0) {
    reminderLines.push(
      `Current Customer Credit / বর্তমান অগ্রিম জমা: ${formatReceiptTaka(customerCredit)}`,
    );
  }

  const multiRoleLines = formatMultiRoleBalanceLines(
    options.multiRoleBalances,
    options.showMultiRoleBalance,
  );
  const combined = [...(props.deliveryNoteLines ?? []), ...reminderLines, ...multiRoleLines];
  return {
    ...props,
    partyLabel: props.partyLabel ?? { en: 'Customer', bn: 'ক্রেতা' },
    deliveryNoteLines: combined.length > 0 ? combined : undefined,
  };
}

export interface PartyPaymentReceiptInput extends MultiRoleReceiptOption {
  readonly role: 'Customer' | 'Supplier';
  /** `'advance'` for standalone advance or overpayment advance receipts; defaults to `'payment'`. */
  readonly kind?: 'payment' | 'advance';
  readonly receiptId: string;
  readonly date: string;
  readonly partyName: string;
  readonly partyPhone?: string;
  readonly amount: number;
  readonly discount?: number;
  readonly previousDue?: number;
  readonly previousCredit?: number;
  readonly appliedToDue?: number;
  readonly advanceAdded?: number;
  readonly remainingDue?: number;
  readonly remainingCredit?: number;
  readonly method: string;
  readonly account?: string;
  readonly payments?: readonly PaymentSplit[];
  readonly reference?: string;
  readonly note?: string;
  readonly language?: UiLanguage;
}

/**
 * Rules R02.3, R02.4 & R03: Branded popup-free A4 / 80mm / 58mm receipt builder for:
 * - Customer Payment Received (`Payment Receipt / টাকা জমার রসিদ`)
 * - Customer Advance Payment Received (`Customer Advance Receipt / ক্রেতার অগ্রিম জমার রসিদ`)
 * - Supplier Payment Paid (`Supplier Payment Voucher / সরবরাহকারী পরিশোধ রসিদ`)
 * - Supplier Advance Paid (`Supplier Advance Voucher / সরবরাহকারী অগ্রিম প্রদান`)
 */
export function buildPartyPaymentReceiptProps(
  input: PartyPaymentReceiptInput,
): ReceiptPreviewProps {
  const isCustomer = input.role === 'Customer';
  const amount = safePositive(input.amount);
  const discount = safePositive(input.discount);
  const previousDue = safePositive(input.previousDue);
  const previousCredit = safePositive(input.previousCredit);
  const appliedToDue = safePositive(input.appliedToDue);
  const advanceAdded = safePositive(input.advanceAdded);
  const remainingDue = safePositive(input.remainingDue);
  const remainingCredit = safePositive(input.remainingCredit);

  const isAdvance =
    input.kind === 'advance' ||
    (input.kind === undefined && previousDue <= 0 && (advanceAdded > 0 || remainingCredit > 0));

  const documentTitle = isCustomer
    ? isAdvance
      ? { en: 'Customer Advance Receipt', bn: 'ক্রেতার অগ্রিম জমার রসিদ' }
      : { en: 'Payment Receipt', bn: 'টাকা জমার রসিদ' }
    : isAdvance
      ? { en: 'Supplier Advance Voucher', bn: 'সরবরাহকারী অগ্রিম প্রদান' }
      : { en: 'Supplier Payment Voucher', bn: 'সরবরাহকারী পরিশোধ রসিদ' };

  const partyLabel = isCustomer
    ? { en: 'Customer', bn: 'ক্রেতা' }
    : { en: 'Supplier', bn: 'সরবরাহকারী' };

  const lineDesc = isCustomer
    ? isAdvance
      ? 'Customer Advance Payment Received'
      : 'Customer Due Payment Received'
    : isAdvance
      ? 'Supplier Advance Payment'
      : 'Supplier Due Payment';
  const lineDescBn = isCustomer
    ? isAdvance
      ? 'ক্রেতার অগ্রিম জমা'
      : 'ক্রেতার বাকি পরিশোধ'
    : isAdvance
      ? 'সরবরাহকারীকে অগ্রিম প্রদান'
      : 'সরবরাহকারীর দেনা পরিশোধ';

  const lines: ReceiptLine[] = [
    {
      name: lineDesc,
      nameBn: lineDescBn,
      qty: '1',
      price: amount,
      total: amount,
    },
  ];

  const receiptPayments: ReceiptPayment[] =
    input.payments && input.payments.length > 0
      ? input.payments.map((p) => ({
          id: p.id,
          method: p.method,
          account: p.account,
          amount: safePositive(p.amount),
        }))
      : [{ method: input.method || 'Cash', account: input.account, amount }];

  const noteLines: string[] = [];
  if (input.reference?.trim()) {
    noteLines.push(`Reference / রেফারেন্স: ${input.reference.trim()}`);
  }

  if (isCustomer) {
    if (isAdvance) {
      if (previousDue > 0) {
        noteLines.push(`Previous Due / পূর্বের বাকি: ${formatReceiptTaka(previousDue)}`);
      } else if (previousCredit > 0) {
        noteLines.push(
          `Previous Customer Credit / পূর্বের অগ্রিম জমা: ${formatReceiptTaka(previousCredit)}`,
        );
      }
      if (appliedToDue > 0) {
        noteLines.push(`Applied to Due / বাকি সমন্বয়: ${formatReceiptTaka(appliedToDue)}`);
      }
      noteLines.push(
        `Advance Received / অগ্রিম জমা: ${formatReceiptTaka(advanceAdded > 0 ? advanceAdded : amount)}`,
      );
      if (remainingCredit > 0) {
        noteLines.push(
          `Current Customer Credit / বর্তমান অগ্রিম জমা: ${formatReceiptTaka(remainingCredit)}`,
        );
      } else if (remainingDue > 0) {
        noteLines.push(
          `Remaining Customer Due / বর্তমান বাকি: ${formatReceiptTaka(remainingDue)}`,
        );
      }
    } else {
      if (previousDue > 0) {
        noteLines.push(`Previous Due / পূর্বের বাকি: ${formatReceiptTaka(previousDue)}`);
      }
      noteLines.push(`Amount Received / জমা: ${formatReceiptTaka(amount)}`);
      if (discount > 0) {
        noteLines.push(`Settlement Discount / ছাড়: ${formatReceiptTaka(discount)}`);
      }
      if (remainingDue > 0) {
        noteLines.push(
          `Remaining Customer Due / বর্তমান বাকি: ${formatReceiptTaka(remainingDue)}`,
        );
      } else if (remainingCredit > 0) {
        noteLines.push(
          `Current Customer Credit / বর্তমান অগ্রিম জমা: ${formatReceiptTaka(remainingCredit)}`,
        );
      } else {
        noteLines.push('Balance Status / হিসাব অবস্থা: Settled / পরিশোধিত (৳0.00)');
      }
    }
  } else {
    if (isAdvance) {
      if (previousDue > 0) {
        noteLines.push(`Previous Payable / পূর্বের দেনা: ${formatReceiptTaka(previousDue)}`);
      } else if (previousCredit > 0) {
        noteLines.push(
          `Previous Supplier Advance / পূর্বের অগ্রিম পাওনা: ${formatReceiptTaka(previousCredit)}`,
        );
      }
      noteLines.push(
        `Advance Paid / অগ্রিম প্রদান: ${formatReceiptTaka(advanceAdded > 0 ? advanceAdded : amount)}`,
      );
      if (remainingCredit > 0) {
        noteLines.push(
          `Current Supplier Advance / বর্তমান অগ্রিম পাওনা: ${formatReceiptTaka(remainingCredit)}`,
        );
      } else if (remainingDue > 0) {
        noteLines.push(
          `Current Supplier Payable / বর্তমান দেনা: ${formatReceiptTaka(remainingDue)}`,
        );
      }
    } else {
      if (previousDue > 0) {
        noteLines.push(`Previous Payable / পূর্বের দেনা: ${formatReceiptTaka(previousDue)}`);
      }
      noteLines.push(`Amount Paid / পরিশোধ: ${formatReceiptTaka(amount)}`);
      if (discount > 0) {
        noteLines.push(`Discount Received / প্রাপ্ত ছাড়: ${formatReceiptTaka(discount)}`);
      }
      if (remainingDue > 0) {
        noteLines.push(
          `Current Supplier Payable / বর্তমান দেনা: ${formatReceiptTaka(remainingDue)}`,
        );
      } else if (remainingCredit > 0) {
        noteLines.push(
          `Current Supplier Advance / বর্তমান অগ্রিম পাওনা: ${formatReceiptTaka(remainingCredit)}`,
        );
      } else {
        noteLines.push('Balance Status / হিসাব অবস্থা: Settled / পরিশোধিত (৳0.00)');
      }
    }
  }

  if (input.note?.trim()) {
    noteLines.push(`Note / নোট: ${input.note.trim()}`);
  }
  noteLines.push(
    ...formatMultiRoleBalanceLines(input.multiRoleBalances, input.showMultiRoleBalance),
  );

  return {
    language: input.language ?? 'English + Bangla',
    documentTitle,
    partyLabel,
    hideDue: true,
    invoice: input.receiptId,
    customer: input.partyName,
    customerPhone: input.partyPhone,
    dateTime: input.date,
    lines,
    subtotal: amount,
    discount: 0,
    rounding: 0,
    total: amount,
    paid: amount,
    due: 0,
    method: receiptPayments[0]?.method ?? input.method ?? 'Cash',
    payments: receiptPayments,
    deliveryNoteLines: noteLines,
  };
}

export interface PartyCreditRefundReceiptInput extends MultiRoleReceiptOption {
  readonly role: 'Customer' | 'Supplier';
  readonly receiptId: string;
  readonly date: string;
  readonly partyName: string;
  readonly partyPhone?: string;
  readonly amount: number;
  readonly previousCredit?: number;
  readonly remainingCredit?: number;
  /** Optional current due/payable reminder if any exists alongside/after refund. */
  readonly currentDue?: number;
  readonly method: string;
  readonly account?: string;
  readonly reason?: string;
  readonly language?: UiLanguage;
}

/**
 * Rules R02.5 & R03: Branded popup-free A4 / 80mm / 58mm receipt builder for:
 * - Customer Credit Refund (`Customer Credit Refund Receipt / ক্রেতার অগ্রিম ফেরত রসিদ`)
 * - Supplier Advance Refund (`Supplier Advance Refund / সরবরাহকারী অগ্রিম ফেরত`)
 */
export function buildPartyCreditRefundReceiptProps(
  input: PartyCreditRefundReceiptInput,
): ReceiptPreviewProps {
  const isCustomer = input.role === 'Customer';
  const amount = safePositive(input.amount);
  const previousCredit = safePositive(input.previousCredit);
  const remainingCredit = safePositive(input.remainingCredit);
  const currentDue = safePositive(input.currentDue);

  const documentTitle = isCustomer
    ? { en: 'Customer Credit Refund Receipt', bn: 'ক্রেতার অগ্রিম ফেরত রসিদ' }
    : { en: 'Supplier Advance Refund', bn: 'সরবরাহকারী অগ্রিম ফেরত' };
  const partyLabel = isCustomer
    ? { en: 'Customer', bn: 'ক্রেতা' }
    : { en: 'Supplier', bn: 'সরবরাহকারী' };

  const noteLines: string[] = [];
  if (isCustomer) {
    if (previousCredit > 0) {
      noteLines.push(
        `Previous Customer Credit / পূর্বের অগ্রিম জমা: ${formatReceiptTaka(previousCredit)}`,
      );
    }
    noteLines.push(`Refunded Amount / ফেরত টাকা: ${formatReceiptTaka(amount)}`);
    if (remainingCredit > 0) {
      noteLines.push(
        `Remaining Customer Credit / অবশিষ্ট অগ্রিম জমা: ${formatReceiptTaka(remainingCredit)}`,
      );
    } else {
      noteLines.push('Credit Status / অগ্রিম অবস্থা: Settled / পরিশোধিত (৳0.00)');
    }
    if (currentDue > 0) {
      noteLines.push(`Current Customer Due / বর্তমান বাকি: ${formatReceiptTaka(currentDue)}`);
    }
  } else {
    if (previousCredit > 0) {
      noteLines.push(
        `Previous Supplier Advance / পূর্বের অগ্রিম পাওনা: ${formatReceiptTaka(previousCredit)}`,
      );
    }
    noteLines.push(`Refund Received / ফেরত প্রাপ্তি: ${formatReceiptTaka(amount)}`);
    if (remainingCredit > 0) {
      noteLines.push(
        `Remaining Supplier Advance / অবশিষ্ট অগ্রিম পাওনা: ${formatReceiptTaka(remainingCredit)}`,
      );
    } else {
      noteLines.push('Advance Status / অগ্রিম অবস্থা: Settled / পরিশোধিত (৳0.00)');
    }
    if (currentDue > 0) {
      noteLines.push(
        `Current Supplier Payable / বর্তমান দেনা: ${formatReceiptTaka(currentDue)}`,
      );
    }
  }

  if (input.reason?.trim()) {
    noteLines.push(`Reason / কারণ: ${input.reason.trim()}`);
  }
  noteLines.push(
    ...formatMultiRoleBalanceLines(input.multiRoleBalances, input.showMultiRoleBalance),
  );

  return {
    language: input.language ?? 'English + Bangla',
    documentTitle,
    partyLabel,
    hideDue: true,
    invoice: input.receiptId,
    customer: input.partyName,
    customerPhone: input.partyPhone,
    dateTime: input.date,
    lines: [
      {
        name: isCustomer ? 'Customer Credit Refund' : 'Supplier Advance Refund Received',
        nameBn: isCustomer ? 'ক্রেতার অগ্রিম ফেরত' : 'সরবরাহকারীর অগ্রিম ফেরত',
        qty: '1',
        price: amount,
        total: amount,
      },
    ],
    subtotal: amount,
    discount: 0,
    rounding: 0,
    total: amount,
    paid: amount,
    due: 0,
    method: input.method || 'Cash',
    payments: [{ method: input.method || 'Cash', account: input.account, amount }],
    deliveryNoteLines: noteLines,
  };
}

export type FinanceReceiptRole = 'Borrower' | 'Lender' | 'Owner';

export type FinanceReceiptTxType =
  | 'Borrower Debit'
  | 'Borrower Credit'
  | 'Opening Borrower Loan'
  | 'Lender Credit'
  | 'Lender Debit'
  | 'Opening Loan'
  | 'Owner Credit'
  | 'Owner Debit'
  | 'Opening Owner Capital';

export interface FinanceTransactionReceiptInput extends MultiRoleReceiptOption {
  readonly role: FinanceReceiptRole;
  readonly txType: FinanceReceiptTxType;
  readonly receiptId: string;
  readonly date: string;
  readonly partyName: string;
  readonly partyPhone?: string;
  readonly amount: number;
  /** Positive balance in the role's primary direction BEFORE this transaction. */
  readonly previousBalance?: number;
  /** Positive balance in the role's primary direction AFTER this transaction. */
  readonly currentBalance?: number;
  /** Optional opposite-direction balance (e.g. Owner Advance / Borrower Credit / Lender Advance). */
  readonly currentOppositeBalance?: number;
  readonly method: string;
  readonly account?: string;
  readonly reference?: string;
  readonly note?: string;
  readonly language?: UiLanguage;
}

/**
 * Rules R04, R05 & R06: Branded popup-free A4 / 80mm / 58mm receipt builder for
 * Borrower (`Loan Given` / `Repayment Received`), Lender (`Loan Received` / `Repaid`),
 * and Owner (`Capital Deposit` / `Owner Drawing`) transactions with live balance reminder.
 */
export function buildFinanceTransactionReceiptProps(
  input: FinanceTransactionReceiptInput,
): ReceiptPreviewProps {
  const amount = safePositive(input.amount);
  const previousBalance = safePositive(input.previousBalance);
  const currentBalance = safePositive(input.currentBalance);
  const oppositeBalance = safePositive(input.currentOppositeBalance);

  let documentTitle: { en: string; bn: string };
  let partyLabel: { en: string; bn: string };
  let txLabelEn: string;
  let txLabelBn: string;
  let prevLabel: string;
  let currLabel: string;
  let oppLabel: string;

  if (input.role === 'Borrower') {
    documentTitle = { en: 'Borrower Loan Receipt', bn: 'ঋণগ্রহীতা লেনদেন রসিদ' };
    partyLabel = { en: 'Borrower', bn: 'ঋণগ্রহীতা' };
    if (input.txType === 'Borrower Credit') {
      txLabelEn = 'Loan Repayment Received';
      txLabelBn = 'ঋণ ফেরত প্রাপ্তি';
    } else if (input.txType === 'Opening Borrower Loan') {
      txLabelEn = 'Opening Borrower Loan';
      txLabelBn = 'শুরুর ঋণ পাওনা';
    } else {
      txLabelEn = 'Loan Given';
      txLabelBn = 'ঋণ প্রদান';
    }
    prevLabel = 'Previous Receivable / পূর্বের পাওনা';
    currLabel = 'Current Borrower Receivable / বর্তমান পাওনা';
    oppLabel = 'Borrower Credit / ঋণগ্রহীতার জমা';
  } else if (input.role === 'Lender') {
    documentTitle = { en: 'Lender Loan Receipt', bn: 'ঋণদাতা লেনদেন রসিদ' };
    partyLabel = { en: 'Lender', bn: 'ঋণদাতা' };
    if (input.txType === 'Lender Debit') {
      txLabelEn = 'Loan Repaid';
      txLabelBn = 'ঋণ পরিশোধ';
    } else if (input.txType === 'Opening Loan') {
      txLabelEn = 'Opening Lender Loan';
      txLabelBn = 'শুরুর ঋণ দেনা';
    } else {
      txLabelEn = 'Loan Received';
      txLabelBn = 'ঋণ গ্রহণ';
    }
    prevLabel = 'Previous Payable / পূর্বের দেনা';
    currLabel = 'Current Lender Payable / বর্তমান দেনা';
    oppLabel = 'Lender Advance / ঋণদাতার কাছে পাওনা';
  } else {
    const isDrawing = input.txType === 'Owner Debit';
    documentTitle = isDrawing
      ? { en: 'Owner Drawing Receipt', bn: 'মালিকের উত্তোলন রসিদ' }
      : { en: 'Owner Capital Receipt', bn: 'মালিকের মূলধন রসিদ' };
    partyLabel = { en: 'Owner', bn: 'মালিক' };
    txLabelEn = isDrawing
      ? 'Owner Drawing'
      : input.txType === 'Opening Owner Capital'
        ? 'Opening Owner Capital'
        : 'Capital Deposit';
    txLabelBn = isDrawing
      ? 'মালিকের উত্তোলন'
      : input.txType === 'Opening Owner Capital'
        ? 'শুরুর মূলধন'
        : 'মূলধন জমা';
    prevLabel = 'Previous Owner Capital / পূর্বের মূলধন';
    currLabel = 'Current Owner Capital / বর্তমান মূলধন';
    oppLabel = 'Owner Advance / মালিকের উত্তোলন জের';
  }

  const noteLines: string[] = [];
  if (input.reference?.trim()) {
    noteLines.push(`Reference / রেফারেন্স: ${input.reference.trim()}`);
  }
  if (previousBalance > 0) {
    noteLines.push(`${prevLabel}: ${formatReceiptTaka(previousBalance)}`);
  }
  if (currentBalance > 0) {
    noteLines.push(`${currLabel}: ${formatReceiptTaka(currentBalance)}`);
  } else if (oppositeBalance > 0) {
    noteLines.push(`${oppLabel}: ${formatReceiptTaka(oppositeBalance)}`);
  } else if (input.currentBalance === 0) {
    noteLines.push('Balance Status / হিসাব অবস্থা: Settled / পরিশোধিত (৳0.00)');
  }
  if (input.note?.trim()) {
    noteLines.push(`Note / নোট: ${input.note.trim()}`);
  }
  noteLines.push(
    ...formatMultiRoleBalanceLines(input.multiRoleBalances, input.showMultiRoleBalance),
  );

  return {
    language: input.language ?? 'English + Bangla',
    documentTitle,
    partyLabel,
    hideDue: true,
    invoice: input.receiptId,
    customer: input.partyName,
    customerPhone: input.partyPhone,
    dateTime: input.date,
    lines: [
      {
        name: txLabelEn,
        nameBn: txLabelBn,
        qty: '1',
        price: amount,
        total: amount,
      },
    ],
    subtotal: amount,
    discount: 0,
    rounding: 0,
    total: amount,
    paid: amount,
    due: 0,
    method: input.method || 'Cash',
    payments: [{ method: input.method || 'Cash', account: input.account, amount }],
    deliveryNoteLines: noteLines.length > 0 ? noteLines : undefined,
  };
}

export interface ExpenseVoucherReceiptInput extends MultiRoleReceiptOption {
  readonly voucherId: string;
  readonly date: string;
  readonly payeeName: string;
  readonly payeePhone?: string;
  readonly category: string;
  readonly description?: string;
  readonly amount: number;
  readonly method: string;
  readonly account?: string;
  readonly reference?: string;
  readonly note?: string;
  /** Optional active Payee payable balance reminder. */
  readonly payeePayable?: number;
  /** Optional active Payee advance receivable reminder. */
  readonly payeeAdvance?: number;
  readonly language?: UiLanguage;
}

/**
 * Rule R06: Branded popup-free A4 / 80mm / 58mm Expense / Payee Voucher receipt builder.
 */
export function buildExpenseVoucherReceiptProps(
  input: ExpenseVoucherReceiptInput,
): ReceiptPreviewProps {
  const amount = safePositive(input.amount);
  const payeePayable = safePositive(input.payeePayable);
  const payeeAdvance = safePositive(input.payeeAdvance);

  const noteLines: string[] = [];
  if (input.category.trim()) {
    noteLines.push(`Category / খাত: ${input.category.trim()}`);
  }
  if (input.reference?.trim()) {
    noteLines.push(`Reference / রেফারেন্স: ${input.reference.trim()}`);
  }
  if (payeePayable > 0) {
    noteLines.push(`Current Payee Payable / প্রাপকের পাওনা: ${formatReceiptTaka(payeePayable)}`);
  }
  if (payeeAdvance > 0) {
    noteLines.push(`Current Payee Advance / প্রাপকের কাছে অগ্রিম: ${formatReceiptTaka(payeeAdvance)}`);
  }
  if (input.note?.trim()) {
    noteLines.push(`Note / নোট: ${input.note.trim()}`);
  }
  noteLines.push(
    ...formatMultiRoleBalanceLines(input.multiRoleBalances, input.showMultiRoleBalance),
  );

  return {
    language: input.language ?? 'English + Bangla',
    documentTitle: { en: 'Expense Voucher', bn: 'খরচের ভাউচার' },
    partyLabel: { en: 'Payee', bn: 'প্রাপক' },
    hideDue: true,
    invoice: input.voucherId,
    customer: input.payeeName || 'General Expense',
    customerPhone: input.payeePhone,
    dateTime: input.date,
    lines: [
      {
        name: input.description?.trim() || input.category || 'Expense',
        qty: '1',
        price: amount,
        total: amount,
      },
    ],
    subtotal: amount,
    discount: 0,
    rounding: 0,
    total: amount,
    paid: amount,
    due: 0,
    method: input.method || 'Cash',
    payments: [{ method: input.method || 'Cash', account: input.account, amount }],
    deliveryNoteLines: noteLines.length > 0 ? noteLines : undefined,
  };
}

export interface VendorTransactionReceiptInput extends MultiRoleReceiptOption {
  readonly receiptId: string;
  readonly date: string;
  readonly vendorName: string;
  readonly vendorPhone?: string;
  readonly txLabel: string;
  readonly txLabelBn?: string;
  readonly amount: number;
  readonly method: string;
  readonly account?: string;
  /** Independent Vendor Payable (Taken — we owe vendor). Never netted with receivable. */
  readonly vendorPayable?: number;
  /** Independent Vendor Receivable (Given — vendor owes us). Never netted with payable. */
  readonly vendorReceivable?: number;
  readonly note?: string;
  readonly language?: UiLanguage;
}

/**
 * Rule R06: Branded popup-free A4 / 80mm / 58mm Vendor Transaction receipt builder
 * displaying independent Payable (Taken) and Receivable (Given) balances per ADR-007.
 */
export function buildVendorTransactionReceiptProps(
  input: VendorTransactionReceiptInput,
): ReceiptPreviewProps {
  const amount = safePositive(input.amount);
  const vendorPayable = safePositive(input.vendorPayable);
  const vendorReceivable = safePositive(input.vendorReceivable);

  const noteLines: string[] = [];
  if (vendorPayable > 0) {
    noteLines.push(`Vendor Payable (Taken) / ভেন্ডরের দেনা: ${formatReceiptTaka(vendorPayable)}`);
  }
  if (vendorReceivable > 0) {
    noteLines.push(
      `Vendor Receivable (Given) / ভেন্ডরের কাছে পাওনা: ${formatReceiptTaka(vendorReceivable)}`,
    );
  }
  if (vendorPayable <= 0 && vendorReceivable <= 0 && (input.vendorPayable === 0 || input.vendorReceivable === 0)) {
    noteLines.push('Vendor Balance / ভেন্ডর হিসাব: Settled / পরিশোধিত (৳0.00)');
  }
  if (input.note?.trim()) {
    noteLines.push(`Note / নোট: ${input.note.trim()}`);
  }
  noteLines.push(
    ...formatMultiRoleBalanceLines(input.multiRoleBalances, input.showMultiRoleBalance),
  );

  return {
    language: input.language ?? 'English + Bangla',
    documentTitle: { en: 'Vendor Transaction Receipt', bn: 'ভেন্ডর লেনদেন রসিদ' },
    partyLabel: { en: 'Vendor', bn: 'ভেন্ডর' },
    hideDue: true,
    invoice: input.receiptId,
    customer: input.vendorName,
    customerPhone: input.vendorPhone,
    dateTime: input.date,
    lines: [
      {
        name: input.txLabel || 'Vendor Transaction',
        nameBn: input.txLabelBn,
        qty: '1',
        price: amount,
        total: amount,
      },
    ],
    subtotal: amount,
    discount: 0,
    rounding: 0,
    total: amount,
    paid: amount,
    due: 0,
    method: input.method || 'Cash',
    payments: [{ method: input.method || 'Cash', account: input.account, amount }],
    deliveryNoteLines: noteLines.length > 0 ? noteLines : undefined,
  };
}
