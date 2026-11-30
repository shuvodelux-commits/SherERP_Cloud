/**
 * SherERP Live Finance, Cash/Bank & Expenses Read Adapter
 * (`/api/owner/bank/accounts` + `/api/owner/finance/bootstrap` + `/api/owner/expenses/bootstrap`)
 * with Offline IndexedDB Snapshot Caching.
 *
 * - Uses HttpOnly cookie auth (`credentials: 'same-origin'`) with zero URL query parameters.
 * - Preserves all 6 distinct gross Finance buckets (`ownerCapital`, `ownerAdvance`,
 *   `outstandingLoan`, `lenderCredit`, `borrowerReceivable`, `borrowerCredit`) without
 *   cross-role netting.
 * - Persists verified online snapshots into IndexedDB (`snapshots['finance_workspace']`).
 * - Degrades gracefully when individual sub-endpoints are feature-gated (`404`).
 * - Fails closed on `401`/`403` without serving stale cached data.
 */
import {
  getBrowserOfflineDb,
  type SherErpOfflineDb,
} from './shererp-offline-db.ts';

export const FINANCE_SNAPSHOT_KEY = 'finance_workspace';

export interface SherErpBankAccount {
  readonly accountId: string;
  readonly accountName: string;
  readonly bankName: string;
  readonly accountType: string;
  readonly accountNumber: string;
  readonly balance: number;
  readonly status: string;
}

export interface SherErpFinanceSummary {
  readonly ownerCapital: number;
  readonly ownerAdvance: number;
  readonly outstandingLoan: number;
  readonly lenderCredit: number;
  readonly borrowerReceivable: number;
  readonly borrowerCredit: number;
}

export interface SherErpExpenseItem {
  readonly expenseId: string;
  readonly date: string;
  readonly category: string;
  readonly payee: string;
  readonly paymentMethod: string;
  readonly amount: number;
  readonly notes: string;
}

export interface SherErpFinancePayload {
  readonly accounts: readonly SherErpBankAccount[];
  readonly expenses: readonly SherErpExpenseItem[];
  readonly financeSummary: SherErpFinanceSummary;
  readonly accountsAvailable: boolean;
  readonly financeAvailable: boolean;
  readonly expensesAvailable: boolean;
  readonly totalBankBalance: number;
  readonly totalExpensesShown: number;
}

export type FinanceDataSource =
  | 'live'
  | 'offline-cache'
  | 'empty-offline'
  | 'unauthorized'
  | 'error';

export interface SherErpFinanceResult {
  readonly source: FinanceDataSource;
  readonly data: SherErpFinancePayload | null;
  readonly updatedAtMs: number | null;
  readonly error?: string;
}

export interface FetchSherErpFinanceOptions {
  readonly db?: SherErpOfflineDb;
  readonly fetchImpl?: typeof fetch;
  readonly isOnline?: () => boolean;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : value == null ? '' : String(value).trim();
}

function finiteNumber(value: unknown, fallback = 0): number {
  if (value === null || value === undefined || value === '') return fallback;
  const num = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(num) ? num : fallback;
}

function roundMoney(amount: number): number {
  return Math.round((Number.isFinite(amount) ? amount : 0) * 100) / 100;
}

export function normalizeSherErpBankAccounts(raw: unknown): SherErpBankAccount[] {
  const outer = asRecord(raw);
  const dataRec = asRecord(outer?.data);
  const rawList = Array.isArray(raw)
    ? raw
    : Array.isArray(dataRec?.accounts)
      ? (dataRec!.accounts as unknown[])
      : Array.isArray(outer?.accounts)
        ? (outer!.accounts as unknown[])
        : Array.isArray(outer?.data)
          ? (outer!.data as unknown[])
          : [];

  const accounts: SherErpBankAccount[] = [];
  const seen = new Set<string>();
  for (const entry of rawList) {
    const rec = asRecord(entry);
    if (!rec) continue;
    const accountId = asString(rec.bankAccountId ?? rec.accountId ?? rec.id);
    const accountName = asString(rec.accountName ?? rec.name ?? rec.bankName);
    if (!accountId && !accountName) continue;
    const resolvedId = accountId || accountName;
    if (seen.has(resolvedId)) continue;
    seen.add(resolvedId);

    const balance =
      rec.balance !== undefined && rec.balance !== null && rec.balance !== ''
        ? finiteNumber(rec.balance)
        : rec.currentBalance !== undefined && rec.currentBalance !== null && rec.currentBalance !== ''
          ? finiteNumber(rec.currentBalance)
          : rec.balancePaisa !== undefined
            ? finiteNumber(rec.balancePaisa) / 100
            : rec.balance_paisa !== undefined
              ? finiteNumber(rec.balance_paisa) / 100
              : 0;

    accounts.push({
      accountId: resolvedId,
      accountName: accountName || resolvedId,
      bankName: asString(rec.bankName ?? rec.bank_name),
      accountType: asString(rec.accountType ?? rec.type ?? rec.account_type) || 'Bank',
      accountNumber: asString(rec.accountNumber ?? rec.account_number),
      balance: roundMoney(balance),
      status: asString(rec.status) || 'Active',
    });
  }
  return accounts;
}

