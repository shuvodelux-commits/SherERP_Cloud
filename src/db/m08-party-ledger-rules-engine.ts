/**
 * M08 Party Ledger Rules Engine (SB-PARTY-02 — Strict Erasable TypeScript).
 *
 * Implements all locked Round 1 + Round 2 Party Ledger business rules:
 * - 7-Role Selectable Combined Running Balance & color-coded direction badges (1A, R2-1A, R2-2A)
 * - Non-cash Contra / Offset + Owner Equity / Payee protection + atomic Void (R2-3A)
 * - Multi-method Split Customer & Supplier receipts + Hybrid Manual/FIFO bill allocation (4A, 7A)
 * - Settlement Discount / Waiver under same voucher reference + Overpayment Advance toggle (5A, R2-4A, 6A)
 * - Atomic Edit & Void for Party receipts + Closed Cash Session cash-delta booking (10A, 11A)
 * - Cheque immediate due reduction + Clear + atomic Bounce reversal (R2-6B)
 * - Permission-gated Opening Balance edit with mandatory reason & audit (2A) + zero-balance Archive (3A)
 * - Manual Adjustment & Bad Debt Write-Off with zero Cash/Bank impact (13A)
 * - Backdated chronological B/F statements, Clean Customer View (R2-7A, zero "Invoice"),
 *   and Universal View/Edit/Delete Day-Window RBAC with server-side B/F rollup (12A, 14A, R2-8A, R2-9A)
 *
 * Security & D1 invariants:
 * - Pre-auth SQL gate BEFORE reading sensitive party/cheque/due state (zero PII/status oracles).
 * - SQL-time shop_identity + Owner/Staff auth check inside every mutation batch.
 * - Inline awaited D1 terminal calls (Run 2 static await-safety compliant).
 * - Deterministic atomic void-lock CAS preventing concurrent double-void TOCTOU races.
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
import {
  PARTY_ROLES,
  readOwnerPartyDetail,
  readOwnerPartyRoleLedger,
} from './m03-owner-parties-read.ts';
import {
  isUnifiedPartyId,
  resolvePartyRoleSourceId,
} from './m03-owner-party-id-resolver.ts';

export type PartyRoleName =
  | 'Customer'
  | 'Supplier'
  | 'Vendor'
  | 'Lender'
  | 'Borrower'
  | 'Payee'
  | 'Owner';

export const DEFAULT_COMBINED_PARTY_ROLES: readonly PartyRoleName[] = Object.freeze([
  'Customer',
  'Supplier',
  'Vendor',
  'Lender',
  'Borrower',
]);

export const EQUITY_OR_EXPENSE_ROLES: ReadonlySet<string> = new Set(['Owner', 'Payee']);
const ROLE_SET: ReadonlySet<string> = new Set(PARTY_ROLES);
function isPartyRoleName(value: string): value is PartyRoleName {
  return ROLE_SET.has(value);
}
const PARTY_ID_RE = /^PTY-(?:CUS-)?[0-9]{6,}$/;
const CUS_ID_RE = /^CUS-[0-9]{6,}$/;
const SUP_ID_RE = /^SUP-[0-9]{6,}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const OP_RE = /^[A-Za-z0-9_-]{8,64}$/;
const ID_RE = /^[A-Za-z0-9_-]{4,64}$/;
const MAX_PAISA = 1_000_000_000_000;

interface PartyRuleDbRow {
  readonly [key: string]: unknown;
  readonly ok?: number;
  readonly allowed?: number;
  readonly value?: unknown;
  readonly sequence?: number;
  readonly entry_id?: string;
  readonly customer_id?: string;
  readonly supplier_id?: string;
  readonly party_id?: string;
  readonly payment_id?: string;
  readonly voucher_id?: string;
  readonly operation_id?: string;
  readonly entry_date?: string;
  readonly entry_type?: string;
  readonly debit_paisa?: number;
  readonly credit_paisa?: number;
  readonly discount_paisa?: number;
  readonly amount_paisa?: number;
  readonly paid_paisa?: number;
  readonly due_paisa?: number;
  readonly current_due_paisa?: number;
  readonly opening_paisa?: number;
  readonly signed_opening_paisa?: number;
  readonly net_paisa?: number;
  readonly payment_method?: string;
  readonly bank_account_id?: string;
  readonly payments_json?: string;
  readonly allocations_json?: string;
  readonly excess_advance_paisa?: number;
  readonly invoice_id?: string;
  readonly purchase_id?: string;
  readonly sale_date?: string;
  readonly purchase_date?: string;
  readonly paid_date?: string;
  readonly notes_text?: string;
  readonly status?: string;
  readonly cash_sequence?: number;
  readonly account_id?: string;
  readonly account_name?: string;
  readonly cheque_id?: string;
  readonly direction?: string;
  readonly cheque_number?: string;
  readonly bank_name?: string;
  readonly party_name?: string;
  readonly deposit_account_id?: string;
  readonly deposit_account_name?: string;
  readonly bank_entry_id?: string;
  readonly contra_id?: string;
  readonly receivable_role?: string;
  readonly payable_role?: string;
  readonly customer_entry_id?: string;
  readonly vendor_entry_id?: string;
  readonly finance_tx_id?: string;
  readonly adjustment_id?: string;
  readonly role?: string;
  readonly adjustment_type?: string;
  readonly linked_entry_id?: string;
  readonly source_id?: string;
  readonly ledger_entry_id?: string;
  readonly due_applied?: number;
  readonly payable_paisa?: number;
  readonly receivable_paisa?: number;
  readonly created_at_ms?: number;
  readonly updated_at_ms?: number;
  readonly target_id?: string;
}

export interface RoleBalanceInput {
  readonly role: string;
  readonly receivablePaisa: number;
  readonly payablePaisa: number;
}

export interface CombinedBalanceSummary {
  readonly selectedRoles: readonly PartyRoleName[];
  readonly totalReceivablePaisa: number;
  readonly totalPayablePaisa: number;
  readonly netPaisa: number;
  readonly absNetPaisa: number;
  readonly direction: 'receivable' | 'payable' | 'settled';
  readonly tone: 'receivable' | 'payable' | 'neutral';
  readonly labelEn: string;
  readonly labelBn: string;
  readonly formulaText: string;
  readonly includesEquityOrExpenseRole: boolean;
}

export interface OpenBillCandidate {
  readonly billId: string;
  readonly date: string;
  readonly duePaisa: number;
}

export interface BillAllocationEntry {
  readonly billId: string;
  readonly amountPaisa: number;
}

export interface HybridAllocationPlan {
  readonly mode: 'fifo' | 'manual';
  readonly allocations: readonly BillAllocationEntry[];
  readonly allocatedTotalPaisa: number;
  readonly excessPaisa: number;
}

export interface ParsedSplitPaymentLeg {
  readonly method: string;
  readonly bankAccountId: string;
  readonly accountLabel: string;
  readonly amountPaisa: number;
}

export interface StaffSessionWindowLike {
  readonly authenticated?: boolean;
  readonly role?: string;
  readonly permissions?: Readonly<Record<string, unknown>>;
  readonly userOverrides?: Readonly<Record<string, unknown>>;
}

export interface StatementLedgerEntryInput {
  readonly entryId: string;
  readonly date: string;
  readonly role?: string;
  readonly kind: string;
  readonly reference: string;
  readonly debitPaisa: number;
  readonly creditPaisa: number;
  readonly paidCashOrBankPaisa?: number;
  readonly discountPaisa?: number;
  readonly paymentMethod?: string;
  readonly notes?: string;
  readonly status?: string;
  readonly internalOnly?: boolean;
  readonly settlementId?: string;
  readonly paymentId?: string;
  readonly expenseId?: string;
}

function cleanText(value: unknown, maxLen: number): string | null {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string') return null;
  const s = value.trim();
  if (s.length > maxLen || /[\u0000-\u001f\u007f]/.test(s)) return null;
  return s;
}

function toPaisa(value: unknown, { allowZero = true }: { readonly allowZero?: boolean } = {}): number | null {
  if (value === undefined || value === null || value === '') return allowZero ? 0 : null;
  const n = typeof value === 'number' ? value : Number(String(value).trim());
  if (!Number.isFinite(n) || n < 0) return null;
  const paisa = Math.round(n * 100);
  if (!Number.isSafeInteger(paisa) || paisa > MAX_PAISA) return null;
  if (!allowZero && paisa <= 0) return null;
  return paisa;
}

function paisaToTk(paisa: unknown): number {
  return Math.round(Number(paisa || 0)) / 100;
}

function formatTk(paisa: number): string {
  const abs = Math.abs(Math.round(paisa));
  return `৳${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, '0')}`;
}

function isCashMethod(method: unknown): boolean {
  const m = String(method || '').trim().toLowerCase();
  return !m || m === 'cash';
}

function formatActorId(ownerSubject: unknown, isStaff: boolean): string {
  const raw = String(ownerSubject || (isStaff ? 'staff' : 'owner')).replace(/^(?:google|staff):/, '');
  return (isStaff ? 'staff:' : 'google:') + raw;
}

function isoDateDaysBefore(todayIso: string, days: number): string {
  const d = new Date(`${todayIso}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return todayIso;
  d.setUTCDate(d.getUTCDate() - Math.max(0, Math.trunc(days)));
  return d.toISOString().slice(0, 10);
}

function diffDaysIso(olderIso: string, newerIso: string): number | null {
  if (!DATE_RE.test(olderIso) || !DATE_RE.test(newerIso)) return null;
  const a = Date.parse(`${olderIso}T00:00:00Z`);
  const b = Date.parse(`${newerIso}T00:00:00Z`);
  if (Number.isNaN(a) || Number.isNaN(b)) return null;
  return Math.floor((b - a) / 86_400_000);
}

// ============================================================================
// 1. PURE BUSINESS LOGIC HELPERS (UNIT-TESTABLE & SHARED WITH ROUTES/UI)
// ============================================================================

/**
 * Rules 1A, R2-1A, R2-2A:
 * Computes live selectable multi-role combined balance across any subset of the 7 roles.
 * Default Select All checks the 5 trading/debt roles and leaves Owner/Payee unchecked.
 */
export function computePartyCombinedBalance(
  roleBalances: readonly RoleBalanceInput[],
  requestedRoles?: readonly string[] | null,
): CombinedBalanceSummary {
  const availableMap = new Map<PartyRoleName, RoleBalanceInput>();
  for (const rb of roleBalances) {
    if (ROLE_SET.has(rb.role)) {
      availableMap.set(rb.role as PartyRoleName, rb);
    }
  }

  let selectedRoles: PartyRoleName[];
  if (Array.isArray(requestedRoles) && requestedRoles.length > 0) {
    const wanted = new Set(requestedRoles.filter((r) => ROLE_SET.has(r)));
    selectedRoles = PARTY_ROLES.filter(
      (r) => wanted.has(r) && availableMap.has(r as PartyRoleName),
    ) as PartyRoleName[];
  } else {
    selectedRoles = DEFAULT_COMBINED_PARTY_ROLES.filter((r) => availableMap.has(r));
  }

  let totalReceivablePaisa = 0;
  let totalPayablePaisa = 0;
  let includesEquityOrExpenseRole = false;

  for (const role of selectedRoles) {
    if (EQUITY_OR_EXPENSE_ROLES.has(role)) includesEquityOrExpenseRole = true;
    const rb = availableMap.get(role);
    if (!rb) continue;
    totalReceivablePaisa += Math.max(0, Math.round(Number(rb.receivablePaisa || 0)));
    totalPayablePaisa += Math.max(0, Math.round(Number(rb.payablePaisa || 0)));
  }

  const netPaisa = totalReceivablePaisa - totalPayablePaisa;
  const absNetPaisa = Math.abs(netPaisa);
  const direction: 'receivable' | 'payable' | 'settled' =
    netPaisa > 0 ? 'receivable' : netPaisa < 0 ? 'payable' : 'settled';
  const tone: 'receivable' | 'payable' | 'neutral' =
    direction === 'receivable' ? 'receivable' : direction === 'payable' ? 'payable' : 'neutral';

  const labelEn =
    direction === 'receivable'
      ? `You will receive ${formatTk(absNetPaisa)}`
      : direction === 'payable'
        ? `You will pay ${formatTk(absNetPaisa)}`
        : 'Settled ৳0.00';
  const labelBn =
    direction === 'receivable'
      ? `আপনি পাবেন ${formatTk(absNetPaisa)}`
      : direction === 'payable'
        ? `আপনি দেবেন ${formatTk(absNetPaisa)}`
        : 'হিসাব পরিশোধিত ৳0.00';

  return {
    selectedRoles,
    totalReceivablePaisa,
    totalPayablePaisa,
    netPaisa,
    absNetPaisa,
    direction,
    tone,
    labelEn,
    labelBn,
    formulaText: `Receivable ${formatTk(totalReceivablePaisa)} − Payable ${formatTk(totalPayablePaisa)}`,
    includesEquityOrExpenseRole,
  };
}

/**
 * Rule 4A & 6A: Hybrid Invoice/Bill allocation (explicit manual pick OR oldest-first FIFO).
 */
export function planHybridBillAllocation(
  openBills: readonly OpenBillCandidate[],
  totalAppliedPaisa: number,
  manualAllocations?: readonly { readonly billId: string; readonly amountPaisa: number }[] | null,
): HybridAllocationPlan {
  const budget = Math.max(0, Math.round(Number(totalAppliedPaisa || 0)));
  const byId = new Map<string, OpenBillCandidate>();
  for (const b of openBills) {
    if (b.billId && b.duePaisa > 0) byId.set(b.billId, b);
  }

  const allocations: BillAllocationEntry[] = [];
  let remaining = budget;

  if (Array.isArray(manualAllocations) && manualAllocations.length > 0) {
    const used = new Map<string, number>();
    for (const m of manualAllocations) {
      if (remaining <= 0) break;
      const target = byId.get(m.billId);
      if (!target) continue;
      const already = used.get(m.billId) || 0;
      const maxForBill = Math.max(0, target.duePaisa - already);
      const req = Math.max(0, Math.round(Number(m.amountPaisa || 0)));
      const take = Math.min(remaining, maxForBill, req);
      if (take <= 0) continue;
      used.set(m.billId, already + take);
      allocations.push({ billId: m.billId, amountPaisa: take });
      remaining -= take;
    }
    return {
      mode: 'manual',
      allocations,
      allocatedTotalPaisa: budget - remaining,
      excessPaisa: remaining,
    };
  }

  const fifoSorted = [...byId.values()].sort((a, b) => {
    const d = a.date.localeCompare(b.date);
    return d !== 0 ? d : a.billId.localeCompare(b.billId);
  });

  for (const bill of fifoSorted) {
    if (remaining <= 0) break;
    const take = Math.min(remaining, bill.duePaisa);
    if (take <= 0) continue;
    allocations.push({ billId: bill.billId, amountPaisa: take });
    remaining -= take;
  }

  return {
    mode: 'fifo',
    allocations,
    allocatedTotalPaisa: budget - remaining,
    excessPaisa: remaining,
  };
}

/**
 * Rule 9B & R2-5A: Freedom-mode return settlement caution helper.
 */
export function evaluateReturnSettlementCaution({
  settlementChoice,
  openDuePaisa,
  refundAmountPaisa,
}: {
  readonly settlementChoice: 'reduce_due' | 'advance' | 'cash_refund';
  readonly openDuePaisa: number;
  readonly refundAmountPaisa: number;
}): {
  readonly allowed: true;
  readonly cautionRequired: boolean;
  readonly messageEn: string;
  readonly messageBn: string;
} {
  const due = Math.max(0, Math.round(Number(openDuePaisa || 0)));
  const refund = Math.max(0, Math.round(Number(refundAmountPaisa || 0)));
  if (settlementChoice === 'cash_refund' && due > 0 && refund > 0) {
    return {
      allowed: true,
      cautionRequired: true,
      messageEn: `Party has ${formatTk(due)} open due. Issuing a ${formatTk(refund)} Cash/Bank refund will NOT reduce their open due. Confirm to continue.`,
      messageBn: `পার্টির কাছে এখনো ${formatTk(due)} বাকি আছে। নগদ/ব্যাংক ফেরত (${formatTk(refund)}) দিলে এই বাকি কমবে না। নিশ্চিত হয়ে এগিয়ে যান।`,
    };
  }
  return {
    allowed: true,
    cautionRequired: false,
    messageEn: '',
    messageBn: '',
  };
}

/**
 * Rule R2-3A: Validates eligible Receivable <-> Payable pairs for non-cash Contra / Offset.
 */
export function validateContraOffsetPair(
  receivableRole: string,
  payableRole: string,
): { readonly valid: boolean; readonly code?: string; readonly message?: string } {
  if (!ROLE_SET.has(receivableRole) || !ROLE_SET.has(payableRole)) {
    return { valid: false, code: 'INVALID_ROLE', message: 'Valid Party roles are required for Contra Offset.' };
  }
  if (receivableRole === 'Owner' || payableRole === 'Owner') {
    return {
      valid: false,
      code: 'OWNER_EQUITY_OFFSET_FORBIDDEN',
      message: 'Owner equity/capital cannot be offset against trading or loan accounts.',
    };
  }
  if (receivableRole === 'Payee' || payableRole === 'Payee') {
    return {
      valid: false,
      code: 'PAYEE_OFFSET_FORBIDDEN',
      message: 'Expense Payee is not a liability/receivable account and cannot participate in Contra Offset.',
    };
  }
  if (receivableRole === payableRole) {
    return {
      valid: false,
      code: 'SAME_ROLE_OFFSET_FORBIDDEN',
      message: 'Select two different roles to post a cross-role Contra Offset.',
    };
  }
  return { valid: true };
}

function normalizeWindowToken(raw: unknown): string | null {
  if (raw === undefined || raw === null || raw === '') return null;
  if (raw === true) return 'unlimited';
  if (raw === false) return 'none';
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    const n = Math.trunc(raw);
    if (n < 0) return 'none';
    return n === 0 ? 'same' : String(n);
  }
  const s = String(raw).trim().toLowerCase();
  if (s === 'none' || s === 'disabled' || s === 'false') return 'none';
  if (s === 'same' || s === 'today' || s === '0') return 'same';
  if (s === 'unlimited' || s === 'all' || s === 'true') return 'unlimited';
  if (/^\d{1,4}$/.test(s)) return s === '0' ? 'same' : String(Number(s));
  return null;
}

/**
 * Rules 14A, R2-8A: Resolves effective View / Edit / Delete day-window merging per-User override over per-Role default.
 */
export function resolveStaffActionWindow({
  roleDefaults,
  userOverrides,
  moduleKey,
  action,
}: {
  readonly roleDefaults?: Readonly<Record<string, unknown>> | null;
  readonly userOverrides?: Readonly<Record<string, unknown>> | null;
  readonly moduleKey: string;
  readonly action: 'view' | 'edit' | 'delete';
}): string {
  const readMod = (bag: Readonly<Record<string, unknown>> | null | undefined): string | null => {
    if (!bag || typeof bag !== 'object') return null;
    if (bag.all === true) return 'unlimited';
    const mod = bag[moduleKey];
    if (!mod || typeof mod !== 'object') return null;
    const rec = mod as Record<string, unknown>;
    return (
      normalizeWindowToken(rec[`${action}Window`]) ??
      normalizeWindowToken(rec[action])
    );
  };
  return readMod(userOverrides) ?? readMod(roleDefaults) ?? 'none';
}

/**
 * Rules 14A, R2-8A: Evaluates whether a Staff session can perform `view`, `edit`, or `delete`
 * on a transaction dated `recordDateIso` relative to `todayIso` (Asia/Dhaka).
 * Owners (staffSession == null or role === 'Administrator' / permissions.all === true) always bypass.
 */
export function evaluateStaffTimeWindow(
  staffSession: StaffSessionWindowLike | null | undefined,
  moduleKey: string,
  action: 'view' | 'edit' | 'delete',
  recordDateIso: string,
  todayIso: string = dhakaTodayIso(),
): { readonly allowed: boolean; readonly code?: string; readonly window: string } {
  if (!staffSession || staffSession.role === 'Administrator' || staffSession.permissions?.all === true) {
    return { allowed: true, window: 'unlimited' };
  }
  const win = resolveStaffActionWindow({
    roleDefaults: staffSession.permissions,
    userOverrides: staffSession.userOverrides,
    moduleKey,
    action,
  });
  const code =
    action === 'delete'
      ? 'STAFF_DELETE_WINDOW_DENIED'
      : action === 'edit'
        ? 'STAFF_EDIT_WINDOW_DENIED'
        : 'STAFF_VIEW_WINDOW_DENIED';

  if (win === 'unlimited') return { allowed: true, window: 'unlimited' };
  if (win === 'none') return { allowed: false, code, window: 'none' };

  const age = diffDaysIso(recordDateIso, todayIso);
  if (age === null) return { allowed: false, code, window: win };
  const maxDays = win === 'same' ? 0 : Number(win);
  if (age < 0 || age > maxDays) {
    return { allowed: false, code, window: win };
  }
  return { allowed: true, window: win };
}

/**
 * Rule R2-9A: Computes server-side View-Window cutoff date (`YYYY-MM-DD`) for B/F rollup.
 * Returns `null` when unrestricted (`unlimited`).
 */
export function computeViewWindowCutoffDate(
  viewWindow: unknown,
  todayIso: string = dhakaTodayIso(),
): string | null {
  const norm = normalizeWindowToken(viewWindow);
  if (!norm || norm === 'unlimited') return null;
  if (norm === 'none') return '9999-12-31';
  const days = norm === 'same' ? 0 : Number(norm);
  return isoDateDaysBefore(todayIso, days);
}

/**
 * Rules R2-4A, R2-7A, 12A, R2-9A & Store-Header Statement Print:
 * Produces a clean customer/supplier/account statement with dynamic Brought Forward (B/F),
 * zero voided/internal noise when `customerCleanView = true`, settlement discount sub-lines
 * under the same voucher reference, and a title that NEVER contains the word "Invoice".
 */
