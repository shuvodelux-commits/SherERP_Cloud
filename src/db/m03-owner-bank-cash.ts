/**
 * M03/M08 Owner Bank Accounts, Bank Transfers, Bank Ledger & Cash Reconciliation D1 adapter
 * (M13-DB4 TypeScript + Wave 1 Lane 2 Bank & Cash Core / Migration 0044).
 * Exact integer paisa accounting with SQL-time shop_identity + Owner/Staff session checks.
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
import { nextOwnerRecordId, nextOwnerRecordSuffix } from './m03-owner-record-id.ts';

export interface OwnerBankAccountRecord {
  readonly 'Bank Account ID': string;
  readonly 'Account Name': string;
  readonly 'Bank Name': string;
  readonly 'Account Type': string;
  readonly 'Account Number': string;
  readonly 'Opening Balance': number;
  readonly 'Current Balance': number;
  readonly Status: string;
  readonly Notes: string;
  readonly id: string;
  readonly bankAccountId: string;
  readonly accountName: string;
  readonly bankName: string;
  readonly accountType: string;
  readonly accountNumber: string;
  readonly openingBalance: number;
  readonly currentBalance: number;
  readonly balance: number;
  readonly status: string;
  readonly notes: string;
}

export interface OwnerBankAccountsBootstrapResult {
  readonly accounts: OwnerBankAccountRecord[];
  readonly bankAccounts: OwnerBankAccountRecord[];
  readonly currencySymbol: '৳';
  readonly totalBalance: number;
}

export interface BankManualEntryTypeOption {
  readonly key: string;
  readonly label: string;
  readonly direction: 'debit' | 'credit' | 'either';
  readonly contra: 'cash' | null;
}

export interface OwnerBankLedgerBootstrapResult {
  readonly accounts: {
    readonly id: string;
    readonly name: string;
    readonly bankName: string;
    readonly currentBalance: number;
    readonly type: string;
  }[];
  readonly entryTypes: BankManualEntryTypeOption[];
  readonly currencySymbol: '৳';
  readonly defaultFrom: string;
  readonly defaultTo: string;
}

export interface OwnerSalesBankAccountItem {
  readonly id: string;
  readonly name: string;
  readonly bankName: string;
  readonly currentBalance: number;
}

export interface OwnerBankTransferRecord {
  readonly transferId: string;
  readonly fromAccountId: string;
  readonly fromAccountName: string;
  readonly toAccountId: string;
  readonly toAccountName: string;
  readonly amount: number;
  readonly chargeAmount?: number;
  readonly date: string;
  readonly reference: string;
  readonly notes: string;
  readonly 'Transfer ID': string;
  readonly Date: string;
  readonly 'From Account ID': string;
  readonly 'From Account Name': string;
  readonly 'To Account ID': string;
  readonly 'To Account Name': string;
  readonly Amount: number;
  readonly Notes: string;
}

export interface OwnerBankLedgerEntry {
  readonly entryId: string;
  readonly date: string;
  readonly type: string;
  readonly debit: number;
  readonly credit: number;
  readonly balance: number;
  readonly reference: string;
  readonly description: string;
  readonly notes: string;
  readonly reversalOf: string;
  readonly isReversed: boolean;
}

export interface ReadOwnerBankLedgerResult {
  readonly status: 'ok' | 'invalid' | 'not-found';
  readonly message?: string;
  readonly data?: {
    readonly entries: OwnerBankLedgerEntry[];
    readonly hasMore: boolean;
    readonly totalDebit: number;
    readonly totalCredit: number;
    readonly openingBalance: number;
    readonly closingBalance: number;
  };
}

export interface OwnerBankCashWriteOutcome {
  readonly status:
    | 'created'
    | 'updated'
    | 'reversed'
    | 'saved'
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
  readonly accountStatus?: string;
  readonly transferId?: string;
  readonly entryId?: string;
  readonly reversalEntryId?: string;
  readonly sessionId?: string;
  readonly phase?: string;
  readonly cashSequence?: number;
}

export interface OwnerCashReconciliationRow {
  readonly sessionId: string;
  readonly status: string;
  readonly date: string;
  readonly openingCash: number;
  readonly startedAt: string;
  readonly closedAt: string;
}

export interface OwnerCashReconciliationCandidate {
  readonly entryId: string;
  readonly date: string;
  readonly sourceModule: string;
  readonly sourceId: string;
  readonly direction: 'in' | 'out';
  readonly amount: number;
  readonly description: string;
  readonly notes: string;
  readonly isOverdraft: boolean;
}

export interface PostOwnerCashBookEntryOptions {
  readonly token?: unknown;
  readonly ownerSubject?: unknown;
  readonly operationId?: unknown;
  readonly sourceModule?: unknown;
  readonly sourceId?: unknown;
  readonly direction?: unknown;
  readonly amountPaisa?: unknown;
  readonly entryDate?: unknown;
  readonly description?: unknown;
  readonly notes?: unknown;
  readonly allowCashOverdraft?: unknown;
}

export interface OwnerUnifiedCashBookEntry {
  readonly entryId: string;
  readonly operationId: string;
  readonly cashSequence: number;
  readonly date: string;
  readonly sourceModule: string;
  readonly sourceId: string;
  readonly debit: number;
  readonly credit: number;
  readonly description: string;
  readonly notes: string;
  readonly actorId: string;
  readonly createdAtMs: number;
  readonly allowOverdraft?: boolean;
}

export interface OwnerUnifiedCashBookResult {
  readonly entries: OwnerUnifiedCashBookEntry[];
  readonly inPaisa: number;
  readonly outPaisa: number;
  readonly netPaisa: number;
}

interface TableExistsRow {
  readonly ok?: number;
}

interface AllowedGateRow {
  readonly allowed?: number;
  readonly open_seq?: number | null;
}

interface BankAccountDbRow {
  readonly account_id: string;
  readonly account_name: string;
  readonly bank_name?: string | null;
  readonly account_type?: string | null;
  readonly account_number?: string | null;
  readonly opening_paisa: number;
  readonly current_balance_paisa: number;
  readonly status: string;
  readonly notes?: string | null;
}

interface BankTransferDbRow {
  readonly transfer_id: string;
  readonly from_account_id: string;
  readonly to_account_id: string;
  readonly amount_paisa: number;
  readonly charge_paisa?: number | null;
  readonly transfer_date: string;
  readonly reference_text?: string | null;
  readonly notes_text?: string | null;
  readonly from_name?: string | null;
  readonly to_name?: string | null;
}

interface CashBankTransferDbRow {
  readonly transfer_id: string;
  readonly operation_id?: string | null;
  readonly direction: 'CashToBank' | 'BankToCash' | 'BankToBank';
  readonly from_account_id: string;
  readonly to_account_id: string;
  readonly bank_account_id: string;
  readonly bank_entry_id: string;
  readonly counter_bank_entry_id: string;
  readonly cash_entry_id: string;
  readonly amount_paisa: number;
  readonly charge_paisa: number;
  readonly charge_entry_id: string;
  readonly transfer_date: string;
  readonly reference_text?: string | null;
  readonly notes_text?: string | null;
  readonly is_reversed: number;
}

interface BankBookDbRow {
  readonly sequence?: number | null;
  readonly entry_id: string;
  readonly bank_account_id?: string;
  readonly entry_date: string;
  readonly entry_type: string;
  readonly debit_paisa: number;
  readonly credit_paisa: number;
  readonly reference_text?: string | null;
  readonly description_text?: string | null;
  readonly notes_text?: string | null;
  readonly reversal_of?: string | null;
  readonly is_reversed?: number | null;
}

interface CashSessionDbRow {
  readonly sequence: number;
  readonly status: string;
  readonly opening_paisa: number;
  readonly started_at_ms: number;
  readonly closed_at_ms?: number | null;
}

interface CashBookReplayRow {
  readonly entry_id: string;
  readonly cash_sequence: number;
  readonly source_module: string;
  readonly source_id: string;
  readonly debit_paisa: number;
  readonly credit_paisa: number;
  readonly entry_date: string;
}

interface UnifiedCashBookDbRow {
  readonly entry_id: string;
  readonly operation_id?: string | null;
  readonly cash_sequence: number;
  readonly entry_date: string;
  readonly source_module: string;
  readonly source_id: string;
  readonly debit_paisa: number;
  readonly credit_paisa: number;
  readonly description_text?: string | null;
  readonly notes_text?: string | null;
  readonly actor_id?: string | null;
  readonly created_at_ms: number;
  readonly allow_overdraft?: number | null;
}

interface StaffIdentityRow {
  readonly user_id: string;
  readonly role_name: string;
}

const CASH_DRAWER_ID = 'CASH_DRAWER';
const MAX_PAISA = 1_000_000_000_000;
const BANK_ID = /^BNK-[A-Za-z0-9_-]{4,28}$/;
const ENTRY_ID = /^BKE-[A-Za-z0-9_-]{4,28}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MONEY_RE = /^-?(?:0|[1-9]\d{0,11})(?:\.\d{1,2})?$/;
const OP_ID_RE = /^[A-Za-z0-9_-]{8,64}$/;
const ACCOUNT_TYPES = new Set(['Bank', 'MFS', 'CashEquivalent', 'Other']);
const BANK_MANUAL_ENTRY_TYPES: readonly BankManualEntryTypeOption[] = Object.freeze([
  Object.freeze({ key: 'Bank Charge', label: 'Bank Charge / Fee', direction: 'debit', contra: null }),
  Object.freeze({ key: 'Interest Received', label: 'Interest Received', direction: 'credit', contra: null }),
  Object.freeze({ key: 'Cheque Bounced (Received)', label: 'Cheque Bounced — we received', direction: 'debit', contra: null }),
  Object.freeze({ key: 'Cheque Bounced (Issued)', label: 'Cheque Bounced — we issued', direction: 'credit', contra: null }),
  Object.freeze({ key: 'Cash Deposit', label: 'Cash Deposited into Bank', direction: 'credit', contra: 'cash' }),
  Object.freeze({ key: 'Cash Withdrawal', label: 'Cash Withdrawn from Bank', direction: 'debit', contra: 'cash' }),
  Object.freeze({ key: 'Opening Balance Adjustment', label: 'Opening Balance Adjustment', direction: 'either', contra: null }),
  Object.freeze({ key: 'Bank Adjustment', label: 'Other Adjustment', direction: 'either', contra: null }),
]);

function normalizeAccountType(raw: unknown): string {
  if (raw === 'Mobile Banking') return 'MFS';
  return typeof raw === 'string' && ACCOUNT_TYPES.has(raw) ? raw : 'Bank';
}

function dhakaTodayIso(ms: number = Date.now()): string {
  return new Date(ms + 21_600_000).toISOString().slice(0, 10);
}

function normalizeReconciliationPhase(raw: unknown): 'Opening' | 'Closing' | null {
  if (typeof raw !== 'string') return null;
  const lower = raw.trim().toLowerCase();
  if (lower === 'opening') return 'Opening';
  if (lower === 'closing') return 'Closing';
  return null;
}

function cleanText(value: unknown, max = 160): string | null {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string' || value.length > max || /[\u0000-\u001f\u007f]/.test(value)) {
    return null;
  }
  return value.trim();
}

function parsePaisa(
  value: unknown,
  { allowNegative = false, allowZero = false }: { readonly allowNegative?: boolean; readonly allowZero?: boolean } = {},
): number | null {
  if (typeof value === 'number' && !Number.isFinite(value)) return null;
  const s = String(value ?? '0').trim();
  if (!MONEY_RE.test(s)) return null;
  const neg = s.startsWith('-');
  if (neg && !allowNegative) return null;
  const digits = neg ? s.slice(1) : s;
  const [w, f = ''] = digits.split('.');
  const p = Number(w) * 100 + Number(f.padEnd(2, '0'));
  const signed = neg ? -p : p;
  if (!Number.isSafeInteger(signed) || Math.abs(signed) > MAX_PAISA) return null;
  if (!allowZero && signed === 0) return null;
  return signed;
}

async function hasTable(db: D1DatabaseLike, name: string): Promise<boolean> {
  const row = await db
    .prepare(`SELECT 1 AS ok FROM sqlite_master WHERE type='table' AND name=? LIMIT 1`)
    .bind(name)
    .first<TableExistsRow>();
  return row?.ok === 1;
}

async function hasCashBookOverdraftCol(db: D1DatabaseLike): Promise<boolean> {
  const row = await db
    .prepare(`SELECT 1 AS ok FROM pragma_table_info('owner_cash_book') WHERE name=? LIMIT 1`)
    .bind('allow_overdraft')
    .first<TableExistsRow>();
  return row?.ok === 1;
}

async function hasMigration0044(db: D1DatabaseLike): Promise<boolean> {
  const [hasCbt, hasOverdraftCol] = await Promise.all([
    hasTable(db, 'owner_cash_bank_transfers'),
    hasCashBookOverdraftCol(db),
  ]);
  return hasCbt && hasOverdraftCol;
}

async function authContext(
  scope: OwnerOrStaffWriteScopeLike | null | undefined,
  token: unknown,
): Promise<ResolvedOwnerOrStaffAuthContext | null> {
  return resolveOwnerOrStaffAuthContext(scope, token);
}

async function resolveActorRoleAndId(
  auth: ResolvedOwnerOrStaffAuthContext,
  ownerSubject: unknown,
): Promise<{ readonly actorId: string; readonly isOwnerOrAdmin: boolean }> {
  if (!auth.isStaff) {
    return {
      actorId: 'google:' + String(ownerSubject || 'owner'),
      isOwnerOrAdmin: true,
    };
  }
  const row = await auth.db
    .prepare(`
      SELECT u.user_id, u.role_name
      FROM owner_staff_sessions s
      JOIN owner_staff_users u ON u.user_id = s.user_id
      WHERE s.token_hash=? AND s.revoked_at_ms IS NULL AND u.status='Active'
      LIMIT 1
    `)
    .bind(auth.bindings[3])
    .first<StaffIdentityRow>();
  const staffId = row?.user_id || String(ownerSubject || '').replace(/^staff:/, '') || 'staff';
  return {
    actorId: 'staff:' + staffId,
    isOwnerOrAdmin: row?.role_name === 'Administrator',
  };
}

async function checkPostingLockDate(
  auth: ResolvedOwnerOrStaffAuthContext,
  {
    targetDate,
    isOwnerOrAdmin,
    overrideLockDate,
    overrideReason,
  }: {
    readonly targetDate: string;
    readonly isOwnerOrAdmin: boolean;
    readonly overrideLockDate: unknown;
    readonly overrideReason: unknown;
  },
): Promise<
  | { readonly ok: true; readonly overrideUsed: boolean; readonly lockDate?: string; readonly reason?: string }
  | { readonly ok: false; readonly outcome: OwnerBankCashWriteOutcome }
> {
  if (!(await hasTable(auth.db, 'settings'))) {
    return { ok: true, overrideUsed: false };
  }
  const row = await auth.db
    .prepare(`SELECT value FROM settings WHERE key=? LIMIT 1`)
    .bind('Posting Lock Date')
    .first<{ readonly value?: string | null }>();
  const lockDate = typeof row?.value === 'string' && DATE_RE.test(row.value.trim()) ? row.value.trim() : '';
  if (!lockDate || targetDate > lockDate) {
    return { ok: true, overrideUsed: false };
  }
  if (!isOwnerOrAdmin) {
    return {
      ok: false,
      outcome: {
        status: 'denied',
        code: 'LOCK_DATE_BLOCKED',
        message: `Entries on or before posting lock date (${lockDate}) cannot be modified by staff.`,
      },
    };
  }
  const cleanOverrideReason = cleanText(overrideReason ?? '', 250);
  if (overrideLockDate !== true || !cleanOverrideReason) {
    return {
      ok: false,
      outcome: {
        status: 'conflict',
        code: 'LOCK_DATE_OVERRIDE_REQUIRED',
        message: `Date ${targetDate} is on or before posting lock date (${lockDate}). Owner override confirmation and reason are required.`,
      },
    };
  }
  return { ok: true, overrideUsed: true, lockDate, reason: cleanOverrideReason };
}

async function readOpenCashDrawer(
  db: D1DatabaseLike,
): Promise<{ readonly sequence: number; readonly drawerPaisa: number } | null> {
  if (!(await hasTable(db, 'owner_mvp_cash_sessions'))) return null;
  const row = await db
    .prepare(`
      SELECT cs.sequence,
        (
          cs.opening_paisa + cs.carried_opening_paisa
          + COALESCE((SELECT SUM(b.received_paisa) FROM owner_mvp_sale_cash_book b WHERE b.cash_sequence=cs.sequence), 0)
          - COALESCE((SELECT SUM(r.debit_paisa) FROM owner_mvp_return_cash_book r WHERE r.cash_sequence=cs.sequence), 0)
          - COALESCE((SELECT SUM(p.paid_paisa) FROM owner_mvp_supplier_payment_cash_book p WHERE p.cash_sequence=cs.sequence), 0)
          + COALESCE((SELECT SUM(u.credit_paisa - u.debit_paisa) FROM owner_cash_book u WHERE u.cash_sequence=cs.sequence), 0)
        ) AS drawer_paisa
      FROM owner_mvp_cash_sessions cs
      WHERE cs.status=?
      ORDER BY cs.sequence DESC LIMIT 1
    `)
    .bind('Open')
    .first<{ readonly sequence: number; readonly drawer_paisa: number }>();
  if (!row || !Number.isSafeInteger(row.sequence)) return null;
  return { sequence: row.sequence, drawerPaisa: Number(row.drawer_paisa || 0) };
}

function buildAuditInsertStatement(
  auth: ResolvedOwnerOrStaffAuthContext,
  {
    action,
    referenceId,
    actorId,
    summaryText,
    payload,
    now,
    guardSql,
    guardBindings = [],
  }: {
    readonly action: string;
    readonly referenceId: string;
    readonly actorId: string;
    readonly summaryText: string;
    readonly payload: Record<string, unknown>;
    readonly now: number;
    readonly guardSql: string;
    readonly guardBindings?: readonly unknown[];
  },
): D1PreparedStatementLike {
  const eventId = nextOwnerRecordId('AUD-', now);
  return auth.db
    .prepare(`
      INSERT INTO owner_audit_events(
        event_id, source_module, action, reference_id, actor_id, summary_text, payload_json, created_at_ms
      )
      SELECT ?, 'bank_cash', ?, ?, ?, ?, ?, ?
      WHERE ${auth.sql} AND ${guardSql}
    `)
    .bind(
      eventId,
      action,
      referenceId,
      actorId,
      summaryText.slice(0, 290),
      JSON.stringify(payload),
      now,
      ...auth.bindings,
      ...guardBindings,
    );
}

function mapBankAccountRow(r: BankAccountDbRow): OwnerBankAccountRecord {
  const bankName = r.bank_name || '';
  const accountType = r.account_type || 'Bank';
  const accountNumber = r.account_number || '';
  const openingBalance = r.opening_paisa / 100;
  const currentBalance = r.current_balance_paisa / 100;
  const notes = r.notes || '';
  return {
    'Bank Account ID': r.account_id,
    'Account Name': r.account_name,
    'Bank Name': bankName,
    'Account Type': accountType,
    'Account Number': accountNumber,
    'Opening Balance': openingBalance,
    'Current Balance': currentBalance,
    Status: r.status,
    Notes: notes,
    id: r.account_id,
    bankAccountId: r.account_id,
    accountName: r.account_name,
    bankName,
    accountType,
    accountNumber,
    openingBalance,
    currentBalance,
    balance: currentBalance,
    status: r.status,
    notes,
  };
}

export async function readOwnerBankAccountsBootstrap(
  db: D1DatabaseLike,
): Promise<OwnerBankAccountsBootstrapResult> {
  if (!(await hasTable(db, 'owner_bank_accounts'))) {
    return { accounts: [], bankAccounts: [], currencySymbol: '৳', totalBalance: 0 };
  }
  const res = await db
    .prepare(`
    SELECT account_id, account_name, bank_name, account_type, account_number,
           opening_paisa, current_balance_paisa, status, notes
    FROM owner_bank_accounts
    ORDER BY sequence ASC LIMIT 500
  `)
    .all<BankAccountDbRow>();
  if (res?.success !== true || !Array.isArray(res.results)) {
    throw new Error('Bank accounts unavailable');
  }
  const accounts = res.results.map(mapBankAccountRow);
  const totalPaisa = res.results
    .filter((r) => r.status === 'Active')
    .reduce((sum, r) => sum + r.current_balance_paisa, 0);
  return { accounts, bankAccounts: accounts, currencySymbol: '৳', totalBalance: totalPaisa / 100 };
}

export async function readOwnerBankLedgerBootstrap(
  db: D1DatabaseLike,
): Promise<OwnerBankLedgerBootstrapResult> {
  const { accounts, currencySymbol } = await readOwnerBankAccountsBootstrap(db);
  const today = dhakaTodayIso();
  return {
    accounts: accounts
      .filter((a) => a.Status !== 'Inactive')
      .map((a) => ({
        id: a['Bank Account ID'],
        name: a['Account Name'],
        bankName: a['Bank Name'] || '',
        currentBalance: a['Current Balance'],
        type: a['Account Type'] === 'MFS' ? 'Mobile Banking' : a['Account Type'],
      })),
    entryTypes: BANK_MANUAL_ENTRY_TYPES.map((t) => ({ ...t })),
    currencySymbol,
    defaultFrom: today.slice(0, 8) + '01',
    defaultTo: today,
  };
}

export async function readOwnerSalesBankAccounts(
  db: D1DatabaseLike,
): Promise<OwnerSalesBankAccountItem[]> {
  const { accounts } = await readOwnerBankAccountsBootstrap(db);
  return accounts
    .filter((a) => a.Status === 'Active')
    .map((a) => ({
      id: a['Bank Account ID'],
      name: a['Account Name'],
      bankName: a['Bank Name'],
      currentBalance: a['Current Balance'],
    }));
}

export async function addOwnerBankAccount(
  scope: OwnerOrStaffWriteScopeLike | null | undefined,
  { token, payload }: { readonly token?: unknown; readonly payload?: unknown } = {},
): Promise<OwnerBankCashWriteOutcome> {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return { status: 'invalid', message: 'Invalid bank account payload.' };
  }
  const rec = payload as Record<string, unknown>;
  const name = cleanText(rec.accountName ?? rec.name, 120);
  const bankName = cleanText(rec.bankName ?? '', 120);
  const accountType = normalizeAccountType(rec.accountType);
  const accountNumber = cleanText(rec.accountNumber ?? '', 80);
  const notes = cleanText(rec.notes ?? '', 250);
  const openingPaisa = parsePaisa(rec.openingBalance ?? '0', {
    allowNegative: true,
    allowZero: true,
  });
  if (!name || bankName === null || accountNumber === null || notes === null || openingPaisa === null) {
    return { status: 'invalid', message: 'Valid account name and opening balance are required.' };
  }
  const auth = await authContext(scope, token);
  if (!auth) return { status: 'denied' };
  const now = Date.now();
  const id = nextOwnerRecordId('BNK-', now);

  const [ins, gate] = await auth.db.batch<D1QueryResultLike>([
    auth.db
      .prepare(`
      INSERT INTO owner_bank_accounts(
        account_id, account_name, bank_name, account_type, account_number,
        opening_paisa, current_balance_paisa, status, notes, created_at_ms
      )
      SELECT ?, ?, ?, ?, ?, ?, ?, 'Active', ?, ?
      WHERE ${auth.sql}
        AND NOT EXISTS(
          SELECT 1 FROM owner_bank_accounts
          WHERE lower(trim(account_name)) = lower(trim(?))
             OR (? <> '' AND lower(trim(account_number)) = lower(trim(?)))
        )
      RETURNING account_id
    `)
      .bind(
        id,
        name,
        bankName,
        accountType,
        accountNumber,
        openingPaisa,
        openingPaisa,
        notes,
        now,
        ...auth.bindings,
        name,
        accountNumber,
        accountNumber,
      ),
    auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings),
  ]);
  if (!ins?.success || !gate?.success) throw new Error('Bank account create unavailable');
  if ((gate.results?.[0] as AllowedGateRow | undefined)?.allowed !== 1) return { status: 'denied' };
  if (!ins.results?.length) {
    return {
      status: 'conflict',
      code: 'DUPLICATE_BANK_ACCOUNT',
      message: 'A bank account with this name or account number already exists.',
    };
  }
  return { status: 'created', id };
}

async function bankAccountHasActivity(db: D1DatabaseLike, bankAccountId: string): Promise<boolean> {
  const bookRow = await db
    .prepare(`SELECT 1 AS ok FROM owner_bank_book WHERE bank_account_id=? LIMIT 1`)
    .bind(bankAccountId)
    .first<TableExistsRow>();
  if (bookRow?.ok === 1) return true;
  if (await hasTable(db, 'owner_bank_transfers')) {
    const trfRow = await db
      .prepare(`SELECT 1 AS ok FROM owner_bank_transfers WHERE from_account_id=? OR to_account_id=? LIMIT 1`)
      .bind(bankAccountId, bankAccountId)
      .first<TableExistsRow>();
    if (trfRow?.ok === 1) return true;
  }
  if (await hasMigration0044(db)) {
    const cbtRow = await db
      .prepare(
        `SELECT 1 AS ok FROM owner_cash_bank_transfers WHERE bank_account_id=? OR from_account_id=? OR to_account_id=? LIMIT 1`,
      )
      .bind(bankAccountId, bankAccountId, bankAccountId)
      .first<TableExistsRow>();
    if (cbtRow?.ok === 1) return true;
  }
  return false;
}

export async function updateOwnerBankAccount(
  scope: OwnerOrStaffWriteScopeLike | null | undefined,
  {
    token,
    bankAccountId,
    payload,
  }: { readonly token?: unknown; readonly bankAccountId?: unknown; readonly payload?: unknown } = {},
): Promise<OwnerBankCashWriteOutcome> {
  if (typeof bankAccountId !== 'string' || !BANK_ID.test(bankAccountId)) {
    return { status: 'invalid', message: 'Invalid bank account ID.' };
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return { status: 'invalid', message: 'Invalid bank account payload.' };
  }
  const rec = payload as Record<string, unknown>;
  const name = cleanText(rec.accountName ?? rec.name, 120);
  const bankName = cleanText(rec.bankName ?? '', 120);
  const accountType = normalizeAccountType(rec.accountType);
  const accountNumber = cleanText(rec.accountNumber ?? '', 80);
  const notes = cleanText(rec.notes ?? '', 250);
  const hasOpeningPatch = rec.openingBalance !== undefined;
  const openingPaisa = hasOpeningPatch
    ? parsePaisa(rec.openingBalance, { allowNegative: true, allowZero: true })
    : null;
  if (
    !name ||
    bankName === null ||
    accountNumber === null ||
    notes === null ||
    (hasOpeningPatch && openingPaisa === null)
  ) {
    return { status: 'invalid', message: 'Valid bank account details are required.' };
  }
  const auth = await authContext(scope, token);
  if (!auth) return { status: 'denied' };

  if (hasOpeningPatch && openingPaisa !== null) {
    const existing = await auth.db
      .prepare(`SELECT opening_paisa, current_balance_paisa FROM owner_bank_accounts WHERE account_id=? LIMIT 1`)
      .bind(bankAccountId)
      .first<{ readonly opening_paisa: number; readonly current_balance_paisa: number }>();
    if (!existing) {
      const [gate] = await auth.db.batch<D1QueryResultLike>([
        auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings),
      ]);
      return (gate?.results?.[0] as AllowedGateRow | undefined)?.allowed === 1
        ? { status: 'not-found' }
        : { status: 'denied' };
    }
    if (openingPaisa !== existing.opening_paisa) {
      const hasActivity = await bankAccountHasActivity(auth.db, bankAccountId);
      if (hasActivity) {
        const [gate] = await auth.db.batch<D1QueryResultLike>([
          auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings),
        ]);
        if ((gate?.results?.[0] as AllowedGateRow | undefined)?.allowed !== 1) return { status: 'denied' };
        return {
          status: 'conflict',
          code: 'OPENING_BALANCE_LOCKED',
          message:
            'Opening balance cannot be edited after ledger/transfer activity exists. Post an audited Opening Balance Adjustment instead.',
        };
      }
      const now = Date.now();
      const hasAudit = await hasTable(auth.db, 'owner_audit_events');
      const stmts: D1PreparedStatementLike[] = [
        auth.db
          .prepare(`
            UPDATE owner_bank_accounts
            SET account_name=?, bank_name=?, account_type=?, account_number=?, notes=?,
                opening_paisa=?, current_balance_paisa=?
            WHERE account_id=? AND ${auth.sql}
              AND NOT EXISTS(SELECT 1 FROM owner_bank_book WHERE bank_account_id=?)
              AND NOT EXISTS(SELECT 1 FROM owner_bank_transfers WHERE from_account_id=? OR to_account_id=?)
            RETURNING account_id
          `)
          .bind(
            name,
            bankName,
            accountType,
            accountNumber,
            notes,
            openingPaisa,
            openingPaisa,
            bankAccountId,
            ...auth.bindings,
            bankAccountId,
            bankAccountId,
            bankAccountId,
          ),
      ];
      if (hasAudit) {
        stmts.push(
          buildAuditInsertStatement(auth, {
            action: 'BANK_OPENING_BALANCE_EDITED',
            referenceId: bankAccountId,
            actorId: auth.isStaff ? 'staff' : 'owner',
            summaryText: `Edited opening balance on ${bankAccountId} from ${existing.opening_paisa / 100} to ${openingPaisa / 100}`,
            payload: {
              bankAccountId,
              previousOpeningPaisa: existing.opening_paisa,
              newOpeningPaisa: openingPaisa,
            },
            now,
            guardSql: `EXISTS(SELECT 1 FROM owner_bank_accounts WHERE account_id=? AND opening_paisa=?)`,
            guardBindings: [bankAccountId, openingPaisa],
          }),
        );
      }
      stmts.push(auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings));
      const results = await auth.db.batch<D1QueryResultLike>(stmts);
      if (results.some((r) => r?.success !== true)) throw new Error('Bank account update unavailable');
      if ((results[results.length - 1]?.results?.[0] as AllowedGateRow | undefined)?.allowed !== 1) {
        return { status: 'denied' };
      }
      if (!results[0]?.results?.length) {
        return {
          status: 'conflict',
          code: 'OPENING_BALANCE_LOCKED',
          message: 'Opening balance cannot be edited after activity exists.',
        };
      }
      return { status: 'updated', id: bankAccountId };
    }
  }

  const [upd, gate] = await auth.db.batch<D1QueryResultLike>([
    auth.db
      .prepare(`
      UPDATE owner_bank_accounts
      SET account_name=?, bank_name=?, account_type=?, account_number=?, notes=?
      WHERE account_id=? AND ${auth.sql}
      RETURNING account_id
    `)
      .bind(name, bankName, accountType, accountNumber, notes, bankAccountId, ...auth.bindings),
    auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings),
  ]);
  if (!upd?.success || !gate?.success) throw new Error('Bank account update unavailable');
  if ((gate.results?.[0] as AllowedGateRow | undefined)?.allowed !== 1) return { status: 'denied' };
  if (!upd.results?.length) return { status: 'not-found' };
  return { status: 'updated', id: bankAccountId };
}

export async function setOwnerBankAccountStatus(
  scope: OwnerOrStaffWriteScopeLike | null | undefined,
  {
    token,
    bankAccountId,
    status,
  }: { readonly token?: unknown; readonly bankAccountId?: unknown; readonly status?: unknown } = {},
): Promise<OwnerBankCashWriteOutcome> {
  if (
    typeof bankAccountId !== 'string' ||
    !BANK_ID.test(bankAccountId) ||
    (status !== 'Active' && status !== 'Inactive' && status !== 'Deleted')
  ) {
    return { status: 'invalid', message: 'Invalid bank account ID or status.' };
  }
  const auth = await authContext(scope, token);
  if (!auth) return { status: 'denied' };

  if (status === 'Deleted') {
    const [gate] = await auth.db.batch<D1QueryResultLike>([
      auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings),
    ]);
    if ((gate?.results?.[0] as AllowedGateRow | undefined)?.allowed !== 1) return { status: 'denied' };
    const existing = await auth.db
      .prepare(`SELECT account_id FROM owner_bank_accounts WHERE account_id=? LIMIT 1`)
      .bind(bankAccountId)
      .first<{ readonly account_id: string }>();
    if (!existing) return { status: 'not-found' };
    if (await bankAccountHasActivity(auth.db, bankAccountId)) {
      return {
        status: 'conflict',
        code: 'BANK_ACCOUNT_HAS_HISTORY',
        message: 'Bank account with ledger or transfer history cannot be deleted; mark it Inactive instead.',
      };
    }
    const [del, gate2] = await auth.db.batch<D1QueryResultLike>([
      auth.db
        .prepare(`
          DELETE FROM owner_bank_accounts
          WHERE account_id=? AND ${auth.sql}
            AND NOT EXISTS(SELECT 1 FROM owner_bank_book WHERE bank_account_id=?)
            AND NOT EXISTS(SELECT 1 FROM owner_bank_transfers WHERE from_account_id=? OR to_account_id=?)
          RETURNING account_id
        `)
        .bind(bankAccountId, ...auth.bindings, bankAccountId, bankAccountId, bankAccountId),
      auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings),
    ]);
    if (!del?.success || !gate2?.success) throw new Error('Bank account delete unavailable');
    if ((gate2.results?.[0] as AllowedGateRow | undefined)?.allowed !== 1) return { status: 'denied' };
    if (!del.results?.length) {
      return {
        status: 'conflict',
        code: 'BANK_ACCOUNT_HAS_HISTORY',
        message: 'Bank account with ledger or transfer history cannot be deleted.',
      };
    }
    return { status: 'updated', id: bankAccountId, accountStatus: 'Deleted' };
  }

  const [upd, gate] = await auth.db.batch<D1QueryResultLike>([
    auth.db
      .prepare(
        `UPDATE owner_bank_accounts SET status=? WHERE account_id=? AND ${auth.sql} RETURNING account_id`,
      )
      .bind(status, bankAccountId, ...auth.bindings),
    auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings),
  ]);
  if (!upd?.success || !gate?.success) throw new Error('Bank status update unavailable');
  if ((gate.results?.[0] as AllowedGateRow | undefined)?.allowed !== 1) return { status: 'denied' };
  if (!upd.results?.length) return { status: 'not-found' };
  return { status: 'updated', id: bankAccountId, accountStatus: status };
}

export async function readOwnerBankTransfers(
  db: D1DatabaseLike,
): Promise<OwnerBankTransferRecord[]> {
  const mapped: OwnerBankTransferRecord[] = [];
  const seenIds = new Set<string>();

  if (await hasMigration0044(db)) {
    const cbtRes = await db
      .prepare(`
        SELECT t.transfer_id, t.from_account_id, t.to_account_id, t.amount_paisa, t.charge_paisa,
               t.transfer_date, t.reference_text, t.notes_text,
               fa.account_name AS from_name, ta.account_name AS to_name
        FROM owner_cash_bank_transfers t
        LEFT JOIN owner_bank_accounts fa ON fa.account_id=t.from_account_id
        LEFT JOIN owner_bank_accounts ta ON ta.account_id=t.to_account_id
        ORDER BY t.sequence DESC LIMIT 500
      `)
      .all<BankTransferDbRow>();
    if (cbtRes?.success === true && Array.isArray(cbtRes.results)) {
      for (const r of cbtRes.results) {
        seenIds.add(r.transfer_id);
        const fromName = r.from_account_id === CASH_DRAWER_ID ? 'Cash Drawer' : r.from_name || r.from_account_id;
        const toName = r.to_account_id === CASH_DRAWER_ID ? 'Cash Drawer' : r.to_name || r.to_account_id;
        const amount = r.amount_paisa / 100;
        const chargeAmount = Number(r.charge_paisa || 0) / 100;
        const notes = r.notes_text || '';
        mapped.push({
          transferId: r.transfer_id,
          fromAccountId: r.from_account_id,
          fromAccountName: fromName,
          toAccountId: r.to_account_id,
          toAccountName: toName,
          amount,
          ...(chargeAmount > 0 ? { chargeAmount } : {}),
          date: r.transfer_date,
          reference: r.reference_text || '',
          notes,
          'Transfer ID': r.transfer_id,
          Date: r.transfer_date,
          'From Account ID': r.from_account_id,
          'From Account Name': fromName,
          'To Account ID': r.to_account_id,
          'To Account Name': toName,
          Amount: amount,
          Notes: notes,
        });
      }
    }
  }

  if (await hasTable(db, 'owner_bank_transfers')) {
    const res = await db
      .prepare(`
      SELECT t.transfer_id, t.from_account_id, t.to_account_id, t.amount_paisa,
             t.transfer_date, t.reference_text, t.notes_text,
             fa.account_name AS from_name, ta.account_name AS to_name
      FROM owner_bank_transfers t
      LEFT JOIN owner_bank_accounts fa ON fa.account_id=t.from_account_id
      LEFT JOIN owner_bank_accounts ta ON ta.account_id=t.to_account_id
      ORDER BY t.sequence DESC LIMIT 500
    `)
      .all<BankTransferDbRow>();
    if (res?.success !== true || !Array.isArray(res.results)) {
      throw new Error('Bank transfers unavailable');
    }
    for (const r of res.results) {
      if (seenIds.has(r.transfer_id)) continue;
      const fromName = r.from_name || r.from_account_id;
      const toName = r.to_name || r.to_account_id;
      const amount = r.amount_paisa / 100;
      const notes = r.notes_text || '';
      mapped.push({
        transferId: r.transfer_id,
        fromAccountId: r.from_account_id,
        fromAccountName: fromName,
        toAccountId: r.to_account_id,
        toAccountName: toName,
        amount,
        date: r.transfer_date,
        reference: r.reference_text || '',
        notes,
        'Transfer ID': r.transfer_id,
        Date: r.transfer_date,
        'From Account ID': r.from_account_id,
        'From Account Name': fromName,
        'To Account ID': r.to_account_id,
        'To Account Name': toName,
        Amount: amount,
        Notes: notes,
      });
    }
  }

  return mapped;
}

async function executeUnifiedCashBankTransfer(
  auth: ResolvedOwnerOrStaffAuthContext,
  {
    direction,
    bankAccountId,
    amountPaisa,
    chargePaisa,
    date,
    backdateReason,
    reference,
    notes,
    operationId,
    actorId,
    isOwnerOrAdmin,
    allowCashOverdraft,
    lockCheck,
  }: {
    readonly direction: 'CashToBank' | 'BankToCash';
    readonly bankAccountId: string;
    readonly amountPaisa: number;
    readonly chargePaisa: number;
    readonly date: string;
    readonly backdateReason: string;
    readonly reference: string;
    readonly notes: string;
    readonly operationId: string | null;
    readonly actorId: string;
    readonly isOwnerOrAdmin: boolean;
    readonly allowCashOverdraft: boolean;
    readonly lockCheck: { readonly overrideUsed: boolean; readonly lockDate?: string; readonly reason?: string };
  },
): Promise<OwnerBankCashWriteOutcome> {
  const fromId = direction === 'CashToBank' ? CASH_DRAWER_ID : bankAccountId;
  const toId = direction === 'CashToBank' ? bankAccountId : CASH_DRAWER_ID;

  if (operationId) {
    const existing = await auth.db
      .prepare(`
        SELECT transfer_id, direction, from_account_id, to_account_id, bank_entry_id,
               amount_paisa, charge_paisa, transfer_date
        FROM owner_cash_bank_transfers WHERE operation_id=? LIMIT 1
      `)
      .bind(operationId)
      .first<CashBankTransferDbRow>();
    if (existing) {
      const same =
        existing.direction === direction &&
        existing.from_account_id === fromId &&
        existing.to_account_id === toId &&
        existing.amount_paisa === amountPaisa &&
        existing.charge_paisa === chargePaisa &&
        existing.transfer_date === date;
      return same
        ? { status: 'replayed', transferId: existing.transfer_id, entryId: existing.bank_entry_id }
        : { status: 'conflict', message: 'Transfer operation already exists with different details.' };
    }
  }

  // Verify open Cash Session and check Cash Drawer overdraft for CashToBank
  const drawer = await readOpenCashDrawer(auth.db);
  if (!drawer) {
    const [gate] = await auth.db.batch<D1QueryResultLike>([
      auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings),
    ]);
    if ((gate?.results?.[0] as AllowedGateRow | undefined)?.allowed !== 1) return { status: 'denied' };
    return { status: 'session-required', message: 'An open Cash Session is required for Cash <-> Bank transfers.' };
  }

  let useOverdraft = false;
  if (direction === 'CashToBank' && drawer.drawerPaisa < amountPaisa) {
    if (!isOwnerOrAdmin) {
      return {
        status: 'denied',
        code: 'OWNER_CASH_INSUFFICIENT_DRAWER',
        message: 'Insufficient cash drawer funds — staff cannot overdraft cash.',
      };
    }
    if (!allowCashOverdraft) {
      return {
        status: 'conflict',
        code: 'CASH_OVERDRAFT_CONFIRM_REQUIRED',
        message: 'Cash drawer balance will go negative. Explicit Owner/Admin confirmation is required.',
      };
    }
    useOverdraft = true;
  }

  const now = Date.now();
  const suffix = nextOwnerRecordSuffix(now);
  const transferId = 'CBT-' + suffix;
  const bankEntryId = 'BKE-' + suffix;
  const chargeEntryId = chargePaisa > 0 ? 'BKE-FEE-' + suffix : '';
  const cashEntryId = 'CSH-' + suffix;

  const bankEntryType = direction === 'CashToBank' ? 'Cash Deposit' : 'Cash Withdrawal';
  const bankDebit = direction === 'BankToCash' ? amountPaisa : 0;
  const bankCredit = direction === 'CashToBank' ? amountPaisa : 0;
  const netBankDelta =
    direction === 'CashToBank' ? amountPaisa - chargePaisa : -(amountPaisa + chargePaisa);
  const cashDebit = direction === 'CashToBank' ? amountPaisa : 0;
  const cashCredit = direction === 'BankToCash' ? amountPaisa : 0;
  const cashOpId = operationId ? ('cbt_' + operationId).slice(0, 64) : null;
  const hasAudit = await hasTable(auth.db, 'owner_audit_events');

  const stmts: D1PreparedStatementLike[] = [
    auth.db
      .prepare(`
        INSERT INTO owner_cash_bank_transfers(
          transfer_id, operation_id, direction, from_account_id, to_account_id,
          bank_account_id, bank_entry_id, counter_bank_entry_id, cash_entry_id,
          amount_paisa, charge_paisa, charge_entry_id, transfer_date, backdate_reason,
          reference_text, notes_text, is_reversed, reversal_id, actor_id, created_at_ms
        )
        SELECT ?, ?, ?, ?, ?, ?, ?, '', ?, ?, ?, ?, ?, ?, ?, ?, 0, '', ?, ?
        WHERE ${auth.sql}
          AND EXISTS(SELECT 1 FROM owner_bank_accounts WHERE account_id=? AND status='Active')
          AND EXISTS(SELECT 1 FROM owner_mvp_cash_sessions WHERE status='Open')
          AND (? IS NULL OR NOT EXISTS(SELECT 1 FROM owner_cash_bank_transfers WHERE operation_id=?))
        RETURNING transfer_id
      `)
      .bind(
        transferId,
        operationId,
        direction,
        fromId,
        toId,
        bankAccountId,
        bankEntryId,
        cashEntryId,
        amountPaisa,
        chargePaisa,
        chargeEntryId,
        date,
        backdateReason,
        reference,
        notes,
        actorId,
        now,
        ...auth.bindings,
        bankAccountId,
        operationId,
        operationId,
      ),
    auth.db
      .prepare(`
        INSERT INTO owner_bank_book(
          entry_id, bank_account_id, entry_date, entry_type, debit_paisa, credit_paisa,
          reference_text, description_text, notes_text, actor_id, created_at_ms
        )
        SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
        WHERE ${auth.sql} AND EXISTS(SELECT 1 FROM owner_cash_bank_transfers WHERE transfer_id=?)
      `)
      .bind(
        bankEntryId,
        bankAccountId,
        date,
        bankEntryType,
        bankDebit,
        bankCredit,
        reference || transferId,
        direction === 'CashToBank' ? 'Cash deposited into bank' : 'Cash withdrawn from bank',
        notes,
        actorId,
        now,
        ...auth.bindings,
        transferId,
      ),
  ];

  if (chargePaisa > 0) {
    stmts.push(
      auth.db
        .prepare(`
          INSERT INTO owner_bank_book(
            entry_id, bank_account_id, entry_date, entry_type, debit_paisa, credit_paisa,
            reference_text, description_text, notes_text, actor_id, created_at_ms
          )
          SELECT ?, ?, ?, 'Bank Charge', ?, 0, ?, ?, ?, ?, ?
          WHERE ${auth.sql} AND EXISTS(SELECT 1 FROM owner_cash_bank_transfers WHERE transfer_id=?)
        `)
        .bind(
          chargeEntryId,
          bankAccountId,
          date,
          chargePaisa,
          transferId,
          'Transfer fee for ' + transferId,
          notes,
          actorId,
          now,
          ...auth.bindings,
          transferId,
        ),
    );
  }

  stmts.push(
    auth.db
      .prepare(`
        UPDATE owner_bank_accounts SET current_balance_paisa = current_balance_paisa + ?
        WHERE account_id=? AND status='Active' AND ${auth.sql}
          AND EXISTS(SELECT 1 FROM owner_cash_bank_transfers WHERE transfer_id=?)
      `)
      .bind(netBankDelta, bankAccountId, ...auth.bindings, transferId),
    auth.db
      .prepare(`
        INSERT INTO owner_cash_book(
          entry_id, operation_id, cash_sequence, entry_date, source_module, source_id,
          debit_paisa, credit_paisa, description_text, notes_text, actor_id, created_at_ms, allow_overdraft
        )
        SELECT ?, ?, s.sequence, ?, 'Finance', ?, ?, ?, ?, ?, ?, ?, ?
        FROM owner_mvp_cash_sessions s
        WHERE s.status='Open' AND ${auth.sql}
          AND EXISTS(SELECT 1 FROM owner_cash_bank_transfers WHERE transfer_id=?)
        ORDER BY s.sequence DESC LIMIT 1
      `)
      .bind(
        cashEntryId,
        cashOpId,
        date,
        transferId,
        cashDebit,
        cashCredit,
        direction === 'CashToBank' ? `Cash deposit to ${bankAccountId}` : `Cash withdrawal from ${bankAccountId}`,
        notes,
        actorId,
        now,
        useOverdraft ? 1 : 0,
        ...auth.bindings,
        transferId,
      ),
  );

  if (useOverdraft && hasAudit) {
    stmts.push(
      buildAuditInsertStatement(auth, {
        action: 'CASH_DRAWER_OVERDRAFT_OVERRIDE',
        referenceId: cashEntryId,
        actorId,
        summaryText: `Owner/Admin cash overdraft override on ${transferId} (${amountPaisa / 100})`,
        payload: { transferId, cashEntryId, amountPaisa, bankAccountId },
        now,
        guardSql: `EXISTS(SELECT 1 FROM owner_cash_bank_transfers WHERE transfer_id=?)`,
        guardBindings: [transferId],
      }),
    );
  }
  if (lockCheck.overrideUsed && hasAudit) {
    stmts.push(
      buildAuditInsertStatement(auth, {
        action: 'LOCK_DATE_OVERRIDE',
        referenceId: transferId,
        actorId,
        summaryText: `Lock date override on ${transferId} (${date} <= ${lockCheck.lockDate})`,
        payload: { transferId, targetDate: date, lockDate: lockCheck.lockDate, reason: lockCheck.reason },
        now,
        guardSql: `EXISTS(SELECT 1 FROM owner_cash_bank_transfers WHERE transfer_id=?)`,
        guardBindings: [transferId],
      }),
    );
  }
  stmts.push(auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings));

  let results: readonly D1QueryResultLike[];
  try {
    results = await auth.db.batch<D1QueryResultLike>(stmts);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err ?? '');
    if (/OWNER_CASH_INSUFFICIENT_DRAWER/.test(msg)) {
      return isOwnerOrAdmin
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
    if (/OWNER_CASH_SESSION_REQUIRED/.test(msg)) return { status: 'session-required' };
    if (/UNIQUE constraint failed: owner_cash_bank_transfers\.operation_id/.test(msg) && operationId) {
      const raced = await auth.db
        .prepare(`SELECT transfer_id, direction, from_account_id, to_account_id, bank_entry_id, amount_paisa, charge_paisa, transfer_date FROM owner_cash_bank_transfers WHERE operation_id=? LIMIT 1`)
        .bind(operationId)
        .first<CashBankTransferDbRow>();
      if (
        raced &&
        raced.direction === direction &&
        raced.from_account_id === fromId &&
        raced.to_account_id === toId &&
        raced.amount_paisa === amountPaisa &&
        raced.charge_paisa === chargePaisa &&
        raced.transfer_date === date
      ) {
        return { status: 'replayed', transferId: raced.transfer_id, entryId: raced.bank_entry_id };
      }
      return { status: 'conflict', message: 'Transfer operation already exists with different details.' };
    }
    throw err;
  }

  if (results.some((r) => r?.success !== true)) throw new Error('Cash/Bank transfer unavailable');
  if ((results[results.length - 1]?.results?.[0] as AllowedGateRow | undefined)?.allowed !== 1) {
    return { status: 'denied' };
  }
  if (!results[0]?.results?.length) {
    return { status: 'conflict', message: 'Bank account is inactive/missing or cash session is closed.' };
  }
  return { status: 'created', transferId, entryId: bankEntryId };
}

export async function transferOwnerBankAccounts(
  scope: OwnerOrStaffWriteScopeLike | null | undefined,
  {
    token,
    ownerSubject,
    payload,
  }: { readonly token?: unknown; readonly ownerSubject?: unknown; readonly payload?: unknown } = {},
): Promise<OwnerBankCashWriteOutcome> {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return { status: 'invalid', message: 'Invalid transfer payload.' };
  }
  const rec = payload as Record<string, unknown>;
  const fromId = rec.fromAccountId;
  const toId = rec.toAccountId;
  const amountPaisa = parsePaisa(rec.amount, { allowNegative: false, allowZero: false });
  const chargePaisa =
    rec.chargeAmount === undefined || rec.chargeAmount === null || rec.chargeAmount === ''
      ? 0
      : parsePaisa(rec.chargeAmount, { allowNegative: false, allowZero: true });
  const today = dhakaTodayIso();
  const date = typeof rec.date === 'string' && DATE_RE.test(rec.date) ? rec.date : today;
  const reference = cleanText(rec.reference ?? '', 120);
  const notes = cleanText(rec.notes ?? '', 250);
  const backdateReason = cleanText(rec.backdateReason ?? '', 250);
  const opId =
    rec.operationId === undefined || rec.operationId === null || rec.operationId === ''
      ? null
      : typeof rec.operationId === 'string' && OP_ID_RE.test(rec.operationId)
        ? rec.operationId
        : undefined;

  const isValidAccountId = (v: unknown): v is string =>
    typeof v === 'string' && (v === CASH_DRAWER_ID || BANK_ID.test(v));

  if (
    !isValidAccountId(fromId) ||
    !isValidAccountId(toId) ||
    fromId === toId ||
    amountPaisa === null ||
    chargePaisa === null ||
    reference === null ||
    notes === null ||
    backdateReason === null ||
    opId === undefined
  ) {
    return { status: 'invalid', message: 'Select two distinct accounts, a positive amount, and valid transfer fee.' };
  }

  const auth = await authContext(scope, token);
  if (!auth) return { status: 'denied' };

  const has0044 = await hasMigration0044(auth.db);
  if (has0044 && date !== today && !backdateReason) {
    return {
      status: 'invalid',
      code: 'BACKDATE_REASON_REQUIRED',
      message: 'A backdate reason is required when transfer date is not today.',
    };
  }

  const { actorId, isOwnerOrAdmin } = await resolveActorRoleAndId(auth, ownerSubject);
  const lockCheck = await checkPostingLockDate(auth, {
    targetDate: date,
    isOwnerOrAdmin,
    overrideLockDate: rec.overrideLockDate,
    overrideReason: rec.overrideReason,
  });
  if (!lockCheck.ok) return lockCheck.outcome;

  // Path A: Cash <-> Bank unified double-leg transfer
  if (fromId === CASH_DRAWER_ID || toId === CASH_DRAWER_ID) {
    if (!has0044) {
      return {
        status: 'conflict',
        code: 'MIGRATION_0044_REQUIRED',
        message: 'Cash <-> Bank transfers require Shop D1 migration 0044.',
      };
    }
    return executeUnifiedCashBankTransfer(auth, {
      direction: fromId === CASH_DRAWER_ID ? 'CashToBank' : 'BankToCash',
      bankAccountId: fromId === CASH_DRAWER_ID ? toId : fromId,
      amountPaisa,
      chargePaisa,
      date,
      backdateReason,
      reference,
      notes,
      operationId: opId,
      actorId,
      isOwnerOrAdmin,
      allowCashOverdraft: rec.allowCashOverdraft === true,
      lockCheck,
    });
  }

  // Path B: Bank <-> Bank transfer (with optional transfer fee & 0044 operationId / reversal linkage)
  if (has0044 && opId) {
    const existing = await auth.db
      .prepare(`
        SELECT transfer_id, direction, from_account_id, to_account_id, amount_paisa, charge_paisa, transfer_date
        FROM owner_cash_bank_transfers WHERE operation_id=? LIMIT 1
      `)
      .bind(opId)
      .first<CashBankTransferDbRow>();
    if (existing) {
      const same =
        existing.direction === 'BankToBank' &&
        existing.from_account_id === fromId &&
        existing.to_account_id === toId &&
        existing.amount_paisa === amountPaisa &&
        existing.charge_paisa === chargePaisa &&
        existing.transfer_date === date;
      return same
        ? { status: 'replayed', transferId: existing.transfer_id }
        : { status: 'conflict', message: 'Transfer operation already exists with different details.' };
    }
  }

  const now = Date.now();
  const suffix = nextOwnerRecordSuffix(now);
  const transferId = 'BTR-' + suffix;
  const outEntryId = 'BKE-OUT-' + suffix;
  const inEntryId = 'BKE-IN-' + suffix;
  const chargeEntryId = chargePaisa > 0 ? 'BKE-FEE-' + suffix : '';
  const totalFromDebit = amountPaisa + chargePaisa;

  const stmts: D1PreparedStatementLike[] = [
    auth.db
      .prepare(`
      INSERT INTO owner_bank_transfers(transfer_id, from_account_id, to_account_id, amount_paisa, transfer_date, reference_text, notes_text, actor_id, created_at_ms)
      SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?
      WHERE ${auth.sql}
        AND EXISTS(SELECT 1 FROM owner_bank_accounts WHERE account_id=? AND status='Active')
        AND EXISTS(SELECT 1 FROM owner_bank_accounts WHERE account_id=? AND status='Active')
      RETURNING transfer_id
    `)
      .bind(
        transferId,
        fromId,
        toId,
        amountPaisa,
        date,
        reference,
        notes,
        actorId,
        now,
        ...auth.bindings,
        fromId,
        toId,
      ),
    auth.db
      .prepare(`
      INSERT INTO owner_bank_book(entry_id, bank_account_id, entry_date, entry_type, debit_paisa, credit_paisa, reference_text, description_text, notes_text, actor_id, created_at_ms)
      SELECT ?, ?, ?, 'Transfer Out', ?, 0, ?, ?, ?, ?, ?
      WHERE ${auth.sql} AND EXISTS(SELECT 1 FROM owner_bank_transfers WHERE transfer_id=?)
    `)
      .bind(
        outEntryId,
        fromId,
        date,
        amountPaisa,
        reference,
        'Transfer to ' + toId,
        notes,
        actorId,
        now,
        ...auth.bindings,
        transferId,
      ),
    auth.db
      .prepare(`
      INSERT INTO owner_bank_book(entry_id, bank_account_id, entry_date, entry_type, debit_paisa, credit_paisa, reference_text, description_text, notes_text, actor_id, created_at_ms)
      SELECT ?, ?, ?, 'Transfer In', 0, ?, ?, ?, ?, ?, ?
      WHERE ${auth.sql} AND EXISTS(SELECT 1 FROM owner_bank_transfers WHERE transfer_id=?)
    `)
      .bind(
        inEntryId,
        toId,
        date,
        amountPaisa,
        reference,
        'Transfer from ' + fromId,
        notes,
        actorId,
        now,
        ...auth.bindings,
        transferId,
      ),
  ];

  if (chargePaisa > 0) {
    stmts.push(
      auth.db
        .prepare(`
        INSERT INTO owner_bank_book(entry_id, bank_account_id, entry_date, entry_type, debit_paisa, credit_paisa, reference_text, description_text, notes_text, actor_id, created_at_ms)
        SELECT ?, ?, ?, 'Bank Charge', ?, 0, ?, ?, ?, ?, ?
        WHERE ${auth.sql} AND EXISTS(SELECT 1 FROM owner_bank_transfers WHERE transfer_id=?)
      `)
        .bind(
          chargeEntryId,
          fromId,
          date,
          chargePaisa,
          transferId,
          'Transfer fee for ' + transferId,
          notes,
          actorId,
          now,
          ...auth.bindings,
          transferId,
        ),
    );
  }

  stmts.push(
    auth.db
      .prepare(`
      UPDATE owner_bank_accounts SET current_balance_paisa = current_balance_paisa - ?
      WHERE account_id=? AND status='Active' AND ${auth.sql}
        AND EXISTS(SELECT 1 FROM owner_bank_transfers WHERE transfer_id=?)
    `)
      .bind(totalFromDebit, fromId, ...auth.bindings, transferId),
    auth.db
      .prepare(`
      UPDATE owner_bank_accounts SET current_balance_paisa = current_balance_paisa + ?
      WHERE account_id=? AND status='Active' AND ${auth.sql}
        AND EXISTS(SELECT 1 FROM owner_bank_transfers WHERE transfer_id=?)
    `)
      .bind(amountPaisa, toId, ...auth.bindings, transferId),
  );

  if (has0044) {
    stmts.push(
      auth.db
        .prepare(`
          INSERT INTO owner_cash_bank_transfers(
            transfer_id, operation_id, direction, from_account_id, to_account_id,
            bank_account_id, bank_entry_id, counter_bank_entry_id, cash_entry_id,
            amount_paisa, charge_paisa, charge_entry_id, transfer_date, backdate_reason,
            reference_text, notes_text, is_reversed, reversal_id, actor_id, created_at_ms
          )
          SELECT ?, ?, 'BankToBank', ?, ?, ?, ?, ?, '', ?, ?, ?, ?, ?, ?, ?, 0, '', ?, ?
          WHERE ${auth.sql} AND EXISTS(SELECT 1 FROM owner_bank_transfers WHERE transfer_id=?)
        `)
        .bind(
          transferId,
          opId,
          fromId,
          toId,
          fromId,
          outEntryId,
          inEntryId,
          amountPaisa,
          chargePaisa,
          chargeEntryId,
          date,
          backdateReason,
          reference,
          notes,
          actorId,
          now,
          ...auth.bindings,
          transferId,
        ),
    );
  }

  if (lockCheck.overrideUsed && (await hasTable(auth.db, 'owner_audit_events'))) {
    stmts.push(
      buildAuditInsertStatement(auth, {
        action: 'LOCK_DATE_OVERRIDE',
        referenceId: transferId,
        actorId,
        summaryText: `Lock date override on ${transferId} (${date} <= ${lockCheck.lockDate})`,
        payload: { transferId, targetDate: date, lockDate: lockCheck.lockDate, reason: lockCheck.reason },
        now,
        guardSql: `EXISTS(SELECT 1 FROM owner_bank_transfers WHERE transfer_id=?)`,
        guardBindings: [transferId],
      }),
    );
  }

  stmts.push(auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings));

  const results = await auth.db.batch<D1QueryResultLike>(stmts);
  if (results.some((r) => r?.success !== true)) throw new Error('Bank transfer unavailable');
  if ((results[results.length - 1]?.results?.[0] as AllowedGateRow | undefined)?.allowed !== 1) {
    return { status: 'denied' };
  }
  if (!results[0]?.results?.length) {
    return { status: 'conflict', message: 'One or both bank accounts are inactive or missing.' };
  }
  return { status: 'created', transferId };
}

export async function readOwnerBankLedger(
  db: D1DatabaseLike,
  filters: { readonly bankAccountId?: unknown; readonly from?: unknown; readonly to?: unknown } = {},
): Promise<ReadOwnerBankLedgerResult> {
  const bankAccountId = filters?.bankAccountId;
  if (typeof bankAccountId !== 'string' || !BANK_ID.test(bankAccountId)) {
    return { status: 'invalid', message: 'Valid bankAccountId is required.' };
  }
  if (!(await hasTable(db, 'owner_bank_book'))) {
    return {
      status: 'ok',
      data: {
        entries: [],
        hasMore: false,
        totalDebit: 0,
        totalCredit: 0,
        openingBalance: 0,
        closingBalance: 0,
      },
    };
  }
  const acc = await db
    .prepare(
      `SELECT opening_paisa, current_balance_paisa FROM owner_bank_accounts WHERE account_id=? LIMIT 1`,
    )
    .bind(bankAccountId)
    .first<{ readonly opening_paisa: number; readonly current_balance_paisa: number }>();
  if (!acc) return { status: 'not-found' };

  const from = typeof filters.from === 'string' && DATE_RE.test(filters.from) ? filters.from : null;
  const to = typeof filters.to === 'string' && DATE_RE.test(filters.to) ? filters.to : null;

  const whereParts: string[] = ['bank_account_id=?'];
  const binds: unknown[] = [bankAccountId];
  if (from) {
    whereParts.push('entry_date >= ?');
    binds.push(from);
  }
  if (to) {
    whereParts.push('entry_date <= ?');
    binds.push(to);
  }

  const res = await db
    .prepare(`
    SELECT sequence, entry_id, entry_date, entry_type, debit_paisa, credit_paisa,
           reference_text, description_text, notes_text, reversal_of, is_reversed
    FROM owner_bank_book
    WHERE ${whereParts.join(' AND ')}
    ORDER BY entry_date DESC, sequence DESC LIMIT 1001
  `)
    .bind(...binds)
    .all<BankBookDbRow>();
  if (res?.success !== true || !Array.isArray(res.results)) {
    throw new Error('Bank ledger unavailable');
  }

  const rawRows = res.results;
  const hasMore = rawRows.length > 1000;
  const windowed = rawRows.slice(0, 1000);
  if (windowed.length > 1 && Number.isSafeInteger(windowed[0].sequence)) {
    windowed.reverse();
  }

  let running = acc.opening_paisa;
  if (windowed.length > 0 && (hasMore || from) && Number.isSafeInteger(windowed[0].sequence)) {
    const first = windowed[0];
    const pre = await db
      .prepare(`
      SELECT COALESCE(SUM(credit_paisa - debit_paisa), 0) AS pre_net_paisa
      FROM owner_bank_book
      WHERE bank_account_id=?
        AND (entry_date < ? OR (entry_date = ? AND sequence < ?))
    `)
      .bind(bankAccountId, first.entry_date, first.entry_date, first.sequence)
      .first<{ readonly pre_net_paisa?: number | null }>();
    if (typeof pre?.pre_net_paisa === 'number' && Number.isSafeInteger(pre.pre_net_paisa)) {
      running += pre.pre_net_paisa;
    }
  }

  let totalDebitPaisa = 0;
  let totalCreditPaisa = 0;
  const entries: OwnerBankLedgerEntry[] = [];
  for (const r of windowed) {
    running += r.credit_paisa - r.debit_paisa;
    if (from && r.entry_date < from) continue;
    if (to && r.entry_date > to) continue;
    totalDebitPaisa += r.debit_paisa;
    totalCreditPaisa += r.credit_paisa;
    entries.push({
      entryId: r.entry_id,
      date: r.entry_date,
      type: r.entry_type,
      debit: r.debit_paisa / 100,
      credit: r.credit_paisa / 100,
      balance: running / 100,
      reference: r.reference_text || '',
      description: r.description_text || '',
      notes: r.notes_text || '',
      reversalOf: r.reversal_of || '',
      isReversed: r.is_reversed === 1,
    });
  }
  return {
    status: 'ok',
    data: {
      entries,
      hasMore,
      totalDebit: totalDebitPaisa / 100,
      totalCredit: totalCreditPaisa / 100,
      openingBalance: acc.opening_paisa / 100,
      closingBalance: acc.current_balance_paisa / 100,
    },
  };
}

export async function addOwnerBankManualEntry(
  scope: OwnerOrStaffWriteScopeLike | null | undefined,
  {
    token,
    ownerSubject,
    payload,
  }: { readonly token?: unknown; readonly ownerSubject?: unknown; readonly payload?: unknown } = {},
): Promise<OwnerBankCashWriteOutcome> {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return { status: 'invalid', message: 'Invalid bank entry payload.' };
  }
  const rec = payload as Record<string, unknown>;
  const bankAccountId = rec.bankAccountId;
  const rawType = cleanText(rec.entryType ?? rec.type ?? '', 80);
  if (rawType === null) return { status: 'invalid', message: 'Invalid bank entry type.' };
  const typeSpec = BANK_MANUAL_ENTRY_TYPES.find((t) => t.key === rawType) || null;
  const direction: 'debit' | 'credit' =
    typeSpec && typeSpec.direction !== 'either'
      ? typeSpec.direction
      : rec.direction === 'debit' || rawType === 'Withdrawal'
        ? 'debit'
        : 'credit';
  const amountPaisa = parsePaisa(rec.amount, { allowNegative: false, allowZero: false });
  const chargePaisa =
    rec.chargeAmount === undefined || rec.chargeAmount === null || rec.chargeAmount === ''
      ? 0
      : parsePaisa(rec.chargeAmount, { allowNegative: false, allowZero: true });
  const today = dhakaTodayIso();
  const date = typeof rec.date === 'string' && DATE_RE.test(rec.date) ? rec.date : today;
  const entryType = rawType || (direction === 'debit' ? 'Manual Debit' : 'Manual Credit');
  const reference = cleanText(rec.reference ?? '', 120);
  const description = cleanText(rec.description ?? '', 250);
  const notes = cleanText(rec.notes ?? '', 250);
  const backdateReason = cleanText(rec.backdateReason ?? '', 250);
  const opId =
    rec.operationId === undefined || rec.operationId === null || rec.operationId === ''
      ? null
      : typeof rec.operationId === 'string' && OP_ID_RE.test(rec.operationId)
        ? rec.operationId
        : undefined;
  if (
    typeof bankAccountId !== 'string' ||
    !BANK_ID.test(bankAccountId) ||
    amountPaisa === null ||
    chargePaisa === null ||
    reference === null ||
    description === null ||
    notes === null ||
    backdateReason === null ||
    opId === undefined
  ) {
    return { status: 'invalid', message: 'Valid bank account and positive amount are required.' };
  }
  const auth = await authContext(scope, token);
  if (!auth) return { status: 'denied' };

  const has0044 = await hasMigration0044(auth.db);
  if (has0044 && date !== today && !backdateReason) {
    return {
      status: 'invalid',
      code: 'BACKDATE_REASON_REQUIRED',
      message: 'A backdate reason is required when entry date is not today.',
    };
  }

  const { actorId, isOwnerOrAdmin } = await resolveActorRoleAndId(auth, ownerSubject);
  const lockCheck = await checkPostingLockDate(auth, {
    targetDate: date,
    isOwnerOrAdmin,
    overrideLockDate: rec.overrideLockDate,
    overrideReason: rec.overrideReason,
  });
  if (!lockCheck.ok) return lockCheck.outcome;

  // Unified Cash <-> Bank double-leg path for Cash Deposit / Cash Withdrawal on 0044-enabled shops
  if (has0044 && (entryType === 'Cash Deposit' || entryType === 'Cash Withdrawal')) {
    return executeUnifiedCashBankTransfer(auth, {
      direction: entryType === 'Cash Deposit' ? 'CashToBank' : 'BankToCash',
      bankAccountId,
      amountPaisa,
      chargePaisa,
      date,
      backdateReason,
      reference,
      notes: notes || description,
      operationId: opId,
      actorId,
      isOwnerOrAdmin,
      allowCashOverdraft: rec.allowCashOverdraft === true,
      lockCheck,
    });
  }

  const now = Date.now();
  const entryId = nextOwnerRecordId('BKE-', now);
  const debitPaisa = direction === 'debit' ? amountPaisa : 0;
  const creditPaisa = direction === 'credit' ? amountPaisa : 0;
  const deltaPaisa = creditPaisa - debitPaisa;

  const stmts: D1PreparedStatementLike[] = [
    auth.db
      .prepare(`
      INSERT INTO owner_bank_book(entry_id, bank_account_id, entry_date, entry_type, debit_paisa, credit_paisa, reference_text, description_text, notes_text, actor_id, created_at_ms)
      SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
      WHERE ${auth.sql} AND EXISTS(SELECT 1 FROM owner_bank_accounts WHERE account_id=? AND status='Active')
      RETURNING entry_id
    `)
      .bind(
        entryId,
        bankAccountId,
        date,
        entryType,
        debitPaisa,
        creditPaisa,
        reference,
        description,
        notes,
        actorId,
        now,
        ...auth.bindings,
        bankAccountId,
      ),
    auth.db
      .prepare(`
      UPDATE owner_bank_accounts SET current_balance_paisa = current_balance_paisa + ?
      WHERE account_id=? AND status='Active' AND ${auth.sql}
        AND EXISTS(SELECT 1 FROM owner_bank_book WHERE entry_id=?)
    `)
      .bind(deltaPaisa, bankAccountId, ...auth.bindings, entryId),
  ];

  const hasAudit = await hasTable(auth.db, 'owner_audit_events');
  if (entryType === 'Opening Balance Adjustment' && hasAudit) {
    stmts.push(
      buildAuditInsertStatement(auth, {
        action: 'BANK_OPENING_BALANCE_ADJUSTMENT',
        referenceId: entryId,
        actorId,
        summaryText: `Opening Balance Adjustment on ${bankAccountId} (${deltaPaisa / 100})`,
        payload: { bankAccountId, entryId, deltaPaisa, notes },
        now,
        guardSql: `EXISTS(SELECT 1 FROM owner_bank_book WHERE entry_id=?)`,
        guardBindings: [entryId],
      }),
    );
  }
  if (lockCheck.overrideUsed && hasAudit) {
    stmts.push(
      buildAuditInsertStatement(auth, {
        action: 'LOCK_DATE_OVERRIDE',
        referenceId: entryId,
        actorId,
        summaryText: `Lock date override on ${entryId} (${date} <= ${lockCheck.lockDate})`,
        payload: { entryId, targetDate: date, lockDate: lockCheck.lockDate, reason: lockCheck.reason },
        now,
        guardSql: `EXISTS(SELECT 1 FROM owner_bank_book WHERE entry_id=?)`,
        guardBindings: [entryId],
      }),
    );
  }
  stmts.push(auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings));

  const results = await auth.db.batch<D1QueryResultLike>(stmts);
  if (results.some((r) => r?.success !== true)) throw new Error('Bank manual entry unavailable');
  if ((results[results.length - 1]?.results?.[0] as AllowedGateRow | undefined)?.allowed !== 1) {
    return { status: 'denied' };
  }
  if (!results[0]?.results?.length) return { status: 'not-found' };
  return { status: 'created', entryId };
}

export async function reverseOwnerBankEntry(
  scope: OwnerOrStaffWriteScopeLike | null | undefined,
  {
    token,
    ownerSubject,
    entryId,
    reason = '',
    deleteLog = null,
    allowCashOverdraft = false,
    overrideLockDate = false,
    overrideReason = '',
  }: {
    readonly token?: unknown;
    readonly ownerSubject?: unknown;
    readonly entryId?: unknown;
    readonly reason?: unknown;
    readonly deleteLog?: { readonly deleteId?: string } | null;
    readonly allowCashOverdraft?: unknown;
    readonly overrideLockDate?: unknown;
    readonly overrideReason?: unknown;
  } = {},
): Promise<OwnerBankCashWriteOutcome> {
  if (typeof entryId !== 'string' || !ENTRY_ID.test(entryId)) {
    return { status: 'invalid', message: 'Invalid bank entry ID.' };
  }
  const cleanReason = cleanText(reason, 250);
  if (!cleanReason) return { status: 'invalid', message: 'Reversal reason is required.' };
  const auth = await authContext(scope, token);
  if (!auth) return { status: 'denied' };

  const orig = await auth.db
    .prepare(`
    SELECT entry_id, bank_account_id, entry_date, debit_paisa, credit_paisa, description_text, is_reversed, reversal_of
    FROM owner_bank_book WHERE entry_id=? LIMIT 1
  `)
    .bind(entryId)
    .first<BankBookDbRow>();
  if (!orig) {
    const [gate] = await auth.db.batch<D1QueryResultLike>([
      auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings),
    ]);
    return (gate?.results?.[0] as AllowedGateRow | undefined)?.allowed === 1
      ? { status: 'not-found' }
      : { status: 'denied' };
  }
  if (orig.reversal_of || orig.is_reversed === 1) {
    const [gate] = await auth.db.batch<D1QueryResultLike>([
      auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings),
    ]);
    if ((gate?.results?.[0] as AllowedGateRow | undefined)?.allowed !== 1) return { status: 'denied' };
    return orig.reversal_of
      ? { status: 'conflict', message: 'Reversal entries cannot be reversed.' }
      : { status: 'conflict', message: 'Entry was already reversed.' };
  }

  const { actorId, isOwnerOrAdmin } = await resolveActorRoleAndId(auth, ownerSubject);
  const lockCheck = await checkPostingLockDate(auth, {
    targetDate: orig.entry_date,
    isOwnerOrAdmin,
    overrideLockDate,
    overrideReason,
  });
  if (!lockCheck.ok) return lockCheck.outcome;

  const has0044 = await hasMigration0044(auth.db);
  const linkedTransfer = has0044
    ? await auth.db
        .prepare(`
          SELECT transfer_id, direction, from_account_id, to_account_id, bank_account_id,
                 bank_entry_id, counter_bank_entry_id, cash_entry_id,
                 amount_paisa, charge_paisa, charge_entry_id, transfer_date, is_reversed
          FROM owner_cash_bank_transfers
          WHERE (bank_entry_id=? OR counter_bank_entry_id=? OR charge_entry_id=?) AND is_reversed=0
          LIMIT 1
        `)
        .bind(entryId, entryId, entryId)
        .first<CashBankTransferDbRow>()
    : null;

  const wantDeleteLog = Boolean(
    deleteLog && typeof deleteLog.deleteId === 'string' && deleteLog.deleteId,
  );
  if (wantDeleteLog && !(await hasTable(auth.db, 'owner_delete_log'))) {
    throw new Error('owner_delete_log table required for atomic deletion');
  }

  const now = Date.now();
  const suffix = nextOwnerRecordSuffix(now);
  const revId = 'BKE-REV-' + suffix;
  const today = dhakaTodayIso(now);
  const hasAudit = await hasTable(auth.db, 'owner_audit_events');

  // Atomic 2-sided (+Fee) reversal when entry belongs to an owner_cash_bank_transfers record
  if (linkedTransfer) {
    let useCashOverdraft = false;
    if (linkedTransfer.direction === 'BankToCash' && linkedTransfer.cash_entry_id) {
      // Reversing Bank->Cash removes cash from drawer -> check session & overdraft guard
      const drawer = await readOpenCashDrawer(auth.db);
      if (!drawer) {
        const [gate] = await auth.db.batch<D1QueryResultLike>([
          auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings),
        ]);
        if ((gate?.results?.[0] as AllowedGateRow | undefined)?.allowed !== 1) return { status: 'denied' };
        return { status: 'session-required', message: 'An open Cash Session is required to reverse a Cash withdrawal.' };
      }
      if (drawer.drawerPaisa < linkedTransfer.amount_paisa) {
        if (!isOwnerOrAdmin) {
          return {
            status: 'denied',
            code: 'OWNER_CASH_INSUFFICIENT_DRAWER',
            message: 'Insufficient cash drawer funds — staff cannot overdraft cash on reversal.',
          };
        }
        if (allowCashOverdraft !== true) {
          return {
            status: 'conflict',
            code: 'CASH_OVERDRAFT_CONFIRM_REQUIRED',
            message: 'Reversing this withdrawal will make the cash drawer negative. Confirm to proceed.',
          };
        }
        useCashOverdraft = true;
      }
    } else if (linkedTransfer.direction === 'CashToBank' && linkedTransfer.cash_entry_id) {
      const drawer = await readOpenCashDrawer(auth.db);
      if (!drawer) {
        const [gate] = await auth.db.batch<D1QueryResultLike>([
          auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings),
        ]);
        if ((gate?.results?.[0] as AllowedGateRow | undefined)?.allowed !== 1) return { status: 'denied' };
        return { status: 'session-required', message: 'An open Cash Session is required to reverse a Cash deposit.' };
      }
    }

    const mainEntryId = linkedTransfer.bank_entry_id;
    const mainDebitForRev = linkedTransfer.direction === 'CashToBank' ? linkedTransfer.amount_paisa : 0;
    const mainCreditForRev = linkedTransfer.direction === 'CashToBank' ? 0 : linkedTransfer.amount_paisa;
    const mainDelta = mainCreditForRev - mainDebitForRev;

    const stmts: D1PreparedStatementLike[] = [
      // Claim reversal atomically on transfer record
      auth.db
        .prepare(`
          UPDATE owner_cash_bank_transfers SET is_reversed=1, reversal_id=?
          WHERE transfer_id=? AND is_reversed=0 AND ${auth.sql}
          RETURNING transfer_id
        `)
        .bind(revId, linkedTransfer.transfer_id, ...auth.bindings),
      // Mark main bank entry reversed + insert reversal + restore balance
      auth.db
        .prepare(`
          UPDATE owner_bank_book SET is_reversed=1
          WHERE entry_id=? AND is_reversed=0 AND reversal_of='' AND ${auth.sql}
            AND EXISTS(SELECT 1 FROM owner_cash_bank_transfers WHERE transfer_id=? AND reversal_id=?)
        `)
        .bind(mainEntryId, ...auth.bindings, linkedTransfer.transfer_id, revId),
      auth.db
        .prepare(`
          INSERT INTO owner_bank_book(
            entry_id, bank_account_id, entry_date, entry_type, debit_paisa, credit_paisa,
            reference_text, description_text, notes_text, reversal_of, actor_id, created_at_ms
          )
          SELECT ?, ?, ?, 'Reversal', ?, ?, ?, ?, ?, ?, ?, ?
          WHERE ${auth.sql}
            AND EXISTS(SELECT 1 FROM owner_cash_bank_transfers WHERE transfer_id=? AND reversal_id=?)
            AND NOT EXISTS(SELECT 1 FROM owner_bank_book WHERE reversal_of=?)
        `)
        .bind(
          revId,
          linkedTransfer.bank_account_id,
          today,
          mainDebitForRev,
          mainCreditForRev,
          mainEntryId,
          'Reversal of ' + linkedTransfer.transfer_id,
          cleanReason,
          mainEntryId,
          actorId,
          now,
          ...auth.bindings,
          linkedTransfer.transfer_id,
          revId,
          mainEntryId,
        ),
      auth.db
        .prepare(`
          UPDATE owner_bank_accounts SET current_balance_paisa = current_balance_paisa + ?
          WHERE account_id=? AND ${auth.sql}
            AND EXISTS(SELECT 1 FROM owner_cash_bank_transfers WHERE transfer_id=? AND reversal_id=?)
        `)
        .bind(mainDelta, linkedTransfer.bank_account_id, ...auth.bindings, linkedTransfer.transfer_id, revId),
    ];

    // Counter bank leg (for BankToBank)
    if (linkedTransfer.direction === 'BankToBank' && linkedTransfer.counter_bank_entry_id) {
      const counterRevId = 'BKE-REVC-' + suffix;
      stmts.push(
        auth.db
          .prepare(`
            UPDATE owner_bank_book SET is_reversed=1
            WHERE entry_id=? AND is_reversed=0 AND reversal_of='' AND ${auth.sql}
              AND EXISTS(SELECT 1 FROM owner_cash_bank_transfers WHERE transfer_id=? AND reversal_id=?)
          `)
          .bind(linkedTransfer.counter_bank_entry_id, ...auth.bindings, linkedTransfer.transfer_id, revId),
        auth.db
          .prepare(`
            INSERT INTO owner_bank_book(
              entry_id, bank_account_id, entry_date, entry_type, debit_paisa, credit_paisa,
              reference_text, description_text, notes_text, reversal_of, actor_id, created_at_ms
            )
            SELECT ?, ?, ?, 'Reversal', ?, 0, ?, ?, ?, ?, ?, ?
            WHERE ${auth.sql}
              AND EXISTS(SELECT 1 FROM owner_cash_bank_transfers WHERE transfer_id=? AND reversal_id=?)
              AND NOT EXISTS(SELECT 1 FROM owner_bank_book WHERE reversal_of=?)
          `)
          .bind(
            counterRevId,
            linkedTransfer.to_account_id,
            today,
            linkedTransfer.amount_paisa,
            linkedTransfer.counter_bank_entry_id,
            'Reversal of ' + linkedTransfer.transfer_id,
            cleanReason,
            linkedTransfer.counter_bank_entry_id,
            actorId,
            now,
            ...auth.bindings,
            linkedTransfer.transfer_id,
            revId,
            linkedTransfer.counter_bank_entry_id,
          ),
        auth.db
          .prepare(`
            UPDATE owner_bank_accounts SET current_balance_paisa = current_balance_paisa - ?
            WHERE account_id=? AND ${auth.sql}
              AND EXISTS(SELECT 1 FROM owner_cash_bank_transfers WHERE transfer_id=? AND reversal_id=?)
          `)
          .bind(linkedTransfer.amount_paisa, linkedTransfer.to_account_id, ...auth.bindings, linkedTransfer.transfer_id, revId),
      );
    }

    // Linked transfer fee leg
    if (linkedTransfer.charge_paisa > 0 && linkedTransfer.charge_entry_id) {
      const feeRevId = 'BKE-REVF-' + suffix;
      stmts.push(
        auth.db
          .prepare(`
            UPDATE owner_bank_book SET is_reversed=1
            WHERE entry_id=? AND is_reversed=0 AND reversal_of='' AND ${auth.sql}
              AND EXISTS(SELECT 1 FROM owner_cash_bank_transfers WHERE transfer_id=? AND reversal_id=?)
          `)
          .bind(linkedTransfer.charge_entry_id, ...auth.bindings, linkedTransfer.transfer_id, revId),
        auth.db
          .prepare(`
            INSERT INTO owner_bank_book(
              entry_id, bank_account_id, entry_date, entry_type, debit_paisa, credit_paisa,
              reference_text, description_text, notes_text, reversal_of, actor_id, created_at_ms
            )
            SELECT ?, ?, ?, 'Reversal', 0, ?, ?, ?, ?, ?, ?, ?
            WHERE ${auth.sql}
              AND EXISTS(SELECT 1 FROM owner_cash_bank_transfers WHERE transfer_id=? AND reversal_id=?)
              AND NOT EXISTS(SELECT 1 FROM owner_bank_book WHERE reversal_of=?)
          `)
          .bind(
            feeRevId,
            linkedTransfer.bank_account_id,
            today,
            linkedTransfer.charge_paisa,
            linkedTransfer.charge_entry_id,
            'Fee reversal of ' + linkedTransfer.transfer_id,
            cleanReason,
            linkedTransfer.charge_entry_id,
            actorId,
            now,
            ...auth.bindings,
            linkedTransfer.transfer_id,
            revId,
            linkedTransfer.charge_entry_id,
          ),
        auth.db
          .prepare(`
            UPDATE owner_bank_accounts SET current_balance_paisa = current_balance_paisa + ?
            WHERE account_id=? AND ${auth.sql}
              AND EXISTS(SELECT 1 FROM owner_cash_bank_transfers WHERE transfer_id=? AND reversal_id=?)
          `)
          .bind(linkedTransfer.charge_paisa, linkedTransfer.bank_account_id, ...auth.bindings, linkedTransfer.transfer_id, revId),
      );
    }

    // Linked cash leg (for CashToBank / BankToCash)
    if (linkedTransfer.cash_entry_id && (linkedTransfer.direction === 'CashToBank' || linkedTransfer.direction === 'BankToCash')) {
      const cashRevId = 'CSH-REV-' + suffix;
      const cashDebit = linkedTransfer.direction === 'BankToCash' ? linkedTransfer.amount_paisa : 0;
      const cashCredit = linkedTransfer.direction === 'CashToBank' ? linkedTransfer.amount_paisa : 0;
      stmts.push(
        auth.db
          .prepare(`
            INSERT INTO owner_cash_book(
              entry_id, operation_id, cash_sequence, entry_date, source_module, source_id,
              debit_paisa, credit_paisa, description_text, notes_text, actor_id, created_at_ms, allow_overdraft
            )
            SELECT ?, NULL, s.sequence, ?, 'Finance Delete', ?, ?, ?, ?, ?, ?, ?, ?
            FROM owner_mvp_cash_sessions s
            WHERE s.status='Open' AND ${auth.sql}
              AND EXISTS(SELECT 1 FROM owner_cash_bank_transfers WHERE transfer_id=? AND reversal_id=?)
            ORDER BY s.sequence DESC LIMIT 1
          `)
          .bind(
            cashRevId,
            today,
            linkedTransfer.transfer_id,
            cashDebit,
            cashCredit,
            'Reversal of ' + linkedTransfer.transfer_id,
            cleanReason,
            actorId,
            now,
            useCashOverdraft ? 1 : 0,
            ...auth.bindings,
            linkedTransfer.transfer_id,
            revId,
          ),
      );
      if (useCashOverdraft && hasAudit) {
        stmts.push(
          buildAuditInsertStatement(auth, {
            action: 'CASH_DRAWER_OVERDRAFT_OVERRIDE',
            referenceId: cashRevId,
            actorId,
            summaryText: `Owner/Admin cash overdraft override reversing ${linkedTransfer.transfer_id}`,
            payload: { transferId: linkedTransfer.transfer_id, cashRevId, amountPaisa: linkedTransfer.amount_paisa },
            now,
            guardSql: `EXISTS(SELECT 1 FROM owner_cash_bank_transfers WHERE transfer_id=? AND reversal_id=?)`,
            guardBindings: [linkedTransfer.transfer_id, revId],
          }),
        );
      }
    }

    if (lockCheck.overrideUsed && hasAudit) {
      stmts.push(
        buildAuditInsertStatement(auth, {
          action: 'LOCK_DATE_OVERRIDE',
          referenceId: linkedTransfer.transfer_id,
          actorId,
          summaryText: `Lock date override reversing ${linkedTransfer.transfer_id}`,
          payload: { transferId: linkedTransfer.transfer_id, lockDate: lockCheck.lockDate, reason: lockCheck.reason },
          now,
          guardSql: `EXISTS(SELECT 1 FROM owner_cash_bank_transfers WHERE transfer_id=? AND reversal_id=?)`,
          guardBindings: [linkedTransfer.transfer_id, revId],
        }),
      );
    }

    stmts.push(auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings));

    let results: readonly D1QueryResultLike[];
    try {
      results = await auth.db.batch<D1QueryResultLike>(stmts);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err ?? '');
      if (/OWNER_CASH_INSUFFICIENT_DRAWER/.test(msg)) {
        return isOwnerOrAdmin
          ? { status: 'conflict', code: 'CASH_OVERDRAFT_CONFIRM_REQUIRED', message: 'Cash overdraft confirmation required.' }
          : { status: 'denied', code: 'OWNER_CASH_INSUFFICIENT_DRAWER', message: 'Staff cannot overdraft cash.' };
      }
      if (/OWNER_CASH_SESSION_REQUIRED/.test(msg)) return { status: 'session-required' };
      throw err;
    }
    if (results.some((r) => r?.success !== true)) throw new Error('Bank transfer reversal unavailable');
    if ((results[results.length - 1]?.results?.[0] as AllowedGateRow | undefined)?.allowed !== 1) {
      return { status: 'denied' };
    }
    if (!results[0]?.results?.length) return { status: 'conflict', message: 'Transfer was already reversed.' };
    return { status: 'reversed', reversalEntryId: revId };
  }

  // Standard standalone bank entry reversal (preserves deterministic TOCTOU behavior)
  const deltaPaisa = orig.debit_paisa - orig.credit_paisa;
  const stmts: D1PreparedStatementLike[] = [
    auth.db
      .prepare(`
      UPDATE owner_bank_book SET is_reversed=1
      WHERE entry_id=? AND is_reversed=0 AND reversal_of='' AND ${auth.sql}
      RETURNING entry_id
    `)
      .bind(entryId, ...auth.bindings),
    auth.db
      .prepare(`
      INSERT INTO owner_bank_book(entry_id, bank_account_id, entry_date, entry_type, debit_paisa, credit_paisa, reference_text, description_text, notes_text, reversal_of, actor_id, created_at_ms)
      SELECT ?, ?, ?, 'Reversal', ?, ?, ?, ?, ?, ?, ?, ?
      WHERE ${auth.sql}
        AND EXISTS(SELECT 1 FROM owner_bank_book WHERE entry_id=? AND is_reversed=1 AND reversal_of='')
        AND NOT EXISTS(SELECT 1 FROM owner_bank_book WHERE reversal_of=?)
    `)
      .bind(
        revId,
        orig.bank_account_id,
        today,
        orig.credit_paisa,
        orig.debit_paisa,
        entryId,
        'Reversal of ' + entryId,
        cleanReason,
        entryId,
        actorId,
        now,
        ...auth.bindings,
        entryId,
        entryId,
      ),
    auth.db
      .prepare(`
      UPDATE owner_bank_accounts SET current_balance_paisa = current_balance_paisa + ?
      WHERE account_id=? AND ${auth.sql}
        AND EXISTS(SELECT 1 FROM owner_bank_book WHERE entry_id=?)
    `)
      .bind(deltaPaisa, orig.bank_account_id, ...auth.bindings, revId),
  ];

  if (wantDeleteLog && deleteLog?.deleteId) {
    const amt = Math.max(Number(orig.debit_paisa || 0), Number(orig.credit_paisa || 0));
    stmts.push(
      auth.db
        .prepare(`
        INSERT INTO owner_delete_log(
          delete_id, module_key, record_id, record_date, amount_paisa, display_name,
          reason_text, snapshot_json, actor_id, created_at_ms
        )
        SELECT ?, 'bank', ?, ?, ?, ?, ?, ?, ?, ?
        WHERE ${auth.sql} AND EXISTS(SELECT 1 FROM owner_bank_book WHERE entry_id=?)
      `)
        .bind(
          deleteLog.deleteId,
          entryId,
          orig.entry_date || today,
          amt,
          orig.description_text || entryId,
          cleanReason,
          JSON.stringify({ reversalEntryId: revId }),
          actorId,
          now,
          ...auth.bindings,
          revId,
        ),
    );
  }
  if (lockCheck.overrideUsed && hasAudit) {
    stmts.push(
      buildAuditInsertStatement(auth, {
        action: 'LOCK_DATE_OVERRIDE',
        referenceId: entryId,
        actorId,
        summaryText: `Lock date override reversing ${entryId}`,
        payload: { entryId, lockDate: lockCheck.lockDate, reason: lockCheck.reason },
        now,
        guardSql: `EXISTS(SELECT 1 FROM owner_bank_book WHERE entry_id=?)`,
        guardBindings: [revId],
      }),
    );
  }
  stmts.push(auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings));

  const results = await auth.db.batch<D1QueryResultLike>(stmts);
  if (results.some((r) => r?.success !== true)) throw new Error('Bank reversal unavailable');
  if ((results[results.length - 1]?.results?.[0] as AllowedGateRow | undefined)?.allowed !== 1) {
    return { status: 'denied' };
  }
  if (!results[0]?.results?.length) return { status: 'conflict', message: 'Entry already reversed.' };
  return { status: 'reversed', reversalEntryId: revId };
}

export async function readOwnerCashReconciliationRows(
  db: D1DatabaseLike,
): Promise<{ readonly rows: OwnerCashReconciliationRow[]; readonly summary: { readonly totalSessions: number } }> {
  if (!(await hasTable(db, 'owner_mvp_cash_sessions'))) {
    return { rows: [], summary: { totalSessions: 0 } };
  }
  const res = await db
    .prepare(`
    SELECT sequence, status, opening_paisa, started_at_ms, closed_at_ms
    FROM owner_mvp_cash_sessions
    ORDER BY sequence DESC LIMIT 200
  `)
    .all<CashSessionDbRow>();
  if (res?.success !== true || !Array.isArray(res.results)) {
    throw new Error('Cash reconciliation rows unavailable');
  }
  const rows: OwnerCashReconciliationRow[] = res.results.map((r) => ({
    sessionId: 'CS-' + String(r.sequence).padStart(6, '0'),
    status: r.status,
    date: dhakaTodayIso(r.started_at_ms),
    openingCash: r.opening_paisa / 100,
    startedAt: new Date(r.started_at_ms).toISOString(),
    closedAt: r.closed_at_ms ? new Date(r.closed_at_ms).toISOString() : '',
  }));
  return { rows, summary: { totalSessions: rows.length } };
}

function parseSessionSequence(sessionId: string): number | null {
  const m = sessionId.trim().match(/^(?:CS-)?0*(\d+)$/i);
  if (!m) return null;
  const seq = Number(m[1]);
  return Number.isSafeInteger(seq) && seq > 0 ? seq : null;
}

export async function readOwnerCashReconciliationCandidates(
  db: D1DatabaseLike,
  { sessionId, phase }: { readonly sessionId?: unknown; readonly phase?: unknown } = {},
): Promise<
  | { readonly status: 'invalid'; readonly message: string }
  | {
      readonly status: 'ok';
      readonly data: {
        readonly sessionId: string;
        readonly phase: 'Opening' | 'Closing';
        readonly requiredAmount: 0;
        readonly requiredDirection: '';
        readonly selectedEntryIds: unknown[];
        readonly candidates: readonly OwnerCashReconciliationCandidate[];
      };
    }
> {
  const normalizedPhase = normalizeReconciliationPhase(phase);
  if (typeof sessionId !== 'string' || !sessionId.trim() || !normalizedPhase) {
    return { status: 'invalid', message: 'Valid sessionId and phase (Opening/Closing) are required.' };
  }
  const cleanSessionId = sessionId.trim();
  let selectedEntryIds: unknown[] = [];
  if (await hasTable(db, 'owner_cash_reconciliation_explanations')) {
    const row = await db
      .prepare(`
      SELECT entry_ids_json FROM owner_cash_reconciliation_explanations
      WHERE session_id=? AND phase=? LIMIT 1
    `)
      .bind(cleanSessionId, normalizedPhase)
      .first<{ readonly entry_ids_json?: string | null }>();
    if (row?.entry_ids_json) {
      const parsed: unknown = JSON.parse(row.entry_ids_json);
      selectedEntryIds = Array.isArray(parsed) ? parsed : [];
    }
  }

  const candidates: OwnerCashReconciliationCandidate[] = [];
  const seq = parseSessionSequence(cleanSessionId);
  if (seq !== null) {
    const hasOverdraftCol = await hasCashBookOverdraftCol(db);
    if (await hasTable(db, 'owner_cash_book')) {
      const cbSql = hasOverdraftCol
        ? `SELECT entry_id, entry_date, source_module, source_id, debit_paisa, credit_paisa,
                  description_text, notes_text, allow_overdraft
           FROM owner_cash_book
           WHERE cash_sequence=? AND source_module <> 'Manual Adjustment'
           ORDER BY sequence DESC LIMIT 200`
        : `SELECT entry_id, entry_date, source_module, source_id, debit_paisa, credit_paisa,
                  description_text, notes_text, 0 AS allow_overdraft
           FROM owner_cash_book
           WHERE cash_sequence=? AND source_module <> 'Manual Adjustment'
           ORDER BY sequence DESC LIMIT 200`;
      const cbRes = await db.prepare(cbSql).bind(seq).all<UnifiedCashBookDbRow>();
      if (cbRes?.success === true && Array.isArray(cbRes.results)) {
        for (const r of cbRes.results) {
          const isOut = r.debit_paisa > 0;
          candidates.push({
            entryId: r.entry_id,
            date: r.entry_date,
            sourceModule: r.source_module,
            sourceId: r.source_id,
            direction: isOut ? 'out' : 'in',
            amount: (isOut ? r.debit_paisa : r.credit_paisa) / 100,
            description: r.description_text || '',
            notes: r.notes_text || '',
            isOverdraft: r.allow_overdraft === 1,
          });
        }
      }
    }

    if (await hasTable(db, 'owner_mvp_sale_cash_book')) {
      const sRes = await db
        .prepare(`
          SELECT b.sale_sequence, b.received_paisa, r.created_at_ms
          FROM owner_mvp_sale_cash_book b
          LEFT JOIN owner_mvp_sale_receipts r ON r.sequence=b.sale_sequence
          WHERE b.cash_sequence=?
          ORDER BY b.sale_sequence DESC LIMIT 200
        `)
        .bind(seq)
        .all<{ readonly sale_sequence: number; readonly received_paisa: number; readonly created_at_ms?: number | null }>();
      if (sRes?.success === true && Array.isArray(sRes.results)) {
        for (const r of sRes.results) {
          if (!Number.isSafeInteger(r?.sale_sequence)) continue;
          const sid = 'SAL-' + String(r.sale_sequence);
          candidates.push({
            entryId: 'SAL-CSH-' + String(r.sale_sequence),
            date: r.created_at_ms ? dhakaTodayIso(r.created_at_ms) : '',
            sourceModule: 'Sale',
            sourceId: sid,
            direction: 'in',
            amount: Number(r.received_paisa || 0) / 100,
            description: 'Cash sale ' + sid,
            notes: '',
            isOverdraft: false,
          });
        }
      }
    }

    if (await hasTable(db, 'owner_mvp_return_cash_book')) {
      const rRes = await db
        .prepare(`
          SELECT b.return_sequence, b.debit_paisa, r.return_date
          FROM owner_mvp_return_cash_book b
          LEFT JOIN owner_mvp_sale_return_receipts r ON r.sequence=b.return_sequence
          WHERE b.cash_sequence=?
          ORDER BY b.return_sequence DESC LIMIT 200
        `)
        .bind(seq)
        .all<{ readonly return_sequence: number; readonly debit_paisa: number; readonly return_date?: string | null }>();
      if (rRes?.success === true && Array.isArray(rRes.results)) {
        for (const r of rRes.results) {
          if (!Number.isSafeInteger(r?.return_sequence)) continue;
          const rid = 'RET-' + String(r.return_sequence);
          candidates.push({
            entryId: 'RET-CSH-' + String(r.return_sequence),
            date: r.return_date || '',
            sourceModule: 'Sales Return',
            sourceId: rid,
            direction: 'out',
            amount: Number(r.debit_paisa || 0) / 100,
            description: 'Cash return ' + rid,
            notes: '',
            isOverdraft: false,
          });
        }
      }
    }

    if (await hasTable(db, 'owner_mvp_supplier_payment_cash_book')) {
      const pRes = await db
        .prepare(`
          SELECT b.payment_sequence, b.paid_paisa, r.paid_date, r.supplier_id
          FROM owner_mvp_supplier_payment_cash_book b
          LEFT JOIN owner_mvp_supplier_cash_payment_receipts r ON r.sequence=b.payment_sequence
          WHERE b.cash_sequence=?
          ORDER BY b.payment_sequence DESC LIMIT 200
        `)
        .bind(seq)
        .all<{ readonly payment_sequence: number; readonly paid_paisa: number; readonly paid_date?: string | null; readonly supplier_id?: string | null }>();
      if (pRes?.success === true && Array.isArray(pRes.results)) {
        for (const r of pRes.results) {
          if (!Number.isSafeInteger(r?.payment_sequence)) continue;
          const pid = r.supplier_id || 'SUP-' + String(r.payment_sequence);
          candidates.push({
            entryId: 'SUP-CSH-' + String(r.payment_sequence),
            date: r.paid_date || '',
            sourceModule: 'Supplier Payment',
            sourceId: pid,
            direction: 'out',
            amount: Number(r.paid_paisa || 0) / 100,
            description: 'Supplier cash pay ' + pid,
            notes: '',
            isOverdraft: false,
          });
        }
      }
    }
  }

  return {
    status: 'ok',
    data: {
      sessionId: cleanSessionId,
      phase: normalizedPhase,
      requiredAmount: 0,
      requiredDirection: '',
      selectedEntryIds,
      candidates,
    },
  };
}

export async function saveOwnerCashReconciliationExplanation(
  scope: OwnerOrStaffWriteScopeLike | null | undefined,
  {
    token,
    ownerSubject,
    sessionId,
    phase,
    entryIds,
  }: {
    readonly token?: unknown;
    readonly ownerSubject?: unknown;
    readonly sessionId?: unknown;
    readonly phase?: unknown;
    readonly entryIds?: unknown;
  } = {},
): Promise<OwnerBankCashWriteOutcome> {
  const normalizedPhase = normalizeReconciliationPhase(phase);
  if (typeof sessionId !== 'string' || !sessionId.trim() || !normalizedPhase || !Array.isArray(entryIds)) {
    return { status: 'invalid', message: 'Valid sessionId, phase, and entryIds array are required.' };
  }
  const cleanSessionId = sessionId.trim();
  const cleanIds = entryIds
    .map((id) => String(id ?? '').trim())
    .filter(Boolean)
    .slice(0, 100);
  const auth = await authContext(scope, token);
  if (!auth) return { status: 'denied' };
  const now = Date.now();
  const { actorId } = await resolveActorRoleAndId(auth, ownerSubject);

  const [ins, gate] = await auth.db.batch<D1QueryResultLike>([
    auth.db
      .prepare(`
      INSERT INTO owner_cash_reconciliation_explanations(session_id, phase, entry_ids_json, actor_id, updated_at_ms)
      SELECT ?, ?, ?, ?, ? WHERE ${auth.sql}
      ON CONFLICT(session_id, phase) DO UPDATE
        SET entry_ids_json=excluded.entry_ids_json, actor_id=excluded.actor_id, updated_at_ms=excluded.updated_at_ms
        WHERE ${auth.sql}
    `)
      .bind(cleanSessionId, normalizedPhase, JSON.stringify(cleanIds), actorId, now, ...auth.bindings, ...auth.bindings),
    auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings),
  ]);
  if (!ins?.success || !gate?.success) {
    throw new Error('Cash reconciliation explanation unavailable');
  }
  if ((gate.results?.[0] as AllowedGateRow | undefined)?.allowed !== 1) return { status: 'denied' };
  return { status: 'saved', sessionId: cleanSessionId, phase: normalizedPhase };
}

export const CASH_BOOK_SOURCE_MODULES: ReadonlySet<string> = Object.freeze(
  new Set([
    'Expense',
    'Expense Update',
    'Expense Delete',
    'Finance',
    'Finance Edit',
    'Finance Delete',
    'Customer Payment',
    'Customer Advance Refund',
    'Customer Payment Edit',
    'Customer Payment Delete',
    'Supplier Payment Edit',
    'Supplier Payment Delete',
    'Vendor Pay',
    'Vendor Receipt',
    'Vendor Edit',
    'Vendor Delete',
    'Purchase Return',
    'Sales Return Batch',
    'Return Reversal',
    'Manual Adjustment',
  ]),
);

function matchCashReplay(
  existing: CashBookReplayRow,
  {
    sourceModule,
    sourceId,
    debitPaisa,
    creditPaisa,
    entryDate,
  }: {
    readonly sourceModule: string;
    readonly sourceId: string;
    readonly debitPaisa: number;
    readonly creditPaisa: number;
    readonly entryDate: string;
  },
): boolean {
  return (
    existing.source_module === sourceModule &&
    existing.source_id === sourceId &&
    existing.debit_paisa === debitPaisa &&
    existing.credit_paisa === creditPaisa &&
    existing.entry_date === entryDate
  );
}

export async function postOwnerCashBookEntry(
  scope: OwnerOrStaffWriteScopeLike | null | undefined,
  {
    token,
    ownerSubject,
    operationId = null,
    sourceModule,
    sourceId,
    direction,
    amountPaisa,
    entryDate,
    description = '',
    notes = '',
    allowCashOverdraft = false,
  }: PostOwnerCashBookEntryOptions = {},
): Promise<OwnerBankCashWriteOutcome> {
  if (typeof sourceModule !== 'string' || !CASH_BOOK_SOURCE_MODULES.has(sourceModule)) {
    return { status: 'invalid', message: 'Unsupported Cash Book source module.' };
  }
  const cleanSourceId = cleanText(sourceId, 64);
  const cleanDesc = cleanText(description ?? '', 250);
  const cleanNotes = cleanText(notes ?? '', 250);
  const date = typeof entryDate === 'string' && DATE_RE.test(entryDate) ? entryDate : dhakaTodayIso();
  const opId =
    operationId === null || operationId === undefined || operationId === ''
      ? null
      : typeof operationId === 'string' && OP_ID_RE.test(operationId)
        ? operationId
        : undefined;
  if (
    !cleanSourceId ||
    cleanDesc === null ||
    cleanNotes === null ||
    opId === undefined ||
    (direction !== 'in' && direction !== 'out') ||
    typeof amountPaisa !== 'number' ||
    !Number.isSafeInteger(amountPaisa) ||
    amountPaisa <= 0 ||
    amountPaisa > MAX_PAISA
  ) {
    return { status: 'invalid', message: 'Invalid Cash Book entry.' };
  }

  const auth = await authContext(scope, token);
  if (!auth) return { status: 'denied' };
  const debitPaisa = direction === 'out' ? amountPaisa : 0;
  const creditPaisa = direction === 'in' ? amountPaisa : 0;

  const authCheck = await auth.db
    .prepare(`SELECT ${auth.sql} AS allowed`)
    .bind(...auth.bindings)
    .first<AllowedGateRow>();
  if (authCheck?.allowed !== 1) return { status: 'denied' };

  const lookupReplay = async (): Promise<OwnerBankCashWriteOutcome | null> => {
    if (!opId) return null;
    const row = await auth.db
      .prepare(`
      SELECT entry_id, cash_sequence, source_module, source_id, debit_paisa, credit_paisa, entry_date
      FROM owner_cash_book WHERE operation_id=? LIMIT 1
    `)
      .bind(opId)
      .first<CashBookReplayRow>();
    if (!row) return null;
    return matchCashReplay(row, {
      sourceModule,
      sourceId: cleanSourceId,
      debitPaisa,
      creditPaisa,
      entryDate: date,
    })
      ? { status: 'replayed', entryId: row.entry_id, cashSequence: row.cash_sequence }
      : { status: 'conflict', message: 'Cash Book operation already exists with different details.' };
  };

  const prior = await lookupReplay();
  if (prior) return prior;

  const hasOverdraftCol = await hasCashBookOverdraftCol(auth.db);
  const { actorId, isOwnerOrAdmin } = await resolveActorRoleAndId(auth, ownerSubject);

  let useOverdraft = false;
  if (hasOverdraftCol && direction === 'out') {
    const drawer = await readOpenCashDrawer(auth.db);
    if (!drawer) return { status: 'session-required' };
    if (drawer.drawerPaisa < amountPaisa) {
      if (!isOwnerOrAdmin) {
        return {
          status: 'denied',
          code: 'OWNER_CASH_INSUFFICIENT_DRAWER',
          message: 'Insufficient cash drawer funds — staff cannot overdraft cash.',
        };
      }
      if (allowCashOverdraft !== true) {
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
  const entryId = nextOwnerRecordId('CSH-', now);
  const hasAudit = useOverdraft ? await hasTable(auth.db, 'owner_audit_events') : false;

  const stmts: D1PreparedStatementLike[] = [
    hasOverdraftCol
      ? auth.db
          .prepare(`
          INSERT INTO owner_cash_book(
            entry_id, operation_id, cash_sequence, entry_date, source_module, source_id,
            debit_paisa, credit_paisa, description_text, notes_text, actor_id, created_at_ms, allow_overdraft
          )
          SELECT ?, ?, s.sequence, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
          FROM owner_mvp_cash_sessions s
          WHERE s.status='Open' AND ${auth.sql}
            AND (? IS NULL OR NOT EXISTS(SELECT 1 FROM owner_cash_book WHERE operation_id=?))
          ORDER BY s.sequence DESC LIMIT 1
          RETURNING entry_id, cash_sequence
        `)
          .bind(
            entryId,
            opId,
            date,
            sourceModule,
            cleanSourceId,
            debitPaisa,
            creditPaisa,
            cleanDesc,
            cleanNotes,
            actorId,
            now,
            useOverdraft ? 1 : 0,
            ...auth.bindings,
            opId,
            opId,
          )
      : auth.db
          .prepare(`
          INSERT INTO owner_cash_book(
            entry_id, operation_id, cash_sequence, entry_date, source_module, source_id,
            debit_paisa, credit_paisa, description_text, notes_text, actor_id, created_at_ms
          )
          SELECT ?, ?, s.sequence, ?, ?, ?, ?, ?, ?, ?, ?, ?
          FROM owner_mvp_cash_sessions s
          WHERE s.status='Open' AND ${auth.sql}
            AND (? IS NULL OR NOT EXISTS(SELECT 1 FROM owner_cash_book WHERE operation_id=?))
          ORDER BY s.sequence DESC LIMIT 1
          RETURNING entry_id, cash_sequence
        `)
          .bind(
            entryId,
            opId,
            date,
            sourceModule,
            cleanSourceId,
            debitPaisa,
            creditPaisa,
            cleanDesc,
            cleanNotes,
            actorId,
            now,
            ...auth.bindings,
            opId,
            opId,
          ),
  ];

  if (useOverdraft && hasAudit) {
    stmts.push(
      buildAuditInsertStatement(auth, {
        action: 'CASH_DRAWER_OVERDRAFT_OVERRIDE',
        referenceId: entryId,
        actorId,
        summaryText: `Owner/Admin cash overdraft override on ${sourceModule} ${cleanSourceId} (${amountPaisa / 100})`,
        payload: { entryId, sourceModule, sourceId: cleanSourceId, amountPaisa },
        now,
        guardSql: `EXISTS(SELECT 1 FROM owner_cash_book WHERE entry_id=?)`,
        guardBindings: [entryId],
      }),
    );
  }

  stmts.push(
    auth.db
      .prepare(`
      SELECT ${auth.sql} AS allowed,
        (SELECT sequence FROM owner_mvp_cash_sessions WHERE status='Open' ORDER BY sequence DESC LIMIT 1) AS open_seq
    `)
      .bind(...auth.bindings),
  );

  let results: readonly D1QueryResultLike[];
  try {
    results = await auth.db.batch<D1QueryResultLike>(stmts);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err ?? '');
    if (/OWNER_CASH_INSUFFICIENT_DRAWER/.test(msg)) {
      if (hasOverdraftCol) {
        return isOwnerOrAdmin
          ? { status: 'conflict', code: 'CASH_OVERDRAFT_CONFIRM_REQUIRED', message: 'Cash overdraft confirmation required.' }
          : { status: 'denied', code: 'OWNER_CASH_INSUFFICIENT_DRAWER', message: 'Staff cannot overdraft cash.' };
      }
      return { status: 'insufficient-drawer' };
    }
    if (/OWNER_CASH_SESSION_REQUIRED/.test(msg)) return { status: 'session-required' };
    if (/UNIQUE constraint failed: owner_cash_book\.operation_id/.test(msg)) {
      const raced = await lookupReplay();
      if (raced) return raced;
      return { status: 'conflict' };
    }
    throw err;
  }

  const ins = results[0];
  const gate = results[results.length - 1];
  if (!ins?.success || !gate?.success) throw new Error('Cash Book write unavailable');
  const gateRow = gate.results?.[0] as AllowedGateRow | undefined;
  if (gateRow?.allowed !== 1) return { status: 'denied' };
  if (ins.results?.length === 1) {
    const createdRow = ins.results[0] as { readonly entry_id: string; readonly cash_sequence: number };
    return {
      status: 'created',
      entryId: createdRow.entry_id,
      cashSequence: createdRow.cash_sequence,
    };
  }
  const raced = await lookupReplay();
  if (raced) return raced;
  if (typeof gateRow?.open_seq !== 'number' || !Number.isSafeInteger(gateRow.open_seq)) {
    return { status: 'session-required' };
  }
  return { status: 'conflict' };
}

export async function readOwnerUnifiedCashBook(
  db: D1DatabaseLike,
  {
    sessionSequence = null,
    limit = 200,
  }: { readonly sessionSequence?: number | null; readonly limit?: number } = {},
): Promise<OwnerUnifiedCashBookResult> {
  if (!(await hasTable(db, 'owner_cash_book'))) {
    return { entries: [], inPaisa: 0, outPaisa: 0, netPaisa: 0 };
  }
  const safeLimit = Math.min(Math.max(1, Math.trunc(Number(limit) || 200)), 1000);
  const hasSessionFilter =
    typeof sessionSequence === 'number' && Number.isSafeInteger(sessionSequence) && sessionSequence > 0;
  const res = hasSessionFilter
    ? await db
        .prepare(`
        SELECT entry_id, operation_id, cash_sequence, entry_date, source_module, source_id,
               debit_paisa, credit_paisa, description_text, notes_text, actor_id, created_at_ms
        FROM owner_cash_book WHERE cash_sequence=?
        ORDER BY sequence DESC LIMIT ?
      `)
        .bind(sessionSequence, safeLimit)
        .all<UnifiedCashBookDbRow>()
    : await db
        .prepare(`
        SELECT entry_id, operation_id, cash_sequence, entry_date, source_module, source_id,
               debit_paisa, credit_paisa, description_text, notes_text, actor_id, created_at_ms
        FROM owner_cash_book
        ORDER BY sequence DESC LIMIT ?
      `)
        .bind(safeLimit)
        .all<UnifiedCashBookDbRow>();
  if (res?.success !== true || !Array.isArray(res.results)) {
    throw new Error('Unified Cash Book unavailable');
  }
  let inPaisa = 0;
  let outPaisa = 0;
  const entries: OwnerUnifiedCashBookEntry[] = res.results.map((r) => {
    inPaisa += r.credit_paisa;
    outPaisa += r.debit_paisa;
    return {
      entryId: r.entry_id,
      operationId: r.operation_id || '',
      cashSequence: r.cash_sequence,
      date: r.entry_date,
      sourceModule: r.source_module,
      sourceId: r.source_id,
      debit: r.debit_paisa / 100,
      credit: r.credit_paisa / 100,
      description: r.description_text || '',
      notes: r.notes_text || '',
      actorId: r.actor_id || '',
      createdAtMs: r.created_at_ms,
    };
  });
  return { entries, inPaisa, outPaisa, netPaisa: inPaisa - outPaisa };
}
