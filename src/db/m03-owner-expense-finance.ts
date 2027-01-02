/**
 * M03/M08 Owner Expenses, Expense Settings & Finance Module D1 adapter (M13-DB4 TypeScript).
 * Exact integer paisa accounting, SQL-time shop_identity + shop_owner_write_grant checks,
 * and strict non-netting gross balances across Lender, Borrower, and Owner roles.
 */
import type {
  D1DatabaseLike,
  D1PreparedStatementLike,
  D1QueryResultLike,
} from '../types/worker-env.js';
import {
  resolveOwnerOrStaffAuthContext,
  type OwnerOrStaffWriteScopeLike,
  type ResolvedOwnerOrStaffAuthContext,
} from './m03-owner-sql-auth.ts';
import { nextOwnerRecordId } from './m03-owner-record-id.ts';
import { dhakaTodayIso } from './m03-owner-dhaka-date.ts';
import { isUnifiedPartyId, resolvePartyRoleSourceId } from './m03-owner-party-id-resolver.ts';

export type FinanceRole = 'Lender' | 'Borrower' | 'Owner';

export interface FinanceTransactionSpec {
  readonly label: string;
  readonly account: 'owner' | 'loanPayable' | 'borrowerReceivable';
  readonly accountLabel: FinanceRole;
  readonly role: FinanceRole;
  readonly balanceEffect: 1 | -1;
  readonly cashDirection: 'in' | 'out' | 'none';
  readonly isOpening: boolean;
}

export interface FinanceTransactionTypeOption {
  readonly key: string;
  readonly label: string;
  readonly account: 'owner' | 'loanPayable' | 'borrowerReceivable';
  readonly balanceEffect: 1 | -1;
  readonly cashDirection: 'in' | 'out' | 'none';
  readonly role: FinanceRole;
  readonly isOpening: boolean;
}

export interface OwnerFinanceSummaryBuckets {
  readonly ownerCapital: number;
  readonly ownerAdvance: number;
  readonly outstandingLoan: number;
  readonly lenderCredit: number;
  readonly borrowerReceivable: number;
  readonly borrowerCredit: number;
}

export interface OwnerFinancePersonBalance {
  readonly owner: number;
  readonly loanPayable: number;
  readonly borrowerReceivable: number;
}

export interface OwnerExpenseCategoryItem {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly status: string;
}

export interface OwnerExpensePayeeItem {
  readonly id: string;
  readonly name: string;
  readonly phone: string;
  readonly description: string;
  readonly status: string;
}

export interface OwnerExpenseFinanceWriteOutcome {
  readonly status:
    | 'created'
    | 'updated'
    | 'replayed'
    | 'invalid'
    | 'denied'
    | 'not-found'
    | 'conflict'
    | 'session-required'
    | 'insufficient-drawer';
  readonly code?: string;
  readonly message?: string;
  readonly id?: string;
  readonly name?: string;
  readonly roles?: string[];
  readonly itemStatus?: string;
  readonly expenseId?: string;
  readonly settlementId?: string;
  readonly payeeId?: string;
  readonly totalPaid?: number;
  readonly allocations?: readonly {
    readonly expenseId: string;
    readonly paymentIds: readonly string[];
    readonly paid: number;
    readonly due: number;
  }[];
  readonly paymentId?: string;
  readonly voidedPaymentIds?: readonly string[];
  readonly affectedExpenses?: readonly {
    readonly expenseId: string;
    readonly paid: number;
    readonly due: number;
  }[];
  readonly paid?: number;
  readonly due?: number;
  readonly financeId?: string;
  readonly excessPaisa?: number;
}

export interface OwnerExpenseLedgerRow {
  readonly expenseId: string;
  readonly date: string;
  readonly categoryId: string;
  readonly categoryName: string;
  readonly category: string;
  readonly payeeId: string;
  readonly payeeName: string;
  readonly amount: number;
  readonly paymentMethod: string;
  readonly bankAccountId: string;
  readonly reference: string;
  readonly referenceNo: string;
  readonly description: string;
  readonly notes: string;
  readonly status: string;
  readonly runningTotal: number;
  readonly createdBy: string;
  readonly isBackdated: boolean;
  readonly backdatedDays: number;
  readonly backdatedReason: string;
}

export interface OwnerFinancePaymentLegView {
  readonly paymentId?: string;
  readonly method: string;
  readonly bankAccountId: string;
  readonly amount: number;
  readonly amountPaisa: number;
  readonly status: 'Active' | 'Reversed';
  readonly cashEntryId?: string;
  readonly bankEntryId?: string;
}

export interface OwnerFinanceLedgerRow {
  readonly financeId: string;
  readonly date: string;
  readonly personId: string;
  readonly personName: string;
  readonly person: string;
  readonly roleType: string;
  readonly type: string;
  readonly transactionType: string;
  readonly transactionTypeLabel: string;
  readonly account: string;
  readonly accountLabel: string;
  readonly amount: number;
  readonly signedAmount: number;
  readonly debit: number;
  readonly credit: number;
  readonly balance: number;
  readonly paymentMethod: string;
  readonly bankAccountId: string;
  readonly payments?: readonly OwnerFinancePaymentLegView[];
  readonly reference: string;
  readonly referenceNo: string;
  readonly notes: string;
  readonly status?: string;
  readonly reversedAtMs?: number;
  readonly reversalReason?: string;
  readonly operationId?: string;
  readonly createdBy: string;
  readonly isBackdated: boolean;
  readonly backdatedDays: number;
  readonly backdatedReason: string;
}

interface TableExistsRow {
  readonly ok?: number;
}

interface SettingValueRow {
  readonly value?: unknown;
}

interface AllowedGateRow {
  readonly allowed?: number;
  readonly person_ok?: number;
  readonly role_ok?: number;
  readonly session_ok?: number;
  readonly bank_ok?: number;
}

interface FinanceAggRowLike {
  readonly person_id: string;
  readonly role_type: string;
  readonly tx_type: string;
  readonly sum_paisa?: number | null;
  readonly amount_paisa?: number | null;
}

interface ExpenseDbRow {
  readonly sequence?: number | null;
  readonly expense_id: string;
  readonly expense_date: string;
  readonly category_id: string;
  readonly category_name: string;
  readonly payee_id: string;
  readonly payee_name: string;
  readonly amount_paisa: number;
  readonly paid_paisa?: number | null;
  readonly due_paisa?: number | null;
  readonly operation_id?: string | null;
  readonly payment_method: string;
  readonly bank_account_id: string;
  readonly reference_text?: string | null;
  readonly notes_text?: string | null;
  readonly status: string;
  readonly updated_at_ms?: number | null;
}

interface FinancePersonDbRow {
  readonly person_id: string;
  readonly person_name: string;
  readonly roles_json: string;
  readonly phone?: string | null;
  readonly description?: string | null;
  readonly status: string;
}

interface FinanceTxDbRow {
  readonly sequence?: number | null;
  readonly finance_id: string;
  readonly tx_date: string;
  readonly person_id: string;
  readonly person_name?: string | null;
  readonly role_type: string;
  readonly tx_type: string;
  readonly amount_paisa: number;
  readonly payment_method: string;
  readonly bank_account_id: string;
  readonly reference_text?: string | null;
  readonly notes_text?: string | null;
  readonly status?: string | null;
  readonly operation_id?: string | null;
  readonly payments_json?: string | null;
  readonly reversed_at_ms?: number | null;
  readonly reversal_reason?: string | null;
  readonly updated_at_ms?: number | null;
}

interface FinancePaymentDbRow {
  readonly payment_id: string;
  readonly finance_id: string;
  readonly operation_id?: string | null;
  readonly payment_date: string;
  readonly method: string;
  readonly bank_account_id: string;
  readonly amount_paisa: number;
  readonly cash_entry_id?: string | null;
  readonly bank_entry_id?: string | null;
  readonly status: string;
  readonly reversed_at_ms?: number | null;
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MONEY_RE = /^(?:0|[1-9]\d{0,11})(?:\.\d{1,2})?$/;
const ID_RE = /^[A-Z]{2,5}-[A-Za-z0-9_-]{3,28}$/;
const BANK_ID = /^BNK-[A-Za-z0-9_-]{4,28}$/;
const FINANCE_ROLES = new Set<string>(['Lender', 'Borrower', 'Owner']);

export const FINANCE_TRANSACTION_SPECS: Readonly<Record<string, FinanceTransactionSpec>> = Object.freeze({
  'Owner Investment': Object.freeze({
    label: 'Owner Credit',
    account: 'owner',
    accountLabel: 'Owner',
    role: 'Owner',
    balanceEffect: 1,
    cashDirection: 'in',
    isOpening: false,
  }),
  'Owner Withdrawal': Object.freeze({
    label: 'Owner Debit',
    account: 'owner',
    accountLabel: 'Owner',
    role: 'Owner',
    balanceEffect: -1,
    cashDirection: 'out',
    isOpening: false,
  }),
  'Loan Received': Object.freeze({
    label: 'Lender Credit',
    account: 'loanPayable',
    accountLabel: 'Lender',
    role: 'Lender',
    balanceEffect: 1,
    cashDirection: 'in',
    isOpening: false,
  }),
  'Loan Repayment': Object.freeze({
    label: 'Lender Debit',
    account: 'loanPayable',
    accountLabel: 'Lender',
    role: 'Lender',
    balanceEffect: -1,
    cashDirection: 'out',
    isOpening: false,
  }),
  'Borrower Loan': Object.freeze({
    label: 'Borrower Debit',
    account: 'borrowerReceivable',
    accountLabel: 'Borrower',
    role: 'Borrower',
    balanceEffect: 1,
    cashDirection: 'out',
    isOpening: false,
  }),
  'Borrower Repayment': Object.freeze({
    label: 'Borrower Credit',
    account: 'borrowerReceivable',
    accountLabel: 'Borrower',
    role: 'Borrower',
    balanceEffect: -1,
    cashDirection: 'in',
    isOpening: false,
  }),
  'Opening Owner Capital': Object.freeze({
    label: 'Opening Owner Capital',
    account: 'owner',
    accountLabel: 'Owner',
    role: 'Owner',
    balanceEffect: 1,
    cashDirection: 'none',
    isOpening: true,
  }),
  'Opening Loan': Object.freeze({
    label: 'Opening Loan',
    account: 'loanPayable',
    accountLabel: 'Lender',
    role: 'Lender',
    balanceEffect: 1,
    cashDirection: 'none',
    isOpening: true,
  }),
  'Opening Borrower Loan': Object.freeze({
    label: 'Opening Borrower Loan',
    account: 'borrowerReceivable',
    accountLabel: 'Borrower',
    role: 'Borrower',
    balanceEffect: 1,
    cashDirection: 'none',
    isOpening: true,
  }),
});

const FINANCE_TRANSACTION_TYPES: readonly FinanceTransactionTypeOption[] = Object.freeze(
  Object.entries(FINANCE_TRANSACTION_SPECS).map(([key, spec]) =>
    Object.freeze({
      key,
      label: spec.label,
      account: spec.account,
      balanceEffect: spec.balanceEffect,
      cashDirection: spec.cashDirection,
      role: spec.role,
      isOpening: spec.isOpening,
    }),
  ),
);
const PAYMENT_METHOD_OPTIONS = Object.freeze(['Cash', 'Bank', 'Mobile Banking'] as const);

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function escapeLike(str: string): string {
  return '%' + str.toLowerCase().replace(/[\\%_]/g, (ch) => '\\' + ch) + '%';
}

function summarizeFinanceBuckets(aggRows: readonly FinanceAggRowLike[]): {
  readonly roleTotals: { readonly Lender: number; readonly Borrower: number; readonly Owner: number };
  readonly summary: OwnerFinanceSummaryBuckets;
  readonly personBalances: Record<string, OwnerFinancePersonBalance>;
} {
  const rolePaisa: Record<FinanceRole, number> = { Lender: 0, Borrower: 0, Owner: 0 };
  const byPerson = new Map<string, Record<FinanceRole, number>>();
  for (const r of aggRows) {
    const spec = Object.hasOwn(FINANCE_TRANSACTION_SPECS, r.tx_type)
      ? FINANCE_TRANSACTION_SPECS[r.tx_type]
      : null;
    const effect = spec ? spec.balanceEffect : 1;
    const sumPaisa = Number(r.sum_paisa ?? r.amount_paisa ?? 0);
    const signedPaisa = effect * sumPaisa;
    if (r.role_type === 'Lender' || r.role_type === 'Borrower' || r.role_type === 'Owner') {
      rolePaisa[r.role_type] += signedPaisa;
    }
    let pb = byPerson.get(r.person_id);
    if (!pb) {
      pb = { Owner: 0, Lender: 0, Borrower: 0 };
      byPerson.set(r.person_id, pb);
    }
    if (r.role_type === 'Lender' || r.role_type === 'Borrower' || r.role_type === 'Owner') {
      pb[r.role_type] += signedPaisa;
    }
  }
  let ownerCapitalPaisa = 0;
  let ownerAdvancePaisa = 0;
  let outstandingLoanPaisa = 0;
  let lenderCreditPaisa = 0;
  let borrowerReceivablePaisa = 0;
  let borrowerCreditPaisa = 0;
  const personBalances: Record<string, OwnerFinancePersonBalance> = {};
  for (const [pid, pb] of byPerson.entries()) {
    if (pb.Owner >= 0) ownerCapitalPaisa += pb.Owner;
    else ownerAdvancePaisa += -pb.Owner;
    if (pb.Lender >= 0) outstandingLoanPaisa += pb.Lender;
    else lenderCreditPaisa += -pb.Lender;
    if (pb.Borrower >= 0) borrowerReceivablePaisa += pb.Borrower;
    else borrowerCreditPaisa += -pb.Borrower;
    personBalances[pid] = {
      owner: pb.Owner / 100,
      loanPayable: pb.Lender / 100,
      borrowerReceivable: pb.Borrower / 100,
    };
  }
  const summary: OwnerFinanceSummaryBuckets = {
    ownerCapital: ownerCapitalPaisa / 100,
    ownerAdvance: ownerAdvancePaisa / 100,
    outstandingLoan: outstandingLoanPaisa / 100,
    lenderCredit: lenderCreditPaisa / 100,
    borrowerReceivable: borrowerReceivablePaisa / 100,
    borrowerCredit: borrowerCreditPaisa / 100,
  };
  return {
    roleTotals: {
      Lender: rolePaisa.Lender / 100,
      Borrower: rolePaisa.Borrower / 100,
      Owner: rolePaisa.Owner / 100,
    },
    summary,
    personBalances,
  };
}

function normalizePaymentMethod(raw: unknown): 'Bank' | 'Cash' {
  return raw === 'Bank' || raw === 'Mobile Banking' ? 'Bank' : 'Cash';
}

async function readActiveBankAccounts(db: D1DatabaseLike): Promise<
  {
    readonly id: string;
    readonly name: string;
    readonly bankName: string;
    readonly accountType: string;
    readonly currentBalance: number;
  }[]
> {
  if (!(await hasTable(db, 'owner_bank_accounts'))) return [];
  const res = await db
    .prepare(`
    SELECT account_id, account_name, bank_name, account_type, current_balance_paisa
    FROM owner_bank_accounts
    WHERE status='Active'
    ORDER BY sequence ASC LIMIT 500
  `)
    .all<{
      readonly account_id: string;
      readonly account_name: string;
      readonly bank_name?: string | null;
      readonly account_type?: string | null;
      readonly current_balance_paisa: number;
    }>();
  return (res?.results || []).map((a) => ({
    id: a.account_id,
    name: a.account_name,
    bankName: a.bank_name || '',
    accountType: a.account_type || 'Bank',
    currentBalance: a.current_balance_paisa / 100,
  }));
}

function cleanText(value: unknown, max = 160): string | null {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string' || value.length > max || /[\u0000-\u001f\u007f]/.test(value)) {
    return null;
  }
  return value.trim();
}

function parsePositivePaisa(value: unknown): number | null {
  const s = String(value ?? '').trim();
  if (!MONEY_RE.test(s)) return null;
  const [w, f = ''] = s.split('.');
  const paisa = Number(w) * 100 + Number(f.padEnd(2, '0'));
  return Number.isSafeInteger(paisa) && paisa > 0 ? paisa : null;
}

function parseNonNegPaisa(value: unknown): number | null {
  const s = String(value ?? '').trim();
  if (!MONEY_RE.test(s)) return null;
  const [w, f = ''] = s.split('.');
  const paisa = Number(w) * 100 + Number(f.padEnd(2, '0'));
  return Number.isSafeInteger(paisa) && paisa >= 0 ? paisa : null;
}

const EXP_OP_RE = /^[A-Za-z0-9_.:-]{8,64}$/;

interface ParsedExpensePaymentLeg {
  readonly method: string;
  readonly isCash: boolean;
  readonly bankAccountId: string;
  readonly amountPaisa: number;
  readonly itemIndex: number; // -1 for common payment
}

interface ParsedExpenseItem {
  readonly categoryId: string;
  readonly categoryName: string;
  readonly payeeId: string;
  readonly payeeName: string;
  readonly amountPaisa: number;
  readonly explicitPaidPaisa: number | null;
  readonly notes: string;
  readonly perLineLegs: readonly ParsedExpensePaymentLeg[];
}

function parseExpensePaymentLegList(
  rawLegs: unknown,
  itemIndex: number,
):
  | { readonly ok: true; readonly legs: ParsedExpensePaymentLeg[] }
  | { readonly ok: false; readonly status: 'invalid' | 'conflict'; readonly code?: string; readonly message: string } {
  if (!Array.isArray(rawLegs) || rawLegs.length > 20) {
    return { ok: false, status: 'invalid', message: 'Invalid expense payments array.' };
  }
  const legs: ParsedExpensePaymentLeg[] = [];
  for (const raw of rawLegs) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return { ok: false, status: 'invalid', message: 'Invalid expense payment leg.' };
    }
    const r = raw as Record<string, unknown>;
    const rawMethod = cleanText(r.method ?? r.paymentMethod ?? 'Cash', 40);
    const amountPaisa = parsePositivePaisa(r.amount);
    if (!rawMethod || amountPaisa === null) {
      return { ok: false, status: 'invalid', message: 'Each payment leg requires a method and positive amount.' };
    }
    const isCash = rawMethod.toLowerCase() === 'cash';
    const bankAccountId = isCash ? '' : cleanText(r.bankAccountId ?? '', 40);
    if (bankAccountId === null) {
      return { ok: false, status: 'invalid', message: 'Invalid bankAccountId on payment leg.' };
    }
    if (!isCash && !BANK_ID.test(bankAccountId)) {
      return {
        ok: false,
        status: 'conflict',
        code: 'ACTIVE_BANK_ACCOUNT_REQUIRED',
        message: 'Valid active bank/MFS account is required for non-cash expense leg.',
      };
    }
    legs.push({ method: isCash ? 'Cash' : rawMethod, isCash, bankAccountId, amountPaisa, itemIndex });
  }
  return { ok: true, legs };
}

async function hasTableColumn(
  db: D1DatabaseLike,
  tableName: string,
  colName: string,
): Promise<boolean> {
  try {
    const res = await db.prepare(`SELECT name FROM pragma_table_info(?)`).bind(tableName).all<{ readonly name?: string }>();
    return (res?.results || []).some((r) => String(r.name || '').toLowerCase() === colName.toLowerCase());
  } catch {
    return false;
  }
}

async function hasExpense0045Schema(db: D1DatabaseLike): Promise<boolean> {
  return (
    (await hasTable(db, 'owner_expense_items')) &&
    (await hasTable(db, 'owner_expense_payments')) &&
    (await hasTableColumn(db, 'owner_expenses', 'paid_paisa'))
  );
}

async function hasFinance0046Schema(db: D1DatabaseLike): Promise<boolean> {
  return (
    (await hasTable(db, 'owner_finance_payments')) &&
    (await hasTableColumn(db, 'owner_finance_transactions', 'operation_id'))
  );
}

async function readOpenCashDrawerPaisa(
  db: D1DatabaseLike,
): Promise<{ readonly sequence: number; readonly drawerPaisa: number } | null> {
  if (!(await hasTable(db, 'owner_mvp_cash_sessions'))) return null;
  const sess = await db
    .prepare(
      `SELECT sequence, opening_paisa, carried_opening_paisa FROM owner_mvp_cash_sessions WHERE status='Open' ORDER BY sequence DESC LIMIT 1`,
    )
    .first<{ readonly sequence?: number; readonly opening_paisa?: number; readonly carried_opening_paisa?: number }>();
  if (!sess?.sequence) return null;
  const seq = Number(sess.sequence);
  let drawer = Number(sess.opening_paisa || 0) + Number(sess.carried_opening_paisa || 0);
  if (await hasTable(db, 'owner_mvp_sale_cash_book')) {
    const s = await db
      .prepare('SELECT COALESCE(SUM(received_paisa), 0) AS n FROM owner_mvp_sale_cash_book WHERE cash_sequence=?')
      .bind(seq)
      .first<{ readonly n?: number }>();
    drawer += Number(s?.n || 0);
  }
  if (await hasTable(db, 'owner_mvp_return_cash_book')) {
    const r = await db
      .prepare('SELECT COALESCE(SUM(debit_paisa), 0) AS n FROM owner_mvp_return_cash_book WHERE cash_sequence=?')
      .bind(seq)
      .first<{ readonly n?: number }>();
    drawer -= Number(r?.n || 0);
  }
  if (await hasTable(db, 'owner_mvp_supplier_payment_cash_book')) {
    const p = await db
      .prepare('SELECT COALESCE(SUM(paid_paisa), 0) AS n FROM owner_mvp_supplier_payment_cash_book WHERE cash_sequence=?')
      .bind(seq)
      .first<{ readonly n?: number }>();
    drawer -= Number(p?.n || 0);
  }
  if (await hasTable(db, 'owner_cash_book')) {
    const u = await db
      .prepare('SELECT COALESCE(SUM(credit_paisa - debit_paisa), 0) AS n FROM owner_cash_book WHERE cash_sequence=?')
      .bind(seq)
      .first<{ readonly n?: number }>();
    drawer += Number(u?.n || 0);
  }
  return { sequence: seq, drawerPaisa: drawer };
}

async function isExpenseActorOwnerOrAdmin(
  auth: ResolvedOwnerOrStaffAuthContext,
  ownerSubject: unknown,
): Promise<boolean> {
  if (!auth.isStaff) return true;
  if (!(await hasTable(auth.db, 'owner_staff_users'))) return false;
  const uid = typeof ownerSubject === 'string' ? ownerSubject.trim() : '';
  if (!uid) return false;
  const row = await auth.db
    .prepare(`SELECT role_name FROM owner_staff_users WHERE user_id=? AND status='Active' LIMIT 1`)
    .bind(uid)
    .first<{ readonly role_name?: string }>();
  return row?.role_name === 'Administrator';
}

async function checkExpenseStaffBackdate(
  db: D1DatabaseLike,
  isOwnerOrAdmin: boolean,
  targetDate: string,
  todayIso: string,
): Promise<{ readonly ok: true } | { readonly ok: false; readonly outcome: OwnerExpenseFinanceWriteOutcome }> {
  if (isOwnerOrAdmin) return { ok: true };
  if (!(await hasTable(db, 'settings'))) return { ok: true };
  const row = await db
    .prepare(`SELECT value FROM settings WHERE key='backdateDays' LIMIT 1`)
    .first<SettingValueRow>();
  if (!row || row.value === null || row.value === undefined || String(row.value).trim() === '') {
    return { ok: true };
  }
  const maxDays = Number.parseInt(String(row.value).trim(), 10);
  if (!Number.isSafeInteger(maxDays) || maxDays < 0) return { ok: true };
  const ageDays = Math.floor(
    (Date.parse(`${todayIso}T00:00:00Z`) - Date.parse(`${targetDate}T00:00:00Z`)) / 86_400_000,
  );
  if (ageDays > maxDays) {
    return {
      ok: false,
      outcome: {
        status: 'denied',
        code: 'STAFF_BACKDATE_LIMIT_EXCEEDED',
        message: `Staff cannot backdate expenses more than ${maxDays} day(s).`,
      },
    };
  }
  return { ok: true };
}

function formatExpenseActorId(isStaff: boolean, ownerSubject: unknown): string {
  return isStaff ? 'staff:' + String(ownerSubject || 'staff') : 'google:' + String(ownerSubject || 'owner');
}

async function hasTable(db: D1DatabaseLike, name: string): Promise<boolean> {
  const row = await db
    .prepare(`SELECT 1 AS ok FROM sqlite_master WHERE type='table' AND name=? LIMIT 1`)
    .bind(name)
    .first<TableExistsRow>();
  return row?.ok === 1;
}

/**
 * Honors explicit `Require Cash Session = false` in Shop `settings` while
 * preserving strict default-ON behavior when the setting has not been configured.
 */
async function isCashSessionRequired(db: D1DatabaseLike): Promise<boolean> {
  try {
    const row = await db
      .prepare('SELECT value FROM settings WHERE key = ? LIMIT 1')
      .bind('Require Cash Session')
      .first<SettingValueRow>();
    if (!row) return true;
    const raw = String(row.value ?? '').trim().toLowerCase();
    if (raw === 'false' || raw === '0' || raw === 'no') return false;
    return true;
  } catch {
    return true;
  }
}

async function authContext(
  scope: OwnerOrStaffWriteScopeLike | null | undefined,
  token: unknown,
  isStaff?: boolean,
): Promise<ResolvedOwnerOrStaffAuthContext | null> {
  return resolveOwnerOrStaffAuthContext(scope, token, isStaff ?? Boolean(scope?.isStaff));
}

// --- Expense Categories & Payees ---

export async function readOwnerExpenseSettingsBootstrap(db: D1DatabaseLike): Promise<{
  readonly categories: OwnerExpenseCategoryItem[];
  readonly payees: OwnerExpensePayeeItem[];
}> {
  const cats = (await hasTable(db, 'expense_categories'))
    ? (
        await db
          .prepare(
            `SELECT category_id, category_name, description, status FROM expense_categories ORDER BY row_id ASC LIMIT 500`,
          )
          .all<{
            readonly category_id: string;
            readonly category_name: string;
            readonly description?: string | null;
            readonly status?: string | null;
          }>()
      )?.results || []
    : [];
  const payees = (await hasTable(db, 'owner_expense_payees'))
    ? (
        await db
          .prepare(
            `SELECT payee_id, payee_name, phone, description, status FROM owner_expense_payees ORDER BY sequence ASC LIMIT 500`,
          )
          .all<{
            readonly payee_id: string;
            readonly payee_name: string;
            readonly phone?: string | null;
            readonly description?: string | null;
            readonly status: string;
          }>()
      )?.results || []
    : [];
  return {
    categories: cats.map((c) => ({
      id: c.category_id,
      name: c.category_name,
      description: c.description || '',
      status: c.status || 'Active',
    })),
    payees: payees.map((p) => ({
      id: p.payee_id,
      name: p.payee_name,
      phone: p.phone || '',
      description: p.description || '',
      status: p.status,
    })),
  };
}

export async function readOwnerExpensePayees(
  db: D1DatabaseLike,
): Promise<OwnerExpensePayeeItem[]> {
  const { payees } = await readOwnerExpenseSettingsBootstrap(db);
  return payees;
}

export async function addOwnerExpenseCategory(
  scope: OwnerOrStaffWriteScopeLike | null | undefined,
  { token, payload }: { readonly token?: unknown; readonly payload?: unknown } = {},
): Promise<OwnerExpenseFinanceWriteOutcome> {
  const rec = asRecord(payload);
  const name = cleanText(rec.name, 120);
  const description = cleanText(rec.description ?? '', 250);
  if (!name || description === null) {
    return { status: 'invalid', message: 'Expense category name is required.' };
  }
  const auth = await authContext(scope, token);
  if (!auth) return { status: 'denied' };
  const id = nextOwnerRecordId('EXCAT-');
  const now = new Date().toISOString();
  const [ins, gate] = await auth.db.batch<D1QueryResultLike>([
    auth.db
      .prepare(`
      INSERT INTO expense_categories(category_id, category_name, description, status, created_at)
      SELECT ?, ?, ?, 'Active', ? WHERE ${auth.sql}
      RETURNING category_id
    `)
      .bind(id, name, description, now, ...auth.bindings),
    auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings),
  ]);
  if (!ins?.success || !gate?.success) throw new Error('Expense category create unavailable');
  if ((gate.results?.[0] as AllowedGateRow | undefined)?.allowed !== 1) return { status: 'denied' };
  return { status: 'created', id, name };
}

export async function updateOwnerExpenseCategory(
  scope: OwnerOrStaffWriteScopeLike | null | undefined,
  {
    token,
    categoryId,
    payload,
  }: { readonly token?: unknown; readonly categoryId?: unknown; readonly payload?: unknown } = {},
): Promise<OwnerExpenseFinanceWriteOutcome> {
  if (typeof categoryId !== 'string' || !ID_RE.test(categoryId)) {
    return { status: 'invalid', message: 'Invalid category ID.' };
  }
  const rec = asRecord(payload);
  const name = cleanText(rec.name, 120);
  const description = cleanText(rec.description ?? '', 250);
  if (!name || description === null) {
    return { status: 'invalid', message: 'Category name is required.' };
  }
  const auth = await authContext(scope, token);
  if (!auth) return { status: 'denied' };
  const [upd, gate] = await auth.db.batch<D1QueryResultLike>([
    auth.db
      .prepare(
        `UPDATE expense_categories SET category_name=?, description=? WHERE category_id=? AND ${auth.sql} RETURNING category_id`,
      )
      .bind(name, description, categoryId, ...auth.bindings),
    auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings),
  ]);
  if (!upd?.success || !gate?.success) throw new Error('Expense category update unavailable');
  if ((gate.results?.[0] as AllowedGateRow | undefined)?.allowed !== 1) return { status: 'denied' };
  if (!upd.results?.length) return { status: 'not-found' };
  return { status: 'updated', id: categoryId };
}

export async function setOwnerExpenseCategoryStatus(
  scope: OwnerOrStaffWriteScopeLike | null | undefined,
  {
    token,
    categoryId,
    status,
  }: { readonly token?: unknown; readonly categoryId?: unknown; readonly status?: unknown } = {},
): Promise<OwnerExpenseFinanceWriteOutcome> {
  if (
    typeof categoryId !== 'string' ||
    !ID_RE.test(categoryId) ||
    (status !== 'Active' && status !== 'Inactive')
  ) {
    return { status: 'invalid', message: 'Invalid category ID or status.' };
  }
  const auth = await authContext(scope, token);
  if (!auth) return { status: 'denied' };
  const [upd, gate] = await auth.db.batch<D1QueryResultLike>([
    auth.db
      .prepare(
        `UPDATE expense_categories SET status=? WHERE category_id=? AND ${auth.sql} RETURNING category_id`,
      )
      .bind(status, categoryId, ...auth.bindings),
    auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings),
  ]);
  if (!upd?.success || !gate?.success) throw new Error('Expense category status unavailable');
  if ((gate.results?.[0] as AllowedGateRow | undefined)?.allowed !== 1) return { status: 'denied' };
  if (!upd.results?.length) return { status: 'not-found' };
  return { status: 'updated', id: categoryId, itemStatus: status };
}