export function buildCleanPartyStatement({
  partyName,
  partyPhone = '',
  scopeTitleRole = 'Account',
  openingBalancePaisa = 0,
  fromDate = '',
  toDate = '',
  viewWindow = 'unlimited',
  todayIso = dhakaTodayIso(),
  customerCleanView = true,
  includeVoided = false,
  entries = [],
}: {
  readonly partyName: string;
  readonly partyPhone?: string;
  readonly scopeTitleRole?: string;
  readonly openingBalancePaisa?: number;
  readonly fromDate?: string;
  readonly toDate?: string;
  readonly viewWindow?: string;
  readonly todayIso?: string;
  readonly customerCleanView?: boolean;
  readonly includeVoided?: boolean;
  readonly entries?: readonly StatementLedgerEntryInput[];
}) {
  const documentTitleEn =
    scopeTitleRole === 'Customer'
      ? 'Customer Statement'
      : scopeTitleRole === 'Supplier'
        ? 'Supplier Statement'
        : 'Account Statement';
  const documentTitleBn =
    scopeTitleRole === 'Customer'
      ? 'ক্রেতার হিসাব বিবরণী'
      : scopeTitleRole === 'Supplier'
        ? 'সরবরাহকারীর হিসাব বিবরণী'
        : 'পার্টি হিসাব বিবরণী';

  const cutoffFromWindow = computeViewWindowCutoffDate(viewWindow, todayIso);
  const effectiveFrom =
    cutoffFromWindow && (!fromDate || cutoffFromWindow > fromDate)
      ? cutoffFromWindow
      : fromDate || '';
  const effectiveTo = toDate && DATE_RE.test(toDate) ? toDate : '';

  const showVoided = !customerCleanView && includeVoided;
  let hiddenVoidedCount = 0;

  const sorted = [...entries].sort((a, b) => {
    const d = a.date.localeCompare(b.date);
    return d !== 0 ? d : a.entryId.localeCompare(b.entryId);
  });

  let broughtForwardPaisa = Math.round(Number(openingBalancePaisa || 0));
  let running = broughtForwardPaisa;
  let periodDebitPaisa = 0;
  let periodCreditPaisa = 0;
  const rows: Array<{
    readonly entryId: string;
    readonly date: string;
    readonly role: string;
    readonly kind: string;
    readonly reference: string;
    readonly debitPaisa: number;
    readonly creditPaisa: number;
    readonly paidCashOrBankPaisa: number;
    readonly discountPaisa: number;
    readonly discountSubLineEn: string;
    readonly discountSubLineBn: string;
    readonly paymentMethod: string;
    readonly notes: string;
    readonly status: string;
    readonly runningBalancePaisa: number;
    readonly settlementId?: string;
    readonly paymentId?: string;
    readonly expenseId?: string;
  }> = [];

  for (const e of sorted) {
    const isVoided = e.status === 'Cancelled' || e.status === 'Voided' || e.status === 'Deleted';
    if (isVoided) {
      if (!showVoided) {
        hiddenVoidedCount += 1;
        continue;
      }
    }
    if (customerCleanView && e.internalOnly === true) {
      continue;
    }

    const debit = isVoided ? 0 : Math.max(0, Math.round(Number(e.debitPaisa || 0)));
    const credit = isVoided ? 0 : Math.max(0, Math.round(Number(e.creditPaisa || 0)));
    const discount = isVoided ? 0 : Math.max(0, Math.round(Number(e.discountPaisa || 0)));

    if (effectiveFrom && e.date < effectiveFrom) {
      broughtForwardPaisa += debit - credit;
      running = broughtForwardPaisa;
      continue;
    }
    if (effectiveTo && e.date > effectiveTo) {
      continue;
    }

    periodDebitPaisa += debit;
    periodCreditPaisa += credit;
    running += debit - credit;
    const paidCashOrBank =
      typeof e.paidCashOrBankPaisa === 'number'
        ? Math.max(0, Math.round(e.paidCashOrBankPaisa))
        : Math.max(0, credit - discount);

    rows.push({
      entryId: e.entryId,
      date: e.date,
      role: e.role || scopeTitleRole,
      kind: e.kind,
      reference: e.reference,
      debitPaisa: Math.max(0, Math.round(Number(e.debitPaisa || 0))),
      creditPaisa: Math.max(0, Math.round(Number(e.creditPaisa || 0))),
      paidCashOrBankPaisa: paidCashOrBank,
      discountPaisa: discount,
      discountSubLineEn: discount > 0 ? `Settlement Discount -${formatTk(discount)}` : '',
      discountSubLineBn: discount > 0 ? `নিষ্পত্তি ছাড় -${formatTk(discount)}` : '',
      paymentMethod: e.paymentMethod || '',
      notes: e.notes || '',
      status: e.status || 'Active',
      runningBalancePaisa: running,
      ...(e.settlementId ? { settlementId: e.settlementId } : {}),
      ...(e.paymentId ? { paymentId: e.paymentId } : {}),
      ...(e.expenseId ? { expenseId: e.expenseId } : {}),
    });
  }

  return {
    documentTitleEn,
    documentTitleBn,
    partyName,
    partyPhone,
    fromDate: effectiveFrom,
    toDate: effectiveTo,
    broughtForwardPaisa,
    periodDebitPaisa,
    periodCreditPaisa,
    closingBalancePaisa: running,
    hiddenVoidedCount,
    rows,
  };
}

// ============================================================================
// 2. D1 SCHEMA INITIALIZATION & INTERNAL HELPERS (ALL INLINE AWAITED)
// ============================================================================

async function hasTable(db: D1DatabaseLike, name: string): Promise<boolean> {
  try {
    const row = await db
      .prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = ? LIMIT 1")
      .bind(name)
      .first<PartyRuleDbRow>();
    return row?.ok === 1;
  } catch {
    return false;
  }
}

async function ensurePartyRulesTables(db: D1DatabaseLike): Promise<void> {
  await db
    .prepare(`
      CREATE TABLE IF NOT EXISTS owner_party_payment_meta (
        voucher_id TEXT PRIMARY KEY NOT NULL CHECK(length(trim(voucher_id)) BETWEEN 4 AND 48),
        operation_id TEXT NOT NULL UNIQUE CHECK(length(operation_id) BETWEEN 8 AND 64),
        role TEXT NOT NULL CHECK(role IN ('Customer','Supplier')),
        source_id TEXT NOT NULL CHECK(length(trim(source_id)) BETWEEN 4 AND 48),
        entry_date TEXT NOT NULL CHECK(length(entry_date) = 10),
        cash_paisa INTEGER NOT NULL DEFAULT 0 CHECK(cash_paisa >= 0),
        bank_paisa INTEGER NOT NULL DEFAULT 0 CHECK(bank_paisa >= 0),
        discount_paisa INTEGER NOT NULL DEFAULT 0 CHECK(discount_paisa >= 0),
        excess_advance_paisa INTEGER NOT NULL DEFAULT 0 CHECK(excess_advance_paisa >= 0),
        payments_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(payments_json)),
        allocations_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(allocations_json)),
        cash_sequence INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'Active' CHECK(status IN ('Active','Voided')),
        actor_id TEXT NOT NULL DEFAULT '',
        created_at_ms INTEGER NOT NULL CHECK(created_at_ms > 0),
        updated_at_ms INTEGER NOT NULL CHECK(updated_at_ms > 0)
      ) STRICT
    `)
    .run();

  await db
    .prepare(`
      CREATE TABLE IF NOT EXISTS owner_party_contra_offsets (
        contra_id TEXT PRIMARY KEY NOT NULL CHECK(length(trim(contra_id)) BETWEEN 6 AND 48),
        operation_id TEXT NOT NULL UNIQUE CHECK(length(operation_id) BETWEEN 8 AND 64),
        party_id TEXT NOT NULL CHECK(length(trim(party_id)) BETWEEN 4 AND 48),
        receivable_role TEXT NOT NULL CHECK(receivable_role IN ('Customer','Supplier','Vendor','Lender','Borrower')),
        payable_role TEXT NOT NULL CHECK(payable_role IN ('Customer','Supplier','Vendor','Lender','Borrower')),
        amount_paisa INTEGER NOT NULL CHECK(amount_paisa > 0),
        entry_date TEXT NOT NULL CHECK(length(entry_date) = 10),
        reason_text TEXT NOT NULL CHECK(length(trim(reason_text)) BETWEEN 1 AND 300),
        customer_entry_id TEXT NOT NULL DEFAULT '',
        vendor_entry_id TEXT NOT NULL DEFAULT '',
        finance_tx_id TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'Active' CHECK(status IN ('Active','Voided')),
        actor_id TEXT NOT NULL DEFAULT '',
        created_at_ms INTEGER NOT NULL CHECK(created_at_ms > 0),
        updated_at_ms INTEGER NOT NULL CHECK(updated_at_ms > 0)
      ) STRICT
    `)
    .run();

  await db
    .prepare(`
      CREATE TABLE IF NOT EXISTS owner_party_adjustments (
        adjustment_id TEXT PRIMARY KEY NOT NULL CHECK(length(trim(adjustment_id)) BETWEEN 6 AND 48),
        operation_id TEXT NOT NULL UNIQUE CHECK(length(operation_id) BETWEEN 8 AND 64),
        party_id TEXT NOT NULL CHECK(length(trim(party_id)) BETWEEN 4 AND 48),
        role TEXT NOT NULL CHECK(role IN ('Customer','Supplier','Vendor','Lender','Borrower','Owner')),
        adjustment_type TEXT NOT NULL CHECK(adjustment_type IN ('manual_debit','manual_credit','bad_debt')),
        amount_paisa INTEGER NOT NULL CHECK(amount_paisa > 0),
        entry_date TEXT NOT NULL CHECK(length(entry_date) = 10),
        reason_text TEXT NOT NULL CHECK(length(trim(reason_text)) BETWEEN 1 AND 300),
        linked_entry_id TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'Active' CHECK(status IN ('Active','Voided')),
        actor_id TEXT NOT NULL DEFAULT '',
        created_at_ms INTEGER NOT NULL CHECK(created_at_ms > 0),
        updated_at_ms INTEGER NOT NULL CHECK(updated_at_ms > 0)
      ) STRICT
    `)
    .run();

  await db
    .prepare(`
      CREATE TABLE IF NOT EXISTS owner_party_cheque_links (
        cheque_id TEXT PRIMARY KEY NOT NULL CHECK(length(trim(cheque_id)) BETWEEN 4 AND 48),
        party_id TEXT NOT NULL DEFAULT '',
        role TEXT NOT NULL CHECK(role IN ('Customer','Supplier')),
        source_id TEXT NOT NULL CHECK(length(trim(source_id)) BETWEEN 4 AND 48),
        ledger_entry_id TEXT NOT NULL DEFAULT '',
        amount_paisa INTEGER NOT NULL CHECK(amount_paisa > 0),
        due_applied INTEGER NOT NULL DEFAULT 1 CHECK(due_applied IN (0, 1)),
        bounce_fee_paisa INTEGER NOT NULL DEFAULT 0 CHECK(bounce_fee_paisa >= 0),
        bounce_entry_id TEXT NOT NULL DEFAULT '',
        updated_at_ms INTEGER NOT NULL CHECK(updated_at_ms > 0)
      ) STRICT
    `)
    .run();

  await db
    .prepare(`
      CREATE TABLE IF NOT EXISTS owner_party_void_locks (
        target_id TEXT PRIMARY KEY NOT NULL CHECK(length(trim(target_id)) BETWEEN 4 AND 64),
        void_token TEXT NOT NULL CHECK(length(trim(void_token)) BETWEEN 4 AND 64),
        created_at_ms INTEGER NOT NULL CHECK(created_at_ms > 0)
      ) STRICT
    `)
    .run();

  await db
    .prepare(`
      CREATE TABLE IF NOT EXISTS owner_supplier_advance_refunds (
        refund_id TEXT PRIMARY KEY NOT NULL CHECK(length(trim(refund_id)) BETWEEN 4 AND 48),
        operation_id TEXT NOT NULL UNIQUE CHECK(length(operation_id) BETWEEN 8 AND 64),
        supplier_id TEXT NOT NULL CHECK(length(trim(supplier_id)) BETWEEN 4 AND 48),
        refund_date TEXT NOT NULL CHECK(length(refund_date) = 10),
        amount_paisa INTEGER NOT NULL CHECK(amount_paisa > 0),
        cash_paisa INTEGER NOT NULL DEFAULT 0 CHECK(cash_paisa >= 0),
        bank_paisa INTEGER NOT NULL DEFAULT 0 CHECK(bank_paisa >= 0),
        payment_method TEXT NOT NULL DEFAULT 'Cash',
        payments_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(payments_json)),
        notes_text TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'Active' CHECK(status IN ('Active','Voided')),
        actor_id TEXT NOT NULL DEFAULT '',
        created_at_ms INTEGER NOT NULL CHECK(created_at_ms > 0)
      ) STRICT
    `)
    .run();
}

async function isCashSessionRequired(db: D1DatabaseLike): Promise<boolean> {
  try {
    const row = await db
      .prepare("SELECT value FROM settings WHERE key = 'Require Cash Session' LIMIT 1")
      .first<PartyRuleDbRow>();
    const raw = String(row?.value ?? '').trim().toLowerCase();
    return raw === 'true' || raw === '1' || raw === 'yes';
  } catch {
    return false;
  }
}

async function getOpenCashSessionSeq(db: D1DatabaseLike): Promise<number | null> {
  if (!(await hasTable(db, 'owner_mvp_cash_sessions'))) return null;
  const row = await db
    .prepare("SELECT sequence FROM owner_mvp_cash_sessions WHERE status = 'Open' ORDER BY sequence DESC LIMIT 1")
    .first<PartyRuleDbRow>();
  return typeof row?.sequence === 'number' && Number.isSafeInteger(row.sequence) ? row.sequence : null;
}

async function resolveBankAccount(
  db: D1DatabaseLike,
  preferredId: string,
  preferredLabel: string,
): Promise<{ readonly id: string; readonly name: string }> {
  if (!(await hasTable(db, 'owner_bank_accounts'))) return { id: '', name: preferredLabel || '' };
  if (preferredId) {
    const byId = await db
      .prepare("SELECT account_id, account_name FROM owner_bank_accounts WHERE account_id = ? AND status = 'Active' LIMIT 1")
      .bind(preferredId)
      .first<PartyRuleDbRow>();
    if (byId?.account_id) return { id: String(byId.account_id), name: String(byId.account_name || preferredLabel || '') };
  }
  if (preferredLabel) {
    const byName = await db
      .prepare("SELECT account_id, account_name FROM owner_bank_accounts WHERE lower(account_name) = lower(?) AND status = 'Active' LIMIT 1")
      .bind(preferredLabel)
      .first<PartyRuleDbRow>();
    if (byName?.account_id) return { id: String(byName.account_id), name: String(byName.account_name || '') };
  }
  return { id: '', name: preferredLabel || '' };
}

async function readCustomerNetDuePaisa(db: D1DatabaseLike, customerId: string): Promise<number> {
  const cus = await db
    .prepare('SELECT opening_paisa, current_due_paisa FROM owner_customer_master WHERE customer_id = ? LIMIT 1')
    .bind(customerId)
    .first<PartyRuleDbRow>();
  if (!cus) return 0;
  let opening = Number(cus.opening_paisa || 0);
  if (await hasTable(db, 'owner_customer_openings')) {
    const op = await db
      .prepare('SELECT signed_opening_paisa FROM owner_customer_openings WHERE customer_id = ? LIMIT 1')
      .bind(customerId)
      .first<PartyRuleDbRow>();
    if (op && typeof op.signed_opening_paisa === 'number') opening = op.signed_opening_paisa;
  }
  let net = 0;
  if (await hasTable(db, 'owner_customer_ledger')) {
    const row = await db
      .prepare("SELECT COALESCE(SUM(debit_paisa - credit_paisa), 0) AS net_paisa FROM owner_customer_ledger WHERE customer_id = ? AND status = 'Active'")
      .bind(customerId)
      .first<PartyRuleDbRow>();
    net = Number(row?.net_paisa || 0);
  }
  return opening + net;
}

function parseSplitLegs(rawPayments: unknown): ParsedSplitPaymentLeg[] | null {
  if (!Array.isArray(rawPayments) || rawPayments.length === 0 || rawPayments.length > 10) return null;
  const out: ParsedSplitPaymentLeg[] = [];
  for (const item of rawPayments) {
    if (!item || typeof item !== 'object') return null;
    const rec = item as Record<string, unknown>;
    const amt = toPaisa(rec.amount ?? rec.amountTk ?? (rec.amountPaisa !== undefined ? Number(rec.amountPaisa) / 100 : undefined), { allowZero: true });
    if (amt === null) return null;
    if (amt === 0) continue;
    const method = cleanText(String(rec.method ?? 'Cash'), 40) || 'Cash';
    const bankAccountId = cleanText(String(rec.bankAccountId ?? rec.accountId ?? ''), 48) || '';
    const accountLabel = cleanText(String(rec.account ?? rec.accountLabel ?? rec.accountName ?? ''), 80) || '';
    out.push({ method, bankAccountId, accountLabel, amountPaisa: amt });
  }
  return out;
}

function parseManualAllocationsInput(raw: unknown): BillAllocationEntry[] | null {
  if (raw === undefined || raw === null) return null;
  if (!Array.isArray(raw)) return null;
  const out: BillAllocationEntry[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const billId = cleanText(String(rec.billId ?? rec.invoiceId ?? rec.purchaseId ?? ''), 64);
    const amountPaisa = toPaisa(
      rec.amount ?? (rec.amountPaisa !== undefined ? Number(rec.amountPaisa) / 100 : undefined),
      { allowZero: false },
    );
    if (billId && amountPaisa !== null) {
      out.push({ billId, amountPaisa });
    }
  }
  return out.length > 0 ? out : null;
}

// ============================================================================
// 3. SELECTABLE MULTI-ROLE COMBINED LEDGER & CLEAN STATEMENT READER
// ============================================================================

export async function readOwnerPartyCombinedLedger(
  db: D1DatabaseLike | null | undefined,
  partyId: string,
  {
    roles = null,
    fromDate = '',
    toDate = '',
    viewWindow = 'unlimited',
    todayIso = dhakaTodayIso(),
    customerCleanView = true,
    includeVoided = false,
    includeCancelled = false,
    allowFinanceRoles = true,
  }: {
    readonly roles?: readonly string[] | null;
    readonly fromDate?: string;
    readonly toDate?: string;
    readonly viewWindow?: string;
    readonly todayIso?: string;
    readonly customerCleanView?: boolean;
    readonly includeVoided?: boolean;
    readonly includeCancelled?: boolean;
    readonly allowFinanceRoles?: boolean;
  } = {},
) {
  if (!db || typeof partyId !== 'string' || !PARTY_ID_RE.test(partyId)) {
    throw new TypeError('Invalid Party ID');
  }
  const party = await readOwnerPartyDetail(db, partyId);
  if (!party) return null;

  const FINANCE_ROLE_SET = new Set<string>(['Owner', 'Lender', 'Borrower']);
  const visiblePartyRoles = allowFinanceRoles
    ? party.roles
    : party.roles.filter((r) => !FINANCE_ROLE_SET.has(r));
  const visibleRoleBalances = allowFinanceRoles
    ? party.roleBalances
    : party.roleBalances.filter((rb) => !FINANCE_ROLE_SET.has(rb.role));
  const requestedRoles = Array.isArray(roles)
    ? roles.filter((r) => allowFinanceRoles || !FINANCE_ROLE_SET.has(r))
    : null;

  const effectiveIncludeVoided = Boolean(includeVoided || includeCancelled);
  const effectiveCleanView = effectiveIncludeVoided ? false : customerCleanView;

  const summary = computePartyCombinedBalance(visibleRoleBalances, requestedRoles);
  const combinedEntries: StatementLedgerEntryInput[] = [];
  let combinedOpeningPaisa = 0;

  const hasCusLedger = await hasTable(db, 'owner_customer_ledger');
  const hasFinanceTx = await hasTable(db, 'owner_finance_transactions');
  const hasExp = await hasTable(db, 'owner_expenses');
  const hasExpItems = hasExp && (await hasTable(db, 'owner_expense_items'));
  const hasExpPayments = hasExp && (await hasTable(db, 'owner_expense_payments'));

  const roleLedgers: Partial<
    Record<
      PartyRoleName,
      {
        readonly role: PartyRoleName;
        readonly openingBalancePaisa: number;
        readonly periodDebitPaisa: number;
        readonly periodCreditPaisa: number;
        readonly closingBalancePaisa: number;
        readonly entries: ReturnType<typeof buildCleanPartyStatement>['rows'];
      }
    >
  > = {};

  const selectedRoleSet = new Set<string>(summary.selectedRoles);
  const rolesForRoleLedgers: PartyRoleName[] =
    requestedRoles && requestedRoles.length > 0
      ? [...summary.selectedRoles]
      : (visiblePartyRoles.filter((r): r is PartyRoleName => ROLE_SET.has(r)));

  for (const role of rolesForRoleLedgers) {
    const includeInCombinedSummary = selectedRoleSet.has(role);
    const isReceivablePositiveRole = role === 'Customer' || role === 'Borrower';
    const roleLedger = await readOwnerPartyRoleLedger(db, partyId, role);
    if (!roleLedger) continue;

    // Sign convention for combined running balance:
    // + = Receivable (They owe us), - = Payable/Equity (We owe them)
    const sign = isReceivablePositiveRole ? 1 : -1;
    const roleOpeningSigned = sign * Number(roleLedger.openingBalancePaisa || 0);
    if (includeInCombinedSummary) {
      combinedOpeningPaisa += roleOpeningSigned;
    }

    const perRoleEntries: StatementLedgerEntryInput[] = [];
    // Owner, Lender, and Payee entries from readOwnerPartyRoleLedger already use
    // credit = +payable/equity and debit = +payment/withdrawal; Customer already uses
    // debit = +receivable and credit = +payment; Supplier, Vendor, and Borrower swap.
    const shouldSwapDebitCredit = role === 'Supplier' || role === 'Vendor' || role === 'Borrower';

    for (const e of roleLedger.entries) {
      if (e.kind === 'Note') continue;
      const d = Number(e.debitPaisa || 0);
      const c = Number(e.creditPaisa || 0);
      const mapped: StatementLedgerEntryInput = {
        entryId: e.entryId,
        date: e.date,
        role,
        kind: e.kind,
        reference: e.reference,
        debitPaisa: shouldSwapDebitCredit ? c : d,
        creditPaisa: shouldSwapDebitCredit ? d : c,
        discountPaisa: Number((e as { readonly discountPaisa?: number }).discountPaisa || 0),
        paymentMethod: e.paymentMethod || '',
        notes: e.notes || '',
        status: 'Active',
        ...(e.settlementId ? { settlementId: e.settlementId } : {}),
        ...(e.paymentId ? { paymentId: e.paymentId } : {}),
        ...(e.expenseId ? { expenseId: e.expenseId } : {}),
      };
      perRoleEntries.push(mapped);
      if (includeInCombinedSummary) combinedEntries.push(mapped);
    }

    // Cancelled Customer rows
    if (role === 'Customer' && party.sourceIds.Customer && hasCusLedger) {
      const cancelledRows =
        (
          await db
            .prepare(`
              SELECT entry_id, entry_date, entry_type, debit_paisa, credit_paisa,
                     discount_paisa, payment_method, invoice_id, notes_text, status
              FROM owner_customer_ledger
              WHERE customer_id = ? AND status = 'Cancelled'
              ORDER BY entry_date ASC, sequence ASC LIMIT 200
            `)
            .bind(party.sourceIds.Customer)
            .all<PartyRuleDbRow>()
        )?.results || [];
      for (const cr of cancelledRows) {
        const mapped: StatementLedgerEntryInput = {
          entryId: String(cr.entry_id || ''),
          date: String(cr.entry_date || ''),
          role: 'Customer',
          kind: String(cr.entry_type || 'Payment'),
          reference: String(cr.invoice_id || cr.entry_id || ''),
          debitPaisa: Number(cr.debit_paisa || 0),
          creditPaisa: Number(cr.credit_paisa || 0),
          discountPaisa: Number(cr.discount_paisa || 0),
          paymentMethod: String(cr.payment_method || ''),
          notes: String(cr.notes_text || ''),
          status: 'Cancelled',
        };
        perRoleEntries.push(mapped);
        if (includeInCombinedSummary) combinedEntries.push(mapped);
      }
    }

    // Cancelled Finance rows (Owner / Lender / Borrower)
    if (
      (role === 'Owner' || role === 'Lender' || role === 'Borrower') &&
      party.sourceIds[role] &&
      hasFinanceTx
    ) {
      const cancelledFin =
        (
          await db
            .prepare(`
              SELECT finance_id, tx_date, tx_type, amount_paisa, payment_method, reference_text, notes_text
              FROM owner_finance_transactions
              WHERE person_id = ? AND role_type = ? AND status = 'Cancelled'
              ORDER BY tx_date ASC, sequence ASC LIMIT 200
            `)
            .bind(party.sourceIds[role], role)
            .all<PartyRuleDbRow>()
        )?.results || [];
      for (const cf of cancelledFin) {
        const amt = Number(cf.amount_paisa || 0);
        const mapped: StatementLedgerEntryInput = {
          entryId: String(cf.finance_id || ''),
          date: String(cf.tx_date || ''),
          role,
          kind: String(cf.tx_type || 'Finance'),
          reference: String(cf.reference_text || cf.finance_id || ''),
          debitPaisa: role === 'Borrower' ? amt : 0,
          creditPaisa: role === 'Borrower' ? 0 : amt,
          paymentMethod: String(cf.payment_method || ''),
          notes: String(cf.notes_text || ''),
          status: 'Cancelled',
        };
        perRoleEntries.push(mapped);
        if (includeInCombinedSummary) combinedEntries.push(mapped);
      }
    }

    // Cancelled/Reversed Payee rows (0045 voided DueSettlement legs & cancelled expenses)
    if (role === 'Payee' && party.sourceIds.Payee && hasExp) {
      const payeeSrcId = party.sourceIds.Payee;
      if (hasExpPayments) {
        const revPays =
          (
            await db
              .prepare(
                hasExpItems
                  ? `SELECT p.payment_id, p.settlement_id, p.expense_id, p.payment_date, p.method, p.amount_paisa, p.notes_text
                     FROM owner_expense_payments p
                     JOIN owner_expenses e ON e.expense_id = p.expense_id
                     WHERE p.phase = 'DueSettlement' AND p.status = 'Reversed'
                       AND (e.payee_id = ? OR EXISTS(SELECT 1 FROM owner_expense_items i WHERE i.expense_id = e.expense_id AND i.payee_id = ?))
                     ORDER BY p.payment_date ASC, p.sequence ASC LIMIT 200`
                  : `SELECT p.payment_id, p.settlement_id, p.expense_id, p.payment_date, p.method, p.amount_paisa, p.notes_text
                     FROM owner_expense_payments p
                     JOIN owner_expenses e ON e.expense_id = p.expense_id
                     WHERE p.phase = 'DueSettlement' AND p.status = 'Reversed' AND e.payee_id = ?
                     ORDER BY p.payment_date ASC, p.sequence ASC LIMIT 200`,
              )
              .bind(...(hasExpItems ? [payeeSrcId, payeeSrcId] : [payeeSrcId]))
              .all<PartyRuleDbRow>()
          )?.results || [];
        for (const rp of revPays) {
          const amt = Number(rp.amount_paisa || 0);
          const mapped: StatementLedgerEntryInput = {
            entryId: String(rp.payment_id || ''),
            date: String(rp.payment_date || ''),
            role: 'Payee',
            kind: 'Pay Due',
            reference: String(rp.settlement_id || rp.payment_id || ''),
            debitPaisa: amt,
            creditPaisa: 0,
            paymentMethod: String(rp.method || 'Cash'),
            notes: String(rp.notes_text || ''),
            status: 'Cancelled',
            settlementId: String(rp.settlement_id || '') || undefined,
            paymentId: String(rp.payment_id || '') || undefined,
            expenseId: String(rp.expense_id || '') || undefined,
          };
          perRoleEntries.push(mapped);
          if (includeInCombinedSummary) combinedEntries.push(mapped);
        }
      }
    }

    const perRoleStmt = buildCleanPartyStatement({
      partyName: party.displayName,
      partyPhone: party.phone,
      scopeTitleRole: role,
      openingBalancePaisa: roleOpeningSigned,
      fromDate,
      toDate,
      viewWindow,
      todayIso,
      customerCleanView: effectiveCleanView,
      includeVoided: effectiveIncludeVoided,
      entries: perRoleEntries,
    });
    roleLedgers[role] = {
      role,
      openingBalancePaisa: perRoleStmt.broughtForwardPaisa,
      periodDebitPaisa: perRoleStmt.periodDebitPaisa,
      periodCreditPaisa: perRoleStmt.periodCreditPaisa,
      closingBalancePaisa: perRoleStmt.closingBalancePaisa,
      entries: perRoleStmt.rows,
    };
  }

  const scopeTitleRole =
    summary.selectedRoles.length === 1 ? summary.selectedRoles[0] : 'Account';

  const statement = buildCleanPartyStatement({
    partyName: party.displayName,
    partyPhone: party.phone,
    scopeTitleRole,
    openingBalancePaisa: combinedOpeningPaisa,
    fromDate,
    toDate,
    viewWindow,
    todayIso,
    customerCleanView: effectiveCleanView,
    includeVoided: effectiveIncludeVoided,
    entries: combinedEntries,
  });

  return {
    partyId: party.partyId,
    partyName: party.displayName,
    partyNameBn: party.nameBn || '',
    partyPhone: party.phone || '',
    roles: visiblePartyRoles,
    roleBalances: visibleRoleBalances,
    roleLedgers,
    summary,
    documentTitleEn: statement.documentTitleEn,
    documentTitleBn: statement.documentTitleBn,
    fromDate: statement.fromDate,
    toDate: statement.toDate,
    broughtForwardPaisa: statement.broughtForwardPaisa,
    closingBalancePaisa: statement.closingBalancePaisa,
    hiddenVoidedCount: statement.hiddenVoidedCount,
    entries: statement.rows,
  };
}

