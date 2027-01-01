/**
 * Wave 1 · Lane 1: Unified Reactive Money Accounts Store (`CASH_DRAWER` + D1 `BNK-*` accounts).
 *
 * Pure TypeScript store with zero React runtime imports so Node unit suites (`W1-PR1-U01..U15`)
 * and React components (`useMoneyAccounts()` in `MoneyAccountPicker.tsx`) share one source of truth.
 *
 * Invariants:
 * - Hydrates BOTH legacy Title-Case D1 payloads (`'Bank Account ID'`, `'Account Name'`, ...)
 *   and canonical camelCase payloads identically, dropping zero valid rows.
 * - Preserves `'MFS'` <-> `'Mobile Banking'` round-trip without coercing to `'Bank'`,
 *   and preserves `'CashEquivalent'` and `'Other'`.
 * - Preserves negative OD bank balances without clamping to 0.
 * - Fresh live (`mode === 'shererp'`) shops contain `CASH_DRAWER` only and ZERO demo banks.
 * - Dropdown labels and outflow warnings NEVER leak exact bank/cash balance figures.
 * - Server-First writes insert zero ghost rows on failure.
 */
import { financeAccounts as seedDemoAccounts, type FinanceAccount } from './financeAccounts.ts';

export const CASH_DRAWER_ID = 'CASH_DRAWER' as const;

export const DEMO_BANK_IDS: readonly string[] = Object.freeze([
  'acc-dbl',
  'acc-brac',
  'acc-bkash',
  'acc-nagad',
]);

export type MoneyAccountsMode = 'shererp' | 'demo' | 'preview';

export type D1MoneyAccountType = 'Cash' | 'Bank' | 'MFS' | 'CashEquivalent' | 'Other';
export type UiMoneyAccountType =
  | 'Cash'
  | 'Petty Cash'
  | 'Bank'
  | 'Mobile Banking'
  | 'CashEquivalent'
  | 'Other';

export type MoneyAccountStatus = 'Active' | 'Inactive';

export type MoneyPaymentMethod =
  | 'Cash'
  | 'Bank'
  | 'Card'
  | 'bKash'
  | 'Nagad'
  | 'Mobile Banking';

export interface MoneyAccount {
  readonly id: string;
  readonly name: string;
  readonly type: UiMoneyAccountType;
  readonly d1Type: D1MoneyAccountType;
  readonly institution?: string;
  readonly number?: string;
  readonly balance: number;
  readonly openingBalance: number;
  readonly status: MoneyAccountStatus;
  readonly notes?: string;
  readonly lastActivity: string;
}

export interface MoneyAccountsSnapshot {
  readonly mode: MoneyAccountsMode;
  readonly accounts: readonly MoneyAccount[];
  readonly hydrated: boolean;
  readonly version: number;
}

export interface HydrateMoneyAccountsInput {
  readonly mode: MoneyAccountsMode;
  readonly rawBankAccounts: readonly unknown[];
  readonly cashDrawerBalance?: number;
  readonly cashDrawerName?: string;
}

export interface CreateMoneyAccountInput {
  readonly name: string;
  readonly institution?: string;
  readonly type: UiMoneyAccountType | D1MoneyAccountType;
  readonly number?: string;
  readonly openingBalance?: number;
  readonly notes?: string;
}

export interface UpdateMoneyAccountPatch {
  readonly name?: string;
  readonly institution?: string;
  readonly type?: UiMoneyAccountType | D1MoneyAccountType;
  readonly number?: string;
  readonly notes?: string;
}

export interface MoneyAccountServerPayload {
  readonly accountName: string;
  readonly bankName: string;
  readonly accountType: D1MoneyAccountType;
  readonly accountNumber: string;
  readonly openingBalance?: number;
  readonly notes: string;
}

export interface MoneyAccountTransportResponse {
  readonly ok: boolean;
  readonly status?: number;
  readonly message?: string;
  readonly code?: string;
  readonly data?: unknown;
}

export interface MoneyAccountMutationResult {
  readonly ok: boolean;
  readonly status?: number;
  readonly message?: string;
  readonly code?: string;
  readonly requiresConfirmation?: boolean;
  readonly account?: MoneyAccount;
}