export async function addOwnerExpensePayee(
  scope: OwnerOrStaffWriteScopeLike | null | undefined,
  { token, payload }: { readonly token?: unknown; readonly payload?: unknown } = {},
): Promise<OwnerExpenseFinanceWriteOutcome> {
  const rec = asRecord(payload);
  const name = cleanText(rec.name, 120);
  const phone = cleanText(rec.phone ?? '', 40);
  const description = cleanText(rec.description ?? '', 250);
  if (!name || phone === null || description === null) {
    return { status: 'invalid', message: 'Payee name is required.' };
  }
  const auth = await authContext(scope, token);
  if (!auth) return { status: 'denied' };
  const now = Date.now();
  const id = nextOwnerRecordId('EXPAY-', now);
  const [ins, gate] = await auth.db.batch<D1QueryResultLike>([
    auth.db
      .prepare(`
      INSERT INTO owner_expense_payees(payee_id, payee_name, phone, description, status, created_at_ms)
      SELECT ?, ?, ?, ?, 'Active', ? WHERE ${auth.sql}
      RETURNING payee_id
    `)
      .bind(id, name, phone, description, now, ...auth.bindings),
    auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings),
  ]);
  if (!ins?.success || !gate?.success) throw new Error('Expense payee create unavailable');
  if ((gate.results?.[0] as AllowedGateRow | undefined)?.allowed !== 1) return { status: 'denied' };
  return { status: 'created', id, name };
}

export async function updateOwnerExpensePayee(
  scope: OwnerOrStaffWriteScopeLike | null | undefined,
  {
    token,
    payeeId,
    payload,
  }: { readonly token?: unknown; readonly payeeId?: unknown; readonly payload?: unknown } = {},
): Promise<OwnerExpenseFinanceWriteOutcome> {
  if (typeof payeeId !== 'string' || !ID_RE.test(payeeId)) {
    return { status: 'invalid', message: 'Invalid payee ID.' };
  }
  const rec = asRecord(payload);
  const name = cleanText(rec.name, 120);
  const phone = cleanText(rec.phone ?? '', 40);
  const description = cleanText(rec.description ?? '', 250);
  if (!name || phone === null || description === null) {
    return { status: 'invalid', message: 'Payee name is required.' };
  }
  const auth = await authContext(scope, token);
  if (!auth) return { status: 'denied' };
  const [upd, gate] = await auth.db.batch<D1QueryResultLike>([
    auth.db
      .prepare(
        `UPDATE owner_expense_payees SET payee_name=?, phone=?, description=? WHERE payee_id=? AND ${auth.sql} RETURNING payee_id`,
      )
      .bind(name, phone, description, payeeId, ...auth.bindings),
    auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings),
  ]);
  if (!upd?.success || !gate?.success) throw new Error('Expense payee update unavailable');
  if ((gate.results?.[0] as AllowedGateRow | undefined)?.allowed !== 1) return { status: 'denied' };
  if (!upd.results?.length) return { status: 'not-found' };
  return { status: 'updated', id: payeeId };
}

export async function setOwnerExpensePayeeStatus(
  scope: OwnerOrStaffWriteScopeLike | null | undefined,
  {
    token,
    payeeId,
    status,
  }: { readonly token?: unknown; readonly payeeId?: unknown; readonly status?: unknown } = {},
): Promise<OwnerExpenseFinanceWriteOutcome> {
  if (
    typeof payeeId !== 'string' ||
    !ID_RE.test(payeeId) ||
    (status !== 'Active' && status !== 'Inactive')
  ) {
    return { status: 'invalid', message: 'Invalid payee ID or status.' };
  }
  const auth = await authContext(scope, token);
  if (!auth) return { status: 'denied' };
  const [upd, gate] = await auth.db.batch<D1QueryResultLike>([
    auth.db
      .prepare(
        `UPDATE owner_expense_payees SET status=? WHERE payee_id=? AND ${auth.sql} RETURNING payee_id`,
      )
      .bind(status, payeeId, ...auth.bindings),
    auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings),
  ]);
  if (!upd?.success || !gate?.success) throw new Error('Expense payee status unavailable');
  if ((gate.results?.[0] as AllowedGateRow | undefined)?.allowed !== 1) return { status: 'denied' };
  if (!upd.results?.length) return { status: 'not-found' };
  return { status: 'updated', id: payeeId, itemStatus: status };
}

// --- Expenses ---

export async function readOwnerExpenseBootstrap(db: D1DatabaseLike): Promise<{
  readonly categories: OwnerExpenseCategoryItem[];
  readonly payees: OwnerExpensePayeeItem[];
  readonly bankAccounts: Awaited<ReturnType<typeof readActiveBankAccounts>>;
  readonly currencySymbol: '৳';
}> {
  const [{ categories, payees }, bankAccounts] = await Promise.all([
    readOwnerExpenseSettingsBootstrap(db),
    readActiveBankAccounts(db),
  ]);
  return {
    categories: categories.filter((c) => c.status === 'Active'),
    payees: payees.filter((p) => p.status === 'Active'),
    bankAccounts,
    currencySymbol: '৳',
  };
}

interface NormalizedExpenseVoucher {
  readonly date: string;
  readonly categoryId: string;
  readonly categoryName: string;
  readonly payeeId: string;
  readonly payeeName: string;
  readonly reference: string;
  readonly notes: string;
  readonly operationId: string;
  readonly amountPaisa: number;
  readonly paidPaisa: number;
  readonly duePaisa: number;
  readonly headerMethod: 'Cash' | 'Bank';
  readonly headerBankId: string;
  readonly items: {
    readonly categoryId: string;
    readonly categoryName: string;
    readonly payeeId: string;
    readonly payeeName: string;
    readonly amountPaisa: number;
    readonly paidPaisa: number;
    readonly duePaisa: number;
    readonly notes: string;
    readonly perLineLegs: readonly ParsedExpensePaymentLeg[];
  }[];
  readonly legs: readonly ParsedExpensePaymentLeg[];
}

function parseExpenseVoucherPayload(
  rec: Record<string, unknown>,
  defaults?: {
    readonly date?: string;
    readonly paymentMethod?: 'Cash' | 'Bank';
    readonly bankAccountId?: string;
    readonly payeeId?: string;
    readonly payeeName?: string;
  },
):
  | { readonly ok: true; readonly voucher: NormalizedExpenseVoucher }
  | { readonly ok: false; readonly outcome: OwnerExpenseFinanceWriteOutcome } {
  const date =
    typeof rec.date === 'string' && DATE_RE.test(rec.date)
      ? rec.date
      : defaults?.date || dhakaTodayIso();
  const reference = cleanText(rec.reference ?? '', 120);
  const notes = cleanText(rec.notes ?? '', 250);
  const rawOpId =
    rec.operationId !== undefined && rec.operationId !== null && rec.operationId !== ''
      ? cleanText(rec.operationId, 64)
      : '';
  if (reference === null || notes === null || rawOpId === null) {
    return { ok: false, outcome: { status: 'invalid', message: 'Invalid reference, notes, or operationId.' } };
  }
  if (rawOpId && !EXP_OP_RE.test(rawOpId)) {
    return { ok: false, outcome: { status: 'invalid', message: 'Invalid operationId format.' } };
  }

  const parsedItems: ParsedExpenseItem[] = [];
  if (Array.isArray(rec.items) && rec.items.length > 0) {
    if (rec.items.length > 50) {
      return { ok: false, outcome: { status: 'invalid', message: 'Maximum 50 expense items per voucher.' } };
    }
    for (let i = 0; i < rec.items.length; i += 1) {
      const rawIt = rec.items[i];
      if (!rawIt || typeof rawIt !== 'object' || Array.isArray(rawIt)) {
        return { ok: false, outcome: { status: 'invalid', message: 'Invalid expense line item.' } };
      }
      const it = rawIt as Record<string, unknown>;
      const catId = cleanText(it.categoryId ?? '', 40);
      const catName = cleanText(it.categoryName ?? it.category, 120);
      const pId = cleanText(it.payeeId ?? rec.payeeId ?? '', 40);
      const pName = cleanText(it.payeeName ?? it.payee ?? rec.payeeName ?? rec.payee ?? '', 120);
      const itAmt = parsePositivePaisa(it.amount);
      const itNotes = cleanText(it.notes ?? '', 250);
      if (!catName || itAmt === null || catId === null || pId === null || pName === null || itNotes === null) {
        return {
          ok: false,
          outcome: { status: 'invalid', message: 'Each expense item requires a valid category and positive amount.' },
        };
      }
      let explicitPaidPaisa: number | null = null;
      if (it.paid !== undefined && it.paid !== null && it.paid !== '') {
        explicitPaidPaisa = parseNonNegPaisa(it.paid);
        if (explicitPaidPaisa === null || explicitPaidPaisa > itAmt) {
          return {
            ok: false,
            outcome: { status: 'invalid', message: 'Expense item paid amount must be between 0 and item amount.' },
          };
        }
      }
      let perLineLegs: ParsedExpensePaymentLeg[] = [];
      if (Array.isArray(it.payments) && it.payments.length > 0) {
        const legRes = parseExpensePaymentLegList(it.payments, i);
        if (!legRes.ok) {
          return {
            ok: false,
            outcome: { status: legRes.status, ...(legRes.code ? { code: legRes.code } : {}), message: legRes.message },
          };
        }
        perLineLegs = legRes.legs;
        const perLineSum = perLineLegs.reduce((s, l) => s + l.amountPaisa, 0);
        if (perLineSum > itAmt) {
          return {
            ok: false,
            outcome: { status: 'invalid', message: 'Per-line payment sum cannot exceed item amount.' },
          };
        }
        if (explicitPaidPaisa !== null && explicitPaidPaisa !== perLineSum) {
          return {
            ok: false,
            outcome: { status: 'invalid', message: 'Per-line payment sum must match item paid amount.' },
          };
        }
        explicitPaidPaisa = perLineSum;
      }
      parsedItems.push({
        categoryId: catId,
        categoryName: catName,
        payeeId: pId,
        payeeName: pName,
        amountPaisa: itAmt,
        explicitPaidPaisa,
        notes: itNotes,
        perLineLegs,
      });
    }
  } else {
    const catId = cleanText(rec.categoryId ?? '', 40);
    const catName = cleanText(rec.categoryName ?? rec.category, 120);
    const pId =
      rec.payeeId !== undefined ? cleanText(rec.payeeId ?? '', 40) : (defaults?.payeeId ?? '');
    const pName =
      rec.payeeName !== undefined || rec.payee !== undefined
        ? cleanText(rec.payeeName ?? rec.payee ?? '', 120)
        : (defaults?.payeeName ?? '');
    const amountPaisa = parsePositivePaisa(rec.amount);
    if (!catName || amountPaisa === null || catId === null || pId === null || pName === null) {
      return {
        ok: false,
        outcome: { status: 'invalid', message: 'Valid expense category and positive amount are required.' },
      };
    }
    let explicitPaidPaisa: number | null = null;
    if (rec.paid !== undefined && rec.paid !== null && rec.paid !== '') {
      explicitPaidPaisa = parseNonNegPaisa(rec.paid);
      if (explicitPaidPaisa === null || explicitPaidPaisa > amountPaisa) {
        return {
          ok: false,
          outcome: { status: 'invalid', message: 'Paid amount must be between 0 and expense amount.' },
        };
      }
    }
    parsedItems.push({
      categoryId: catId,
      categoryName: catName,
      payeeId: pId,
      payeeName: pName,
      amountPaisa,
      explicitPaidPaisa,
      notes,
      perLineLegs: [],
    });
  }

  const totalAmountPaisa = parsedItems.reduce((s, it) => s + it.amountPaisa, 0);
  if (!Number.isSafeInteger(totalAmountPaisa) || totalAmountPaisa <= 0 || totalAmountPaisa > 1_000_000_000_000) {
    return { ok: false, outcome: { status: 'invalid', message: 'Valid positive expense total is required.' } };
  }

  const hasPerLineLegs = parsedItems.some((it) => it.perLineLegs.length > 0);
  const hasTopPayments = Array.isArray(rec.payments);
  const perLineAllLegs = parsedItems.flatMap((it) => it.perLineLegs);
  let commonLegs: ParsedExpensePaymentLeg[] = [];
  let legs: ParsedExpensePaymentLeg[] = [];

  if (hasTopPayments) {
    const legRes = parseExpensePaymentLegList(rec.payments, -1);
    if (!legRes.ok) {
      return {
        ok: false,
        outcome: { status: legRes.status, ...(legRes.code ? { code: legRes.code } : {}), message: legRes.message },
      };
    }
    commonLegs = legRes.legs;
    legs = [...perLineAllLegs, ...commonLegs];
  } else if (hasPerLineLegs) {
    legs = [...perLineAllLegs];
  } else if (rec.paid !== undefined && rec.paid !== null && rec.paid !== '') {
    const pPaisa = parseNonNegPaisa(rec.paid);
    if (pPaisa === null || pPaisa > totalAmountPaisa) {
      return { ok: false, outcome: { status: 'invalid', message: 'Paid amount must be between 0 and expense total.' } };
    }
    if (pPaisa > 0) {
      const pm =
        rec.paymentMethod !== undefined
          ? normalizePaymentMethod(rec.paymentMethod)
          : (defaults?.paymentMethod ?? 'Cash');
      const bk =
        pm === 'Bank'
          ? (rec.bankAccountId !== undefined
              ? cleanText(rec.bankAccountId ?? '', 40)
              : (defaults?.bankAccountId ?? ''))
          : '';
      if (bk === null || (pm === 'Bank' && !BANK_ID.test(bk))) {
        return {
          ok: false,
          outcome: { status: 'invalid', message: 'Valid active bank account is required for Bank expense.' },
        };
      }
      legs = [{ method: pm, isCash: pm === 'Cash', bankAccountId: bk, amountPaisa: pPaisa, itemIndex: -1 }];
    }
  } else {
    // Legacy single-leg 100% paid
    const pm =
      rec.paymentMethod !== undefined
        ? normalizePaymentMethod(rec.paymentMethod)
        : (defaults?.paymentMethod ?? 'Cash');
    const bk =
      pm === 'Bank'
        ? (rec.bankAccountId !== undefined
            ? cleanText(rec.bankAccountId ?? '', 40)
            : (defaults?.bankAccountId ?? ''))
        : '';
    if (bk === null || (pm === 'Bank' && !BANK_ID.test(bk))) {
      return {
        ok: false,
        outcome: { status: 'invalid', message: 'Valid active bank account is required for Bank expense.' },
      };
    }
    legs = [{ method: pm, isCash: pm === 'Cash', bankAccountId: bk, amountPaisa: totalAmountPaisa, itemIndex: -1 }];
  }

  const paidPaisa = legs.reduce((s, l) => s + l.amountPaisa, 0);
  if (paidPaisa > totalAmountPaisa) {
    return { ok: false, outcome: { status: 'invalid', message: 'Total payment legs cannot exceed expense amount.' } };
  }
  if (rec.paid !== undefined && rec.paid !== null && rec.paid !== '') {
    const reqPaid = parseNonNegPaisa(rec.paid);
    if (reqPaid === null || reqPaid !== paidPaisa) {
      return { ok: false, outcome: { status: 'invalid', message: 'Payment legs sum must match paid amount.' } };
    }
  }
  const duePaisa = totalAmountPaisa - paidPaisa;

  // Allocate paidPaisa & duePaisa cleanly across items (0-paisa drift)
  const commonPaidPool = paidPaisa - perLineAllLegs.reduce((s, l) => s + l.amountPaisa, 0);
  let remainingPool = commonPaidPool;
  const allocatedItems = parsedItems.map((it) => {
    const perLineSum = it.perLineLegs.reduce((s, l) => s + l.amountPaisa, 0);
    let itemPaid = perLineSum;
    if (it.explicitPaidPaisa !== null) {
      const wantFromPool = Math.max(0, it.explicitPaidPaisa - perLineSum);
      const take = Math.min(wantFromPool, remainingPool);
      itemPaid += take;
      remainingPool -= take;
    } else if (remainingPool > 0 && it.amountPaisa > itemPaid) {
      const take = Math.min(it.amountPaisa - itemPaid, remainingPool);
      itemPaid += take;
      remainingPool -= take;
    }
    return {
      categoryId: it.categoryId,
      categoryName: it.categoryName,
      payeeId: it.payeeId,
      payeeName: it.payeeName,
      amountPaisa: it.amountPaisa,
      paidPaisa: itemPaid,
      duePaisa: it.amountPaisa - itemPaid,
      notes: it.notes,
      perLineLegs: it.perLineLegs,
    };
  });

  const firstBankLeg = legs.find((l) => !l.isCash);
  const headerMethod: 'Cash' | 'Bank' = firstBankLeg ? 'Bank' : 'Cash';
  const headerBankId = firstBankLeg ? firstBankLeg.bankAccountId : '';

  const firstItem = allocatedItems[0];
  const distinctPayeeIds = Array.from(new Set(allocatedItems.map((it) => it.payeeId).filter(Boolean)));
  const headerPayeeId = distinctPayeeIds.length === 1 ? distinctPayeeIds[0] : (firstItem.payeeId || '');
  const headerPayeeName = distinctPayeeIds.length === 1 ? firstItem.payeeName : (firstItem.payeeName || '');

  return {
    ok: true,
    voucher: {
      date,
      categoryId: firstItem.categoryId,
      categoryName: firstItem.categoryName,
      payeeId: headerPayeeId,
      payeeName: headerPayeeName,
      reference,
      notes: notes || firstItem.notes,
      operationId: rawOpId,
      amountPaisa: totalAmountPaisa,
      paidPaisa,
      duePaisa,
      headerMethod,
      headerBankId,
      items: allocatedItems,
      legs,
    },
  };
}

export async function addOwnerExpense(
  scope: OwnerOrStaffWriteScopeLike | null | undefined,
  {
    token,
    ownerSubject,
    isStaff,
    payload,
  }: {
    readonly token?: unknown;
    readonly ownerSubject?: unknown;
    readonly isStaff?: boolean;
    readonly payload?: unknown;
  } = {},
): Promise<OwnerExpenseFinanceWriteOutcome> {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return { status: 'invalid', message: 'Invalid expense payload.' };
  }
  const rec = payload as Record<string, unknown>;
  const parsed = parseExpenseVoucherPayload(rec);
  if (!parsed.ok) return parsed.outcome;
  const voucher = parsed.voucher;

  const auth = await authContext(scope, token, isStaff);
  if (!auth) return { status: 'denied' };
  const [preGate] = await auth.db.batch<D1QueryResultLike>([
    auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings),
  ]);
  if ((preGate?.results?.[0] as AllowedGateRow | undefined)?.allowed !== 1) return { status: 'denied' };

  const ownerOrAdmin = await isExpenseActorOwnerOrAdmin(auth, ownerSubject);
  const todayIso = dhakaTodayIso();
  const bdCheck = await checkExpenseStaffBackdate(auth.db, ownerOrAdmin, voucher.date, todayIso);
  if (!bdCheck.ok) return bdCheck.outcome;

  const has0045 = await hasExpense0045Schema(auth.db);

  // Idempotent operationId replay check
  if (has0045 && voucher.operationId) {
    const prior = await auth.db
      .prepare(`SELECT expense_id, amount_paisa, paid_paisa, due_paisa FROM owner_expenses WHERE operation_id=? LIMIT 1`)
      .bind(voucher.operationId)
      .first<ExpenseDbRow>();
    if (prior?.expense_id) {
      const pPaid = prior.paid_paisa !== null && prior.paid_paisa !== undefined ? Number(prior.paid_paisa) : Number(prior.amount_paisa);
      return {
        status: 'replayed',
        expenseId: prior.expense_id,
        paid: pPaid / 100,
        due: Number(prior.due_paisa || 0) / 100,
      };
    }
  }

  // Resolve any unified PTY- payee IDs
  const resolvedPayeeMap = new Map<string, string>();
  const resolvePayee = async (rawId: string): Promise<{ readonly ok: true; readonly id: string } | { readonly ok: false; readonly outcome: OwnerExpenseFinanceWriteOutcome }> => {
    if (!rawId || !isUnifiedPartyId(rawId)) return { ok: true, id: rawId };
    const cached = resolvedPayeeMap.get(rawId);
    if (cached !== undefined) return { ok: true, id: cached };
    const resolved = await resolvePartyRoleSourceId(auth.db, { id: rawId, role: 'Payee' });
    if (resolved.status !== 'ok') {
      return { ok: false, outcome: { status: resolved.status, message: resolved.message } };
    }
    resolvedPayeeMap.set(rawId, resolved.sourceId);
    return { ok: true, id: resolved.sourceId };
  };

  const resolvedHeaderPayee = await resolvePayee(voucher.payeeId);
  if (!resolvedHeaderPayee.ok) return resolvedHeaderPayee.outcome;
  const resolvedItems: Array<NormalizedExpenseVoucher['items'][number] & { readonly resolvedPayeeId: string }> = [];
  for (const it of voucher.items) {
    const rp = await resolvePayee(it.payeeId);
    if (!rp.ok) return rp.outcome;
    resolvedItems.push({ ...it, resolvedPayeeId: rp.id });
  }

  const cashLegs = voucher.legs.filter((l) => l.isCash);
  const bankLegs = voucher.legs.filter((l) => !l.isCash);
  const totalCashPaisa = cashLegs.reduce((s, l) => s + l.amountPaisa, 0);
  const uniqueBankIds = Array.from(new Set(bankLegs.map((l) => l.bankAccountId)));

  // Pre-verify every non-cash bank leg is active
  if (uniqueBankIds.length > 0) {
    const activeBanksRes = await auth.db
      .prepare(
        `SELECT account_id FROM owner_bank_accounts WHERE account_id IN (${uniqueBankIds.map(() => '?').join(',')}) AND status='Active'`,
      )
      .bind(...uniqueBankIds)
      .all<{ readonly account_id: string }>();
    const activeSet = new Set((activeBanksRes?.results || []).map((r) => r.account_id));
    for (const bid of uniqueBankIds) {
      if (!activeSet.has(bid)) {
        return {
          status: 'conflict',
          code: 'ACTIVE_BANK_ACCOUNT_REQUIRED',
          message: 'Selected bank account is inactive or missing.',
        };
      }
    }
  }

  const requireCashSession = totalCashPaisa > 0 ? await isCashSessionRequired(auth.db) : false;
  const hasCashBook = totalCashPaisa > 0 ? await hasTable(auth.db, 'owner_cash_book') : false;
  const has0044Od = hasCashBook ? await hasTableColumn(auth.db, 'owner_cash_book', 'allow_overdraft') : false;
  let useOverdraft = false;

  if (totalCashPaisa > 0 && hasCashBook && has0044Od) {
    const drawer = await readOpenCashDrawerPaisa(auth.db);
    if (drawer && drawer.drawerPaisa < totalCashPaisa) {
      if (!ownerOrAdmin) {
        return {
          status: 'denied',
          code: 'OWNER_CASH_INSUFFICIENT_DRAWER',
          message: 'Insufficient cash drawer funds — staff cannot overdraft cash.',
        };
      }
      if (rec.confirmCashOverdraft !== true && rec.allowCashOverdraft !== true) {
        return {
          status: 'conflict',
          code: 'CASH_OVERDRAFT_CONFIRM_REQUIRED',
          message: 'Cash drawer balance will go negative. Explicit Owner/Admin confirmation is required.',
        };
      }
      useOverdraft = true;
    }
  }

  const now = Date.now();
  const expenseId = nextOwnerRecordId('EXP-', now);
  const actorId = formatExpenseActorId(auth.isStaff, ownerSubject);
  const desc = voucher.categoryName + (voucher.payeeName ? ' - ' + voucher.payeeName : '');

  const conds: string[] = [auth.sql];
  const condBinds: unknown[] = [...auth.bindings];
  if (totalCashPaisa > 0 && requireCashSession) {
    conds.push(`EXISTS(SELECT 1 FROM owner_mvp_cash_sessions WHERE status='Open')`);
  }
  for (const bid of uniqueBankIds) {
    conds.push(`EXISTS(SELECT 1 FROM owner_bank_accounts WHERE account_id=? AND status='Active')`);
    condBinds.push(bid);
  }

  const expGuard = `EXISTS(SELECT 1 FROM owner_expenses WHERE expense_id=?)`;
  const stmts: D1PreparedStatementLike[] = [];

  if (has0045) {
    stmts.push(
      auth.db
        .prepare(`
        INSERT INTO owner_expenses(
          expense_id, expense_date, category_id, category_name, payee_id, payee_name,
          amount_paisa, paid_paisa, due_paisa, operation_id,
          payment_method, bank_account_id, reference_text, notes_text,
          status, actor_id, created_at_ms, updated_at_ms
        )
        SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Active', ?, ?, ?
        WHERE ${conds.join(' AND ')}
        RETURNING expense_id
      `)
        .bind(
          expenseId,
          voucher.date,
          voucher.categoryId,
          voucher.categoryName,
          resolvedHeaderPayee.id,
          voucher.payeeName,
          voucher.amountPaisa,
          voucher.paidPaisa,
          voucher.duePaisa,
          voucher.operationId || null,
          voucher.headerMethod,
          voucher.headerBankId,
          voucher.reference,
          voucher.notes,
          actorId,
          now,
          now,
          ...condBinds,
        ),
    );
  } else {
    stmts.push(
      auth.db
        .prepare(`
        INSERT INTO owner_expenses(
          expense_id, expense_date, category_id, category_name, payee_id, payee_name,
          amount_paisa, payment_method, bank_account_id, reference_text, notes_text,
          status, actor_id, created_at_ms, updated_at_ms
        )
        SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Active', ?, ?, ?
        WHERE ${conds.join(' AND ')}
        RETURNING expense_id
      `)
        .bind(
          expenseId,
          voucher.date,
          voucher.categoryId,
          voucher.categoryName,
          resolvedHeaderPayee.id,
          voucher.payeeName,
          voucher.amountPaisa,
          voucher.headerMethod,
          voucher.headerBankId,
          voucher.reference,
          voucher.notes,
          actorId,
          now,
          now,
          ...condBinds,
        ),
    );
  }

  // Persist 0045 owner_expense_items
  const itemIds: string[] = [];
  if (has0045) {
    for (let i = 0; i < resolvedItems.length; i += 1) {
      const it = resolvedItems[i];
      const itemId = nextOwnerRecordId('EXPI-', now + i);
      itemIds.push(itemId);
      stmts.push(
        auth.db
          .prepare(`
          INSERT INTO owner_expense_items(
            item_id, expense_id, line_number, category_id, category_name, payee_id, payee_name,
            amount_paisa, paid_paisa, due_paisa, notes_text, payments_json, status, created_at_ms, updated_at_ms
          )
          SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Active', ?, ?
          WHERE ${auth.sql} AND ${expGuard}
        `)
          .bind(
            itemId,
            expenseId,
            i + 1,
            it.categoryId,
            it.categoryName,
            it.resolvedPayeeId,
            it.payeeName,
            it.amountPaisa,
            it.paidPaisa,
            it.duePaisa,
            it.notes,
            JSON.stringify(it.perLineLegs.map((l) => ({ method: l.method, bankAccountId: l.bankAccountId, amount: l.amountPaisa / 100 }))),
            now,
            now,
            ...auth.bindings,
            expenseId,
          ),
      );
    }
  }

  // Cash Book posting (single consolidated cash debit for all Cash legs)
  let sharedCashEntryId = '';
  if (totalCashPaisa > 0 && hasCashBook) {
    sharedCashEntryId = nextOwnerRecordId('CSH-', now);
    if (has0044Od) {
      stmts.push(
        auth.db
          .prepare(`
          INSERT INTO owner_cash_book(
            entry_id, operation_id, cash_sequence, entry_date, source_module, source_id,
            debit_paisa, credit_paisa, description_text, notes_text, actor_id, created_at_ms, allow_overdraft
          )
          SELECT ?, NULL, s.sequence, ?, 'Expense', ?, ?, 0, ?, ?, ?, ?, ?
          FROM owner_mvp_cash_sessions s
          WHERE s.status='Open' AND ${auth.sql} AND ${expGuard}
          ORDER BY s.sequence DESC LIMIT 1
        `)
          .bind(
            sharedCashEntryId,
            voucher.date,
            expenseId,
            totalCashPaisa,
            desc,
            voucher.notes,
            actorId,
            now,
            useOverdraft ? 1 : 0,
            ...auth.bindings,
            expenseId,
          ),
      );
    } else {
      stmts.push(
        auth.db
          .prepare(`
          INSERT INTO owner_cash_book(
            entry_id, operation_id, cash_sequence, entry_date, source_module, source_id,
            debit_paisa, credit_paisa, description_text, notes_text, actor_id, created_at_ms
          )
          SELECT ?, NULL, s.sequence, ?, 'Expense', ?, ?, 0, ?, ?, ?, ?
          FROM owner_mvp_cash_sessions s
          WHERE s.status='Open' AND ${auth.sql} AND ${expGuard}
          ORDER BY s.sequence DESC LIMIT 1
        `)
          .bind(
            sharedCashEntryId,
            voucher.date,
            expenseId,
            totalCashPaisa,
            desc,
            voucher.notes,
            actorId,
            now,
            ...auth.bindings,
            expenseId,
          ),
      );
    }
    if (useOverdraft && (await hasTable(auth.db, 'owner_audit_events'))) {
      stmts.push(
        auth.db
          .prepare(`
          INSERT INTO owner_audit_events(
            event_id, source_module, action, reference_id, actor_id, summary_text, payload_json, created_at_ms
          )
          SELECT ?, 'expense', 'CASH_DRAWER_OVERDRAFT_OVERRIDE', ?, ?, ?, ?, ?
          WHERE ${auth.sql} AND ${expGuard}
        `)
          .bind(
            nextOwnerRecordId('AUD-OD-', now + 3),
            expenseId,
            actorId,
            `Owner/Admin cash overdraft override on expense ${expenseId} (${totalCashPaisa / 100})`,
            JSON.stringify({ expenseId, cashPaisa: totalCashPaisa }),
            now,
            ...auth.bindings,
            expenseId,
          ),
      );
    }
  }

  // Bank Book posting + 0045 owner_expense_payments rows
  let payIdx = 0;
  for (const leg of cashLegs) {
    if (has0045) {
      const paymentId = nextOwnerRecordId('EXPP-', now + payIdx);
      const linkedItemId = leg.itemIndex >= 0 ? (itemIds[leg.itemIndex] || '') : '';
      stmts.push(
        auth.db
          .prepare(`
          INSERT INTO owner_expense_payments(
            payment_id, settlement_id, expense_id, item_id, operation_id, phase, payment_date,
            method, bank_account_id, amount_paisa, cash_entry_id, bank_entry_id,
            notes_text, status, actor_id, created_at_ms, reversed_at_ms
          )
          SELECT ?, '', ?, ?, NULL, 'Initial', ?, 'Cash', '', ?, ?, '', ?, 'Active', ?, ?, 0
          WHERE ${auth.sql} AND ${expGuard}
        `)
          .bind(
            paymentId,
            expenseId,
            linkedItemId,
            voucher.date,
            leg.amountPaisa,
            sharedCashEntryId,
            voucher.notes,
            actorId,
            now,
            ...auth.bindings,
            expenseId,
          ),
      );
      payIdx += 1;
    }
  }

  for (let i = 0; i < bankLegs.length; i += 1) {
    const leg = bankLegs[i];
    const bankEntryId = nextOwnerRecordId('BKE-', now + i);
    stmts.push(
      auth.db
        .prepare(`
        INSERT INTO owner_bank_book(
          entry_id, bank_account_id, entry_date, entry_type, debit_paisa, credit_paisa,
          reference_text, description_text, notes_text, actor_id, created_at_ms
        )
        SELECT ?, ?, ?, 'Expense', ?, 0, ?, ?, ?, ?, ?
        WHERE ${auth.sql} AND ${expGuard}
      `)
        .bind(
          bankEntryId,
          leg.bankAccountId,
          voucher.date,
          leg.amountPaisa,
          expenseId,
          desc,
          voucher.notes,
          actorId,
          now,
          ...auth.bindings,
          expenseId,
        ),
      auth.db
        .prepare(`
        UPDATE owner_bank_accounts
        SET current_balance_paisa = current_balance_paisa - ?
        WHERE account_id=? AND status='Active' AND ${auth.sql}
          AND EXISTS(SELECT 1 FROM owner_bank_book WHERE entry_id=?)
      `)
        .bind(leg.amountPaisa, leg.bankAccountId, ...auth.bindings, bankEntryId),
    );
    if (has0045) {
      const paymentId = nextOwnerRecordId('EXPP-', now + payIdx);
      const linkedItemId = leg.itemIndex >= 0 ? (itemIds[leg.itemIndex] || '') : '';
      stmts.push(
        auth.db
          .prepare(`
          INSERT INTO owner_expense_payments(
            payment_id, settlement_id, expense_id, item_id, operation_id, phase, payment_date,
            method, bank_account_id, amount_paisa, cash_entry_id, bank_entry_id,
            notes_text, status, actor_id, created_at_ms, reversed_at_ms
          )
          SELECT ?, '', ?, ?, NULL, 'Initial', ?, ?, ?, ?, '', ?, ?, 'Active', ?, ?, 0
          WHERE ${auth.sql} AND ${expGuard}
        `)
          .bind(
            paymentId,
            expenseId,
            linkedItemId,
            voucher.date,
            leg.method,
            leg.bankAccountId,
            leg.amountPaisa,
            bankEntryId,
            voucher.notes,
            actorId,
            now,
            ...auth.bindings,
            expenseId,
          ),
      );
      payIdx += 1;
    }
  }

  stmts.push(
    auth.db
      .prepare(`
      SELECT ${auth.sql} AS allowed,
        EXISTS(SELECT 1 FROM owner_mvp_cash_sessions WHERE status='Open') AS session_ok
    `)
      .bind(...auth.bindings),
  );

  let results: readonly D1QueryResultLike[];
  try {
    results = await auth.db.batch<D1QueryResultLike>(stmts);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err ?? '');
    if (/UNIQUE constraint failed.*operation_id/i.test(msg) && has0045 && voucher.operationId) {
      const winner = await auth.db
        .prepare(`SELECT expense_id, amount_paisa, paid_paisa, due_paisa FROM owner_expenses WHERE operation_id=? LIMIT 1`)
        .bind(voucher.operationId)
        .first<ExpenseDbRow>();
      if (winner?.expense_id) {
        const wPaid = winner.paid_paisa !== null && winner.paid_paisa !== undefined ? Number(winner.paid_paisa) : Number(winner.amount_paisa);
        return {
          status: 'replayed',
          expenseId: winner.expense_id,
          paid: wPaid / 100,
          due: Number(winner.due_paisa || 0) / 100,
        };
      }
    }
    if (/OWNER_CASH_INSUFFICIENT_DRAWER/.test(msg)) {
      if (has0044Od) {
        return ownerOrAdmin
          ? {
              status: 'conflict',
              code: 'CASH_OVERDRAFT_CONFIRM_REQUIRED',
              message: 'Cash drawer balance will go negative. Explicit Owner/Admin confirmation is required.',
            }
          : {
              status: 'denied',
              code: 'OWNER_CASH_INSUFFICIENT_DRAWER',
              message: 'Insufficient cash drawer funds — staff cannot overdraft cash.',
            };
      }
      return {
        status: 'insufficient-drawer',
        message: 'Insufficient cash in active Cash Session drawer.',
      };
    }
    if (/OWNER_CASH_SESSION_REQUIRED/.test(msg)) {
      return { status: 'session-required', message: 'Start Day before recording a Cash expense.' };
    }
    throw err;
  }
  if (results.some((r) => r?.success !== true)) throw new Error('Expense save unavailable');
  const gateRow = results[results.length - 1]?.results?.[0] as AllowedGateRow | undefined;
  if (gateRow?.allowed !== 1) return { status: 'denied' };
  if (!results[0]?.results?.length) {
    if (totalCashPaisa > 0 && requireCashSession && gateRow.session_ok === 0) {
      return { status: 'session-required', message: 'Start Day before recording a Cash expense.' };
    }
    return {
      status: 'conflict',
      code: 'ACTIVE_BANK_ACCOUNT_REQUIRED',
      message: 'Selected bank account is inactive or missing.',
    };
  }
  return {
    status: 'created',
    expenseId,
    paid: voucher.paidPaisa / 100,
    due: voucher.duePaisa / 100,
  };
}

