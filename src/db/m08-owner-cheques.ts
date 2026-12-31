/**
 * M08 Owner Cheque Register D1 Adapter (Received & Issued Cheque Lifecycle
 * with automatic atomic Bank Book & Bank Account Balance posting on Cleared / Bounced)
 * (M13-DB2 TypeScript).
 *
 * Security invariants:
 * - Enforces SQL-time `shop_identity` + (`shop_owner_write_grant` or active Staff session).
 * - Exact integer paisa math; bank balance changes ONLY on Cleared (or reverses on Bounced/Returned from Cleared).
 * - Idempotent creation via `operationId`.
 */
import type {
  D1DatabaseLike,
  D1PreparedStatementLike,
  D1QueryResultLike,
} from '../types/worker-env.js';
import { hashOpaqueSessionToken } from '../auth/session-token.ts';
import { nextOwnerRecordId } from './m03-owner-record-id.ts';
import { dhakaTodayIso } from './m03-owner-dhaka-date.ts';
import type {
  BatchCapableShopD1Database,
  OwnerOrStaffWriteScopeLike,
} from './m03-owner-sql-auth.ts';

export interface OwnerChequeRecord {
  readonly id: string;
  readonly chequeId: string;
  readonly direction: string;
  readonly chequeNumber: string;
  readonly bank: string;
  readonly branch?: string;
  readonly accountHolder?: string;
  readonly amount: number;
  readonly party: string;
  readonly partyId?: string;
  readonly receivedOrIssuedDate: string;
  readonly chequeDate: string;
  readonly depositAccount?: string;
  readonly depositAccountId?: string;
  readonly reference?: string;
  readonly note?: string;
  readonly status: string;
  readonly bankEntryId?: string;
  readonly statusReason?: string;
  readonly createdAt: string;
  readonly statusUpdatedAt: string;
  readonly postedBy: string;
}

export interface CreateOwnerChequeOptions {
  readonly token?: unknown;
  readonly ownerSubject?: unknown;
  readonly isStaff?: boolean;
  readonly payload?: unknown;
  readonly nowMs?: number;
}

export interface UpdateOwnerChequeOptions {
  readonly token?: unknown;
  readonly ownerSubject?: unknown;
  readonly isStaff?: boolean;
  readonly chequeId?: unknown;
  readonly payload?: unknown;
  readonly nowMs?: number;
}

export interface TransitionOwnerChequeOptions {
  readonly token?: unknown;
  readonly ownerSubject?: unknown;
  readonly isStaff?: boolean;
  readonly chequeId?: unknown;
  readonly nextStatus?: unknown;
  readonly depositAccountId?: unknown;
  readonly depositAccountName?: unknown;
  readonly reason?: unknown;
  readonly confirmEarlyClear?: boolean;
  readonly nowMs?: number;
}

export interface OwnerChequeWriteOutcome {
  readonly status: 'created' | 'replayed' | 'updated' | 'invalid' | 'denied' | 'not-found' | 'conflict';
  readonly code?: string;
  readonly message?: string;
  readonly chequeId?: string;
  readonly chequeStatus?: string;
  readonly amount?: number;
  readonly bankEntryId?: string;
}

interface ChequeAuthContext {
  readonly db: BatchCapableShopD1Database;
  readonly sql: string;
  readonly bindings: readonly [
    string | null | undefined,
    string | null | undefined,
    string | null | undefined,
    string,
  ];
}

interface TableExistsRow {
  readonly ok?: number;
}

interface AllowedGateRow {
  readonly allowed?: number;
}

interface BankAccountRow {
  readonly account_id: string;
  readonly account_name?: string | null;
  readonly status?: string | null;
}

interface ChequeListDbRow {
  readonly cheque_id: string;
  readonly direction: string;
  readonly cheque_number: string;
  readonly bank_name: string;
  readonly branch_name?: string | null;
  readonly account_holder?: string | null;
  readonly amount_paisa: number;
  readonly party_id?: string | null;
  readonly party_name: string;
  readonly issue_date: string;
  readonly cheque_date: string;
  readonly deposit_account_id?: string | null;
  readonly deposit_account_name?: string | null;
  readonly reference_text?: string | null;
  readonly notes_text?: string | null;
  readonly status: string;
  readonly bank_entry_id?: string | null;
  readonly status_reason?: string | null;
  readonly actor_id: string;
  readonly created_at_ms: number;
  readonly updated_at_ms: number;
}

interface ExistingChequeOpRow {
  readonly cheque_id: string;
  readonly status: string;
  readonly amount_paisa: number;
}

interface ExistingChequeEditRow {
  readonly sequence: number;
  readonly cheque_id: string;
  readonly status: string;
}

interface ExistingChequeTransitionRow {
  readonly sequence: number;
  readonly cheque_id: string;
  readonly direction: string;
  readonly cheque_number: string;
  readonly bank_name: string;
  readonly amount_paisa: number;
  readonly party_id?: string | null;
  readonly party_name: string;
  readonly cheque_date?: string | null;
  readonly reference_text?: string | null;
  readonly deposit_account_id?: string | null;
  readonly deposit_account_name?: string | null;
  readonly status: string;
  readonly bank_entry_id?: string | null;
}

interface ResolvedBankAccount {
  readonly id: string;
  readonly name: string;
  readonly status: string;
  readonly missingExplicitId: boolean;
}

const NOW_SQL = "CAST(unixepoch('subsec') * 1000 AS INTEGER)";
const OWNER_AUTH = `EXISTS(SELECT 1 FROM shop_identity i
  JOIN shop_owner_write_grant g ON g.singleton=i.singleton
  WHERE i.singleton=1 AND i.shop_id=? AND i.database_id=? AND i.database_marker=?
    AND g.enabled=1 AND g.token_hash=?
    AND g.expires_at_ms > ${NOW_SQL})`;
const STAFF_AUTH = `EXISTS(SELECT 1 FROM shop_identity i
  JOIN owner_staff_sessions s ON s.shop_id=i.shop_id
  JOIN owner_staff_users u ON u.user_id=s.user_id
  LEFT JOIN owner_staff_roles r ON r.role_name=u.role_name
  WHERE i.singleton=1 AND i.shop_id=? AND i.database_id=? AND i.database_marker=?
    AND s.token_hash=? AND s.revoked_at_ms IS NULL
    AND s.expires_at_ms > ${NOW_SQL}
    AND u.status='Active' AND u.auth_version=s.user_auth_version
    AND u.role_name=s.role_name
    AND (u.role_name='Administrator' OR r.status='Active'))`;

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const ID_RE = /^[A-Za-z0-9_-]{4,64}$/;
const MAX_PAISA = 1_000_000_000_000;

const VALID_DIRECTIONS = new Set(['Received', 'Issued']);
const VALID_STATUSES = new Set([
  'Received',
  'Issued',
  'Deposited',
  'Presented',
  'Cleared',
  'Bounced',
  'Returned',
  'Cancelled',
  'Stopped',
]);

