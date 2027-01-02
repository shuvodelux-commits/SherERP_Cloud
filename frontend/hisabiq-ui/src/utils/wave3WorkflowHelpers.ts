/**
 * Wave 3 Pure Workflow Helpers (SB-W3-04a / Lane 2)
 * - Canonical Finance tx_type mapping (FINANCE_TRANSACTION_SPECS + legacy UI FinanceTransactionType aliases)
 * - Unified 7-Role Party Combined Ledger normalizer (ADR-007 zero cross-role netting, chronological intraday sorting)
 * - Finance Ledger hydration normalizer (0046 multi-leg + pre-0046 single-leg fallback)
 * - Payee Bulk Pay Due FIFO / manual integer-paisa allocator & strict deterministic leg slicer
 * - Party Statement model builder & A4 / 58mm / 80mm thermal formatters (EN & BN)
 * - Single-Owner auto-selector (Rule #7A)
 *
 * Pure zero-dependency TypeScript so it runs identically in Vite/React and Node tests.
 */

export type PartyRoleKey =
  | 'Customer'
  | 'Supplier'
  | 'Vendor'
  | 'Owner'
  | 'Lender'
  | 'Borrower'
  | 'Payee';

export const CANONICAL_PARTY_ROLES: readonly PartyRoleKey[] = [
  'Customer',
  'Supplier',
  'Vendor',
  'Owner',
  'Lender',
  'Borrower',
  'Payee',
] as const;

export type FinanceRoleType = 'Owner' | 'Lender' | 'Borrower';

export interface FinanceTransactionSpec {
  readonly uiLabel: string;
  readonly canonicalType: string;
  readonly roleType: FinanceRoleType;
  readonly direction: 'inflow' | 'outflow' | 'opening';
  readonly isOpening: boolean;
}

export const FINANCE_TRANSACTION_SPECS: readonly FinanceTransactionSpec[] = [
  { uiLabel: 'Capital', canonicalType: 'Owner Investment', roleType: 'Owner', direction: 'inflow', isOpening: false },
  { uiLabel: 'Owner Drawing', canonicalType: 'Owner Withdrawal', roleType: 'Owner', direction: 'outflow', isOpening: false },
  { uiLabel: 'Loan Taken', canonicalType: 'Loan Received', roleType: 'Lender', direction: 'inflow', isOpening: false },
  { uiLabel: 'Loan Repaid', canonicalType: 'Loan Repayment', roleType: 'Lender', direction: 'outflow', isOpening: false },
  { uiLabel: 'Loan Given', canonicalType: 'Borrower Loan', roleType: 'Borrower', direction: 'outflow', isOpening: false },
  { uiLabel: 'Loan Recovered', canonicalType: 'Borrower Repayment', roleType: 'Borrower', direction: 'inflow', isOpening: false },
  { uiLabel: 'Opening Owner Capital', canonicalType: 'Opening Owner Capital', roleType: 'Owner', direction: 'opening', isOpening: true },
  { uiLabel: 'Opening Loan', canonicalType: 'Opening Loan', roleType: 'Lender', direction: 'opening', isOpening: true },
  { uiLabel: 'Opening Borrower Loan', canonicalType: 'Opening Borrower Loan', roleType: 'Borrower', direction: 'opening', isOpening: true },
] as const;

const FINANCE_SPEC_LOOKUP = new Map<string, FinanceTransactionSpec>();
for (const spec of FINANCE_TRANSACTION_SPECS) {
  FINANCE_SPEC_LOOKUP.set(spec.uiLabel.toLowerCase(), spec);
  FINANCE_SPEC_LOOKUP.set(spec.canonicalType.toLowerCase(), spec);
}
FINANCE_SPEC_LOOKUP.set('owner capital', FINANCE_TRANSACTION_SPECS[0]!);
FINANCE_SPEC_LOOKUP.set('capital injection', FINANCE_TRANSACTION_SPECS[0]!);
FINANCE_SPEC_LOOKUP.set('drawing', FINANCE_TRANSACTION_SPECS[1]!);
FINANCE_SPEC_LOOKUP.set('loan repayment', FINANCE_TRANSACTION_SPECS[3]!);
// Existing HisabIQ UI FinanceTransactionType aliases (data/financeAccounts.ts)
FINANCE_SPEC_LOOKUP.set('owner credit', FINANCE_TRANSACTION_SPECS[0]!);
FINANCE_SPEC_LOOKUP.set('owner debit', FINANCE_TRANSACTION_SPECS[1]!);
FINANCE_SPEC_LOOKUP.set('lender credit', FINANCE_TRANSACTION_SPECS[2]!);
FINANCE_SPEC_LOOKUP.set('lender debit', FINANCE_TRANSACTION_SPECS[3]!);
FINANCE_SPEC_LOOKUP.set('borrower debit', FINANCE_TRANSACTION_SPECS[4]!);
FINANCE_SPEC_LOOKUP.set('borrower credit', FINANCE_TRANSACTION_SPECS[5]!);