export async function readOwnerExpenseLedger(
  db: D1DatabaseLike,
  filters: Record<string, unknown> = {},
): Promise<{
  readonly expenses: OwnerExpenseLedgerRow[];
  readonly rows: OwnerExpenseLedgerRow[];
  readonly totalAmount: number;
  readonly filteredTotal: number;
  readonly totalExpense: number;
  readonly hasMore: boolean;
  readonly categories: OwnerExpenseCategoryItem[];
  readonly payees: OwnerExpensePayeeItem[];
  readonly paymentMethods: string[];
  readonly currencySymbol: '৳';
}> {
  const settings = await readOwnerExpenseSettingsBootstrap(db);
  if (!(await hasTable(db, 'owner_expenses'))) {
    return {
      expenses: [],
      rows: [],
      totalAmount: 0,
      filteredTotal: 0,
      totalExpense: 0,
      hasMore: false,
      categories: settings.categories,
      payees: settings.payees,
      paymentMethods: [...PAYMENT_METHOD_OPTIONS],
      currencySymbol: '৳',
    };
  }
  const from =
    typeof filters?.dateFrom === 'string' && DATE_RE.test(filters.dateFrom)
      ? filters.dateFrom
      : null;
  const to =
    typeof filters?.dateTo === 'string' && DATE_RE.test(filters.dateTo) ? filters.dateTo : null;
  const categoryId =
    typeof filters?.categoryId === 'string' && filters.categoryId.trim()
      ? filters.categoryId.trim().slice(0, 40)
      : null;
  const payeeId =
    typeof filters?.payeeId === 'string' && filters.payeeId.trim()
      ? filters.payeeId.trim().slice(0, 40)
      : null;
  const rawMethod =
    typeof filters?.paymentMethod === 'string' && filters.paymentMethod.trim()
      ? filters.paymentMethod.trim()
      : null;
  const paymentMethod =
    rawMethod === 'Cash'
      ? 'Cash'
      : rawMethod === 'Bank' || rawMethod === 'Mobile Banking'
        ? 'Bank'
        : null;
  const statusFilter =
    filters?.status === 'Cancelled' ? 'Cancelled' : filters?.status === 'All' ? null : 'Active';
  const rawQuery =
    typeof filters?.query === 'string'
      ? filters.query.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 80)
      : '';
  const queryLike = rawQuery ? escapeLike(rawQuery) : null;

  const whereParts: string[] = [];
  const binds: unknown[] = [];
  if (statusFilter) {
    whereParts.push('status = ?');
    binds.push(statusFilter);
  }
  if (from) {
    whereParts.push('expense_date >= ?');
    binds.push(from);
  }
  if (to) {
    whereParts.push('expense_date <= ?');
    binds.push(to);
  }
  if (categoryId) {
    whereParts.push('category_id = ?');
    binds.push(categoryId);
  }
  if (payeeId) {
    whereParts.push('payee_id = ?');
    binds.push(payeeId);
  }
  if (paymentMethod) {
    whereParts.push('payment_method = ?');
    binds.push(paymentMethod);
  }
  if (queryLike) {
    whereParts.push(`(
      lower(expense_id) LIKE ? ESCAPE '\\' OR
      lower(category_name) LIKE ? ESCAPE '\\' OR
      lower(payee_name) LIKE ? ESCAPE '\\' OR
      lower(reference_text) LIKE ? ESCAPE '\\' OR
      lower(notes_text) LIKE ? ESCAPE '\\' OR
      lower(payment_method) LIKE ? ESCAPE '\\'
    )`);
    binds.push(queryLike, queryLike, queryLike, queryLike, queryLike, queryLike);
  }
  const whereSql = whereParts.length ? `WHERE ${whereParts.join(' AND ')}` : '';
  const activeWhereSql = whereParts.length
    ? `WHERE status = 'Active' AND ${whereParts.join(' AND ')}`
    : `WHERE status = 'Active'`;

  const listSql = `
    SELECT sequence, expense_id, expense_date, category_id, category_name, payee_id, payee_name,
           amount_paisa, payment_method, bank_account_id, reference_text, notes_text, status
    FROM owner_expenses
    ${whereSql}
    ORDER BY expense_date DESC, sequence DESC LIMIT 1001
  `;
  const filteredSumSql = `
    SELECT COALESCE(SUM(amount_paisa), 0) AS total_paisa
    FROM owner_expenses
    ${activeWhereSql}
  `;

  const [res, filteredSumRow, allSumRow] = await Promise.all([
    binds.length
      ? db.prepare(listSql).bind(...binds).all<ExpenseDbRow>()
      : db.prepare(listSql).all<ExpenseDbRow>(),
    binds.length
      ? db.prepare(filteredSumSql).bind(...binds).first<{ readonly total_paisa?: number | null }>()
      : db.prepare(filteredSumSql).first<{ readonly total_paisa?: number | null }>(),
    db
      .prepare(`
      SELECT COALESCE(SUM(amount_paisa), 0) AS total_paisa
      FROM owner_expenses
      WHERE status = 'Active'
    `)
      .first<{ readonly total_paisa?: number | null }>(),
  ]);
  if (res?.success !== true || !Array.isArray(res.results)) {
    throw new Error('Expense ledger unavailable');
  }

  const rawRows = res.results;
  const hasMore = rawRows.length > 1000;
  const windowedDesc = rawRows.slice(0, 1000);
  const chronological = windowedDesc.slice().reverse();

  let runningPaisa = 0;
  if (chronological.length > 0 && Number.isSafeInteger(chronological[0].sequence)) {
    const oldest = chronological[0];
    const preWhere = [`status = 'Active'`, `(expense_date < ? OR (expense_date = ? AND sequence < ?))`];
    const preBinds: unknown[] = [oldest.expense_date, oldest.expense_date, oldest.sequence];
    if (payeeId) {
      preWhere.push('payee_id = ?');
      preBinds.push(payeeId);
    }
    const pre = await db
      .prepare(`
      SELECT COALESCE(SUM(amount_paisa), 0) AS pre_paisa
      FROM owner_expenses
      WHERE ${preWhere.join(' AND ')}
    `)
      .bind(...preBinds)
      .first<{ readonly pre_paisa?: number | null }>();
    if (typeof pre?.pre_paisa === 'number' && Number.isSafeInteger(pre.pre_paisa)) {
      runningPaisa = pre.pre_paisa;
    }
  }

  const shapedChrono: OwnerExpenseLedgerRow[] = chronological.map((r) => {
    const activePaisa = r.status === 'Cancelled' ? 0 : r.amount_paisa;
    runningPaisa += activePaisa;
    const ref = r.reference_text || '';
    const notes = r.notes_text || '';
    return {
      expenseId: r.expense_id,
      date: r.expense_date,
      categoryId: r.category_id,
      categoryName: r.category_name,
      category: r.category_name,
      payeeId: r.payee_id,
      payeeName: r.payee_name,
      amount: r.amount_paisa / 100,
      paymentMethod: r.payment_method,
      bankAccountId: r.bank_account_id,
      reference: ref,
      referenceNo: ref,
      description: notes || ref,
      notes,
      status: r.status,
      runningTotal: runningPaisa / 100,
      createdBy: '',
      isBackdated: false,
      backdatedDays: 0,
      backdatedReason: '',
    };
  });
  const rows = shapedChrono.reverse();

  const fallbackWindowPaisa = windowedDesc.reduce(
    (sum, r) => sum + (r.status === 'Cancelled' ? 0 : r.amount_paisa),
    0,
  );
  const filteredPaisa =
    typeof filteredSumRow?.total_paisa === 'number' && Number.isSafeInteger(filteredSumRow.total_paisa)
      ? filteredSumRow.total_paisa
      : fallbackWindowPaisa;
  const totalExpensePaisa =
    typeof allSumRow?.total_paisa === 'number' && Number.isSafeInteger(allSumRow.total_paisa)
      ? allSumRow.total_paisa
      : filteredPaisa;

  return {
    expenses: rows,
    rows,
    totalAmount: filteredPaisa / 100,
    filteredTotal: filteredPaisa / 100,
    totalExpense: totalExpensePaisa / 100,
    hasMore,
    categories: settings.categories,
    payees: settings.payees,
    paymentMethods: [...PAYMENT_METHOD_OPTIONS],
    currencySymbol: '৳',
  };
}

export async function readOwnerExpenseDetail(
  db: D1DatabaseLike | null | undefined,
  expenseId: unknown,
): Promise<{
  readonly expenseId: string;
  readonly date: string;
  readonly categoryId: string;
  readonly categoryName: string;
  readonly payeeId: string;
  readonly payeeName: string;
  readonly amount: number;
  readonly paid: number;
  readonly due: number;
  readonly paymentMethod: string;
  readonly bankAccountId: string;
  readonly reference: string | null | undefined;
  readonly notes: string | null | undefined;
  readonly status: string;
  readonly items: readonly {
    readonly itemId: string;
    readonly lineNumber: number;
    readonly categoryId: string;
    readonly categoryName: string;
    readonly payeeId: string;
    readonly payeeName: string;
    readonly amount: number;
    readonly paid: number;
    readonly due: number;
    readonly notes: string;
  }[];
  readonly payments: readonly {
    readonly paymentId: string;
    readonly settlementId: string;
    readonly itemId: string;
    readonly phase: string;
    readonly date: string;
    readonly method: string;
    readonly bankAccountId: string;
    readonly amount: number;
    readonly notes: string;
  }[];
} | null> {
  if (typeof expenseId !== 'string' || !ID_RE.test(expenseId)) {
    throw new TypeError('Invalid expense ID');
  }
  if (!db || typeof db.prepare !== 'function') return null;
  if (!(await hasTable(db, 'owner_expenses'))) return null;
  const has0045 = await hasExpense0045Schema(db);
  const r = await db
    .prepare(
      has0045
        ? `
    SELECT expense_id, expense_date, category_id, category_name, payee_id, payee_name,
           amount_paisa, paid_paisa, due_paisa, payment_method, bank_account_id,
           reference_text, notes_text, status
    FROM owner_expenses WHERE expense_id=? LIMIT 1
  `
        : `
    SELECT expense_id, expense_date, category_id, category_name, payee_id, payee_name,
           amount_paisa, payment_method, bank_account_id, reference_text, notes_text, status
    FROM owner_expenses WHERE expense_id=? LIMIT 1
  `,
    )
    .bind(expenseId)
    .first<ExpenseDbRow>();
  if (!r) return null;
  const paidPaisa =
    has0045 && r.paid_paisa !== null && r.paid_paisa !== undefined
      ? Number(r.paid_paisa)
      : Number(r.amount_paisa);
  const duePaisa = has0045 ? Number(r.due_paisa || 0) : 0;

  let items: {
    readonly itemId: string;
    readonly lineNumber: number;
    readonly categoryId: string;
    readonly categoryName: string;
    readonly payeeId: string;
    readonly payeeName: string;
    readonly amount: number;
    readonly paid: number;
    readonly due: number;
    readonly notes: string;
  }[] = [];
  let payments: {
    readonly paymentId: string;
    readonly settlementId: string;
    readonly itemId: string;
    readonly phase: string;
    readonly date: string;
    readonly method: string;
    readonly bankAccountId: string;
    readonly amount: number;
    readonly notes: string;
  }[] = [];

  if (has0045) {
    const [itRes, payRes] = await Promise.all([
      db
        .prepare(`
        SELECT item_id, line_number, category_id, category_name, payee_id, payee_name,
               amount_paisa, paid_paisa, due_paisa, notes_text
        FROM owner_expense_items
        WHERE expense_id=? AND status='Active'
        ORDER BY line_number ASC
      `)
        .bind(expenseId)
        .all<{
          readonly item_id: string;
          readonly line_number: number;
          readonly category_id: string;
          readonly category_name: string;
          readonly payee_id: string;
          readonly payee_name: string;
          readonly amount_paisa: number;
          readonly paid_paisa: number;
          readonly due_paisa: number;
          readonly notes_text?: string | null;
        }>(),
      db
        .prepare(`
        SELECT payment_id, settlement_id, item_id, phase, payment_date, method, bank_account_id,
               amount_paisa, notes_text
        FROM owner_expense_payments
        WHERE expense_id=? AND status='Active'
        ORDER BY sequence ASC
      `)
        .bind(expenseId)
        .all<{
          readonly payment_id: string;
          readonly settlement_id?: string | null;
          readonly item_id?: string | null;
          readonly phase: string;
          readonly payment_date: string;
          readonly method: string;
          readonly bank_account_id?: string | null;
          readonly amount_paisa: number;
          readonly notes_text?: string | null;
        }>(),
    ]);
    items = (itRes?.results || []).map((it) => ({
      itemId: it.item_id,
      lineNumber: Number(it.line_number || 1),
      categoryId: it.category_id || '',
      categoryName: it.category_name,
      payeeId: it.payee_id || '',
      payeeName: it.payee_name || '',
      amount: Number(it.amount_paisa) / 100,
      paid: Number(it.paid_paisa) / 100,
      due: Number(it.due_paisa) / 100,
      notes: it.notes_text || '',
    }));
    payments = (payRes?.results || []).map((p) => ({
      paymentId: p.payment_id,
      settlementId: p.settlement_id || '',
      itemId: p.item_id || '',
      phase: p.phase,
      date: p.payment_date,
      method: p.method,
      bankAccountId: p.bank_account_id || '',
      amount: Number(p.amount_paisa) / 100,
      notes: p.notes_text || '',
    }));
  }

  return {
    expenseId: r.expense_id,
    date: r.expense_date,
    categoryId: r.category_id,
    categoryName: r.category_name,
    payeeId: r.payee_id,
    payeeName: r.payee_name,
    amount: r.amount_paisa / 100,
    paid: paidPaisa / 100,
    due: duePaisa / 100,
    paymentMethod: r.payment_method,
    bankAccountId: r.bank_account_id,
    reference: r.reference_text,
    notes: r.notes_text,
    status: r.status,
    items,
    payments,
  };
}

