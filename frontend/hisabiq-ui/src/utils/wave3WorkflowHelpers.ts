/**
 * Wave 3 pure workflow helpers:
 * - Canonical FINANCE_TRANSACTION_SPECS mapping (§1.4.1)
 * - Exact integer-paisa Payee Bulk Pay Due FIFO & manual allocation (Rules #3A, #24A)
 * - Finance ledger normalization across 0046 multi-leg & pre-0046 legacy rows (Rule #4A)
 * - Unified 7-role Party combined ledger normalization with ADR-007 non-netting (Rules #1A, #13A)
 * - Popup-free A4 & 58mm/80mm thermal Party Statement model builder (Rules #2A, #17A)
 */

export type Wave3FinanceRoleType = 'Owner' | 'Lender' | 'Borrower';

export type Wave3FinanceCanonicalTxType =
  | 'Owner Investment'
  | 'Owner Withdrawal'
  | 'Loan Received'
  | 'Loan Repayment'
  | 'Borrower Loan'
  | 'Borrower Repayment'
  | 'Opening Owner Capital'
  | 'Opening Loan'
  | 'Opening Borrower Loan';

export interface FinanceTransactionSpec {
  uiLabel: string;
  txType: Wave3FinanceCanonicalTxType;
  roleType: Wave3FinanceRoleType;
  isOpening: boolean;
  requiresLoansFeature: boolean;
}

export const FINANCE_TRANSACTION_SPECS: Readonly<Record<string, FinanceTransactionSpec>> = {
  Capital: {
    uiLabel: 'Capital',
    txType: 'Owner Investment',
    roleType: 'Owner',
    isOpening: false,
    requiresLoansFeature: false,
  },
  'Owner Investment': {
    uiLabel: 'Capital',
    txType: 'Owner Investment',
    roleType: 'Owner',
    isOpening: false,
    requiresLoansFeature: false,
  },
  'Owner Drawing': {
    uiLabel: 'Owner Drawing',
    txType: 'Owner Withdrawal',
    roleType: 'Owner',
    isOpening: false,
    requiresLoansFeature: false,
  },
  'Owner Withdrawal': {
    uiLabel: 'Owner Drawing',
    txType: 'Owner Withdrawal',
    roleType: 'Owner',
    isOpening: false,
    requiresLoansFeature: false,
  },
  'Loan Taken': {
    uiLabel: 'Loan Taken',
    txType: 'Loan Received',
    roleType: 'Lender',
    isOpening: false,
    requiresLoansFeature: true,
  },
  'Loan Received': {
    uiLabel: 'Loan Taken',
    txType: 'Loan Received',
    roleType: 'Lender',
    isOpening: false,
    requiresLoansFeature: true,
  },
  'Loan Repaid': {
    uiLabel: 'Loan Repaid',
    txType: 'Loan Repayment',
    roleType: 'Lender',
    isOpening: false,
    requiresLoansFeature: true,
  },
  'Loan Repayment': {
    uiLabel: 'Loan Repaid',
    txType: 'Loan Repayment',
    roleType: 'Lender',
    isOpening: false,
    requiresLoansFeature: true,
  },
  'Loan Given': {
    uiLabel: 'Loan Given',
    txType: 'Borrower Loan',
    roleType: 'Borrower',
    isOpening: false,
    requiresLoansFeature: true,
  },
  'Borrower Loan': {
    uiLabel: 'Loan Given',
    txType: 'Borrower Loan',
    roleType: 'Borrower',
    isOpening: false,
    requiresLoansFeature: true,
  },
  'Loan Recovered': {
    uiLabel: 'Loan Recovered',
    txType: 'Borrower Repayment',
    roleType: 'Borrower',
    isOpening: false,
    requiresLoansFeature: true,
  },
  'Borrower Repayment': {
    uiLabel: 'Loan Recovered',
    txType: 'Borrower Repayment',
    roleType: 'Borrower',
    isOpening: false,
    requiresLoansFeature: true,
  },
  'Opening Owner Capital': {
    uiLabel: 'Opening Owner Capital',
    txType: 'Opening Owner Capital',
    roleType: 'Owner',
    isOpening: true,
    requiresLoansFeature: false,
  },
  'Opening Loan': {
    uiLabel: 'Opening Loan',
    txType: 'Opening Loan',
    roleType: 'Lender',
    isOpening: true,
    requiresLoansFeature: true,
  },
  'Opening Borrower Loan': {
    uiLabel: 'Opening Borrower Loan',
    txType: 'Opening Borrower Loan',
    roleType: 'Borrower',
    isOpening: true,
    requiresLoansFeature: true,
  },
};