export function resolveCanonicalFinanceTxSpec(inputType: string): FinanceTransactionSpec | null {
  const key = String(inputType || '').trim().toLowerCase();
  if (!key) return null;
  return FINANCE_SPEC_LOOKUP.get(key) ?? null;
}

export function isHistoricalOpeningFinanceType(inputType: string): boolean {
  const spec = resolveCanonicalFinanceTxSpec(inputType);
  return Boolean(spec?.isOpening);
}

export function toPaisa(amount: unknown): number {
  const n = Number(amount);
  if (!Number.isFinite(n)) return 0;
  return Math.round(n * 100);
}

export function fromPaisa(paisa: number): number {
  if (!Number.isFinite(paisa)) return 0;
  return Math.round(paisa) / 100;
}

export interface FinancePaymentLeg {
  readonly paymentId?: string;
  readonly method: string;
  readonly bankAccountId: string;
  readonly amountPaisa: number;
  readonly amount: number;
  readonly status: 'Active' | 'Reversed';
  readonly cashEntryId?: string;
  readonly bankEntryId?: string;
}

export interface NormalizedFinanceLedgerEntry {
  readonly financeId: string;
  readonly date: string;
  readonly personId: string;
  readonly partyId: string;
  readonly personName: string;
  readonly roleType: FinanceRoleType;
  readonly txType: string;
  readonly uiLabel: string;
  readonly isOpening: boolean;
  readonly amountPaisa: number;
  readonly amount: number;
  readonly paymentMethod: 'Cash' | 'Bank';
  readonly bankAccountId: string;
  readonly payments: readonly FinancePaymentLeg[];
  readonly reference: string;
  readonly notes: string;
  readonly status: 'Active' | 'Cancelled';
  readonly reversedAtMs: number;
  readonly reversalReason: string;
  readonly operationId: string;
}