export async function updateOwnerExpense(
  scope: OwnerOrStaffWriteScopeLike | null | undefined,
  {
    token,
    ownerSubject,
    isStaff,
    staffSession = null,
    expenseId,
    payload,
  }: {
    readonly token?: unknown;
    readonly ownerSubject?: unknown;
    readonly isStaff?: boolean;
    readonly staffSession?: unknown;
    readonly expenseId?: unknown;
    readonly payload?: unknown;
  } = {},
): Promise<OwnerExpenseFinanceWriteOutcome> {
  const rec = asRecord(payload);
  const action = typeof rec.action === 'string' ? rec.action.trim() : '';

  // --- Action A0: Payee Bulk Pay Due (POST /api/owner/expenses/payee-pay-due, Wave 3 SB-W3-03) ---
  if (action === 'payee-pay-due') {
    const rawPayeeId = cleanText(rec.payeeId ?? '', 40);
    const rawPartyId = cleanText(rec.partyId ?? '', 40);
    const payDate = typeof rec.date === 'string' && DATE_RE.test(rec.date) ? rec.date : dhakaTodayIso();
    const notes = cleanText(rec.notes ?? rec.note ?? '', 250);
    const rawOpId =
      rec.operationId !== undefined && rec.operationId !== null && rec.operationId !== ''
        ? cleanText(rec.operationId, 64)
        : '';
    if (
      rawPayeeId === null ||
      rawPartyId === null ||
      (!rawPayeeId && !rawPartyId) ||
      notes === null ||
      rawOpId === null ||
      (rawOpId && !EXP_OP_RE.test(rawOpId))
    ) {
      return { status: 'invalid', message: 'Valid payeeId/partyId, notes, and operationId are required.' };
    }
    const rawPayments = Array.isArray(rec.payments)
      ? rec.payments
      : rec.amount !== undefined
        ? [{ method: rec.method ?? rec.paymentMethod ?? 'Cash', bankAccountId: rec.bankAccountId ?? '', amount: rec.amount }]
        : null;
    if (!rawPayments || rawPayments.length === 0) {
      return { status: 'invalid', message: 'At least one positive payment leg is required.' };
    }
    const legRes = parseExpensePaymentLegList(rawPayments, -1);
    if (!legRes.ok) {
      return {
        status: legRes.status,
        ...(legRes.code ? { code: legRes.code } : {}),
        message: legRes.message,
      };
    }
    const legs = legRes.legs;
    const payTotalPaisa = legs.reduce((s, l) => s + l.amountPaisa, 0);
    if (payTotalPaisa <= 0 || payTotalPaisa > 1_000_000_000_000) {
      return { status: 'invalid', message: 'Bulk settlement amount must be positive.' };
    }

    const auth = await authContext(scope, token, isStaff);
    if (!auth) return { status: 'denied' };
    const [preGate] = await auth.db.batch<D1QueryResultLike>([
      auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings),
    ]);
    if ((preGate?.results?.[0] as AllowedGateRow | undefined)?.allowed !== 1) return { status: 'denied' };

    const has0045 = await hasExpense0045Schema(auth.db);
    if (!has0045) {
      return { status: 'conflict', code: 'MIGRATION_0045_REQUIRED', message: 'Bulk payee due settlement requires Shop D1 migration 0045.' };
    }

    let payeeId = rawPayeeId;
    const partyCandidate = isUnifiedPartyId(rawPayeeId) ? rawPayeeId : isUnifiedPartyId(rawPartyId) ? rawPartyId : '';
    if (partyCandidate) {
      const resolved = await resolvePartyRoleSourceId(auth.db, { id: partyCandidate, role: 'Payee' });
      if (resolved.status !== 'ok') {
        return { status: resolved.status, message: resolved.message };
      }
      payeeId = resolved.sourceId;
    }
    if (!payeeId || !ID_RE.test(payeeId)) {
      return { status: 'invalid', message: 'Valid Payee ID is required.' };
    }

    // Idempotent replay by operationId
    if (rawOpId) {
      const priorPay = await auth.db
        .prepare(`SELECT settlement_id FROM owner_expense_payments WHERE operation_id=? LIMIT 1`)
        .bind(rawOpId)
        .first<{ readonly settlement_id?: string }>();
      if (priorPay?.settlement_id) {
        const priorRows =
          (
            await auth.db
              .prepare(`SELECT payment_id, expense_id, amount_paisa FROM owner_expense_payments WHERE settlement_id=? ORDER BY sequence ASC`)
              .bind(priorPay.settlement_id)
              .all<{ readonly payment_id: string; readonly expense_id: string; readonly amount_paisa: number }>()
          )?.results || [];
        const byExp = new Map<string, string[]>();
        let sumPaisa = 0;
        for (const pr of priorRows) {
          sumPaisa += Number(pr.amount_paisa || 0);
          const list = byExp.get(pr.expense_id) || [];
          list.push(pr.payment_id);
          byExp.set(pr.expense_id, list);
        }
        const expIds = Array.from(byExp.keys());
        const expMap = new Map<string, { readonly paid: number; readonly due: number }>();
        if (expIds.length > 0) {
          const expRows =
            (
              await auth.db
                .prepare(`SELECT expense_id, paid_paisa, due_paisa, amount_paisa FROM owner_expenses WHERE expense_id IN (${expIds.map(() => '?').join(',')})`)
                .bind(...expIds)
                .all<ExpenseDbRow>()
            )?.results || [];
          for (const er of expRows) {
            expMap.set(er.expense_id, {
              paid: Number(er.paid_paisa ?? er.amount_paisa ?? 0) / 100,
              due: Number(er.due_paisa ?? 0) / 100,
            });
          }
        }
        return {
          status: 'replayed',
          settlementId: priorPay.settlement_id,
          payeeId,
          totalPaid: sumPaisa / 100,
          allocations: expIds.map((eid) => ({
            expenseId: eid,
            paymentIds: byExp.get(eid) || [],
            paid: expMap.get(eid)?.paid ?? 0,
            due: expMap.get(eid)?.due ?? 0,
          })),
        };
      }
    }

    const ownerOrAdmin = await isExpenseActorOwnerOrAdmin(auth, ownerSubject);
    const lockCheck = await checkPostingLockDate(
      auth.db,
      { isStaff: auth.isStaff, ownerSubject, staffSession },
      payDate,
      rec,
    );
    if (!lockCheck.allowed) {
      return {
        status: lockCheck.status === 403 ? 'denied' : 'conflict',
        code: lockCheck.code,
        message: lockCheck.message,
      };
    }
    const bdCheck = await checkExpenseStaffBackdate(auth.db, ownerOrAdmin, payDate, dhakaTodayIso());
    if (!bdCheck.ok) return bdCheck.outcome;

    // Load all active open vouchers (due_paisa > 0) linked to this Payee in FIFO order
    const openVouchers =
      (
        await auth.db
          .prepare(`
          SELECT e.expense_id, e.expense_date, e.amount_paisa, e.paid_paisa, e.due_paisa, e.updated_at_ms
          FROM owner_expenses e
          WHERE e.status='Active' AND e.due_paisa > 0
            AND (
              e.payee_id=?
              OR EXISTS(SELECT 1 FROM owner_expense_items i WHERE i.expense_id=e.expense_id AND i.payee_id=? AND i.status='Active')
            )
          ORDER BY e.expense_date ASC, e.sequence ASC
          LIMIT 500
        `)
          .bind(payeeId, payeeId)
          .all<ExpenseDbRow>()
      )?.results || [];

    if (openVouchers.length === 0) {
      return {
        status: 'conflict',
        code: 'EXCEEDS_EXPENSE_DUE',
        message: 'No open due expenses found for this payee.',
      };
    }

    const allocPlan: Array<{ readonly expense: ExpenseDbRow; readonly allocatedPaisa: number }> = [];
    if (Array.isArray(rec.allocations) && rec.allocations.length > 0) {
      const byId = new Map<string, ExpenseDbRow>(openVouchers.map((v) => [v.expense_id, v]));
      const seenExp = new Set<string>();
      let allocSum = 0;
      for (const rawAlloc of rec.allocations) {
        if (!rawAlloc || typeof rawAlloc !== 'object' || Array.isArray(rawAlloc)) {
          return { status: 'invalid', message: 'Invalid manual allocation entry.' };
        }
        const aRec = rawAlloc as Record<string, unknown>;
        const eid = cleanText(aRec.expenseId ?? '', 40);
        const amtPaisa = parsePositivePaisa(aRec.amount);
        if (!eid || !ID_RE.test(eid) || amtPaisa === null || seenExp.has(eid)) {
          return { status: 'invalid', message: 'Each manual allocation requires a unique expenseId and positive amount.' };
        }
        const v = byId.get(eid);
        if (!v) {
          return { status: 'conflict', code: 'EXCEEDS_EXPENSE_DUE', message: `Expense ${eid} has no open due for this payee.` };
        }
        const vDue = Number(v.due_paisa || 0);
        if (amtPaisa > vDue) {
          return {
            status: 'conflict',
            code: 'EXCEEDS_EXPENSE_DUE',
            message: `Allocation for ${eid} exceeds remaining due (${(vDue / 100).toFixed(2)}).`,
          };
        }
        seenExp.add(eid);
        allocSum += amtPaisa;
        allocPlan.push({ expense: v, allocatedPaisa: amtPaisa });
      }
      if (allocSum !== payTotalPaisa) {
        return {
          status: 'invalid',
          message: 'Sum of manual voucher allocations must equal total payment amount.',
        };
      }
    } else {
      const totalOpenDue = openVouchers.reduce((s, v) => s + Number(v.due_paisa || 0), 0);
      if (payTotalPaisa > totalOpenDue) {
        return {
          status: 'conflict',
          code: 'EXCEEDS_EXPENSE_DUE',
          message: `Payment (${(payTotalPaisa / 100).toFixed(2)}) exceeds total open payee due (${(totalOpenDue / 100).toFixed(2)}).`,
        };
      }
      let rem = payTotalPaisa;
      for (const v of openVouchers) {
        if (rem <= 0) break;
        const take = Math.min(rem, Number(v.due_paisa || 0));
        if (take > 0) {
          allocPlan.push({ expense: v, allocatedPaisa: take });
          rem -= take;
        }
      }
    }

    // Deterministically slice payment legs across allocated vouchers (leg #0 gets raw operation_id per Rule #24A)
    const allocQueue = allocPlan.map((a) => ({ expenseId: a.expense.expense_id, remaining: a.allocatedPaisa }));
    const payQueue = legs.map((l) => ({ ...l, remaining: l.amountPaisa }));
    const slicedLegs: Array<{
      readonly legIndex: number;
      readonly expenseId: string;
      readonly method: string;
      readonly isCash: boolean;
      readonly bankAccountId: string;
      readonly amountPaisa: number;
      readonly operationId: string | null;
    }> = [];
    let ai = 0;
    let pi = 0;
    while (ai < allocQueue.length && pi < payQueue.length) {
      const a = allocQueue[ai];
      const p = payQueue[pi];
      const take = Math.min(a.remaining, p.remaining);
      if (take > 0) {
        slicedLegs.push({
          legIndex: slicedLegs.length,
          expenseId: a.expenseId,
          method: p.method,
          isCash: p.isCash,
          bankAccountId: p.bankAccountId,
          amountPaisa: take,
          operationId: slicedLegs.length === 0 ? (rawOpId || null) : null,
        });
        a.remaining -= take;
        p.remaining -= take;
      }
      if (a.remaining <= 0) ai += 1;
      if (p.remaining <= 0) pi += 1;
    }

    const totalCashPaisa = legs.filter((l) => l.isCash).reduce((s, l) => s + l.amountPaisa, 0);
    const bankSums = new Map<string, number>();
    for (const l of legs) {
      if (!l.isCash) {
        bankSums.set(l.bankAccountId, (bankSums.get(l.bankAccountId) || 0) + l.amountPaisa);
      }
    }
    const uniqueBankIds = Array.from(bankSums.keys());
    if (uniqueBankIds.length > 0) {
      const activeRes = await auth.db
        .prepare(`SELECT account_id FROM owner_bank_accounts WHERE account_id IN (${uniqueBankIds.map(() => '?').join(',')}) AND status='Active'`)
        .bind(...uniqueBankIds)
        .all<{ readonly account_id: string }>();
      const activeSet = new Set((activeRes?.results || []).map((r) => r.account_id));
      for (const bid of uniqueBankIds) {
        if (!activeSet.has(bid)) {
          return { status: 'conflict', code: 'ACTIVE_BANK_ACCOUNT_REQUIRED', message: 'Selected bank account is inactive or missing.' };
        }
      }
    }

    const requireCashSession = totalCashPaisa > 0 ? await isCashSessionRequired(auth.db) : false;
    const hasCashBook = totalCashPaisa > 0 ? await hasTable(auth.db, 'owner_cash_book') : false;
    const has0044Od = hasCashBook ? await hasTableColumn(auth.db, 'owner_cash_book', 'allow_overdraft') : false;
    let useOverdraft = false;
    if (totalCashPaisa > 0 && hasCashBook && has0044Od) {
      const drawer = await readOpenCashDrawerPaisa(auth.db);
      if (drawer && drawer.drawerPaisa < totalCashPaisa) {
        if (!ownerOrAdmin) {
          return { status: 'denied', code: 'OWNER_CASH_INSUFFICIENT_DRAWER', message: 'Insufficient cash drawer funds — staff cannot overdraft cash.' };
        }
        if (rec.confirmCashOverdraft !== true && rec.allowCashOverdraft !== true) {
          return { status: 'conflict', code: 'CASH_OVERDRAFT_CONFIRM_REQUIRED', message: 'Cash drawer balance will go negative. Explicit Owner/Admin confirmation is required.' };
        }
        useOverdraft = true;
      }
    }

    const maxUpdated = allocPlan.reduce((m, a) => Math.max(m, Number(a.expense.updated_at_ms || 0)), 0);
    const now = Math.max(Date.now(), maxUpdated + 1);
    const settlementId = nextOwnerRecordId('EXPS-', now);
    const actorId = formatExpenseActorId(auth.isStaff, ownerSubject);
    const hasAudit = await hasTable(auth.db, 'owner_audit_events');
    const sessionCond =
      totalCashPaisa > 0 && requireCashSession
        ? `AND EXISTS(SELECT 1 FROM owner_mvp_cash_sessions WHERE status='Open')`
        : '';
    const bankActiveCond =
      uniqueBankIds.length > 0
        ? `AND (SELECT COUNT(*) FROM owner_bank_accounts WHERE account_id IN (${uniqueBankIds.map(() => '?').join(',')}) AND status='Active') = ${uniqueBankIds.length}`
        : '';
    const precondOrClauses = allocPlan
      .map(() => `(expense_id=? AND status='Active' AND due_paisa >= ? AND updated_at_ms=?)`)
      .join(' OR ');
    const precondBinds: unknown[] = [];
    for (const a of allocPlan) {
      precondBinds.push(a.expense.expense_id, a.allocatedPaisa, Number(a.expense.updated_at_ms || 0));
    }

    const stmts: D1PreparedStatementLike[] = [];
    const firstExpId = allocPlan[0].expense.expense_id;
    for (let i = 0; i < allocPlan.length; i += 1) {
      const a = allocPlan[i];
      if (i === 0) {
        stmts.push(
          auth.db
            .prepare(`
            UPDATE owner_expenses
            SET paid_paisa = COALESCE(paid_paisa, amount_paisa) + ?,
                due_paisa = due_paisa - ?,
                updated_at_ms = ?
            WHERE expense_id=? AND status='Active' AND due_paisa >= ? AND updated_at_ms=?
              AND (SELECT COUNT(*) FROM owner_expenses WHERE ${precondOrClauses}) = ${allocPlan.length}
              AND ${auth.sql} ${sessionCond} ${bankActiveCond}
            RETURNING expense_id
          `)
            .bind(
              a.allocatedPaisa,
              a.allocatedPaisa,
              now,
              a.expense.expense_id,
              a.allocatedPaisa,
              Number(a.expense.updated_at_ms || 0),
              ...precondBinds,
              ...auth.bindings,
              ...uniqueBankIds,
            ),
        );
      } else {
        stmts.push(
          auth.db
            .prepare(`
            UPDATE owner_expenses
            SET paid_paisa = COALESCE(paid_paisa, amount_paisa) + ?,
                due_paisa = due_paisa - ?,
                updated_at_ms = ?
            WHERE expense_id=? AND status='Active' AND due_paisa >= ? AND updated_at_ms=?
              AND EXISTS(SELECT 1 FROM owner_expenses WHERE expense_id=? AND updated_at_ms=?)
              AND ${auth.sql}
          `)
            .bind(
              a.allocatedPaisa,
              a.allocatedPaisa,
              now,
              a.expense.expense_id,
              a.allocatedPaisa,
              Number(a.expense.updated_at_ms || 0),
              firstExpId,
              now,
              ...auth.bindings,
            ),
        );
      }
    }

    const allExpIds = allocPlan.map((a) => a.expense.expense_id);
    const allExpGuard = `(SELECT COUNT(*) FROM owner_expenses WHERE expense_id IN (${allExpIds.map(() => '?').join(',')}) AND status='Active' AND updated_at_ms=?) = ${allExpIds.length}`;
    const allExpGuardBinds: unknown[] = [...allExpIds, now];

    // Update owner_expense_items FIFO per allocated voucher
    for (const a of allocPlan) {
      const dueItems =
        (
          await auth.db
            .prepare(`SELECT item_id, due_paisa FROM owner_expense_items WHERE expense_id=? AND status='Active' AND due_paisa > 0 ORDER BY line_number ASC`)
            .bind(a.expense.expense_id)
            .all<{ readonly item_id: string; readonly due_paisa: number }>()
        )?.results || [];
      let remItem = a.allocatedPaisa;
      for (const it of dueItems) {
        if (remItem <= 0) break;
        const take = Math.min(remItem, Number(it.due_paisa || 0));
        if (take <= 0) continue;
        remItem -= take;
        stmts.push(
          auth.db
            .prepare(`
            UPDATE owner_expense_items
            SET paid_paisa = paid_paisa + ?, due_paisa = due_paisa - ?, updated_at_ms = ?
            WHERE item_id=? AND status='Active' AND ${auth.sql} AND ${allExpGuard}
          `)
            .bind(take, take, now, it.item_id, ...auth.bindings, ...allExpGuardBinds),
        );
      }
    }

    // Aggregated Cash book entry
    let sharedCashEntryId = '';
    if (totalCashPaisa > 0 && hasCashBook) {
      sharedCashEntryId = nextOwnerRecordId('CSH-PD-', now);
      const cDesc = `Payee bulk due payment ${settlementId}`;
      if (has0044Od) {
        stmts.push(
          auth.db
            .prepare(`
            INSERT INTO owner_cash_book(
              entry_id, operation_id, cash_sequence, entry_date, source_module, source_id,
              debit_paisa, credit_paisa, description_text, notes_text, actor_id, created_at_ms, allow_overdraft
            )
            SELECT ?, NULL, s.sequence, ?, 'Expense', ?, ?, 0, ?, ?, ?, ?, ?
            FROM owner_mvp_cash_sessions s
            WHERE s.status='Open' AND ${auth.sql} AND ${allExpGuard}
            ORDER BY s.sequence DESC LIMIT 1
          `)
            .bind(sharedCashEntryId, payDate, settlementId, totalCashPaisa, cDesc, notes, actorId, now, useOverdraft ? 1 : 0, ...auth.bindings, ...allExpGuardBinds),
        );
      } else {
        stmts.push(
          auth.db
            .prepare(`
            INSERT INTO owner_cash_book(
              entry_id, operation_id, cash_sequence, entry_date, source_module, source_id,
              debit_paisa, credit_paisa, description_text, notes_text, actor_id, created_at_ms
            )
            SELECT ?, NULL, s.sequence, ?, 'Expense', ?, ?, 0, ?, ?, ?, ?
            FROM owner_mvp_cash_sessions s
            WHERE s.status='Open' AND ${auth.sql} AND ${allExpGuard}
            ORDER BY s.sequence DESC LIMIT 1
          `)
            .bind(sharedCashEntryId, payDate, settlementId, totalCashPaisa, cDesc, notes, actorId, now, ...auth.bindings, ...allExpGuardBinds),
        );
      }
    }

    // Per-bank book entry & balance decrement
    const bankEntryByAccount = new Map<string, string>();
    let bStep = 0;
    for (const [bankId, bankPaisa] of bankSums.entries()) {
      const bankEntryId = nextOwnerRecordId('BKE-PD-', now + bStep);
      bankEntryByAccount.set(bankId, bankEntryId);
      stmts.push(
        auth.db
          .prepare(`
          INSERT INTO owner_bank_book(
            entry_id, bank_account_id, entry_date, entry_type, debit_paisa, credit_paisa,
            reference_text, description_text, notes_text, actor_id, created_at_ms
          )
          SELECT ?, ?, ?, 'Expense', ?, 0, ?, ?, ?, ?, ?
          WHERE ${auth.sql} AND ${allExpGuard}
        `)
          .bind(bankEntryId, bankId, payDate, bankPaisa, settlementId, `Payee bulk due payment ${settlementId}`, notes, actorId, now, ...auth.bindings, ...allExpGuardBinds),
        auth.db
          .prepare(`
          UPDATE owner_bank_accounts
          SET current_balance_paisa = current_balance_paisa - ?
          WHERE account_id=? AND status='Active' AND ${auth.sql}
            AND EXISTS(SELECT 1 FROM owner_bank_book WHERE entry_id=?)
        `)
          .bind(bankPaisa, bankId, ...auth.bindings, bankEntryId),
      );
      bStep += 1;
    }

    // Insert deterministically sliced owner_expense_payments rows
    const paymentIdsByExpense = new Map<string, string[]>();
    for (let i = 0; i < slicedLegs.length; i += 1) {
      const sl = slicedLegs[i];
      const paymentId = nextOwnerRecordId('EXPP-', now + i + 20);
      const list = paymentIdsByExpense.get(sl.expenseId) || [];
      list.push(paymentId);
      paymentIdsByExpense.set(sl.expenseId, list);
      stmts.push(
        auth.db
          .prepare(`
          INSERT INTO owner_expense_payments(
            payment_id, settlement_id, expense_id, item_id, operation_id, phase, payment_date,
            method, bank_account_id, amount_paisa, cash_entry_id, bank_entry_id,
            notes_text, status, actor_id, created_at_ms, reversed_at_ms
          )
          SELECT ?, ?, ?, '', ?, 'DueSettlement', ?, ?, ?, ?, ?, ?, ?, 'Active', ?, ?, 0
          WHERE ${auth.sql} AND ${allExpGuard}
        `)
          .bind(
            paymentId,
            settlementId,
            sl.expenseId,
            sl.operationId,
            payDate,
            sl.method,
            sl.bankAccountId,
            sl.amountPaisa,
            sl.isCash ? sharedCashEntryId : '',
            sl.isCash ? '' : (bankEntryByAccount.get(sl.bankAccountId) || ''),
            notes,
            actorId,
            now,
            ...auth.bindings,
            ...allExpGuardBinds,
          ),
      );
    }

    if (hasAudit && useOverdraft) {
      stmts.push(
        auth.db
          .prepare(`
          INSERT INTO owner_audit_events(
            event_id, source_module, action, reference_id, actor_id, summary_text, payload_json, created_at_ms
          )
          SELECT ?, 'expense', 'CASH_OVERDRAFT_CONFIRMED', ?, ?, ?, ?, ?
          WHERE ${auth.sql} AND ${allExpGuard}
        `)
          .bind(
            nextOwnerRecordId('AUD-EBOD-', now + 60),
            settlementId,
            actorId,
            `Owner cash overdraft confirmed on payee bulk settlement ${settlementId}`,
            JSON.stringify({ settlementId, payeeId, totalCashPaisa }),
            now,
            ...auth.bindings,
            ...allExpGuardBinds,
          ),
      );
    }

    stmts.push(
      auth.db
        .prepare(`SELECT ${auth.sql} AS allowed, EXISTS(SELECT 1 FROM owner_mvp_cash_sessions WHERE status='Open') AS session_ok`)
        .bind(...auth.bindings),
    );

    let results: readonly D1QueryResultLike[];
    try {
      results = await auth.db.batch<D1QueryResultLike>(stmts);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err ?? '');
      if (/OWNER_CASH_INSUFFICIENT_DRAWER/.test(msg)) {
        return has0044Od && ownerOrAdmin
          ? { status: 'conflict', code: 'CASH_OVERDRAFT_CONFIRM_REQUIRED', message: 'Cash overdraft confirmation required.' }
          : { status: 'denied', code: 'OWNER_CASH_INSUFFICIENT_DRAWER', message: 'Insufficient cash drawer funds.' };
      }
      if (/OWNER_CASH_SESSION_REQUIRED/.test(msg)) {
        return { status: 'session-required', message: 'Start Day before settling a Cash expense due.' };
      }
      throw err;
    }
    if (results.some((r) => r?.success !== true)) throw new Error('Payee bulk due payment unavailable');
    const gateRow = results[results.length - 1]?.results?.[0] as AllowedGateRow | undefined;
    if (gateRow?.allowed !== 1) return { status: 'denied' };
    if (!results[0]?.results?.length) {
      if (totalCashPaisa > 0 && requireCashSession && gateRow.session_ok === 0) {
        return { status: 'session-required', message: 'Start Day before settling a Cash expense due.' };
      }
      return { status: 'conflict', message: 'Expense due changed concurrently or bank account is inactive.' };
    }
    if (lockCheck.overrideUsed && lockCheck.overrideAudit) {
      await recordLockDateOverrideAudit(scope, { token, ownerSubject, isStaff: false }, {
        sourceModule: 'expense',
        referenceId: settlementId,
        override: lockCheck.overrideAudit,
        nowMs: now,
      });
    }
    return {
      status: 'created',
      settlementId,
      payeeId,
      totalPaid: payTotalPaisa / 100,
      allocations: allocPlan.map((a) => {
        const curPaid =
          a.expense.paid_paisa !== null && a.expense.paid_paisa !== undefined
            ? Number(a.expense.paid_paisa)
            : Number(a.expense.amount_paisa);
        const curDue = Number(a.expense.due_paisa || 0);
        return {
          expenseId: a.expense.expense_id,
          paymentIds: paymentIdsByExpense.get(a.expense.expense_id) || [],
          paid: (curPaid + a.allocatedPaisa) / 100,
          due: Math.max(0, curDue - a.allocatedPaisa) / 100,
        };
      }),
    };
  }

  // --- Action B: Dual-Granularity Void Pay Due (single paymentId OR whole settlementId OR legacy expenseId+settlementId) ---
  if (action === 'void-pay-due') {
    const targetPaymentId = cleanText(rec.paymentId ?? '', 40);
    const reqSettlementId = cleanText(rec.settlementId ?? '', 40);
    const scopeMode = typeof rec.scope === 'string' ? rec.scope.trim().toLowerCase() : '';
    const cleanExpId = typeof expenseId === 'string' && ID_RE.test(expenseId) ? expenseId : '';
    const reason = cleanText(rec.reason ?? 'Void expense due payment', 250);
    if (
      targetPaymentId === null ||
      reqSettlementId === null ||
      reason === null ||
      (!targetPaymentId && !reqSettlementId) ||
      (targetPaymentId && !ID_RE.test(targetPaymentId)) ||
      (reqSettlementId && !ID_RE.test(reqSettlementId))
    ) {
      return { status: 'invalid', message: 'Valid paymentId or settlementId and reason are required.' };
    }

    const auth = await authContext(scope, token, isStaff);
    if (!auth) return { status: 'denied' };
    const [preGate] = await auth.db.batch<D1QueryResultLike>([
      auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings),
    ]);
    if ((preGate?.results?.[0] as AllowedGateRow | undefined)?.allowed !== 1) return { status: 'denied' };

    const has0045 = await hasExpense0045Schema(auth.db);
    if (!has0045) return { status: 'not-found' };

    interface VoidLegRow {
      readonly payment_id: string;
      readonly settlement_id?: string | null;
      readonly expense_id: string;
      readonly payment_date: string;
      readonly method: string;
      readonly bank_account_id?: string | null;
      readonly amount_paisa: number;
      readonly status: string;
    }

    let matchedRows: readonly VoidLegRow[] = [];
    let resolvedSettlementId = reqSettlementId;
    if (targetPaymentId) {
      const row = await auth.db
        .prepare(
          `SELECT payment_id, settlement_id, expense_id, payment_date, method, bank_account_id, amount_paisa, status
           FROM owner_expense_payments
           WHERE payment_id=? AND phase='DueSettlement' LIMIT 1`,
        )
        .bind(targetPaymentId)
        .first<VoidLegRow>();
      if (!row) return { status: 'not-found', message: 'Due payment leg not found.' };
      if (row.status !== 'Active') {
        return { status: 'conflict', code: 'PAY_DUE_ALREADY_VOIDED', message: 'Payment leg is already voided.' };
      }
      matchedRows = [row];
      resolvedSettlementId = String(row.settlement_id || reqSettlementId || '');
    } else if (scopeMode === 'settlement' || !cleanExpId) {
      matchedRows =
        (
          await auth.db
            .prepare(
              `SELECT payment_id, settlement_id, expense_id, payment_date, method, bank_account_id, amount_paisa, status
               FROM owner_expense_payments
               WHERE settlement_id=? AND phase='DueSettlement'
               ORDER BY sequence ASC`,
            )
            .bind(reqSettlementId)
            .all<VoidLegRow>()
        )?.results || [];
      if (matchedRows.length === 0) return { status: 'not-found', message: 'Due payment settlement not found.' };
    } else {
      matchedRows =
        (
          await auth.db
            .prepare(
              `SELECT payment_id, settlement_id, expense_id, payment_date, method, bank_account_id, amount_paisa, status
               FROM owner_expense_payments
               WHERE expense_id=? AND settlement_id=? AND phase='DueSettlement'
               ORDER BY sequence ASC`,
            )
            .bind(cleanExpId, reqSettlementId)
            .all<VoidLegRow>()
        )?.results || [];
      if (matchedRows.length === 0) return { status: 'not-found', message: 'Due payment settlement not found.' };
    }

    const activeLegs = matchedRows.filter((l) => l.status === 'Active');
    if (activeLegs.length === 0) {
      return { status: 'conflict', code: 'PAY_DUE_ALREADY_VOIDED', message: 'Due payment settlement is already voided.' };
    }

    // LockDate check on earliest leg payment date (Rule #22A)
    const earliestDate = activeLegs.reduce(
      (min, l) => (l.payment_date < min ? l.payment_date : min),
      activeLegs[0].payment_date,
    );
    const lockCheck = await checkPostingLockDate(
      auth.db,
      { isStaff: auth.isStaff, ownerSubject, staffSession },
      earliestDate,
      rec,
    );
    if (!lockCheck.allowed) {
      return {
        status: lockCheck.status === 403 ? 'denied' : 'conflict',
        code: lockCheck.code,
        message: lockCheck.message,
      };
    }

    const restoreByExpense = new Map<string, number>();
    let cashRevPaisa = 0;
    const bankRevById = new Map<string, number>();
    const targetPaymentIds: string[] = [];
    for (const l of activeLegs) {
      const a = Number(l.amount_paisa || 0);
      targetPaymentIds.push(l.payment_id);
      restoreByExpense.set(l.expense_id, (restoreByExpense.get(l.expense_id) || 0) + a);
      if (l.method === 'Cash' || !l.bank_account_id) {
        cashRevPaisa += a;
      } else {
        bankRevById.set(l.bank_account_id, (bankRevById.get(l.bank_account_id) || 0) + a);
      }
    }

    const affectedExpIds = Array.from(restoreByExpense.keys());
    const expRows =
      (
        await auth.db
          .prepare(
            `SELECT expense_id, amount_paisa, paid_paisa, due_paisa, status, updated_at_ms
             FROM owner_expenses WHERE expense_id IN (${affectedExpIds.map(() => '?').join(',')})`,
          )
          .bind(...affectedExpIds)
          .all<ExpenseDbRow>()
      )?.results || [];
    const expById = new Map<string, ExpenseDbRow>(expRows.map((r) => [r.expense_id, r]));
    for (const eid of affectedExpIds) {
      const er = expById.get(eid);
      if (!er || er.status !== 'Active') return { status: 'not-found', message: `Active expense ${eid} not found.` };
    }

    const requireCashSession = cashRevPaisa > 0 ? await isCashSessionRequired(auth.db) : false;
    const hasCashBook = cashRevPaisa > 0 ? await hasTable(auth.db, 'owner_cash_book') : false;
    const hasAudit = bankRevById.size > 0 ? await hasTable(auth.db, 'owner_audit_events') : false;
    const maxUpdated = expRows.reduce((m, r) => Math.max(m, Number(r.updated_at_ms || 0)), 0);
    const now = Math.max(Date.now(), maxUpdated + 1);
    const today = dhakaTodayIso(now);
    const actorId = formatExpenseActorId(auth.isStaff, ownerSubject);
    const refId = resolvedSettlementId || targetPaymentId || affectedExpIds[0];

    const payPlaceholders = targetPaymentIds.map(() => '?').join(',');
    const sessionCond =
      cashRevPaisa > 0 && requireCashSession
        ? `AND EXISTS(SELECT 1 FROM owner_mvp_cash_sessions WHERE status='Open')`
        : '';
    const voidGuard = `(SELECT COUNT(*) FROM owner_expense_payments WHERE payment_id IN (${payPlaceholders}) AND status='Reversed' AND reversed_at_ms=?) = ${targetPaymentIds.length}`;
    const voidGuardBinds: unknown[] = [...targetPaymentIds, now];

    const stmts: D1PreparedStatementLike[] = [
      auth.db
        .prepare(`
        UPDATE owner_expense_payments
        SET status='Reversed', reversed_at_ms=?
        WHERE payment_id IN (${payPlaceholders}) AND status='Active'
          AND (SELECT COUNT(*) FROM owner_expense_payments WHERE payment_id IN (${payPlaceholders}) AND status='Active') = ${targetPaymentIds.length}
          AND ${auth.sql} ${sessionCond}
        RETURNING payment_id
      `)
        .bind(now, ...targetPaymentIds, ...targetPaymentIds, ...auth.bindings),
    ];

    const affectedExpensesSummary: Array<{ readonly expenseId: string; readonly paid: number; readonly due: number }> = [];
    for (const [eid, restorePaisa] of restoreByExpense.entries()) {
      const er = expById.get(eid)!;
      const curPaid =
        er.paid_paisa !== null && er.paid_paisa !== undefined
          ? Number(er.paid_paisa)
          : Number(er.amount_paisa);
      const newPaid = Math.max(0, curPaid - restorePaisa);
      const newDue = Number(er.due_paisa || 0) + restorePaisa;
      affectedExpensesSummary.push({ expenseId: eid, paid: newPaid / 100, due: newDue / 100 });

      stmts.push(
        auth.db
          .prepare(`
          UPDATE owner_expenses
          SET paid_paisa = MAX(0, COALESCE(paid_paisa, amount_paisa) - ?),
              due_paisa = due_paisa + ?,
              updated_at_ms = ?
          WHERE expense_id=? AND status='Active' AND ${auth.sql} AND ${voidGuard}
        `)
          .bind(restorePaisa, restorePaisa, now, eid, ...auth.bindings, ...voidGuardBinds),
      );

      // Restore item dues LIFO
      const paidItems =
        (
          await auth.db
            .prepare(`SELECT item_id, paid_paisa FROM owner_expense_items WHERE expense_id=? AND status='Active' AND paid_paisa > 0 ORDER BY line_number DESC`)
            .bind(eid)
            .all<{ readonly item_id: string; readonly paid_paisa: number }>()
        )?.results || [];
      let rem = restorePaisa;
      for (const it of paidItems) {
        if (rem <= 0) break;
        const take = Math.min(rem, Number(it.paid_paisa || 0));
        if (take <= 0) continue;
        rem -= take;
        stmts.push(
          auth.db
            .prepare(`
            UPDATE owner_expense_items
            SET paid_paisa = paid_paisa - ?, due_paisa = due_paisa + ?, updated_at_ms = ?
            WHERE item_id=? AND status='Active' AND ${auth.sql} AND ${voidGuard}
          `)
            .bind(take, take, now, it.item_id, ...auth.bindings, ...voidGuardBinds),
        );
      }
    }

    if (cashRevPaisa > 0 && hasCashBook) {
      const cshId = nextOwnerRecordId('CSH-VP-', now);
      stmts.push(
        auth.db
          .prepare(`
          INSERT INTO owner_cash_book(
            entry_id, operation_id, cash_sequence, entry_date, source_module, source_id,
            debit_paisa, credit_paisa, description_text, notes_text, actor_id, created_at_ms
          )
          SELECT ?, NULL, s.sequence, ?, 'Expense Update', ?, 0, ?, ?, ?, ?, ?
          FROM owner_mvp_cash_sessions s
          WHERE s.status='Open' AND ${auth.sql} AND ${voidGuard}
          ORDER BY s.sequence DESC LIMIT 1
        `)
          .bind(cshId, today, refId, cashRevPaisa, `Void expense due payment ${refId}`, reason, actorId, now, ...auth.bindings, ...voidGuardBinds),
      );
    }

    let bIdx = 0;
    for (const [bId, bAmt] of bankRevById.entries()) {
      const bkeId = nextOwnerRecordId('BKE-VP-', now + bIdx);
      stmts.push(
        auth.db
          .prepare(`
          INSERT INTO owner_bank_book(
            entry_id, bank_account_id, entry_date, entry_type, debit_paisa, credit_paisa,
            reference_text, description_text, notes_text, actor_id, created_at_ms
          )
          SELECT ?, ?, ?, 'Expense Update', 0, ?, ?, ?, ?, ?, ?
          WHERE ${auth.sql} AND ${voidGuard}
        `)
          .bind(bkeId, bId, today, bAmt, refId, `Void expense due payment ${refId}`, reason, actorId, now, ...auth.bindings, ...voidGuardBinds),
        auth.db
          .prepare(`
          UPDATE owner_bank_accounts
          SET current_balance_paisa = current_balance_paisa + ?
          WHERE account_id=? AND ${auth.sql} AND EXISTS(SELECT 1 FROM owner_bank_book WHERE entry_id=?)
        `)
          .bind(bAmt, bId, ...auth.bindings, bkeId),
      );
      if (hasAudit) {
        stmts.push(
          auth.db
            .prepare(`
            INSERT INTO owner_audit_events(
              event_id, source_module, action, reference_id, actor_id, summary_text, payload_json, created_at_ms
            )
            SELECT ?, 'expense', 'HISTORICAL_INACTIVE_BANK_REVERSAL', ?, ?, ?, ?, ?
            WHERE ${auth.sql} AND EXISTS(SELECT 1 FROM owner_bank_book WHERE entry_id=?)
              AND EXISTS(SELECT 1 FROM owner_bank_accounts WHERE account_id=? AND status='Inactive')
          `)
            .bind(
              nextOwnerRecordId('AUD-EIBR-', now + bIdx + 10),
              refId,
              actorId,
              `Expense due payment void ${refId} reversed into inactive bank ${bId}`,
              JSON.stringify({ settlementId: resolvedSettlementId, paymentId: targetPaymentId || undefined, bankAccountId: bId }),
              now,
              ...auth.bindings,
              bkeId,
              bId,
            ),
        );
      }
      bIdx += 1;
    }

    stmts.push(
      auth.db
        .prepare(`SELECT ${auth.sql} AS allowed, EXISTS(SELECT 1 FROM owner_mvp_cash_sessions WHERE status='Open') AS session_ok`)
        .bind(...auth.bindings),
    );
    const results = await auth.db.batch<D1QueryResultLike>(stmts);
    if (results.some((r) => r?.success !== true)) throw new Error('Expense due payment void unavailable');
    const gateRow = results[results.length - 1]?.results?.[0] as AllowedGateRow | undefined;
    if (gateRow?.allowed !== 1) return { status: 'denied' };
    if ((results[0]?.results?.length || 0) !== targetPaymentIds.length) {
      if (cashRevPaisa > 0 && requireCashSession && gateRow.session_ok === 0) {
        return { status: 'session-required', message: 'Start Day before voiding a Cash due payment.' };
      }
      return { status: 'conflict', code: 'PAY_DUE_ALREADY_VOIDED', message: 'Expense due payment could not be voided.' };
    }
    if (lockCheck.overrideUsed && lockCheck.overrideAudit) {
      await recordLockDateOverrideAudit(scope, { token, ownerSubject, isStaff: false }, {
        sourceModule: 'expense',
        referenceId: refId,
        override: lockCheck.overrideAudit,
        nowMs: now,
      });
    }
    const single = affectedExpensesSummary.length === 1 ? affectedExpensesSummary[0] : null;
    return {
      status: 'updated',
      settlementId: resolvedSettlementId,
      ...(targetPaymentId ? { paymentId: targetPaymentId } : {}),
      ...(single ? { expenseId: single.expenseId, paid: single.paid, due: single.due } : {}),
      voidedPaymentIds: targetPaymentIds,
      affectedExpenses: affectedExpensesSummary,
    };
  }

  if (typeof expenseId !== 'string' || !ID_RE.test(expenseId)) {
    return { status: 'invalid', message: 'Invalid expense ID.' };
  }

  // --- Action A: Settle Due Expense (POST /api/owner/expenses/pay-due) ---
  if (action === 'pay-due') {
    const payDate = typeof rec.date === 'string' && DATE_RE.test(rec.date) ? rec.date : dhakaTodayIso();
    const notes = cleanText(rec.notes ?? rec.note ?? '', 250);
    const rawOpId =
      rec.operationId !== undefined && rec.operationId !== null && rec.operationId !== ''
        ? cleanText(rec.operationId, 64)
        : '';
    if (notes === null || rawOpId === null || (rawOpId && !EXP_OP_RE.test(rawOpId))) {
      return { status: 'invalid', message: 'Invalid pay-due notes or operationId.' };
    }
    const rawPayments = Array.isArray(rec.payments)
      ? rec.payments
      : rec.amount !== undefined
        ? [{ method: rec.method ?? rec.paymentMethod ?? 'Cash', bankAccountId: rec.bankAccountId ?? '', amount: rec.amount }]
        : null;
    if (!rawPayments || rawPayments.length === 0) {
      return { status: 'invalid', message: 'At least one positive payment leg is required.' };
    }
    const legRes = parseExpensePaymentLegList(rawPayments, -1);
    if (!legRes.ok) {
      return {
        status: legRes.status,
        ...(legRes.code ? { code: legRes.code } : {}),
        message: legRes.message,
      };
    }
    const legs = legRes.legs;
    const payTotalPaisa = legs.reduce((s, l) => s + l.amountPaisa, 0);
    if (payTotalPaisa <= 0 || payTotalPaisa > 1_000_000_000_000) {
      return { status: 'invalid', message: 'Settlement amount must be positive.' };
    }

    const auth = await authContext(scope, token, isStaff);
    if (!auth) return { status: 'denied' };
    const [preGate] = await auth.db.batch<D1QueryResultLike>([
      auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings),
    ]);
    if ((preGate?.results?.[0] as AllowedGateRow | undefined)?.allowed !== 1) return { status: 'denied' };

    const ownerOrAdmin = await isExpenseActorOwnerOrAdmin(auth, ownerSubject);
    const bdCheck = await checkExpenseStaffBackdate(auth.db, ownerOrAdmin, payDate, dhakaTodayIso());
    if (!bdCheck.ok) return bdCheck.outcome;

    const has0045 = await hasExpense0045Schema(auth.db);
    if (!has0045) {
      return { status: 'conflict', code: 'MIGRATION_0045_REQUIRED', message: 'Due expense settlement requires Shop D1 migration 0045.' };
    }

    // Idempotent replay by operationId
    if (rawOpId) {
      const priorPay = await auth.db
        .prepare(`SELECT settlement_id, expense_id FROM owner_expense_payments WHERE operation_id=? LIMIT 1`)
        .bind(rawOpId)
        .first<{ readonly settlement_id?: string; readonly expense_id?: string }>();
      if (priorPay?.settlement_id) {
        const expRow = await auth.db
          .prepare(`SELECT paid_paisa, due_paisa, amount_paisa FROM owner_expenses WHERE expense_id=? LIMIT 1`)
          .bind(priorPay.expense_id || expenseId)
          .first<ExpenseDbRow>();
        return {
          status: 'replayed',
          expenseId: priorPay.expense_id || expenseId,
          settlementId: priorPay.settlement_id,
          paid: Number(expRow?.paid_paisa ?? expRow?.amount_paisa ?? 0) / 100,
          due: Number(expRow?.due_paisa ?? 0) / 100,
        };
      }
    }

    const exp = await auth.db
      .prepare(`SELECT expense_id, category_name, payee_name, amount_paisa, paid_paisa, due_paisa, status, updated_at_ms FROM owner_expenses WHERE expense_id=? LIMIT 1`)
      .bind(expenseId)
      .first<ExpenseDbRow>();
    if (!exp || exp.status !== 'Active') return { status: 'not-found' };
    const curDue = Number(exp.due_paisa || 0);
    const curPaid = exp.paid_paisa !== null && exp.paid_paisa !== undefined ? Number(exp.paid_paisa) : Number(exp.amount_paisa);
    if (curDue <= 0 || payTotalPaisa > curDue) {
      return {
        status: 'conflict',
        code: 'EXCEEDS_EXPENSE_DUE',
        message: `Settlement (${(payTotalPaisa / 100).toFixed(2)}) exceeds remaining expense due (${(curDue / 100).toFixed(2)}).`,
      };
    }

    const cashLegs = legs.filter((l) => l.isCash);
    const bankLegs = legs.filter((l) => !l.isCash);
    const totalCashPaisa = cashLegs.reduce((s, l) => s + l.amountPaisa, 0);
    const uniqueBankIds = Array.from(new Set(bankLegs.map((l) => l.bankAccountId)));
    if (uniqueBankIds.length > 0) {
      const activeRes = await auth.db
        .prepare(`SELECT account_id FROM owner_bank_accounts WHERE account_id IN (${uniqueBankIds.map(() => '?').join(',')}) AND status='Active'`)
        .bind(...uniqueBankIds)
        .all<{ readonly account_id: string }>();
      const activeSet = new Set((activeRes?.results || []).map((r) => r.account_id));
      for (const bid of uniqueBankIds) {
        if (!activeSet.has(bid)) {
          return { status: 'conflict', code: 'ACTIVE_BANK_ACCOUNT_REQUIRED', message: 'Selected bank account is inactive or missing.' };
        }
      }
    }

    const requireCashSession = totalCashPaisa > 0 ? await isCashSessionRequired(auth.db) : false;
    const hasCashBook = totalCashPaisa > 0 ? await hasTable(auth.db, 'owner_cash_book') : false;
    const has0044Od = hasCashBook ? await hasTableColumn(auth.db, 'owner_cash_book', 'allow_overdraft') : false;
    let useOverdraft = false;
    if (totalCashPaisa > 0 && hasCashBook && has0044Od) {
      const drawer = await readOpenCashDrawerPaisa(auth.db);
      if (drawer && drawer.drawerPaisa < totalCashPaisa) {
        if (!ownerOrAdmin) {
          return { status: 'denied', code: 'OWNER_CASH_INSUFFICIENT_DRAWER', message: 'Insufficient cash drawer funds — staff cannot overdraft cash.' };
        }
        if (rec.confirmCashOverdraft !== true && rec.allowCashOverdraft !== true) {
          return { status: 'conflict', code: 'CASH_OVERDRAFT_CONFIRM_REQUIRED', message: 'Cash drawer balance will go negative. Explicit Owner/Admin confirmation is required.' };
        }
        useOverdraft = true;
      }
    }

    const now = Math.max(Date.now(), Number(exp.updated_at_ms || 0) + 1);
    const settlementId = nextOwnerRecordId('EXPS-', now);
    const actorId = formatExpenseActorId(auth.isStaff, ownerSubject);
    const newPaid = curPaid + payTotalPaisa;
    const newDue = curDue - payTotalPaisa;
    const desc = `Expense due payment ${expenseId}`;

    const conds: string[] = [`expense_id=?`, `status='Active'`, `due_paisa >= ?`, auth.sql];
    const condBinds: unknown[] = [expenseId, payTotalPaisa, ...auth.bindings];
    if (totalCashPaisa > 0 && requireCashSession) {
      conds.push(`EXISTS(SELECT 1 FROM owner_mvp_cash_sessions WHERE status='Open')`);
    }
    for (const bid of uniqueBankIds) {
      conds.push(`EXISTS(SELECT 1 FROM owner_bank_accounts WHERE account_id=? AND status='Active')`);
      condBinds.push(bid);
    }

    const updGuard = `EXISTS(SELECT 1 FROM owner_expenses WHERE expense_id=? AND updated_at_ms=?)`;
    const stmts: D1PreparedStatementLike[] = [
      auth.db
        .prepare(`
        UPDATE owner_expenses
        SET paid_paisa = COALESCE(paid_paisa, amount_paisa) + ?,
            due_paisa = due_paisa - ?,
            updated_at_ms = ?
        WHERE ${conds.join(' AND ')}
        RETURNING expense_id
      `)
        .bind(payTotalPaisa, payTotalPaisa, now, ...condBinds),
    ];

    // Reduce due FIFO across owner_expense_items
    const dueItems = (
      await auth.db
        .prepare(`SELECT item_id, due_paisa FROM owner_expense_items WHERE expense_id=? AND status='Active' AND due_paisa > 0 ORDER BY line_number ASC`)
        .bind(expenseId)
        .all<{ readonly item_id: string; readonly due_paisa: number }>()
    )?.results || [];
    let rem = payTotalPaisa;
    for (const it of dueItems) {
      if (rem <= 0) break;
      const take = Math.min(rem, Number(it.due_paisa || 0));
      if (take <= 0) continue;
      rem -= take;
      stmts.push(
        auth.db
          .prepare(`
          UPDATE owner_expense_items
          SET paid_paisa = paid_paisa + ?, due_paisa = due_paisa - ?, updated_at_ms = ?
          WHERE item_id=? AND status='Active' AND ${auth.sql} AND ${updGuard}
        `)
          .bind(take, take, now, it.item_id, ...auth.bindings, expenseId, now),
      );
    }

    let sharedCashEntryId = '';
    if (totalCashPaisa > 0 && hasCashBook) {
      sharedCashEntryId = nextOwnerRecordId('CSH-', now);
      if (has0044Od) {
        stmts.push(
          auth.db
            .prepare(`
            INSERT INTO owner_cash_book(
              entry_id, operation_id, cash_sequence, entry_date, source_module, source_id,
              debit_paisa, credit_paisa, description_text, notes_text, actor_id, created_at_ms, allow_overdraft
            )
            SELECT ?, NULL, s.sequence, ?, 'Expense', ?, ?, 0, ?, ?, ?, ?, ?
            FROM owner_mvp_cash_sessions s
            WHERE s.status='Open' AND ${auth.sql} AND ${updGuard}
            ORDER BY s.sequence DESC LIMIT 1
          `)
            .bind(sharedCashEntryId, payDate, expenseId, totalCashPaisa, desc, notes, actorId, now, useOverdraft ? 1 : 0, ...auth.bindings, expenseId, now),
        );
      } else {
        stmts.push(
          auth.db
            .prepare(`
            INSERT INTO owner_cash_book(
              entry_id, operation_id, cash_sequence, entry_date, source_module, source_id,
              debit_paisa, credit_paisa, description_text, notes_text, actor_id, created_at_ms
            )
            SELECT ?, NULL, s.sequence, ?, 'Expense', ?, ?, 0, ?, ?, ?, ?
            FROM owner_mvp_cash_sessions s
            WHERE s.status='Open' AND ${auth.sql} AND ${updGuard}
            ORDER BY s.sequence DESC LIMIT 1
          `)
            .bind(sharedCashEntryId, payDate, expenseId, totalCashPaisa, desc, notes, actorId, now, ...auth.bindings, expenseId, now),
        );
      }
    }

    let opAttached = false;
    for (let i = 0; i < legs.length; i += 1) {
      const leg = legs[i];
      const paymentId = nextOwnerRecordId('EXPP-', now + i);
      const legOpId = !opAttached && rawOpId ? rawOpId : null;
      if (legOpId) opAttached = true;
      let bankEntryId = '';
      if (!leg.isCash) {
        bankEntryId = nextOwnerRecordId('BKE-', now + i);
        stmts.push(
          auth.db
            .prepare(`
            INSERT INTO owner_bank_book(
              entry_id, bank_account_id, entry_date, entry_type, debit_paisa, credit_paisa,
              reference_text, description_text, notes_text, actor_id, created_at_ms
            )
            SELECT ?, ?, ?, 'Expense', ?, 0, ?, ?, ?, ?, ?
            WHERE ${auth.sql} AND ${updGuard}
          `)
            .bind(bankEntryId, leg.bankAccountId, payDate, leg.amountPaisa, expenseId, desc, notes, actorId, now, ...auth.bindings, expenseId, now),
          auth.db
            .prepare(`
            UPDATE owner_bank_accounts
            SET current_balance_paisa = current_balance_paisa - ?
            WHERE account_id=? AND status='Active' AND ${auth.sql}
              AND EXISTS(SELECT 1 FROM owner_bank_book WHERE entry_id=?)
          `)
            .bind(leg.amountPaisa, leg.bankAccountId, ...auth.bindings, bankEntryId),
        );
      }
      stmts.push(
        auth.db
          .prepare(`
          INSERT INTO owner_expense_payments(
            payment_id, settlement_id, expense_id, item_id, operation_id, phase, payment_date,
            method, bank_account_id, amount_paisa, cash_entry_id, bank_entry_id,
            notes_text, status, actor_id, created_at_ms, reversed_at_ms
          )
          SELECT ?, ?, ?, '', ?, 'DueSettlement', ?, ?, ?, ?, ?, ?, ?, 'Active', ?, ?, 0
          WHERE ${auth.sql} AND ${updGuard}
        `)
          .bind(
            paymentId,
            settlementId,
            expenseId,
            legOpId,
            payDate,
            leg.method,
            leg.bankAccountId,
            leg.amountPaisa,
            leg.isCash ? sharedCashEntryId : '',
            bankEntryId,
            notes,
            actorId,
            now,
            ...auth.bindings,
            expenseId,
            now,
          ),
      );
    }

    stmts.push(auth.db.prepare(`SELECT ${auth.sql} AS allowed, EXISTS(SELECT 1 FROM owner_mvp_cash_sessions WHERE status='Open') AS session_ok`).bind(...auth.bindings));
    let results: readonly D1QueryResultLike[];
    try {
      results = await auth.db.batch<D1QueryResultLike>(stmts);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err ?? '');
      if (/OWNER_CASH_INSUFFICIENT_DRAWER/.test(msg)) {
        return has0044Od && ownerOrAdmin
          ? { status: 'conflict', code: 'CASH_OVERDRAFT_CONFIRM_REQUIRED', message: 'Cash overdraft confirmation required.' }
          : { status: 'denied', code: 'OWNER_CASH_INSUFFICIENT_DRAWER', message: 'Insufficient cash drawer funds.' };
      }
      if (/OWNER_CASH_SESSION_REQUIRED/.test(msg)) {
        return { status: 'session-required', message: 'Start Day before settling a Cash expense due.' };
      }
      throw err;
    }
    if (results.some((r) => r?.success !== true)) throw new Error('Expense due payment unavailable');
    const gateRow = results[results.length - 1]?.results?.[0] as AllowedGateRow | undefined;
    if (gateRow?.allowed !== 1) return { status: 'denied' };
    if (!results[0]?.results?.length) {
      if (totalCashPaisa > 0 && requireCashSession && gateRow.session_ok === 0) {
        return { status: 'session-required', message: 'Start Day before settling a Cash expense due.' };
      }
      return { status: 'conflict', message: 'Expense due changed concurrently or bank account is inactive.' };
    }
    return { status: 'created', expenseId, settlementId, paid: newPaid / 100, due: newDue / 100 };
  }

  // --- Action C: Full Multi-Leg / Multi-Line / Payee / Due Expense Update ---
  const auth = await authContext(scope, token, isStaff);
  if (!auth) return { status: 'denied' };

  const has0045 = await hasExpense0045Schema(auth.db);

  const existing = await auth.db
    .prepare(
      has0045
        ? `
    SELECT expense_id, expense_date, category_name, payee_id, payee_name, amount_paisa,
           paid_paisa, due_paisa, payment_method, bank_account_id, status, updated_at_ms
    FROM owner_expenses WHERE expense_id=? LIMIT 1
  `
        : `
    SELECT expense_id, expense_date, category_name, payee_id, payee_name, amount_paisa,
           payment_method, bank_account_id, status, updated_at_ms
    FROM owner_expenses WHERE expense_id=? LIMIT 1
  `,
    )
    .bind(expenseId)
    .first<ExpenseDbRow>();
  if (!existing || existing.status !== 'Active') {
    const allowedRow = await auth.db
      .prepare(`SELECT ${auth.sql} AS allowed`)
      .bind(...auth.bindings)
      .first<AllowedGateRow>();
    if (allowedRow?.allowed !== 1) return { status: 'denied' };
    return { status: 'not-found' };
  }

  const oldMethod: 'Cash' | 'Bank' = existing.payment_method === 'Bank' ? 'Bank' : 'Cash';
  const oldBankId = oldMethod === 'Bank' ? String(existing.bank_account_id || '') : '';
  const parsed = parseExpenseVoucherPayload(rec, {
    date: existing.expense_date,
    paymentMethod: oldMethod,
    bankAccountId: oldBankId,
    payeeId: existing.payee_id,
    payeeName: existing.payee_name,
  });
  if (!parsed.ok) return parsed.outcome;
  const voucher = parsed.voucher;

  const ownerOrAdmin = await isExpenseActorOwnerOrAdmin(auth, ownerSubject);
  const bdCheck = await checkExpenseStaffBackdate(auth.db, ownerOrAdmin, voucher.date, dhakaTodayIso());
  if (!bdCheck.ok) return bdCheck.outcome;

  // Resolve any PTY- payee IDs
  const resolvedPayeeMap = new Map<string, string>();
  const resolvePayee = async (rawId: string): Promise<{ readonly ok: true; readonly id: string } | { readonly ok: false; readonly outcome: OwnerExpenseFinanceWriteOutcome }> => {
    if (!rawId || !isUnifiedPartyId(rawId)) return { ok: true, id: rawId };
    const cached = resolvedPayeeMap.get(rawId);
    if (cached !== undefined) return { ok: true, id: cached };
    const resolved = await resolvePartyRoleSourceId(auth.db, { id: rawId, role: 'Payee' });
    if (resolved.status !== 'ok') {
      return { ok: false, outcome: { status: resolved.status, message: resolved.message } };
    }
    resolvedPayeeMap.set(rawId, resolved.sourceId);
    return { ok: true, id: resolved.sourceId };
  };
  const resolvedHeaderPayee = await resolvePayee(voucher.payeeId);
  if (!resolvedHeaderPayee.ok) return resolvedHeaderPayee.outcome;
  const resolvedItems: Array<NormalizedExpenseVoucher['items'][number] & { readonly resolvedPayeeId: string }> = [];
  for (const it of voucher.items) {
    const rp = await resolvePayee(it.payeeId);
    if (!rp.ok) return rp.outcome;
    resolvedItems.push({ ...it, resolvedPayeeId: rp.id });
  }

  // Read prior active Initial payment legs (and preserve any DueSettlement legs)
  const priorPayments = has0045
    ? (
        await auth.db
          .prepare(`
        SELECT payment_id, phase, method, bank_account_id, amount_paisa
        FROM owner_expense_payments
        WHERE expense_id=? AND status='Active'
        ORDER BY sequence ASC
      `)
          .bind(expenseId)
          .all<{
            readonly payment_id: string;
            readonly phase: string;
            readonly method: string;
            readonly bank_account_id?: string | null;
            readonly amount_paisa: number;
          }>()
      )?.results || []
    : [];
  const priorInitialLegs = priorPayments.filter((p) => p.phase === 'Initial');
  const priorSettledPaisa = priorPayments
    .filter((p) => p.phase === 'DueSettlement')
    .reduce((s, p) => s + Number(p.amount_paisa || 0), 0);

  if (voucher.paidPaisa + priorSettledPaisa > voucher.amountPaisa) {
    return {
      status: 'conflict',
      message: 'Edited expense amount cannot be less than total initial + settled due payments.',
    };
  }

  let oldCashPaisa = 0;
  const oldBankById = new Map<string, number>();
  if (priorInitialLegs.length > 0) {
    for (const p of priorInitialLegs) {
      const a = Number(p.amount_paisa || 0);
      if (p.method === 'Cash' || !p.bank_account_id) {
        oldCashPaisa += a;
      } else {
        oldBankById.set(p.bank_account_id, (oldBankById.get(p.bank_account_id) || 0) + a);
      }
    }
  } else {
    const hasExplicitPaid = has0045 && existing.paid_paisa !== null && existing.paid_paisa !== undefined;
    const legacyInitialPaid = hasExplicitPaid
      ? Math.max(0, Number(existing.paid_paisa || 0) - priorSettledPaisa)
      : Number(existing.amount_paisa);
    if (legacyInitialPaid > 0) {
      if (oldMethod === 'Cash') oldCashPaisa = legacyInitialPaid;
      else if (oldBankId) oldBankById.set(oldBankId, legacyInitialPaid);
    }
  }

  const newCashLegs = voucher.legs.filter((l) => l.isCash);
  const newBankLegs = voucher.legs.filter((l) => !l.isCash);
  const newCashPaisa = newCashLegs.reduce((s, l) => s + l.amountPaisa, 0);
  const newBankById = new Map<string, number>();
  for (const l of newBankLegs) {
    newBankById.set(l.bankAccountId, (newBankById.get(l.bankAccountId) || 0) + l.amountPaisa);
  }
  const uniqueNewBankIds = Array.from(newBankById.keys());

  // Verify every target new bank account is active
  if (uniqueNewBankIds.length > 0) {
    const activeRes = await auth.db
      .prepare(`SELECT account_id FROM owner_bank_accounts WHERE account_id IN (${uniqueNewBankIds.map(() => '?').join(',')}) AND status='Active'`)
      .bind(...uniqueNewBankIds)
      .all<{ readonly account_id: string }>();
    const activeSet = new Set((activeRes?.results || []).map((r) => r.account_id));
    for (const bid of uniqueNewBankIds) {
      if (!activeSet.has(bid)) {
        return {
          status: 'conflict',
          code: 'ACTIVE_BANK_ACCOUNT_REQUIRED',
          message: 'Selected bank account is inactive or missing.',
        };
      }
    }
  }

  const cashNetDelta = newCashPaisa - oldCashPaisa; // >0 means extra cash out, <0 means cash refund in
  const movesCash = cashNetDelta !== 0;
  const requireCashSession = movesCash ? await isCashSessionRequired(auth.db) : false;
  const hasCashBook = movesCash ? await hasTable(auth.db, 'owner_cash_book') : false;
  const has0044Od = hasCashBook ? await hasTableColumn(auth.db, 'owner_cash_book', 'allow_overdraft') : false;
  const hasAudit = await hasTable(auth.db, 'owner_audit_events');

  let useOverdraft = false;
  if (cashNetDelta > 0 && hasCashBook && has0044Od) {
    const drawer = await readOpenCashDrawerPaisa(auth.db);
    if (drawer && drawer.drawerPaisa < cashNetDelta) {
      if (!ownerOrAdmin) {
        return { status: 'denied', code: 'OWNER_CASH_INSUFFICIENT_DRAWER', message: 'Insufficient cash drawer funds — staff cannot overdraft cash.' };
      }
      if (rec.confirmCashOverdraft !== true && rec.allowCashOverdraft !== true) {
        return { status: 'conflict', code: 'CASH_OVERDRAFT_CONFIRM_REQUIRED', message: 'Cash drawer balance will go negative. Explicit Owner/Admin confirmation is required.' };
      }
      useOverdraft = true;
    }
  }

  const now = Math.max(Date.now(), Number(existing.updated_at_ms || 0) + 1);
  const actorId = formatExpenseActorId(auth.isStaff, ownerSubject);
  const today = dhakaTodayIso(now);
  const finalPaidPaisa = voucher.paidPaisa + priorSettledPaisa;
  const finalDuePaisa = voucher.amountPaisa - finalPaidPaisa;

  const extraWhere: string[] = [];
  const extraBinds: unknown[] = [];
  if (movesCash && requireCashSession) {
    extraWhere.push(`AND EXISTS(SELECT 1 FROM owner_mvp_cash_sessions WHERE status='Open')`);
  }
  for (const bid of uniqueNewBankIds) {
    extraWhere.push(`AND EXISTS(SELECT 1 FROM owner_bank_accounts WHERE account_id=? AND status='Active')`);
    extraBinds.push(bid);
  }

  const expUpdatedGuard = `EXISTS(SELECT 1 FROM owner_expenses WHERE expense_id=? AND updated_at_ms=?)`;
  const stmts: D1PreparedStatementLike[] = [];

  if (has0045) {
    stmts.push(
      auth.db
        .prepare(`
        UPDATE owner_expenses
        SET expense_date=?, category_id=?, category_name=?, payee_id=?, payee_name=?,
            amount_paisa=?, paid_paisa=?, due_paisa=?,
            payment_method=?, bank_account_id=?,
            reference_text=?, notes_text=?, updated_at_ms=?
        WHERE expense_id=? AND status='Active' AND updated_at_ms=?
          ${extraWhere.join(' ')} AND ${auth.sql}
        RETURNING expense_id
      `)
        .bind(
          voucher.date,
          voucher.categoryId,
          voucher.categoryName,
          resolvedHeaderPayee.id,
          voucher.payeeName,
          voucher.amountPaisa,
          finalPaidPaisa,
          finalDuePaisa,
          voucher.headerMethod,
          voucher.headerBankId,
          voucher.reference,
          voucher.notes,
          now,
          expenseId,
          Number(existing.updated_at_ms || 0),
          ...extraBinds,
          ...auth.bindings,
        ),
    );
  } else {
    stmts.push(
      auth.db
        .prepare(`
        UPDATE owner_expenses
        SET category_name=?, amount_paisa=?, payment_method=?, bank_account_id=?,
            reference_text=?, notes_text=?, updated_at_ms=?
        WHERE expense_id=? AND status='Active' AND amount_paisa=? AND payment_method=? AND bank_account_id=?
          ${extraWhere.join(' ')} AND ${auth.sql}
        RETURNING expense_id
      `)
        .bind(
          voucher.categoryName,
          voucher.amountPaisa,
          voucher.headerMethod,
          voucher.headerBankId,
          voucher.reference,
          voucher.notes,
          now,
          expenseId,
          Number(existing.amount_paisa),
          oldMethod,
          oldBankId,
          ...extraBinds,
          ...auth.bindings,
        ),
    );
  }

  // Replace active items & Initial payments in 0045
  const newItemIds: string[] = [];
  if (has0045) {
    stmts.push(
      auth.db
        .prepare(`UPDATE owner_expense_items SET status='Cancelled', updated_at_ms=? WHERE expense_id=? AND status='Active' AND ${auth.sql} AND ${expUpdatedGuard}`)
        .bind(now, expenseId, ...auth.bindings, expenseId, now),
      auth.db
        .prepare(`UPDATE owner_expense_payments SET status='Reversed', reversed_at_ms=? WHERE expense_id=? AND phase='Initial' AND status='Active' AND ${auth.sql} AND ${expUpdatedGuard}`)
        .bind(now, expenseId, ...auth.bindings, expenseId, now),
    );
    let settledRem = priorSettledPaisa;
    for (let i = 0; i < resolvedItems.length; i += 1) {
      const it = resolvedItems[i];
      const extraPaid = Math.min(it.duePaisa, settledRem);
      settledRem -= extraPaid;
      const itemId = nextOwnerRecordId('EXPI-', now + i);
      newItemIds.push(itemId);
      stmts.push(
        auth.db
          .prepare(`
          INSERT INTO owner_expense_items(
            item_id, expense_id, line_number, category_id, category_name, payee_id, payee_name,
            amount_paisa, paid_paisa, due_paisa, notes_text, payments_json, status, created_at_ms, updated_at_ms
          )
          SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Active', ?, ?
          WHERE ${auth.sql} AND ${expUpdatedGuard}
        `)
          .bind(
            itemId,
            expenseId,
            i + 1,
            it.categoryId,
            it.categoryName,
            it.resolvedPayeeId,
            it.payeeName,
            it.amountPaisa,
            it.paidPaisa + extraPaid,
            it.duePaisa - extraPaid,
            it.notes,
            JSON.stringify(it.perLineLegs.map((l) => ({ method: l.method, bankAccountId: l.bankAccountId, amount: l.amountPaisa / 100 }))),
            now,
            now,
            ...auth.bindings,
            expenseId,
            now,
          ),
      );
    }
  }

  // Post net Cash delta into today's Open Cash Session (never touching closed past sessions)
  let cashEntryId = '';
  if (cashNetDelta !== 0 && hasCashBook) {
    cashEntryId = nextOwnerRecordId('CSH-', now);
    const debitPaisa = cashNetDelta > 0 ? cashNetDelta : 0;
    const creditPaisa = cashNetDelta < 0 ? -cashNetDelta : 0;
    const cDesc =
      cashNetDelta > 0
        ? 'Additional cash for expense update ' + expenseId
        : 'Cash reversed from expense update ' + expenseId;
    if (has0044Od) {
      stmts.push(
        auth.db
          .prepare(`
          INSERT INTO owner_cash_book(
            entry_id, operation_id, cash_sequence, entry_date, source_module, source_id,
            debit_paisa, credit_paisa, description_text, notes_text, actor_id, created_at_ms, allow_overdraft
          )
          SELECT ?, NULL, s.sequence, ?, 'Expense Update', ?, ?, ?, ?, ?, ?, ?, ?
          FROM owner_mvp_cash_sessions s
          WHERE s.status='Open' AND ${auth.sql} AND ${expUpdatedGuard}
          ORDER BY s.sequence DESC LIMIT 1
        `)
          .bind(cashEntryId, today, expenseId, debitPaisa, creditPaisa, cDesc, voucher.notes, actorId, now, useOverdraft ? 1 : 0, ...auth.bindings, expenseId, now),
      );
    } else {
      stmts.push(
        auth.db
          .prepare(`
          INSERT INTO owner_cash_book(
            entry_id, operation_id, cash_sequence, entry_date, source_module, source_id,
            debit_paisa, credit_paisa, description_text, notes_text, actor_id, created_at_ms
          )
          SELECT ?, NULL, s.sequence, ?, 'Expense Update', ?, ?, ?, ?, ?, ?, ?
          FROM owner_mvp_cash_sessions s
          WHERE s.status='Open' AND ${auth.sql} AND ${expUpdatedGuard}
          ORDER BY s.sequence DESC LIMIT 1
        `)
          .bind(cashEntryId, today, expenseId, debitPaisa, creditPaisa, cDesc, voucher.notes, actorId, now, ...auth.bindings, expenseId, now),
      );
    }
  }

  // Post exact Bank deltas per account (including reversals to historical Inactive accounts + audit)
  const allBankIds = Array.from(new Set([...oldBankById.keys(), ...newBankById.keys()]));
  const newBankEntryByAccount = new Map<string, string>();
  let bStep = 0;
  for (const bankId of allBankIds) {
    const oldB = oldBankById.get(bankId) || 0;
    const newB = newBankById.get(bankId) || 0;
    const deltaOut = newB - oldB;
    if (deltaOut === 0) continue;
    const bkeId = nextOwnerRecordId('BKE-', now + bStep);
    const debitPaisa = deltaOut > 0 ? deltaOut : 0;
    const creditPaisa = deltaOut < 0 ? -deltaOut : 0;
    const balDelta = creditPaisa - debitPaisa;
    const bDesc =
      deltaOut > 0
        ? 'Additional funds for expense update ' + expenseId
        : 'Funds reversed from expense update ' + expenseId;
    if (deltaOut > 0) newBankEntryByAccount.set(bankId, bkeId);
    stmts.push(
      auth.db
        .prepare(`
        INSERT INTO owner_bank_book(
          entry_id, bank_account_id, entry_date, entry_type, debit_paisa, credit_paisa,
          reference_text, description_text, notes_text, actor_id, created_at_ms
        )
        SELECT ?, ?, ?, 'Expense Update', ?, ?, ?, ?, ?, ?, ?
        WHERE ${auth.sql} AND ${expUpdatedGuard}
      `)
        .bind(bkeId, bankId, today, debitPaisa, creditPaisa, expenseId, bDesc, voucher.notes, actorId, now, ...auth.bindings, expenseId, now),
      auth.db
        .prepare(`
        UPDATE owner_bank_accounts
        SET current_balance_paisa = current_balance_paisa + ?
        WHERE account_id=? AND ${auth.sql}
          AND EXISTS(SELECT 1 FROM owner_bank_book WHERE entry_id=?)
      `)
        .bind(balDelta, bankId, ...auth.bindings, bkeId),
    );
    if (creditPaisa > 0 && hasAudit) {
      stmts.push(
        auth.db
          .prepare(`
          INSERT INTO owner_audit_events(
            event_id, source_module, action, reference_id, actor_id, summary_text, payload_json, created_at_ms
          )
          SELECT ?, 'expense', 'HISTORICAL_INACTIVE_BANK_REVERSAL', ?, ?, ?, ?, ?
          WHERE ${auth.sql} AND EXISTS(SELECT 1 FROM owner_bank_book WHERE entry_id=?)
            AND EXISTS(SELECT 1 FROM owner_bank_accounts WHERE account_id=? AND status='Inactive')
        `)
          .bind(
            nextOwnerRecordId('AUD-EIBR-', now + bStep + 10),
            expenseId,
            actorId,
            `Expense update reversal ${expenseId} posted to inactive bank ${bankId}`,
            JSON.stringify({ expenseId, bankAccountId: bankId, creditPaisa }),
            now,
            ...auth.bindings,
            bkeId,
            bankId,
          ),
      );
    }
    bStep += 1;
  }

  // Insert updated active Initial payment rows in 0045
  if (has0045) {
    for (let i = 0; i < voucher.legs.length; i += 1) {
      const leg = voucher.legs[i];
      const paymentId = nextOwnerRecordId('EXPP-', now + i + 20);
      const linkedItemId = leg.itemIndex >= 0 ? (newItemIds[leg.itemIndex] || '') : '';
      stmts.push(
        auth.db
          .prepare(`
          INSERT INTO owner_expense_payments(
            payment_id, settlement_id, expense_id, item_id, operation_id, phase, payment_date,
            method, bank_account_id, amount_paisa, cash_entry_id, bank_entry_id,
            notes_text, status, actor_id, created_at_ms, reversed_at_ms
          )
          SELECT ?, '', ?, ?, NULL, 'Initial', ?, ?, ?, ?, ?, ?, ?, 'Active', ?, ?, 0
          WHERE ${auth.sql} AND ${expUpdatedGuard}
        `)
          .bind(
            paymentId,
            expenseId,
            linkedItemId,
            voucher.date,
            leg.method,
            leg.bankAccountId,
            leg.amountPaisa,
            leg.isCash ? cashEntryId : '',
            leg.isCash ? '' : (newBankEntryByAccount.get(leg.bankAccountId) || ''),
            voucher.notes,
            actorId,
            now,
            ...auth.bindings,
            expenseId,
            now,
          ),
      );
    }
  }

  stmts.push(auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings));

  let results: readonly D1QueryResultLike[];
  try {
    results = await auth.db.batch<D1QueryResultLike>(stmts);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err ?? '');
    if (/OWNER_CASH_INSUFFICIENT_DRAWER/.test(msg)) {
      if (has0044Od) {
        return ownerOrAdmin
          ? { status: 'conflict', code: 'CASH_OVERDRAFT_CONFIRM_REQUIRED', message: 'Cash overdraft confirmation required.' }
          : { status: 'denied', code: 'OWNER_CASH_INSUFFICIENT_DRAWER', message: 'Staff cannot overdraft cash.' };
      }
      return {
        status: 'insufficient-drawer',
        message: 'Insufficient cash in active Cash Session drawer for expense increase.',
      };
    }
    if (/OWNER_CASH_SESSION_REQUIRED/.test(msg)) {
      return { status: 'session-required', message: 'Start Day before updating a Cash expense.' };
    }
    throw err;
  }
  if (results.some((r) => r?.success !== true)) throw new Error('Expense update unavailable');
  if ((results[results.length - 1]?.results?.[0] as AllowedGateRow | undefined)?.allowed !== 1) {
    return { status: 'denied' };
  }
  if (!results[0]?.results?.length) {
    if (movesCash && requireCashSession) {
      const openSess = await auth.db
        .prepare(`SELECT 1 AS ok FROM owner_mvp_cash_sessions WHERE status='Open' LIMIT 1`)
        .first<TableExistsRow>();
      if (openSess?.ok !== 1) {
        return { status: 'session-required', message: 'Start Day before updating a Cash expense.' };
      }
    }
    return {
      status: 'conflict',
      message: 'Expense changed concurrently or target bank account is inactive.',
    };
  }
  return { status: 'updated', expenseId, paid: finalPaidPaisa / 100, due: finalDuePaisa / 100 };
}