export const PARTY_SEVEN_ROLES = [
  'Customer',
  'Supplier',
  'Vendor',
  'Owner',
  'Lender',
  'Borrower',
  'Payee',
] as const;

export type Wave3PartyRole = (typeof PARTY_SEVEN_ROLES)[number];

export function toExactPaisa(amount: number): number {
  if (!Number.isFinite(amount)) return 0;
  return Math.round(amount * 100);
}

export function fromExactPaisa(paisa: number): number {
  if (!Number.isFinite(paisa)) return 0;
  return Math.round(paisa) / 100;
}

export function resolveFinanceTransactionSpec(input: string): FinanceTransactionSpec | null {
  const key = String(input || '').trim();
  return FINANCE_TRANSACTION_SPECS[key] ?? null;
}

// ---------------------------------------------------------------------------
// 1. Payee Bulk Pay Due Allocation (Rule #3A & #24A — exact integer paisa)
// ---------------------------------------------------------------------------

export interface OpenPayeeExpenseVoucher {
  expenseId: string;
  date: string;
  sequence?: number;
  duePaisa: number;
  categoryName?: string;
}

export interface PayeeManualAllocationOverride {
  expenseId: string;
  selected?: boolean;
  amountPaisa?: number;
}

export interface PayeeBulkAllocationLine {
  expenseId: string;
  allocatedPaisa: number;
  remainingDuePaisa: number;
}

export interface PayeeBulkAllocationResult {
  allocations: PayeeBulkAllocationLine[];
  totalAllocatedPaisa: number;
  unallocatedPaisa: number;
}

export function allocatePayeeBulkPayDue(
  vouchers: readonly OpenPayeeExpenseVoucher[],
  lumpSumPaisa: number,
  manualOverrides?: readonly PayeeManualAllocationOverride[],
): PayeeBulkAllocationResult {
  const targetPaisa = Math.max(0, Math.round(Number(lumpSumPaisa) || 0));
  const eligible = vouchers
    .filter((v) => v && v.expenseId && Math.round(Number(v.duePaisa) || 0) > 0)
    .map((v) => ({
      ...v,
      duePaisa: Math.round(Number(v.duePaisa) || 0),
    }));

  if (targetPaisa === 0 || eligible.length === 0) {
    return { allocations: [], totalAllocatedPaisa: 0, unallocatedPaisa: targetPaisa };
  }

  let remaining = targetPaisa;
  const allocations: PayeeBulkAllocationLine[] = [];

  if (manualOverrides && manualOverrides.length > 0) {
    const voucherById = new Map(eligible.map((v) => [v.expenseId, v]));
    const seen = new Set<string>();
    for (const ov of manualOverrides) {
      if (!ov || !ov.expenseId || ov.selected === false || seen.has(ov.expenseId)) continue;
      const voucher = voucherById.get(ov.expenseId);
      if (!voucher || remaining <= 0) continue;
      seen.add(ov.expenseId);
      const requested =
        ov.amountPaisa === undefined
          ? voucher.duePaisa
          : Math.max(0, Math.round(Number(ov.amountPaisa) || 0));
      const take = Math.min(voucher.duePaisa, requested, remaining);
      if (take > 0) {
        allocations.push({
          expenseId: voucher.expenseId,
          allocatedPaisa: take,
          remainingDuePaisa: voucher.duePaisa - take,
        });
        remaining -= take;
      }
    }
  } else {
    // FIFO oldest-first by date, then sequence, then expenseId
    const sorted = [...eligible].sort((a, b) => {
      const dateCmp = String(a.date || '').localeCompare(String(b.date || ''));
      if (dateCmp !== 0) return dateCmp;
      const seqCmp = (a.sequence ?? 0) - (b.sequence ?? 0);
      if (seqCmp !== 0) return seqCmp;
      return a.expenseId.localeCompare(b.expenseId);
    });
    for (const voucher of sorted) {
      if (remaining <= 0) break;
      const take = Math.min(voucher.duePaisa, remaining);
      if (take > 0) {
        allocations.push({
          expenseId: voucher.expenseId,
          allocatedPaisa: take,
          remainingDuePaisa: voucher.duePaisa - take,
        });
        remaining -= take;
      }
    }
  }

  const totalAllocatedPaisa = allocations.reduce((sum, a) => sum + a.allocatedPaisa, 0);
  return {
    allocations,
    totalAllocatedPaisa,
    unallocatedPaisa: targetPaisa - totalAllocatedPaisa,
  };
}