export function normalizeFinanceLedgerEntries(
  rawPayload: unknown,
  options: { readonly includeCancelled?: boolean } = {},
): NormalizedFinanceLedgerEntry[] {
  const includeCancelled = Boolean(options.includeCancelled);
  const rows: Record<string, unknown>[] = Array.isArray(rawPayload)
    ? (rawPayload as Record<string, unknown>[])
    : Array.isArray((rawPayload as Record<string, unknown> | null)?.entries)
      ? (((rawPayload as Record<string, unknown>).entries) as Record<string, unknown>[])
      : Array.isArray((rawPayload as Record<string, unknown> | null)?.transactions)
        ? (((rawPayload as Record<string, unknown>).transactions) as Record<string, unknown>[])
        : Array.isArray((rawPayload as Record<string, unknown> | null)?.rows)
          ? (((rawPayload as Record<string, unknown>).rows) as Record<string, unknown>[])
          : [];

  const result: NormalizedFinanceLedgerEntry[] = [];
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    const financeId = String(row.financeId ?? row.finance_id ?? row.id ?? row['Finance ID'] ?? '').trim();
    if (!financeId) continue;

    const rawStatus = String(row.status ?? row.Status ?? 'Active').trim();
    const isCancelled = rawStatus.toLowerCase() === 'cancelled' || rawStatus.toLowerCase() === 'reversed' || rawStatus.toLowerCase() === 'voided';
    const status: 'Active' | 'Cancelled' = isCancelled ? 'Cancelled' : 'Active';
    if (!includeCancelled && status === 'Cancelled') continue;

    const rawType = String(row.txType ?? row.tx_type ?? row.type ?? row['Transaction Type'] ?? '').trim();
    const spec = resolveCanonicalFinanceTxSpec(rawType);
    const rawRole = String(row.roleType ?? row.role_type ?? row.role ?? spec?.roleType ?? 'Owner').trim();
    const roleType: FinanceRoleType =
      rawRole === 'Lender' || rawRole === 'Borrower' || rawRole === 'Owner' ? rawRole : (spec?.roleType ?? 'Owner');

    const amountPaisa =
      row.amountPaisa !== undefined && row.amountPaisa !== null
        ? Math.round(Number(row.amountPaisa) || 0)
        : row.amount_paisa !== undefined && row.amount_paisa !== null
          ? Math.round(Number(row.amount_paisa) || 0)
          : toPaisa(row.amount ?? row.Amount ?? 0);

    const rawMethod = String(row.paymentMethod ?? row.payment_method ?? row['Payment Method'] ?? 'Cash').trim();
    const paymentMethod: 'Cash' | 'Bank' = rawMethod.toLowerCase() === 'cash' ? 'Cash' : 'Bank';
    const bankAccountId = String(row.bankAccountId ?? row.bank_account_id ?? row['Bank Account ID'] ?? '').trim();

    let rawLegs: unknown[] = [];
    if (Array.isArray(row.payments)) {
      rawLegs = row.payments;
    } else if (typeof row.payments_json === 'string' && row.payments_json.trim()) {
      try {
        const parsed = JSON.parse(row.payments_json);
        if (Array.isArray(parsed)) rawLegs = parsed;
      } catch {
        rawLegs = [];
      }
    }

    const payments: FinancePaymentLeg[] = [];
    for (const legObj of rawLegs) {
      if (!legObj || typeof legObj !== 'object') continue;
      const leg = legObj as Record<string, unknown>;
      const legPaisa =
        leg.amountPaisa !== undefined && leg.amountPaisa !== null
          ? Math.round(Number(leg.amountPaisa) || 0)
          : leg.amount_paisa !== undefined && leg.amount_paisa !== null
            ? Math.round(Number(leg.amount_paisa) || 0)
            : toPaisa(leg.amount ?? 0);
      if (legPaisa <= 0) continue;
      const legStatusRaw = String(leg.status ?? (status === 'Cancelled' ? 'Reversed' : 'Active')).trim().toLowerCase();
      payments.push({
        paymentId: String(leg.paymentId ?? leg.payment_id ?? '').trim() || undefined,
        method: String(leg.method ?? paymentMethod).trim() || 'Cash',
        bankAccountId: String(leg.bankAccountId ?? leg.bank_account_id ?? '').trim(),
        amountPaisa: legPaisa,
        amount: fromPaisa(legPaisa),
        status: legStatusRaw === 'reversed' || legStatusRaw === 'cancelled' ? 'Reversed' : 'Active',
        cashEntryId: String(leg.cashEntryId ?? leg.cash_entry_id ?? '').trim() || undefined,
        bankEntryId: String(leg.bankEntryId ?? leg.bank_entry_id ?? '').trim() || undefined,
      });
    }

    // Pre-0046 legacy single-leg fallback when no owner_finance_payments legs exist and not an opening row
    if (payments.length === 0 && !spec?.isOpening && amountPaisa > 0) {
      payments.push({
        method: paymentMethod,
        bankAccountId: paymentMethod === 'Bank' ? bankAccountId : '',
        amountPaisa,
        amount: fromPaisa(amountPaisa),
        status: status === 'Cancelled' ? 'Reversed' : 'Active',
      });
    }

    result.push({
      financeId,
      date: String(row.date ?? row.txDate ?? row.tx_date ?? row.Date ?? '').slice(0, 10),
      personId: String(row.personId ?? row.person_id ?? row['Person ID'] ?? '').trim(),
      partyId: String(row.partyId ?? row.party_id ?? '').trim(),
      personName: String(row.personName ?? row.person_name ?? row['Person Name'] ?? '').trim(),
      roleType,
      txType: spec?.canonicalType ?? rawType,
      uiLabel: spec?.uiLabel ?? rawType,
      isOpening: Boolean(spec?.isOpening),
      amountPaisa,
      amount: fromPaisa(amountPaisa),
      paymentMethod,
      bankAccountId,
      payments,
      reference: String(row.reference ?? row.reference_text ?? row.Reference ?? '').trim(),
      notes: String(row.notes ?? row.notes_text ?? row.Notes ?? '').trim(),
      status,
      reversedAtMs: Math.max(0, Math.round(Number(row.reversedAtMs ?? row.reversed_at_ms ?? 0) || 0)),
      reversalReason: String(row.reversalReason ?? row.reversal_reason ?? '').trim(),
      operationId: String(row.operationId ?? row.operation_id ?? '').trim(),
    });
  }

  return result;
}