// --- Finance Module (Lender / Borrower / Owner — strictly gross per role) ---

export async function readOwnerFinanceBootstrap(db: D1DatabaseLike): Promise<{
  readonly transactionTypes: FinanceTransactionTypeOption[];
  readonly paymentMethods: string[];
  readonly persons: {
    readonly id: string;
    readonly name: string;
    readonly roles: unknown;
    readonly phone: string;
    readonly description: string;
    readonly status: string;
  }[];
  readonly personsAll: {
    readonly id: string;
    readonly name: string;
    readonly roles: unknown;
    readonly phone: string;
    readonly description: string;
    readonly status: string;
  }[];
  readonly bankAccounts: Awaited<ReturnType<typeof readActiveBankAccounts>>;
  readonly personBalances: Record<string, OwnerFinancePersonBalance>;
  readonly summary: OwnerFinanceSummaryBuckets;
  readonly ownerCapital: number;
  readonly ownerAdvance: number;
  readonly outstandingLoan: number;
  readonly lenderCredit: number;
  readonly borrowerReceivable: number;
  readonly borrowerCredit: number;
  readonly currencySymbol: '৳';
  readonly today: string;
}> {
  const [personsRaw, bankAccounts, hasTx] = await Promise.all([
    (async (): Promise<readonly FinancePersonDbRow[]> =>
      (await hasTable(db, 'owner_finance_persons'))
        ? (
            await db
              .prepare(
                `SELECT person_id, person_name, roles_json, phone, description, status FROM owner_finance_persons ORDER BY sequence ASC LIMIT 500`,
              )
              .all<FinancePersonDbRow>()
          )?.results || []
        : [])(),
    readActiveBankAccounts(db),
    hasTable(db, 'owner_finance_transactions'),
  ]);
  const personsAll = personsRaw.map((p) => ({
    id: p.person_id,
    name: p.person_name,
    roles: JSON.parse(p.roles_json) as unknown,
    phone: p.phone || '',
    description: p.description || '',
    status: p.status,
  }));
  const persons = personsAll.filter((p) => p.status !== 'Inactive');

  let aggRows: readonly FinanceAggRowLike[] = [];
  if (hasTx) {
    const aggRes = await db
      .prepare(`
      SELECT person_id, role_type, tx_type, COALESCE(SUM(amount_paisa), 0) AS sum_paisa
      FROM owner_finance_transactions
      WHERE status='Active'
      GROUP BY person_id, role_type, tx_type
    `)
      .all<FinanceAggRowLike>();
    if (aggRes?.success === true && Array.isArray(aggRes.results)) {
      aggRows = aggRes.results;
    }
  }
  const { summary, personBalances } = summarizeFinanceBuckets(aggRows);
  for (const p of personsAll) {
    if (!Object.hasOwn(personBalances, p.id)) {
      personBalances[p.id] = { owner: 0, loanPayable: 0, borrowerReceivable: 0 };
    }
  }
  return {
    transactionTypes: FINANCE_TRANSACTION_TYPES.map((t) => ({ ...t })),
    paymentMethods: [...PAYMENT_METHOD_OPTIONS],
    persons,
    personsAll,
    bankAccounts,
    personBalances,
    summary,
    ...summary,
    currencySymbol: '৳',
    today: dhakaTodayIso(),
  };
}

