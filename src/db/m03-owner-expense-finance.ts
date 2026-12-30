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
    | 'invalid'
    | 'denied'
    | 'not-found'
    | 'conflict'
    | 'session-required'
    | 'insufficient-drawer';
  readonly message?: string;
  readonly id?: string;
  readonly name?: string;
  readonly roles?: string[];
  readonly itemStatus?: string;
  readonly expenseId?: string;
  readonly financeId?: string;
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
  readonly reference: string;
  readonly referenceNo: string;
  readonly notes: string;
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
): Promise<ResolvedOwnerOrStaffAuthContext | null> {
  return resolveOwnerOrStaffAuthContext(scope, token);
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

export async function addOwnerExpense(
  scope: OwnerOrStaffWriteScopeLike | null | undefined,
  {
    token,
    ownerSubject,
    payload,
  }: { readonly token?: unknown; readonly ownerSubject?: unknown; readonly payload?: unknown } = {},
): Promise<OwnerExpenseFinanceWriteOutcome> {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return { status: 'invalid', message: 'Invalid expense payload.' };
  }
  const rec = payload as Record<string, unknown>;
  const date = typeof rec.date === 'string' && DATE_RE.test(rec.date) ? rec.date : dhakaTodayIso();
  const categoryId = cleanText(rec.categoryId ?? '', 40);
  const categoryName = cleanText(rec.categoryName ?? rec.category, 120);
  const payeeId = cleanText(rec.payeeId ?? '', 40);
  const payeeName = cleanText(rec.payeeName ?? rec.payee ?? '', 120);
  const amountPaisa = parsePositivePaisa(rec.amount);
  const paymentMethod = normalizePaymentMethod(rec.paymentMethod);
  const bankAccountId = paymentMethod === 'Bank' ? cleanText(rec.bankAccountId ?? '', 40) : '';
  const reference = cleanText(rec.reference ?? '', 120);
  const notes = cleanText(rec.notes ?? '', 250);
  if (
    !categoryName ||
    amountPaisa === null ||
    categoryId === null ||
    payeeId === null ||
    payeeName === null ||
    bankAccountId === null ||
    reference === null ||
    notes === null
  ) {
    return { status: 'invalid', message: 'Valid expense category and positive amount are required.' };
  }
  if (paymentMethod === 'Bank' && !BANK_ID.test(bankAccountId)) {
    return {
      status: 'invalid',
      message: 'Valid active bank account is required for Bank expense.',
    };
  }
  const auth = await authContext(scope, token);
  if (!auth) return { status: 'denied' };
  let resolvedPayeeId = payeeId;
  if (isUnifiedPartyId(payeeId)) {
    const resolved = await resolvePartyRoleSourceId(auth.db, { id: payeeId, role: 'Payee' });
    if (resolved.status !== 'ok') {
      return { status: resolved.status, message: resolved.message };
    }
    resolvedPayeeId = resolved.sourceId;
  }
  const now = Date.now();
  const expenseId = nextOwnerRecordId('EXP-', now);
  const actorId = 'google:' + String(ownerSubject || 'owner');
  const desc = categoryName + (payeeName ? ' - ' + payeeName : '');
  const requireCashSession =
    paymentMethod === 'Cash' ? await isCashSessionRequired(auth.db) : false;

  const stmts: D1PreparedStatementLike[] = [];
  if (paymentMethod === 'Cash') {
    const hasCashBook = await hasTable(auth.db, 'owner_cash_book');
    const sessionCond = requireCashSession
      ? `AND EXISTS(SELECT 1 FROM owner_mvp_cash_sessions WHERE status='Open')`
      : '';
    stmts.push(
      auth.db
        .prepare(`
        INSERT INTO owner_expenses(
          expense_id, expense_date, category_id, category_name, payee_id, payee_name,
          amount_paisa, payment_method, bank_account_id, reference_text, notes_text,
          status, actor_id, created_at_ms, updated_at_ms
        )
        SELECT ?, ?, ?, ?, ?, ?, ?, 'Cash', '', ?, ?, 'Active', ?, ?, ?
        WHERE ${auth.sql}
          ${sessionCond}
        RETURNING expense_id
      `)
        .bind(
          expenseId,
          date,
          categoryId,
          categoryName,
          resolvedPayeeId,
          payeeName,
          amountPaisa,
          reference,
          notes,
          actorId,
          now,
          now,
          ...auth.bindings,
        ),
    );
    if (hasCashBook) {
      const cashEntryId = nextOwnerRecordId('CSH-', now);
      stmts.push(
        auth.db
          .prepare(`
          INSERT INTO owner_cash_book(
            entry_id, operation_id, cash_sequence, entry_date, source_module, source_id,
            debit_paisa, credit_paisa, description_text, notes_text, actor_id, created_at_ms
          )
          SELECT ?, NULL, s.sequence, ?, 'Expense', ?, ?, 0, ?, ?, ?, ?
          FROM owner_mvp_cash_sessions s
          WHERE s.status='Open' AND ${auth.sql}
            AND EXISTS(SELECT 1 FROM owner_expenses WHERE expense_id=?)
          ORDER BY s.sequence DESC LIMIT 1
        `)
          .bind(
            cashEntryId,
            date,
            expenseId,
            amountPaisa,
            desc,
            notes,
            actorId,
            now,
            ...auth.bindings,
            expenseId,
          ),
      );
    }
  } else {
    const bankEntryId = nextOwnerRecordId('BKE-', now);
    stmts.push(
      auth.db
        .prepare(`
        INSERT INTO owner_expenses(
          expense_id, expense_date, category_id, category_name, payee_id, payee_name,
          amount_paisa, payment_method, bank_account_id, reference_text, notes_text,
          status, actor_id, created_at_ms, updated_at_ms
        )
        SELECT ?, ?, ?, ?, ?, ?, ?, 'Bank', ?, ?, ?, 'Active', ?, ?, ?
        WHERE ${auth.sql}
          AND EXISTS(SELECT 1 FROM owner_bank_accounts WHERE account_id=? AND status='Active')
        RETURNING expense_id
      `)
        .bind(
          expenseId,
          date,
          categoryId,
          categoryName,
          resolvedPayeeId,
          payeeName,
          amountPaisa,
          bankAccountId,
          reference,
          notes,
          actorId,
          now,
          now,
          ...auth.bindings,
          bankAccountId,
        ),
      auth.db
        .prepare(`
        INSERT INTO owner_bank_book(
          entry_id, bank_account_id, entry_date, entry_type, debit_paisa, credit_paisa,
          reference_text, description_text, notes_text, actor_id, created_at_ms
        )
        SELECT ?, ?, ?, 'Expense', ?, 0, ?, ?, ?, ?, ?
        WHERE ${auth.sql} AND EXISTS(SELECT 1 FROM owner_expenses WHERE expense_id=?)
      `)
        .bind(
          bankEntryId,
          bankAccountId,
          date,
          amountPaisa,
          expenseId,
          desc,
          notes,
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
        .bind(amountPaisa, bankAccountId, ...auth.bindings, bankEntryId),
    );
  }
  stmts.push(auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings));

  let results: readonly D1QueryResultLike[];
  try {
    results = await auth.db.batch<D1QueryResultLike>(stmts);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err ?? '');
    if (/OWNER_CASH_INSUFFICIENT_DRAWER/.test(msg)) {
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
  if ((results[results.length - 1]?.results?.[0] as AllowedGateRow | undefined)?.allowed !== 1) {
    return { status: 'denied' };
  }
  if (!results[0]?.results?.length) {
    return paymentMethod === 'Cash'
      ? { status: 'session-required', message: 'Start Day before recording a Cash expense.' }
      : { status: 'conflict', message: 'Selected bank account is inactive or missing.' };
  }
  return { status: 'created', expenseId };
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
  readonly paymentMethod: string;
  readonly bankAccountId: string;
  readonly reference: string | null | undefined;
  readonly notes: string | null | undefined;
  readonly status: string;
} | null> {
  if (typeof expenseId !== 'string' || !ID_RE.test(expenseId)) {
    throw new TypeError('Invalid expense ID');
  }
  if (!db || typeof db.prepare !== 'function') return null;
  if (!(await hasTable(db, 'owner_expenses'))) return null;
  const r = await db
    .prepare(`
    SELECT expense_id, expense_date, category_id, category_name, payee_id, payee_name,
           amount_paisa, payment_method, bank_account_id, reference_text, notes_text, status
    FROM owner_expenses WHERE expense_id=? LIMIT 1
  `)
    .bind(expenseId)
    .first<ExpenseDbRow>();
  if (!r) return null;
  return {
    expenseId: r.expense_id,
    date: r.expense_date,
    categoryId: r.category_id,
    categoryName: r.category_name,
    payeeId: r.payee_id,
    payeeName: r.payee_name,
    amount: r.amount_paisa / 100,
    paymentMethod: r.payment_method,
    bankAccountId: r.bank_account_id,
    reference: r.reference_text,
    notes: r.notes_text,
    status: r.status,
  };
}

export async function updateOwnerExpense(
  scope: OwnerOrStaffWriteScopeLike | null | undefined,
  {
    token,
    ownerSubject,
    expenseId,
    payload,
  }: {
    readonly token?: unknown;
    readonly ownerSubject?: unknown;
    readonly expenseId?: unknown;
    readonly payload?: unknown;
  } = {},
): Promise<OwnerExpenseFinanceWriteOutcome> {
  if (typeof expenseId !== 'string' || !ID_RE.test(expenseId)) {
    return { status: 'invalid', message: 'Invalid expense ID.' };
  }
  const rec = asRecord(payload);
  const categoryName = cleanText(rec.categoryName ?? rec.category, 120);
  const amountPaisa = parsePositivePaisa(rec.amount);
  const notes = cleanText(rec.notes ?? '', 250);
  const reference = cleanText(rec.reference ?? '', 120);
  if (!categoryName || amountPaisa === null || notes === null || reference === null) {
    return { status: 'invalid', message: 'Valid category and positive amount are required.' };
  }
  const auth = await authContext(scope, token);
  if (!auth) return { status: 'denied' };

  const existing = await auth.db
    .prepare(`
    SELECT expense_id, expense_date, category_name, amount_paisa, payment_method, bank_account_id, status, updated_at_ms
    FROM owner_expenses WHERE expense_id=? LIMIT 1
  `)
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

  const oldAmount = Number(existing.amount_paisa);
  const oldMethod = existing.payment_method === 'Bank' ? 'Bank' : 'Cash';
  const oldBankId = oldMethod === 'Bank' ? String(existing.bank_account_id || '') : '';
  const newMethod =
    rec.paymentMethod !== undefined ? normalizePaymentMethod(rec.paymentMethod) : oldMethod;
  const rawNewBank =
    rec.bankAccountId !== undefined ? cleanText(rec.bankAccountId ?? '', 40) : oldBankId;
  const newBankId = newMethod === 'Bank' ? rawNewBank : '';
  if (newBankId === null || (newMethod === 'Bank' && !BANK_ID.test(newBankId))) {
    return {
      status: 'invalid',
      message: 'Valid active bank account is required for Bank expense.',
    };
  }

  const now = Math.max(Date.now(), Number(existing.updated_at_ms || 0) + 1);
  const actorId = 'google:' + String(ownerSubject || 'owner');
  const today = dhakaTodayIso(now);
  const hasCashBook = await hasTable(auth.db, 'owner_cash_book');

  const sameMethod = oldMethod === newMethod && oldBankId === newBankId;
  const amountDelta = amountPaisa - oldAmount;
  const movesCash =
    (sameMethod && newMethod === 'Cash' && amountDelta !== 0) ||
    (!sameMethod && (oldMethod === 'Cash' || newMethod === 'Cash'));
  const needsNewBankCheck = newMethod === 'Bank' && (!sameMethod || amountDelta !== 0);
  const requireCashSession = movesCash ? await isCashSessionRequired(auth.db) : false;

  const extraWhere: string[] = [];
  const extraBinds: unknown[] = [];
  if (movesCash && requireCashSession) {
    extraWhere.push(`AND EXISTS(SELECT 1 FROM owner_mvp_cash_sessions WHERE status='Open')`);
  }
  if (needsNewBankCheck) {
    extraWhere.push(`AND EXISTS(SELECT 1 FROM owner_bank_accounts WHERE account_id=? AND status='Active')`);
    extraBinds.push(newBankId);
  }

  const stmts: D1PreparedStatementLike[] = [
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
        categoryName,
        amountPaisa,
        newMethod,
        newBankId,
        reference,
        notes,
        now,
        expenseId,
        oldAmount,
        oldMethod,
        oldBankId,
        ...extraBinds,
        ...auth.bindings,
      ),
  ];

  const expUpdatedGuard = `EXISTS(SELECT 1 FROM owner_expenses WHERE expense_id=? AND updated_at_ms=?)`;
  const pushCashDelta = (debitPaisa: number, creditPaisa: number, desc: string): void => {
    if (!hasCashBook) return;
    const cshId = nextOwnerRecordId('CSH-', now);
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
        .bind(
          cshId,
          today,
          expenseId,
          debitPaisa,
          creditPaisa,
          desc,
          notes,
          actorId,
          now,
          ...auth.bindings,
          expenseId,
          now,
        ),
    );
  };
  const pushBankDelta = (bankId: string, debitPaisa: number, creditPaisa: number, desc: string): void => {
    const bkeId = nextOwnerRecordId('BKE-', now);
    const balDelta = creditPaisa - debitPaisa;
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
        .bind(
          bkeId,
          bankId,
          today,
          debitPaisa,
          creditPaisa,
          expenseId,
          desc,
          notes,
          actorId,
          now,
          ...auth.bindings,
          expenseId,
          now,
        ),
      auth.db
        .prepare(`
        UPDATE owner_bank_accounts
        SET current_balance_paisa = current_balance_paisa + ?
        WHERE account_id=? AND ${auth.sql}
          AND EXISTS(SELECT 1 FROM owner_bank_book WHERE entry_id=?)
      `)
        .bind(balDelta, bankId, ...auth.bindings, bkeId),
    );
  };

  if (sameMethod) {
    if (amountDelta > 0) {
      if (newMethod === 'Cash') {
        pushCashDelta(amountDelta, 0, 'Additional cash for expense update ' + expenseId);
      } else {
        pushBankDelta(newBankId, amountDelta, 0, 'Additional funds for expense update ' + expenseId);
      }
    } else if (amountDelta < 0) {
      const refund = -amountDelta;
      if (newMethod === 'Cash') {
        pushCashDelta(0, refund, 'Cash reversed from expense update ' + expenseId);
      } else {
        pushBankDelta(newBankId, 0, refund, 'Funds reversed from expense update ' + expenseId);
      }
    }
  } else {
    if (oldMethod === 'Cash') {
      pushCashDelta(0, oldAmount, 'Cash reversed from expense update ' + expenseId);
    } else {
      pushBankDelta(oldBankId, 0, oldAmount, 'Funds reversed from expense update ' + expenseId);
    }

    if (newMethod === 'Cash') {
      pushCashDelta(amountPaisa, 0, 'Additional cash for expense update ' + expenseId);
    } else {
      pushBankDelta(newBankId, amountPaisa, 0, 'Additional funds for expense update ' + expenseId);
    }
  }

  stmts.push(auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings));

  let results: readonly D1QueryResultLike[];
  try {
    results = await auth.db.batch<D1QueryResultLike>(stmts);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err ?? '');
    if (/OWNER_CASH_INSUFFICIENT_DRAWER/.test(msg)) {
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
  return { status: 'updated', expenseId };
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

export async function addOwnerFinanceTransaction(
  scope: OwnerOrStaffWriteScopeLike | null | undefined,
  {
    token,
    ownerSubject,
    payload,
  }: { readonly token?: unknown; readonly ownerSubject?: unknown; readonly payload?: unknown } = {},
): Promise<OwnerExpenseFinanceWriteOutcome> {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return { status: 'invalid', message: 'Invalid finance transaction payload.' };
  }
  const rec = payload as Record<string, unknown>;
  const rawPersonId = rec.personId;
  const roleType = rec.roleType;
  const txType = cleanText(rec.type ?? rec.txType, 80);
  const spec =
    txType && Object.hasOwn(FINANCE_TRANSACTION_SPECS, txType)
      ? FINANCE_TRANSACTION_SPECS[txType]
      : null;
  const amountPaisa = parsePositivePaisa(rec.amount);
  const date = typeof rec.date === 'string' && DATE_RE.test(rec.date) ? rec.date : dhakaTodayIso();
  const paymentMethod = spec?.isOpening ? 'Cash' : normalizePaymentMethod(rec.paymentMethod);
  const bankAccountId =
    !spec?.isOpening && paymentMethod === 'Bank' ? cleanText(rec.bankAccountId ?? '', 40) : '';
  const reference = cleanText(rec.reference ?? '', 120);
  const notes = cleanText(rec.notes ?? '', 250);
  if (
    typeof rawPersonId !== 'string' ||
    (!ID_RE.test(rawPersonId) && !isUnifiedPartyId(rawPersonId)) ||
    typeof roleType !== 'string' ||
    !FINANCE_ROLES.has(roleType) ||
    !spec ||
    spec.role !== roleType ||
    amountPaisa === null ||
    bankAccountId === null ||
    reference === null ||
    notes === null
  ) {
    return {
      status: 'invalid',
      message:
        'Valid personId, matching roleType, canonical transaction type, and positive amount are required.',
    };
  }
  if (!spec.isOpening && paymentMethod === 'Bank' && !BANK_ID.test(bankAccountId)) {
    return {
      status: 'invalid',
      message: 'Valid active bank account is required for Bank finance transaction.',
    };
  }
  const auth = await authContext(scope, token);
  if (!auth) return { status: 'denied' };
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
  const now = Date.now();
  const financeId = nextOwnerRecordId('FIN-', now);
  const actorId = 'google:' + String(ownerSubject || 'owner');
  const requireCashSession =
    !spec.isOpening && paymentMethod === 'Cash' ? await isCashSessionRequired(auth.db) : false;

  const personRoleGuard = `EXISTS(SELECT 1 FROM owner_finance_persons p
    WHERE p.person_id=? AND p.status='Active'
      AND EXISTS(SELECT 1 FROM json_each(p.roles_json) j WHERE j.value=?))`;

  const stmts: D1PreparedStatementLike[] = [];
  if (spec.isOpening) {
    stmts.push(
      auth.db
        .prepare(`
        INSERT INTO owner_finance_transactions(
          finance_id, tx_date, person_id, role_type, tx_type, amount_paisa,
          payment_method, bank_account_id, reference_text, notes_text,
          status, actor_id, created_at_ms, updated_at_ms
        )
        SELECT ?, ?, ?, ?, ?, ?, 'Cash', '', ?, ?, 'Active', ?, ?, ?
        WHERE ${auth.sql} AND ${personRoleGuard}
        RETURNING finance_id
      `)
        .bind(
          financeId,
          date,
          personId,
          roleType,
          txType,
          amountPaisa,
          reference,
          notes,
          actorId,
          now,
          now,
          ...auth.bindings,
          personId,
          roleType,
        ),
    );
  } else if (paymentMethod === 'Cash') {
    const hasCashBook = await hasTable(auth.db, 'owner_cash_book');
    const debitPaisa = spec.cashDirection === 'out' ? amountPaisa : 0;
    const creditPaisa = spec.cashDirection === 'in' ? amountPaisa : 0;
    const sessionCond = requireCashSession
      ? `AND EXISTS(SELECT 1 FROM owner_mvp_cash_sessions WHERE status='Open')`
      : '';
    stmts.push(
      auth.db
        .prepare(`
        INSERT INTO owner_finance_transactions(
          finance_id, tx_date, person_id, role_type, tx_type, amount_paisa,
          payment_method, bank_account_id, reference_text, notes_text,
          status, actor_id, created_at_ms, updated_at_ms
        )
        SELECT ?, ?, ?, ?, ?, ?, 'Cash', '', ?, ?, 'Active', ?, ?, ?
        WHERE ${auth.sql} AND ${personRoleGuard}
          ${sessionCond}
        RETURNING finance_id
      `)
        .bind(
          financeId,
          date,
          personId,
          roleType,
          txType,
          amountPaisa,
          reference,
          notes,
          actorId,
          now,
          now,
          ...auth.bindings,
          personId,
          roleType,
        ),
    );
    if (hasCashBook) {
      const cashEntryId = nextOwnerRecordId('CSH-', now);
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
  } else {
    const debitPaisa = spec.cashDirection === 'out' ? amountPaisa : 0;
    const creditPaisa = spec.cashDirection === 'in' ? amountPaisa : 0;
    const balDelta = creditPaisa - debitPaisa;
    const bankEntryId = nextOwnerRecordId('BKE-', now);
    stmts.push(
      auth.db
        .prepare(`
        INSERT INTO owner_finance_transactions(
          finance_id, tx_date, person_id, role_type, tx_type, amount_paisa,
          payment_method, bank_account_id, reference_text, notes_text,
          status, actor_id, created_at_ms, updated_at_ms
        )
        SELECT ?, ?, ?, ?, ?, ?, 'Bank', ?, ?, ?, 'Active', ?, ?, ?
        WHERE ${auth.sql} AND ${personRoleGuard}
          AND EXISTS(SELECT 1 FROM owner_bank_accounts WHERE account_id=? AND status='Active')
        RETURNING finance_id
      `)
        .bind(
          financeId,
          date,
          personId,
          roleType,
          txType,
          amountPaisa,
          bankAccountId,
          reference,
          notes,
          actorId,
          now,
          now,
          ...auth.bindings,
          personId,
          roleType,
          bankAccountId,
        ),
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
          bankAccountId,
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
        .bind(balDelta, bankAccountId, ...auth.bindings, bankEntryId),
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
      .bind(...auth.bindings, personId, personId, roleType, bankAccountId),
  );

  let results: readonly D1QueryResultLike[];
  try {
    results = await auth.db.batch<D1QueryResultLike>(stmts);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err ?? '');
    if (/OWNER_CASH_INSUFFICIENT_DRAWER/.test(msg)) {
      return {
        status: 'insufficient-drawer',
        message: 'Insufficient cash in active Cash Session drawer.',
      };
    }
    if (/OWNER_CASH_SESSION_REQUIRED/.test(msg)) {
      return {
        status: 'session-required',
        message: 'Start Day before recording a Cash finance transaction.',
      };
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
    if (!spec.isOpening && paymentMethod === 'Cash' && requireCashSession && gateRow.session_ok === 0) {
      return {
        status: 'session-required',
        message: 'Start Day before recording a Cash finance transaction.',
      };
    }
    if (!spec.isOpening && paymentMethod === 'Bank' && gateRow.bank_ok === 0) {
      return { status: 'conflict', message: 'Selected bank account is inactive or missing.' };
    }
    return { status: 'not-found' };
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

  const whereParts: string[] = [`t.status = 'Active'`];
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

  const listSql = `
    SELECT t.sequence, t.finance_id, t.tx_date, t.person_id, p.person_name, t.role_type, t.tx_type,
           t.amount_paisa, t.payment_method, t.bank_account_id, t.reference_text, t.notes_text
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
      const effect = spec ? spec.balanceEffect : 1;
      const signedPaisa = effect * r.amount_paisa;
      let pb = runningByPerson.get(r.person_id);
      if (!pb) {
        pb = { Owner: 0, Lender: 0, Borrower: 0 };
        runningByPerson.set(r.person_id, pb);
      }
      let balancePaisa = 0;
      if (r.role_type === 'Owner' || r.role_type === 'Lender' || r.role_type === 'Borrower') {
        pb[r.role_type] += signedPaisa;
        balancePaisa = pb[r.role_type];
      }
      const amount = r.amount_paisa / 100;
      const personName = r.person_name || r.person_id;
      const ref = r.reference_text || '';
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
        debit: spec && spec.cashDirection === 'out' ? amount : 0,
        credit: spec && spec.cashDirection === 'in' ? amount : 0,
        balance: balancePaisa / 100,
        paymentMethod: r.payment_method,
        bankAccountId: r.bank_account_id,
        reference: ref,
        referenceNo: ref,
        notes: r.notes_text || '',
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