export interface NormalizedPartyLedgerEntry {
  readonly id: string;
  readonly role: PartyRoleKey;
  readonly date: string;
  readonly reference: string;
  readonly type: string;
  readonly details: string;
  readonly debitPaisa: number;
  readonly creditPaisa: number;
  readonly deltaPaisa: number;
  readonly runningBalancePaisa: number;
  readonly status: 'Active' | 'Cancelled';
  readonly isCancelled: boolean;
  readonly sequence?: number;
  readonly createdAtMs?: number;
  readonly settlementId?: string;
  readonly paymentId?: string;
  readonly expenseId?: string;
}

export interface NormalizedRoleLedger {
  readonly role: PartyRoleKey;
  readonly openingBalancePaisa: number;
  readonly periodDebitPaisa: number;
  readonly periodCreditPaisa: number;
  readonly closingBalancePaisa: number;
  readonly entries: readonly NormalizedPartyLedgerEntry[];
}

export interface NormalizedPartyCombinedLedger {
  readonly partyId: string;
  readonly displayName: string;
  readonly activeRoles: readonly PartyRoleKey[];
  readonly roleLedgers: Readonly<Partial<Record<PartyRoleKey, NormalizedRoleLedger>>>;
  /** Chronological timeline across all roles — strictly NO cross-role net balance (ADR-007). */
  readonly allActivityTimeline: readonly NormalizedPartyLedgerEntry[];
}

function normalizePartyRole(raw: unknown): PartyRoleKey | null {
  const s = String(raw || '').trim().toLowerCase();
  const match = CANONICAL_PARTY_ROLES.find((r) => r.toLowerCase() === s);
  return match ?? null;
}

function isEntryCancelled(rawStatus: unknown): boolean {
  const s = String(rawStatus ?? 'Active').trim().toLowerCase();
  return s === 'cancelled' || s === 'reversed' || s === 'voided' || s === 'deleted';
}

function parseOptionalOrderNumber(raw: unknown): number | undefined {
  if (raw === undefined || raw === null || raw === '') return undefined;
  const n = Number(raw);
  return Number.isFinite(n) ? n : undefined;
}

/**
 * Strictly transitive chronological sorter for ledger entries:
 * 1. Date (`YYYY-MM-DD`) ascending.
 * 2. Within the same date, orders by `createdAtMs` (if all entries on that date provide it),
 *    then by `sequence` (if all entries on that date provide it), and finally preserves
 *    stable original input order (never alphabetical ID tie-breaking that would invert
 *    e.g. `EPAY-001` before `EXP-001`).
 */
function sortChronologicallyStable<T>(
  items: readonly T[],
  metaOf: (item: T) => { readonly date: string; readonly sequence?: number; readonly createdAtMs?: number },
): T[] {
  interface IndexedItem {
    readonly item: T;
    readonly index: number;
    readonly date: string;
    readonly sequence?: number;
    readonly createdAtMs?: number;
  }

  const buckets = new Map<string, IndexedItem[]>();
  for (let index = 0; index < items.length; index += 1) {
    const item = items[index]!;
    const meta = metaOf(item);
    const date = meta.date;
    let bucket = buckets.get(date);
    if (!bucket) {
      bucket = [];
      buckets.set(date, bucket);
    }
    bucket.push({
      item,
      index,
      date,
      sequence: meta.sequence,
      createdAtMs: meta.createdAtMs,
    });
  }

  const sortedDates = [...buckets.keys()].sort((a, b) => a.localeCompare(b));
  const ordered: T[] = [];

  for (const date of sortedDates) {
    const bucket = buckets.get(date)!;
    const allHaveCreatedAt = bucket.every((entry) => entry.createdAtMs !== undefined);
    const allHaveSequence = bucket.every((entry) => entry.sequence !== undefined);

    bucket.sort((a, b) => {
      if (allHaveCreatedAt && a.createdAtMs !== b.createdAtMs) {
        return a.createdAtMs! - b.createdAtMs!;
      }
      if (allHaveSequence && a.sequence !== b.sequence) {
        return a.sequence! - b.sequence!;
      }
      return a.index - b.index;
    });

    for (const entry of bucket) {
      ordered.push(entry.item);
    }
  }

  return ordered;
}