export function normalizeSherErpFinanceSummary(raw: unknown): SherErpFinanceSummary {
  const outer = asRecord(raw);
  const dataRec = asRecord(outer?.data) ?? outer ?? {};
  const summaryRec = asRecord(dataRec.summary) ?? asRecord(dataRec.financeSummary) ?? dataRec;

  return {
    ownerCapital: roundMoney(finiteNumber(summaryRec.ownerCapital)),
    ownerAdvance: roundMoney(finiteNumber(summaryRec.ownerAdvance)),
    outstandingLoan: roundMoney(finiteNumber(summaryRec.outstandingLoan)),
    lenderCredit: roundMoney(finiteNumber(summaryRec.lenderCredit)),
    borrowerReceivable: roundMoney(finiteNumber(summaryRec.borrowerReceivable)),
    borrowerCredit: roundMoney(finiteNumber(summaryRec.borrowerCredit)),
  };
}

export function normalizeSherErpExpenses(raw: unknown): SherErpExpenseItem[] {
  const outer = asRecord(raw);
  const dataRec = asRecord(outer?.data);
  const rawList = Array.isArray(raw)
    ? raw
    : Array.isArray(dataRec?.expenses)
      ? (dataRec!.expenses as unknown[])
      : Array.isArray(dataRec?.recentExpenses)
        ? (dataRec!.recentExpenses as unknown[])
        : Array.isArray(outer?.expenses)
          ? (outer!.expenses as unknown[])
          : Array.isArray(outer?.data)
            ? (outer!.data as unknown[])
            : [];

  const expenses: SherErpExpenseItem[] = [];
  for (const entry of rawList) {
    const rec = asRecord(entry);
    if (!rec) continue;
    const expenseId = asString(rec.expenseId ?? rec.expense_id ?? rec.id);
    const category = asString(rec.category ?? rec.categoryName ?? rec.category_name);
    if (!expenseId && !category) continue;

    const amount =
      rec.amount !== undefined && rec.amount !== null && rec.amount !== ''
        ? finiteNumber(rec.amount)
        : rec.amountPaisa !== undefined
          ? finiteNumber(rec.amountPaisa) / 100
          : rec.amount_paisa !== undefined
            ? finiteNumber(rec.amount_paisa) / 100
            : 0;

    expenses.push({
      expenseId: expenseId || `${category}-${expenses.length + 1}`,
      date: asString(rec.date ?? rec.expenseDate ?? rec.expense_date),
      category: category || 'General',
      payee: asString(rec.payee ?? rec.payeeName ?? rec.payee_name),
      paymentMethod: asString(rec.paymentMethod ?? rec.payment_method) || 'Cash',
      amount: roundMoney(amount),
      notes: asString(rec.notes ?? rec.description),
    });
  }
  return expenses;
}

function buildPayload(input: {
  accounts: readonly SherErpBankAccount[];
  expenses: readonly SherErpExpenseItem[];
  financeSummary: SherErpFinanceSummary;
  accountsAvailable: boolean;
  financeAvailable: boolean;
  expensesAvailable: boolean;
}): SherErpFinancePayload {
  const totalBankBalance = roundMoney(
    input.accounts
      .filter(a => a.status.toLowerCase() !== 'inactive')
      .reduce((sum, a) => sum + a.balance, 0),
  );
  const totalExpensesShown = roundMoney(
    input.expenses.reduce((sum, e) => sum + e.amount, 0),
  );
  return {
    accounts: input.accounts,
    expenses: input.expenses,
    financeSummary: input.financeSummary,
    accountsAvailable: input.accountsAvailable,
    financeAvailable: input.financeAvailable,
    expensesAvailable: input.expensesAvailable,
    totalBankBalance,
    totalExpensesShown,
  };
}