export interface PaymentLegInput {
  method: string;
  bankAccountId?: string;
  amountPaisa: number;
}

export interface SlicedExpensePaymentLeg {
  expenseId: string;
  method: string;
  bankAccountId: string;
  amountPaisa: number;
  operationId: string | null;
}

/**
 * Deterministically slices multi-leg payments across allocated vouchers (Rule #24A).
 * Attaches raw `operationId` ONLY on leg #0 so `0045` unique index is honored.
 */
export function sliceBulkPayDuePayments(
  allocations: readonly PayeeBulkAllocationLine[],
  payments: readonly PaymentLegInput[],
  operationId: string,
): SlicedExpensePaymentLeg[] {
  const activeAllocs = allocations
    .filter((a) => a.allocatedPaisa > 0)
    .map((a) => ({ expenseId: a.expenseId, remaining: Math.round(a.allocatedPaisa) }));
  const activePays = payments
    .filter((p) => p.amountPaisa > 0)
    .map((p) => ({
      method: String(p.method || 'Cash').trim() || 'Cash',
      bankAccountId: String(p.bankAccountId || '').trim(),
      remaining: Math.round(p.amountPaisa),
    }));

  const slices: SlicedExpensePaymentLeg[] = [];
  let ai = 0;
  let pi = 0;

  while (ai < activeAllocs.length && pi < activePays.length) {
    const alloc = activeAllocs[ai];
    const pay = activePays[pi];
    const take = Math.min(alloc.remaining, pay.remaining);
    if (take > 0) {
      slices.push({
        expenseId: alloc.expenseId,
        method: pay.method,
        bankAccountId: pay.bankAccountId,
        amountPaisa: take,
        operationId: slices.length === 0 && operationId ? operationId : null,
      });
      alloc.remaining -= take;
      pay.remaining -= take;
    }
    if (alloc.remaining <= 0) ai += 1;
    if (pay.remaining <= 0) pi += 1;
  }

  return slices;
}

// ---------------------------------------------------------------------------
// 2. Finance Ledger Hydration & Normalization (0046 multi-leg + legacy rows)
// ---------------------------------------------------------------------------

export interface NormalizedFinancePaymentLeg {
  paymentId: string;
  method: string;
  bankAccountId: string;
  amount: number;
  amountPaisa: number;
  status: 'Active' | 'Reversed';
}

export interface NormalizedFinanceLedgerRow {
  financeId: string;
  date: string;
  personId: string;
  partyId: string;
  personName: string;
  roleType: Wave3FinanceRoleType;
  txType: string;
  uiLabel: string;
  isOpening: boolean;
  amount: number;
  amountPaisa: number;
  paymentMethod: string;
  bankAccountId: string;
  payments: NormalizedFinancePaymentLeg[];
  reference: string;
  notes: string;
  status: 'Active' | 'Cancelled';
  reversedAtMs: number;
  reversalReason: string;
}