export function normalizePartyCombinedLedgerResponse(
  rawResponse: unknown,
  options: { readonly includeCancelled?: boolean } = {},
): NormalizedPartyCombinedLedger {
  const includeCancelled = Boolean(options.includeCancelled);
  const root = (rawResponse && typeof rawResponse === 'object' ? rawResponse : {}) as Record<string, unknown>;
  const data = (root.data && typeof root.data === 'object' ? root.data : root) as Record<string, unknown>;

  const partyId = String(data.partyId ?? data.party_id ?? '').trim();
  const displayName = String(data.displayName ?? data.display_name ?? data.name ?? '').trim();

  const rawRoleLedgers = (data.roleLedgers && typeof data.roleLedgers === 'object'
    ? data.roleLedgers
    : {}) as Record<string, Record<string, unknown>>;

  const roleLedgers: Partial<Record<PartyRoleKey, NormalizedRoleLedger>> = {};
  const allTimeline: NormalizedPartyLedgerEntry[] = [];
  const roleSet = new Set<PartyRoleKey>();

  for (const [roleKeyRaw, bucket] of Object.entries(rawRoleLedgers)) {
    const role = normalizePartyRole(roleKeyRaw);
    if (!role || !bucket || typeof bucket !== 'object') continue;
    roleSet.add(role);

    const openingBalancePaisa =
      bucket.openingBalancePaisa !== undefined
        ? Math.round(Number(bucket.openingBalancePaisa) || 0)
        : toPaisa(bucket.openingBalance ?? 0);

    const rawEntries = Array.isArray(bucket.entries) ? (bucket.entries as Record<string, unknown>[]) : [];
    const sorted = sortChronologicallyStable(rawEntries, (item) => ({
      date: String(item.date ?? item.txDate ?? '').slice(0, 10),
      sequence: parseOptionalOrderNumber(item.sequence ?? item.seq),
      createdAtMs: parseOptionalOrderNumber(item.createdAtMs ?? item.created_at_ms),
    }));

    let running = openingBalancePaisa;
    let periodDebitPaisa = 0;
    let periodCreditPaisa = 0;
    const normalizedEntries: NormalizedPartyLedgerEntry[] = [];

    for (const item of sorted) {
      const cancelled = isEntryCancelled(item.status);
      if (!includeCancelled && cancelled) continue;

      const debitPaisa =
        item.debitPaisa !== undefined ? Math.round(Number(item.debitPaisa) || 0) : toPaisa(item.debit ?? 0);
      const creditPaisa =
        item.creditPaisa !== undefined ? Math.round(Number(item.creditPaisa) || 0) : toPaisa(item.credit ?? 0);
      const effectiveDelta = cancelled ? 0 : debitPaisa - creditPaisa;
      if (!cancelled) {
        periodDebitPaisa += debitPaisa;
        periodCreditPaisa += creditPaisa;
        running += effectiveDelta;
      }

      const sequence = parseOptionalOrderNumber(item.sequence ?? item.seq);
      const createdAtMs = parseOptionalOrderNumber(item.createdAtMs ?? item.created_at_ms);

      const entry: NormalizedPartyLedgerEntry = {
        id: String(item.id ?? item.entryId ?? `${role}-${normalizedEntries.length + 1}`),
        role,
        date: String(item.date ?? item.txDate ?? '').slice(0, 10),
        reference: String(item.reference ?? item.ref ?? '').trim(),
        type: String(item.type ?? item.txType ?? '').trim(),
        details: String(item.details ?? item.description ?? item.notes ?? '').trim(),
        debitPaisa,
        creditPaisa,
        deltaPaisa: effectiveDelta,
        runningBalancePaisa: running,
        status: cancelled ? 'Cancelled' : 'Active',
        isCancelled: cancelled,
        ...(sequence !== undefined ? { sequence } : {}),
        ...(createdAtMs !== undefined ? { createdAtMs } : {}),
        settlementId: String(item.settlementId ?? item.settlement_id ?? '').trim() || undefined,
        paymentId: String(item.paymentId ?? item.payment_id ?? '').trim() || undefined,
        expenseId: String(item.expenseId ?? item.expense_id ?? '').trim() || undefined,
      };
      normalizedEntries.push(entry);
      allTimeline.push(entry);
    }

    roleLedgers[role] = {
      role,
      openingBalancePaisa,
      periodDebitPaisa,
      periodCreditPaisa,
      closingBalancePaisa: running,
      entries: normalizedEntries,
    };
  }

  const orderedTimeline = sortChronologicallyStable(allTimeline, (entry) => ({
    date: entry.date,
    sequence: entry.sequence,
    createdAtMs: entry.createdAtMs,
  }));

  const activeRoles = CANONICAL_PARTY_ROLES.filter((r) => roleSet.has(r));

  return {
    partyId,
    displayName,
    activeRoles,
    roleLedgers,
    allActivityTimeline: orderedTimeline,
  };
}