export interface PaymentMethodAvailabilityEntry {
  readonly enabled: boolean;
  readonly count: number;
  readonly reason?: string;
}

export type PaymentMethodAvailabilityMap = Record<
  MoneyPaymentMethod,
  PaymentMethodAvailabilityEntry
>;

export type MoneyOutflowGuardCode =
  | 'OK'
  | 'BANK_OVERDRAFT_WARNING'
  | 'CASH_OVERDRAFT_CONFIRM_REQUIRED'
  | 'STAFF_CASH_OVERDRAFT_BLOCKED';

export interface MoneyOutflowGuardResult {
  readonly allowed: boolean;
  readonly requiresConfirm: boolean;
  readonly code: MoneyOutflowGuardCode;
  readonly warning?: string;
}

export type SherErpInvalidationDomain =
  | 'bank'
  | 'cash'
  | 'parties'
  | 'dashboard'
  | 'sales'
  | 'purchases'
  | 'expenses'
  | 'cheques'
  | 'vendors'
  | 'installments'
  | 'settings';

export type SherErpDomainRefresher = (
  domains: readonly SherErpInvalidationDomain[],
) => Promise<void> | void;

export interface InvalidateDomainsResult {
  readonly ok: boolean;
  readonly domains: readonly SherErpInvalidationDomain[];
  readonly error?: string;
}

const hasOwn = (obj: Record<string, unknown>, key: string): boolean =>
  Object.prototype.hasOwnProperty.call(obj, key);

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function readTrimmedString(obj: Record<string, unknown>, keys: readonly string[]): string {
  for (const key of keys) {
    if (!hasOwn(obj, key)) continue;
    const raw = obj[key];
    if (typeof raw === 'string') {
      const trimmed = raw.trim();
      if (trimmed) return trimmed;
    }
  }
  return '';
}

function parseStrictFiniteNumber(
  raw: unknown,
): { readonly present: boolean; readonly valid: boolean; readonly value: number } {
  if (raw === undefined || raw === null || raw === '') {
    return { present: false, valid: true, value: 0 };
  }
  if (typeof raw === 'number') {
    return Number.isFinite(raw)
      ? { present: true, valid: true, value: raw }
      : { present: true, valid: false, value: 0 };
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return { present: false, valid: true, value: 0 };
    const parsed = Number(trimmed);
    return Number.isFinite(parsed)
      ? { present: true, valid: true, value: parsed }
      : { present: true, valid: false, value: 0 };
  }
  return { present: true, valid: false, value: 0 };
}

function readStrictMoneyField(
  obj: Record<string, unknown>,
  keys: readonly string[],
): { readonly present: boolean; readonly valid: boolean; readonly value: number } {
  for (const key of keys) {
    if (!hasOwn(obj, key)) continue;
    return parseStrictFiniteNumber(obj[key]);
  }
  return { present: false, valid: true, value: 0 };
}

export function toD1MoneyAccountType(raw: unknown): D1MoneyAccountType {
  if (typeof raw !== 'string') return 'Bank';
  const trimmed = raw.trim();
  const lower = trimmed.toLowerCase();
  if (
    lower === 'mfs' ||
    lower === 'mobile banking' ||
    lower === 'mobile_banking' ||
    lower === 'bkash' ||
    lower === 'nagad' ||
    lower === 'rocket'
  ) {
    return 'MFS';
  }
  if (lower === 'cashequivalent' || lower === 'cash equivalent' || lower === 'cash_equivalent') {
    return 'CashEquivalent';
  }
  if (lower === 'other') return 'Other';
  if (lower === 'cash' || lower === 'petty cash') return 'Cash';
  return 'Bank';
}

export function toUiMoneyAccountType(raw: unknown): UiMoneyAccountType {
  if (typeof raw !== 'string') return 'Bank';
  const trimmed = raw.trim();
  const lower = trimmed.toLowerCase();
  if (lower === 'petty cash') return 'Petty Cash';
  const d1 = toD1MoneyAccountType(trimmed);
  if (d1 === 'MFS') return 'Mobile Banking';
  if (d1 === 'CashEquivalent') return 'CashEquivalent';
  if (d1 === 'Other') return 'Other';
  if (d1 === 'Cash') return 'Cash';
  return 'Bank';
}