export function normalizeFinanceLedgerRow(
  raw: Record<string, unknown>,
): NormalizedFinanceLedgerRow | null {
  const financeId = String(raw.financeId ?? raw.finance_id ?? raw.id ?? '').trim();
  if (!financeId) return null;

  const amountPaisa =
    typeof raw.amountPaisa === 'number'
      ? Math.round(raw.amountPaisa)
      : typeof raw.amount_paisa === 'number'
        ? Math.round(raw.amount_paisa)
        : toExactPaisa(Number(raw.amount ?? raw['Amount'] ?? 0));

  const txType = String(raw.txType ?? raw.tx_type ?? raw.type ?? raw['Type'] ?? '').trim();
  const spec = resolveFinanceTransactionSpec(txType);
  const rawRole = String(raw.roleType ?? raw.role_type ?? spec?.roleType ?? 'Owner').trim();
  const roleType: Wave3FinanceRoleType =
    rawRole === 'Lender' || rawRole === 'Borrower' || rawRole === 'Owner' ? rawRole : 'Owner';

  const rawStatus = String(raw.status ?? raw['Status'] ?? 'Active').trim();
  const status: 'Active' | 'Cancelled' =
    rawStatus === 'Cancelled' || rawStatus === 'Reversed' ? 'Cancelled' : 'Active';

  const paymentMethod = String(
    raw.paymentMethod ?? raw.payment_method ?? raw['Payment Method'] ?? 'Cash',
  ).trim() || 'Cash';
  const bankAccountId = String(
    raw.bankAccountId ?? raw.bank_account_id ?? raw['Bank Account ID'] ?? '',
  ).trim();

  const rawPayments = Array.isArray(raw.payments) ? raw.payments : [];
  const payments: NormalizedFinancePaymentLeg[] = rawPayments
    .map((leg, idx) => {
      const rec = (leg && typeof leg === 'object' ? leg : {}) as Record<string, unknown>;
      const legPaisa =
        typeof rec.amountPaisa === 'number'
          ? Math.round(rec.amountPaisa)
          : typeof rec.amount_paisa === 'number'
            ? Math.round(rec.amount_paisa)
            : toExactPaisa(Number(rec.amount ?? 0));
      if (legPaisa <= 0) return null;
      return {
        paymentId: String(rec.paymentId ?? rec.payment_id ?? `${financeId}-L${idx + 1}`).trim(),
        method: String(rec.method ?? paymentMethod).trim() || 'Cash',
        bankAccountId: String(rec.bankAccountId ?? rec.bank_account_id ?? '').trim(),
        amount: fromExactPaisa(legPaisa),
        amountPaisa: legPaisa,
        status: (String(rec.status ?? 'Active') === 'Reversed' ? 'Reversed' : 'Active') as
          | 'Active'
          | 'Reversed',
      };
    })
    .filter((x): x is NormalizedFinancePaymentLeg => x !== null);

  // Backward-compatible single-leg fallback for pre-0046 rows (non-opening)
  const isOpening = Boolean(spec?.isOpening);
  if (payments.length === 0 && !isOpening && amountPaisa > 0) {
    payments.push({
      paymentId: `${financeId}-LEGACY`,
      method: paymentMethod,
      bankAccountId,
      amount: fromExactPaisa(amountPaisa),
      amountPaisa,
      status: status === 'Cancelled' ? 'Reversed' : 'Active',
    });
  }

  return {
    financeId,
    date: String(raw.date ?? raw.txDate ?? raw.tx_date ?? raw['Date'] ?? '').trim(),
    personId: String(raw.personId ?? raw.person_id ?? '').trim(),
    partyId: String(raw.partyId ?? raw.party_id ?? '').trim(),
    personName: String(raw.personName ?? raw.person_name ?? raw['Person'] ?? '').trim(),
    roleType,
    txType: spec?.txType ?? txType,
    uiLabel: spec?.uiLabel ?? txType,
    isOpening,
    amount: fromExactPaisa(amountPaisa),
    amountPaisa,
    paymentMethod,
    bankAccountId,
    payments,
    reference: String(raw.reference ?? raw.reference_text ?? raw['Reference'] ?? '').trim(),
    notes: String(raw.notes ?? raw.notes_text ?? raw['Notes'] ?? '').trim(),
    status,
    reversedAtMs: Math.max(0, Math.round(Number(raw.reversedAtMs ?? raw.reversed_at_ms ?? 0) || 0)),
    reversalReason: String(raw.reversalReason ?? raw.reversal_reason ?? '').trim(),
  };
}

export function hydrateFinanceLedgerRows(
  rows: readonly Record<string, unknown>[],
): NormalizedFinanceLedgerRow[] {
  if (!Array.isArray(rows)) return [];
  return rows
    .map((r) => (r && typeof r === 'object' ? normalizeFinanceLedgerRow(r) : null))
    .filter((x): x is NormalizedFinanceLedgerRow => x !== null);
}