const TRANSITIONS: Readonly<Record<string, ReadonlySet<string>>> = Object.freeze({
  Received: new Set(['Deposited', 'Cleared', 'Bounced', 'Returned', 'Cancelled']),
  Issued: new Set(['Presented', 'Cleared', 'Bounced', 'Stopped', 'Cancelled']),
  Deposited: new Set(['Cleared', 'Bounced', 'Returned']),
  Presented: new Set(['Cleared', 'Bounced', 'Stopped']),
  Cleared: new Set(['Bounced', 'Returned']),
  Bounced: new Set(['Deposited', 'Presented', 'Cancelled', 'Stopped']),
  Returned: new Set(['Deposited', 'Cancelled']),
  Cancelled: new Set([]),
  Stopped: new Set([]),
});

function clean(value: unknown, maxLen: number): string | null {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string') return null;
  const t = value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
  return t.length <= maxLen ? t : t.slice(0, maxLen);
}

function toPaisa(value: unknown): number | null {
  const n = typeof value === 'string' && value.trim() !== '' ? Number(value) : Number(value);
  if (!Number.isFinite(n)) return null;
  const p = Math.round(n * 100);
  if (!Number.isSafeInteger(p) || p <= 0 || p > MAX_PAISA) return null;
  return p;
}

const paisaToTk = (p: unknown): number => Math.round(Number(p || 0)) / 100;

function formatActorId(ownerSubject: unknown, isStaff: boolean): string {
  const s = String(ownerSubject || (isStaff ? 'staff' : 'owner'));
  if (s.startsWith('staff:') || s.startsWith('google:')) return s;
  return (isStaff ? 'staff:' : 'google:') + s;
}

async function hasTable(db: D1DatabaseLike, name: string): Promise<boolean> {
  const row = await db
    .prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = ? LIMIT 1")
    .bind(name)
    .first<TableExistsRow>()
    .catch(() => null);
  return row?.ok === 1;
}

async function authContext(
  scope: OwnerOrStaffWriteScopeLike | null | undefined,
  token: unknown,
  isStaff = false,
): Promise<ChequeAuthContext | null> {
  if (!scope?.shopDb || typeof scope.shopDb.batch !== 'function') return null;
  const tokenHash = await hashOpaqueSessionToken(token);
  if (!tokenHash) return null;
  return {
    db: scope.shopDb as BatchCapableShopD1Database,
    sql: isStaff ? STAFF_AUTH : OWNER_AUTH,
    bindings: [scope.shopId, scope.databaseId, scope.databaseMarker, tokenHash],
  };
}

async function resolveBankAccount(
  db: D1DatabaseLike,
  preferredId: string,
  preferredLabel: string,
  { allowInactive = false }: { readonly allowInactive?: boolean } = {},
): Promise<ResolvedBankAccount> {
  if (!(await hasTable(db, 'owner_bank_accounts'))) {
    return { id: '', name: preferredLabel || '', status: '', missingExplicitId: false };
  }
  if (preferredId) {
    const row = allowInactive
      ? await db
          .prepare('SELECT account_id, account_name, status FROM owner_bank_accounts WHERE account_id = ? LIMIT 1')
          .bind(preferredId)
          .first<BankAccountRow>()
      : await db
          .prepare(
            "SELECT account_id, account_name, status FROM owner_bank_accounts WHERE account_id = ? AND status = 'Active' LIMIT 1",
          )
          .bind(preferredId)
          .first<BankAccountRow>();
    if (row?.account_id) {
      return {
        id: row.account_id,
        name: row.account_name || preferredLabel || '',
        status: String(row.status || 'Active'),
        missingExplicitId: false,
      };
    }
    return { id: '', name: '', status: '', missingExplicitId: true };
  }
  if (preferredLabel) {
    const row = await db
      .prepare(
        "SELECT account_id, account_name, status FROM owner_bank_accounts WHERE lower(account_name) = lower(?) AND status = 'Active' LIMIT 1",
      )
      .bind(preferredLabel)
      .first<BankAccountRow>();
    if (row?.account_id) {
      return {
        id: row.account_id,
        name: row.account_name || '',
        status: String(row.status || 'Active'),
        missingExplicitId: false,
      };
    }
  }
  return { id: '', name: preferredLabel || '', status: '', missingExplicitId: false };
}

export async function readOwnerCheques(
  db: D1DatabaseLike | null | undefined,
  { limit = 200 }: { readonly limit?: number } = {},
): Promise<OwnerChequeRecord[]> {
  if (!db || typeof db.prepare !== 'function') return [];
  if (!(await hasTable(db, 'owner_cheques'))) return [];
  const cap = Math.max(1, Math.min(500, Number(limit) || 200));
  const res = await db
    .prepare(`
    SELECT cheque_id, direction, cheque_number, bank_name, branch_name, account_holder,
           amount_paisa, party_id, party_name, issue_date, cheque_date,
           deposit_account_id, deposit_account_name, reference_text, notes_text,
           status, bank_entry_id, status_reason, actor_id, created_at_ms, updated_at_ms
    FROM owner_cheques
    ORDER BY cheque_date DESC, sequence DESC
    LIMIT ?
  `)
    .bind(cap)
    .all<ChequeListDbRow>();

  return (res?.results || []).map((r) => ({
    id: r.cheque_id,
    chequeId: r.cheque_id,
    direction: r.direction,
    chequeNumber: r.cheque_number,
    bank: r.bank_name,
    branch: r.branch_name || undefined,
    accountHolder: r.account_holder || undefined,
    amount: paisaToTk(r.amount_paisa),
    party: r.party_name,
    partyId: r.party_id || undefined,
    receivedOrIssuedDate: r.issue_date,
    chequeDate: r.cheque_date,
    depositAccount: r.deposit_account_name || undefined,
    depositAccountId: r.deposit_account_id || undefined,
    reference: r.reference_text || undefined,
    note: r.notes_text || undefined,
    status: r.status,
    bankEntryId: r.bank_entry_id || undefined,
    statusReason: r.status_reason || undefined,
    createdAt: new Date(r.created_at_ms).toISOString(),
    statusUpdatedAt: new Date(r.updated_at_ms).toISOString(),
    postedBy: r.actor_id,
  }));
}