export interface OpenPayeeExpenseVoucher {
  readonly expenseId: string;
  readonly date: string;
  readonly duePaisa: number;
  readonly reference?: string;
}

export interface PayeeBulkAllocationRow {
  readonly expenseId: string;
  readonly allocatedPaisa: number;
  readonly remainingDuePaisa: number;
}

export interface PayeeBulkAllocationResult {
  readonly mode: 'fifo' | 'manual';
  readonly requestedPaisa: number;
  readonly totalAllocatedPaisa: number;
  readonly unallocatedPaisa: number;
  readonly allocations: readonly PayeeBulkAllocationRow[];
}

/**
 * Exact integer-paisa allocator for Payee Bulk Pay Due (Rule #3A):
 * - Default FIFO (oldest unpaid EXP- voucher first, tie-broken by expenseId).
 * - Optional manual overrides (Map/Record of expenseId -> desired paisa), clamped to [0, duePaisa] and total lump sum.
 */
export function allocatePayeeBulkPayDue(
  vouchers: readonly OpenPayeeExpenseVoucher[],
  totalPaymentPaisa: number,
  manualOverrides?: Readonly<Record<string, number>> | null,
): PayeeBulkAllocationResult {
  const budget = Math.max(0, Math.round(Number(totalPaymentPaisa) || 0));
  const openSorted = [...vouchers]
    .filter((v) => v && v.expenseId && Math.round(Number(v.duePaisa) || 0) > 0)
    .sort((a, b) => {
      const da = String(a.date || '').slice(0, 10);
      const db = String(b.date || '').slice(0, 10);
      if (da !== db) return da.localeCompare(db);
      return a.expenseId.localeCompare(b.expenseId);
    });

  const hasManual = Boolean(manualOverrides && Object.keys(manualOverrides).length > 0);
  let remaining = budget;
  const allocations: PayeeBulkAllocationRow[] = [];

  for (const v of openSorted) {
    const due = Math.round(Number(v.duePaisa) || 0);
    let desired = 0;
    if (hasManual && manualOverrides) {
      const rawOverride = manualOverrides[v.expenseId];
      desired = rawOverride === undefined ? 0 : Math.max(0, Math.round(Number(rawOverride) || 0));
    } else {
      desired = due;
    }
    const allocated = Math.min(due, desired, remaining);
    remaining -= allocated;
    if (allocated > 0) {
      allocations.push({
        expenseId: v.expenseId,
        allocatedPaisa: allocated,
        remainingDuePaisa: due - allocated,
      });
    }
  }

  const totalAllocatedPaisa = budget - remaining;
  return {
    mode: hasManual ? 'manual' : 'fifo',
    requestedPaisa: budget,
    totalAllocatedPaisa,
    unallocatedPaisa: remaining,
    allocations,
  };
}

export interface PayeeBulkPaymentInput {
  readonly method: string;
  readonly bankAccountId?: string;
  readonly amountPaisa: number;
}