// ============================================================================
// 4. NON-CASH CONTRA / OFFSET & ATOMIC VOID (R2-3A)
// ============================================================================

export async function postOwnerPartyContraOffset(
  scope: OwnerOrStaffWriteScopeLike | null | undefined,
  {
    token,
    ownerSubject,
    isStaff = false,
    partyId,
    payload: rawPayload,
    nowMs = Date.now(),
  }: {
    readonly token?: unknown;
    readonly ownerSubject?: unknown;
    readonly isStaff?: boolean;
    readonly partyId?: unknown;
    readonly payload?: unknown;
    readonly nowMs?: number;
  } = {},
) {
  if (typeof partyId !== 'string' || !PARTY_ID_RE.test(partyId) || !rawPayload || typeof rawPayload !== 'object' || Array.isArray(rawPayload)) {
    return { status: 'invalid', message: 'Valid partyId and Contra Offset payload are required.' };
  }
  const payload = rawPayload as Record<string, unknown>;
  const operationId = cleanText(payload.operationId ?? '', 64) || crypto.randomUUID();
  const receivableRole = cleanText(payload.receivableRole ?? '', 24) || '';
  const payableRole = cleanText(payload.payableRole ?? '', 24) || '';
  const amountPaisa = toPaisa(payload.amount, { allowZero: false });
  const entryDate = cleanText(payload.date ?? '', 10) || dhakaTodayIso(nowMs);
  const reason = cleanText(payload.reason ?? '', 300);

  if (!OP_RE.test(operationId) || amountPaisa === null || !DATE_RE.test(entryDate) || !reason || reason.length < 2) {
    return { status: 'invalid', message: 'Valid operationId, positive amount, date, and reason are required.' };
  }
  const pairCheck = validateContraOffsetPair(receivableRole, payableRole);
  if (!pairCheck.valid || !isPartyRoleName(receivableRole) || !isPartyRoleName(payableRole)) {
    return { status: 'invalid', code: pairCheck.code, message: pairCheck.message || 'Valid receivableRole and payableRole are required.' };
  }

  const auth = await resolveOwnerOrStaffAuthContext(scope, token, isStaff);
  if (!auth) return { status: 'denied' };
  const preGate = await auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings).first<PartyRuleDbRow>();
  if (preGate?.allowed !== 1) return { status: 'denied' };

  await ensurePartyRulesTables(auth.db);

  const existing = await auth.db
    .prepare('SELECT contra_id, amount_paisa, receivable_role, payable_role FROM owner_party_contra_offsets WHERE operation_id = ? LIMIT 1')
    .bind(operationId)
    .first<PartyRuleDbRow>();
  if (existing?.contra_id) {
    return {
      status: 'replayed',
      contraId: String(existing.contra_id),
      amount: paisaToTk(existing.amount_paisa),
    };
  }

  const party = await readOwnerPartyDetail(auth.db, partyId);
  if (!party) return { status: 'not-found', message: 'Party not found.' };

  const recBal = party.roleBalances.find((b) => b.role === receivableRole);
  const payBal = party.roleBalances.find((b) => b.role === payableRole);
  if (!recBal || !payBal) {
    return { status: 'conflict', message: 'Party must hold both selected roles for Contra Offset.' };
  }
  if (amountPaisa > recBal.receivablePaisa || amountPaisa > payBal.payablePaisa) {
    return {
      status: 'conflict',
      message: `Contra amount (${formatTk(amountPaisa)}) exceeds eligible receivable (${formatTk(recBal.receivablePaisa)}) or payable (${formatTk(payBal.payablePaisa)}).`,
    };
  }

  const contraId = nextOwnerRecordId('CNT-', nowMs);
  const actorId = formatActorId(ownerSubject, isStaff);
  let customerEntryId = '';
  let vendorEntryId = '';
  let financeTxId = '';

  const contraGuard = "EXISTS(SELECT 1 FROM owner_party_contra_offsets WHERE contra_id = ? AND status = 'Active')";
  const stmts: D1PreparedStatementLike[] = [];

  const buildRoleLeg = (role: PartyRoleName, side: 'receivable' | 'payable') => {
    const srcId = party.sourceIds[role] || '';
    if (role === 'Customer' && srcId) {
      customerEntryId = nextOwnerRecordId('CLD-CO-', nowMs);
      const debit = side === 'payable' ? amountPaisa : 0;
      const credit = side === 'receivable' ? amountPaisa : 0;
      stmts.push(
        auth.db
          .prepare(`
            INSERT INTO owner_customer_ledger(
              entry_id, customer_id, entry_date, entry_type, debit_paisa, credit_paisa,
              discount_paisa, payment_method, bank_account_id, invoice_id, notes_text,
              status, actor_id, created_at_ms
            )
            SELECT ?, ?, ?, ?, ?, ?, 0, '', '', ?, ?, 'Active', ?, ?
            WHERE ${auth.sql} AND ${contraGuard}
          `)
          .bind(
            customerEntryId,
            srcId,
            entryDate,
            side === 'receivable' ? 'Payment' : 'Advance Refund',
            debit,
            credit,
            contraId,
            `Contra offset (${receivableRole} ↔ ${payableRole}): ${reason}`,
            actorId,
            nowMs,
            ...auth.bindings,
            contraId,
          ),
      );
    } else if (role === 'Supplier' && srcId) {
      const delta = side === 'payable' ? -amountPaisa : amountPaisa;
      stmts.push(
        auth.db
          .prepare(`
            UPDATE owner_supplier_master
            SET current_due_paisa = current_due_paisa + ?
            WHERE supplier_id = ? AND current_due_paisa + ? >= 0 AND ${auth.sql} AND ${contraGuard}
          `)
          .bind(delta, srcId, delta, ...auth.bindings, contraId),
      );
    } else if (role === 'Vendor' && srcId) {
      vendorEntryId = nextOwnerRecordId('VLE-CO-', nowMs);
      const col = side === 'payable' ? 'payable_paisa' : 'receivable_paisa';
      stmts.push(
        auth.db
          .prepare(`
            UPDATE owner_vendors
            SET ${col} = MAX(0, ${col} - ?)
            WHERE vendor_id = ? AND ${auth.sql} AND ${contraGuard}
          `)
          .bind(amountPaisa, srcId, ...auth.bindings, contraId),
        auth.db
          .prepare(`
            INSERT INTO owner_vendor_ledger(
              entry_id, vendor_id, entry_date, entry_type, amount_paisa,
              payment_method, bank_account_id, items_json, notes_text, status, actor_id, created_at_ms
            )
            SELECT ?, ?, ?, ?, ?, '', '', '[]', ?, 'Active', ?, ?
            WHERE ${auth.sql} AND ${contraGuard}
          `)
          .bind(
            vendorEntryId,
            srcId,
            entryDate,
            side === 'payable' ? 'Vendor Pay' : 'Vendor Receipt',
            amountPaisa,
            `Contra offset (${contraId}): ${reason}`,
            actorId,
            nowMs,
            ...auth.bindings,
            contraId,
          ),
      );
    } else if ((role === 'Lender' || role === 'Borrower') && srcId) {
      financeTxId = nextOwnerRecordId('FIN-CO-', nowMs);
      const txType = role === 'Lender' ? 'Loan Repayment' : 'Borrower Repayment';
      stmts.push(
        auth.db
          .prepare(`
            INSERT INTO owner_finance_transactions(
              finance_id, tx_date, person_id, role_type, tx_type, amount_paisa,
              payment_method, bank_account_id, reference_text, notes_text,
              status, actor_id, created_at_ms, updated_at_ms
            )
            SELECT ?, ?, ?, ?, ?, ?, 'Cash', '', ?, ?, 'Active', ?, ?, ?
            WHERE ${auth.sql} AND ${contraGuard}
          `)
          .bind(
            financeTxId,
            entryDate,
            srcId,
            role,
            txType,
            amountPaisa,
            contraId,
            `Non-cash Contra offset (${contraId}): ${reason}`,
            actorId,
            nowMs,
            nowMs,
            ...auth.bindings,
            contraId,
          ),
      );
    }
  };

  buildRoleLeg(receivableRole, 'receivable');
  buildRoleLeg(payableRole, 'payable');

  // Insert master contra row FIRST so contraGuard succeeds for all role legs
  stmts.unshift(
    auth.db
      .prepare(`
        INSERT INTO owner_party_contra_offsets(
          contra_id, operation_id, party_id, receivable_role, payable_role, amount_paisa,
          entry_date, reason_text, customer_entry_id, vendor_entry_id, finance_tx_id,
          status, actor_id, created_at_ms, updated_at_ms
        )
        SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Active', ?, ?, ?
        WHERE ${auth.sql}
          AND NOT EXISTS(SELECT 1 FROM owner_party_contra_offsets WHERE operation_id = ?)
        RETURNING contra_id
      `)
      .bind(
        contraId,
        operationId,
        partyId,
        receivableRole,
        payableRole,
        amountPaisa,
        entryDate,
        reason,
        customerEntryId,
        vendorEntryId,
        financeTxId,
        actorId,
        nowMs,
        nowMs,
        ...auth.bindings,
        operationId,
      ),
  );

  if (await hasTable(auth.db, 'owner_audit_events')) {
    const audId = nextOwnerRecordId('AUD-CO-', nowMs);
    stmts.push(
      auth.db
        .prepare(`
          INSERT INTO owner_audit_events(
            event_id, source_module, action, reference_id, actor_id, summary_text, payload_json, created_at_ms
          )
          SELECT ?, 'parties', 'CONTRA_OFFSET', ?, ?, ?, ?, ?
          WHERE ${auth.sql} AND ${contraGuard}
        `)
        .bind(
          audId,
          contraId,
          actorId,
          `Contra Offset ${contraId}: ${party.displayName} (${receivableRole} ↔ ${payableRole}) ${formatTk(amountPaisa)}`,
          JSON.stringify({ contraId, partyId, receivableRole, payableRole, amountPaisa, reason }),
          nowMs,
          ...auth.bindings,
          contraId,
        ),
    );
  }

  stmts.push(auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings));
  const results = await auth.db.batch<D1QueryResultLike<PartyRuleDbRow>>(stmts);
  if (results.at(-1)?.results?.[0]?.allowed !== 1) return { status: 'denied' };
  if (results[0]?.results?.length !== 1) return { status: 'conflict', message: 'Contra Offset could not be posted.' };
  return {
    status: 'created',
    contraId,
    partyId,
    receivableRole,
    payableRole,
    amount: paisaToTk(amountPaisa),
  };
}

export async function voidOwnerPartyContraOffset(
  scope: OwnerOrStaffWriteScopeLike | null | undefined,
  {
    token,
    ownerSubject,
    isStaff = false,
    partyId,
    contraId,
    reason = 'Contra offset voided',
    nowMs = Date.now(),
  }: {
    readonly token?: unknown;
    readonly ownerSubject?: unknown;
    readonly isStaff?: boolean;
    readonly partyId?: unknown;
    readonly contraId?: unknown;
    readonly reason?: unknown;
    readonly nowMs?: number;
  } = {},
) {
  if (typeof partyId !== 'string' || !PARTY_ID_RE.test(partyId) || typeof contraId !== 'string' || !ID_RE.test(contraId)) {
    return { status: 'invalid', message: 'Valid partyId and contraId are required.' };
  }
  const cleanReason = cleanText(reason, 250) || 'Contra offset voided';
  const auth = await resolveOwnerOrStaffAuthContext(scope, token, isStaff);
  if (!auth) return { status: 'denied' };
  const preGate = await auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings).first<PartyRuleDbRow>();
  if (preGate?.allowed !== 1) return { status: 'denied' };

  await ensurePartyRulesTables(auth.db);

  const row = await auth.db
    .prepare(`
      SELECT contra_id, party_id, receivable_role, payable_role, amount_paisa,
             customer_entry_id, vendor_entry_id, finance_tx_id, status
      FROM owner_party_contra_offsets
      WHERE contra_id = ? AND party_id = ?
      LIMIT 1
    `)
    .bind(contraId, partyId)
    .first<PartyRuleDbRow>();
  if (!row) return { status: 'not-found', message: 'Contra Offset not found.' };
  if (row.status !== 'Active') return { status: 'conflict', message: 'Contra Offset was already voided.' };

  const party = await readOwnerPartyDetail(auth.db, partyId);
  if (!party) return { status: 'not-found', message: 'Party not found.' };

  const amountPaisa = Number(row.amount_paisa || 0);
  const voidToken = nextOwnerRecordId('VD-', nowMs) + '-' + crypto.randomUUID().slice(0, 6);
  const lockGuard = 'EXISTS(SELECT 1 FROM owner_party_void_locks WHERE target_id = ? AND void_token = ?)';
  const lockBinds: readonly unknown[] = [contraId, voidToken];
  const actorId = formatActorId(ownerSubject, isStaff);

  const stmts: D1PreparedStatementLike[] = [
    auth.db
      .prepare(`
        INSERT INTO owner_party_void_locks(target_id, void_token, created_at_ms)
        SELECT ?, ?, ?
        WHERE ${auth.sql}
          AND EXISTS(SELECT 1 FROM owner_party_contra_offsets WHERE contra_id = ? AND status = 'Active')
          AND NOT EXISTS(SELECT 1 FROM owner_party_void_locks WHERE target_id = ?)
        RETURNING target_id
      `)
      .bind(contraId, voidToken, nowMs, ...auth.bindings, contraId, contraId),
    auth.db
      .prepare(`
        UPDATE owner_party_contra_offsets
        SET status = 'Voided', updated_at_ms = ?
        WHERE contra_id = ? AND status = 'Active' AND ${auth.sql} AND ${lockGuard}
      `)
      .bind(nowMs, contraId, ...auth.bindings, ...lockBinds),
  ];

  if (row.customer_entry_id) {
    stmts.push(
      auth.db
        .prepare(`
          UPDATE owner_customer_ledger
          SET status = 'Cancelled'
          WHERE entry_id = ? AND status = 'Active' AND ${auth.sql} AND ${lockGuard}
        `)
        .bind(String(row.customer_entry_id), ...auth.bindings, ...lockBinds),
    );
  }
  if (row.payable_role === 'Supplier' && party.sourceIds.Supplier) {
    stmts.push(
      auth.db
        .prepare(`
          UPDATE owner_supplier_master
          SET current_due_paisa = current_due_paisa + ?
          WHERE supplier_id = ? AND ${auth.sql} AND ${lockGuard}
        `)
        .bind(amountPaisa, party.sourceIds.Supplier, ...auth.bindings, ...lockBinds),
    );
  } else if (row.receivable_role === 'Supplier' && party.sourceIds.Supplier) {
    stmts.push(
      auth.db
        .prepare(`
          UPDATE owner_supplier_master
          SET current_due_paisa = MAX(0, current_due_paisa - ?)
          WHERE supplier_id = ? AND ${auth.sql} AND ${lockGuard}
        `)
        .bind(amountPaisa, party.sourceIds.Supplier, ...auth.bindings, ...lockBinds),
    );
  }
  if (row.vendor_entry_id && party.sourceIds.Vendor) {
    const col = row.payable_role === 'Vendor' ? 'payable_paisa' : 'receivable_paisa';
    stmts.push(
      auth.db
        .prepare(`
          UPDATE owner_vendors SET ${col} = ${col} + ?
          WHERE vendor_id = ? AND ${auth.sql} AND ${lockGuard}
        `)
        .bind(amountPaisa, party.sourceIds.Vendor, ...auth.bindings, ...lockBinds),
      auth.db
        .prepare(`
          UPDATE owner_vendor_ledger SET status = 'Deleted'
          WHERE entry_id = ? AND status = 'Active' AND ${auth.sql} AND ${lockGuard}
        `)
        .bind(String(row.vendor_entry_id), ...auth.bindings, ...lockBinds),
    );
  }
  if (row.finance_tx_id) {
    stmts.push(
      auth.db
        .prepare(`
          UPDATE owner_finance_transactions SET status = 'Cancelled', updated_at_ms = ?
          WHERE finance_id = ? AND status = 'Active' AND ${auth.sql} AND ${lockGuard}
        `)
        .bind(nowMs, String(row.finance_tx_id), ...auth.bindings, ...lockBinds),
    );
  }
  if (await hasTable(auth.db, 'owner_audit_events')) {
    const audId = nextOwnerRecordId('AUD-CV-', nowMs);
    stmts.push(
      auth.db
        .prepare(`
          INSERT INTO owner_audit_events(
            event_id, source_module, action, reference_id, actor_id, summary_text, payload_json, created_at_ms
          )
          SELECT ?, 'parties', 'VOID_CONTRA_OFFSET', ?, ?, ?, ?, ?
          WHERE ${auth.sql} AND ${lockGuard}
        `)
        .bind(
          audId,
          contraId,
          actorId,
          `Voided Contra Offset ${contraId} (${formatTk(amountPaisa)})`,
          JSON.stringify({ contraId, partyId, reason: cleanReason }),
          nowMs,
          ...auth.bindings,
          ...lockBinds,
        ),
    );
  }

  stmts.push(auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings));
  try {
    const results = await auth.db.batch<D1QueryResultLike<PartyRuleDbRow>>(stmts);
    if (results.at(-1)?.results?.[0]?.allowed !== 1) return { status: 'denied' };
    if (results[0]?.results?.length !== 1) return { status: 'conflict', message: 'Contra Offset was already voided.' };
    return { status: 'voided', contraId };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err ?? '');
    if (/UNIQUE constraint failed: owner_party_void_locks/i.test(msg)) {
      return { status: 'conflict', message: 'Contra Offset was already voided.' };
    }
    throw err;
  }
}