export async function createOwnerCheque(
  scope: OwnerOrStaffWriteScopeLike | null | undefined,
  { token, ownerSubject, isStaff = false, payload, nowMs = Date.now() }: CreateOwnerChequeOptions = {},
): Promise<OwnerChequeWriteOutcome> {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return { status: 'invalid', message: 'Valid cheque JSON payload is required.' };
  }
  const rec = payload as Record<string, unknown>;
  const direction = clean(rec.direction ?? 'Received', 20);
  if (!direction || !VALID_DIRECTIONS.has(direction)) {
    return { status: 'invalid', message: 'Direction must be Received or Issued.' };
  }
  const chequeNumber = clean(rec.chequeNumber ?? '', 64);
  const bankName = clean(rec.bank ?? rec.bankName ?? '', 120);
  const branchName = clean(rec.branch ?? rec.branchName ?? '', 120);
  const accountHolder = clean(rec.accountHolder ?? '', 120);
  const partyId = clean(rec.partyId ?? '', 64);
  const partyName = clean(rec.party ?? rec.partyName ?? '', 180);
  const amountPaisa = toPaisa(rec.amount);
  const today = dhakaTodayIso(nowMs);
  const issueDate =
    typeof rec.receivedOrIssuedDate === 'string' && DATE_RE.test(rec.receivedOrIssuedDate)
      ? rec.receivedOrIssuedDate
      : typeof rec.issueDate === 'string' && DATE_RE.test(rec.issueDate)
        ? rec.issueDate
        : today;
  const chequeDate =
    typeof rec.chequeDate === 'string' && DATE_RE.test(rec.chequeDate) ? rec.chequeDate : issueDate;
  const reference = clean(rec.reference ?? '', 120);
  const notes = clean(rec.note ?? rec.notes ?? '', 400);
  const operationId = clean(rec.operationId ?? '', 64) || crypto.randomUUID();

  if (
    !chequeNumber ||
    !bankName ||
    !partyName ||
    amountPaisa === null ||
    branchName === null ||
    accountHolder === null ||
    partyId === null ||
    reference === null ||
    notes === null
  ) {
    return {
      status: 'invalid',
      message: 'Cheque number, bank, party, and positive amount are required.',
    };
  }

  const auth = await authContext(scope, token, isStaff);
  if (!auth) return { status: 'denied' };

  const existing = await auth.db
    .prepare('SELECT cheque_id, status, amount_paisa FROM owner_cheques WHERE operation_id = ? LIMIT 1')
    .bind(operationId)
    .first<ExistingChequeOpRow>();
  if (existing) {
    return {
      status: 'replayed',
      chequeId: existing.cheque_id,
      chequeStatus: existing.status,
      amount: paisaToTk(existing.amount_paisa),
    };
  }

  const requestedDepositId = clean(rec.depositAccountId ?? '', 64) || '';
  const bank = await resolveBankAccount(
    auth.db,
    requestedDepositId,
    clean(rec.depositAccount ?? '', 120) || '',
  );
  if (bank.missingExplicitId) {
    const gate = await auth.db
      .prepare(`SELECT ${auth.sql} AS allowed`)
      .bind(...auth.bindings)
      .first<AllowedGateRow>();
    if (gate?.allowed !== 1) return { status: 'denied' };
    return { status: 'conflict', message: 'Selected bank account is inactive or missing.' };
  }

  const requestedId = clean(rec.chequeId ?? rec.id ?? '', 48);
  const chequeId = requestedId && ID_RE.test(requestedId) ? requestedId : nextOwnerRecordId('CHQ-', nowMs);
  const initialStatus = direction === 'Issued' ? 'Issued' : 'Received';
  const actorId = formatActorId(ownerSubject, isStaff);
  const hasAudit = await hasTable(auth.db, 'owner_audit_events');

  const stmts: D1PreparedStatementLike[] = [
    auth.db
      .prepare(`
      INSERT INTO owner_cheques(
        cheque_id, operation_id, direction, cheque_number, bank_name, branch_name,
        account_holder, amount_paisa, party_id, party_name, issue_date, cheque_date,
        deposit_account_id, deposit_account_name, reference_text, notes_text,
        status, bank_entry_id, status_reason, actor_id, created_at_ms, updated_at_ms
      )
      SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', '', ?, ?, ?
      WHERE ${auth.sql}
      RETURNING cheque_id
    `)
      .bind(
        chequeId,
        operationId,
        direction,
        chequeNumber,
        bankName,
        branchName,
        accountHolder,
        amountPaisa,
        partyId,
        partyName,
        issueDate,
        chequeDate,
        bank.id,
        bank.name,
        reference,
        notes,
        initialStatus,
        actorId,
        nowMs,
        nowMs,
        ...auth.bindings,
      ),
  ];

  if (hasAudit) {
    const audId = nextOwnerRecordId('AUD-CQ-', nowMs);
    stmts.push(
      auth.db
        .prepare(`
        INSERT INTO owner_audit_events(
          event_id, source_module, action, reference_id, actor_id, summary_text, payload_json, created_at_ms
        )
        SELECT ?, 'cheques', 'CREATE_CHEQUE', ?, ?, ?, ?, ?
        WHERE ${auth.sql} AND EXISTS(SELECT 1 FROM owner_cheques WHERE cheque_id = ?)
      `)
        .bind(
          audId,
          chequeId,
          actorId,
          `${direction} cheque #${chequeNumber} (${partyName}, ${paisaToTk(amountPaisa)} Tk)`,
          JSON.stringify({ chequeId, direction, chequeNumber, amount: paisaToTk(amountPaisa) }),
          nowMs,
          ...auth.bindings,
          chequeId,
        ),
    );
  }
  stmts.push(auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings));
  let res: readonly D1QueryResultLike[];
  try {
    res = await auth.db.batch<D1QueryResultLike>(stmts);
  } catch (err: unknown) {
    const errMsg = err instanceof Error ? err.message : String(err ?? '');
    if (/UNIQUE constraint failed.*operation_id/i.test(errMsg)) {
      const winner = await auth.db
        .prepare('SELECT cheque_id, status, amount_paisa FROM owner_cheques WHERE operation_id = ? LIMIT 1')
        .bind(operationId)
        .first<ExistingChequeOpRow>();
      if (winner) {
        return {
          status: 'replayed',
          chequeId: winner.cheque_id,
          chequeStatus: winner.status,
          amount: paisaToTk(winner.amount_paisa),
        };
      }
    }
    throw err;
  }
  if ((res[res.length - 1]?.results?.[0] as AllowedGateRow | undefined)?.allowed !== 1) {
    return { status: 'denied' };
  }

  return {
    status: 'created',
    chequeId,
    chequeStatus: initialStatus,
    amount: paisaToTk(amountPaisa),
  };
}

