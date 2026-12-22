/**
 * M03/M08 Owner Bank Accounts, Bank Transfers, Bank Ledger & Cash Reconciliation D1 adapter
 * (M13-DB4 TypeScript).
 * Exact integer paisa accounting with SQL-time shop_identity + shop_owner_write_grant checks.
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
  readonly transfer_date: string;
  readonly reference_text?: string | null;
  readonly notes_text?: string | null;
  readonly from_name?: string | null;
  readonly to_name?: string | null;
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
}

const BANK_ID = /^BNK-[A-Za-z0-9_-]{4,28}$/;
const ENTRY_ID = /^BKE-[A-Za-z0-9_-]{4,28}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MONEY_RE = /^-?(?:0|[1-9]\d{0,11})(?:\.\d{1,2})?$/;
const ACCOUNT_TYPES = new Set(['Bank', 'MFS', 'CashEquivalent', 'Other']);
const BANK_MANUAL_ENTRY_TYPES: readonly BankManualEntryTypeOption[] = Object.freeze([
  Object.freeze({ key: 'Bank Charge', label: 'Bank Charge / Fee', direction: 'debit', contra: null }),
  Object.freeze({ key: 'Interest Received', label: 'Interest Received', direction: 'credit', contra: null }),
  Object.freeze({ key: 'Cheque Bounced (Received)', label: 'Cheque Bounced — we received', direction: 'debit', contra: null }),
  Object.freeze({ key: 'Cheque Bounced (Issued)', label: 'Cheque Bounced — we issued', direction: 'credit', contra: null }),
  Object.freeze({ key: 'Cash Deposit', label: 'Cash Deposited into Bank', direction: 'credit', contra: 'cash' }),
  Object.freeze({ key: 'Cash Withdrawal', label: 'Cash Withdrawn from Bank', direction: 'debit', contra: 'cash' }),
  Object.freeze({ key: 'Bank Adjustment', label: 'Other Adjustment', direction: 'either', contra: null }),
]);

function normalizeAccountType(raw: unknown): string {
  if (raw === 'Mobile Banking') return 'MFS';
  return typeof raw === 'string' && ACCOUNT_TYPES.has(raw) ? raw : 'Bank';
}

function dhakaTodayIso(ms: number = Date.now()): string {
  return new Date(ms + 21_600_000).toISOString().slice(0, 10);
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
  const s = String(value ?? '0').trim();
  if (!MONEY_RE.test(s)) return null;
  const neg = s.startsWith('-');
  if (neg && !allowNegative) return null;
  const digits = neg ? s.slice(1) : s;
  const [w, f = ''] = digits.split('.');
  const p = Number(w) * 100 + Number(f.padEnd(2, '0'));
  const signed = neg ? -p : p;
  if (!Number.isSafeInteger(signed)) return null;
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

async function authContext(
  scope: OwnerOrStaffWriteScopeLike | null | undefined,
  token: unknown,
): Promise<ResolvedOwnerOrStaffAuthContext | null> {
  return resolveOwnerOrStaffAuthContext(scope, token);
}

function mapBankAccountRow(r: BankAccountDbRow): OwnerBankAccountRecord {
  return {
    'Bank Account ID': r.account_id,
    'Account Name': r.account_name,
    'Bank Name': r.bank_name || '',
    'Account Type': r.account_type || 'Bank',
    'Account Number': r.account_number || '',
    'Opening Balance': r.opening_paisa / 100,
    'Current Balance': r.current_balance_paisa / 100,
    Status: r.status,
    Notes: r.notes || '',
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
      ),
    auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings),
  ]);
  if (!ins?.success || !gate?.success) throw new Error('Bank account create unavailable');
  if ((gate.results?.[0] as AllowedGateRow | undefined)?.allowed !== 1) return { status: 'denied' };
  if (!ins.results?.length) return { status: 'conflict', message: 'Bank account could not be created.' };
  return { status: 'created', id };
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
  if (!name || bankName === null || accountNumber === null || notes === null) {
    return { status: 'invalid', message: 'Valid bank account details are required.' };
  }
  const auth = await authContext(scope, token);
  if (!auth) return { status: 'denied' };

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
    (status !== 'Active' && status !== 'Inactive')
  ) {
    return { status: 'invalid', message: 'Invalid bank account ID or status.' };
  }
  const auth = await authContext(scope, token);
  if (!auth) return { status: 'denied' };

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
  if (!(await hasTable(db, 'owner_bank_transfers'))) return [];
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
  return res.results.map((r) => {
    const fromName = r.from_name || r.from_account_id;
    const toName = r.to_name || r.to_account_id;
    const amount = r.amount_paisa / 100;
    const notes = r.notes_text || '';
    return {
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
    };
  });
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
  const date = typeof rec.date === 'string' && DATE_RE.test(rec.date) ? rec.date : dhakaTodayIso();
  const reference = cleanText(rec.reference ?? '', 120);
  const notes = cleanText(rec.notes ?? '', 250);
  if (
    typeof fromId !== 'string' ||
    !BANK_ID.test(fromId) ||
    typeof toId !== 'string' ||
    !BANK_ID.test(toId) ||
    fromId === toId ||
    amountPaisa === null ||
    reference === null ||
    notes === null
  ) {
    return { status: 'invalid', message: 'Select two distinct bank accounts and a positive amount.' };
  }
  const auth = await authContext(scope, token);
  if (!auth) return { status: 'denied' };
  const now = Date.now();
  const suffix = nextOwnerRecordSuffix(now);
  const transferId = 'BTR-' + suffix;
  const outEntryId = 'BKE-OUT-' + suffix;
  const inEntryId = 'BKE-IN-' + suffix;
  const actorId = 'google:' + String(ownerSubject || 'owner');

  const results = await auth.db.batch<D1QueryResultLike>([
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
    auth.db
      .prepare(`
      UPDATE owner_bank_accounts SET current_balance_paisa = current_balance_paisa - ?
      WHERE account_id=? AND status='Active' AND ${auth.sql}
        AND EXISTS(SELECT 1 FROM owner_bank_transfers WHERE transfer_id=?)
    `)
      .bind(amountPaisa, fromId, ...auth.bindings, transferId),
    auth.db
      .prepare(`
      UPDATE owner_bank_accounts SET current_balance_paisa = current_balance_paisa + ?
      WHERE account_id=? AND status='Active' AND ${auth.sql}
        AND EXISTS(SELECT 1 FROM owner_bank_transfers WHERE transfer_id=?)
    `)
      .bind(amountPaisa, toId, ...auth.bindings, transferId),
    auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings),
  ]);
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
  const date = typeof rec.date === 'string' && DATE_RE.test(rec.date) ? rec.date : dhakaTodayIso();
  const entryType = rawType || (direction === 'debit' ? 'Manual Debit' : 'Manual Credit');
  const reference = cleanText(rec.reference ?? '', 120);
  const description = cleanText(rec.description ?? '', 250);
  const notes = cleanText(rec.notes ?? '', 250);
  if (
    typeof bankAccountId !== 'string' ||
    !BANK_ID.test(bankAccountId) ||
    amountPaisa === null ||
    reference === null ||
    description === null ||
    notes === null
  ) {
    return { status: 'invalid', message: 'Valid bank account and positive amount are required.' };
  }
  const auth = await authContext(scope, token);
  if (!auth) return { status: 'denied' };
  const now = Date.now();
  const entryId = nextOwnerRecordId('BKE-', now);
  const debitPaisa = direction === 'debit' ? amountPaisa : 0;
  const creditPaisa = direction === 'credit' ? amountPaisa : 0;
  const deltaPaisa = creditPaisa - debitPaisa;
  const actorId = 'google:' + String(ownerSubject || 'owner');

  const results = await auth.db.batch<D1QueryResultLike>([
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
    auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings),
  ]);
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
  }: {
    readonly token?: unknown;
    readonly ownerSubject?: unknown;
    readonly entryId?: unknown;
    readonly reason?: unknown;
    readonly deleteLog?: { readonly deleteId?: string } | null;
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

  const wantDeleteLog = Boolean(
    deleteLog && typeof deleteLog.deleteId === 'string' && deleteLog.deleteId,
  );
  if (wantDeleteLog && !(await hasTable(auth.db, 'owner_delete_log'))) {
    throw new Error('owner_delete_log table required for atomic deletion');
  }

  const now = Date.now();
  const revId = nextOwnerRecordId('BKE-REV-', now);
  const today = dhakaTodayIso(now);
  const deltaPaisa = orig.debit_paisa - orig.credit_paisa;
  const actorId = 'google:' + String(ownerSubject || 'owner');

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
        readonly candidates: readonly never[];
      };
    }
> {
  if (
    typeof sessionId !== 'string' ||
    !sessionId.trim() ||
    (phase !== 'Opening' && phase !== 'Closing')
  ) {
    return { status: 'invalid', message: 'Valid sessionId and phase (Opening/Closing) are required.' };
  }
  let selectedEntryIds: unknown[] = [];
  if (await hasTable(db, 'owner_cash_reconciliation_explanations')) {
    const row = await db
      .prepare(`
      SELECT entry_ids_json FROM owner_cash_reconciliation_explanations
      WHERE session_id=? AND phase=? LIMIT 1
    `)
      .bind(sessionId, phase)
      .first<{ readonly entry_ids_json?: string | null }>();
    if (row?.entry_ids_json) {
      const parsed: unknown = JSON.parse(row.entry_ids_json);
      selectedEntryIds = Array.isArray(parsed) ? parsed : [];
    }
  }
  return {
    status: 'ok',
    data: {
      sessionId,
      phase,
      requiredAmount: 0,
      requiredDirection: '',
      selectedEntryIds,
      candidates: [],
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
  if (
    typeof sessionId !== 'string' ||
    !sessionId.trim() ||
    (phase !== 'Opening' && phase !== 'Closing') ||
    !Array.isArray(entryIds)
  ) {
    return { status: 'invalid', message: 'Valid sessionId, phase, and entryIds array are required.' };
  }
  const cleanIds = entryIds
    .map((id) => String(id ?? '').trim())
    .filter(Boolean)
    .slice(0, 100);
  const auth = await authContext(scope, token);
  if (!auth) return { status: 'denied' };
  const now = Date.now();
  const actorId = 'google:' + String(ownerSubject || 'owner');

  const [ins, gate] = await auth.db.batch<D1QueryResultLike>([
    auth.db
      .prepare(`
      INSERT INTO owner_cash_reconciliation_explanations(session_id, phase, entry_ids_json, actor_id, updated_at_ms)
      SELECT ?, ?, ?, ?, ? WHERE ${auth.sql}
      ON CONFLICT(session_id, phase) DO UPDATE
        SET entry_ids_json=excluded.entry_ids_json, actor_id=excluded.actor_id, updated_at_ms=excluded.updated_at_ms
        WHERE ${auth.sql}
    `)
      .bind(sessionId, phase, JSON.stringify(cleanIds), actorId, now, ...auth.bindings, ...auth.bindings),
    auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings),
  ]);
  if (!ins?.success || !gate?.success) {
    throw new Error('Cash reconciliation explanation unavailable');
  }
  if ((gate.results?.[0] as AllowedGateRow | undefined)?.allowed !== 1) return { status: 'denied' };
  return { status: 'saved', sessionId, phase };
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

const OP_ID_RE = /^[A-Za-z0-9_-]{8,64}$/;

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
    amountPaisa > 1_000_000_000_000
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

  const now = Date.now();
  const entryId = nextOwnerRecordId('CSH-', now);
  const actorId = 'google:' + String(ownerSubject || 'owner');

  let ins: D1QueryResultLike | undefined;
  let gate: D1QueryResultLike | undefined;
  try {
    [ins, gate] = await auth.db.batch<D1QueryResultLike>([
      auth.db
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
      auth.db
        .prepare(`
        SELECT ${auth.sql} AS allowed,
          (SELECT sequence FROM owner_mvp_cash_sessions WHERE status='Open' ORDER BY sequence DESC LIMIT 1) AS open_seq
      `)
        .bind(...auth.bindings),
    ]);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err ?? '');
    if (/OWNER_CASH_INSUFFICIENT_DRAWER/.test(msg)) return { status: 'insufficient-drawer' };
    if (/OWNER_CASH_SESSION_REQUIRED/.test(msg)) return { status: 'session-required' };
    if (/UNIQUE constraint failed: owner_cash_book\.operation_id/.test(msg)) {
      const raced = await lookupReplay();
      if (raced) return raced;
      return { status: 'conflict' };
    }
    throw err;
  }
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