// ============================================================================
// 5. CUSTOMER SPLIT PAYMENT + HYBRID ALLOCATION + DISCOUNT + EDIT / VOID
// ============================================================================

export async function postOwnerCustomerSplitPayment(
  scope: OwnerOrStaffWriteScopeLike | null | undefined,
  {
    token,
    ownerSubject,
    isStaff = false,
    payload: rawPayload,
    nowMs = Date.now(),
  }: {
    readonly token?: unknown;
    readonly ownerSubject?: unknown;
    readonly isStaff?: boolean;
    readonly payload?: unknown;
    readonly nowMs?: number;
  } = {},
) {
  if (!rawPayload || typeof rawPayload !== 'object' || Array.isArray(rawPayload)) {
    return { status: 'invalid', message: 'Valid customer payment payload is required.' };
  }
  const payload = rawPayload as Record<string, unknown>;
  const rawCustomerId = cleanText(payload.customerId ?? '', 48) || '';
  if (!CUS_ID_RE.test(rawCustomerId) && !isUnifiedPartyId(rawCustomerId)) {
    return { status: 'invalid', message: 'Valid Customer ID is required.' };
  }
  const operationId = cleanText(payload.operationId ?? '', 64) || crypto.randomUUID();
  const payDate = cleanText(payload.date ?? payload.payDate ?? '', 10) || dhakaTodayIso(nowMs);
  const discountPaisa = toPaisa(payload.discount ?? payload.discountAmount ?? 0, { allowZero: true });
  const note = cleanText(payload.note ?? payload.notes ?? '', 300);
  const legs = parseSplitLegs(payload.payments);
  if (!OP_RE.test(operationId) || !DATE_RE.test(payDate) || discountPaisa === null || note === null || !legs) {
    return { status: 'invalid', message: 'Valid operationId, date, payment legs, and discount are required.' };
  }

  const paidExternalPaisa = legs.reduce((s, l) => s + l.amountPaisa, 0);
  const totalSettledPaisa = paidExternalPaisa + discountPaisa;
  if (totalSettledPaisa <= 0) {
    return { status: 'invalid', message: 'Payment or discount amount must be positive.' };
  }

  // Pre-auth SQL gate BEFORE reading customer balance (prevents PII/overpayment oracle)
  const auth = await resolveOwnerOrStaffAuthContext(scope, token, isStaff);
  if (!auth) return { status: 'denied' };
  const preGate = await auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings).first<PartyRuleDbRow>();
  if (preGate?.allowed !== 1) return { status: 'denied' };

  let customerId = rawCustomerId;
  if (isUnifiedPartyId(rawCustomerId)) {
    const resolved = await resolvePartyRoleSourceId(auth.db, { id: rawCustomerId, role: 'Customer' });
    if (resolved.status !== 'ok') {
      return { status: resolved.status, code: resolved.code, message: resolved.message };
    }
    customerId = resolved.sourceId;
  }

  await ensurePartyRulesTables(auth.db);

  // Idempotent replay
  const priorMeta = await auth.db
    .prepare('SELECT voucher_id, cash_paisa, bank_paisa, discount_paisa, excess_advance_paisa FROM owner_party_payment_meta WHERE operation_id = ? LIMIT 1')
    .bind(operationId)
    .first<PartyRuleDbRow>();
  if (priorMeta?.voucher_id) {
    return {
      status: 'replayed',
      entryId: String(priorMeta.voucher_id),
      amount: paisaToTk(Number(priorMeta.cash_paisa || 0) + Number(priorMeta.bank_paisa || 0)),
      discount: paisaToTk(priorMeta.discount_paisa),
      excessAdvance: paisaToTk(priorMeta.excess_advance_paisa),
    };
  }

  const cusExists = await auth.db
    .prepare("SELECT customer_id FROM owner_customer_master WHERE customer_id = ? AND status = 'Active' LIMIT 1")
    .bind(customerId)
    .first<PartyRuleDbRow>();
  if (!cusExists?.customer_id) return { status: 'not-found', message: 'Active Customer not found.' };

  // Resolve Cash vs Bank/MFS legs
  let cashPaisa = 0;
  let bankTotalPaisa = 0;
  const resolvedBankLegs: Array<{ readonly bankAccountId: string; readonly method: string; readonly amountPaisa: number }> = [];
  for (const leg of legs) {
    if (isCashMethod(leg.method)) {
      cashPaisa += leg.amountPaisa;
    } else {
      const bank = await resolveBankAccount(auth.db, leg.bankAccountId, leg.accountLabel || leg.method);
      if (!bank.id) return { status: 'conflict', message: `Active bank/MFS account not found for ${leg.method}.` };
      bankTotalPaisa += leg.amountPaisa;
      resolvedBankLegs.push({ bankAccountId: bank.id, method: leg.method, amountPaisa: leg.amountPaisa });
    }
  }

  // Rule 11A: Cash-only Require Cash Session gate
  const openCashSeq = await getOpenCashSessionSeq(auth.db);
  if (cashPaisa > 0 && openCashSeq === null && (await isCashSessionRequired(auth.db))) {
    return { status: 'session-required', message: 'Open a Cash Session before posting cash collections.' };
  }

  // Rule 6A: Overpayment confirmation gate
  const openDuePaisa = Math.max(0, await readCustomerNetDuePaisa(auth.db, customerId));
  const excessPaisa = Math.max(0, totalSettledPaisa - openDuePaisa);
  const keepExcessAsAdvance = payload.keepExcessAsAdvance === true;
  if (excessPaisa > 0 && !keepExcessAsAdvance) {
    return {
      status: 'overpayment-confirmation-required',
      code: 'OVERPAYMENT_CONFIRM_REQUIRED',
      openDuePaisa,
      excessPaisa,
      message: `Payment exceeds open due by ${formatTk(excessPaisa)}. Confirm keeping excess as Customer Advance.`,
    };
  }

  // Rule 4A: Hybrid Manual / FIFO invoice allocation
  const openInvoices: OpenBillCandidate[] = [];
  if (await hasTable(auth.db, 'owner_v2_sales')) {
    const invRows =
      (
        await auth.db
          .prepare(`
            SELECT invoice_id, sale_date, due_paisa
            FROM owner_v2_sales
            WHERE customer_id = ? AND status = 'Posted' AND due_paisa > 0
            ORDER BY sale_date ASC, sequence ASC LIMIT 200
          `)
          .bind(customerId)
          .all<PartyRuleDbRow>()
      )?.results || [];
    for (const r of invRows) {
      if (r.invoice_id) {
        openInvoices.push({
          billId: String(r.invoice_id),
          date: String(r.sale_date || ''),
          duePaisa: Number(r.due_paisa || 0),
        });
      }
    }
  }
  const manualAllocs = parseManualAllocationsInput(payload.allocations);
  const allocPlan = planHybridBillAllocation(openInvoices, Math.min(totalSettledPaisa, openDuePaisa), manualAllocs);

  const entryId = nextOwnerRecordId('CPY-', nowMs);
  const actorId = formatActorId(ownerSubject, isStaff);
  const ledgerMethod =
    cashPaisa > 0 && bankTotalPaisa === 0 ? 'Cash' : bankTotalPaisa > 0 ? 'Bank' : '';
  const firstBankId = resolvedBankLegs[0]?.bankAccountId || '';
  const refInvoice = allocPlan.allocations.length === 1 ? allocPlan.allocations[0].billId : '';

  const entryGuard = "EXISTS(SELECT 1 FROM owner_customer_ledger WHERE entry_id = ? AND status = 'Active')";
  const stmts: D1PreparedStatementLike[] = [
    auth.db
      .prepare(`
        INSERT INTO owner_customer_ledger(
          entry_id, customer_id, entry_date, entry_type, debit_paisa, credit_paisa,
          discount_paisa, payment_method, bank_account_id, invoice_id, notes_text,
          status, actor_id, created_at_ms
        )
        SELECT ?, ?, ?, 'Payment', 0, ?, ?, ?, ?, ?, ?, 'Active', ?, ?
        WHERE ${auth.sql}
          AND NOT EXISTS(SELECT 1 FROM owner_party_payment_meta WHERE operation_id = ?)
        RETURNING entry_id
      `)
      .bind(
        entryId,
        customerId,
        payDate,
        totalSettledPaisa,
        discountPaisa,
        ledgerMethod,
        firstBankId,
        refInvoice,
        note,
        actorId,
        nowMs,
        ...auth.bindings,
        operationId,
      ),
    auth.db
      .prepare(`
        INSERT INTO owner_party_payment_meta(
          voucher_id, operation_id, role, source_id, entry_date,
          cash_paisa, bank_paisa, discount_paisa, excess_advance_paisa,
          payments_json, allocations_json, cash_sequence, status, actor_id, created_at_ms, updated_at_ms
        )
        SELECT ?, ?, 'Customer', ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Active', ?, ?, ?
        WHERE ${auth.sql} AND ${entryGuard}
      `)
      .bind(
        entryId,
        operationId,
        customerId,
        payDate,
        cashPaisa,
        bankTotalPaisa,
        discountPaisa,
        excessPaisa,
        JSON.stringify(legs),
        JSON.stringify(allocPlan.allocations),
        cashPaisa > 0 && openCashSeq !== null ? openCashSeq : 0,
        actorId,
        nowMs,
        nowMs,
        ...auth.bindings,
        entryId,
      ),
  ];

  // Apply allocated amounts to V2 Sales invoices
  for (const alloc of allocPlan.allocations) {
    stmts.push(
      auth.db
        .prepare(`
          UPDATE owner_v2_sales
          SET paid_paisa = paid_paisa + ?, due_paisa = MAX(0, due_paisa - ?), updated_at_ms = ?
          WHERE invoice_id = ? AND status = 'Posted' AND ${auth.sql} AND ${entryGuard}
        `)
        .bind(alloc.amountPaisa, alloc.amountPaisa, nowMs, alloc.billId, ...auth.bindings, entryId),
    );
  }

  // Post strictly Cash leg to Cash Book (never discount or Bank/MFS!)
  if (cashPaisa > 0 && openCashSeq !== null && (await hasTable(auth.db, 'owner_cash_book'))) {
    const cshId = nextOwnerRecordId('CSH-CP-', nowMs);
    stmts.push(
      auth.db
        .prepare(`
          INSERT INTO owner_cash_book(
            entry_id, operation_id, cash_sequence, entry_date, source_module, source_id,
            debit_paisa, credit_paisa, description_text, notes_text, actor_id, created_at_ms
          )
          SELECT ?, ?, ?, ?, 'Customer Payment', ?, 0, ?, ?, ?, ?, ?
          WHERE ${auth.sql} AND ${entryGuard}
        `)
        .bind(
          cshId,
          `cpay:${operationId}`,
          openCashSeq,
          payDate,
          entryId,
          cashPaisa,
          `Customer Payment ${entryId}`,
          note,
          actorId,
          nowMs,
          ...auth.bindings,
          entryId,
        ),
    );
  }

  // Post Bank/MFS legs to Bank Book + update balances
  if (resolvedBankLegs.length > 0 && (await hasTable(auth.db, 'owner_bank_book'))) {
    for (let i = 0; i < resolvedBankLegs.length; i += 1) {
      const leg = resolvedBankLegs[i];
      const bkeId = nextOwnerRecordId('BKE-CP-', nowMs + i);
      stmts.push(
        auth.db
          .prepare(`
            INSERT INTO owner_bank_book(
              entry_id, bank_account_id, entry_date, entry_type, debit_paisa, credit_paisa,
              reference_text, description_text, notes_text, actor_id, created_at_ms
            )
            SELECT ?, ?, ?, 'Customer Payment', 0, ?, ?, ?, ?, ?, ?
            WHERE ${auth.sql} AND ${entryGuard}
          `)
          .bind(
            bkeId,
            leg.bankAccountId,
            payDate,
            leg.amountPaisa,
            entryId,
            `Customer Payment ${entryId} (${leg.method})`,
            note,
            actorId,
            nowMs,
            ...auth.bindings,
            entryId,
          ),
        auth.db
          .prepare(`
            UPDATE owner_bank_accounts
            SET current_balance_paisa = current_balance_paisa + ?
            WHERE account_id = ? AND ${auth.sql} AND ${entryGuard}
          `)
          .bind(leg.amountPaisa, leg.bankAccountId, ...auth.bindings, entryId),
      );
    }
  }

  if (await hasTable(auth.db, 'owner_audit_events')) {
    const audId = nextOwnerRecordId('AUD-CP-', nowMs);
    stmts.push(
      auth.db
        .prepare(`
          INSERT INTO owner_audit_events(
            event_id, source_module, action, reference_id, actor_id, summary_text, payload_json, created_at_ms
          )
          SELECT ?, 'parties', 'CUSTOMER_SPLIT_PAYMENT', ?, ?, ?, ?, ?
          WHERE ${auth.sql} AND ${entryGuard}
        `)
        .bind(
          audId,
          entryId,
          actorId,
          `Customer Payment ${entryId}: Paid ${formatTk(paidExternalPaisa)}${discountPaisa > 0 ? ` · Settlement Discount -${formatTk(discountPaisa)}` : ''}`,
          JSON.stringify({ entryId, customerId, cashPaisa, bankTotalPaisa, discountPaisa, excessPaisa, allocations: allocPlan.allocations }),
          nowMs,
          ...auth.bindings,
          entryId,
        ),
    );
  }

  stmts.push(auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings));
  const results = await auth.db.batch<D1QueryResultLike<PartyRuleDbRow>>(stmts);
  if (results.at(-1)?.results?.[0]?.allowed !== 1) return { status: 'denied' };
  if (results[0]?.results?.length !== 1) return { status: 'conflict', message: 'Customer payment could not be posted.' };

  return {
    status: 'created',
    entryId,
    customerId,
    amount: paisaToTk(paidExternalPaisa),
    discount: paisaToTk(discountPaisa),
    totalCleared: paisaToTk(totalSettledPaisa),
    excessAdvance: paisaToTk(excessPaisa),
    allocations: allocPlan.allocations,
  };
}

export async function updateOwnerCustomerPayment(
  scope: OwnerOrStaffWriteScopeLike | null | undefined,
  {
    token,
    ownerSubject,
    isStaff = false,
    entryId,
    payload: rawPayload,
    nowMs = Date.now(),
  }: {
    readonly token?: unknown;
    readonly ownerSubject?: unknown;
    readonly isStaff?: boolean;
    readonly entryId?: unknown;
    readonly payload?: unknown;
    readonly nowMs?: number;
  } = {},
) {
  if (typeof entryId !== 'string' || !ID_RE.test(entryId) || !rawPayload || typeof rawPayload !== 'object' || Array.isArray(rawPayload)) {
    return { status: 'invalid', message: 'Valid entryId and update payload are required.' };
  }
  const payload = rawPayload as Record<string, unknown>;
  const reason = cleanText(payload.reason ?? 'Customer receipt edited', 250);
  const payDate = cleanText(payload.date ?? payload.payDate ?? '', 10);
  const discountPaisa = toPaisa(payload.discount ?? 0, { allowZero: true });
  const legs = parseSplitLegs(payload.payments);
  if (!reason || !payDate || !DATE_RE.test(payDate) || discountPaisa === null || !legs) {
    return { status: 'invalid', message: 'Valid reason, date, discount, and payment legs are required.' };
  }

  const auth = await resolveOwnerOrStaffAuthContext(scope, token, isStaff);
  if (!auth) return { status: 'denied' };
  const preGate = await auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings).first<PartyRuleDbRow>();
  if (preGate?.allowed !== 1) return { status: 'denied' };

  await ensurePartyRulesTables(auth.db);

  const orig = await auth.db
    .prepare(`
      SELECT entry_id, customer_id, entry_date, credit_paisa, discount_paisa, payment_method, bank_account_id, notes_text, status
      FROM owner_customer_ledger
      WHERE entry_id = ? LIMIT 1
    `)
    .bind(entryId)
    .first<PartyRuleDbRow>();
  if (!orig) return { status: 'not-found', message: 'Customer payment not found.' };
  if (orig.status !== 'Active') return { status: 'conflict', message: 'Voided payment cannot be edited.' };

  const meta = await auth.db
    .prepare('SELECT cash_paisa, bank_paisa, payments_json, allocations_json, cash_sequence FROM owner_party_payment_meta WHERE voucher_id = ? LIMIT 1')
    .bind(entryId)
    .first<PartyRuleDbRow>();

  // Compute old Cash & Bank legs
  let oldCashPaisa = 0;
  const oldBankMap = new Map<string, number>();
  let oldAllocations: BillAllocationEntry[] = [];
  if (meta) {
    oldCashPaisa = Number(meta.cash_paisa || 0);
    try {
      const parsedLegs = JSON.parse(String(meta.payments_json || '[]')) as ParsedSplitPaymentLeg[];
      for (const l of parsedLegs) {
        if (!isCashMethod(l.method) && l.bankAccountId) {
          oldBankMap.set(l.bankAccountId, (oldBankMap.get(l.bankAccountId) || 0) + Number(l.amountPaisa || 0));
        }
      }
      oldAllocations = JSON.parse(String(meta.allocations_json || '[]')) as BillAllocationEntry[];
    } catch {
      oldAllocations = [];
    }
  } else {
    const oldPaid = Math.max(0, Number(orig.credit_paisa || 0) - Number(orig.discount_paisa || 0));
    if (orig.payment_method === 'Bank' && orig.bank_account_id) {
      oldBankMap.set(String(orig.bank_account_id), oldPaid);
    } else if (orig.payment_method === 'Cash') {
      oldCashPaisa = oldPaid;
    }
  }

  // Compute new Cash & Bank legs
  let newCashPaisa = 0;
  let newBankTotalPaisa = 0;
  const newBankMap = new Map<string, { amountPaisa: number; method: string }>();
  for (const leg of legs) {
    if (isCashMethod(leg.method)) {
      newCashPaisa += leg.amountPaisa;
    } else {
      const bank = await resolveBankAccount(auth.db, leg.bankAccountId, leg.accountLabel || leg.method);
      if (!bank.id) return { status: 'conflict', message: `Active bank/MFS account not found for ${leg.method}.` };
      newBankTotalPaisa += leg.amountPaisa;
      const cur = newBankMap.get(bank.id) || { amountPaisa: 0, method: leg.method };
      cur.amountPaisa += leg.amountPaisa;
      newBankMap.set(bank.id, cur);
    }
  }

  const cashDeltaPaisa = newCashPaisa - oldCashPaisa;
  const openCashSeq = await getOpenCashSessionSeq(auth.db);
  if (cashDeltaPaisa !== 0 && openCashSeq === null && (await isCashSessionRequired(auth.db))) {
    return { status: 'session-required', message: "Open today's Cash Session before posting a cash change on this receipt." };
  }

  const newTotalCreditPaisa = newCashPaisa + newBankTotalPaisa + discountPaisa;
  const newMethod = newCashPaisa > 0 && newBankTotalPaisa === 0 ? 'Cash' : newBankTotalPaisa > 0 ? 'Bank' : '';
  const firstBankId = [...newBankMap.keys()][0] || '';
  const actorId = formatActorId(ownerSubject, isStaff);
  const today = dhakaTodayIso(nowMs);
  const editGuard = "EXISTS(SELECT 1 FROM owner_customer_ledger WHERE entry_id = ? AND status = 'Active')";

  const stmts: D1PreparedStatementLike[] = [
    auth.db
      .prepare(`
        UPDATE owner_customer_ledger
        SET entry_date = ?, credit_paisa = ?, discount_paisa = ?, payment_method = ?,
            bank_account_id = ?, notes_text = ?
        WHERE entry_id = ? AND status = 'Active' AND ${auth.sql}
        RETURNING entry_id
      `)
      .bind(payDate, newTotalCreditPaisa, discountPaisa, newMethod, firstBankId, String(orig.notes_text || reason), entryId, ...auth.bindings),
  ];

  // Restore old invoice allocations if any
  for (const alloc of oldAllocations) {
    stmts.push(
      auth.db
        .prepare(`
          UPDATE owner_v2_sales
          SET paid_paisa = MAX(0, paid_paisa - ?), due_paisa = MIN(total_paisa, due_paisa + ?), updated_at_ms = ?
          WHERE invoice_id = ? AND status = 'Posted' AND ${auth.sql} AND ${editGuard}
        `)
        .bind(alloc.amountPaisa, alloc.amountPaisa, nowMs, alloc.billId, ...auth.bindings, entryId),
    );
  }

  if (meta) {
    stmts.push(
      auth.db
        .prepare(`
          UPDATE owner_party_payment_meta
          SET entry_date = ?, cash_paisa = ?, bank_paisa = ?, discount_paisa = ?,
              payments_json = ?, allocations_json = '[]', updated_at_ms = ?
          WHERE voucher_id = ? AND ${auth.sql} AND ${editGuard}
        `)
        .bind(payDate, newCashPaisa, newBankTotalPaisa, discountPaisa, JSON.stringify(legs), nowMs, entryId, ...auth.bindings, entryId),
    );
  }

  // Rule 10A: Book cash delta into today's open Cash Session (closed session untouched!)
  if (cashDeltaPaisa !== 0 && openCashSeq !== null && (await hasTable(auth.db, 'owner_cash_book'))) {
    const cshId = nextOwnerRecordId('CSH-CE-', nowMs);
    stmts.push(
      auth.db
        .prepare(`
          INSERT INTO owner_cash_book(
            entry_id, operation_id, cash_sequence, entry_date, source_module, source_id,
            debit_paisa, credit_paisa, description_text, notes_text, actor_id, created_at_ms
          )
          SELECT ?, ?, ?, ?, 'Customer Payment Edit', ?, ?, ?, ?, ?, ?, ?
          WHERE ${auth.sql} AND ${editGuard}
        `)
        .bind(
          cshId,
          `cpay-edit:${entryId}:${nowMs}`,
          openCashSeq,
          today,
          entryId,
          cashDeltaPaisa < 0 ? -cashDeltaPaisa : 0,
          cashDeltaPaisa > 0 ? cashDeltaPaisa : 0,
          `Edit Customer Payment ${entryId}`,
          reason,
          actorId,
          nowMs,
          ...auth.bindings,
          entryId,
        ),
    );
  }

  // Bank net deltas
  if (await hasTable(auth.db, 'owner_bank_book')) {
    const allBanks = new Set([...oldBankMap.keys(), ...newBankMap.keys()]);
    let idx = 0;
    for (const bankId of allBanks) {
      const oldAmt = oldBankMap.get(bankId) || 0;
      const newAmt = newBankMap.get(bankId)?.amountPaisa || 0;
      const delta = newAmt - oldAmt;
      if (delta === 0) continue;
      const bkeId = nextOwnerRecordId('BKE-CE-', nowMs + idx);
      idx += 1;
      stmts.push(
        auth.db
          .prepare(`
            INSERT INTO owner_bank_book(
              entry_id, bank_account_id, entry_date, entry_type, debit_paisa, credit_paisa,
              reference_text, description_text, notes_text, actor_id, created_at_ms
            )
            SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
            WHERE ${auth.sql} AND ${editGuard}
          `)
          .bind(
            bkeId,
            bankId,
            today,
            delta > 0 ? 'Customer Payment Edit' : 'Customer Payment Refund',
            delta < 0 ? -delta : 0,
            delta > 0 ? delta : 0,
            entryId,
            `Edit Customer Payment ${entryId}`,
            reason,
            actorId,
            nowMs,
            ...auth.bindings,
            entryId,
          ),
        auth.db
          .prepare(`
            UPDATE owner_bank_accounts
            SET current_balance_paisa = current_balance_paisa + ?
            WHERE account_id = ? AND ${auth.sql} AND ${editGuard}
          `)
          .bind(delta, bankId, ...auth.bindings, entryId),
      );
    }
  }

  if (await hasTable(auth.db, 'owner_audit_events')) {
    const audId = nextOwnerRecordId('AUD-CE-', nowMs);
    stmts.push(
      auth.db
        .prepare(`
          INSERT INTO owner_audit_events(
            event_id, source_module, action, reference_id, actor_id, summary_text, payload_json, created_at_ms
          )
          SELECT ?, 'parties', 'EDIT_CUSTOMER_PAYMENT', ?, ?, ?, ?, ?
          WHERE ${auth.sql} AND ${editGuard}
        `)
        .bind(
          audId,
          entryId,
          actorId,
          `Edited Customer Payment ${entryId}: cashDelta ${formatTk(cashDeltaPaisa)}`,
          JSON.stringify({ entryId, reason, cashDeltaPaisa, discountPaisa }),
          nowMs,
          ...auth.bindings,
          entryId,
        ),
    );
  }

  stmts.push(auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings));
  const results = await auth.db.batch<D1QueryResultLike<PartyRuleDbRow>>(stmts);
  if (results.at(-1)?.results?.[0]?.allowed !== 1) return { status: 'denied' };
  if (results[0]?.results?.length !== 1) return { status: 'conflict', message: 'Customer payment could not be updated.' };
  return {
    status: 'updated',
    entryId,
    cashDelta: paisaToTk(cashDeltaPaisa),
    discount: paisaToTk(discountPaisa),
  };
}