export async function addOwnerFinancePerson(
  scope: OwnerOrStaffWriteScopeLike | null | undefined,
  { token, payload }: { readonly token?: unknown; readonly payload?: unknown } = {},
): Promise<OwnerExpenseFinanceWriteOutcome> {
  const rec = asRecord(payload);
  const name = cleanText(rec.name, 120);
  const roles = Array.isArray(rec.roles)
    ? [...new Set(rec.roles)].filter((r): r is string => typeof r === 'string' && FINANCE_ROLES.has(r))
    : [];
  const phone = cleanText(rec.phone ?? '', 40);
  const description = cleanText(rec.description ?? '', 250);
  if (!name || roles.length === 0 || phone === null || description === null) {
    return {
      status: 'invalid',
      message: 'Name and at least one valid Finance role (Lender, Borrower, Owner) are required.',
    };
  }
  const auth = await authContext(scope, token);
  if (!auth) return { status: 'denied' };
  const now = Date.now();
  const id = nextOwnerRecordId('FINP-', now);
  const [ins, gate] = await auth.db.batch<D1QueryResultLike>([
    auth.db
      .prepare(`
      INSERT INTO owner_finance_persons(person_id, person_name, roles_json, phone, description, status, created_at_ms)
      SELECT ?, ?, ?, ?, ?, 'Active', ? WHERE ${auth.sql}
      RETURNING person_id
    `)
      .bind(id, name, JSON.stringify(roles), phone, description, now, ...auth.bindings),
    auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings),
  ]);
  if (!ins?.success || !gate?.success) throw new Error('Finance person create unavailable');
  if ((gate.results?.[0] as AllowedGateRow | undefined)?.allowed !== 1) return { status: 'denied' };
  return { status: 'created', id, name, roles };
}

export async function updateOwnerFinancePerson(
  scope: OwnerOrStaffWriteScopeLike | null | undefined,
  {
    token,
    personId,
    payload,
  }: { readonly token?: unknown; readonly personId?: unknown; readonly payload?: unknown } = {},
): Promise<OwnerExpenseFinanceWriteOutcome> {
  if (typeof personId !== 'string' || !ID_RE.test(personId)) {
    return { status: 'invalid', message: 'Invalid person ID.' };
  }
  const rec = asRecord(payload);
  const name = cleanText(rec.name, 120);
  const roles = Array.isArray(rec.roles)
    ? [...new Set(rec.roles)].filter((r): r is string => typeof r === 'string' && FINANCE_ROLES.has(r))
    : [];
  const phone = cleanText(rec.phone ?? '', 40);
  const description = cleanText(rec.description ?? '', 250);
  if (!name || roles.length === 0 || phone === null || description === null) {
    return { status: 'invalid', message: 'Valid person details and roles are required.' };
  }
  const auth = await authContext(scope, token);
  if (!auth) return { status: 'denied' };
  const [upd, gate] = await auth.db.batch<D1QueryResultLike>([
    auth.db
      .prepare(
        `UPDATE owner_finance_persons SET person_name=?, roles_json=?, phone=?, description=? WHERE person_id=? AND ${auth.sql} RETURNING person_id`,
      )
      .bind(name, JSON.stringify(roles), phone, description, personId, ...auth.bindings),
    auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings),
  ]);
  if (!upd?.success || !gate?.success) throw new Error('Finance person update unavailable');
  if ((gate.results?.[0] as AllowedGateRow | undefined)?.allowed !== 1) return { status: 'denied' };
  if (!upd.results?.length) return { status: 'not-found' };
  return { status: 'updated', id: personId };
}

export async function setOwnerFinancePersonStatus(
  scope: OwnerOrStaffWriteScopeLike | null | undefined,
  {
    token,
    personId,
    status,
  }: { readonly token?: unknown; readonly personId?: unknown; readonly status?: unknown } = {},
): Promise<OwnerExpenseFinanceWriteOutcome> {
  if (
    typeof personId !== 'string' ||
    !ID_RE.test(personId) ||
    (status !== 'Active' && status !== 'Inactive')
  ) {
    return { status: 'invalid', message: 'Invalid person ID or status.' };
  }
  const auth = await authContext(scope, token);
  if (!auth) return { status: 'denied' };
  const [upd, gate] = await auth.db.batch<D1QueryResultLike>([
    auth.db
      .prepare(
        `UPDATE owner_finance_persons SET status=? WHERE person_id=? AND ${auth.sql} RETURNING person_id`,
      )
      .bind(status, personId, ...auth.bindings),
    auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings),
  ]);
  if (!upd?.success || !gate?.success) throw new Error('Finance person status unavailable');
  if ((gate.results?.[0] as AllowedGateRow | undefined)?.allowed !== 1) return { status: 'denied' };
  if (!upd.results?.length) return { status: 'not-found' };
  return { status: 'updated', id: personId, itemStatus: status };
}

interface ParsedFinanceLegsResult {
  readonly legs: readonly ParsedExpensePaymentLeg[];
  readonly amountPaisa: number;
  readonly summaryPaymentMethod: 'Cash' | 'Bank';
  readonly summaryBankAccountId: string;
}

function parseFinancePaymentLegs(
  rec: Record<string, unknown>,
  spec: FinanceTransactionSpec,
  fallbackAmountPaisa: number | null,
):
  | { readonly ok: true; readonly data: ParsedFinanceLegsResult }
  | { readonly ok: false; readonly status: 'invalid' | 'conflict'; readonly code?: string; readonly message: string } {
  if (spec.isOpening) {
    if (fallbackAmountPaisa === null) {
      return { ok: false, status: 'invalid', message: 'Positive amount is required for opening finance entry.' };
    }
    return {
      ok: true,
      data: {
        legs: [],
        amountPaisa: fallbackAmountPaisa,
        summaryPaymentMethod: 'Cash',
        summaryBankAccountId: '',
      },
    };
  }

  if (Array.isArray(rec.payments) && rec.payments.length > 0) {
    const legRes = parseExpensePaymentLegList(rec.payments, -1);
    if (!legRes.ok) return legRes;
    const sumPaisa = legRes.legs.reduce((s, l) => s + l.amountPaisa, 0);
    if (sumPaisa <= 0 || sumPaisa > 1_000_000_000_000) {
      return { ok: false, status: 'invalid', message: 'Finance payment legs total must be positive.' };
    }
    if (fallbackAmountPaisa !== null && sumPaisa !== fallbackAmountPaisa) {
      return {
        ok: false,
        status: 'invalid',
        message: 'Sum of finance payment legs must equal transaction amount.',
      };
    }
    const firstBank = legRes.legs.find((l) => !l.isCash);
    return {
      ok: true,
      data: {
        legs: legRes.legs,
        amountPaisa: sumPaisa,
        summaryPaymentMethod: firstBank ? 'Bank' : 'Cash',
        summaryBankAccountId: firstBank ? firstBank.bankAccountId : '',
      },
    };
  }

  if (fallbackAmountPaisa === null) {
    return { ok: false, status: 'invalid', message: 'Positive amount is required for finance transaction.' };
  }
  const paymentMethod = normalizePaymentMethod(rec.paymentMethod);
  const bankAccountId = paymentMethod === 'Bank' ? cleanText(rec.bankAccountId ?? '', 40) : '';
  if (bankAccountId === null) {
    return { ok: false, status: 'invalid', message: 'Invalid bankAccountId.' };
  }
  if (paymentMethod === 'Bank' && !BANK_ID.test(bankAccountId)) {
    return {
      ok: false,
      status: 'invalid',
      message: 'Valid active bank account is required for Bank finance transaction.',
    };
  }
  const isCash = paymentMethod === 'Cash';
  return {
    ok: true,
    data: {
      legs: [
        {
          method: isCash ? 'Cash' : 'Bank',
          isCash,
          bankAccountId,
          amountPaisa: fallbackAmountPaisa,
          itemIndex: -1,
        },
      ],
      amountPaisa: fallbackAmountPaisa,
      summaryPaymentMethod: paymentMethod,
      summaryBankAccountId: bankAccountId,
    },
  };
}

function financeCashDirectionSign(spec: FinanceTransactionSpec | null): 1 | -1 | 0 {
  if (!spec || spec.isOpening) return 0;
  return spec.cashDirection === 'in' ? 1 : spec.cashDirection === 'out' ? -1 : 0;
}

async function checkFinanceLoanOverpayment(
  db: D1DatabaseLike,
  personId: string,
  roleType: string,
  txType: string,
  amountPaisa: number,
  excludeFinanceId?: string,
): Promise<{ readonly exceeded: boolean; readonly excessPaisa: number }> {
  const isRepayment =
    (roleType === 'Lender' && txType === 'Loan Repayment') ||
    (roleType === 'Borrower' && txType === 'Borrower Repayment');
  if (!isRepayment) return { exceeded: false, excessPaisa: 0 };

  const res = excludeFinanceId
    ? await db
        .prepare(
          `SELECT tx_type, COALESCE(SUM(amount_paisa), 0) AS sum_paisa
           FROM owner_finance_transactions
           WHERE status='Active' AND person_id=? AND role_type=? AND finance_id <> ?
           GROUP BY tx_type`,
        )
        .bind(personId, roleType, excludeFinanceId)
        .all<{ readonly tx_type: string; readonly sum_paisa?: number | null }>()
    : await db
        .prepare(
          `SELECT tx_type, COALESCE(SUM(amount_paisa), 0) AS sum_paisa
           FROM owner_finance_transactions
           WHERE status='Active' AND person_id=? AND role_type=?
           GROUP BY tx_type`,
        )
        .bind(personId, roleType)
        .all<{ readonly tx_type: string; readonly sum_paisa?: number | null }>();

  let outstandingPaisa = 0;
  for (const r of res?.results || []) {
    const s = Object.hasOwn(FINANCE_TRANSACTION_SPECS, r.tx_type)
      ? FINANCE_TRANSACTION_SPECS[r.tx_type]
      : null;
    if (!s) continue;
    outstandingPaisa += s.balanceEffect * Number(r.sum_paisa || 0);
  }
  const afterPaisa = outstandingPaisa - amountPaisa;
  if (afterPaisa < 0) {
    return { exceeded: true, excessPaisa: Math.min(amountPaisa, -afterPaisa) };
  }
  return { exceeded: false, excessPaisa: 0 };
}

async function loadExistingFinanceMoneyByChannel(
  db: D1DatabaseLike,
  existing: FinanceTxDbRow,
  oldSpec: FinanceTransactionSpec | null,
  has0046: boolean,
): Promise<{
  readonly cashPaisa: number;
  readonly bankById: Map<string, number>;
  readonly activePaymentIds: string[];
}> {
  const bankById = new Map<string, number>();
  const activePaymentIds: string[] = [];
  if (!oldSpec || oldSpec.isOpening) {
    return { cashPaisa: 0, bankById, activePaymentIds };
  }
  let cashPaisa = 0;
  if (has0046) {
    const payRes = await db
      .prepare(
        `SELECT payment_id, method, bank_account_id, amount_paisa
         FROM owner_finance_payments
         WHERE finance_id=? AND status='Active'
         ORDER BY sequence ASC`,
      )
      .bind(existing.finance_id)
      .all<{
        readonly payment_id: string;
        readonly method: string;
        readonly bank_account_id: string;
        readonly amount_paisa: number;
      }>();
    const rows = payRes?.results || [];
    if (rows.length > 0) {
      for (const r of rows) {
        activePaymentIds.push(r.payment_id);
        const amt = Number(r.amount_paisa || 0);
        if (String(r.method || '').trim().toLowerCase() === 'cash') {
          cashPaisa += amt;
        } else if (r.bank_account_id) {
          bankById.set(r.bank_account_id, (bankById.get(r.bank_account_id) || 0) + amt);
        }
      }
      return { cashPaisa, bankById, activePaymentIds };
    }
  }
  // Pre-0046 single-leg fallback
  const amt = Number(existing.amount_paisa || 0);
  if (existing.payment_method === 'Cash') {
    cashPaisa = amt;
  } else if (existing.bank_account_id) {
    bankById.set(existing.bank_account_id, amt);
  }
  return { cashPaisa, bankById, activePaymentIds };
}

interface FinanceLockDateOverrideAuditInfo {
  readonly lockDate: string;
  readonly targetDate: string;
  readonly reason: string;
}

interface FinanceLockDateCheckResult {
  readonly allowed: boolean;
  readonly status?: number;
  readonly code?: 'LOCK_DATE_BLOCKED' | 'LOCK_DATE_WARNING';
  readonly message?: string;
  readonly overrideUsed?: boolean;
  readonly overrideAudit?: FinanceLockDateOverrideAuditInfo;
}

async function checkPostingLockDate(
  db: D1DatabaseLike,
  ctx: { readonly isStaff?: boolean; readonly ownerSubject?: unknown; readonly staffSession?: unknown },
  targetDateIso: string,
  body: Record<string, unknown>,
): Promise<FinanceLockDateCheckResult> {
  if (!(await hasTable(db, 'settings'))) return { allowed: true, overrideUsed: false };
  const res = await db
    .prepare(`SELECT key, value FROM settings WHERE key IN ('Posting Lock Date', 'lockDate')`)
    .all<{ readonly key?: string; readonly value?: string }>();
  let rawLock = '';
  for (const r of res?.results || []) {
    if (r?.key === 'Posting Lock Date' && typeof r.value === 'string' && r.value.trim()) {
      rawLock = r.value.trim();
      break;
    }
    if (r?.key === 'lockDate' && typeof r.value === 'string' && r.value.trim() && !rawLock) {
      rawLock = r.value.trim();
    }
  }
  if (!rawLock || !DATE_RE.test(rawLock)) return { allowed: true, overrideUsed: false };
  const targetDate = DATE_RE.test(targetDateIso) ? targetDateIso : dhakaTodayIso();
  if (targetDate > rawLock) return { allowed: true, overrideUsed: false };

  if (ctx.isStaff === true) {
    return {
      allowed: false,
      status: 403,
      code: 'LOCK_DATE_BLOCKED',
      message: `Posting date ${targetDate} is on or before the locked date (${rawLock}). Staff cannot post or modify locked periods.`,
    };
  }
  if (body.overrideLockDate === true) {
    const rawReason = body.overrideReason ?? body.reason ?? '';
    const reason = typeof rawReason === 'string' ? rawReason.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 140) : '';
    return {
      allowed: true,
      overrideUsed: true,
      overrideAudit: { lockDate: rawLock, targetDate, reason },
    };
  }
  return {
    allowed: false,
    status: 409,
    code: 'LOCK_DATE_WARNING',
    message: `Posting date ${targetDate} is on or before the locked date (${rawLock}). Confirm with overrideLockDate: true to proceed.`,
  };
}

async function recordLockDateOverrideAudit(
  scope: OwnerOrStaffWriteScopeLike | null | undefined,
  ctx: { readonly token?: unknown; readonly ownerSubject?: unknown; readonly isStaff?: boolean },
  {
    sourceModule,
    referenceId,
    override,
    nowMs = Date.now(),
  }: {
    readonly sourceModule: string;
    readonly referenceId: string;
    readonly override: FinanceLockDateOverrideAuditInfo;
    readonly nowMs?: number;
  },
): Promise<void> {
  const auth = await resolveOwnerOrStaffAuthContext(scope, ctx.token, false);
  if (!auth) return;
  if (!(await hasTable(auth.db, 'owner_audit_events'))) return;
  const eventId = nextOwnerRecordId('AUD-LD-', nowMs);
  const subj = String(ctx.ownerSubject || 'owner');
  const actorId = subj.startsWith('google:') ? subj : `google:${subj}`;
  const summary = `Owner lock date override (${override.targetDate} <= ${override.lockDate}) on ${referenceId}${override.reason ? `: ${override.reason}` : ''}`.slice(0, 300);
  try {
    await auth.db.batch<D1QueryResultLike>([
      auth.db
        .prepare(`
          INSERT INTO owner_audit_events(
            event_id, source_module, action, reference_id, actor_id, summary_text, payload_json, created_at_ms
          )
          SELECT ?, ?, 'LOCK_DATE_OVERRIDE', ?, ?, ?, ?, ?
          WHERE ${auth.sql}
        `)
        .bind(
          eventId,
          sourceModule.slice(0, 64),
          referenceId.slice(0, 64),
          actorId,
          summary,
          JSON.stringify({
            lockDate: override.lockDate,
            targetDate: override.targetDate,
            overrideReason: override.reason,
          }),
          nowMs,
          ...auth.bindings,
        ),
    ]);
  } catch {
    // Non-fatal if optional audit insert fails
  }
}

function serializeFinanceLegsJson(legs: readonly ParsedExpensePaymentLeg[]): string {
  return JSON.stringify(
    legs.map((l) => ({
      method: l.method,
      bankAccountId: l.bankAccountId,
      amountPaisa: l.amountPaisa,
    })),
  );
}