export async function updateOwnerCheque(
  scope: OwnerOrStaffWriteScopeLike | null | undefined,
  { token, isStaff = false, chequeId, payload, nowMs = Date.now() }: UpdateOwnerChequeOptions = {},
): Promise<OwnerChequeWriteOutcome> {
  const cleanId = clean(chequeId ?? '', 48);
  if (
    !cleanId ||
    !ID_RE.test(cleanId) ||
    !payload ||
    typeof payload !== 'object' ||
    Array.isArray(payload)
  ) {
    return { status: 'invalid', message: 'Valid chequeId and payload are required.' };
  }
  const auth = await authContext(scope, token, isStaff);
  if (!auth) return { status: 'denied' };

  const existing = await auth.db
    .prepare('SELECT sequence, cheque_id, status FROM owner_cheques WHERE cheque_id = ? LIMIT 1')
    .bind(cleanId)
    .first<ExistingChequeEditRow>();
  if (!existing) {
    const gate = await auth.db
      .prepare(`SELECT ${auth.sql} AS allowed`)
      .bind(...auth.bindings)
      .first<AllowedGateRow>();
    return gate?.allowed === 1
      ? { status: 'not-found', message: 'Cheque not found.' }
      : { status: 'denied' };
  }
  if (
    existing.status === 'Cleared' ||
    existing.status === 'Cancelled' ||
    existing.status === 'Stopped'
  ) {
    return { status: 'conflict', message: `Cannot edit a ${existing.status.toLowerCase()} cheque.` };
  }

  const rec = payload as Record<string, unknown>;
  const chequeNumber = clean(rec.chequeNumber ?? '', 64);
  const bankName = clean(rec.bank ?? rec.bankName ?? '', 120);
  const branchName = clean(rec.branch ?? rec.branchName ?? '', 120);
  const accountHolder = clean(rec.accountHolder ?? '', 120);
  const partyName = clean(rec.party ?? rec.partyName ?? '', 180);
  const amountPaisa = toPaisa(rec.amount);
  const chequeDate =
    typeof rec.chequeDate === 'string' && DATE_RE.test(rec.chequeDate) ? rec.chequeDate : null;
  const reference = clean(rec.reference ?? '', 120);
  const notes = clean(rec.note ?? rec.notes ?? '', 400);

  if (
    !chequeNumber ||
    !bankName ||
    !partyName ||
    amountPaisa === null ||
    !chequeDate ||
    branchName === null ||
    accountHolder === null ||
    reference === null ||
    notes === null
  ) {
    return { status: 'invalid', message: 'Valid cheque details and positive amount are required.' };
  }

  const bank = await resolveBankAccount(
    auth.db,
    clean(rec.depositAccountId ?? '', 64) || '',
    clean(rec.depositAccount ?? '', 120) || '',
  );
  if (bank.missingExplicitId) {
    const gate = await auth.db
      .prepare(`SELECT ${auth.sql} AS allowed`)
      .bind(...auth.bindings)
      .first<AllowedGateRow>();
    if (gate?.allowed !== 1) return { status: 'denied' };
    return { status: 'conflict', message: 'Selected bank account is inactive or missing.' };
  }

  const stmts: D1PreparedStatementLike[] = [
    auth.db
      .prepare(`
      UPDATE owner_cheques
      SET cheque_number=?, bank_name=?, branch_name=?, account_holder=?,
          amount_paisa=?, party_name=?, cheque_date=?, deposit_account_id=?,
          deposit_account_name=?, reference_text=?, notes_text=?, updated_at_ms=?
      WHERE sequence = ? AND status NOT IN ('Cleared', 'Cancelled', 'Stopped') AND ${auth.sql}
      RETURNING cheque_id
    `)
      .bind(
        chequeNumber,
        bankName,
        branchName,
        accountHolder,
        amountPaisa,
        partyName,
        chequeDate,
        bank.id,
        bank.name,
        reference,
        notes,
        nowMs,
        existing.sequence,
        ...auth.bindings,
      ),
    auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings),
  ];
  const res = await auth.db.batch<D1QueryResultLike>(stmts);
  if ((res[res.length - 1]?.results?.[0] as AllowedGateRow | undefined)?.allowed !== 1) {
    return { status: 'denied' };
  }
  if (res[0]?.results?.length !== 1) {
    return { status: 'conflict', message: 'Cheque status changed concurrently; cannot edit.' };
  }
  return { status: 'updated', chequeId: existing.cheque_id };
}