export async function voidOwnerCustomerPayment(
  scope: OwnerOrStaffWriteScopeLike | null | undefined,
  {
    token,
    ownerSubject,
    isStaff = false,
    entryId,
    reason = 'Customer payment voided',
    nowMs = Date.now(),
  }: {
    readonly token?: unknown;
    readonly ownerSubject?: unknown;
    readonly isStaff?: boolean;
    readonly entryId?: unknown;
    readonly reason?: unknown;
    readonly nowMs?: number;
  } = {},
) {
  if (typeof entryId !== 'string' || !ID_RE.test(entryId)) {
    return { status: 'invalid', message: 'Valid entryId is required.' };
  }
  const cleanReason = cleanText(reason, 250) || 'Customer payment voided';
  const auth = await resolveOwnerOrStaffAuthContext(scope, token, isStaff);
  if (!auth) return { status: 'denied' };
  const preGate = await auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings).first<PartyRuleDbRow>();
  if (preGate?.allowed !== 1) return { status: 'denied' };

  await ensurePartyRulesTables(auth.db);

  const orig = await auth.db
    .prepare(`
      SELECT entry_id, customer_id, entry_date, credit_paisa, discount_paisa, payment_method, bank_account_id, status
      FROM owner_customer_ledger WHERE entry_id = ? LIMIT 1
    `)
    .bind(entryId)
    .first<PartyRuleDbRow>();
  if (!orig) return { status: 'not-found', message: 'Customer payment not found.' };
  if (orig.status !== 'Active') return { status: 'conflict', message: 'Customer payment was already voided.' };

  const meta = await auth.db
    .prepare('SELECT cash_paisa, payments_json, allocations_json FROM owner_party_payment_meta WHERE voucher_id = ? LIMIT 1')
    .bind(entryId)
    .first<PartyRuleDbRow>();

  let cashToReverse = 0;
  const bankReversals = new Map<string, number>();
  let oldAllocations: BillAllocationEntry[] = [];
  if (meta) {
    cashToReverse = Number(meta.cash_paisa || 0);
    try {
      const parsedLegs = JSON.parse(String(meta.payments_json || '[]')) as ParsedSplitPaymentLeg[];
      for (const l of parsedLegs) {
        if (!isCashMethod(l.method) && l.bankAccountId) {
          bankReversals.set(l.bankAccountId, (bankReversals.get(l.bankAccountId) || 0) + Number(l.amountPaisa || 0));
        }
      }
      oldAllocations = JSON.parse(String(meta.allocations_json || '[]')) as BillAllocationEntry[];
    } catch {
      oldAllocations = [];
    }
  } else {
    const paid = Math.max(0, Number(orig.credit_paisa || 0) - Number(orig.discount_paisa || 0));
    if (orig.payment_method === 'Cash') cashToReverse = paid;
    else if (orig.payment_method === 'Bank' && orig.bank_account_id) bankReversals.set(String(orig.bank_account_id), paid);
  }

  const openCashSeq = await getOpenCashSessionSeq(auth.db);
  if (cashToReverse > 0 && openCashSeq === null && (await isCashSessionRequired(auth.db))) {
    return { status: 'session-required', message: "Open today's Cash Session before voiding a cash payment." };
  }

  const voidToken = nextOwnerRecordId('VD-', nowMs) + '-' + crypto.randomUUID().slice(0, 6);
  const lockGuard = 'EXISTS(SELECT 1 FROM owner_party_void_locks WHERE target_id = ? AND void_token = ?)';
  const lockBinds: readonly unknown[] = [entryId, voidToken];
  const actorId = formatActorId(ownerSubject, isStaff);
  const today = dhakaTodayIso(nowMs);

  const stmts: D1PreparedStatementLike[] = [
    auth.db
      .prepare(`
        INSERT INTO owner_party_void_locks(target_id, void_token, created_at_ms)
        SELECT ?, ?, ?
        WHERE ${auth.sql}
          AND EXISTS(SELECT 1 FROM owner_customer_ledger WHERE entry_id = ? AND status = 'Active')
          AND NOT EXISTS(SELECT 1 FROM owner_party_void_locks WHERE target_id = ?)
        RETURNING target_id
      `)
      .bind(entryId, voidToken, nowMs, ...auth.bindings, entryId, entryId),
    auth.db
      .prepare(`
        UPDATE owner_customer_ledger SET status = 'Cancelled'
        WHERE entry_id = ? AND status = 'Active' AND ${auth.sql} AND ${lockGuard}
      `)
      .bind(entryId, ...auth.bindings, ...lockBinds),
  ];

  if (meta) {
    stmts.push(
      auth.db
        .prepare(`
          UPDATE owner_party_payment_meta SET status = 'Voided', updated_at_ms = ?
          WHERE voucher_id = ? AND ${auth.sql} AND ${lockGuard}
        `)
        .bind(nowMs, entryId, ...auth.bindings, ...lockBinds),
    );
  }

  for (const alloc of oldAllocations) {
    stmts.push(
      auth.db
        .prepare(`
          UPDATE owner_v2_sales
          SET paid_paisa = MAX(0, paid_paisa - ?), due_paisa = MIN(total_paisa, due_paisa + ?), updated_at_ms = ?
          WHERE invoice_id = ? AND status = 'Posted' AND ${auth.sql} AND ${lockGuard}
        `)
        .bind(alloc.amountPaisa, alloc.amountPaisa, nowMs, alloc.billId, ...auth.bindings, ...lockBinds),
    );
  }

  if (cashToReverse > 0 && openCashSeq !== null && (await hasTable(auth.db, 'owner_cash_book'))) {
    const cshId = nextOwnerRecordId('CSH-CD-', nowMs);
    stmts.push(
      auth.db
        .prepare(`
          INSERT INTO owner_cash_book(
            entry_id, operation_id, cash_sequence, entry_date, source_module, source_id,
            debit_paisa, credit_paisa, description_text, notes_text, actor_id, created_at_ms
          )
          SELECT ?, ?, ?, ?, 'Customer Payment Delete', ?, ?, 0, ?, ?, ?, ?
          WHERE ${auth.sql} AND ${lockGuard}
        `)
        .bind(
          cshId,
          `cpay-void:${entryId}`,
          openCashSeq,
          today,
          entryId,
          cashToReverse,
          `Void Customer Payment ${entryId}`,
          cleanReason,
          actorId,
          nowMs,
          ...auth.bindings,
          ...lockBinds,
        ),
    );
  }

  if (bankReversals.size > 0 && (await hasTable(auth.db, 'owner_bank_book'))) {
    let idx = 0;
    for (const [bankId, amt] of bankReversals.entries()) {
      const bkeId = nextOwnerRecordId('BKE-CD-', nowMs + idx);
      idx += 1;
      stmts.push(
        auth.db
          .prepare(`
            INSERT INTO owner_bank_book(
              entry_id, bank_account_id, entry_date, entry_type, debit_paisa, credit_paisa,
              reference_text, description_text, notes_text, actor_id, created_at_ms
            )
            SELECT ?, ?, ?, 'Customer Payment Void', ?, 0, ?, ?, ?, ?, ?
            WHERE ${auth.sql} AND ${lockGuard}
          `)
          .bind(bkeId, bankId, today, amt, entryId, `Void Customer Payment ${entryId}`, cleanReason, actorId, nowMs, ...auth.bindings, ...lockBinds),
        auth.db
          .prepare(`
            UPDATE owner_bank_accounts
            SET current_balance_paisa = current_balance_paisa - ?
            WHERE account_id = ? AND ${auth.sql} AND ${lockGuard}
          `)
          .bind(amt, bankId, ...auth.bindings, ...lockBinds),
      );
    }
  }

  if (await hasTable(auth.db, 'owner_audit_events')) {
    const audId = nextOwnerRecordId('AUD-CD-', nowMs);
    stmts.push(
      auth.db
        .prepare(`
          INSERT INTO owner_audit_events(
            event_id, source_module, action, reference_id, actor_id, summary_text, payload_json, created_at_ms
          )
          SELECT ?, 'parties', 'VOID_CUSTOMER_PAYMENT', ?, ?, ?, ?, ?
          WHERE ${auth.sql} AND ${lockGuard}
        `)
        .bind(audId, entryId, actorId, `Voided Customer Payment ${entryId}`, JSON.stringify({ entryId, reason: cleanReason }), nowMs, ...auth.bindings, ...lockBinds),
    );
  }

  stmts.push(auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings));
  try {
    const results = await auth.db.batch<D1QueryResultLike<PartyRuleDbRow>>(stmts);
    if (results.at(-1)?.results?.[0]?.allowed !== 1) return { status: 'denied' };
    if (results[0]?.results?.length !== 1) return { status: 'conflict', message: 'Customer payment was already voided.' };
    return { status: 'voided', entryId };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err ?? '');
    if (/UNIQUE constraint failed: owner_party_void_locks/i.test(msg)) {
      return { status: 'conflict', message: 'Customer payment was already voided.' };
    }
    if (/OWNER_CASH_INSUFFICIENT_DRAWER/i.test(msg)) {
      return { status: 'insufficient-drawer', message: 'Insufficient cash in open drawer to void this cash receipt.' };
    }
    throw err;
  }
}

// ============================================================================
// 6. SUPPLIER SPLIT PAYMENT + HYBRID ALLOCATION + EDIT / VOID
// ============================================================================

export async function postOwnerSupplierSplitPayment(
  scope: OwnerOrStaffWriteScopeLike | null | undefined,
  {
    token,
    ownerSubject,
    isStaff = false,
    payload: rawPayload,
    nowMs = Date.now(),
  }: {
    readonly token?: unknown;
    readonly ownerSubject?: unknown;
    readonly isStaff?: boolean;
    readonly payload?: unknown;
    readonly nowMs?: number;
  } = {},
) {
  if (!rawPayload || typeof rawPayload !== 'object' || Array.isArray(rawPayload)) {
    return { status: 'invalid', message: 'Valid supplier payment payload is required.' };
  }
  const payload = rawPayload as Record<string, unknown>;
  const rawSupplierId = cleanText(payload.supplierId ?? '', 48) || '';
  if (!SUP_ID_RE.test(rawSupplierId) && !isUnifiedPartyId(rawSupplierId)) {
    return { status: 'invalid', message: 'Valid Supplier ID is required.' };
  }
  const operationId = cleanText(payload.operationId ?? '', 64) || crypto.randomUUID();
  const payDate = cleanText(payload.date ?? payload.paidDate ?? '', 10) || dhakaTodayIso(nowMs);
  const discountPaisa = toPaisa(payload.discount ?? 0, { allowZero: true });
  const note = cleanText(payload.note ?? payload.notes ?? '', 300);
  const legs = parseSplitLegs(payload.payments);
  if (!OP_RE.test(operationId) || !DATE_RE.test(payDate) || discountPaisa === null || note === null || !legs) {
    return { status: 'invalid', message: 'Valid operationId, date, payment legs, and discount are required.' };
  }

  const paidExternalPaisa = legs.reduce((s, l) => s + l.amountPaisa, 0);
  const totalClearedPaisa = paidExternalPaisa + discountPaisa;
  if (paidExternalPaisa <= 0) {
    return { status: 'invalid', message: 'Supplier payment amount must be positive.' };
  }

  const auth = await resolveOwnerOrStaffAuthContext(scope, token, isStaff);
  if (!auth) return { status: 'denied' };
  const preGate = await auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings).first<PartyRuleDbRow>();
  if (preGate?.allowed !== 1) return { status: 'denied' };

  let supplierId = rawSupplierId;
  if (isUnifiedPartyId(rawSupplierId)) {
    const resolved = await resolvePartyRoleSourceId(auth.db, { id: rawSupplierId, role: 'Supplier' });
    if (resolved.status !== 'ok') {
      return { status: resolved.status, code: resolved.code, message: resolved.message };
    }
    supplierId = resolved.sourceId;
  }

  await ensurePartyRulesTables(auth.db);

  const priorMeta = await auth.db
    .prepare('SELECT voucher_id, cash_paisa, bank_paisa, discount_paisa FROM owner_party_payment_meta WHERE operation_id = ? LIMIT 1')
    .bind(operationId)
    .first<PartyRuleDbRow>();
  if (priorMeta?.voucher_id) {
    return {
      status: 'replayed',
      paymentId: String(priorMeta.voucher_id),
      amount: paisaToTk(Number(priorMeta.cash_paisa || 0) + Number(priorMeta.bank_paisa || 0)),
      discount: paisaToTk(priorMeta.discount_paisa),
    };
  }

  const supRow = await auth.db
    .prepare(`
      SELECT s.supplier_id, s.current_due_paisa, p.display_name
      FROM owner_supplier_master s
      LEFT JOIN parties p ON p.party_id = s.party_id
      WHERE s.supplier_id = ? AND s.status = 'Active' LIMIT 1
    `)
    .bind(supplierId)
    .first<PartyRuleDbRow>();
  if (!supRow?.supplier_id) return { status: 'not-found', message: 'Active Supplier not found.' };

  let cashPaisa = 0;
  let bankTotalPaisa = 0;
  const resolvedBankLegs: Array<{ readonly bankAccountId: string; readonly method: string; readonly amountPaisa: number }> = [];
  for (const leg of legs) {
    if (isCashMethod(leg.method)) {
      cashPaisa += leg.amountPaisa;
    } else {
      const bank = await resolveBankAccount(auth.db, leg.bankAccountId, leg.accountLabel || leg.method);
      if (!bank.id) return { status: 'conflict', message: `Active bank/MFS account not found for ${leg.method}.` };
      bankTotalPaisa += leg.amountPaisa;
      resolvedBankLegs.push({ bankAccountId: bank.id, method: leg.method, amountPaisa: leg.amountPaisa });
    }
  }

  const openCashSeq = await getOpenCashSessionSeq(auth.db);
  if (cashPaisa > 0 && openCashSeq === null && (await isCashSessionRequired(auth.db))) {
    return { status: 'session-required', message: 'Open a Cash Session before posting cash supplier payments.' };
  }

  const openDuePaisa = Math.max(0, Number(supRow.current_due_paisa || 0));
  const excessPaisa = Math.max(0, totalClearedPaisa - openDuePaisa);
  if (excessPaisa > 0 && payload.keepExcessAsAdvance !== true) {
    return {
      status: 'overpayment-confirmation-required',
      code: 'OVERPAYMENT_CONFIRM_REQUIRED',
      openDuePaisa,
      excessPaisa,
      message: `Payment exceeds supplier payable by ${formatTk(excessPaisa)}. Confirm keeping excess as Supplier Advance.`,
    };
  }

  const openPurchases: OpenBillCandidate[] = [];
  if (await hasTable(auth.db, 'owner_v2_purchases')) {
    const purRows =
      (
        await auth.db
          .prepare(`
            SELECT purchase_id, purchase_date, due_paisa
            FROM owner_v2_purchases
            WHERE supplier_id = ? AND status = 'Posted' AND due_paisa > 0
            ORDER BY purchase_date ASC, sequence ASC LIMIT 200
          `)
          .bind(supplierId)
          .all<PartyRuleDbRow>()
      )?.results || [];
    for (const r of purRows) {
      if (r.purchase_id) {
        openPurchases.push({
          billId: String(r.purchase_id),
          date: String(r.purchase_date || ''),
          duePaisa: Number(r.due_paisa || 0),
        });
      }
    }
  }
  const manualAllocs = parseManualAllocationsInput(payload.allocations);
  const allocPlan = planHybridBillAllocation(openPurchases, Math.min(totalClearedPaisa, openDuePaisa), manualAllocs);

  const paymentId = nextOwnerRecordId('SPV-', nowMs);
  const actorId = formatActorId(ownerSubject, isStaff);
  const paymentMethod = legs.length > 1 ? 'Split' : legs[0]?.method || 'Cash';
  const primaryBankId = resolvedBankLegs[0]?.bankAccountId || '';
  const supplierName = String(supRow.display_name || supplierId);
  const payGuard = "EXISTS(SELECT 1 FROM owner_v2_supplier_payments WHERE payment_id = ? AND status = 'Posted')";

  const stmts: D1PreparedStatementLike[] = [
    auth.db
      .prepare(`
        INSERT INTO owner_v2_supplier_payments(
          payment_id, operation_id, supplier_id, supplier_name, paid_date,
          amount_paisa, discount_paisa, payment_method, bank_account_id, payments_json,
          reference_text, notes_text, status, actor_id, created_at_ms
        )
        SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Posted', ?, ?
        WHERE ${auth.sql}
          AND NOT EXISTS(SELECT 1 FROM owner_v2_supplier_payments WHERE operation_id = ?)
        RETURNING payment_id
      `)
      .bind(
        paymentId,
        operationId,
        supplierId,
        supplierName,
        payDate,
        paidExternalPaisa,
        discountPaisa,
        paymentMethod,
        primaryBankId,
        JSON.stringify(legs),
        allocPlan.allocations.length === 1 ? allocPlan.allocations[0].billId : '',
        note,
        actorId,
        nowMs,
        ...auth.bindings,
        operationId,
      ),
    auth.db
      .prepare(`
        UPDATE owner_supplier_master
        SET current_due_paisa = MAX(0, current_due_paisa - ?)
        WHERE supplier_id = ? AND ${auth.sql} AND ${payGuard}
      `)
      .bind(totalClearedPaisa, supplierId, ...auth.bindings, paymentId),
    auth.db
      .prepare(`
        INSERT INTO owner_party_payment_meta(
          voucher_id, operation_id, role, source_id, entry_date,
          cash_paisa, bank_paisa, discount_paisa, excess_advance_paisa,
          payments_json, allocations_json, cash_sequence, status, actor_id, created_at_ms, updated_at_ms
        )
        SELECT ?, ?, 'Supplier', ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Active', ?, ?, ?
        WHERE ${auth.sql} AND ${payGuard}
      `)
      .bind(
        paymentId,
        operationId,
        supplierId,
        payDate,
        cashPaisa,
        bankTotalPaisa,
        discountPaisa,
        excessPaisa,
        JSON.stringify(legs),
        JSON.stringify(allocPlan.allocations),
        cashPaisa > 0 && openCashSeq !== null ? openCashSeq : 0,
        actorId,
        nowMs,
        nowMs,
        ...auth.bindings,
        paymentId,
      ),
  ];

  for (const alloc of allocPlan.allocations) {
    stmts.push(
      auth.db
        .prepare(`
          UPDATE owner_v2_purchases
          SET paid_paisa = paid_paisa + ?, due_paisa = MAX(0, due_paisa - ?), updated_at_ms = ?
          WHERE purchase_id = ? AND status = 'Posted' AND ${auth.sql} AND ${payGuard}
        `)
        .bind(alloc.amountPaisa, alloc.amountPaisa, nowMs, alloc.billId, ...auth.bindings, paymentId),
    );
  }

  if (cashPaisa > 0 && openCashSeq !== null && (await hasTable(auth.db, 'owner_cash_book'))) {
    const cshId = nextOwnerRecordId('CSH-SP-', nowMs);
    stmts.push(
      auth.db
        .prepare(`
          INSERT INTO owner_cash_book(
            entry_id, operation_id, cash_sequence, entry_date, source_module, source_id,
            debit_paisa, credit_paisa, description_text, notes_text, actor_id, created_at_ms
          )
          SELECT ?, ?, ?, ?, 'Manual Adjustment', ?, ?, 0, ?, ?, ?, ?
          WHERE ${auth.sql} AND ${payGuard}
        `)
        .bind(cshId, `spay:${operationId}`, openCashSeq, payDate, paymentId, cashPaisa, `Supplier Payment ${paymentId} (${supplierName})`, note, actorId, nowMs, ...auth.bindings, paymentId),
    );
  }

  if (resolvedBankLegs.length > 0 && (await hasTable(auth.db, 'owner_bank_book'))) {
    for (let i = 0; i < resolvedBankLegs.length; i += 1) {
      const leg = resolvedBankLegs[i];
      const bkeId = nextOwnerRecordId('BKE-SP-', nowMs + i);
      stmts.push(
        auth.db
          .prepare(`
            INSERT INTO owner_bank_book(
              entry_id, bank_account_id, entry_date, entry_type, debit_paisa, credit_paisa,
              reference_text, description_text, notes_text, actor_id, created_at_ms
            )
            SELECT ?, ?, ?, 'Supplier Payment', ?, 0, ?, ?, ?, ?, ?
            WHERE ${auth.sql} AND ${payGuard}
          `)
          .bind(bkeId, leg.bankAccountId, payDate, leg.amountPaisa, paymentId, `Supplier Payment ${paymentId} (${leg.method})`, note, actorId, nowMs, ...auth.bindings, paymentId),
        auth.db
          .prepare(`
            UPDATE owner_bank_accounts
            SET current_balance_paisa = current_balance_paisa - ?
            WHERE account_id = ? AND ${auth.sql} AND ${payGuard}
          `)
          .bind(leg.amountPaisa, leg.bankAccountId, ...auth.bindings, paymentId),
      );
    }
  }

  stmts.push(auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings));
  const results = await auth.db.batch<D1QueryResultLike<PartyRuleDbRow>>(stmts);
  if (results.at(-1)?.results?.[0]?.allowed !== 1) return { status: 'denied' };
  if (results[0]?.results?.length !== 1) return { status: 'conflict', message: 'Supplier payment could not be posted.' };

  return {
    status: 'created',
    paymentId,
    supplierId,
    amount: paisaToTk(paidExternalPaisa),
    discount: paisaToTk(discountPaisa),
    allocations: allocPlan.allocations,
  };
}