function makeCashDrawerAccount(balance: number, name = 'Cash counter'): MoneyAccount {
  const safeBalance = Number.isFinite(balance) ? balance : 0;
  return Object.freeze({
    id: CASH_DRAWER_ID,
    name,
    type: 'Cash',
    d1Type: 'Cash',
    balance: safeBalance,
    openingBalance: safeBalance,
    status: 'Active',
    lastActivity: 'Live',
  });
}

function convertDemoAccount(acc: FinanceAccount): MoneyAccount {
  const d1Type = toD1MoneyAccountType(acc.type);
  const uiType = toUiMoneyAccountType(acc.type);
  return Object.freeze({
    id: acc.id,
    name: acc.name,
    type: uiType,
    d1Type,
    institution: acc.institution,
    number: acc.number,
    balance: Number.isFinite(acc.balance) ? acc.balance : 0,
    openingBalance: Number.isFinite(acc.openingBalance) ? acc.openingBalance : 0,
    status: acc.status === 'Inactive' ? 'Inactive' : 'Active',
    lastActivity: acc.lastActivity || 'Preview',
  });
}

/**
 * Normalizes a single D1 bank account row from EITHER legacy Title-Case keys
 * (`'Bank Account ID'`, `'Account Name'`, `'Account Type'`, `'Current Balance'`, ...)
 * OR canonical camelCase keys (`bankAccountId`, `accountName`, `accountType`, `currentBalance`, ...).
 * Returns `null` for malformed rows (missing ID, blank name, or non-finite balance).
 */
export function normalizeBankAccountRow(raw: unknown): MoneyAccount | null {
  const row = asRecord(raw);
  if (!row) return null;

  const id = readTrimmedString(row, ['Bank Account ID', 'bankAccountId', 'accountId', 'account_id', 'id']);
  const name = readTrimmedString(row, ['Account Name', 'accountName', 'account_name', 'name']);
  if (!id || !name) return null;

  const currentField = readStrictMoneyField(row, [
    'Current Balance',
    'currentBalance',
    'current_balance',
    'balance',
  ]);
  if (!currentField.valid) return null;

  const openingField = readStrictMoneyField(row, [
    'Opening Balance',
    'openingBalance',
    'opening_balance',
  ]);
  if (!openingField.valid) return null;

  const rawType = readTrimmedString(row, ['Account Type', 'accountType', 'account_type', 'type']);
  const d1Type = toD1MoneyAccountType(rawType || 'Bank');
  const uiType = toUiMoneyAccountType(rawType || 'Bank');

  const institution = readTrimmedString(row, ['Bank Name', 'bankName', 'bank_name', 'institution']);
  const number = readTrimmedString(row, ['Account Number', 'accountNumber', 'account_number', 'number']);
  const notes = readTrimmedString(row, ['Notes', 'notes']);
  const rawStatus = readTrimmedString(row, ['Status', 'status']);
  const status: MoneyAccountStatus = rawStatus.toUpperCase() === 'INACTIVE' ? 'Inactive' : 'Active';
  const lastActivity = readTrimmedString(row, ['lastActivity', 'updatedAt']) || 'Live';

  const balance = currentField.present ? currentField.value : openingField.value;
  const openingBalance = openingField.present ? openingField.value : balance;

  const normalized: MoneyAccount = {
    id,
    name,
    type: uiType,
    d1Type,
    ...(institution ? { institution } : {}),
    ...(number ? { number } : {}),
    balance,
    openingBalance,
    status,
    ...(notes ? { notes } : {}),
    lastActivity,
  };
  return Object.freeze(normalized);
}

function buildDemoAccounts(): readonly MoneyAccount[] {
  return Object.freeze(seedDemoAccounts.map(convertDemoAccount));
}

let snapshot: MoneyAccountsSnapshot = Object.freeze({
  mode: 'preview',
  accounts: buildDemoAccounts(),
  hydrated: false,
  version: 0,
});

const listeners = new Set<() => void>();