export async function addOwnerFinanceTransaction(
  scope: OwnerOrStaffWriteScopeLike | null | undefined,
  {
    token,
    ownerSubject,
    isStaff = false,
    staffSession = null,
    payload,
  }: {
    readonly token?: unknown;
    readonly ownerSubject?: unknown;
    readonly isStaff?: boolean;
    readonly staffSession?: unknown;
    readonly payload?: unknown;
  } = {},
): Promise<OwnerExpenseFinanceWriteOutcome> {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return { status: 'invalid', message: 'Invalid finance transaction payload.' };
  }
  const rec = payload as Record<string, unknown>;
  const action = typeof rec.action === 'string' ? rec.action.trim().toLowerCase() : 'create';
  const today = dhakaTodayIso();

  // --- Branch 1: Reverse / Void Finance Transaction (Wave 3 SB-W3-02, Rule #5A/#14A/#16A/#22A/#23A) ---
  if (action === 'reverse') {
    const financeId = cleanText(rec.financeId, 40);
    const reason = cleanText(rec.reason, 250);
    if (!financeId || !ID_RE.test(financeId) || reason === null || reason.length < 1) {
      return { status: 'invalid', message: 'Valid financeId and reversal reason are required.' };
    }
    const auth = await authContext(scope, token, isStaff);
    if (!auth) return { status: 'denied' };
    const [preGate] = await auth.db.batch<D1QueryResultLike>([
      auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings),
    ]);
    if ((preGate?.results?.[0] as AllowedGateRow | undefined)?.allowed !== 1) return { status: 'denied' };

    const has0046 = await hasFinance0046Schema(auth.db);
    const existing = await auth.db
      .prepare(
        has0046
          ? `SELECT finance_id, tx_date, person_id, role_type, tx_type, amount_paisa,
                    payment_method, bank_account_id, reference_text, notes_text, status, updated_at_ms
             FROM owner_finance_transactions WHERE finance_id=? LIMIT 1`
          : `SELECT finance_id, tx_date, person_id, role_type, tx_type, amount_paisa,
                    payment_method, bank_account_id, reference_text, notes_text, status, updated_at_ms
             FROM owner_finance_transactions WHERE finance_id=? LIMIT 1`,
      )
      .bind(financeId)
      .first<FinanceTxDbRow>();
    if (!existing) return { status: 'not-found' };
    if (existing.status !== 'Active') {
      return { status: 'conflict', code: 'FINANCE_ALREADY_REVERSED', message: 'Finance transaction is already reversed.' };
    }

    const oldSpec = Object.hasOwn(FINANCE_TRANSACTION_SPECS, existing.tx_type)
      ? FINANCE_TRANSACTION_SPECS[existing.tx_type]
      : null;
    const ownerOrAdmin = await isExpenseActorOwnerOrAdmin(auth, ownerSubject);

    if (oldSpec?.isOpening) {
      if (!ownerOrAdmin) {
        return {
          status: 'denied',
          code: 'OPENING_FINANCE_OWNER_ONLY',
          message: 'Only Owner or Administrator can reverse opening Finance balances.',
        };
      }
      if (reason.length < 3) {
        return {
          status: 'invalid',
          code: 'OPENING_FINANCE_REASON_REQUIRED',
          message: 'A reason (at least 3 characters) is required to reverse an opening Finance balance.',
        };
      }
    }

    const lockCheck = await checkPostingLockDate(
      auth.db,
      { isStaff: auth.isStaff, ownerSubject, staffSession: staffSession as never },
      existing.tx_date,
      rec,
    );
    if (!lockCheck.allowed) {
      return {
        status: lockCheck.status === 403 ? 'denied' : 'conflict',
        code: lockCheck.code,
        message: lockCheck.message,
      };
    }

    const oldMoney = await loadExistingFinanceMoneyByChannel(auth.db, existing, oldSpec, has0046);
    const oldSign = financeCashDirectionSign(oldSpec);
    const netCashDelta = -(oldSign * oldMoney.cashPaisa);
    const requireCashSession = netCashDelta !== 0 ? await isCashSessionRequired(auth.db) : false;
    const hasCashBook = netCashDelta !== 0 ? await hasTable(auth.db, 'owner_cash_book') : false;
    const has0044Od = hasCashBook ? await hasTableColumn(auth.db, 'owner_cash_book', 'allow_overdraft') : false;
    let useOverdraft = false;
    if (netCashDelta < 0 && hasCashBook && has0044Od) {
      const drawer = await readOpenCashDrawerPaisa(auth.db);
      if (drawer && drawer.drawerPaisa < -netCashDelta) {
        if (!ownerOrAdmin) {
          return {
            status: 'denied',
            code: 'OWNER_CASH_INSUFFICIENT_DRAWER',
            message: 'Insufficient cash drawer funds — staff cannot overdraft cash.',
          };
        }
        if (rec.confirmCashOverdraft !== true && rec.allowCashOverdraft !== true) {
          return {
            status: 'conflict',
            code: 'CASH_OVERDRAFT_CONFIRM_REQUIRED',
            message: 'Cash drawer balance will go negative. Explicit Owner/Admin confirmation is required.',
          };
        }
        useOverdraft = true;
      }
    }

    const now = Math.max(Date.now(), Number(existing.updated_at_ms || 0) + 1);
    const actorId = formatExpenseActorId(auth.isStaff, ownerSubject);
    const hasAudit = await hasTable(auth.db, 'owner_audit_events');
    const sessionCond =
      netCashDelta !== 0 && requireCashSession
        ? `AND EXISTS(SELECT 1 FROM owner_mvp_cash_sessions WHERE status='Open')`
        : '';
    const txRevGuard = `EXISTS(SELECT 1 FROM owner_finance_transactions WHERE finance_id=? AND status='Cancelled' AND updated_at_ms=?)`;

    const stmts: D1PreparedStatementLike[] = [];
    if (has0046) {
      stmts.push(
        auth.db
          .prepare(`
          UPDATE owner_finance_transactions
          SET status='Cancelled', reversed_at_ms=?, reversal_reason=?, updated_at_ms=?
          WHERE finance_id=? AND status='Active' AND ${auth.sql} ${sessionCond}
          RETURNING finance_id
        `)
          .bind(now, reason, now, financeId, ...auth.bindings),
      );
      if (oldMoney.activePaymentIds.length > 0) {
        stmts.push(
          auth.db
            .prepare(`
            UPDATE owner_finance_payments
            SET status='Reversed', reversed_at_ms=?
            WHERE finance_id=? AND status='Active' AND ${auth.sql} AND ${txRevGuard}
          `)
            .bind(now, financeId, ...auth.bindings, financeId, now),
        );
      }
    } else {
      stmts.push(
        auth.db
          .prepare(`
          UPDATE owner_finance_transactions
          SET status='Cancelled', updated_at_ms=?
          WHERE finance_id=? AND status='Active' AND ${auth.sql} ${sessionCond}
          RETURNING finance_id
        `)
          .bind(now, financeId, ...auth.bindings),
      );
    }

    if (netCashDelta !== 0 && hasCashBook) {
      const cashEntryId = nextOwnerRecordId('CSH-', now);
      const debitPaisa = netCashDelta < 0 ? -netCashDelta : 0;
      const creditPaisa = netCashDelta > 0 ? netCashDelta : 0;
      const cDesc = `Finance reversal ${financeId}`;
      if (has0044Od) {
        stmts.push(
          auth.db
            .prepare(`
            INSERT INTO owner_cash_book(
              entry_id, operation_id, cash_sequence, entry_date, source_module, source_id,
              debit_paisa, credit_paisa, description_text, notes_text, actor_id, created_at_ms, allow_overdraft
            )
            SELECT ?, NULL, s.sequence, ?, 'Finance Delete', ?, ?, ?, ?, ?, ?, ?, ?
            FROM owner_mvp_cash_sessions s
            WHERE s.status='Open' AND ${auth.sql} AND ${txRevGuard}
            ORDER BY s.sequence DESC LIMIT 1
          `)
            .bind(
              cashEntryId,
              today,
              financeId,
              debitPaisa,
              creditPaisa,
              cDesc,
              reason,
              actorId,
              now,
              useOverdraft ? 1 : 0,
              ...auth.bindings,
              financeId,
              now,
            ),
        );
      } else {
        stmts.push(
          auth.db
            .prepare(`
            INSERT INTO owner_cash_book(
              entry_id, operation_id, cash_sequence, entry_date, source_module, source_id,
              debit_paisa, credit_paisa, description_text, notes_text, actor_id, created_at_ms
            )
            SELECT ?, NULL, s.sequence, ?, 'Finance Delete', ?, ?, ?, ?, ?, ?, ?
            FROM owner_mvp_cash_sessions s
            WHERE s.status='Open' AND ${auth.sql} AND ${txRevGuard}
            ORDER BY s.sequence DESC LIMIT 1
          `)
            .bind(cashEntryId, today, financeId, debitPaisa, creditPaisa, cDesc, reason, actorId, now, ...auth.bindings, financeId, now),
        );
      }
    }

    let bStep = 0;
    for (const [bankId, amtPaisa] of oldMoney.bankById.entries()) {
      const netBankDelta = -(oldSign * amtPaisa);
      if (netBankDelta === 0) continue;
      const bkeId = nextOwnerRecordId('BKE-', now + bStep);
      const debitPaisa = netBankDelta < 0 ? -netBankDelta : 0;
      const creditPaisa = netBankDelta > 0 ? netBankDelta : 0;
      stmts.push(
        auth.db
          .prepare(`
          INSERT INTO owner_bank_book(
            entry_id, bank_account_id, entry_date, entry_type, debit_paisa, credit_paisa,
            reference_text, description_text, notes_text, actor_id, created_at_ms
          )
          SELECT ?, ?, ?, 'Finance Reversal', ?, ?, ?, ?, ?, ?, ?
          WHERE ${auth.sql} AND ${txRevGuard}
        `)
          .bind(
            bkeId,
            bankId,
            today,
            debitPaisa,
            creditPaisa,
            financeId,
            `Finance reversal ${financeId}`,
            reason,
            actorId,
            now,
            ...auth.bindings,
            financeId,
            now,
          ),
        auth.db
          .prepare(`
          UPDATE owner_bank_accounts
          SET current_balance_paisa = current_balance_paisa + ?
          WHERE account_id=? AND ${auth.sql}
            AND EXISTS(SELECT 1 FROM owner_bank_book WHERE entry_id=?)
        `)
          .bind(netBankDelta, bankId, ...auth.bindings, bkeId),
      );
      if (hasAudit) {
        stmts.push(
          auth.db
            .prepare(`
            INSERT INTO owner_audit_events(
              event_id, source_module, action, reference_id, actor_id, summary_text, payload_json, created_at_ms
            )
            SELECT ?, 'finance', 'HISTORICAL_INACTIVE_BANK_REVERSAL', ?, ?, ?, ?, ?
            WHERE ${auth.sql} AND EXISTS(SELECT 1 FROM owner_bank_book WHERE entry_id=?)
              AND EXISTS(SELECT 1 FROM owner_bank_accounts WHERE account_id=? AND status='Inactive')
          `)
            .bind(
              nextOwnerRecordId('AUD-FIBR-', now + bStep + 10),
              financeId,
              actorId,
              `Finance reversal ${financeId} posted to inactive bank ${bankId}`,
              JSON.stringify({ financeId, bankAccountId: bankId, netBankDelta }),
              now,
              ...auth.bindings,
              bkeId,
              bankId,
            ),
        );
      }
      bStep += 1;
    }

    if (hasAudit) {
      const auditAction = oldSpec?.isOpening ? 'OPENING_FINANCE_REVERSED' : 'FINANCE_REVERSED';
      stmts.push(
        auth.db
          .prepare(`
          INSERT INTO owner_audit_events(
            event_id, source_module, action, reference_id, actor_id, summary_text, payload_json, created_at_ms
          )
          SELECT ?, 'finance', ?, ?, ?, ?, ?, ?
          WHERE ${auth.sql} AND ${txRevGuard}
        `)
          .bind(
            nextOwnerRecordId('AUD-FINR-', now + 40),
            auditAction,
            financeId,
            actorId,
            `${auditAction} ${financeId}: ${reason}`.slice(0, 300),
            JSON.stringify({ financeId, txType: existing.tx_type, amountPaisa: existing.amount_paisa, reason }),
            now,
            ...auth.bindings,
            financeId,
            now,
          ),
      );
    }

    stmts.push(
      auth.db
        .prepare(`
        SELECT ${auth.sql} AS allowed,
          EXISTS(SELECT 1 FROM owner_mvp_cash_sessions WHERE status='Open') AS session_ok
      `)
        .bind(...auth.bindings),
    );

    let results: readonly D1QueryResultLike[];
    try {
      results = await auth.db.batch<D1QueryResultLike>(stmts);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err ?? '');
      if (/OWNER_CASH_INSUFFICIENT_DRAWER/.test(msg)) {
        return {
          status: auth.isStaff ? 'denied' : 'insufficient-drawer',
          code: 'OWNER_CASH_INSUFFICIENT_DRAWER',
          message: 'Insufficient cash in active Cash Session drawer.',
        };
      }
      if (/OWNER_CASH_SESSION_REQUIRED/.test(msg)) {
        return { status: 'session-required', message: 'Start Day before reversing a Cash finance transaction.' };
      }
      throw err;
    }
    if (results.some((r) => r?.success !== true)) throw new Error('Finance transaction reversal unavailable');
    const gateRow = results[results.length - 1]?.results?.[0] as AllowedGateRow | undefined;
    if (gateRow?.allowed !== 1) return { status: 'denied' };
    if (!results[0]?.results?.length) {
      if (netCashDelta !== 0 && requireCashSession && gateRow.session_ok === 0) {
        return { status: 'session-required', message: 'Start Day before reversing a Cash finance transaction.' };
      }
      return { status: 'conflict', code: 'FINANCE_ALREADY_REVERSED', message: 'Finance transaction could not be reversed.' };
    }
    if (lockCheck.overrideUsed && lockCheck.overrideAudit) {
      await recordLockDateOverrideAudit(scope, { token, ownerSubject, isStaff: false }, {
        sourceModule: 'finance',
        referenceId: financeId,
        override: lockCheck.overrideAudit,
        nowMs: now,
      });
    }
    return { status: 'updated', financeId };
  }

  // --- Branch 2: Atomic Edit Finance Transaction (Wave 3 SB-W3-02, Rule #5A/#11B/#14A/#16A/#22A/#23A) ---
  if (action === 'update') {
    const financeId = cleanText(rec.financeId, 40);
    const rawPersonId = rec.personId;
    const roleType = rec.roleType;
    const txType = cleanText(rec.type ?? rec.txType, 80);
    const spec =
      txType && Object.hasOwn(FINANCE_TRANSACTION_SPECS, txType)
        ? FINANCE_TRANSACTION_SPECS[txType]
        : null;
    const fallbackAmtPaisa =
      rec.amount !== undefined && rec.amount !== null && String(rec.amount).trim() !== ''
        ? parsePositivePaisa(rec.amount)
        : null;
    const date = typeof rec.date === 'string' && DATE_RE.test(rec.date) ? rec.date : today;
    const reference = cleanText(rec.reference ?? '', 120);
    const notes = cleanText(rec.notes ?? '', 250);
    const reason = cleanText(rec.reason ?? '', 250);

    if (
      !financeId ||
      !ID_RE.test(financeId) ||
      typeof rawPersonId !== 'string' ||
      (!ID_RE.test(rawPersonId) && !isUnifiedPartyId(rawPersonId)) ||
      typeof roleType !== 'string' ||
      !FINANCE_ROLES.has(roleType) ||
      !spec ||
      spec.role !== roleType ||
      reference === null ||
      notes === null ||
      reason === null
    ) {
      return {
        status: 'invalid',
        message: 'Valid financeId, personId, matching roleType, canonical transaction type, and amount are required.',
      };
    }

    const legParsed = parseFinancePaymentLegs(rec, spec, fallbackAmtPaisa);
    if (!legParsed.ok) {
      return {
        status: legParsed.status,
        ...(legParsed.code ? { code: legParsed.code } : {}),
        message: legParsed.message,
      };
    }
    const { legs, amountPaisa, summaryPaymentMethod, summaryBankAccountId } = legParsed.data;

    const auth = await authContext(scope, token, isStaff);
    if (!auth) return { status: 'denied' };
    const [preGate] = await auth.db.batch<D1QueryResultLike>([
      auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings),
    ]);
    if ((preGate?.results?.[0] as AllowedGateRow | undefined)?.allowed !== 1) return { status: 'denied' };

    const has0046 = await hasFinance0046Schema(auth.db);
    const existing = await auth.db
      .prepare(
        `SELECT finance_id, tx_date, person_id, role_type, tx_type, amount_paisa,
                payment_method, bank_account_id, reference_text, notes_text, status, updated_at_ms
         FROM owner_finance_transactions WHERE finance_id=? LIMIT 1`,
      )
      .bind(financeId)
      .first<FinanceTxDbRow>();
    if (!existing || existing.status !== 'Active') return { status: 'not-found' };

    const oldSpec = Object.hasOwn(FINANCE_TRANSACTION_SPECS, existing.tx_type)
      ? FINANCE_TRANSACTION_SPECS[existing.tx_type]
      : null;
    if (Boolean(oldSpec?.isOpening) !== Boolean(spec.isOpening)) {
      return {
        status: 'invalid',
        message: 'Cannot convert between Opening Finance and Cash/Bank Finance transaction types.',
      };
    }

    const ownerOrAdmin = await isExpenseActorOwnerOrAdmin(auth, ownerSubject);
    if (spec.isOpening || oldSpec?.isOpening) {
      if (!ownerOrAdmin) {
        return {
          status: 'denied',
          code: 'OPENING_FINANCE_OWNER_ONLY',
          message: 'Only Owner or Administrator can edit opening Finance balances.',
        };
      }
      if (reason.length < 3) {
        return {
          status: 'invalid',
          code: 'OPENING_FINANCE_REASON_REQUIRED',
          message: 'A reason (at least 3 characters) is required to edit an opening Finance balance.',
        };
      }
    }

    // Lock date check on both historical tx_date and new target date (Rule #22A)
    const lockTarget = existing.tx_date < date ? existing.tx_date : date;
    const lockCheck = await checkPostingLockDate(
      auth.db,
      { isStaff: auth.isStaff, ownerSubject, staffSession: staffSession as never },
      lockTarget,
      rec,
    );
    if (!lockCheck.allowed) {
      return {
        status: lockCheck.status === 403 ? 'denied' : 'conflict',
        code: lockCheck.code,
        message: lockCheck.message,
      };
    }
    const bdCheck = await checkExpenseStaffBackdate(auth.db, ownerOrAdmin, date, today);
    if (!bdCheck.ok) return bdCheck.outcome;

    let personId = rawPersonId;
    if (isUnifiedPartyId(rawPersonId)) {
      const resolved = await resolvePartyRoleSourceId(auth.db, {
        id: rawPersonId,
        role: roleType as FinanceRole,
      });
      if (resolved.status !== 'ok') return { status: resolved.status, message: resolved.message };
      personId = resolved.sourceId;
    }

    // Loan overpayment gate (Rule #11B)
    const overpay = await checkFinanceLoanOverpayment(auth.db, personId, roleType, String(txType), amountPaisa, financeId);
    if (overpay.exceeded && rec.confirmLoanOverpayment !== true) {
      return {
        status: 'conflict',
        code: 'LOAN_OVERPAYMENT_CONFIRM_REQUIRED',
        excessPaisa: overpay.excessPaisa,
        message: `Loan repayment exceeds outstanding principal by ${(overpay.excessPaisa / 100).toFixed(2)}.`,
      };
    }

    // Validate all new non-cash bank legs are Active
    const newBankById = new Map<string, number>();
    let newCashPaisa = 0;
    for (const leg of legs) {
      if (leg.isCash) {
        newCashPaisa += leg.amountPaisa;
      } else {
        newBankById.set(leg.bankAccountId, (newBankById.get(leg.bankAccountId) || 0) + leg.amountPaisa);
      }
    }
    const uniqueNewBankIds = Array.from(newBankById.keys());
    if (uniqueNewBankIds.length > 0) {
      const activeRes = await auth.db
        .prepare(
          `SELECT account_id FROM owner_bank_accounts WHERE account_id IN (${uniqueNewBankIds.map(() => '?').join(',')}) AND status='Active'`,
        )
        .bind(...uniqueNewBankIds)
        .all<{ readonly account_id: string }>();
      const activeSet = new Set((activeRes?.results || []).map((r) => r.account_id));
      for (const bid of uniqueNewBankIds) {
        if (!activeSet.has(bid)) {
          return {
            status: 'conflict',
            code: 'ACTIVE_BANK_ACCOUNT_REQUIRED',
            message: 'Selected bank account is inactive or missing.',
          };
        }
      }
    }

    const oldMoney = await loadExistingFinanceMoneyByChannel(auth.db, existing, oldSpec, has0046);
    const oldSign = financeCashDirectionSign(oldSpec);
    const newSign = financeCashDirectionSign(spec);
    const netCashDelta = newSign * newCashPaisa - oldSign * oldMoney.cashPaisa;

    const requireCashSession = netCashDelta !== 0 ? await isCashSessionRequired(auth.db) : false;
    const hasCashBook = netCashDelta !== 0 ? await hasTable(auth.db, 'owner_cash_book') : false;
    const has0044Od = hasCashBook ? await hasTableColumn(auth.db, 'owner_cash_book', 'allow_overdraft') : false;
    let useOverdraft = false;
    if (netCashDelta < 0 && hasCashBook && has0044Od) {
      const drawer = await readOpenCashDrawerPaisa(auth.db);
      if (drawer && drawer.drawerPaisa < -netCashDelta) {
        if (!ownerOrAdmin) {
          return {
            status: 'denied',
            code: 'OWNER_CASH_INSUFFICIENT_DRAWER',
            message: 'Insufficient cash drawer funds — staff cannot overdraft cash.',
          };
        }
        if (rec.confirmCashOverdraft !== true && rec.allowCashOverdraft !== true) {
          return {
            status: 'conflict',
            code: 'CASH_OVERDRAFT_CONFIRM_REQUIRED',
            message: 'Cash drawer balance will go negative. Explicit Owner/Admin confirmation is required.',
          };
        }
        useOverdraft = true;
      }
    }

    const expectedUpdatedAtMs = Number(existing.updated_at_ms || 0);
    const now = Math.max(Date.now(), expectedUpdatedAtMs + 1);
    const actorId = formatExpenseActorId(auth.isStaff, ownerSubject);
    const hasAudit = await hasTable(auth.db, 'owner_audit_events');
    const personRoleGuard = `EXISTS(SELECT 1 FROM owner_finance_persons p
      WHERE p.person_id=? AND p.status='Active'
        AND EXISTS(SELECT 1 FROM json_each(p.roles_json) j WHERE j.value=?))`;
    const sessionCond =
      netCashDelta !== 0 && requireCashSession
        ? `AND EXISTS(SELECT 1 FROM owner_mvp_cash_sessions WHERE status='Open')`
        : '';
    const bankActiveCond =
      uniqueNewBankIds.length > 0
        ? `AND (SELECT COUNT(*) FROM owner_bank_accounts WHERE account_id IN (${uniqueNewBankIds.map(() => '?').join(',')}) AND status='Active') = ${uniqueNewBankIds.length}`
        : '';
    const txUpdGuard = `EXISTS(SELECT 1 FROM owner_finance_transactions WHERE finance_id=? AND status='Active' AND updated_at_ms=?)`;
    const paymentsJson = serializeFinanceLegsJson(legs);

    const stmts: D1PreparedStatementLike[] = [];
    if (has0046) {
      stmts.push(
        auth.db
          .prepare(`
          UPDATE owner_finance_transactions
          SET tx_date=?, person_id=?, role_type=?, tx_type=?, amount_paisa=?,
              payment_method=?, bank_account_id=?, reference_text=?, notes_text=?,
              payments_json=?, updated_at_ms=?
          WHERE finance_id=? AND status='Active' AND updated_at_ms=? AND ${auth.sql} AND ${personRoleGuard} ${sessionCond} ${bankActiveCond}
          RETURNING finance_id
        `)
          .bind(
            date,
            personId,
            roleType,
            txType,
            amountPaisa,
            summaryPaymentMethod,
            summaryBankAccountId,
            reference,
            notes,
            paymentsJson,
            now,
            financeId,
            expectedUpdatedAtMs,
            ...auth.bindings,
            personId,
            roleType,
            ...uniqueNewBankIds,
          ),
      );
      if (oldMoney.activePaymentIds.length > 0) {
        stmts.push(
          auth.db
            .prepare(`
            UPDATE owner_finance_payments
            SET status='Reversed', reversed_at_ms=?
            WHERE finance_id=? AND status='Active' AND ${auth.sql} AND ${txUpdGuard}
          `)
            .bind(now, financeId, ...auth.bindings, financeId, now),
        );
      }
    } else {
      stmts.push(
        auth.db
          .prepare(`
          UPDATE owner_finance_transactions
          SET tx_date=?, person_id=?, role_type=?, tx_type=?, amount_paisa=?,
              payment_method=?, bank_account_id=?, reference_text=?, notes_text=?, updated_at_ms=?
          WHERE finance_id=? AND status='Active' AND updated_at_ms=? AND ${auth.sql} AND ${personRoleGuard} ${sessionCond} ${bankActiveCond}
          RETURNING finance_id
        `)
          .bind(
            date,
            personId,
            roleType,
            txType,
            amountPaisa,
            summaryPaymentMethod,
            summaryBankAccountId,
            reference,
            notes,
            now,
            financeId,
            expectedUpdatedAtMs,
            ...auth.bindings,
            personId,
            roleType,
            ...uniqueNewBankIds,
          ),
      );
    }

    let cashEntryIdForLegs = '';
    if (netCashDelta !== 0 && hasCashBook) {
      cashEntryIdForLegs = nextOwnerRecordId('CSH-', now);
      const debitPaisa = netCashDelta < 0 ? -netCashDelta : 0;
      const creditPaisa = netCashDelta > 0 ? netCashDelta : 0;
      const cDesc = `Finance edit ${financeId}`;
      if (has0044Od) {
        stmts.push(
          auth.db
            .prepare(`
            INSERT INTO owner_cash_book(
              entry_id, operation_id, cash_sequence, entry_date, source_module, source_id,
              debit_paisa, credit_paisa, description_text, notes_text, actor_id, created_at_ms, allow_overdraft
            )
            SELECT ?, NULL, s.sequence, ?, 'Finance Edit', ?, ?, ?, ?, ?, ?, ?, ?
            FROM owner_mvp_cash_sessions s
            WHERE s.status='Open' AND ${auth.sql} AND ${txUpdGuard}
            ORDER BY s.sequence DESC LIMIT 1
          `)
            .bind(
              cashEntryIdForLegs,
              today,
              financeId,
              debitPaisa,
              creditPaisa,
              cDesc,
              reason || notes,
              actorId,
              now,
              useOverdraft ? 1 : 0,
              ...auth.bindings,
              financeId,
              now,
            ),
        );
      } else {
        stmts.push(
          auth.db
            .prepare(`
            INSERT INTO owner_cash_book(
              entry_id, operation_id, cash_sequence, entry_date, source_module, source_id,
              debit_paisa, credit_paisa, description_text, notes_text, actor_id, created_at_ms
            )
            SELECT ?, NULL, s.sequence, ?, 'Finance Edit', ?, ?, ?, ?, ?, ?, ?
            FROM owner_mvp_cash_sessions s
            WHERE s.status='Open' AND ${auth.sql} AND ${txUpdGuard}
            ORDER BY s.sequence DESC LIMIT 1
          `)
            .bind(
              cashEntryIdForLegs,
              today,
              financeId,
              debitPaisa,
              creditPaisa,
              cDesc,
              reason || notes,
              actorId,
              now,
              ...auth.bindings,
              financeId,
              now,
            ),
        );
      }
    }

    const allBankIds = Array.from(new Set([...oldMoney.bankById.keys(), ...newBankById.keys()]));
    const newBankEntryByAccount = new Map<string, string>();
    let bStep = 0;
    for (const bankId of allBankIds) {
      const oldB = oldMoney.bankById.get(bankId) || 0;
      const newB = newBankById.get(bankId) || 0;
      const netBankDelta = newSign * newB - oldSign * oldB;
      if (netBankDelta === 0) continue;
      const bkeId = nextOwnerRecordId('BKE-', now + bStep);
      const debitPaisa = netBankDelta < 0 ? -netBankDelta : 0;
      const creditPaisa = netBankDelta > 0 ? netBankDelta : 0;
      if (newB > 0) newBankEntryByAccount.set(bankId, bkeId);
      stmts.push(
        auth.db
          .prepare(`
          INSERT INTO owner_bank_book(
            entry_id, bank_account_id, entry_date, entry_type, debit_paisa, credit_paisa,
            reference_text, description_text, notes_text, actor_id, created_at_ms
          )
          SELECT ?, ?, ?, 'Finance Edit', ?, ?, ?, ?, ?, ?, ?
          WHERE ${auth.sql} AND ${txUpdGuard}
        `)
          .bind(
            bkeId,
            bankId,
            today,
            debitPaisa,
            creditPaisa,
            financeId,
            `Finance edit ${financeId}`,
            reason || notes,
            actorId,
            now,
            ...auth.bindings,
            financeId,
            now,
          ),
        auth.db
          .prepare(`
          UPDATE owner_bank_accounts
          SET current_balance_paisa = current_balance_paisa + ?
          WHERE account_id=? AND ${auth.sql}
            AND EXISTS(SELECT 1 FROM owner_bank_book WHERE entry_id=?)
        `)
          .bind(netBankDelta, bankId, ...auth.bindings, bkeId),
      );
      if (oldMoney.bankById.has(bankId) && hasAudit) {
        stmts.push(
          auth.db
            .prepare(`
            INSERT INTO owner_audit_events(
              event_id, source_module, action, reference_id, actor_id, summary_text, payload_json, created_at_ms
            )
            SELECT ?, 'finance', 'HISTORICAL_INACTIVE_BANK_REVERSAL', ?, ?, ?, ?, ?
            WHERE ${auth.sql} AND EXISTS(SELECT 1 FROM owner_bank_book WHERE entry_id=?)
              AND EXISTS(SELECT 1 FROM owner_bank_accounts WHERE account_id=? AND status='Inactive')
          `)
            .bind(
              nextOwnerRecordId('AUD-FIBR-', now + bStep + 10),
              financeId,
              actorId,
              `Finance edit ${financeId} reversal posted to inactive bank ${bankId}`,
              JSON.stringify({ financeId, bankAccountId: bankId, netBankDelta }),
              now,
              ...auth.bindings,
              bkeId,
              bankId,
            ),
        );
      }
      bStep += 1;
    }

    if (has0046 && legs.length > 0) {
      for (let i = 0; i < legs.length; i += 1) {
        const leg = legs[i];
        const paymentId = nextOwnerRecordId('FPAY-', now + i + 20);
        stmts.push(
          auth.db
            .prepare(`
            INSERT INTO owner_finance_payments(
              payment_id, finance_id, operation_id, payment_date, method, bank_account_id,
              amount_paisa, cash_entry_id, bank_entry_id, notes_text, status, actor_id, created_at_ms, reversed_at_ms
            )
            SELECT ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, 'Active', ?, ?, 0
            WHERE ${auth.sql} AND ${txUpdGuard}
          `)
            .bind(
              paymentId,
              financeId,
              date,
              leg.method,
              leg.bankAccountId,
              leg.amountPaisa,
              leg.isCash ? cashEntryIdForLegs : '',
              leg.isCash ? '' : (newBankEntryByAccount.get(leg.bankAccountId) || ''),
              notes,
              actorId,
              now,
              ...auth.bindings,
              financeId,
              now,
            ),
        );
      }
    }

    if (hasAudit && (spec.isOpening || overpay.exceeded || useOverdraft)) {
      if (spec.isOpening) {
        stmts.push(
          auth.db
            .prepare(`
            INSERT INTO owner_audit_events(
              event_id, source_module, action, reference_id, actor_id, summary_text, payload_json, created_at_ms
            )
            SELECT ?, 'finance', 'OPENING_FINANCE_EDITED', ?, ?, ?, ?, ?
            WHERE ${auth.sql} AND ${txUpdGuard}
          `)
            .bind(
              nextOwnerRecordId('AUD-FINO-', now + 40),
              financeId,
              actorId,
              `Opening finance edited ${financeId}: ${reason}`.slice(0, 300),
              JSON.stringify({ financeId, oldAmountPaisa: existing.amount_paisa, newAmountPaisa: amountPaisa, reason }),
              now,
              ...auth.bindings,
              financeId,
              now,
            ),
        );
      }
      if (overpay.exceeded) {
        stmts.push(
          auth.db
            .prepare(`
            INSERT INTO owner_audit_events(
              event_id, source_module, action, reference_id, actor_id, summary_text, payload_json, created_at_ms
            )
            SELECT ?, 'finance', 'LOAN_OVERPAYMENT_CONFIRMED', ?, ?, ?, ?, ?
            WHERE ${auth.sql} AND ${txUpdGuard}
          `)
            .bind(
              nextOwnerRecordId('AUD-FLOP-', now + 45),
              financeId,
              actorId,
              `Loan overpayment confirmed on edit ${financeId} (+${(overpay.excessPaisa / 100).toFixed(2)})`,
              JSON.stringify({ financeId, personId, roleType, txType, excessPaisa: overpay.excessPaisa }),
              now,
              ...auth.bindings,
              financeId,
              now,
            ),
        );
      }
      if (useOverdraft) {
        stmts.push(
          auth.db
            .prepare(`
            INSERT INTO owner_audit_events(
              event_id, source_module, action, reference_id, actor_id, summary_text, payload_json, created_at_ms
            )
            SELECT ?, 'finance', 'CASH_OVERDRAFT_CONFIRMED', ?, ?, ?, ?, ?
            WHERE ${auth.sql} AND ${txUpdGuard}
          `)
            .bind(
              nextOwnerRecordId('AUD-FCOD-', now + 50),
              financeId,
              actorId,
              `Owner cash overdraft confirmed on finance edit ${financeId}`,
              JSON.stringify({ financeId, netCashDelta }),
              now,
              ...auth.bindings,
              financeId,
              now,
            ),
        );
      }
    }

    stmts.push(
      auth.db
        .prepare(`
        SELECT ${auth.sql} AS allowed,
          EXISTS(SELECT 1 FROM owner_finance_persons WHERE person_id=? AND status='Active') AS person_ok,
          ${personRoleGuard} AS role_ok,
          EXISTS(SELECT 1 FROM owner_mvp_cash_sessions WHERE status='Open') AS session_ok,
          ${
            uniqueNewBankIds.length > 0
              ? `(SELECT COUNT(*) FROM owner_bank_accounts WHERE account_id IN (${uniqueNewBankIds.map(() => '?').join(',')}) AND status='Active') = ${uniqueNewBankIds.length}`
              : '1'
          } AS bank_ok
      `)
        .bind(...auth.bindings, personId, personId, roleType, ...uniqueNewBankIds),
    );

    let results: readonly D1QueryResultLike[];
    try {
      results = await auth.db.batch<D1QueryResultLike>(stmts);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err ?? '');
      if (/OWNER_CASH_INSUFFICIENT_DRAWER/.test(msg)) {
        return {
          status: auth.isStaff ? 'denied' : 'insufficient-drawer',
          code: 'OWNER_CASH_INSUFFICIENT_DRAWER',
          message: 'Insufficient cash in active Cash Session drawer.',
        };
      }
      if (/OWNER_CASH_SESSION_REQUIRED/.test(msg)) {
        return { status: 'session-required', message: 'Start Day before editing a Cash finance transaction.' };
      }
      throw err;
    }
    if (results.some((r) => r?.success !== true)) throw new Error('Finance transaction update unavailable');
    const gateRow = results[results.length - 1]?.results?.[0] as AllowedGateRow | undefined;
    if (gateRow?.allowed !== 1) return { status: 'denied' };
    if (!results[0]?.results?.length) {
      if (gateRow.person_ok === 0) return { status: 'not-found' };
      if (gateRow.role_ok === 0) return { status: 'invalid', message: 'Finance person does not hold the selected role.' };
      if (netCashDelta !== 0 && requireCashSession && gateRow.session_ok === 0) {
        return { status: 'session-required', message: 'Start Day before editing a Cash finance transaction.' };
      }
      if (uniqueNewBankIds.length > 0 && gateRow.bank_ok === 0) {
        return {
          status: 'conflict',
          code: 'ACTIVE_BANK_ACCOUNT_REQUIRED',
          message: 'Selected bank account is inactive or missing.',
        };
      }
      return {
        status: 'conflict',
        code: 'FINANCE_CONCURRENT_MODIFICATION',
        message: 'Finance transaction was modified concurrently. Reload and try again.',
      };
    }
    if (lockCheck.overrideUsed && lockCheck.overrideAudit) {
      await recordLockDateOverrideAudit(scope, { token, ownerSubject, isStaff: false }, {
        sourceModule: 'finance',
        referenceId: financeId,
        override: lockCheck.overrideAudit,
        nowMs: now,
      });
    }
    return { status: 'updated', financeId };
  }

  // --- Branch 3: Create Finance Transaction (single-leg backward-compatible + 0046 multi-leg) ---
  const rawPersonId = rec.personId;
  const roleType = rec.roleType;
  const txType = cleanText(rec.type ?? rec.txType, 80);
  const spec =
    txType && Object.hasOwn(FINANCE_TRANSACTION_SPECS, txType)
      ? FINANCE_TRANSACTION_SPECS[txType]
      : null;
  const fallbackAmountPaisa =
    rec.amount !== undefined && rec.amount !== null && String(rec.amount).trim() !== ''
      ? parsePositivePaisa(rec.amount)
      : null;
  const date = typeof rec.date === 'string' && DATE_RE.test(rec.date) ? rec.date : today;
  const reference = cleanText(rec.reference ?? '', 120);
  const notes = cleanText(rec.notes ?? '', 250);
  const rawOpId = cleanText(rec.operationId ?? '', 64);

  if (
    typeof rawPersonId !== 'string' ||
    (!ID_RE.test(rawPersonId) && !isUnifiedPartyId(rawPersonId)) ||
    typeof roleType !== 'string' ||
    !FINANCE_ROLES.has(roleType) ||
    !spec ||
    spec.role !== roleType ||
    reference === null ||
    notes === null ||
    rawOpId === null ||
    (rawOpId !== '' && !EXP_OP_RE.test(rawOpId))
  ) {
    return {
      status: 'invalid',
      message:
        'Valid personId, matching roleType, canonical transaction type, and positive amount are required.',
    };
  }

  const legParsed = parseFinancePaymentLegs(rec, spec, fallbackAmountPaisa);
  if (!legParsed.ok) {
    return {
      status: legParsed.status,
      ...(legParsed.code ? { code: legParsed.code } : {}),
      message: legParsed.message,
    };
  }
  const { legs, amountPaisa, summaryPaymentMethod, summaryBankAccountId } = legParsed.data;

  const auth = await authContext(scope, token, isStaff);
  if (!auth) return { status: 'denied' };
  const [preGate] = await auth.db.batch<D1QueryResultLike>([
    auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings),
  ]);
  if ((preGate?.results?.[0] as AllowedGateRow | undefined)?.allowed !== 1) return { status: 'denied' };

  const has0046 = await hasFinance0046Schema(auth.db);

  // Idempotent replay by operationId (0046)
  if (rawOpId && has0046) {
    const prior = await auth.db
      .prepare(`SELECT finance_id FROM owner_finance_transactions WHERE operation_id=? LIMIT 1`)
      .bind(rawOpId)
      .first<{ readonly finance_id?: string }>();
    if (prior?.finance_id) {
      return { status: 'replayed', financeId: prior.finance_id };
    }
  }

  const ownerOrAdmin = await isExpenseActorOwnerOrAdmin(auth, ownerSubject);
  if (spec.isOpening && !ownerOrAdmin) {
    return {
      status: 'denied',
      code: 'OPENING_FINANCE_OWNER_ONLY',
      message: 'Only Owner or Administrator can record opening Finance balances.',
    };
  }
  const lockCheck = await checkPostingLockDate(
    auth.db,
    { isStaff: auth.isStaff, ownerSubject, staffSession: staffSession as never },
    date,
    rec,
  );
  if (!lockCheck.allowed) {
    return {
      status: lockCheck.status === 403 ? 'denied' : 'conflict',
      code: lockCheck.code,
      message: lockCheck.message,
    };
  }
  const bdCheck = await checkExpenseStaffBackdate(auth.db, ownerOrAdmin, date, today);
  if (!bdCheck.ok) return bdCheck.outcome;

  let personId = rawPersonId;
  if (isUnifiedPartyId(rawPersonId)) {
    const resolved = await resolvePartyRoleSourceId(auth.db, {
      id: rawPersonId,
      role: roleType as FinanceRole,
    });
    if (resolved.status !== 'ok') {
      return { status: resolved.status, message: resolved.message };
    }
    personId = resolved.sourceId;
  }

  // Loan overpayment confirmation gate (Rule #11B)
  const overpay = await checkFinanceLoanOverpayment(auth.db, personId, roleType, String(txType), amountPaisa);
  if (overpay.exceeded && rec.confirmLoanOverpayment !== true) {
    return {
      status: 'conflict',
      code: 'LOAN_OVERPAYMENT_CONFIRM_REQUIRED',
      excessPaisa: overpay.excessPaisa,
      message: `Loan repayment exceeds outstanding principal by ${(overpay.excessPaisa / 100).toFixed(2)}.`,
    };
  }

  const cashLegs = legs.filter((l) => l.isCash);
  const bankLegs = legs.filter((l) => !l.isCash);
  const totalCashPaisa = cashLegs.reduce((s, l) => s + l.amountPaisa, 0);
  const uniqueBankIds = Array.from(new Set(bankLegs.map((l) => l.bankAccountId)));

  // Active bank account guard (409 ACTIVE_BANK_ACCOUNT_REQUIRED)
  if (uniqueBankIds.length > 0) {
    const activeRes = await auth.db
      .prepare(
        `SELECT account_id FROM owner_bank_accounts WHERE account_id IN (${uniqueBankIds.map(() => '?').join(',')}) AND status='Active'`,
      )
      .bind(...uniqueBankIds)
      .all<{ readonly account_id: string }>();
    const activeSet = new Set((activeRes?.results || []).map((r) => r.account_id));
    for (const bid of uniqueBankIds) {
      if (!activeSet.has(bid)) {
        return {
          status: 'conflict',
          code: 'ACTIVE_BANK_ACCOUNT_REQUIRED',
          message: 'Selected bank account is inactive or missing.',
        };
      }
    }
  }

  const requireCashSession =
    !spec.isOpening && totalCashPaisa > 0 ? await isCashSessionRequired(auth.db) : false;
  const hasCashBook =
    !spec.isOpening && totalCashPaisa > 0 ? await hasTable(auth.db, 'owner_cash_book') : false;
  const has0044Od = hasCashBook ? await hasTableColumn(auth.db, 'owner_cash_book', 'allow_overdraft') : false;

  let useOverdraft = false;
  if (!spec.isOpening && totalCashPaisa > 0 && spec.cashDirection === 'out' && hasCashBook && has0044Od) {
    const drawer = await readOpenCashDrawerPaisa(auth.db);
    if (drawer && drawer.drawerPaisa < totalCashPaisa) {
      if (!ownerOrAdmin) {
        return {
          status: 'denied',
          code: 'OWNER_CASH_INSUFFICIENT_DRAWER',
          message: 'Insufficient cash drawer funds — staff cannot overdraft cash.',
        };
      }
      if (rec.confirmCashOverdraft !== true && rec.allowCashOverdraft !== true) {
        return {
          status: 'conflict',
          code: 'CASH_OVERDRAFT_CONFIRM_REQUIRED',
          message: 'Cash drawer balance will go negative. Explicit Owner/Admin confirmation is required.',
        };
      }
      useOverdraft = true;
    }
  }

  const now = Date.now();
  const financeId = nextOwnerRecordId('FIN-', now);
  const actorId = formatExpenseActorId(auth.isStaff, ownerSubject);
  const hasAudit = await hasTable(auth.db, 'owner_audit_events');
  const personRoleGuard = `EXISTS(SELECT 1 FROM owner_finance_persons p
    WHERE p.person_id=? AND p.status='Active'
      AND EXISTS(SELECT 1 FROM json_each(p.roles_json) j WHERE j.value=?))`;
  const sessionCond =
    !spec.isOpening && totalCashPaisa > 0 && requireCashSession
      ? `AND EXISTS(SELECT 1 FROM owner_mvp_cash_sessions WHERE status='Open')`
      : '';
  const bankActiveCond =
    uniqueBankIds.length > 0
      ? `AND (SELECT COUNT(*) FROM owner_bank_accounts WHERE account_id IN (${uniqueBankIds.map(() => '?').join(',')}) AND status='Active') = ${uniqueBankIds.length}`
      : '';
  const paymentsJson = serializeFinanceLegsJson(legs);

  const stmts: D1PreparedStatementLike[] = [];
  if (has0046) {
    stmts.push(
      auth.db
        .prepare(`
        INSERT INTO owner_finance_transactions(
          finance_id, tx_date, person_id, role_type, tx_type, amount_paisa,
          payment_method, bank_account_id, reference_text, notes_text,
          status, actor_id, created_at_ms, updated_at_ms,
          operation_id, payments_json, reversed_at_ms, reversal_reason
        )
        SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Active', ?, ?, ?, ?, ?, 0, ''
        WHERE ${auth.sql} AND ${personRoleGuard} ${sessionCond} ${bankActiveCond}
        RETURNING finance_id
      `)
        .bind(
          financeId,
          date,
          personId,
          roleType,
          txType,
          amountPaisa,
          summaryPaymentMethod,
          summaryBankAccountId,
          reference,
          notes,
          actorId,
          now,
          now,
          rawOpId || null,
          paymentsJson,
          ...auth.bindings,
          personId,
          roleType,
          ...uniqueBankIds,
        ),
    );
  } else {
    stmts.push(
      auth.db
        .prepare(`
        INSERT INTO owner_finance_transactions(
          finance_id, tx_date, person_id, role_type, tx_type, amount_paisa,
          payment_method, bank_account_id, reference_text, notes_text,
          status, actor_id, created_at_ms, updated_at_ms
        )
        SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Active', ?, ?, ?
        WHERE ${auth.sql} AND ${personRoleGuard} ${sessionCond} ${bankActiveCond}
        RETURNING finance_id
      `)
        .bind(
          financeId,
          date,
          personId,
          roleType,
          txType,
          amountPaisa,
          summaryPaymentMethod,
          summaryBankAccountId,
          reference,
          notes,
          actorId,
          now,
          now,
          ...auth.bindings,
          personId,
          roleType,
          ...uniqueBankIds,
        ),
    );
  }

  let cashEntryId = '';
  if (!spec.isOpening && totalCashPaisa > 0 && hasCashBook) {
    cashEntryId = nextOwnerRecordId('CSH-', now);
    const debitPaisa = spec.cashDirection === 'out' ? totalCashPaisa : 0;
    const creditPaisa = spec.cashDirection === 'in' ? totalCashPaisa : 0;
    if (has0044Od) {
      stmts.push(
        auth.db
          .prepare(`
          INSERT INTO owner_cash_book(
            entry_id, operation_id, cash_sequence, entry_date, source_module, source_id,
            debit_paisa, credit_paisa, description_text, notes_text, actor_id, created_at_ms, allow_overdraft
          )
          SELECT ?, NULL, s.sequence, ?, 'Finance', ?, ?, ?, ?, ?, ?, ?, ?
          FROM owner_mvp_cash_sessions s
          WHERE s.status='Open' AND ${auth.sql}
            AND EXISTS(SELECT 1 FROM owner_finance_transactions WHERE finance_id=?)
          ORDER BY s.sequence DESC LIMIT 1
        `)
          .bind(
            cashEntryId,
            date,
            financeId,
            debitPaisa,
            creditPaisa,
            txType,
            notes,
            actorId,
            now,
            useOverdraft ? 1 : 0,
            ...auth.bindings,
            financeId,
          ),
      );
    } else {
      stmts.push(
        auth.db
          .prepare(`
          INSERT INTO owner_cash_book(
            entry_id, operation_id, cash_sequence, entry_date, source_module, source_id,
            debit_paisa, credit_paisa, description_text, notes_text, actor_id, created_at_ms
          )
          SELECT ?, NULL, s.sequence, ?, 'Finance', ?, ?, ?, ?, ?, ?, ?
          FROM owner_mvp_cash_sessions s
          WHERE s.status='Open' AND ${auth.sql}
            AND EXISTS(SELECT 1 FROM owner_finance_transactions WHERE finance_id=?)
          ORDER BY s.sequence DESC LIMIT 1
        `)
          .bind(
            cashEntryId,
            date,
            financeId,
            debitPaisa,
            creditPaisa,
            txType,
            notes,
            actorId,
            now,
            ...auth.bindings,
            financeId,
          ),
      );
    }
  }

  const bankEntryByAccount = new Map<string, string>();
  if (!spec.isOpening && bankLegs.length > 0) {
    const bankSums = new Map<string, number>();
    for (const l of bankLegs) {
      bankSums.set(l.bankAccountId, (bankSums.get(l.bankAccountId) || 0) + l.amountPaisa);
    }
    let bStep = 0;
    for (const [bankId, bankPaisa] of bankSums.entries()) {
      const debitPaisa = spec.cashDirection === 'out' ? bankPaisa : 0;
      const creditPaisa = spec.cashDirection === 'in' ? bankPaisa : 0;
      const balDelta = creditPaisa - debitPaisa;
      const bankEntryId = nextOwnerRecordId('BKE-', now + bStep);
      bankEntryByAccount.set(bankId, bankEntryId);
      stmts.push(
        auth.db
          .prepare(`
          INSERT INTO owner_bank_book(
            entry_id, bank_account_id, entry_date, entry_type, debit_paisa, credit_paisa,
            reference_text, description_text, notes_text, actor_id, created_at_ms
          )
          SELECT ?, ?, ?, 'Finance', ?, ?, ?, ?, ?, ?, ?
          WHERE ${auth.sql} AND EXISTS(SELECT 1 FROM owner_finance_transactions WHERE finance_id=?)
        `)
          .bind(
            bankEntryId,
            bankId,
            date,
            debitPaisa,
            creditPaisa,
            financeId,
            txType,
            notes,
            actorId,
            now,
            ...auth.bindings,
            financeId,
          ),
        auth.db
          .prepare(`
          UPDATE owner_bank_accounts
          SET current_balance_paisa = current_balance_paisa + ?
          WHERE account_id=? AND status='Active' AND ${auth.sql}
            AND EXISTS(SELECT 1 FROM owner_bank_book WHERE entry_id=?)
        `)
          .bind(balDelta, bankId, ...auth.bindings, bankEntryId),
      );
      bStep += 1;
    }
  }

  if (has0046 && !spec.isOpening && legs.length > 0) {
    for (let i = 0; i < legs.length; i += 1) {
      const leg = legs[i];
      const paymentId = nextOwnerRecordId('FPAY-', now + i + 20);
      stmts.push(
        auth.db
          .prepare(`
          INSERT INTO owner_finance_payments(
            payment_id, finance_id, operation_id, payment_date, method, bank_account_id,
            amount_paisa, cash_entry_id, bank_entry_id, notes_text, status, actor_id, created_at_ms, reversed_at_ms
          )
          SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Active', ?, ?, 0
          WHERE ${auth.sql} AND EXISTS(SELECT 1 FROM owner_finance_transactions WHERE finance_id=?)
        `)
          .bind(
            paymentId,
            financeId,
            i === 0 ? (rawOpId || null) : null,
            date,
            leg.method,
            leg.bankAccountId,
            leg.amountPaisa,
            leg.isCash ? cashEntryId : '',
            leg.isCash ? '' : (bankEntryByAccount.get(leg.bankAccountId) || ''),
            notes,
            actorId,
            now,
            ...auth.bindings,
            financeId,
          ),
      );
    }
  }

  if (hasAudit && overpay.exceeded) {
    stmts.push(
      auth.db
        .prepare(`
        INSERT INTO owner_audit_events(
          event_id, source_module, action, reference_id, actor_id, summary_text, payload_json, created_at_ms
        )
        SELECT ?, 'finance', 'LOAN_OVERPAYMENT_CONFIRMED', ?, ?, ?, ?, ?
        WHERE ${auth.sql} AND EXISTS(SELECT 1 FROM owner_finance_transactions WHERE finance_id=?)
      `)
        .bind(
          nextOwnerRecordId('AUD-FLOP-', now + 45),
          financeId,
          actorId,
          `Loan overpayment confirmed on ${financeId} (+${(overpay.excessPaisa / 100).toFixed(2)})`,
          JSON.stringify({ financeId, personId, roleType, txType, excessPaisa: overpay.excessPaisa }),
          now,
          ...auth.bindings,
          financeId,
        ),
    );
  }
  if (hasAudit && useOverdraft) {
    stmts.push(
      auth.db
        .prepare(`
        INSERT INTO owner_audit_events(
          event_id, source_module, action, reference_id, actor_id, summary_text, payload_json, created_at_ms
        )
        SELECT ?, 'finance', 'CASH_OVERDRAFT_CONFIRMED', ?, ?, ?, ?, ?
        WHERE ${auth.sql} AND EXISTS(SELECT 1 FROM owner_finance_transactions WHERE finance_id=?)
      `)
        .bind(
          nextOwnerRecordId('AUD-FCOD-', now + 50),
          financeId,
          actorId,
          `Owner cash overdraft confirmed on finance ${financeId}`,
          JSON.stringify({ financeId, totalCashPaisa }),
          now,
          ...auth.bindings,
          financeId,
        ),
    );
  }

  stmts.push(
    auth.db
      .prepare(`
      SELECT ${auth.sql} AS allowed,
        EXISTS(SELECT 1 FROM owner_finance_persons WHERE person_id=? AND status='Active') AS person_ok,
        ${personRoleGuard} AS role_ok,
        EXISTS(SELECT 1 FROM owner_mvp_cash_sessions WHERE status='Open') AS session_ok,
        EXISTS(SELECT 1 FROM owner_bank_accounts WHERE account_id=? AND status='Active') AS bank_ok
    `)
      .bind(...auth.bindings, personId, personId, roleType, summaryBankAccountId),
  );

  let results: readonly D1QueryResultLike[];
  try {
    results = await auth.db.batch<D1QueryResultLike>(stmts);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err ?? '');
    if (/OWNER_CASH_INSUFFICIENT_DRAWER/.test(msg)) {
      return {
        status: auth.isStaff ? 'denied' : 'insufficient-drawer',
        code: 'OWNER_CASH_INSUFFICIENT_DRAWER',
        message: 'Insufficient cash in active Cash Session drawer.',
      };
    }
    if (/OWNER_CASH_SESSION_REQUIRED/.test(msg)) {
      return {
        status: 'session-required',
        message: 'Start Day before recording a Cash finance transaction.',
      };
    }
    if (/UNIQUE constraint failed: owner_finance_transactions\.operation_id/i.test(msg) && rawOpId) {
      const prior = await auth.db
        .prepare(`SELECT finance_id FROM owner_finance_transactions WHERE operation_id=? LIMIT 1`)
        .bind(rawOpId)
        .first<{ readonly finance_id?: string }>();
      if (prior?.finance_id) return { status: 'replayed', financeId: prior.finance_id };
    }
    throw err;
  }
  if (results.some((r) => r?.success !== true)) {
    throw new Error('Finance transaction save unavailable');
  }
  const gateRow = results[results.length - 1]?.results?.[0] as AllowedGateRow | undefined;
  if (gateRow?.allowed !== 1) return { status: 'denied' };
  if (!results[0]?.results?.length) {
    if (gateRow.person_ok === 0) return { status: 'not-found' };
    if (gateRow.role_ok === 0) {
      return { status: 'invalid', message: 'Finance person does not hold the selected role.' };
    }
    if (!spec.isOpening && totalCashPaisa > 0 && requireCashSession && gateRow.session_ok === 0) {
      return {
        status: 'session-required',
        message: 'Start Day before recording a Cash finance transaction.',
      };
    }
    if (!spec.isOpening && uniqueBankIds.length > 0 && gateRow.bank_ok === 0) {
      return {
        status: 'conflict',
        code: 'ACTIVE_BANK_ACCOUNT_REQUIRED',
        message: 'Selected bank account is inactive or missing.',
      };
    }
    return { status: 'not-found' };
  }
  if (lockCheck.overrideUsed && lockCheck.overrideAudit) {
    await recordLockDateOverrideAudit(scope, { token, ownerSubject, isStaff: false }, {
      sourceModule: 'finance',
      referenceId: financeId,
      override: lockCheck.overrideAudit,
      nowMs: now,
    });
  }
  return { status: 'created', financeId };
}

