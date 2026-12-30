/**
 * SB-RECEIPT-02b — Shared UI-to-Receipt Adapter bridging live/preview Party,
 * Sales, Purchase, Finance, and Expense stores to `transactionReceiptRules.ts`.
 */
import type { ReceiptPreviewProps } from '../components/brand/ReceiptPreview';
import type { UiLanguage } from '../i18n/uiCopy';
import type { Party, PartyRole, SalesReturn } from '../types/erp';
import type {
  PartyBalanceSummary,
  PartyLedgerRow,
  PartyRelationship,
  PartySourceRecord,
} from '../types/partyLedger';
import type { RoleBalanceInput } from './partyLedgerRulesUi';
import { computePartyBalanceSummary } from './partyLedger';
import { getPartyPreviewSnapshot } from '../data/partyPreviewStore';
import { getFinancePreviewSnapshot } from '../data/financePreviewStore';
import { getSalesPreviewSnapshot } from '../data/salesPreviewStore';
import { availablePurchases } from '../data/erpDemoStore';
import { invoiceReceipt } from './salesDocuments';
import { buildSalesReturnReceiptProps } from './salesWorkflowRules';
import { buildPurchaseBillReceiptProps } from './purchaseWorkflowRules';
import {
  appendCustomerDueReminderToReceipt,
  buildExpenseVoucherReceiptProps,
  buildFinanceTransactionReceiptProps,
  buildPartyCreditRefundReceiptProps,
  buildPartyPaymentReceiptProps,
  buildVendorTransactionReceiptProps,
  type FinanceReceiptRole,
  type FinanceReceiptTxType,
  type MultiRoleBalanceEntry,
  type ReceiptPartyRole,
} from './transactionReceiptRules';

const VALID_RECEIPT_ROLES = new Set<ReceiptPartyRole>([
  'Customer',
  'Supplier',
  'Vendor',
  'Borrower',
  'Lender',
  'Payee',
  'Owner',
]);

export function resolveMoneyAccountName(accountId?: string): string | undefined {
  if (!accountId) return undefined;
  const accounts = getFinancePreviewSnapshot().accounts;
  const found = accounts.find((a) => a.id === accountId);
  return found?.name || accountId;
}

export function toMultiRoleBalanceEntries(
  roleBalances?: readonly RoleBalanceInput[],
): MultiRoleBalanceEntry[] {
  if (!roleBalances || roleBalances.length === 0) return [];
  const out: MultiRoleBalanceEntry[] = [];
  for (const rb of roleBalances) {
    if (!VALID_RECEIPT_ROLES.has(rb.role as ReceiptPartyRole)) continue;
    out.push({
      role: rb.role as ReceiptPartyRole,
      receivable: Math.max(0, Math.round(rb.receivablePaisa || 0)) / 100,
      payable: Math.max(0, Math.round(rb.payablePaisa || 0)) / 100,
    });
  }
  return out;
}

export function collectPartyMultiRoleBalances(partyId?: string): MultiRoleBalanceEntry[] {
  if (!partyId) return [];
  const state = getPartyPreviewSnapshot();
  const party = state.parties.find((p) => p.id === partyId);
  if (!party || party.roles.length < 2) return [];
  const out: MultiRoleBalanceEntry[] = [];
  for (const role of party.roles) {
    if (!VALID_RECEIPT_ROLES.has(role as ReceiptPartyRole)) continue;
    const summary = computePartyBalanceSummary(state, party.id, role);
    const net = summary.netBalance;
    const isPayablePrimary =
      role === 'Supplier' || role === 'Lender' || role === 'Owner' || role === 'Payee' || role === 'Vendor';
    if (isPayablePrimary) {
      out.push({
        role: role as ReceiptPartyRole,
        receivable: net > 0 ? net : 0,
        payable: net < 0 ? -net : 0,
      });
    } else {
      out.push({
        role: role as ReceiptPartyRole,
        receivable: net > 0 ? net : 0,
        payable: net < 0 ? -net : 0,
      });
    }
  }
  return out;
}

export function lookupCustomerDueSnapshot(
  partyId?: string,
  customerName?: string,
): {
  readonly partyId?: string;
  readonly phone?: string;
  readonly due: number;
  readonly credit: number;
  readonly multiRoleBalances: MultiRoleBalanceEntry[];
} {
  const state = getPartyPreviewSnapshot();
  const cleanName = (customerName || '').trim().toLowerCase();
  const matched =
    (partyId ? state.parties.find((p) => p.id === partyId) : undefined) ??
    (cleanName && cleanName !== 'walk-in' && cleanName !== 'walk-in customer'
      ? state.parties.find((p) => p.name.trim().toLowerCase() === cleanName)
      : undefined);
  if (!matched) {
    return { due: 0, credit: 0, multiRoleBalances: [] };
  }
  const summary = computePartyBalanceSummary(state, matched.id, 'Customer');
  return {
    partyId: matched.id,
    phone: matched.phone || undefined,
    due: Math.max(0, summary.due),
    credit: Math.max(0, summary.availableCredit),
    multiRoleBalances: collectPartyMultiRoleBalances(matched.id),
  };
}