export interface SlicedPayeeBulkLeg {
  readonly legIndex: number;
  readonly expenseId: string;
  readonly method: string;
  readonly bankAccountId: string;
  readonly amountPaisa: number;
  /** Raw operation_id attached ONLY to leg #0 to honor 0045 UNIQUE INDEX idx_owner_expense_payments_operation_id (Rule #24A). */
  readonly operationId: string | null;
}

/**
 * Deterministically slices multi-leg payments across allocated vouchers (Rule #24A).
 * Throws a RangeError if any amount is negative or if sum(payments) !== sum(allocations)
 * (never silently truncates money). Attaches raw operationId ONLY on leg #0.
 */
export function slicePayeeBulkPaymentsDeterministically(
  allocations: readonly PayeeBulkAllocationRow[],
  payments: readonly PayeeBulkPaymentInput[],
  operationId: string,
): SlicedPayeeBulkLeg[] {
  const cleanOpId = String(operationId || '').trim() || null;

  const allocQueue: Array<{ expenseId: string; remaining: number }> = [];
  let totalAllocatedPaisa = 0;
  for (const a of allocations) {
    const amt = Math.round(Number(a.allocatedPaisa) || 0);
    if (amt < 0) {
      throw new RangeError(`Payee bulk allocation for ${a.expenseId} cannot be negative (${amt} paisa).`);
    }
    if (amt > 0) {
      allocQueue.push({ expenseId: a.expenseId, remaining: amt });
      totalAllocatedPaisa += amt;
    }
  }

  const payQueue: Array<{ method: string; bankAccountId: string; remaining: number }> = [];
  let totalPaymentsPaisa = 0;
  for (const p of payments) {
    const amt = Math.round(Number(p.amountPaisa) || 0);
    if (amt < 0) {
      throw new RangeError(`Payee bulk payment leg (${p.method}) cannot be negative (${amt} paisa).`);
    }
    if (amt > 0) {
      payQueue.push({
        method: String(p.method || 'Cash').trim() || 'Cash',
        bankAccountId: String(p.bankAccountId || '').trim(),
        remaining: amt,
      });
      totalPaymentsPaisa += amt;
    }
  }

  if (totalPaymentsPaisa !== totalAllocatedPaisa) {
    throw new RangeError(
      `Payee bulk payment total (${totalPaymentsPaisa} paisa) must equal allocated voucher total (${totalAllocatedPaisa} paisa).`,
    );
  }

  const legs: SlicedPayeeBulkLeg[] = [];
  let ai = 0;
  let pi = 0;

  while (ai < allocQueue.length && pi < payQueue.length) {
    const alloc = allocQueue[ai]!;
    const pay = payQueue[pi]!;
    const take = Math.min(alloc.remaining, pay.remaining);
    if (take > 0) {
      legs.push({
        legIndex: legs.length,
        expenseId: alloc.expenseId,
        method: pay.method,
        bankAccountId: pay.bankAccountId,
        amountPaisa: take,
        operationId: legs.length === 0 ? cleanOpId : null,
      });
      alloc.remaining -= take;
      pay.remaining -= take;
    }
    if (alloc.remaining <= 0) ai += 1;
    if (pay.remaining <= 0) pi += 1;
  }

  return legs;
}

export interface PartyStatementModel {
  readonly shopName: string;
  readonly partyId: string;
  readonly partyName: string;
  readonly role: PartyRoleKey;
  readonly language: 'en' | 'bn';
  readonly fromDate: string;
  readonly toDate: string;
  readonly openingBalancePaisa: number;
  readonly periodDebitPaisa: number;
  readonly periodCreditPaisa: number;
  readonly closingBalancePaisa: number;
  /** Strictly Active-only rows (cancelled/reversed are ALWAYS excluded from printed statements per Rule #13A). */
  readonly rows: readonly NormalizedPartyLedgerEntry[];
}