function commitSnapshot(next: MoneyAccountsSnapshot): MoneyAccountsSnapshot {
  snapshot = Object.freeze(next);
  listeners.forEach((listener) => {
    try {
      listener();
    } catch {
      /* isolate subscriber errors */
    }
  });
  return snapshot;
}

export function getMoneyAccountsSnapshot(): MoneyAccountsSnapshot {
  return snapshot;
}

export function subscribeMoneyAccounts(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function resetMoneyAccountsStore(mode: MoneyAccountsMode = 'preview'): MoneyAccountsSnapshot {
  if (mode === 'shererp') {
    return commitSnapshot({
      mode: 'shererp',
      accounts: Object.freeze([makeCashDrawerAccount(0)]),
      hydrated: false,
      version: snapshot.version + 1,
    });
  }
  return commitSnapshot({
    mode,
    accounts: buildDemoAccounts(),
    hydrated: true,
    version: snapshot.version + 1,
  });
}

export function hydrateMoneyAccounts(input: HydrateMoneyAccountsInput): MoneyAccountsSnapshot {
  const { mode, rawBankAccounts, cashDrawerBalance = 0, cashDrawerName = 'Cash counter' } = input;
  if (mode !== 'shererp') {
    if (Array.isArray(rawBankAccounts) && rawBankAccounts.length > 0) {
      const normalized: MoneyAccount[] = [];
      const seen = new Set<string>();
      for (const raw of rawBankAccounts) {
        const parsed = normalizeBankAccountRow(raw);
        if (!parsed || seen.has(parsed.id)) continue;
        seen.add(parsed.id);
        normalized.push(parsed);
      }
      if (normalized.length > 0) {
        return commitSnapshot({
          mode,
          accounts: Object.freeze(normalized),
          hydrated: true,
          version: snapshot.version + 1,
        });
      }
    }
    return resetMoneyAccountsStore(mode);
  }

  const nextAccounts: MoneyAccount[] = [makeCashDrawerAccount(cashDrawerBalance, cashDrawerName)];
  const seenIds = new Set<string>([CASH_DRAWER_ID]);
  const demoIdSet = new Set<string>(DEMO_BANK_IDS);

  if (Array.isArray(rawBankAccounts)) {
    for (const raw of rawBankAccounts) {
      const parsed = normalizeBankAccountRow(raw);
      if (!parsed) continue;
      if (seenIds.has(parsed.id) || demoIdSet.has(parsed.id)) continue;
      seenIds.add(parsed.id);
      nextAccounts.push(parsed);
    }
  }

  return commitSnapshot({
    mode: 'shererp',
    accounts: Object.freeze(nextAccounts),
    hydrated: true,
    version: snapshot.version + 1,
  });
}

/**
 * Updates only the reactive `CASH_DRAWER` balance while preserving all hydrated
 * `BNK-*` bank/MFS accounts untouched (used by coalesced `'cash'` / `'dashboard'` refreshes).
 */
export function updateCashDrawerBalance(nextBalance: number): MoneyAccountsSnapshot {
  if (!Number.isFinite(nextBalance)) return snapshot;
  const rounded = Math.round(nextBalance * 100) / 100;
  const existingCash = snapshot.accounts.find((a) => a.id === CASH_DRAWER_ID);
  const nextCash = existingCash
    ? Object.freeze({ ...existingCash, balance: rounded })
    : makeCashDrawerAccount(rounded);
  const nextAccounts = existingCash
    ? snapshot.accounts.map((a) => (a.id === CASH_DRAWER_ID ? nextCash : a))
    : [nextCash, ...snapshot.accounts];
  return commitSnapshot({
    ...snapshot,
    accounts: Object.freeze(nextAccounts),
    version: snapshot.version + 1,
  });
}

export function resolveMoneyAccountById(
  id: string | null | undefined,
  accounts: readonly MoneyAccount[] = snapshot.accounts,
): MoneyAccount | undefined {
  if (!id || typeof id !== 'string') return undefined;
  return accounts.find((account) => account.id === id);
}

/**
 * Server-First Bank/MFS Account creation.
 * Normalizes `'Mobile Banking'` -> `'MFS'` on the wire and inserts ZERO ghost accounts on error.
 */
export async function createMoneyAccountServerFirst(
  input: CreateMoneyAccountInput,
  transport: (payload: MoneyAccountServerPayload) => Promise<MoneyAccountTransportResponse>,
): Promise<MoneyAccountMutationResult> {
  const name = typeof input.name === 'string' ? input.name.trim() : '';
  if (!name) {
    return { ok: false, status: 400, message: 'Account name is required.' };
  }
  const opening = input.openingBalance ?? 0;
  if (!Number.isFinite(opening)) {
    return { ok: false, status: 400, message: 'Opening balance must be a valid number.' };
  }

  const payload: MoneyAccountServerPayload = {
    accountName: name,
    bankName: typeof input.institution === 'string' ? input.institution.trim() : '',
    accountType: toD1MoneyAccountType(input.type),
    accountNumber: typeof input.number === 'string' ? input.number.trim() : '',
    openingBalance: opening,
    notes: typeof input.notes === 'string' ? input.notes.trim() : '',
  };

  let response: MoneyAccountTransportResponse;
  try {
    response = await transport(payload);
  } catch (err) {
    return {
      ok: false,
      status: 0,
      message: err instanceof Error ? err.message : 'Could not reach server to create account.',
    };
  }

  if (!response || !response.ok) {
    return {
      ok: false,
      status: response?.status ?? 500,
      code: response?.code,
      message: response?.message || 'Could not create money account.',
    };
  }

  const dataRecord = asRecord(response.data) ?? {};
  const mergedRaw: Record<string, unknown> = {
    bankName: payload.bankName,
    accountName: payload.accountName,
    accountType: payload.accountType,
    accountNumber: payload.accountNumber,
    openingBalance: payload.openingBalance,
    currentBalance: payload.openingBalance,
    status: 'Active',
    notes: payload.notes,
    ...dataRecord,
  };
  const created = normalizeBankAccountRow(mergedRaw);
  if (!created) {
    return {
      ok: false,
      status: 502,
      message: 'Server returned an invalid bank account payload.',
    };
  }

  const nextAccounts = snapshot.accounts.some((a) => a.id === created.id)
    ? snapshot.accounts.map((a) => (a.id === created.id ? created : a))
    : [...snapshot.accounts, created];

  commitSnapshot({
    ...snapshot,
    accounts: Object.freeze(nextAccounts),
    hydrated: true,
    version: snapshot.version + 1,
  });

  return { ok: true, status: response.status ?? 201, account: created };
}

/**
 * Server-First Bank/MFS Account edit. Propagates immediately to all subscribers on 200 OK.
 */
export async function updateMoneyAccountServerFirst(
  accountId: string,
  patch: UpdateMoneyAccountPatch,
  transport: (payload: MoneyAccountServerPayload & { readonly id: string }) => Promise<MoneyAccountTransportResponse>,
): Promise<MoneyAccountMutationResult> {
  const existing = resolveMoneyAccountById(accountId);
  if (!existing) {
    return { ok: false, status: 404, message: 'Account not found.' };
  }

  const nextName = patch.name !== undefined ? patch.name.trim() : existing.name;
  if (!nextName) {
    return { ok: false, status: 400, message: 'Account name is required.' };
  }

  const nextD1Type = patch.type !== undefined ? toD1MoneyAccountType(patch.type) : existing.d1Type;
  const nextUiType = patch.type !== undefined ? toUiMoneyAccountType(patch.type) : existing.type;
  const nextInstitution =
    patch.institution !== undefined ? patch.institution.trim() : existing.institution ?? '';
  const nextNumber = patch.number !== undefined ? patch.number.trim() : existing.number ?? '';
  const nextNotes = patch.notes !== undefined ? patch.notes.trim() : existing.notes ?? '';

  const payload = {
    id: accountId,
    accountName: nextName,
    bankName: nextInstitution,
    accountType: nextD1Type,
    accountNumber: nextNumber,
    notes: nextNotes,
  };

  let response: MoneyAccountTransportResponse;
  try {
    response = await transport(payload);
  } catch (err) {
    return {
      ok: false,
      status: 0,
      message: err instanceof Error ? err.message : 'Could not update account.',
    };
  }

  if (!response || !response.ok) {
    return {
      ok: false,
      status: response?.status ?? 500,
      code: response?.code,
      message: response?.message || 'Could not update money account.',
    };
  }

  const updated: MoneyAccount = Object.freeze({
    ...existing,
    name: nextName,
    type: nextUiType,
    d1Type: nextD1Type,
    institution: nextInstitution || undefined,
    number: nextNumber || undefined,
    notes: nextNotes || undefined,
  });

  commitSnapshot({
    ...snapshot,
    accounts: Object.freeze(snapshot.accounts.map((a) => (a.id === accountId ? updated : a))),
    version: snapshot.version + 1,
  });

  return { ok: true, status: response.status ?? 200, account: updated };
}

/**
 * Server-First Deactivate / Reactivate with mandatory confirmation on non-zero balance deactivation.
 */
export async function setMoneyAccountStatusServerFirst(
  accountId: string,
  nextStatus: MoneyAccountStatus,
  transport: (payload: {
    readonly id: string;
    readonly status: MoneyAccountStatus;
  }) => Promise<MoneyAccountTransportResponse>,
  options: { readonly confirmNonZeroDeactivate?: boolean } = {},
): Promise<MoneyAccountMutationResult> {
  const existing = resolveMoneyAccountById(accountId);
  if (!existing) {
    return { ok: false, status: 404, message: 'Account not found.' };
  }
  if (existing.id === CASH_DRAWER_ID) {
    return { ok: false, status: 400, message: 'Cash drawer cannot be deactivated.' };
  }
  if (
    nextStatus === 'Inactive' &&
    existing.balance !== 0 &&
    !options.confirmNonZeroDeactivate
  ) {
    return {
      ok: false,
      status: 409,
      requiresConfirmation: true,
      code: 'NON_ZERO_BALANCE_DEACTIVATE_CONFIRM',
      message:
        'This account has a non-zero balance. Confirm before setting it Inactive.',
    };
  }

  let response: MoneyAccountTransportResponse;
  try {
    response = await transport({ id: accountId, status: nextStatus });
  } catch (err) {
    return {
      ok: false,
      status: 0,
      message: err instanceof Error ? err.message : 'Could not update account status.',
    };
  }

  if (!response || !response.ok) {
    return {
      ok: false,
      status: response?.status ?? 500,
      code: response?.code,
      message: response?.message || 'Could not update account status.',
    };
  }

  const updated: MoneyAccount = Object.freeze({
    ...existing,
    status: nextStatus,
  });

  commitSnapshot({
    ...snapshot,
    accounts: Object.freeze(snapshot.accounts.map((a) => (a.id === accountId ? updated : a))),
    version: snapshot.version + 1,
  });

  return { ok: true, status: response.status ?? 200, account: updated };
}

function isMfsAccount(account: MoneyAccount): boolean {
  return account.d1Type === 'MFS' || account.type === 'Mobile Banking';
}

function isBankAccount(account: MoneyAccount): boolean {
  return account.d1Type === 'Bank' && account.type === 'Bank';
}

function isCashAccount(account: MoneyAccount): boolean {
  return (
    account.id === CASH_DRAWER_ID ||
    account.d1Type === 'Cash' ||
    account.type === 'Cash' ||
    account.type === 'Petty Cash'
  );
}

function matchesProviderHint(account: MoneyAccount, provider: 'bkash' | 'nagad'): boolean {
  const haystack = `${account.institution ?? ''} ${account.name}`.toLowerCase();
  return haystack.includes(provider);
}

/**
 * Strict type filtering + provider sorting:
 * - `Cash` -> active Cash drawer
 * - `Bank` / `Card` -> active `Bank` accounts only
 * - `bKash` -> active `MFS` accounts with bKash accounts sorted to top
 * - `Nagad` -> active `MFS` accounts with Nagad accounts sorted to top
 * - `Mobile Banking` -> all active `MFS` accounts
 */
export function filterMoneyAccountsForMethod(
  accounts: readonly MoneyAccount[],
  method: MoneyPaymentMethod,
): MoneyAccount[] {
  const active = accounts.filter((account) => account.status === 'Active');

  if (method === 'Cash') {
    const cashList = active.filter(isCashAccount);
    return cashList.sort((a, b) => (a.id === CASH_DRAWER_ID ? -1 : b.id === CASH_DRAWER_ID ? 1 : 0));
  }

  if (method === 'Bank' || method === 'Card') {
    return active.filter(isBankAccount);
  }

  const mfsList = active.filter(isMfsAccount);
  if (method === 'bKash') {
    return [...mfsList].sort((a, b) => {
      const aMatch = matchesProviderHint(a, 'bkash') ? 0 : 1;
      const bMatch = matchesProviderHint(b, 'bkash') ? 0 : 1;
      return aMatch - bMatch;
    });
  }
  if (method === 'Nagad') {
    return [...mfsList].sort((a, b) => {
      const aMatch = matchesProviderHint(a, 'nagad') ? 0 : 1;
      const bMatch = matchesProviderHint(b, 'nagad') ? 0 : 1;
      return aMatch - bMatch;
    });
  }
  return mfsList;
}

/**
 * Computes zero-account disable state across all payment methods.
 * - `Cash` is always enabled.
 * - `Bank` / `Card` disabled when 0 active `Bank` accounts exist.
 * - `bKash` / `Nagad` / `Mobile Banking` disabled when 0 active `MFS` accounts exist.
 */
export function getPaymentMethodAvailability(
  accounts: readonly MoneyAccount[],
): PaymentMethodAvailabilityMap {
  const cashCount = filterMoneyAccountsForMethod(accounts, 'Cash').length;
  const bankCount = filterMoneyAccountsForMethod(accounts, 'Bank').length;
  const mfsCount = filterMoneyAccountsForMethod(accounts, 'Mobile Banking').length;

  const bankEntry: PaymentMethodAvailabilityEntry =
    bankCount > 0
      ? { enabled: true, count: bankCount }
      : { enabled: false, count: 0, reason: 'Add an active Bank account in Finance first.' };

  const mfsEntry: PaymentMethodAvailabilityEntry =
    mfsCount > 0
      ? { enabled: true, count: mfsCount }
      : {
          enabled: false,
          count: 0,
          reason: 'Add an active Mobile Banking (bKash/Nagad) account in Finance first.',
        };

  return {
    Cash: { enabled: true, count: Math.max(1, cashCount) },
    Bank: bankEntry,
    Card: bankEntry,
    bKash: mfsEntry,
    Nagad: mfsEntry,
    'Mobile Banking': mfsEntry,
  };
}

/**
 * Privacy-safe dropdown option label: NEVER includes balance or currency amounts.
 */
export function formatMoneyAccountOptionLabel(
  account: Pick<MoneyAccount, 'id' | 'name' | 'institution' | 'number'>,
  candidates: readonly Pick<MoneyAccount, 'id' | 'name' | 'institution' | 'number'>[],
): string {
  const normalizedTarget = account.name.trim().toLocaleLowerCase();
  const sameName = candidates.filter(
    (candidate) => candidate.name.trim().toLocaleLowerCase() === normalizedTarget,
  );
  if (sameName.length < 2) return account.name;

  const numbers = sameName.map((c) => c.number?.trim() ?? '');
  if (numbers.every(Boolean) && new Set(numbers).size === sameName.length) {
    return `${account.name} · ${account.number?.trim()}`;
  }

  const institutions = sameName.map((c) => c.institution?.trim() ?? '');
  if (institutions.every(Boolean) && new Set(institutions).size === sameName.length) {
    return `${account.name} · ${account.institution?.trim()}`;
  }

  const shortIds = sameName.map((c) => c.id.slice(-4));
  const suffix = new Set(shortIds).size === sameName.length ? account.id.slice(-4) : account.id;
  return `${account.name} · ${suffix}`;
}

/**
 * Privacy-safe outflow overdraft guard (Rule #2 & #8):
 * - Bank/MFS: allows negative balance with generic bilingual warning (never leaks exact balance).
 * - Cash Drawer: Staff strictly blocked; Owner/Admin gets explicit confirm gate (never leaks exact balance).
 */
export function evaluateMoneyOutflowGuard(params: {
  readonly account: MoneyAccount | null | undefined;
  readonly amount: number;
  readonly actorRole?: string;
}): MoneyOutflowGuardResult {
  const { account, amount, actorRole = 'staff' } = params;
  if (!account || !Number.isFinite(amount) || amount <= 0) {
    return { allowed: true, requiresConfirm: false, code: 'OK' };
  }

  if (account.balance - amount >= 0) {
    return { allowed: true, requiresConfirm: false, code: 'OK' };
  }

  if (isCashAccount(account)) {
    const normalizedRole = String(actorRole || '').trim().toLowerCase();
    const isOwnerOrAdmin =
      normalizedRole === 'owner' ||
      normalizedRole === 'admin' ||
      normalizedRole === 'administrator' ||
      normalizedRole === 'super_admin';
    if (isOwnerOrAdmin) {
      return {
        allowed: true,
        requiresConfirm: true,
        code: 'CASH_OVERDRAFT_CONFIRM_REQUIRED',
        warning:
          'ক্যাশ ড্রয়ারের ব্যালেন্স মাইনাস হবে — নিশ্চিত করতে অনুমোদন দিন / Cash drawer balance will go negative — confirm to proceed.',
      };
    }
    return {
      allowed: false,
      requiresConfirm: false,
      code: 'STAFF_CASH_OVERDRAFT_BLOCKED',
      warning:
        'ক্যাশ ড্রয়ারে পর্যাপ্ত ব্যালেন্স নেই — স্টাফরা ক্যাশ মাইনাস করতে পারবেন না / Insufficient cash drawer funds — staff cannot overdraft cash.',
    };
  }

  return {
    allowed: true,
    requiresConfirm: false,
    code: 'BANK_OVERDRAFT_WARNING',
    warning: 'ব্যালেন্স মাইনাস হবে / Balance will go negative.',
  };
}

// ---------------------------------------------------------------------------
// Coalesced post-write invalidation bus (`invalidateSherErpDomains`)
// ---------------------------------------------------------------------------

let domainRefresher: SherErpDomainRefresher | null = null;
let pendingDomains = new Set<SherErpInvalidationDomain>();
let flushScheduled = false;
let activeFlushPromise: Promise<InvalidateDomainsResult> | null = null;
let waiters: Array<(res: InvalidateDomainsResult) => void> = [];

export function registerSherErpDomainRefresher(
  refresher: SherErpDomainRefresher | null,
): void {
  domainRefresher = refresher;
}

async function drainInvalidationQueue(): Promise<void> {
  flushScheduled = false;
  while (pendingDomains.size > 0) {
    const batch = Array.from(pendingDomains);
    const batchWaiters = waiters;
    pendingDomains = new Set<SherErpInvalidationDomain>();
    waiters = [];

    let result: InvalidateDomainsResult;
    if (!domainRefresher) {
      result = { ok: true, domains: batch };
    } else {
      try {
        await domainRefresher(batch);
        result = { ok: true, domains: batch };
      } catch (err) {
        result = {
          ok: false,
          domains: batch,
          error: err instanceof Error ? err.message : 'Refresh failed.',
        };
      }
    }

    for (const resolve of batchWaiters) {
      resolve(result);
    }
  }
  activeFlushPromise = null;
}

export function invalidateSherErpDomains(
  domains: readonly SherErpInvalidationDomain[],
): Promise<InvalidateDomainsResult> {
  for (const domain of domains) {
    pendingDomains.add(domain);
  }
  if (pendingDomains.size === 0) {
    return Promise.resolve({ ok: true, domains: [] });
  }

  return new Promise<InvalidateDomainsResult>((resolve) => {
    waiters.push(resolve);
    if (!flushScheduled && !activeFlushPromise) {
      flushScheduled = true;
      queueMicrotask(() => {
        if (!activeFlushPromise) {
          activeFlushPromise = drainInvalidationQueue().then(() => ({
            ok: true,
            domains: [],
          }));
        }
      });
    }
  });
}