export async function updateOwnerSupplierPayment(
  scope: OwnerOrStaffWriteScopeLike | null | undefined,
  {
    token,
    ownerSubject,
    isStaff = false,
    paymentId,
    payload: rawPayload,
    nowMs = Date.now(),
  }: {
    readonly token?: unknown;
    readonly ownerSubject?: unknown;
    readonly isStaff?: boolean;
    readonly paymentId?: unknown;
    readonly payload?: unknown;
    readonly nowMs?: number;
  } = {},
) {
  if (typeof paymentId !== 'string' || !ID_RE.test(paymentId) || !rawPayload || typeof rawPayload !== 'object' || Array.isArray(rawPayload)) {
    return { status: 'invalid', message: 'Valid paymentId and update payload are required.' };
  }
  const payload = rawPayload as Record<string, unknown>;
  const reason = cleanText(payload.reason ?? 'Supplier payment edited', 250);
  const payDate = cleanText(payload.date ?? payload.paidDate ?? '', 10);
  const discountPaisa = toPaisa(payload.discount ?? 0, { allowZero: true });
  const legs = parseSplitLegs(payload.payments);
  if (!reason || !payDate || !DATE_RE.test(payDate) || discountPaisa === null || !legs) {
    return { status: 'invalid', message: 'Valid reason, date, discount, and payment legs are required.' };
  }

  const auth = await resolveOwnerOrStaffAuthContext(scope, token, isStaff);
  if (!auth) return { status: 'denied' };
  const preGate = await auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings).first<PartyRuleDbRow>();
  if (preGate?.allowed !== 1) return { status: 'denied' };

  await ensurePartyRulesTables(auth.db);

  const orig = await auth.db
    .prepare('SELECT payment_id, supplier_id, amount_paisa, discount_paisa, payments_json, status FROM owner_v2_supplier_payments WHERE payment_id = ? LIMIT 1')
    .bind(paymentId)
    .first<PartyRuleDbRow>();
  if (!orig) return { status: 'not-found', message: 'Supplier payment not found.' };
  if (orig.status !== 'Posted') return { status: 'conflict', message: 'Voided supplier payment cannot be edited.' };

  const meta = await auth.db
    .prepare('SELECT cash_paisa, payments_json, allocations_json FROM owner_party_payment_meta WHERE voucher_id = ? LIMIT 1')
    .bind(paymentId)
    .first<PartyRuleDbRow>();

  let oldCashPaisa = 0;
  const oldBankMap = new Map<string, number>();
  let oldAllocations: BillAllocationEntry[] = [];
  const rawOldLegs = meta?.payments_json || orig.payments_json || '[]';
  try {
    const parsed = JSON.parse(String(rawOldLegs)) as ParsedSplitPaymentLeg[];
    for (const l of parsed) {
      if (isCashMethod(l.method)) oldCashPaisa += Number(l.amountPaisa || 0);
      else if (l.bankAccountId) oldBankMap.set(l.bankAccountId, (oldBankMap.get(l.bankAccountId) || 0) + Number(l.amountPaisa || 0));
    }
    if (meta?.allocations_json) oldAllocations = JSON.parse(String(meta.allocations_json)) as BillAllocationEntry[];
  } catch {
    oldAllocations = [];
  }

  let newCashPaisa = 0;
  let newBankTotalPaisa = 0;
  const newBankMap = new Map<string, { amountPaisa: number; method: string }>();
  for (const leg of legs) {
    if (isCashMethod(leg.method)) {
      newCashPaisa += leg.amountPaisa;
    } else {
      const bank = await resolveBankAccount(auth.db, leg.bankAccountId, leg.accountLabel || leg.method);
      if (!bank.id) return { status: 'conflict', message: `Active bank/MFS account not found for ${leg.method}.` };
      newBankTotalPaisa += leg.amountPaisa;
      const cur = newBankMap.get(bank.id) || { amountPaisa: 0, method: leg.method };
      cur.amountPaisa += leg.amountPaisa;
      newBankMap.set(bank.id, cur);
    }
  }

  // Note: for Supplier payments, Cash outflow increases when newCashPaisa > oldCashPaisa (debit cash book)
  const cashOutDeltaPaisa = newCashPaisa - oldCashPaisa;
  const openCashSeq = await getOpenCashSessionSeq(auth.db);
  if (cashOutDeltaPaisa !== 0 && openCashSeq === null && (await isCashSessionRequired(auth.db))) {
    return { status: 'session-required', message: "Open today's Cash Session before posting a cash change on this supplier payment." };
  }

  const oldClearedPaisa = Number(orig.amount_paisa || 0) + Number(orig.discount_paisa || 0);
  const newPaidExternalPaisa = newCashPaisa + newBankTotalPaisa;
  const newClearedPaisa = newPaidExternalPaisa + discountPaisa;
  const dueDeltaPaisa = oldClearedPaisa - newClearedPaisa;

  const manualAllocs = parseManualAllocationsInput(payload.allocations);
  const newAllocations = manualAllocs ?? oldAllocations;

  const supplierId = String(orig.supplier_id || '');
  const actorId = formatActorId(ownerSubject, isStaff);
  const today = dhakaTodayIso(nowMs);
  const payGuard = "EXISTS(SELECT 1 FROM owner_v2_supplier_payments WHERE payment_id = ? AND status = 'Posted')";

  const stmts: D1PreparedStatementLike[] = [
    auth.db
      .prepare(`
        UPDATE owner_v2_supplier_payments
        SET paid_date = ?, amount_paisa = ?, discount_paisa = ?,
            payment_method = ?, bank_account_id = ?, payments_json = ?
        WHERE payment_id = ? AND status = 'Posted' AND ${auth.sql}
        RETURNING payment_id
      `)
      .bind(
        payDate,
        newPaidExternalPaisa,
        discountPaisa,
        legs.length > 1 ? 'Split' : legs[0]?.method || 'Cash',
        [...newBankMap.keys()][0] || '',
        JSON.stringify(legs),
        paymentId,
        ...auth.bindings,
      ),
  ];

  if (dueDeltaPaisa !== 0) {
    stmts.push(
      auth.db
        .prepare(`
          UPDATE owner_supplier_master
          SET current_due_paisa = MAX(0, current_due_paisa + ?)
          WHERE supplier_id = ? AND ${auth.sql} AND ${payGuard}
        `)
        .bind(dueDeltaPaisa, supplierId, ...auth.bindings, paymentId),
    );
  }

  for (const alloc of oldAllocations) {
    stmts.push(
      auth.db
        .prepare(`
          UPDATE owner_v2_purchases
          SET paid_paisa = MAX(0, paid_paisa - ?), due_paisa = MIN(total_paisa, due_paisa + ?), updated_at_ms = ?
          WHERE purchase_id = ? AND status = 'Posted' AND ${auth.sql} AND ${payGuard}
        `)
        .bind(alloc.amountPaisa, alloc.amountPaisa, nowMs, alloc.billId, ...auth.bindings, paymentId),
    );
  }
  for (const alloc of newAllocations) {
    stmts.push(
      auth.db
        .prepare(`
          UPDATE owner_v2_purchases
          SET paid_paisa = paid_paisa + ?, due_paisa = MAX(0, due_paisa - ?), updated_at_ms = ?
          WHERE purchase_id = ? AND status = 'Posted' AND ${auth.sql} AND ${payGuard}
        `)
        .bind(alloc.amountPaisa, alloc.amountPaisa, nowMs, alloc.billId, ...auth.bindings, paymentId),
    );
  }

  if (meta) {
    stmts.push(
      auth.db
        .prepare(`
          UPDATE owner_party_payment_meta
          SET entry_date = ?, cash_paisa = ?, bank_paisa = ?, discount_paisa = ?,
              payments_json = ?, allocations_json = ?, updated_at_ms = ?
          WHERE voucher_id = ? AND ${auth.sql} AND ${payGuard}
        `)
        .bind(payDate, newCashPaisa, newBankTotalPaisa, discountPaisa, JSON.stringify(legs), JSON.stringify(newAllocations), nowMs, paymentId, ...auth.bindings, paymentId),
    );
  }

  if (cashOutDeltaPaisa !== 0 && openCashSeq !== null && (await hasTable(auth.db, 'owner_cash_book'))) {
    const cshId = nextOwnerRecordId('CSH-SE-', nowMs);
    stmts.push(
      auth.db
        .prepare(`
          INSERT INTO owner_cash_book(
            entry_id, operation_id, cash_sequence, entry_date, source_module, source_id,
            debit_paisa, credit_paisa, description_text, notes_text, actor_id, created_at_ms
          )
          SELECT ?, ?, ?, ?, 'Supplier Payment Edit', ?, ?, ?, ?, ?, ?, ?
          WHERE ${auth.sql} AND ${payGuard}
        `)
        .bind(
          cshId,
          `spay-edit:${paymentId}:${nowMs}`,
          openCashSeq,
          today,
          paymentId,
          cashOutDeltaPaisa > 0 ? cashOutDeltaPaisa : 0,
          cashOutDeltaPaisa < 0 ? -cashOutDeltaPaisa : 0,
          `Edit Supplier Payment ${paymentId}`,
          reason,
          actorId,
          nowMs,
          ...auth.bindings,
          paymentId,
        ),
    );
  }

  if (await hasTable(auth.db, 'owner_bank_book')) {
    const allBanks = new Set([...oldBankMap.keys(), ...newBankMap.keys()]);
    let idx = 0;
    for (const bankId of allBanks) {
      const oldOut = oldBankMap.get(bankId) || 0;
      const newOut = newBankMap.get(bankId)?.amountPaisa || 0;
      const outDelta = newOut - oldOut;
      if (outDelta === 0) continue;
      const bkeId = nextOwnerRecordId('BKE-SE-', nowMs + idx);
      idx += 1;
      stmts.push(
        auth.db
          .prepare(`
            INSERT INTO owner_bank_book(
              entry_id, bank_account_id, entry_date, entry_type, debit_paisa, credit_paisa,
              reference_text, description_text, notes_text, actor_id, created_at_ms
            )
            SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
            WHERE ${auth.sql} AND ${payGuard}
          `)
          .bind(
            bkeId,
            bankId,
            today,
            outDelta > 0 ? 'Supplier Payment Edit' : 'Supplier Payment Refund',
            outDelta > 0 ? outDelta : 0,
            outDelta < 0 ? -outDelta : 0,
            paymentId,
            `Edit Supplier Payment ${paymentId}`,
            reason,
            actorId,
            nowMs,
            ...auth.bindings,
            paymentId,
          ),
        auth.db
          .prepare(`
            UPDATE owner_bank_accounts
            SET current_balance_paisa = current_balance_paisa - ?
            WHERE account_id = ? AND ${auth.sql} AND ${payGuard}
          `)
          .bind(outDelta, bankId, ...auth.bindings, paymentId),
      );
    }
  }

  stmts.push(auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings));
  const results = await auth.db.batch<D1QueryResultLike<PartyRuleDbRow>>(stmts);
  if (results.at(-1)?.results?.[0]?.allowed !== 1) return { status: 'denied' };
  if (results[0]?.results?.length !== 1) return { status: 'conflict', message: 'Supplier payment could not be updated.' };
  return { status: 'updated', paymentId, cashOutDelta: paisaToTk(cashOutDeltaPaisa) };
}

export async function voidOwnerSupplierPayment(
  scope: OwnerOrStaffWriteScopeLike | null | undefined,
  {
    token,
    ownerSubject,
    isStaff = false,
    paymentId,
    reason = 'Supplier payment voided',
    nowMs = Date.now(),
  }: {
    readonly token?: unknown;
    readonly ownerSubject?: unknown;
    readonly isStaff?: boolean;
    readonly paymentId?: unknown;
    readonly reason?: unknown;
    readonly nowMs?: number;
  } = {},
) {
  if (typeof paymentId !== 'string' || !ID_RE.test(paymentId)) {
    return { status: 'invalid', message: 'Valid paymentId is required.' };
  }
  const cleanReason = cleanText(reason, 250) || 'Supplier payment voided';
  const auth = await resolveOwnerOrStaffAuthContext(scope, token, isStaff);
  if (!auth) return { status: 'denied' };
  const preGate = await auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings).first<PartyRuleDbRow>();
  if (preGate?.allowed !== 1) return { status: 'denied' };

  await ensurePartyRulesTables(auth.db);

  const orig = await auth.db
    .prepare('SELECT payment_id, supplier_id, amount_paisa, discount_paisa, payments_json, status FROM owner_v2_supplier_payments WHERE payment_id = ? LIMIT 1')
    .bind(paymentId)
    .first<PartyRuleDbRow>();
  if (!orig) return { status: 'not-found', message: 'Supplier payment not found.' };
  if (orig.status !== 'Posted') return { status: 'conflict', message: 'Supplier payment was already voided.' };

  const meta = await auth.db
    .prepare('SELECT cash_paisa, payments_json, allocations_json FROM owner_party_payment_meta WHERE voucher_id = ? LIMIT 1')
    .bind(paymentId)
    .first<PartyRuleDbRow>();

  let cashToRestore = 0;
  const bankRestores = new Map<string, number>();
  let oldAllocations: BillAllocationEntry[] = [];
  const rawLegs = meta?.payments_json || orig.payments_json || '[]';
  try {
    const parsed = JSON.parse(String(rawLegs)) as ParsedSplitPaymentLeg[];
    for (const l of parsed) {
      if (isCashMethod(l.method)) cashToRestore += Number(l.amountPaisa || 0);
      else if (l.bankAccountId) bankRestores.set(l.bankAccountId, (bankRestores.get(l.bankAccountId) || 0) + Number(l.amountPaisa || 0));
    }
    if (meta?.allocations_json) oldAllocations = JSON.parse(String(meta.allocations_json)) as BillAllocationEntry[];
  } catch {
    oldAllocations = [];
  }

  const openCashSeq = await getOpenCashSessionSeq(auth.db);
  if (cashToRestore > 0 && openCashSeq === null && (await isCashSessionRequired(auth.db))) {
    return { status: 'session-required', message: "Open today's Cash Session before voiding a cash supplier payment." };
  }

  const totalRestoreDue = Number(orig.amount_paisa || 0) + Number(orig.discount_paisa || 0);
  const voidToken = nextOwnerRecordId('VD-', nowMs) + '-' + crypto.randomUUID().slice(0, 6);
  const lockGuard = 'EXISTS(SELECT 1 FROM owner_party_void_locks WHERE target_id = ? AND void_token = ?)';
  const lockBinds: readonly unknown[] = [paymentId, voidToken];
  const actorId = formatActorId(ownerSubject, isStaff);
  const today = dhakaTodayIso(nowMs);

  const stmts: D1PreparedStatementLike[] = [
    auth.db
      .prepare(`
        INSERT INTO owner_party_void_locks(target_id, void_token, created_at_ms)
        SELECT ?, ?, ?
        WHERE ${auth.sql}
          AND EXISTS(SELECT 1 FROM owner_v2_supplier_payments WHERE payment_id = ? AND status = 'Posted')
          AND NOT EXISTS(SELECT 1 FROM owner_party_void_locks WHERE target_id = ?)
        RETURNING target_id
      `)
      .bind(paymentId, voidToken, nowMs, ...auth.bindings, paymentId, paymentId),
    auth.db
      .prepare(`
        UPDATE owner_v2_supplier_payments SET status = 'Voided'
        WHERE payment_id = ? AND status = 'Posted' AND ${auth.sql} AND ${lockGuard}
      `)
      .bind(paymentId, ...auth.bindings, ...lockBinds),
    auth.db
      .prepare(`
        UPDATE owner_supplier_master
        SET current_due_paisa = current_due_paisa + ?
        WHERE supplier_id = ? AND ${auth.sql} AND ${lockGuard}
      `)
      .bind(totalRestoreDue, String(orig.supplier_id || ''), ...auth.bindings, ...lockBinds),
  ];

  if (meta) {
    stmts.push(
      auth.db
        .prepare(`
          UPDATE owner_party_payment_meta SET status = 'Voided', updated_at_ms = ?
          WHERE voucher_id = ? AND ${auth.sql} AND ${lockGuard}
        `)
        .bind(nowMs, paymentId, ...auth.bindings, ...lockBinds),
    );
  }

  for (const alloc of oldAllocations) {
    stmts.push(
      auth.db
        .prepare(`
          UPDATE owner_v2_purchases
          SET paid_paisa = MAX(0, paid_paisa - ?), due_paisa = MIN(total_paisa, due_paisa + ?), updated_at_ms = ?
          WHERE purchase_id = ? AND status = 'Posted' AND ${auth.sql} AND ${lockGuard}
        `)
        .bind(alloc.amountPaisa, alloc.amountPaisa, nowMs, alloc.billId, ...auth.bindings, ...lockBinds),
    );
  }

  if (cashToRestore > 0 && openCashSeq !== null && (await hasTable(auth.db, 'owner_cash_book'))) {
    const cshId = nextOwnerRecordId('CSH-SD-', nowMs);
    stmts.push(
      auth.db
        .prepare(`
          INSERT INTO owner_cash_book(
            entry_id, operation_id, cash_sequence, entry_date, source_module, source_id,
            debit_paisa, credit_paisa, description_text, notes_text, actor_id, created_at_ms
          )
          SELECT ?, ?, ?, ?, 'Supplier Payment Delete', ?, 0, ?, ?, ?, ?, ?
          WHERE ${auth.sql} AND ${lockGuard}
        `)
        .bind(cshId, `spay-void:${paymentId}`, openCashSeq, today, paymentId, cashToRestore, `Void Supplier Payment ${paymentId}`, cleanReason, actorId, nowMs, ...auth.bindings, ...lockBinds),
    );
  }

  if (bankRestores.size > 0 && (await hasTable(auth.db, 'owner_bank_book'))) {
    let idx = 0;
    for (const [bankId, amt] of bankRestores.entries()) {
      const bkeId = nextOwnerRecordId('BKE-SD-', nowMs + idx);
      idx += 1;
      stmts.push(
        auth.db
          .prepare(`
            INSERT INTO owner_bank_book(
              entry_id, bank_account_id, entry_date, entry_type, debit_paisa, credit_paisa,
              reference_text, description_text, notes_text, actor_id, created_at_ms
            )
            SELECT ?, ?, ?, 'Supplier Payment Void', 0, ?, ?, ?, ?, ?, ?
            WHERE ${auth.sql} AND ${lockGuard}
          `)
          .bind(bkeId, bankId, today, amt, paymentId, `Void Supplier Payment ${paymentId}`, cleanReason, actorId, nowMs, ...auth.bindings, ...lockBinds),
        auth.db
          .prepare(`
            UPDATE owner_bank_accounts
            SET current_balance_paisa = current_balance_paisa + ?
            WHERE account_id = ? AND ${auth.sql} AND ${lockGuard}
          `)
          .bind(amt, bankId, ...auth.bindings, ...lockBinds),
      );
    }
  }

  stmts.push(auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings));
  try {
    const results = await auth.db.batch<D1QueryResultLike<PartyRuleDbRow>>(stmts);
    if (results.at(-1)?.results?.[0]?.allowed !== 1) return { status: 'denied' };
    if (results[0]?.results?.length !== 1) return { status: 'conflict', message: 'Supplier payment was already voided.' };
    return { status: 'voided', paymentId };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err ?? '');
    if (/UNIQUE constraint failed: owner_party_void_locks/i.test(msg)) {
      return { status: 'conflict', message: 'Supplier payment was already voided.' };
    }
    throw err;
  }
}

// ============================================================================
// 7. CHEQUE IMMEDIATE DUE REDUCTION + CLEAR + ATOMIC BOUNCE REVERSAL (R2-6B)
// ============================================================================