export function buildPartyStatementModel(params: {
  readonly shopName: string;
  readonly partyId: string;
  readonly partyName: string;
  readonly role: PartyRoleKey;
  readonly language: 'en' | 'bn';
  readonly fromDate: string;
  readonly toDate: string;
  readonly openingBalanceBeforeAllPaisa: number;
  readonly entries: readonly NormalizedPartyLedgerEntry[];
}): PartyStatementModel {
  const from = String(params.fromDate || '').slice(0, 10);
  const to = String(params.toDate || '').slice(0, 10);

  const activeFiltered = params.entries.filter(
    (e) => !e.isCancelled && e.status === 'Active' && e.role === params.role,
  );
  const activeSorted = sortChronologicallyStable(activeFiltered, (e) => ({
    date: e.date,
    sequence: e.sequence,
    createdAtMs: e.createdAtMs,
  }));

  let openingBalancePaisa = Math.round(Number(params.openingBalanceBeforeAllPaisa) || 0);
  let periodDebitPaisa = 0;
  let periodCreditPaisa = 0;
  const rows: NormalizedPartyLedgerEntry[] = [];

  for (const e of activeSorted) {
    const delta = e.debitPaisa - e.creditPaisa;
    if (from && e.date && e.date < from) {
      openingBalancePaisa += delta;
      continue;
    }
    if (to && e.date && e.date > to) {
      continue;
    }
    periodDebitPaisa += e.debitPaisa;
    periodCreditPaisa += e.creditPaisa;
    const runningBalancePaisa = openingBalancePaisa + periodDebitPaisa - periodCreditPaisa;
    rows.push({
      ...e,
      deltaPaisa: delta,
      runningBalancePaisa,
    });
  }

  return {
    shopName: String(params.shopName || '').trim(),
    partyId: params.partyId,
    partyName: params.partyName,
    role: params.role,
    language: params.language,
    fromDate: from,
    toDate: to,
    openingBalancePaisa,
    periodDebitPaisa,
    periodCreditPaisa,
    closingBalancePaisa: openingBalancePaisa + periodDebitPaisa - periodCreditPaisa,
    rows,
  };
}

function formatTakaPlain(paisa: number): string {
  const sign = paisa < 0 ? '-' : '';
  const abs = Math.abs(Math.round(paisa));
  const whole = Math.floor(abs / 100);
  const frac = abs % 100;
  return frac === 0 ? `${sign}৳${whole}` : `${sign}৳${whole}.${String(frac).padStart(2, '0')}`;
}

/**
 * Compact 58mm / 80mm thermal statement lines (Rule #17A):
 * Shop header, Party & Role, Date Range, Opening, compact line list (Date · Ref · +/-Amount), Closing Balance.
 */
export function formatPartyStatementThermalLines(
  model: PartyStatementModel,
  paperWidth: '58mm' | '80mm' = '58mm',
): string[] {
  const isBn = model.language === 'bn';
  const sep = paperWidth === '58mm' ? '------------------------' : '--------------------------------';
  const lines: string[] = [];
  if (model.shopName) lines.push(model.shopName);
  lines.push(`${model.partyName} (${model.role})`);
  lines.push(`${model.fromDate || 'Start'} .. ${model.toDate || 'Today'}`);
  lines.push(sep);
  lines.push(`${isBn ? 'প্রারম্ভিক জের' : 'Opening'}: ${formatTakaPlain(model.openingBalancePaisa)}`);
  for (const r of model.rows) {
    const sign = r.deltaPaisa >= 0 ? '+' : '-';
    const amt = formatTakaPlain(Math.abs(r.deltaPaisa));
    const refPart = r.reference || r.type || r.id;
    lines.push(`${r.date} · ${refPart} · ${sign}${amt}`);
  }
  lines.push(sep);
  lines.push(`${isBn ? 'সমাপনী জের' : 'Closing'}: ${formatTakaPlain(model.closingBalancePaisa)}`);
  return lines;
}

export interface OwnerPartyOption {
  readonly id: string;
  readonly name: string;
  readonly status?: string;
}

/**
 * Rule #7A: Auto-select sole active Owner when shop has exactly 1 active Owner;
 * otherwise return null so multi-partner shops explicitly pick Partner A vs Partner B.
 */
export function resolveAutoSelectedOwner(owners: readonly OwnerPartyOption[]): OwnerPartyOption | null {
  const active = owners.filter((o) => o && o.id && String(o.status ?? 'Active').toLowerCase() === 'active');
  return active.length === 1 ? active[0]! : null;
}