export async function transitionOwnerChequeStatus(
  scope: OwnerOrStaffWriteScopeLike | null | undefined,
  {
    token,
    ownerSubject,
    isStaff = false,
    chequeId,
    nextStatus,
    depositAccountId = '',
    depositAccountName = '',
    reason = '',
    confirmEarlyClear = false,
    nowMs = Date.now(),
  }: TransitionOwnerChequeOptions = {},
): Promise<OwnerChequeWriteOutcome> {
  const cleanId = clean(chequeId ?? '', 48);
  const target = clean(nextStatus ?? '', 32);
  const cleanReason = clean(reason ?? '', 300);
  if (!cleanId || !ID_RE.test(cleanId) || !target || !VALID_STATUSES.has(target) || cleanReason === null) {
    return { status: 'invalid', message: 'Valid chequeId and target status are required.' };
  }

  const auth = await authContext(scope, token, isStaff);
  if (!auth) return { status: 'denied' };
  const [preGate] = await auth.db.batch<D1QueryResultLike>([
    auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings),
  ]);
  if ((preGate?.results?.[0] as AllowedGateRow | undefined)?.allowed !== 1) {
    return { status: 'denied' };
  }

  const cheque = await auth.db
    .prepare(`
    SELECT sequence, cheque_id, direction, cheque_number, bank_name, amount_paisa,
           party_id, party_name, cheque_date, reference_text, deposit_account_id, deposit_account_name,
           status, bank_entry_id
    FROM owner_cheques
    WHERE cheque_id = ? LIMIT 1
  `)
    .bind(cleanId)
    .first<ExistingChequeTransitionRow>();
  if (!cheque) {
    const gate = await auth.db
      .prepare(`SELECT ${auth.sql} AS allowed`)
      .bind(...auth.bindings)
      .first<AllowedGateRow>();
    return gate?.allowed === 1
      ? { status: 'not-found', message: 'Cheque not found.' }
      : { status: 'denied' };
  }

  const allowed = TRANSITIONS[cheque.status];
  if (!allowed || !allowed.has(target)) {
    return {
      status: 'conflict',
      message: `Cannot transition cheque from ${cheque.status} to ${target}.`,
    };
  }
  if (cheque.direction === 'Received' && (target === 'Presented' || target === 'Stopped')) {
    return { status: 'conflict', message: `Cannot mark a Received cheque as ${target}.` };
  }
  if (cheque.direction === 'Issued' && (target === 'Deposited' || target === 'Returned')) {
    return { status: 'conflict', message: `Cannot mark an Issued cheque as ${target}.` };
  }

  const isReversalFromCleared =
    (target === 'Bounced' || target === 'Returned') && cheque.status === 'Cleared';
  const effectiveBankId = isReversalFromCleared
    ? cheque.deposit_account_id || ''
    : clean(depositAccountId, 64) || cheque.deposit_account_id || '';
  const effectiveBankName = isReversalFromCleared
    ? cheque.deposit_account_name || ''
    : clean(depositAccountName, 120) || cheque.deposit_account_name || '';

  const resolvedBank = await resolveBankAccount(auth.db, effectiveBankId, effectiveBankName, {
    allowInactive: isReversalFromCleared,
  });
  if (!isReversalFromCleared && resolvedBank.missingExplicitId) {
    const gate = await auth.db
      .prepare(`SELECT ${auth.sql} AS allowed`)
      .bind(...auth.bindings)
      .first<AllowedGateRow>();
    if (gate?.allowed !== 1) return { status: 'denied' };
    return {
      status: 'conflict',
      code: 'ACTIVE_BANK_ACCOUNT_REQUIRED',
      message: 'Selected bank account is inactive or missing.',
    };
  }

  const hasBankBook = await hasTable(auth.db, 'owner_bank_book');
  const hasBankAcc = await hasTable(auth.db, 'owner_bank_accounts');
  const hasAudit = await hasTable(auth.db, 'owner_audit_events');
  const actorId = formatActorId(ownerSubject, isStaff);
  const today = dhakaTodayIso(nowMs);

  // Wave 1 guards: clearing a cheque strictly requires an active bank account and explicit confirm if post-dated
  if (target === 'Cleared' && cheque.status !== 'Cleared') {
    if (!resolvedBank.id) {
      return {
        status: 'conflict',
        code: 'ACTIVE_BANK_ACCOUNT_REQUIRED',
        message: 'An active bank account is required to clear a cheque.',
      };
    }
    if (cheque.cheque_date && cheque.cheque_date > today && !confirmEarlyClear) {
      return {
        status: 'conflict',
        code: 'EARLY_CHEQUE_CLEAR_CONFIRM_REQUIRED',
        message: `Cheque date (${cheque.cheque_date}) is after today (${today}). Confirm early clearing to post today.`,
      };
    }
  }

  let bankEntryId = cheque.bank_entry_id || '';
  const stmts: D1PreparedStatementLike[] = [];
  const transitionGuard = (): string =>
    'EXISTS(SELECT 1 FROM owner_cheques WHERE sequence = ? AND status = ? AND bank_entry_id = ?)';

  // Clearing a cheque posts atomically to Bank Book & updates Bank Account balance
  if (target === 'Cleared' && cheque.status !== 'Cleared') {
    if (resolvedBank.id && hasBankBook && hasBankAcc) {
      bankEntryId = nextOwnerRecordId('BNK-CHQ-', nowMs);
      const isCredit = cheque.direction === 'Received';
      const debitPaisa = isCredit ? 0 : cheque.amount_paisa;
      const creditPaisa = isCredit ? cheque.amount_paisa : 0;
      const deltaPaisa = isCredit ? cheque.amount_paisa : -cheque.amount_paisa;
      stmts.push(
        auth.db
          .prepare(`
          INSERT INTO owner_bank_book(
            entry_id, bank_account_id, entry_date, entry_type, debit_paisa, credit_paisa,
            reference_text, description_text, notes_text, actor_id, created_at_ms
          )
          SELECT ?, ?, ?, 'Cheque Cleared', ?, ?, ?, ?, ?, ?, ?
          WHERE ${auth.sql} AND ${transitionGuard()}
        `)
          .bind(
            bankEntryId,
            resolvedBank.id,
            today,
            debitPaisa,
            creditPaisa,
            cheque.cheque_number,
            `${cheque.direction} cheque #${cheque.cheque_number} cleared (${cheque.party_name})`,
            cleanReason,
            actorId,
            nowMs,
            ...auth.bindings,
            cheque.sequence,
            target,
            bankEntryId,
          ),
        auth.db
          .prepare(`
          UPDATE owner_bank_accounts
          SET current_balance_paisa = current_balance_paisa + ?
          WHERE account_id = ? AND ${auth.sql}
            AND EXISTS(SELECT 1 FROM owner_bank_book WHERE entry_id = ?)
        `)
          .bind(deltaPaisa, resolvedBank.id, ...auth.bindings, bankEntryId),
      );
    }
  }

  // Bouncing/Returning an already-cleared cheque posts a compensating Bank Book reversal on the original cleared account
  if (isReversalFromCleared) {
    if (resolvedBank.id && hasBankBook && hasBankAcc) {
      const revEntryId = nextOwnerRecordId('BNK-CBR-', nowMs);
      const wasCredit = cheque.direction === 'Received';
      const debitPaisa = wasCredit ? cheque.amount_paisa : 0;
      const creditPaisa = wasCredit ? 0 : cheque.amount_paisa;
      const deltaPaisa = wasCredit ? -cheque.amount_paisa : cheque.amount_paisa;
      stmts.push(
        auth.db
          .prepare(`
          INSERT INTO owner_bank_book(
            entry_id, bank_account_id, entry_date, entry_type, debit_paisa, credit_paisa,
            reference_text, description_text, notes_text, actor_id, created_at_ms
          )
          SELECT ?, ?, ?, 'Cheque Bounced Reversal', ?, ?, ?, ?, ?, ?, ?
          WHERE ${auth.sql} AND ${transitionGuard()}
        `)
          .bind(
            revEntryId,
            resolvedBank.id,
            today,
            debitPaisa,
            creditPaisa,
            cheque.cheque_number,
            `${cheque.direction} cheque #${cheque.cheque_number} ${target.toLowerCase()} (${cheque.party_name})`,
            cleanReason,
            actorId,
            nowMs,
            ...auth.bindings,
            cheque.sequence,
            target,
            revEntryId,
          ),
        auth.db
          .prepare(`
          UPDATE owner_bank_accounts
          SET current_balance_paisa = current_balance_paisa + ?
          WHERE account_id = ? AND ${auth.sql}
            AND EXISTS(SELECT 1 FROM owner_bank_book WHERE entry_id = ?)
        `)
          .bind(deltaPaisa, resolvedBank.id, ...auth.bindings, revEntryId),
      );
      if (resolvedBank.status === 'Inactive' && hasAudit) {
        const invAudId = nextOwnerRecordId('AUD-CHQR-', nowMs + 1);
        stmts.push(
          auth.db
            .prepare(`
            INSERT INTO owner_audit_events(
              event_id, source_module, action, reference_id, actor_id, summary_text, payload_json, created_at_ms
            )
            SELECT ?, 'cheques', 'HISTORICAL_INACTIVE_BANK_REVERSAL', ?, ?, ?, ?, ?
            WHERE ${auth.sql} AND EXISTS(SELECT 1 FROM owner_bank_book WHERE entry_id = ?)
          `)
            .bind(
              invAudId,
              cheque.cheque_id,
              actorId,
              `Cheque ${cheque.cheque_id} reversal posted to inactive bank ${resolvedBank.id}`,
              JSON.stringify({ chequeId: cheque.cheque_id, bankAccountId: resolvedBank.id, target }),
              nowMs,
              ...auth.bindings,
              revEntryId,
            ),
        );
      }
      bankEntryId = revEntryId;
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
      .bind(
        target,
        resolvedBank.id,
        resolvedBank.name,
        bankEntryId,
        cleanReason,
        nowMs,
        cheque.sequence,
        cheque.status,
        ...auth.bindings,
      ),
  );

  // Rule S02: Bouncing or Returning a Received cheque linked to an Installment Receipt or V2 Sale
  // atomically restores the unpaid Installment Schedule / V2 Invoice Due & Customer Receivable
  // (idempotent against re-deposit -> second bounce via [CHQ-BOUNCE:<id>] marker).
  const isDishonorTarget = target === 'Bounced' || target === 'Returned';
  const bounceTag = `[CHQ-BOUNCE:${cheque.cheque_id}]`;

  if (
    isDishonorTarget &&
    cheque.direction === 'Received' &&
    cheque.status !== 'Bounced' &&
    cheque.status !== 'Returned'
  ) {
    const hasInstRcpts = await hasTable(auth.db, 'owner_installment_receipts');
    const linkedInstRcpt = hasInstRcpts
      ? await auth.db
          .prepare(`
            SELECT r.receipt_id, r.agreement_id, r.amount_paisa, r.allocations_json,
                   a.invoice_id, a.customer_id
            FROM owner_installment_receipts r
            JOIN owner_installment_agreements a ON a.agreement_id = r.agreement_id
            WHERE r.cheque_id = ? AND r.status = 'Active' LIMIT 1
          `)
          .bind(cheque.cheque_id)
          .first<{
            readonly receipt_id?: string;
            readonly agreement_id?: string;
            readonly amount_paisa?: number;
            readonly allocations_json?: string;
            readonly invoice_id?: string;
            readonly customer_id?: string;
          }>()
      : null;

    if (linkedInstRcpt?.receipt_id && linkedInstRcpt.agreement_id) {
      const rcptAmt = Number(linkedInstRcpt.amount_paisa || cheque.amount_paisa);
      let allocs: { scheduleId: string; appliedPaisa: number }[] = [];
      try {
        const parsed = JSON.parse(String(linkedInstRcpt.allocations_json || '[]'));
        if (Array.isArray(parsed)) allocs = parsed as { scheduleId: string; appliedPaisa: number }[];
      } catch {
        allocs = [];
      }
      stmts.push(
        auth.db
          .prepare(`
            UPDATE owner_installment_receipts
            SET status = 'Reversed', reversal_reason = ?, updated_at_ms = ?
            WHERE receipt_id = ? AND status = 'Active' AND ${auth.sql} AND ${transitionGuard()}
          `)
          .bind(
            cleanReason || `Cheque #${cheque.cheque_number} ${target.toLowerCase()}`,
            nowMs,
            linkedInstRcpt.receipt_id,
            ...auth.bindings,
            cheque.sequence,
            target,
            bankEntryId,
          ),
        auth.db
          .prepare(`
            UPDATE owner_installment_agreements
            SET status = 'Active', version = version + 1, updated_at_ms = ?
            WHERE agreement_id = ? AND ${auth.sql} AND ${transitionGuard()}
          `)
          .bind(
            nowMs,
            linkedInstRcpt.agreement_id,
            ...auth.bindings,
            cheque.sequence,
            target,
            bankEntryId,
          ),
      );
      for (const a of allocs) {
        if (!a?.scheduleId || !Number.isFinite(a.appliedPaisa)) continue;
        stmts.push(
          auth.db
            .prepare(`
              UPDATE owner_installment_schedules
              SET paid_paisa = MAX(0, paid_paisa - ?),
                  status = CASE WHEN MAX(0, paid_paisa - ?) <= 0 THEN 'Unpaid' ELSE 'Partial' END,
                  updated_at_ms = ?
              WHERE schedule_id = ? AND agreement_id = ? AND ${auth.sql} AND ${transitionGuard()}
            `)
            .bind(
              a.appliedPaisa,
              a.appliedPaisa,
              nowMs,
              a.scheduleId,
              linkedInstRcpt.agreement_id,
              ...auth.bindings,
              cheque.sequence,
              target,
              bankEntryId,
            ),
        );
      }
      if (await hasTable(auth.db, 'owner_installment_events')) {
        const evtId = nextOwnerRecordId('EME-CB-', nowMs);
        stmts.push(
          auth.db
            .prepare(`
              INSERT INTO owner_installment_events(
                event_id, agreement_id, operation_id, event_type, payload_json, reason, actor_id, created_at_ms
              )
              SELECT ?, ?, NULL, 'CHEQUE_BOUNCE', ?, ?, ?, ?
              WHERE ${auth.sql} AND ${transitionGuard()}
            `)
            .bind(
              evtId,
              linkedInstRcpt.agreement_id,
              JSON.stringify({ chequeId: cheque.cheque_id, receiptId: linkedInstRcpt.receipt_id, amountPaisa: rcptAmt, status: target }),
              cleanReason || `Cheque #${cheque.cheque_number} ${target.toLowerCase()}`,
              actorId,
              nowMs,
              ...auth.bindings,
              cheque.sequence,
              target,
              bankEntryId,
            ),
        );
      }
      if (linkedInstRcpt.invoice_id && (await hasTable(auth.db, 'owner_v2_sales'))) {
        stmts.push(
          auth.db
            .prepare(`
              UPDATE owner_v2_sales
              SET paid_paisa = MAX(0, paid_paisa - ?), due_paisa = due_paisa + ?, updated_at_ms = ?
              WHERE invoice_id = ? AND status = 'Posted' AND ${auth.sql} AND ${transitionGuard()}
            `)
            .bind(
              rcptAmt,
              rcptAmt,
              nowMs,
              linkedInstRcpt.invoice_id,
              ...auth.bindings,
              cheque.sequence,
              target,
              bankEntryId,
            ),
        );
      }
      if (linkedInstRcpt.customer_id && (await hasTable(auth.db, 'owner_customer_ledger'))) {
        stmts.push(
          auth.db
            .prepare(`
              UPDATE owner_customer_ledger
              SET status = 'Cancelled'
              WHERE customer_id = ? AND invoice_id = ? AND notes_text LIKE ? AND status = 'Active'
                AND ${auth.sql} AND ${transitionGuard()}
            `)
            .bind(
              linkedInstRcpt.customer_id,
              linkedInstRcpt.invoice_id || '',
              `[${linkedInstRcpt.receipt_id}]%`,
              ...auth.bindings,
              cheque.sequence,
              target,
              bankEntryId,
            ),
        );
      }
    } else if (cheque.reference_text && (await hasTable(auth.db, 'owner_v2_sales'))) {
      const linkedSale = await auth.db
        .prepare("SELECT invoice_id, customer_id FROM owner_v2_sales WHERE invoice_id = ? AND status = 'Posted' LIMIT 1")
        .bind(cheque.reference_text)
        .first<{ readonly invoice_id?: string; readonly customer_id?: string }>();
      if (linkedSale?.invoice_id) {
        const cusId = String(linkedSale.customer_id || cheque.party_id || '');
        const hasCusLedger = Boolean(cusId) && (await hasTable(auth.db, 'owner_customer_ledger'));
        const noPriorBounceSql = hasCusLedger
          ? "AND NOT EXISTS(SELECT 1 FROM owner_customer_ledger WHERE customer_id = ? AND invoice_id = ? AND notes_text LIKE ? AND status = 'Active')"
          : '';
        const noPriorBounceBinds = hasCusLedger ? [cusId, linkedSale.invoice_id, `${bounceTag}%`] : [];
        stmts.push(
          auth.db
            .prepare(`
              UPDATE owner_v2_sales
              SET paid_paisa = MAX(0, paid_paisa - ?), due_paisa = due_paisa + ?, updated_at_ms = ?
              WHERE invoice_id = ? AND status = 'Posted' ${noPriorBounceSql} AND ${auth.sql} AND ${transitionGuard()}
            `)
            .bind(
              cheque.amount_paisa,
              cheque.amount_paisa,
              nowMs,
              linkedSale.invoice_id,
              ...noPriorBounceBinds,
              ...auth.bindings,
              cheque.sequence,
              target,
              bankEntryId,
            ),
        );
        if (hasCusLedger) {
          const bounceLedId = nextOwnerRecordId('CLD-CB-', nowMs);
          stmts.push(
            auth.db
              .prepare(`
                INSERT INTO owner_customer_ledger(
                  entry_id, customer_id, entry_date, entry_type, debit_paisa, credit_paisa,
                  discount_paisa, payment_method, bank_account_id, invoice_id, notes_text,
                  status, actor_id, created_at_ms
                )
                SELECT ?, ?, ?, 'Sale', ?, 0, 0, '', '', ?, ?, 'Active', ?, ?
                WHERE ${auth.sql} AND ${transitionGuard()} ${noPriorBounceSql}
              `)
              .bind(
                bounceLedId,
                cusId,
                today,
                cheque.amount_paisa,
                linkedSale.invoice_id,
                `${bounceTag} Cheque #${cheque.cheque_number} ${target.toLowerCase()} on ${linkedSale.invoice_id}${cleanReason ? ` — ${cleanReason}` : ''}`,
                actorId,
                nowMs,
                ...auth.bindings,
                cheque.sequence,
                target,
                bankEntryId,
                ...noPriorBounceBinds,
              ),
          );
        }
      }
    }
  }

  // Rule S02 (F-02): If a previously bounced V2 Sale cheque is re-deposited and later Cleared,
  // cancel its prior [CHQ-BOUNCE:<id>] customer debit and restore paid/due on the V2 Sale.
  if (
    target === 'Cleared' &&
    cheque.direction === 'Received' &&
    cheque.reference_text &&
    (await hasTable(auth.db, 'owner_v2_sales')) &&
    (await hasTable(auth.db, 'owner_customer_ledger'))
  ) {
    const priorBounce = await auth.db
      .prepare("SELECT entry_id, customer_id, invoice_id FROM owner_customer_ledger WHERE invoice_id = ? AND notes_text LIKE ? AND status = 'Active' LIMIT 1")
      .bind(cheque.reference_text, `${bounceTag}%`)
      .first<{ readonly entry_id?: string; readonly customer_id?: string; readonly invoice_id?: string }>();
    if (priorBounce?.entry_id && priorBounce.invoice_id) {
      stmts.push(
        auth.db
          .prepare(`
            UPDATE owner_customer_ledger
            SET status = 'Cancelled'
            WHERE entry_id = ? AND status = 'Active' AND ${auth.sql} AND ${transitionGuard()}
          `)
          .bind(priorBounce.entry_id, ...auth.bindings, cheque.sequence, target, bankEntryId),
        auth.db
          .prepare(`
            UPDATE owner_v2_sales
            SET paid_paisa = paid_paisa + ?, due_paisa = MAX(0, due_paisa - ?), updated_at_ms = ?
            WHERE invoice_id = ? AND status = 'Posted' AND ${auth.sql} AND ${transitionGuard()}
          `)
          .bind(cheque.amount_paisa, cheque.amount_paisa, nowMs, priorBounce.invoice_id, ...auth.bindings, cheque.sequence, target, bankEntryId),
      );
    }
  }

  // Rule P13 (F-03): Bouncing, Returning, Stopping, or Cancelling an Issued Supplier Cheque linked
  // to a V2 Purchase atomically restores V2 Purchase Due and Supplier Payable. Uses symmetric
  // SQL-time COUNT(SUPPLIER_CHEQUE_BOUNCE) <= COUNT(SUPPLIER_CHEQUE_RECLEAR) so multiple
  // Clear -> Bounce -> Re-clear -> Bounce cycles stay 100% conserved and race-safe.
  const isSupplierUnpaidTarget =
    target === 'Bounced' || target === 'Returned' || target === 'Stopped' || target === 'Cancelled';
  const wasSupplierUnpaidStatus =
    cheque.status === 'Bounced' ||
    cheque.status === 'Returned' ||
    cheque.status === 'Stopped' ||
    cheque.status === 'Cancelled';

  if (
    isSupplierUnpaidTarget &&
    !wasSupplierUnpaidStatus &&
    cheque.direction === 'Issued' &&
    cheque.reference_text &&
    (await hasTable(auth.db, 'owner_v2_purchases'))
  ) {
    const linkedPur = await auth.db
      .prepare("SELECT purchase_id, supplier_id FROM owner_v2_purchases WHERE purchase_id = ? AND status = 'Posted' LIMIT 1")
      .bind(cheque.reference_text)
      .first<{ readonly purchase_id?: string; readonly supplier_id?: string }>();
    if (linkedPur?.purchase_id) {
      const supId = String(linkedPur.supplier_id || cheque.party_id || '');
      const hasSupMaster = Boolean(supId) && (await hasTable(auth.db, 'owner_supplier_master'));
      const supplierBounceGuardSql = hasAudit
        ? "AND (SELECT COUNT(*) FROM owner_audit_events WHERE source_module = 'cheques' AND action = 'SUPPLIER_CHEQUE_BOUNCE' AND reference_id = ?) <= (SELECT COUNT(*) FROM owner_audit_events WHERE source_module = 'cheques' AND action = 'SUPPLIER_CHEQUE_RECLEAR' AND reference_id = ?)"
        : '';
      const supplierBounceGuardBinds = hasAudit ? [cheque.cheque_id, cheque.cheque_id] : [];
      stmts.push(
        auth.db
          .prepare(`
            UPDATE owner_v2_purchases
            SET paid_paisa = MAX(0, paid_paisa - ?), due_paisa = due_paisa + ?, updated_at_ms = ?
            WHERE purchase_id = ? AND status = 'Posted' ${supplierBounceGuardSql} AND ${auth.sql} AND ${transitionGuard()}
          `)
          .bind(
            cheque.amount_paisa,
            cheque.amount_paisa,
            nowMs,
            linkedPur.purchase_id,
            ...supplierBounceGuardBinds,
            ...auth.bindings,
            cheque.sequence,
            target,
            bankEntryId,
          ),
      );
      if (hasSupMaster) {
        stmts.push(
          auth.db
            .prepare(`
              UPDATE owner_supplier_master
              SET current_due_paisa = current_due_paisa + ?
              WHERE supplier_id = ? ${supplierBounceGuardSql} AND ${auth.sql} AND ${transitionGuard()}
            `)
            .bind(
              cheque.amount_paisa,
              supId,
              ...supplierBounceGuardBinds,
              ...auth.bindings,
              cheque.sequence,
              target,
              bankEntryId,
            ),
        );
      }
      if (hasAudit) {
        const bounceAudId = nextOwnerRecordId('AUD-SCB-', nowMs);
        stmts.push(
          auth.db
            .prepare(`
              INSERT INTO owner_audit_events(
                event_id, source_module, action, reference_id, actor_id, summary_text, payload_json, created_at_ms
              )
              SELECT ?, 'cheques', 'SUPPLIER_CHEQUE_BOUNCE', ?, ?, ?, ?, ?
              WHERE ${auth.sql} AND ${transitionGuard()} ${supplierBounceGuardSql}
            `)
            .bind(
              bounceAudId,
              cheque.cheque_id,
              actorId,
              `${bounceTag} Supplier cheque #${cheque.cheque_number} ${target.toLowerCase()} on ${linkedPur.purchase_id}`,
              JSON.stringify({
                chequeId: cheque.cheque_id,
                purchaseId: linkedPur.purchase_id,
                supplierId: supId,
                amountPaisa: cheque.amount_paisa,
                targetStatus: target,
              }),
              nowMs,
              ...auth.bindings,
              cheque.sequence,
              target,
              bankEntryId,
              ...supplierBounceGuardBinds,
            ),
        );
      }
    }
  }

  // Rule P13 (F-03): If a previously bounced Issued Supplier Cheque is re-presented and later Cleared,
  // re-apply its payment against V2 Purchase Due and Supplier Payable using SQL-time COUNT guard.
  if (
    target === 'Cleared' &&
    cheque.direction === 'Issued' &&
    cheque.reference_text &&
    hasAudit &&
    (await hasTable(auth.db, 'owner_v2_purchases'))
  ) {
    const linkedPur = await auth.db
      .prepare("SELECT purchase_id, supplier_id FROM owner_v2_purchases WHERE purchase_id = ? AND status = 'Posted' LIMIT 1")
      .bind(cheque.reference_text)
      .first<{ readonly purchase_id?: string; readonly supplier_id?: string }>();
    if (linkedPur?.purchase_id) {
      const supId = String(linkedPur.supplier_id || cheque.party_id || '');
      const reclearAudId = nextOwnerRecordId('AUD-SCR-', nowMs);
      const supplierReclearGuardSql =
        "AND (SELECT COUNT(*) FROM owner_audit_events WHERE source_module = 'cheques' AND action = 'SUPPLIER_CHEQUE_BOUNCE' AND reference_id = ?) > (SELECT COUNT(*) FROM owner_audit_events WHERE source_module = 'cheques' AND action = 'SUPPLIER_CHEQUE_RECLEAR' AND reference_id = ?)";
      const supplierReclearGuardBinds = [cheque.cheque_id, cheque.cheque_id];
      stmts.push(
        auth.db
          .prepare(`
            UPDATE owner_v2_purchases
            SET paid_paisa = paid_paisa + ?, due_paisa = MAX(0, due_paisa - ?), updated_at_ms = ?
            WHERE purchase_id = ? AND status = 'Posted' ${supplierReclearGuardSql} AND ${auth.sql} AND ${transitionGuard()}
          `)
          .bind(
            cheque.amount_paisa,
            cheque.amount_paisa,
            nowMs,
            linkedPur.purchase_id,
            ...supplierReclearGuardBinds,
            ...auth.bindings,
            cheque.sequence,
            target,
            bankEntryId,
          ),
      );
      if (supId && (await hasTable(auth.db, 'owner_supplier_master'))) {
        stmts.push(
          auth.db
            .prepare(`
              UPDATE owner_supplier_master
              SET current_due_paisa = current_due_paisa - ?
              WHERE supplier_id = ? ${supplierReclearGuardSql} AND ${auth.sql} AND ${transitionGuard()}
            `)
            .bind(
              cheque.amount_paisa,
              supId,
              ...supplierReclearGuardBinds,
              ...auth.bindings,
              cheque.sequence,
              target,
              bankEntryId,
            ),
        );
      }
      stmts.push(
        auth.db
          .prepare(`
            INSERT INTO owner_audit_events(
              event_id, source_module, action, reference_id, actor_id, summary_text, payload_json, created_at_ms
            )
            SELECT ?, 'cheques', 'SUPPLIER_CHEQUE_RECLEAR', ?, ?, ?, ?, ?
            WHERE ${auth.sql} AND ${transitionGuard()} ${supplierReclearGuardSql}
          `)
          .bind(
            reclearAudId,
            cheque.cheque_id,
            actorId,
            `Supplier cheque #${cheque.cheque_number} re-cleared on ${linkedPur.purchase_id}`,
            JSON.stringify({
              chequeId: cheque.cheque_id,
              purchaseId: linkedPur.purchase_id,
              supplierId: supId,
              amountPaisa: cheque.amount_paisa,
            }),
            nowMs,
            ...auth.bindings,
            cheque.sequence,
            target,
            bankEntryId,
            ...supplierReclearGuardBinds,
          ),
      );
    }
  }

  if (hasAudit) {
    const audId = nextOwnerRecordId('AUD-CS-', nowMs);
    stmts.push(
      auth.db
        .prepare(`
        INSERT INTO owner_audit_events(
          event_id, source_module, action, reference_id, actor_id, summary_text, payload_json, created_at_ms
        )
        SELECT ?, 'cheques', 'UPDATE_CHEQUE_STATUS', ?, ?, ?, ?, ?
        WHERE ${auth.sql} AND ${transitionGuard()}
      `)
        .bind(
          audId,
          cheque.cheque_id,
          actorId,
          `Cheque #${cheque.cheque_number} marked ${target}`,
          JSON.stringify({
            chequeId: cheque.cheque_id,
            from: cheque.status,
            to: target,
            bankAccountId: resolvedBank.id,
            bankEntryId,
            reason: cleanReason,
          }),
          nowMs,
          ...auth.bindings,
          cheque.sequence,
          target,
          bankEntryId,
        ),
    );
  }
  stmts.push(auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings));
  const res = await auth.db.batch<D1QueryResultLike>(stmts);
  if ((res[res.length - 1]?.results?.[0] as AllowedGateRow | undefined)?.allowed !== 1) {
    return { status: 'denied' };
  }
  if (res[0]?.results?.length !== 1) {
    return { status: 'conflict', message: 'Cheque status changed concurrently.' };
  }

  return {
    status: 'updated',
    chequeId: cheque.cheque_id,
    chequeStatus: target,
    bankEntryId: bankEntryId || undefined,
  };
}