export async function postOwnerPartyCheque(
  scope: OwnerOrStaffWriteScopeLike | null | undefined,
  {
    token,
    ownerSubject,
    isStaff = false,
    payload: rawPayload,
    nowMs = Date.now(),
  }: {
    readonly token?: unknown;
    readonly ownerSubject?: unknown;
    readonly isStaff?: boolean;
    readonly payload?: unknown;
    readonly nowMs?: number;
  } = {},
) {
  if (!rawPayload || typeof rawPayload !== 'object' || Array.isArray(rawPayload)) {
    return { status: 'invalid', message: 'Valid cheque payload is required.' };
  }
  const payload = rawPayload as Record<string, unknown>;
  const operationId = cleanText(payload.operationId ?? '', 64) || crypto.randomUUID();
  const direction = payload.direction === 'Issued' ? 'Issued' : payload.direction === 'Received' ? 'Received' : '';
  const partyId = cleanText(payload.partyId ?? '', 64) || '';
  const customerId = cleanText(payload.customerId ?? '', 48) || '';
  const supplierId = cleanText(payload.supplierId ?? '', 48) || '';
  const partyName = cleanText(payload.partyName ?? payload.party ?? '', 180) || '';
  const chequeNumber = cleanText(payload.chequeNumber ?? '', 64) || '';
  const bankName = cleanText(payload.bankName ?? payload.bank ?? '', 120) || '';
  const amountPaisa = toPaisa(payload.amount, { allowZero: false });
  const issueDate = cleanText(payload.issueDate ?? payload.receivedOrIssuedDate ?? '', 10) || dhakaTodayIso(nowMs);
  const chequeDate = cleanText(payload.chequeDate ?? '', 10) || issueDate;
  const note = cleanText(payload.note ?? payload.notes ?? '', 300) || '';

  if (!OP_RE.test(operationId) || !direction || !partyName || !chequeNumber || !bankName || amountPaisa === null || !DATE_RE.test(issueDate) || !DATE_RE.test(chequeDate)) {
    return { status: 'invalid', message: 'Valid direction, party, cheque number, bank, dates, and positive amount are required.' };
  }

  const auth = await resolveOwnerOrStaffAuthContext(scope, token, isStaff);
  if (!auth) return { status: 'denied' };
  const preGate = await auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings).first<PartyRuleDbRow>();
  if (preGate?.allowed !== 1) return { status: 'denied' };

  await ensurePartyRulesTables(auth.db);

  const existing = await auth.db
    .prepare('SELECT cheque_id, status, amount_paisa FROM owner_cheques WHERE operation_id = ? LIMIT 1')
    .bind(operationId)
    .first<PartyRuleDbRow>();
  if (existing?.cheque_id) {
    return { status: 'replayed', chequeId: String(existing.cheque_id), chequeStatus: String(existing.status), amount: paisaToTk(existing.amount_paisa) };
  }

  const bank = await resolveBankAccount(
    auth.db,
    cleanText(payload.depositAccountId ?? '', 48) || '',
    cleanText(payload.depositAccount ?? '', 120) || '',
  );

  // Resolve Customer (Received) or Supplier (Issued)
  let role: 'Customer' | 'Supplier' = direction === 'Received' ? 'Customer' : 'Supplier';
  let sourceId = direction === 'Received' ? customerId : supplierId;
  if (!sourceId && partyId && PARTY_ID_RE.test(partyId)) {
    const det = await readOwnerPartyDetail(auth.db, partyId);
    sourceId = det?.sourceIds?.[role] || '';
  }
  if (!sourceId) {
    return { status: 'invalid', message: `Valid ${role} ID is required for ${direction} party cheque.` };
  }

  const chequeId = nextOwnerRecordId('CHQ-', nowMs);
  const ledgerEntryId = role === 'Customer' ? nextOwnerRecordId('CLD-CQ-', nowMs) : '';
  const actorId = formatActorId(ownerSubject, isStaff);
  const chqGuard = 'EXISTS(SELECT 1 FROM owner_cheques WHERE cheque_id = ?)';

  const stmts: D1PreparedStatementLike[] = [
    auth.db
      .prepare(`
        INSERT INTO owner_cheques(
          cheque_id, operation_id, direction, cheque_number, bank_name, branch_name,
          account_holder, amount_paisa, party_id, party_name, issue_date, cheque_date,
          deposit_account_id, deposit_account_name, reference_text, notes_text,
          status, bank_entry_id, status_reason, actor_id, created_at_ms, updated_at_ms
        )
        SELECT ?, ?, ?, ?, ?, '', '', ?, ?, ?, ?, ?, ?, ?, '', ?, ?, '', '', ?, ?, ?
        WHERE ${auth.sql}
          AND NOT EXISTS(SELECT 1 FROM owner_cheques WHERE operation_id = ?)
        RETURNING cheque_id
      `)
      .bind(
        chequeId,
        operationId,
        direction,
        chequeNumber,
        bankName,
        amountPaisa,
        partyId || sourceId,
        partyName,
        issueDate,
        chequeDate,
        bank.id,
        bank.name,
        note,
        direction,
        actorId,
        nowMs,
        nowMs,
        ...auth.bindings,
        operationId,
      ),
    auth.db
      .prepare(`
        INSERT INTO owner_party_cheque_links(
          cheque_id, party_id, role, source_id, ledger_entry_id, amount_paisa, due_applied, bounce_fee_paisa, bounce_entry_id, updated_at_ms
        )
        SELECT ?, ?, ?, ?, ?, ?, 1, 0, '', ?
        WHERE ${auth.sql} AND ${chqGuard}
      `)
      .bind(chequeId, partyId, role, sourceId, ledgerEntryId, amountPaisa, nowMs, ...auth.bindings, chequeId),
  ];

  // Rule R2-6B: Immediate Party Due reduction on Cheque Receipt / Issue (zero Bank movement until Cleared!)
  if (role === 'Customer') {
    stmts.push(
      auth.db
        .prepare(`
          INSERT INTO owner_customer_ledger(
            entry_id, customer_id, entry_date, entry_type, debit_paisa, credit_paisa,
            discount_paisa, payment_method, bank_account_id, invoice_id, notes_text,
            status, actor_id, created_at_ms
          )
          SELECT ?, ?, ?, 'Payment', 0, ?, 0, 'Bank', ?, ?, ?, 'Active', ?, ?
          WHERE ${auth.sql} AND ${chqGuard}
        `)
        .bind(
          ledgerEntryId,
          sourceId,
          issueDate,
          amountPaisa,
          bank.id,
          chequeId,
          `Cheque #${chequeNumber} (${bankName}) received`,
          actorId,
          nowMs,
          ...auth.bindings,
          chequeId,
        ),
    );
  } else {
    stmts.push(
      auth.db
        .prepare(`
          UPDATE owner_supplier_master
          SET current_due_paisa = MAX(0, current_due_paisa - ?)
          WHERE supplier_id = ? AND ${auth.sql} AND ${chqGuard}
        `)
        .bind(amountPaisa, sourceId, ...auth.bindings, chequeId),
    );
  }

  stmts.push(auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings));
  const results = await auth.db.batch<D1QueryResultLike<PartyRuleDbRow>>(stmts);
  if (results.at(-1)?.results?.[0]?.allowed !== 1) return { status: 'denied' };
  if (results[0]?.results?.length !== 1) return { status: 'conflict', message: 'Cheque could not be posted.' };

  return { status: 'created', chequeId, chequeStatus: direction, amount: paisaToTk(amountPaisa) };
}

export async function transitionOwnerPartyChequeStatus(
  scope: OwnerOrStaffWriteScopeLike | null | undefined,
  {
    token,
    ownerSubject,
    isStaff = false,
    chequeId,
    nextStatus,
    depositAccountId = '',
    bounceFee = 0,
    reason = '',
    nowMs = Date.now(),
  }: {
    readonly token?: unknown;
    readonly ownerSubject?: unknown;
    readonly isStaff?: boolean;
    readonly chequeId?: unknown;
    readonly nextStatus?: unknown;
    readonly depositAccountId?: string;
    readonly bounceFee?: unknown;
    readonly reason?: unknown;
    readonly nowMs?: number;
  } = {},
) {
  if (typeof chequeId !== 'string' || !ID_RE.test(chequeId) || typeof nextStatus !== 'string') {
    return { status: 'invalid', message: 'Valid chequeId and nextStatus are required.' };
  }
  const bounceFeePaisa = toPaisa(bounceFee ?? 0, { allowZero: true });
  const cleanReason = cleanText(reason ?? '', 250);
  if (bounceFeePaisa === null || cleanReason === null) {
    return { status: 'invalid', message: 'Valid bounceFee and reason are required.' };
  }

  const auth = await resolveOwnerOrStaffAuthContext(scope, token, isStaff);
  if (!auth) return { status: 'denied' };
  const preGate = await auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings).first<PartyRuleDbRow>();
  if (preGate?.allowed !== 1) return { status: 'denied' };

  await ensurePartyRulesTables(auth.db);

  const chq = await auth.db
    .prepare(`
      SELECT sequence, cheque_id, direction, cheque_number, amount_paisa, party_name,
             deposit_account_id, deposit_account_name, status, bank_entry_id
      FROM owner_cheques WHERE cheque_id = ? LIMIT 1
    `)
    .bind(chequeId)
    .first<PartyRuleDbRow>();
  if (!chq) return { status: 'not-found', message: 'Cheque not found.' };

  const link = await auth.db
    .prepare('SELECT role, source_id, ledger_entry_id, amount_paisa, due_applied FROM owner_party_cheque_links WHERE cheque_id = ? LIMIT 1')
    .bind(chequeId)
    .first<PartyRuleDbRow>();

  const bank = await resolveBankAccount(
    auth.db,
    depositAccountId || String(chq.deposit_account_id || ''),
    String(chq.deposit_account_name || ''),
  );
  const amountPaisa = Number(chq.amount_paisa || 0);
  const actorId = formatActorId(ownerSubject, isStaff);
  const today = dhakaTodayIso(nowMs);
  let bankEntryId = String(chq.bank_entry_id || '');
  const stmts: D1PreparedStatementLike[] = [];

  if (nextStatus === 'Cleared' && chq.status !== 'Cleared' && bank.id && (await hasTable(auth.db, 'owner_bank_book'))) {
    bankEntryId = nextOwnerRecordId('BNK-CHQ-', nowMs);
    const isCredit = chq.direction === 'Received';
    const delta = isCredit ? amountPaisa : -amountPaisa;
    stmts.push(
      auth.db
        .prepare(`
          INSERT INTO owner_bank_book(
            entry_id, bank_account_id, entry_date, entry_type, debit_paisa, credit_paisa,
            reference_text, description_text, notes_text, actor_id, created_at_ms
          )
          SELECT ?, ?, ?, 'Cheque Cleared', ?, ?, ?, ?, ?, ?, ?
          WHERE ${auth.sql}
        `)
        .bind(bankEntryId, bank.id, today, isCredit ? 0 : amountPaisa, isCredit ? amountPaisa : 0, String(chq.cheque_number || ''), `Cheque #${chq.cheque_number} cleared`, cleanReason, actorId, nowMs, ...auth.bindings),
      auth.db
        .prepare(`UPDATE owner_bank_accounts SET current_balance_paisa = current_balance_paisa + ? WHERE account_id = ? AND ${auth.sql}`)
        .bind(delta, bank.id, ...auth.bindings),
    );
  }

  // Rule R2-6B: On Bounced/Returned/Cancelled -> reverse Bank (if Cleared) AND atomically restore Party Due!
  const isBounceOrCancel = nextStatus === 'Bounced' || nextStatus === 'Returned' || nextStatus === 'Cancelled';
  if (isBounceOrCancel) {
    if (chq.status === 'Cleared' && bank.id && (await hasTable(auth.db, 'owner_bank_book'))) {
      bankEntryId = nextOwnerRecordId('BNK-CBR-', nowMs);
      const wasCredit = chq.direction === 'Received';
      const delta = wasCredit ? -amountPaisa : amountPaisa;
      stmts.push(
        auth.db
          .prepare(`
            INSERT INTO owner_bank_book(
              entry_id, bank_account_id, entry_date, entry_type, debit_paisa, credit_paisa,
              reference_text, description_text, notes_text, actor_id, created_at_ms
            )
            SELECT ?, ?, ?, 'Cheque Bounced Reversal', ?, ?, ?, ?, ?, ?, ?
            WHERE ${auth.sql}
          `)
          .bind(bankEntryId, bank.id, today, wasCredit ? amountPaisa : 0, wasCredit ? 0 : amountPaisa, String(chq.cheque_number || ''), `Cheque #${chq.cheque_number} ${nextStatus.toLowerCase()}`, cleanReason, actorId, nowMs, ...auth.bindings),
        auth.db
          .prepare(`UPDATE owner_bank_accounts SET current_balance_paisa = current_balance_paisa + ? WHERE account_id = ? AND ${auth.sql}`)
          .bind(delta, bank.id, ...auth.bindings),
      );
    }

    if (link && Number(link.due_applied) === 1) {
      let bounceEntryId = '';
      if (link.role === 'Customer') {
        if (link.ledger_entry_id) {
          stmts.push(
            auth.db
              .prepare(`UPDATE owner_customer_ledger SET status = 'Cancelled' WHERE entry_id = ? AND status = 'Active' AND ${auth.sql}`)
              .bind(String(link.ledger_entry_id), ...auth.bindings),
          );
        }
        if (bounceFeePaisa > 0 && nextStatus === 'Bounced') {
          bounceEntryId = nextOwnerRecordId('CLD-CF-', nowMs);
          stmts.push(
            auth.db
              .prepare(`
                INSERT INTO owner_customer_ledger(
                  entry_id, customer_id, entry_date, entry_type, debit_paisa, credit_paisa,
                  discount_paisa, payment_method, bank_account_id, invoice_id, notes_text,
                  status, actor_id, created_at_ms
                )
                SELECT ?, ?, ?, 'Sale', ?, 0, 0, '', '', ?, ?, 'Active', ?, ?
                WHERE ${auth.sql}
              `)
              .bind(bounceEntryId, String(link.source_id), today, bounceFeePaisa, chequeId, `Cheque #${chq.cheque_number} bounce charge: ${cleanReason}`, actorId, nowMs, ...auth.bindings),
          );
        }
      } else if (link.role === 'Supplier') {
        stmts.push(
          auth.db
            .prepare(`UPDATE owner_supplier_master SET current_due_paisa = current_due_paisa + ? WHERE supplier_id = ? AND ${auth.sql}`)
            .bind(Number(link.amount_paisa || amountPaisa), String(link.source_id), ...auth.bindings),
        );
      }

      stmts.push(
        auth.db
          .prepare(`
            UPDATE owner_party_cheque_links
            SET due_applied = 0, bounce_fee_paisa = ?, bounce_entry_id = ?, updated_at_ms = ?
            WHERE cheque_id = ? AND ${auth.sql}
          `)
          .bind(bounceFeePaisa, bounceEntryId, nowMs, chequeId, ...auth.bindings),
      );
    }
  }

  stmts.unshift(
    auth.db
      .prepare(`
        UPDATE owner_cheques
        SET status = ?, deposit_account_id = ?, deposit_account_name = ?,
            bank_entry_id = ?, status_reason = ?, updated_at_ms = ?
        WHERE sequence = ? AND status = ? AND ${auth.sql}
        RETURNING cheque_id
      `)
      .bind(nextStatus, bank.id, bank.name, bankEntryId, cleanReason, nowMs, chq.sequence, chq.status, ...auth.bindings),
  );
  stmts.push(auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings));

  const results = await auth.db.batch<D1QueryResultLike<PartyRuleDbRow>>(stmts);
  if (results.at(-1)?.results?.[0]?.allowed !== 1) return { status: 'denied' };
  if (results[0]?.results?.length !== 1) return { status: 'conflict', message: 'Cheque status could not be updated.' };
  return { status: 'updated', chequeId, chequeStatus: nextStatus, bankEntryId: bankEntryId || undefined };
}

// ============================================================================
// 8. OPENING BALANCE EDIT (MANDATORY REASON) & STRICT ARCHIVE (2A, 3A)
// ============================================================================

export async function updateOwnerPartyOpeningWithReason(
  scope: OwnerOrStaffWriteScopeLike | null | undefined,
  {
    token,
    ownerSubject,
    isStaff = false,
    partyId,
    payload: rawPayload,
    nowMs = Date.now(),
  }: {
    readonly token?: unknown;
    readonly ownerSubject?: unknown;
    readonly isStaff?: boolean;
    readonly partyId?: unknown;
    readonly payload?: unknown;
    readonly nowMs?: number;
  } = {},
) {
  if (typeof partyId !== 'string' || !PARTY_ID_RE.test(partyId) || !rawPayload || typeof rawPayload !== 'object' || Array.isArray(rawPayload)) {
    return { status: 'invalid', message: 'Valid partyId and opening balance payload are required.' };
  }
  const payload = rawPayload as Record<string, unknown>;
  const role = cleanText(payload.role ?? '', 24) || '';
  const side = payload.side === 'payable' || payload.side === 'receivable' ? payload.side : '';
  const amountPaisa = toPaisa(payload.amount, { allowZero: true });
  const asOfDate = cleanText(payload.date ?? '', 10) || dhakaTodayIso(nowMs);
  const reason = cleanText(payload.reason ?? '', 300);

  if (!isPartyRoleName(role) || role === 'Payee' || !side || amountPaisa === null || !DATE_RE.test(asOfDate) || !reason || reason.length < 3) {
    return { status: 'invalid', message: 'Valid role (non-Payee), side, amount, date, and mandatory reason (3+ chars) are required.' };
  }

  const auth = await resolveOwnerOrStaffAuthContext(scope, token, isStaff);
  if (!auth) return { status: 'denied' };
  const preGate = await auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings).first<PartyRuleDbRow>();
  if (preGate?.allowed !== 1) return { status: 'denied' };

  const party = await readOwnerPartyDetail(auth.db, partyId);
  if (!party || !party.roles.includes(role)) return { status: 'not-found', message: 'Party or role not found.' };
  const sourceId = party.sourceIds[role] || '';
  if (!sourceId) return { status: 'not-found', message: 'Role source record not found.' };

  const signedPaisa =
    role === 'Customer' || role === 'Borrower'
      ? side === 'payable' ? -amountPaisa : amountPaisa
      : side === 'receivable' ? -amountPaisa : amountPaisa;
  const actorId = formatActorId(ownerSubject, isStaff);

  const stmts: D1PreparedStatementLike[] = [];
  if (role === 'Customer') {
    stmts.push(
      auth.db
        .prepare(`
          INSERT INTO owner_customer_openings(customer_id, signed_opening_paisa, as_of_date, notes_text, actor_id, updated_at_ms)
          SELECT ?, ?, ?, ?, ?, ?
          WHERE ${auth.sql}
          ON CONFLICT(customer_id) DO UPDATE
            SET signed_opening_paisa = excluded.signed_opening_paisa,
                as_of_date = excluded.as_of_date,
                notes_text = excluded.notes_text,
                actor_id = excluded.actor_id,
                updated_at_ms = excluded.updated_at_ms
            WHERE ${auth.sql}
          RETURNING customer_id
        `)
        .bind(sourceId, signedPaisa, asOfDate, reason, actorId, nowMs, ...auth.bindings, ...auth.bindings),
    );
  } else if (role === 'Vendor') {
    const col = side === 'receivable' ? 'receivable_paisa' : 'payable_paisa';
    stmts.push(
      auth.db
        .prepare(`UPDATE owner_vendors SET ${col} = ? WHERE vendor_id = ? AND ${auth.sql} RETURNING vendor_id`)
        .bind(amountPaisa, sourceId, ...auth.bindings),
    );
  } else if (role === 'Supplier') {
    stmts.push(
      auth.db
        .prepare(`UPDATE owner_supplier_master SET current_due_paisa = ? WHERE supplier_id = ? AND ${auth.sql} RETURNING supplier_id`)
        .bind(Math.max(0, signedPaisa), sourceId, ...auth.bindings),
    );
  } else {
    return { status: 'invalid', message: 'Use Finance transactions to record Owner/Lender/Borrower opening positions.' };
  }

  if (await hasTable(auth.db, 'owner_audit_events')) {
    const audId = nextOwnerRecordId('AUD-OB-', nowMs);
    stmts.push(
      auth.db
        .prepare(`
          INSERT INTO owner_audit_events(
            event_id, source_module, action, reference_id, actor_id, summary_text, payload_json, created_at_ms
          )
          SELECT ?, 'parties', 'UPDATE_OPENING_BALANCE', ?, ?, ?, ?, ?
          WHERE ${auth.sql}
        `)
        .bind(
          audId,
          partyId,
          actorId,
          `Updated ${role} opening balance for ${party.displayName} to ${formatTk(signedPaisa)} (${reason})`,
          JSON.stringify({ partyId, role, sourceId, afterOpeningPaisa: signedPaisa, asOfDate, reason }),
          nowMs,
          ...auth.bindings,
        ),
    );
  }

  stmts.push(auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings));
  const results = await auth.db.batch<D1QueryResultLike<PartyRuleDbRow>>(stmts);
  if (results.at(-1)?.results?.[0]?.allowed !== 1) return { status: 'denied' };
  if (results[0]?.results?.length !== 1) return { status: 'not-found', message: 'Opening balance could not be updated.' };
  return { status: 'updated', partyId, role, afterOpeningPaisa: signedPaisa };
}

export async function archiveOwnerPartyStrict(
  scope: OwnerOrStaffWriteScopeLike | null | undefined,
  {
    token,
    ownerSubject,
    isStaff = false,
    partyId,
    reason = 'Archived from Parties',
    nowMs = Date.now(),
  }: {
    readonly token?: unknown;
    readonly ownerSubject?: unknown;
    readonly isStaff?: boolean;
    readonly partyId?: unknown;
    readonly reason?: unknown;
    readonly nowMs?: number;
  } = {},
) {
  if (typeof partyId !== 'string' || !PARTY_ID_RE.test(partyId)) {
    return { status: 'invalid', message: 'Valid partyId is required.' };
  }
  const cleanReason = cleanText(reason, 250) || 'Archived from Parties';
  const auth = await resolveOwnerOrStaffAuthContext(scope, token, isStaff);
  if (!auth) return { status: 'denied' };
  const preGate = await auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings).first<PartyRuleDbRow>();
  if (preGate?.allowed !== 1) return { status: 'denied' };

  const party = await readOwnerPartyDetail(auth.db, partyId);
  if (!party) return { status: 'not-found', message: 'Party not found.' };

  // Rule 3A: Strictly allow Archive ONLY when all 7 role balances are ৳0
  for (const rb of party.roleBalances) {
    if (Number(rb.receivablePaisa || 0) > 0 || Number(rb.payablePaisa || 0) > 0) {
      return {
        status: 'conflict',
        code: 'NON_ZERO_BALANCE',
        message: `Cannot archive ${party.displayName}: ${rb.role} balance is non-zero. Settle to ৳0.00 first.`,
      };
    }
  }

  const nowIso = new Date(nowMs).toISOString();
  const actorId = formatActorId(ownerSubject, isStaff);
  const stmts: D1PreparedStatementLike[] = [
    auth.db
      .prepare(`UPDATE parties SET status = 'INACTIVE', updated_at = ? WHERE party_id = ? AND ${auth.sql} RETURNING party_id`)
      .bind(nowIso, partyId, ...auth.bindings),
  ];
  if (party.sourceIds.Customer) {
    stmts.push(auth.db.prepare(`UPDATE owner_customer_master SET status = 'Inactive' WHERE customer_id = ? AND ${auth.sql}`).bind(party.sourceIds.Customer, ...auth.bindings));
  }
  if (party.sourceIds.Supplier) {
    stmts.push(auth.db.prepare(`UPDATE owner_supplier_master SET status = 'Inactive' WHERE supplier_id = ? AND ${auth.sql}`).bind(party.sourceIds.Supplier, ...auth.bindings));
  }
  if (party.sourceIds.Vendor) {
    stmts.push(auth.db.prepare(`UPDATE owner_vendors SET status = 'Inactive' WHERE vendor_id = ? AND ${auth.sql}`).bind(party.sourceIds.Vendor, ...auth.bindings));
  }
  if (await hasTable(auth.db, 'owner_audit_events')) {
    const audId = nextOwnerRecordId('AUD-AR-', nowMs);
    stmts.push(
      auth.db
        .prepare(`
          INSERT INTO owner_audit_events(
            event_id, source_module, action, reference_id, actor_id, summary_text, payload_json, created_at_ms
          )
          SELECT ?, 'parties', 'ARCHIVE_PARTY', ?, ?, ?, ?, ?
          WHERE ${auth.sql}
        `)
        .bind(audId, partyId, actorId, `Archived Party ${party.displayName} (${cleanReason})`, JSON.stringify({ partyId, reason: cleanReason }), nowMs, ...auth.bindings),
    );
  }
  stmts.push(auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings));

  const results = await auth.db.batch<D1QueryResultLike<PartyRuleDbRow>>(stmts);
  if (results.at(-1)?.results?.[0]?.allowed !== 1) return { status: 'denied' };
  return { status: 'archived', partyId };
}

// ============================================================================
// 9. MANUAL ADJUSTMENT & BAD DEBT WRITE-OFF (13A) + ATOMIC VOID
// ============================================================================