// ---------------------------------------------------------------------------
// 3. Unified Party 7-Role Combined Ledger Normalizer (ADR-007 Non-Netting)
// ---------------------------------------------------------------------------

export interface CombinedLedgerEntry {
  id: string;
  role: Wave3PartyRole;
  date: string;
  ref: string;
  details: string;
  debitPaisa: number;
  creditPaisa: number;
  runningBalancePaisa: number;
  status: 'Active' | 'Cancelled' | 'Reversed';
  isCancelled: boolean;
}

export interface RoleLedgerSummary {
  role: Wave3PartyRole;
  openingBalancePaisa: number;
  periodDebitPaisa: number;
  periodCreditPaisa: number;
  closingBalancePaisa: number;
  entries: CombinedLedgerEntry[];
}

export interface NormalizedPartyCombinedLedger {
  partyId: string;
  roles: Wave3PartyRole[];
  roleLedgers: Record<string, RoleLedgerSummary>;
  timeline: CombinedLedgerEntry[];
}

export function normalizePartyCombinedLedger(
  payload: Record<string, unknown>,
  options: { includeCancelled?: boolean } = {},
): NormalizedPartyCombinedLedger {
  const includeCancelled = Boolean(options.includeCancelled);
  const partyId = String(payload.partyId ?? payload.party_id ?? '').trim();
  const rawRoleLedgers =
    (payload.roleLedgers && typeof payload.roleLedgers === 'object'
      ? (payload.roleLedgers as Record<string, Record<string, unknown>>)
      : {}) ?? {};

  const roleLedgers: Record<string, RoleLedgerSummary> = {};
  const timeline: CombinedLedgerEntry[] = [];
  const activeRoles: Wave3PartyRole[] = [];

  for (const role of PARTY_SEVEN_ROLES) {
    const rawRole = rawRoleLedgers[role];
    if (!rawRole) continue;
    activeRoles.push(role);

    const openingBalancePaisa = Math.round(
      Number(rawRole.openingBalancePaisa ?? rawRole.opening_balance_paisa ?? 0) || 0,
    );
    const rawEntries = Array.isArray(rawRole.entries) ? rawRole.entries : [];

    let running = openingBalancePaisa;
    let periodDebitPaisa = 0;
    let periodCreditPaisa = 0;
    const entries: CombinedLedgerEntry[] = [];

    for (let i = 0; i < rawEntries.length; i += 1) {
      const e = (rawEntries[i] && typeof rawEntries[i] === 'object'
        ? rawEntries[i]
        : {}) as Record<string, unknown>;
      const statusRaw = String(e.status ?? 'Active').trim();
      const isCancelled = statusRaw === 'Cancelled' || statusRaw === 'Reversed' || statusRaw === 'Voided';
      if (isCancelled && !includeCancelled) continue;

      const debitPaisa = Math.max(
        0,
        Math.round(Number(e.debitPaisa ?? e.debit_paisa ?? toExactPaisa(Number(e.debit ?? 0))) || 0),
      );
      const creditPaisa = Math.max(
        0,
        Math.round(Number(e.creditPaisa ?? e.credit_paisa ?? toExactPaisa(Number(e.credit ?? 0))) || 0),
      );

      // Cancelled/Reversed rows always have ৳0 balance effect (Rule #13A)
      if (!isCancelled) {
        periodDebitPaisa += debitPaisa;
        periodCreditPaisa += creditPaisa;
        running += debitPaisa - creditPaisa;
      }

      const normalized: CombinedLedgerEntry = {
        id: String(e.id ?? `${role}-${i + 1}`).trim(),
        role,
        date: String(e.date ?? '').trim(),
        ref: String(e.ref ?? e.reference ?? '').trim(),
        details: String(e.details ?? e.description ?? e.notes ?? '').trim(),
        debitPaisa: isCancelled ? 0 : debitPaisa,
        creditPaisa: isCancelled ? 0 : creditPaisa,
        runningBalancePaisa: running,
        status: isCancelled ? (statusRaw === 'Reversed' ? 'Reversed' : 'Cancelled') : 'Active',
        isCancelled,
      };
      entries.push(normalized);
      timeline.push(normalized);
    }

    roleLedgers[role] = {
      role,
      openingBalancePaisa,
      periodDebitPaisa,
      periodCreditPaisa,
      closingBalancePaisa: running,
      entries,
    };
  }

  // Chronological timeline across all roles — NEVER carries a cross-role net balance (Rule #1A)
  timeline.sort((a, b) => {
    const cmp = a.date.localeCompare(b.date);
    if (cmp !== 0) return cmp;
    return a.id.localeCompare(b.id);
  });

  return {
    partyId,
    roles: activeRoles,
    roleLedgers,
    timeline,
  };
}