export async function readOwnerFinanceLedger(
  db: D1DatabaseLike,
  filters: Record<string, unknown> = {},
): Promise<{
  readonly transactions: OwnerFinanceLedgerRow[];
  readonly rows: OwnerFinanceLedgerRow[];
  readonly hasMore: boolean;
  readonly roleTotals: { readonly Lender: number; readonly Borrower: number; readonly Owner: number };
  readonly summary: OwnerFinanceSummaryBuckets;
  readonly selectedPerson: {
    readonly id: string;
    readonly name: string;
    readonly roles: unknown;
    readonly phone: string;
    readonly description: string;
    readonly status: string;
  } | null;
  readonly ownerCapital: number;
  readonly ownerAdvance: number;
  readonly outstandingLoan: number;
  readonly lenderCredit: number;
  readonly borrowerReceivable: number;
  readonly borrowerCredit: number;
  readonly personBalances: Record<string, OwnerFinancePersonBalance>;
  readonly transactionTypes: FinanceTransactionTypeOption[];
  readonly currencySymbol: '৳';
}> {
  const emptySummary: OwnerFinanceSummaryBuckets = {
    ownerCapital: 0,
    ownerAdvance: 0,
    outstandingLoan: 0,
    lenderCredit: 0,
    borrowerReceivable: 0,
    borrowerCredit: 0,
  };
  if (!(await hasTable(db, 'owner_finance_transactions'))) {
    return {
      transactions: [],
      rows: [],
      hasMore: false,
      roleTotals: { Lender: 0, Borrower: 0, Owner: 0 },
      summary: emptySummary,
      selectedPerson: null,
      ...emptySummary,
      personBalances: {},
      transactionTypes: FINANCE_TRANSACTION_TYPES.map((t) => ({ ...t })),
      currencySymbol: '৳',
    };
  }

  const personFilter =
    typeof filters?.personId === 'string' && filters.personId.trim()
      ? filters.personId.trim().slice(0, 40)
      : null;
  const from =
    typeof filters?.dateFrom === 'string' && DATE_RE.test(filters.dateFrom)
      ? filters.dateFrom
      : null;
  const to =
    typeof filters?.dateTo === 'string' && DATE_RE.test(filters.dateTo) ? filters.dateTo : null;
  const typeFilter =
    typeof filters?.transactionType === 'string' && filters.transactionType.trim()
      ? filters.transactionType.trim().slice(0, 80)
      : null;
  const rawQuery =
    typeof filters?.query === 'string'
      ? filters.query.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 80)
      : '';
  const queryLike = rawQuery ? escapeLike(rawQuery) : null;

  const includeCancelled = filters?.includeCancelled === true || filters?.includeVoided === true;
  const has0046 = await hasFinance0046Schema(db);

  const whereParts: string[] = includeCancelled ? ['1=1'] : [`t.status = 'Active'`];
  const binds: unknown[] = [];
  if (personFilter) {
    whereParts.push('t.person_id = ?');
    binds.push(personFilter);
  }
  if (from) {
    whereParts.push('t.tx_date >= ?');
    binds.push(from);
  }
  if (to) {
    whereParts.push('t.tx_date <= ?');
    binds.push(to);
  }
  if (typeFilter) {
    whereParts.push('t.tx_type = ?');
    binds.push(typeFilter);
  }
  if (queryLike) {
    whereParts.push(`(
      lower(t.finance_id) LIKE ? ESCAPE '\\' OR
      lower(COALESCE(p.person_name, '')) LIKE ? ESCAPE '\\' OR
      lower(t.tx_type) LIKE ? ESCAPE '\\' OR
      lower(t.role_type) LIKE ? ESCAPE '\\' OR
      lower(t.reference_text) LIKE ? ESCAPE '\\' OR
      lower(t.notes_text) LIKE ? ESCAPE '\\'
    )`);
    binds.push(queryLike, queryLike, queryLike, queryLike, queryLike, queryLike);
  }

  const extra0046Cols = has0046
    ? ', t.status, t.operation_id, t.payments_json, t.reversed_at_ms, t.reversal_reason'
    : ', t.status';
  const listSql = `
    SELECT t.sequence, t.finance_id, t.tx_date, t.person_id, p.person_name, t.role_type, t.tx_type,
           t.amount_paisa, t.payment_method, t.bank_account_id, t.reference_text, t.notes_text${extra0046Cols}
    FROM owner_finance_transactions t
    LEFT JOIN owner_finance_persons p ON p.person_id=t.person_id
    WHERE ${whereParts.join(' AND ')}
    ORDER BY t.tx_date DESC, t.sequence DESC LIMIT 1001
  `;
  const aggSql = personFilter
    ? `SELECT person_id, role_type, tx_type, COALESCE(SUM(amount_paisa), 0) AS sum_paisa
       FROM owner_finance_transactions
       WHERE status='Active' AND person_id=?
       GROUP BY person_id, role_type, tx_type`
    : `SELECT person_id, role_type, tx_type, COALESCE(SUM(amount_paisa), 0) AS sum_paisa
       FROM owner_finance_transactions
       WHERE status='Active'
       GROUP BY person_id, role_type, tx_type`;

  const [res, aggRes, selectedPersonRow] = await Promise.all([
    binds.length
      ? db.prepare(listSql).bind(...binds).all<FinanceTxDbRow>()
      : db.prepare(listSql).all<FinanceTxDbRow>(),
    personFilter
      ? db.prepare(aggSql).bind(personFilter).all<FinanceAggRowLike>()
      : db.prepare(aggSql).all<FinanceAggRowLike>(),
    personFilter
      ? db
          .prepare(
            `SELECT person_id, person_name, roles_json, phone, description, status FROM owner_finance_persons WHERE person_id=? LIMIT 1`,
          )
          .bind(personFilter)
          .first<FinancePersonDbRow>()
      : Promise.resolve(null),
  ]);
  if (res?.success !== true || !Array.isArray(res.results)) {
    throw new Error('Finance ledger unavailable');
  }

  const rawRows = res.results;
  const hasMore = rawRows.length > 1000;
  const windowedDesc = rawRows.slice(0, 1000);
  const chronological = windowedDesc.slice().reverse();

  // Load 0046 child payment legs for returned rows in batches of 90 to respect SQLite bind limits
  const paymentsByFinanceId = new Map<
    string,
    Array<{ readonly leg: OwnerFinancePaymentLegView; readonly reversedAtMs: number }>
  >();
  if (has0046 && windowedDesc.length > 0) {
    const finIds = Array.from(new Set(windowedDesc.map((r) => r.finance_id).filter(Boolean)));
    for (let i = 0; i < finIds.length; i += 90) {
      const chunk = finIds.slice(i, i + 90);
      const payRes = await db
        .prepare(
          `SELECT payment_id, finance_id, operation_id, payment_date, method, bank_account_id,
                  amount_paisa, cash_entry_id, bank_entry_id, status, reversed_at_ms
           FROM owner_finance_payments
           WHERE finance_id IN (${chunk.map(() => '?').join(',')})
           ORDER BY sequence ASC`,
        )
        .bind(...chunk)
        .all<FinancePaymentDbRow>();
      for (const p of payRes?.results || []) {
        const list = paymentsByFinanceId.get(p.finance_id) || [];
        list.push({
          leg: {
            paymentId: p.payment_id,
            method: p.method,
            bankAccountId: p.bank_account_id || '',
            amount: Number(p.amount_paisa || 0) / 100,
            amountPaisa: Number(p.amount_paisa || 0),
            status: p.status === 'Reversed' ? 'Reversed' : 'Active',
            ...(p.cash_entry_id ? { cashEntryId: p.cash_entry_id } : {}),
            ...(p.bank_entry_id ? { bankEntryId: p.bank_entry_id } : {}),
          },
          reversedAtMs: Number(p.reversed_at_ms || 0),
        });
        paymentsByFinanceId.set(p.finance_id, list);
      }
    }
  }

  // Compute exact pre-window running balances per (person, role) before oldest windowed row.
  const runningByPerson = new Map<string, Record<FinanceRole, number>>();
  if (chronological.length > 0 && Number.isSafeInteger(chronological[0].sequence)) {
    const oldest = chronological[0];
    const preWhere = [`status='Active'`, `(tx_date < ? OR (tx_date = ? AND sequence < ?))`];
    const preBinds: unknown[] = [oldest.tx_date, oldest.tx_date, oldest.sequence];
    if (personFilter) {
      preWhere.push('person_id = ?');
      preBinds.push(personFilter);
    }
    const preRes = await db
      .prepare(`
      SELECT person_id, role_type, tx_type, COALESCE(SUM(amount_paisa), 0) AS sum_paisa
      FROM owner_finance_transactions
      WHERE ${preWhere.join(' AND ')}
      GROUP BY person_id, role_type, tx_type
    `)
      .bind(...preBinds)
      .all<FinanceAggRowLike>();
    if (preRes?.success === true && Array.isArray(preRes.results)) {
      for (const pr of preRes.results as readonly FinanceAggRowLike[]) {
        const spec = Object.hasOwn(FINANCE_TRANSACTION_SPECS, pr.tx_type)
          ? FINANCE_TRANSACTION_SPECS[pr.tx_type]
          : null;
        const effect = spec ? spec.balanceEffect : 1;
        let pb = runningByPerson.get(pr.person_id);
        if (!pb) {
          pb = { Owner: 0, Lender: 0, Borrower: 0 };
          runningByPerson.set(pr.person_id, pb);
        }
        if (pr.role_type === 'Owner' || pr.role_type === 'Lender' || pr.role_type === 'Borrower') {
          pb[pr.role_type] += effect * Number(pr.sum_paisa || 0);
        }
      }
    }
  }

  const shapedChrono: OwnerFinanceLedgerRow[] = (chronological as readonly FinanceTxDbRow[]).map(
    (r) => {
      const spec = Object.hasOwn(FINANCE_TRANSACTION_SPECS, r.tx_type)
        ? FINANCE_TRANSACTION_SPECS[r.tx_type]
        : null;
      const isCancelled = r.status === 'Cancelled';
      const effect = spec ? spec.balanceEffect : 1;
      const signedPaisa = isCancelled ? 0 : effect * r.amount_paisa;
      let pb = runningByPerson.get(r.person_id);
      if (!pb) {
        pb = { Owner: 0, Lender: 0, Borrower: 0 };
        runningByPerson.set(r.person_id, pb);
      }
      let balancePaisa = 0;
      if (r.role_type === 'Owner' || r.role_type === 'Lender' || r.role_type === 'Borrower') {
        if (!isCancelled) pb[r.role_type] += signedPaisa;
        balancePaisa = pb[r.role_type];
      }
      const amount = r.amount_paisa / 100;
      const personName = r.person_name || r.person_id;
      const ref = r.reference_text || '';
      const rawLegs = paymentsByFinanceId.get(r.finance_id);
      const finalRevMs = Number(r.reversed_at_ms || 0);
      const activeOrLatestLegs: readonly OwnerFinancePaymentLegView[] = rawLegs
        ? isCancelled
          ? (() => {
              const matchedFinal =
                finalRevMs > 0 ? rawLegs.filter((x) => x.reversedAtMs === finalRevMs) : [];
              return (matchedFinal.length > 0 ? matchedFinal : rawLegs).map((x) => x.leg);
            })()
          : rawLegs.filter((x) => x.leg.status === 'Active').map((x) => x.leg)
        : !spec?.isOpening && r.amount_paisa > 0
          ? [
              {
                method: r.payment_method || 'Cash',
                bankAccountId: r.payment_method === 'Bank' ? (r.bank_account_id || '') : '',
                amount,
                amountPaisa: r.amount_paisa,
                status: isCancelled ? 'Reversed' : 'Active',
              },
            ]
          : [];
      return {
        financeId: r.finance_id,
        date: r.tx_date,
        personId: r.person_id,
        personName,
        person: personName,
        roleType: r.role_type,
        type: r.tx_type,
        transactionType: r.tx_type,
        transactionTypeLabel: spec ? spec.label : r.tx_type,
        account: spec ? spec.account : '',
        accountLabel: spec ? spec.accountLabel : r.role_type,
        amount,
        signedAmount: signedPaisa / 100,
        debit: !isCancelled && spec && spec.cashDirection === 'out' ? amount : 0,
        credit: !isCancelled && spec && spec.cashDirection === 'in' ? amount : 0,
        balance: balancePaisa / 100,
        paymentMethod: r.payment_method,
        bankAccountId: r.bank_account_id,
        payments: activeOrLatestLegs,
        reference: ref,
        referenceNo: ref,
        notes: r.notes_text || '',
        status: isCancelled ? 'Cancelled' : 'Active',
        ...(has0046
          ? {
              reversedAtMs: Number(r.reversed_at_ms || 0),
              reversalReason: r.reversal_reason || '',
              operationId: r.operation_id || '',
            }
          : {}),
        createdBy: '',
        isBackdated: false,
        backdatedDays: 0,
        backdatedReason: '',
      };
    },
  );
  const transactions = shapedChrono.reverse();

  const aggSource: readonly FinanceAggRowLike[] =
    aggRes?.success === true && Array.isArray(aggRes.results) ? aggRes.results : windowedDesc;
  const { roleTotals, summary, personBalances } = summarizeFinanceBuckets(aggSource);

  const selectedPerson = selectedPersonRow
    ? {
        id: selectedPersonRow.person_id,
        name: selectedPersonRow.person_name,
        roles: JSON.parse(selectedPersonRow.roles_json) as unknown,
        phone: selectedPersonRow.phone || '',
        description: selectedPersonRow.description || '',
        status: selectedPersonRow.status,
      }
    : null;

  return {
    transactions,
    rows: transactions,
    hasMore,
    roleTotals,
    summary,
    selectedPerson,
    ...summary,
    personBalances,
    transactionTypes: FINANCE_TRANSACTION_TYPES.map((t) => ({ ...t })),
    currencySymbol: '৳',
  };
}