export async function fetchSherErpFinance(
  options: FetchSherErpFinanceOptions = {},
): Promise<SherErpFinanceResult> {
  const db = options.db ?? getBrowserOfflineDb();
  const fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
  const checkOnline =
    options.isOnline ?? (() => (typeof navigator === 'undefined' ? true : navigator.onLine !== false));

  const readCached = async (): Promise<SherErpFinanceResult> => {
    const cached = await db.getSnapshot<SherErpFinancePayload>(FINANCE_SNAPSHOT_KEY);
    if (cached && cached.data && typeof cached.data === 'object') {
      const payload = buildPayload({
        accounts: normalizeSherErpBankAccounts(cached.data.accounts ?? []),
        expenses: normalizeSherErpExpenses(cached.data.expenses ?? []),
        financeSummary: normalizeSherErpFinanceSummary(cached.data.financeSummary ?? {}),
        accountsAvailable: Boolean(cached.data.accountsAvailable),
        financeAvailable: Boolean(cached.data.financeAvailable),
        expensesAvailable: Boolean(cached.data.expensesAvailable),
      });
      return {
        source: 'offline-cache',
        data: payload,
        updatedAtMs: cached.updatedAtMs,
      };
    }
    return {
      source: 'empty-offline',
      data: null,
      updatedAtMs: null,
    };
  };

  if (!checkOnline()) {
    return readCached();
  }

  let accRes: Response | null = null;
  let finRes: Response | null = null;
  let expRes: Response | null = null;

  try {
    const reqInit: RequestInit = {
      method: 'GET',
      credentials: 'same-origin',
      headers: { Accept: 'application/json' },
    };
    [accRes, finRes, expRes] = await Promise.all([
      fetchImpl('/api/owner/bank/accounts', reqInit),
      fetchImpl('/api/owner/finance/bootstrap', reqInit),
      fetchImpl('/api/owner/expenses/bootstrap', reqInit),
    ]);
  } catch (err) {
    const cached = await readCached();
    if (cached.source === 'offline-cache') return cached;
    return {
      source: 'error',
      data: null,
      updatedAtMs: null,
      error: err instanceof Error ? err.message : 'Network error loading finance workspace',
    };
  }

  const responses = [accRes, finRes, expRes];
  if (responses.some(r => r && (r.status === 401 || r.status === 403))) {
    return {
      source: 'unauthorized',
      data: null,
      updatedAtMs: null,
      error: 'Session expired. Sign in again to load live finance & cash data.',
    };
  }

  const anyOk = responses.some(r => r && r.ok);
  if (!anyOk) {
    const cached = await readCached();
    if (cached.source === 'offline-cache') return cached;
    const statusList = responses.map(r => r?.status ?? 0).join('/');
    return {
      source: 'error',
      data: null,
      updatedAtMs: null,
      error: `Finance endpoints unavailable (HTTP ${statusList})`,
    };
  }

  let accounts: SherErpBankAccount[] = [];
  let accountsAvailable = false;
  if (accRes && accRes.ok) {
    try {
      accounts = normalizeSherErpBankAccounts(await accRes.json());
      accountsAvailable = true;
    } catch {
      accounts = [];
    }
  }

  let financeSummary = normalizeSherErpFinanceSummary({});
  let financeAvailable = false;
  if (finRes && finRes.ok) {
    try {
      financeSummary = normalizeSherErpFinanceSummary(await finRes.json());
      financeAvailable = true;
    } catch {
      financeSummary = normalizeSherErpFinanceSummary({});
    }
  }

  let expenses: SherErpExpenseItem[] = [];
  let expensesAvailable = false;
  if (expRes && expRes.ok) {
    try {
      expenses = normalizeSherErpExpenses(await expRes.json());
      expensesAvailable = true;
    } catch {
      expenses = [];
    }
  }

  const payload = buildPayload({
    accounts,
    expenses,
    financeSummary,
    accountsAvailable,
    financeAvailable,
    expensesAvailable,
  });

  const saved = await db.putSnapshot<SherErpFinancePayload>(FINANCE_SNAPSHOT_KEY, payload);
  return {
    source: 'live',
    data: payload,
    updatedAtMs: saved.updatedAtMs,
  };
}