export function buildLedgerRowReceiptProps(input: {
  readonly party: Party;
  readonly relationship: PartyRelationship;
  readonly row: PartyLedgerRow;
  readonly source?: PartySourceRecord | null;
  readonly balanceSummary: PartyBalanceSummary;
  readonly roleBalances?: readonly RoleBalanceInput[];
  readonly showMultiRoleBalance?: boolean;
  readonly language: UiLanguage;
}): ReceiptPreviewProps {
  const {
    party,
    relationship,
    row,
    source,
    balanceSummary,
    roleBalances,
    showMultiRoleBalance,
    language,
  } = input;
  const multiRoleBalances =
    roleBalances && roleBalances.length > 0
      ? toMultiRoleBalanceEntries(roleBalances)
      : collectPartyMultiRoleBalances(party.id);
  const amount = Math.max(row.debit || 0, row.credit || 0, source?.amountPaid ?? 0);
  const receiptId = row.reference || row.id;
  const method = source?.method || row.method || 'Cash';
  const account = resolveMoneyAccountName(source?.accountId || row.accountId);
  const remainingDue = Math.max(0, balanceSummary.due);
  const remainingCredit = Math.max(0, balanceSummary.availableCredit);

  // 1. Linked Sales Invoice
  if (row.source === 'sale') {
    const sale = getSalesPreviewSnapshot().invoices.find(
      (inv) =>
        inv.invoice === row.reference ||
        inv.id === row.sourceId ||
        (source?.invoiceId && inv.id === source.invoiceId),
    );
    if (sale) {
      const baseProps = invoiceReceipt(sale, language);
      const priorDue = Math.max(0, Math.round((remainingDue - sale.due) * 100) / 100);
      return appendCustomerDueReminderToReceipt(baseProps, {
        isWalkIn: false,
        previousDue: priorDue,
        currentCustomerDue: remainingDue,
        customerCredit: remainingCredit,
        showMultiRoleBalance,
        multiRoleBalances,
      });
    }
  }

  // 2. Linked Sales Return
  if (row.source === 'sale-return') {
    const ret = getSalesPreviewSnapshot().returns.find(
      (r) => r.id === row.reference || r.id === row.sourceId,
    );
    if (ret) {
      return buildSalesReturnReceiptProps(ret, language, {
        customerPhone: party.phone,
        customerDue: remainingDue,
        customerCredit: remainingCredit,
        showMultiRoleBalance,
        multiRoleBalances,
      });
    }
    return buildSalesReturnReceiptProps(
      {
        id: receiptId,
        date: row.date,
        customer: party.name,
        invoices: [],
        items: row.description || 'Returned items',
        amount,
        settlement: 'Adjust due',
        refundMethod: method as SalesReturn['refundMethod'],
        refundAccount: account,
      },
      language,
      {
        customerPhone: party.phone,
        customerDue: remainingDue,
        customerCredit: remainingCredit,
        showMultiRoleBalance,
        multiRoleBalances,
      },
    );
  }

  // 3. Linked Purchase Bill
  if (row.source === 'purchase') {
    const pur = availablePurchases().find(
      (p) => p.ref === row.reference || p.id === row.sourceId || (source?.id && p.id === source.id),
    );
    if (pur) {
      return buildPurchaseBillReceiptProps({
        ref: pur.ref,
        date: pur.date,
        supplier: pur.supplier,
        supplierPhone: party.phone,
        memoNo: pur.memoNo,
        notes: pur.notes,
        items: pur.items,
        subtotal: pur.subtotal,
        discount: pur.discount,
        rounding: pur.rounding,
        total: pur.total,
        paid: pur.paid,
        payments: pur.payments,
        extraCosts: pur.extraCosts,
        currentSupplierPayable: remainingDue,
        showMultiRoleBalance,
        multiRoleBalances,
        language,
      });
    }
  }

  // 4. Customer / Supplier Credit Refund
  if (row.source === 'customer-credit-refund' || row.source === 'supplier-credit-refund') {
    const role = row.source === 'customer-credit-refund' ? 'Customer' : 'Supplier';
    return buildPartyCreditRefundReceiptProps({
      role,
      receiptId,
      date: row.date,
      partyName: party.name,
      partyPhone: party.phone,
      amount,
      remainingCredit,
      currentDue: remainingDue,
      method,
      account,
      reason: source?.description || row.description,
      showMultiRoleBalance,
      multiRoleBalances,
      language,
    });
  }

  // 5. Customer / Supplier Payment or Advance
  if (
    row.source === 'customer-payment' ||
    row.source === 'customer-credit-apply' ||
    row.source === 'supplier-payment'
  ) {
    const role = row.source === 'supplier-payment' ? 'Supplier' : 'Customer';
    const isAdvance =
      /advance|অগ্রিম/i.test(row.description || '') ||
      (remainingDue <= 0 && remainingCredit > 0 && row.source !== 'customer-credit-apply');
    return buildPartyPaymentReceiptProps({
      role,
      kind: isAdvance ? 'advance' : 'payment',
      receiptId,
      date: row.date,
      partyName: party.name,
      partyPhone: party.phone,
      amount,
      discount: source?.discount ?? 0,
      remainingDue,
      remainingCredit,
      method,
      account,
      note: source?.description || row.description,
      showMultiRoleBalance,
      multiRoleBalances,
      language,
    });
  }

  // 6. Finance (Borrower / Lender / Owner)
  if (
    row.source === 'finance' ||
    relationship === 'Borrower' ||
    relationship === 'Lender' ||
    relationship === 'Owner'
  ) {
    const role: FinanceReceiptRole =
      relationship === 'Borrower' || relationship === 'Lender' || relationship === 'Owner'
        ? relationship
        : 'Borrower';
    const txType: FinanceReceiptTxType =
      (source?.financeType as FinanceReceiptTxType | undefined) ??
      (role === 'Borrower'
        ? row.credit > 0
          ? 'Borrower Credit'
          : 'Borrower Debit'
        : role === 'Lender'
          ? row.debit > 0
            ? 'Lender Debit'
            : 'Lender Credit'
          : row.debit > 0
            ? 'Owner Debit'
            : 'Owner Credit');
    const net = balanceSummary.netBalance;
    const isPayable = role === 'Lender' || role === 'Owner';
    const currentPrimary = isPayable ? (net < 0 ? -net : 0) : net > 0 ? net : 0;
    const currentOpposite = isPayable ? (net > 0 ? net : 0) : net < 0 ? -net : 0;
    return buildFinanceTransactionReceiptProps({
      role,
      txType,
      receiptId,
      date: row.date,
      partyName: party.name,
      partyPhone: party.phone,
      amount,
      currentBalance: currentPrimary,
      currentOppositeBalance: currentOpposite,
      method,
      account,
      note: source?.description || row.description,
      showMultiRoleBalance,
      multiRoleBalances,
      language,
    });
  }

  // 7. Vendor
  if (relationship === 'Vendor') {
    const net = balanceSummary.netBalance;
    return buildVendorTransactionReceiptProps({
      receiptId,
      date: row.date,
      vendorName: party.name,
      vendorPhone: party.phone,
      txLabel: row.description || 'Vendor Transaction',
      amount,
      method,
      account,
      vendorPayable: net < 0 ? -net : 0,
      vendorReceivable: net > 0 ? net : 0,
      showMultiRoleBalance,
      multiRoleBalances,
      language,
    });
  }

  // 8. Expense / Payee fallback
  if (row.source === 'expense' || relationship === 'Payee') {
    const net = balanceSummary.netBalance;
    return buildExpenseVoucherReceiptProps({
      voucherId: receiptId,
      date: row.date,
      payeeName: party.name,
      payeePhone: party.phone,
      category: row.source === 'expense' ? 'Expense' : 'Payee Transaction',
      description: row.description,
      amount,
      method,
      account,
      payeePayable: net < 0 ? -net : 0,
      payeeAdvance: net > 0 ? net : 0,
      showMultiRoleBalance,
      multiRoleBalances,
      language,
    });
  }

  // Generic Customer/Supplier fallback
  return buildPartyPaymentReceiptProps({
    role: relationship === 'Supplier' ? 'Supplier' : 'Customer',
    kind: 'payment',
    receiptId,
    date: row.date,
    partyName: party.name,
    partyPhone: party.phone,
    amount,
    remainingDue,
    remainingCredit,
    method,
    account,
    note: row.description,
    showMultiRoleBalance,
    multiRoleBalances,
    language,
  });
}

export function partyHasMultipleRoles(party: { readonly roles?: readonly PartyRole[] } | null | undefined): boolean {
  return Boolean(party?.roles && party.roles.length >= 2);
}