export async function postOwnerPartyAdjustment(
  scope: OwnerOrStaffWriteScopeLike | null | undefined,
  {
    token,
    ownerSubject,
    isStaff = false,
    partyId,
    payload: rawPayload,
    nowMs = Date.now(),
  }: {
    readonly token?: unknown;
    readonly ownerSubject?: unknown;
    readonly isStaff?: boolean;
    readonly partyId?: unknown;
    readonly payload?: unknown;
    readonly nowMs?: number;
  } = {},
) {
  if (typeof partyId !== 'string' || !PARTY_ID_RE.test(partyId) || !rawPayload || typeof rawPayload !== 'object' || Array.isArray(rawPayload)) {
    return { status: 'invalid', message: 'Valid partyId and adjustment payload are required.' };
  }
  const payload = rawPayload as Record<string, unknown>;
  const operationId = cleanText(payload.operationId ?? '', 64) || crypto.randomUUID();
  const rawRole = cleanText(payload.role ?? 'Customer', 24) || 'Customer';
  const role: 'Customer' | 'Supplier' | '' = rawRole === 'Customer' || rawRole === 'Supplier' ? rawRole : '';
  const adjustmentType =
    payload.adjustmentType === 'manual_debit' ||
    payload.adjustmentType === 'manual_credit' ||
    payload.adjustmentType === 'bad_debt'
      ? payload.adjustmentType
      : '';
  const amountPaisa = toPaisa(payload.amount, { allowZero: false });
  const entryDate = cleanText(payload.date ?? '', 10) || dhakaTodayIso(nowMs);
  const reason = cleanText(payload.reason ?? '', 300);

  if (!OP_RE.test(operationId) || !role || !adjustmentType || amountPaisa === null || !DATE_RE.test(entryDate) || !reason || reason.length < 3) {
    return { status: 'invalid', message: 'Valid Customer/Supplier role, adjustmentType, positive amount, date, and mandatory reason (3+ chars) are required.' };
  }

  const auth = await resolveOwnerOrStaffAuthContext(scope, token, isStaff);
  if (!auth) return { status: 'denied' };
  const preGate = await auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings).first<PartyRuleDbRow>();
  if (preGate?.allowed !== 1) return { status: 'denied' };

  await ensurePartyRulesTables(auth.db);

  const prior = await auth.db
    .prepare('SELECT adjustment_id, amount_paisa FROM owner_party_adjustments WHERE operation_id = ? LIMIT 1')
    .bind(operationId)
    .first<PartyRuleDbRow>();
  if (prior?.adjustment_id) {
    return { status: 'replayed', adjustmentId: String(prior.adjustment_id), amount: paisaToTk(prior.amount_paisa) };
  }

  const party = await readOwnerPartyDetail(auth.db, partyId);
  if (!party || !party.sourceIds[role]) return { status: 'not-found', message: 'Party or role not found.' };

  const adjustmentId = nextOwnerRecordId('PADJ-', nowMs);
  const linkedEntryId = role === 'Customer' ? nextOwnerRecordId('CLD-AD-', nowMs) : '';
  const actorId = formatActorId(ownerSubject, isStaff);
  const adjGuard = "EXISTS(SELECT 1 FROM owner_party_adjustments WHERE adjustment_id = ? AND status = 'Active')";

  const stmts: D1PreparedStatementLike[] = [
    auth.db
      .prepare(`
        INSERT INTO owner_party_adjustments(
          adjustment_id, operation_id, party_id, role, adjustment_type, amount_paisa,
          entry_date, reason_text, linked_entry_id, status, actor_id, created_at_ms, updated_at_ms
        )
        SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Active', ?, ?, ?
        WHERE ${auth.sql}
          AND NOT EXISTS(SELECT 1 FROM owner_party_adjustments WHERE operation_id = ?)
        RETURNING adjustment_id
      `)
      .bind(adjustmentId, operationId, partyId, role, adjustmentType, amountPaisa, entryDate, reason, linkedEntryId, actorId, nowMs, nowMs, ...auth.bindings, operationId),
  ];

  // Zero Cash Book / Bank Book movement — strictly Party Ledger + P&L metadata!
  if (role === 'Customer') {
    const isDebit = adjustmentType === 'manual_debit';
    const label = adjustmentType === 'bad_debt' ? `Bad Debt Write-Off: ${reason}` : `Manual Adjustment: ${reason}`;
    stmts.push(
      auth.db
        .prepare(`
          INSERT INTO owner_customer_ledger(
            entry_id, customer_id, entry_date, entry_type, debit_paisa, credit_paisa,
            discount_paisa, payment_method, bank_account_id, invoice_id, notes_text,
            status, actor_id, created_at_ms
          )
          SELECT ?, ?, ?, ?, ?, ?, 0, '', '', ?, ?, 'Active', ?, ?
          WHERE ${auth.sql} AND ${adjGuard}
        `)
        .bind(linkedEntryId, party.sourceIds.Customer, entryDate, isDebit ? 'Sale' : 'Payment', isDebit ? amountPaisa : 0, isDebit ? 0 : amountPaisa, adjustmentId, label, actorId, nowMs, ...auth.bindings, adjustmentId),
    );
  } else if (role === 'Supplier') {
    const delta = adjustmentType === 'manual_debit' ? -amountPaisa : amountPaisa;
    stmts.push(
      auth.db
        .prepare(`
          UPDATE owner_supplier_master
          SET current_due_paisa = MAX(0, current_due_paisa + ?)
          WHERE supplier_id = ? AND ${auth.sql} AND ${adjGuard}
        `)
        .bind(delta, party.sourceIds.Supplier, ...auth.bindings, adjustmentId),
    );
  }

  if (await hasTable(auth.db, 'owner_audit_events')) {
    const audId = nextOwnerRecordId('AUD-AD-', nowMs);
    stmts.push(
      auth.db
        .prepare(`
          INSERT INTO owner_audit_events(
            event_id, source_module, action, reference_id, actor_id, summary_text, payload_json, created_at_ms
          )
          SELECT ?, 'parties', ?, ?, ?, ?, ?, ?
          WHERE ${auth.sql} AND ${adjGuard}
        `)
        .bind(audId, adjustmentType === 'bad_debt' ? 'BAD_DEBT_WRITE_OFF' : 'PARTY_ADJUSTMENT', adjustmentId, actorId, `${adjustmentType} ${adjustmentId} (${formatTk(amountPaisa)})`, JSON.stringify({ adjustmentId, partyId, role, adjustmentType, amountPaisa, reason }), nowMs, ...auth.bindings, adjustmentId),
    );
  }

  stmts.push(auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings));
  const results = await auth.db.batch<D1QueryResultLike<PartyRuleDbRow>>(stmts);
  if (results.at(-1)?.results?.[0]?.allowed !== 1) return { status: 'denied' };
  if (results[0]?.results?.length !== 1) return { status: 'conflict', message: 'Adjustment could not be posted.' };
  return { status: 'created', adjustmentId, amount: paisaToTk(amountPaisa) };
}

export async function voidOwnerPartyAdjustment(
  scope: OwnerOrStaffWriteScopeLike | null | undefined,
  {
    token,
    ownerSubject,
    isStaff = false,
    partyId,
    adjustmentId,
    reason = 'Adjustment voided',
    nowMs = Date.now(),
  }: {
    readonly token?: unknown;
    readonly ownerSubject?: unknown;
    readonly isStaff?: boolean;
    readonly partyId?: unknown;
    readonly adjustmentId?: unknown;
    readonly reason?: unknown;
    readonly nowMs?: number;
  } = {},
) {
  if (typeof partyId !== 'string' || !PARTY_ID_RE.test(partyId) || typeof adjustmentId !== 'string' || !ID_RE.test(adjustmentId)) {
    return { status: 'invalid', message: 'Valid partyId and adjustmentId are required.' };
  }
  const cleanReason = cleanText(reason, 250) || 'Adjustment voided';
  const auth = await resolveOwnerOrStaffAuthContext(scope, token, isStaff);
  if (!auth) return { status: 'denied' };
  const preGate = await auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings).first<PartyRuleDbRow>();
  if (preGate?.allowed !== 1) return { status: 'denied' };

  await ensurePartyRulesTables(auth.db);

  const orig = await auth.db
    .prepare('SELECT adjustment_id, role, adjustment_type, amount_paisa, linked_entry_id, status FROM owner_party_adjustments WHERE adjustment_id = ? AND party_id = ? LIMIT 1')
    .bind(adjustmentId, partyId)
    .first<PartyRuleDbRow>();
  if (!orig) return { status: 'not-found', message: 'Adjustment not found.' };
  if (orig.status !== 'Active') return { status: 'conflict', message: 'Adjustment was already voided.' };

  const party = await readOwnerPartyDetail(auth.db, partyId);
  const voidToken = nextOwnerRecordId('VD-', nowMs) + '-' + crypto.randomUUID().slice(0, 6);
  const lockGuard = 'EXISTS(SELECT 1 FROM owner_party_void_locks WHERE target_id = ? AND void_token = ?)';
  const lockBinds: readonly unknown[] = [adjustmentId, voidToken];
  const actorId = formatActorId(ownerSubject, isStaff);

  const stmts: D1PreparedStatementLike[] = [
    auth.db
      .prepare(`
        INSERT INTO owner_party_void_locks(target_id, void_token, created_at_ms)
        SELECT ?, ?, ?
        WHERE ${auth.sql}
          AND EXISTS(SELECT 1 FROM owner_party_adjustments WHERE adjustment_id = ? AND status = 'Active')
          AND NOT EXISTS(SELECT 1 FROM owner_party_void_locks WHERE target_id = ?)
        RETURNING target_id
      `)
      .bind(adjustmentId, voidToken, nowMs, ...auth.bindings, adjustmentId, adjustmentId),
    auth.db
      .prepare(`
        UPDATE owner_party_adjustments SET status = 'Voided', updated_at_ms = ?
        WHERE adjustment_id = ? AND status = 'Active' AND ${auth.sql} AND ${lockGuard}
      `)
      .bind(nowMs, adjustmentId, ...auth.bindings, ...lockBinds),
  ];

  if (orig.role === 'Customer' && orig.linked_entry_id) {
    stmts.push(
      auth.db
        .prepare(`UPDATE owner_customer_ledger SET status = 'Cancelled' WHERE entry_id = ? AND status = 'Active' AND ${auth.sql} AND ${lockGuard}`)
        .bind(String(orig.linked_entry_id), ...auth.bindings, ...lockBinds),
    );
  } else if (orig.role === 'Supplier' && party?.sourceIds.Supplier) {
    const revDelta = orig.adjustment_type === 'manual_debit' ? Number(orig.amount_paisa || 0) : -Number(orig.amount_paisa || 0);
    stmts.push(
      auth.db
        .prepare(`UPDATE owner_supplier_master SET current_due_paisa = MAX(0, current_due_paisa + ?) WHERE supplier_id = ? AND ${auth.sql} AND ${lockGuard}`)
        .bind(revDelta, party.sourceIds.Supplier, ...auth.bindings, ...lockBinds),
    );
  }

  if (await hasTable(auth.db, 'owner_audit_events')) {
    const audId = nextOwnerRecordId('AUD-AV-', nowMs);
    stmts.push(
      auth.db
        .prepare(`
          INSERT INTO owner_audit_events(
            event_id, source_module, action, reference_id, actor_id, summary_text, payload_json, created_at_ms
          )
          SELECT ?, 'parties', 'VOID_PARTY_ADJUSTMENT', ?, ?, ?, ?, ?
          WHERE ${auth.sql} AND ${lockGuard}
        `)
        .bind(audId, adjustmentId, actorId, `Voided Party Adjustment ${adjustmentId}`, JSON.stringify({ adjustmentId, partyId, reason: cleanReason }), nowMs, ...auth.bindings, ...lockBinds),
    );
  }

  stmts.push(auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings));
  try {
    const results = await auth.db.batch<D1QueryResultLike<PartyRuleDbRow>>(stmts);
    if (results.at(-1)?.results?.[0]?.allowed !== 1) return { status: 'denied' };
    if (results[0]?.results?.length !== 1) return { status: 'conflict', message: 'Adjustment was already voided.' };
    return { status: 'voided', adjustmentId };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err ?? '');
    if (/UNIQUE constraint failed: owner_party_void_locks/i.test(msg)) {
      return { status: 'conflict', message: 'Adjustment was already voided.' };
    }
    throw err;
  }
}

/**
 * Wave 1 · Lane 3 Rule 17: Flexible Split Supplier Advance Refund.
 * Accepts direct `SUP-` or unified `PTY-` ID and any combination of Cash + active Bank/MFS legs,
 * regardless of original supplier advance payment method.
 * Atomic single `db.batch()`: records `owner_supplier_advance_refunds`, credits `owner_cash_book`
 * (when cash leg > 0), credits each Bank/MFS leg in `owner_bank_book` + `owner_bank_accounts`,
 * and reconciles negative `current_due_paisa` if present.
 */
export async function refundOwnerSupplierAdvance(
  scope: OwnerOrStaffWriteScopeLike | null | undefined,
  {
    token,
    ownerSubject,
    isStaff = false,
    payload: rawPayload,
    nowMs = Date.now(),
  }: {
    readonly token?: unknown;
    readonly ownerSubject?: unknown;
    readonly isStaff?: boolean;
    readonly payload?: unknown;
    readonly nowMs?: number;
  } = {},
) {
  if (!rawPayload || typeof rawPayload !== 'object' || Array.isArray(rawPayload)) {
    return { status: 'invalid', message: 'Valid supplier advance refund payload is required.' };
  }
  const payload = rawPayload as Record<string, unknown>;
  const rawSupplierId = cleanText(payload.supplierId ?? '', 48) || '';
  if (!SUP_ID_RE.test(rawSupplierId) && !isUnifiedPartyId(rawSupplierId)) {
    return { status: 'invalid', message: 'Valid Supplier ID is required.' };
  }
  const operationId = cleanText(payload.operationId ?? '', 64) || crypto.randomUUID();
  const refundDate = cleanText(payload.date ?? payload.refundDate ?? '', 10) || dhakaTodayIso(nowMs);
  const note = cleanText(payload.note ?? payload.notes ?? '', 300);
  const rawLegsInput = Array.isArray(payload.payments)
    ? payload.payments
    : payload.amount !== undefined
      ? [{ method: payload.method ?? 'Cash', bankAccountId: payload.bankAccountId ?? '', amount: payload.amount }]
      : null;
  const legs = parseSplitLegs(rawLegsInput);
  if (!OP_RE.test(operationId) || !DATE_RE.test(refundDate) || note === null || !legs) {
    return { status: 'invalid', message: 'Valid operationId, date, and positive refund leg(s) are required.' };
  }
  const totalRefundPaisa = legs.reduce((s, l) => s + l.amountPaisa, 0);
  if (totalRefundPaisa <= 0 || totalRefundPaisa > MAX_PAISA) {
    return { status: 'invalid', message: 'Refund amount must be positive.' };
  }

  const auth = await resolveOwnerOrStaffAuthContext(scope, token, isStaff);
  if (!auth) return { status: 'denied' };
  const preGate = await auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings).first<PartyRuleDbRow>();
  if (preGate?.allowed !== 1) return { status: 'denied' };

  let supplierId = rawSupplierId;
  if (isUnifiedPartyId(rawSupplierId)) {
    const resolved = await resolvePartyRoleSourceId(auth.db, { id: rawSupplierId, role: 'Supplier' });
    if (resolved.status !== 'ok') {
      return { status: resolved.status, code: resolved.code, message: resolved.message };
    }
    supplierId = resolved.sourceId;
  }

  await ensurePartyRulesTables(auth.db);

  const priorRefund = await auth.db
    .prepare('SELECT refund_id, amount_paisa FROM owner_supplier_advance_refunds WHERE operation_id = ? LIMIT 1')
    .bind(operationId)
    .first<{ readonly refund_id?: string; readonly amount_paisa?: number }>();
  if (priorRefund?.refund_id) {
    return {
      status: 'replayed',
      refundId: priorRefund.refund_id,
      supplierId,
      amount: paisaToTk(priorRefund.amount_paisa),
    };
  }

  const supRow = await auth.db
    .prepare("SELECT supplier_id, current_due_paisa FROM owner_supplier_master WHERE supplier_id = ? AND status = 'Active' LIMIT 1")
    .bind(supplierId)
    .first<PartyRuleDbRow>();
  if (!supRow?.supplier_id) {
    return { status: 'not-found', message: 'Active Supplier not found.' };
  }

  let cashPaisa = 0;
  let bankTotalPaisa = 0;
  const resolvedBankLegs: Array<{ readonly bankAccountId: string; readonly method: string; readonly amountPaisa: number }> = [];
  for (const leg of legs) {
    if (isCashMethod(leg.method)) {
      cashPaisa += leg.amountPaisa;
    } else {
      const bank = await resolveBankAccount(auth.db, leg.bankAccountId, leg.accountLabel || leg.method);
      if (!bank.id) {
        return { status: 'conflict', message: `Active bank/MFS account not found for ${leg.method}.` };
      }
      bankTotalPaisa += leg.amountPaisa;
      resolvedBankLegs.push({ bankAccountId: bank.id, method: leg.method, amountPaisa: leg.amountPaisa });
    }
  }

  const openCashSeq = await getOpenCashSessionSeq(auth.db);
  if (cashPaisa > 0 && openCashSeq === null && (await isCashSessionRequired(auth.db))) {
    return { status: 'session-required', message: 'Open a Cash Session before receiving a Cash supplier advance refund.' };
  }

  // Compute total available supplier advance from negative due + opening advance + excess payment advances - prior refunds
  const currentDue = Number(supRow.current_due_paisa || 0);
  const negDueAdvance = currentDue < 0 ? -currentDue : 0;

  let openingAdvance = 0;
  if (await hasTable(auth.db, 'owner_supplier_opening_checkpoints')) {
    const oc = await auth.db
      .prepare('SELECT signed_opening_paisa FROM owner_supplier_opening_checkpoints WHERE supplier_id = ? LIMIT 1')
      .bind(supplierId)
      .first<PartyRuleDbRow>();
    const signed = Number(oc?.signed_opening_paisa || 0);
    if (signed < 0) openingAdvance = -signed;
  } else if (await hasTable(auth.db, 'owner_supplier_historical_openings')) {
    const ho = await auth.db
      .prepare('SELECT supplier_advance_paisa FROM owner_supplier_historical_openings WHERE supplier_id = ? LIMIT 1')
      .bind(supplierId)
      .first<{ readonly supplier_advance_paisa?: number }>();
    openingAdvance = Math.max(0, Number(ho?.supplier_advance_paisa || 0));
  }

  const excessRow = await auth.db
    .prepare("SELECT COALESCE(SUM(excess_advance_paisa), 0) AS total FROM owner_party_payment_meta WHERE role = 'Supplier' AND source_id = ? AND status = 'Active'")
    .bind(supplierId)
    .first<{ readonly total?: number }>();
  const priorRefundedRow = await auth.db
    .prepare("SELECT COALESCE(SUM(amount_paisa), 0) AS total FROM owner_supplier_advance_refunds WHERE supplier_id = ? AND status = 'Active'")
    .bind(supplierId)
    .first<{ readonly total?: number }>();

  const availableAdvancePaisa =
    negDueAdvance + openingAdvance + Number(excessRow?.total || 0) - Number(priorRefundedRow?.total || 0);
  if (totalRefundPaisa > availableAdvancePaisa) {
    return {
      status: 'conflict',
      message: `Refund (${formatTk(totalRefundPaisa)}) exceeds available Supplier Advance (${formatTk(Math.max(0, availableAdvancePaisa))}).`,
    };
  }

  const refundId = nextOwnerRecordId('SRF-', nowMs);
  const actorId = formatActorId(ownerSubject, isStaff);
  const paymentMethod = legs.length > 1 ? 'Split' : legs[0]?.method || 'Cash';
  const refundGuard = "EXISTS(SELECT 1 FROM owner_supplier_advance_refunds WHERE refund_id = ? AND status = 'Active')";

  const stmts: D1PreparedStatementLike[] = [
    auth.db
      .prepare(`
        INSERT INTO owner_supplier_advance_refunds(
          refund_id, operation_id, supplier_id, refund_date, amount_paisa,
          cash_paisa, bank_paisa, payment_method, payments_json, notes_text,
          status, actor_id, created_at_ms
        )
        SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Active', ?, ?
        WHERE ${auth.sql}
          AND NOT EXISTS(SELECT 1 FROM owner_supplier_advance_refunds WHERE operation_id = ?)
        RETURNING refund_id
      `)
      .bind(
        refundId,
        operationId,
        supplierId,
        refundDate,
        totalRefundPaisa,
        cashPaisa,
        bankTotalPaisa,
        paymentMethod,
        JSON.stringify(legs),
        note,
        actorId,
        nowMs,
        ...auth.bindings,
        operationId,
      ),
  ];

  if (negDueAdvance > 0) {
    const dueRestore = Math.min(negDueAdvance, totalRefundPaisa);
    stmts.push(
      auth.db
        .prepare(`
          UPDATE owner_supplier_master
          SET current_due_paisa = current_due_paisa + ?
          WHERE supplier_id = ? AND ${auth.sql} AND ${refundGuard}
        `)
        .bind(dueRestore, supplierId, ...auth.bindings, refundId),
    );
  }

  if (cashPaisa > 0 && openCashSeq !== null && (await hasTable(auth.db, 'owner_cash_book'))) {
    const cashEntryId = nextOwnerRecordId('CSH-', nowMs);
    stmts.push(
      auth.db
        .prepare(`
          INSERT INTO owner_cash_book(
            entry_id, operation_id, cash_sequence, entry_date, source_module, source_id,
            debit_paisa, credit_paisa, description_text, notes_text, actor_id, created_at_ms
          )
          SELECT ?, NULL, s.sequence, ?, 'Supplier Payment Edit', ?, 0, ?, ?, ?, ?, ?
          FROM owner_mvp_cash_sessions s
          WHERE s.status = 'Open' AND ${auth.sql} AND ${refundGuard}
          ORDER BY s.sequence DESC LIMIT 1
        `)
        .bind(
          cashEntryId,
          refundDate,
          refundId,
          cashPaisa,
          `Supplier advance refund ${supplierId}`,
          note,
          actorId,
          nowMs,
          ...auth.bindings,
          refundId,
        ),
    );
  }

  for (let i = 0; i < resolvedBankLegs.length; i += 1) {
    const bLeg = resolvedBankLegs[i];
    const bankEntryId = nextOwnerRecordId('BKE-', nowMs + i);
    stmts.push(
      auth.db
        .prepare(`
          INSERT INTO owner_bank_book(
            entry_id, bank_account_id, entry_date, entry_type, debit_paisa, credit_paisa,
            reference_text, description_text, notes_text, actor_id, created_at_ms
          )
          SELECT ?, ?, ?, 'Supplier Advance Refund', 0, ?, ?, ?, ?, ?, ?
          WHERE ${auth.sql} AND ${refundGuard}
        `)
        .bind(
          bankEntryId,
          bLeg.bankAccountId,
          refundDate,
          bLeg.amountPaisa,
          refundId,
          `Supplier advance refund ${supplierId}`,
          note,
          actorId,
          nowMs,
          ...auth.bindings,
          refundId,
        ),
      auth.db
        .prepare(`
          UPDATE owner_bank_accounts
          SET current_balance_paisa = current_balance_paisa + ?
          WHERE account_id = ? AND status = 'Active' AND ${auth.sql} AND ${refundGuard}
        `)
        .bind(bLeg.amountPaisa, bLeg.bankAccountId, ...auth.bindings, refundId),
    );
  }

  stmts.push(auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings));
  const results = await auth.db.batch<D1QueryResultLike<PartyRuleDbRow>>(stmts);
  if (results.some((r) => r?.success !== true)) {
    throw new Error('Supplier advance refund unavailable');
  }
  if (results.at(-1)?.results?.[0]?.allowed !== 1) return { status: 'denied' };
  if (results[0]?.results?.length !== 1) {
    return { status: 'conflict', message: 'Supplier advance refund operation already exists.' };
  }
  return {
    status: 'created',
    refundId,
    supplierId,
    amount: paisaToTk(totalRefundPaisa),
  };
}