// ---------------------------------------------------------------------------
// 4. Party Statement Model Builder — A4 & 58mm/80mm Thermal (Rules #2A, #17A)
// ---------------------------------------------------------------------------

export type StatementFormat = 'a4' | 'thermal58' | 'thermal80';
export type StatementLanguage = 'en' | 'bn';

export interface PartyStatementInput {
  shopName: string;
  partyName: string;
  partyPhone?: string;
  role: Wave3PartyRole;
  fromDate: string;
  toDate: string;
  openingBalancePaisa: number;
  entries: readonly CombinedLedgerEntry[];
  format: StatementFormat;
  language: StatementLanguage;
}

export interface PartyStatementRow {
  id: string;
  date: string;
  ref: string;
  details: string;
  debitPaisa: number;
  creditPaisa: number;
  signedDeltaPaisa: number;
  runningBalancePaisa: number;
  compactThermalLine: string;
}

export interface PartyStatementModel {
  format: StatementFormat;
  language: StatementLanguage;
  title: string;
  shopName: string;
  partyName: string;
  partyPhone: string;
  role: Wave3PartyRole;
  fromDate: string;
  toDate: string;
  openingBalancePaisa: number;
  totalDebitPaisa: number;
  totalCreditPaisa: number;
  closingBalancePaisa: number;
  rows: PartyStatementRow[];
}

export function buildPartyStatementModel(input: PartyStatementInput): PartyStatementModel {
  const from = String(input.fromDate || '').trim();
  const to = String(input.toDate || '').trim();

  // Printed statements ALWAYS include Active entries only (Rule #13A)
  const activeEntries = input.entries.filter((e) => !e.isCancelled && e.status === 'Active');

  let openingBalancePaisa = Math.round(Number(input.openingBalancePaisa) || 0);
  const periodEntries: CombinedLedgerEntry[] = [];

  for (const entry of activeEntries) {
    if (from && entry.date && entry.date < from) {
      openingBalancePaisa += entry.debitPaisa - entry.creditPaisa;
      continue;
    }
    if (to && entry.date && entry.date > to) {
      continue;
    }
    periodEntries.push(entry);
  }

  let running = openingBalancePaisa;
  let totalDebitPaisa = 0;
  let totalCreditPaisa = 0;

  const rows: PartyStatementRow[] = periodEntries.map((entry) => {
    totalDebitPaisa += entry.debitPaisa;
    totalCreditPaisa += entry.creditPaisa;
    const signedDeltaPaisa = entry.debitPaisa - entry.creditPaisa;
    running += signedDeltaPaisa;
    const sign = signedDeltaPaisa >= 0 ? '+' : '-';
    const absTaka = (Math.abs(signedDeltaPaisa) / 100).toFixed(2);
    return {
      id: entry.id,
      date: entry.date,
      ref: entry.ref,
      details: entry.details,
      debitPaisa: entry.debitPaisa,
      creditPaisa: entry.creditPaisa,
      signedDeltaPaisa,
      runningBalancePaisa: running,
      compactThermalLine: `${entry.date} · ${entry.ref || entry.details} · ${sign}৳${absTaka}`,
    };
  });

  const title =
    input.language === 'bn'
      ? `পার্টি স্টেটমেন্ট (${input.role})`
      : `Party Statement (${input.role})`;

  return {
    format: input.format,
    language: input.language,
    title,
    shopName: String(input.shopName || '').trim(),
    partyName: String(input.partyName || '').trim(),
    partyPhone: String(input.partyPhone || '').trim(),
    role: input.role,
    fromDate: from,
    toDate: to,
    openingBalancePaisa,
    totalDebitPaisa,
    totalCreditPaisa,
    closingBalancePaisa: running,
    rows,
  };
}
