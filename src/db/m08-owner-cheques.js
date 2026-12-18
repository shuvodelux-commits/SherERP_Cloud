/**
 * M08 Owner Cheque Register D1 Adapter (Received & Issued Cheque Lifecycle
 * with automatic atomic Bank Book & Bank Account Balance posting on Cleared / Bounced).
 *
 * Security invariants:
 * - Enforces SQL-time `shop_identity` + (`shop_owner_write_grant` or active Staff session).
 * - Exact integer paisa math; bank balance changes ONLY on Cleared (or reverses on Bounced/Returned from Cleared).
 * - Idempotent creation via `operationId`.
 */
import { hashOpaqueSessionToken } from '../auth/session-token.js';
import { nextOwnerRecordId } from './m03-owner-record-id.js';
import { dhakaTodayIso } from './m03-owner-dhaka-date.js';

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
  'Received', 'Issued', 'Deposited', 'Presented', 'Cleared',
  'Bounced', 'Returned', 'Cancelled', 'Stopped',
]);

const TRANSITIONS = Object.freeze({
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

function clean(value, maxLen) {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string') return null;
  const t = value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
  return t.length <= maxLen ? t : t.slice(0, maxLen);
}

function toPaisa(value) {
  const n = typeof value === 'string' && value.trim() !== '' ? Number(value) : Number(value);
  if (!Number.isFinite(n)) return null;
  const p = Math.round(n * 100);
  if (!Number.isSafeInteger(p) || p <= 0 || p > MAX_PAISA) return null;
  return p;
}

const paisaToTk = p => Math.round(Number(p || 0)) / 100;

function formatActorId(ownerSubject, isStaff) {
  const s = String(ownerSubject || (isStaff ? 'staff' : 'owner'));
  if (s.startsWith('staff:') || s.startsWith('google:')) return s;
  return (isStaff ? 'staff:' : 'google:') + s;
}

async function hasTable(db, name) {
  const row = await db.prepare(
    "SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = ? LIMIT 1",
  ).bind(name).first().catch(() => null);
  return row?.ok === 1;
}

async function authContext(scope, token, isStaff = false) {
  if (!scope?.shopDb || typeof scope.shopDb.batch !== 'function') return null;
  const tokenHash = await hashOpaqueSessionToken(token);
  if (!tokenHash) return null;
  return {
    db: scope.shopDb,
    sql: isStaff ? STAFF_AUTH : OWNER_AUTH,
    bindings: [scope.shopId, scope.databaseId, scope.databaseMarker, tokenHash],
  };
}

async function resolveBankAccount(db, preferredId, preferredLabel, { allowInactive = false } = {}) {
  if (!await hasTable(db, 'owner_bank_accounts')) {
    return { id: '', name: preferredLabel || '', missingExplicitId: false };
  }
  if (preferredId) {
    const row = allowInactive
      ? await db.prepare(
          'SELECT account_id, account_name FROM owner_bank_accounts WHERE account_id = ? LIMIT 1',
        ).bind(preferredId).first()
      : await db.prepare(
          "SELECT account_id, account_name FROM owner_bank_accounts WHERE account_id = ? AND status = 'Active' LIMIT 1",
        ).bind(preferredId).first();
    if (row?.account_id) {
      return { id: row.account_id, name: row.account_name || preferredLabel || '', missingExplicitId: false };
    }
    return { id: '', name: '', missingExplicitId: true };
  }
  if (preferredLabel) {
    const row = await db.prepare(
      "SELECT account_id, account_name FROM owner_bank_accounts WHERE lower(account_name) = lower(?) AND status = 'Active' LIMIT 1",
    ).bind(preferredLabel).first();
    if (row?.account_id) return { id: row.account_id, name: row.account_name, missingExplicitId: false };
  }
  return { id: '', name: preferredLabel || '', missingExplicitId: false };
}

export async function readOwnerCheques(db, { limit = 200 } = {}) {
  if (!db || typeof db.prepare !== 'function') return [];
  if (!await hasTable(db, 'owner_cheques')) return [];
  const cap = Math.max(1, Math.min(500, Number(limit) || 200));
  const res = await db.prepare(`
    SELECT cheque_id, direction, cheque_number, bank_name, branch_name, account_holder,
           amount_paisa, party_id, party_name, issue_date, cheque_date,
           deposit_account_id, deposit_account_name, reference_text, notes_text,
           status, bank_entry_id, status_reason, actor_id, created_at_ms, updated_at_ms
    FROM owner_cheques
    ORDER BY cheque_date DESC, sequence DESC
    LIMIT ?
  `).bind(cap).all();

  return (res?.results || []).map(r => ({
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
  scope,
  { token, ownerSubject, isStaff = false, payload, nowMs = Date.now() } = {},
) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return { status: 'invalid', message: 'Valid cheque JSON payload is required.' };
  }
  const direction = clean(payload.direction ?? 'Received', 20);
  if (!VALID_DIRECTIONS.has(direction)) {
    return { status: 'invalid', message: 'Direction must be Received or Issued.' };
  }
  const chequeNumber = clean(payload.chequeNumber ?? '', 64);
  const bankName = clean(payload.bank ?? payload.bankName ?? '', 120);
  const branchName = clean(payload.branch ?? payload.branchName ?? '', 120);
  const accountHolder = clean(payload.accountHolder ?? '', 120);
  const partyId = clean(payload.partyId ?? '', 64);
  const partyName = clean(payload.party ?? payload.partyName ?? '', 180);
  const amountPaisa = toPaisa(payload.amount);
  const today = dhakaTodayIso(nowMs);
  const issueDate = typeof payload.receivedOrIssuedDate === 'string' && DATE_RE.test(payload.receivedOrIssuedDate)
    ? payload.receivedOrIssuedDate
    : (typeof payload.issueDate === 'string' && DATE_RE.test(payload.issueDate) ? payload.issueDate : today);
  const chequeDate = typeof payload.chequeDate === 'string' && DATE_RE.test(payload.chequeDate)
    ? payload.chequeDate
    : issueDate;
  const reference = clean(payload.reference ?? '', 120);
  const notes = clean(payload.note ?? payload.notes ?? '', 400);
  const operationId = clean(payload.operationId ?? '', 64) || crypto.randomUUID();

  if (!chequeNumber || !bankName || !partyName || amountPaisa === null ||
      branchName === null || accountHolder === null || partyId === null ||
      reference === null || notes === null) {
    return { status: 'invalid', message: 'Cheque number, bank, party, and positive amount are required.' };
  }

  const auth = await authContext(scope, token, isStaff);
  if (!auth) return { status: 'denied' };

  const existing = await auth.db.prepare(
    'SELECT cheque_id, status, amount_paisa FROM owner_cheques WHERE operation_id = ? LIMIT 1',
  ).bind(operationId).first();
  if (existing) {
    return {
      status: 'replayed',
      chequeId: existing.cheque_id,
      chequeStatus: existing.status,
      amount: paisaToTk(existing.amount_paisa),
    };
  }

  const requestedDepositId = clean(payload.depositAccountId ?? '', 64) || '';
  const bank = await resolveBankAccount(
    auth.db,
    requestedDepositId,
    clean(payload.depositAccount ?? '', 120) || '',
  );
  if (bank.missingExplicitId) {
    const gate = await auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings).first();
    if (gate?.allowed !== 1) return { status: 'denied' };
    return { status: 'conflict', message: 'Selected bank account is inactive or missing.' };
  }

  const requestedId = clean(payload.chequeId ?? payload.id ?? '', 48);
  const chequeId = (requestedId && ID_RE.test(requestedId)) ? requestedId : nextOwnerRecordId('CHQ-', nowMs);
  const initialStatus = direction === 'Issued' ? 'Issued' : 'Received';
  const actorId = formatActorId(ownerSubject, isStaff);
  const hasAudit = await hasTable(auth.db, 'owner_audit_events');

  const stmts = [
    auth.db.prepare(`
      INSERT INTO owner_cheques(
        cheque_id, operation_id, direction, cheque_number, bank_name, branch_name,
        account_holder, amount_paisa, party_id, party_name, issue_date, cheque_date,
        deposit_account_id, deposit_account_name, reference_text, notes_text,
        status, bank_entry_id, status_reason, actor_id, created_at_ms, updated_at_ms
      )
      SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', '', ?, ?, ?
      WHERE ${auth.sql}
      RETURNING cheque_id
    `).bind(
      chequeId, operationId, direction, chequeNumber, bankName, branchName,
      accountHolder, amountPaisa, partyId, partyName, issueDate, chequeDate,
      bank.id, bank.name, reference, notes, initialStatus, actorId, nowMs, nowMs,
      ...auth.bindings,
    ),
  ];

  if (hasAudit) {
    const audId = nextOwnerRecordId('AUD-CQ-', nowMs);
    stmts.push(
      auth.db.prepare(`
        INSERT INTO owner_audit_events(
          event_id, source_module, action, reference_id, actor_id, summary_text, payload_json, created_at_ms
        )
        SELECT ?, 'cheques', 'CREATE_CHEQUE', ?, ?, ?, ?, ?
        WHERE ${auth.sql} AND EXISTS(SELECT 1 FROM owner_cheques WHERE cheque_id = ?)
      `).bind(
        audId, chequeId, actorId,
        `${direction} cheque #${chequeNumber} (${partyName}, ${paisaToTk(amountPaisa)} Tk)`,
        JSON.stringify({ chequeId, direction, chequeNumber, amount: paisaToTk(amountPaisa) }),
        nowMs, ...auth.bindings, chequeId,
      ),
    );
  }
  stmts.push(auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings));
  let res;
  try {
    res = await auth.db.batch(stmts);
  } catch (err) {
    if (/UNIQUE constraint failed.*operation_id/i.test(String(err?.message || ''))) {
      const winner = await auth.db.prepare(
        'SELECT cheque_id, status, amount_paisa FROM owner_cheques WHERE operation_id = ? LIMIT 1',
      ).bind(operationId).first();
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
  if (res[res.length - 1]?.results?.[0]?.allowed !== 1) return { status: 'denied' };

  return {
    status: 'created',
    chequeId,
    chequeStatus: initialStatus,
    amount: paisaToTk(amountPaisa),
  };
}

export async function updateOwnerCheque(
  scope,
  { token, ownerSubject, isStaff = false, chequeId, payload, nowMs = Date.now() } = {},
) {
  const cleanId = clean(chequeId ?? '', 48);
  if (!cleanId || !ID_RE.test(cleanId) || !payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return { status: 'invalid', message: 'Valid chequeId and payload are required.' };
  }
  const auth = await authContext(scope, token, isStaff);
  if (!auth) return { status: 'denied' };

  const existing = await auth.db.prepare(
    'SELECT sequence, cheque_id, status FROM owner_cheques WHERE cheque_id = ? LIMIT 1',
  ).bind(cleanId).first();
  if (!existing) {
    const gate = await auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings).first();
    return gate?.allowed === 1 ? { status: 'not-found', message: 'Cheque not found.' } : { status: 'denied' };
  }
  if (existing.status === 'Cleared' || existing.status === 'Cancelled' || existing.status === 'Stopped') {
    return { status: 'conflict', message: `Cannot edit a ${existing.status.toLowerCase()} cheque.` };
  }

  const chequeNumber = clean(payload.chequeNumber ?? '', 64);
  const bankName = clean(payload.bank ?? payload.bankName ?? '', 120);
  const branchName = clean(payload.branch ?? payload.branchName ?? '', 120);
  const accountHolder = clean(payload.accountHolder ?? '', 120);
  const partyName = clean(payload.party ?? payload.partyName ?? '', 180);
  const amountPaisa = toPaisa(payload.amount);
  const chequeDate = typeof payload.chequeDate === 'string' && DATE_RE.test(payload.chequeDate)
    ? payload.chequeDate
    : null;
  const reference = clean(payload.reference ?? '', 120);
  const notes = clean(payload.note ?? payload.notes ?? '', 400);

  if (!chequeNumber || !bankName || !partyName || amountPaisa === null || !chequeDate ||
      branchName === null || accountHolder === null || reference === null || notes === null) {
    return { status: 'invalid', message: 'Valid cheque details and positive amount are required.' };
  }

  const bank = await resolveBankAccount(
    auth.db,
    clean(payload.depositAccountId ?? '', 64) || '',
    clean(payload.depositAccount ?? '', 120) || '',
  );
  if (bank.missingExplicitId) {
    const gate = await auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings).first();
    if (gate?.allowed !== 1) return { status: 'denied' };
    return { status: 'conflict', message: 'Selected bank account is inactive or missing.' };
  }

  const stmts = [
    auth.db.prepare(`
      UPDATE owner_cheques
      SET cheque_number=?, bank_name=?, branch_name=?, account_holder=?,
          amount_paisa=?, party_name=?, cheque_date=?, deposit_account_id=?,
          deposit_account_name=?, reference_text=?, notes_text=?, updated_at_ms=?
      WHERE sequence = ? AND status NOT IN ('Cleared', 'Cancelled', 'Stopped') AND ${auth.sql}
      RETURNING cheque_id
    `).bind(
      chequeNumber, bankName, branchName, accountHolder,
      amountPaisa, partyName, chequeDate, bank.id, bank.name,
      reference, notes, nowMs, existing.sequence, ...auth.bindings,
    ),
    auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings),
  ];
  const res = await auth.db.batch(stmts);
  if (res[res.length - 1]?.results?.[0]?.allowed !== 1) return { status: 'denied' };
  if (res[0]?.results?.length !== 1) {
    return { status: 'conflict', message: 'Cheque status changed concurrently; cannot edit.' };
  }
  return { status: 'updated', chequeId: existing.cheque_id };
}

export async function transitionOwnerChequeStatus(
  scope,
  {
    token,
    ownerSubject,
    isStaff = false,
    chequeId,
    nextStatus,
    depositAccountId = '',
    depositAccountName = '',
    reason = '',
    nowMs = Date.now(),
  } = {},
) {
  const cleanId = clean(chequeId ?? '', 48);
  const target = clean(nextStatus ?? '', 32);
  const cleanReason = clean(reason ?? '', 300);
  if (!cleanId || !ID_RE.test(cleanId) || !VALID_STATUSES.has(target) || cleanReason === null) {
    return { status: 'invalid', message: 'Valid chequeId and target status are required.' };
  }

  const auth = await authContext(scope, token, isStaff);
  if (!auth) return { status: 'denied' };

  const cheque = await auth.db.prepare(`
    SELECT sequence, cheque_id, direction, cheque_number, bank_name, amount_paisa,
           party_name, deposit_account_id, deposit_account_name, status, bank_entry_id
    FROM owner_cheques
    WHERE cheque_id = ? LIMIT 1
  `).bind(cleanId).first();
  if (!cheque) {
    const gate = await auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings).first();
    return gate?.allowed === 1 ? { status: 'not-found', message: 'Cheque not found.' } : { status: 'denied' };
  }

  const allowed = TRANSITIONS[cheque.status];
  if (!allowed || !allowed.has(target)) {
    return { status: 'conflict', message: `Cannot transition cheque from ${cheque.status} to ${target}.` };
  }
  if (cheque.direction === 'Received' && (target === 'Presented' || target === 'Stopped')) {
    return { status: 'conflict', message: `Cannot mark a Received cheque as ${target}.` };
  }
  if (cheque.direction === 'Issued' && (target === 'Deposited' || target === 'Returned')) {
    return { status: 'conflict', message: `Cannot mark an Issued cheque as ${target}.` };
  }

  const isReversalFromCleared = (target === 'Bounced' || target === 'Returned') && cheque.status === 'Cleared';
  const effectiveBankId = isReversalFromCleared
    ? (cheque.deposit_account_id || '')
    : (clean(depositAccountId, 64) || cheque.deposit_account_id);
  const effectiveBankName = isReversalFromCleared
    ? (cheque.deposit_account_name || '')
    : (clean(depositAccountName, 120) || cheque.deposit_account_name);

  const resolvedBank = await resolveBankAccount(
    auth.db,
    effectiveBankId,
    effectiveBankName,
    { allowInactive: isReversalFromCleared },
  );
  if (!isReversalFromCleared && resolvedBank.missingExplicitId) {
    const gate = await auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings).first();
    if (gate?.allowed !== 1) return { status: 'denied' };
    return { status: 'conflict', message: 'Selected bank account is inactive or missing.' };
  }

  const hasBankBook = await hasTable(auth.db, 'owner_bank_book');
  const hasBankAcc = await hasTable(auth.db, 'owner_bank_accounts');
  const hasAudit = await hasTable(auth.db, 'owner_audit_events');
  const actorId = formatActorId(ownerSubject, isStaff);
  const today = dhakaTodayIso(nowMs);

  let bankEntryId = cheque.bank_entry_id || '';
  const stmts = [];
  const transitionGuard = () =>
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
        auth.db.prepare(`
          INSERT INTO owner_bank_book(
            entry_id, bank_account_id, entry_date, entry_type, debit_paisa, credit_paisa,
            reference_text, description_text, notes_text, actor_id, created_at_ms
          )
          SELECT ?, ?, ?, 'Cheque Cleared', ?, ?, ?, ?, ?, ?, ?
          WHERE ${auth.sql} AND ${transitionGuard()}
        `).bind(
          bankEntryId, resolvedBank.id, today, debitPaisa, creditPaisa,
          cheque.cheque_number,
          `${cheque.direction} cheque #${cheque.cheque_number} cleared (${cheque.party_name})`,
          cleanReason, actorId, nowMs, ...auth.bindings,
          cheque.sequence, target, bankEntryId,
        ),
        auth.db.prepare(`
          UPDATE owner_bank_accounts
          SET current_balance_paisa = current_balance_paisa + ?
          WHERE account_id = ? AND ${auth.sql}
            AND EXISTS(SELECT 1 FROM owner_bank_book WHERE entry_id = ?)
        `).bind(deltaPaisa, resolvedBank.id, ...auth.bindings, bankEntryId),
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
        auth.db.prepare(`
          INSERT INTO owner_bank_book(
            entry_id, bank_account_id, entry_date, entry_type, debit_paisa, credit_paisa,
            reference_text, description_text, notes_text, actor_id, created_at_ms
          )
          SELECT ?, ?, ?, 'Cheque Bounced Reversal', ?, ?, ?, ?, ?, ?, ?
          WHERE ${auth.sql} AND ${transitionGuard()}
        `).bind(
          revEntryId, resolvedBank.id, today, debitPaisa, creditPaisa,
          cheque.cheque_number,
          `${cheque.direction} cheque #${cheque.cheque_number} ${target.toLowerCase()} (${cheque.party_name})`,
          cleanReason, actorId, nowMs, ...auth.bindings,
          cheque.sequence, target, revEntryId,
        ),
        auth.db.prepare(`
          UPDATE owner_bank_accounts
          SET current_balance_paisa = current_balance_paisa + ?
          WHERE account_id = ? AND ${auth.sql}
            AND EXISTS(SELECT 1 FROM owner_bank_book WHERE entry_id = ?)
        `).bind(deltaPaisa, resolvedBank.id, ...auth.bindings, revEntryId),
      );
      bankEntryId = revEntryId;
    }
  }

  stmts.unshift(
    auth.db.prepare(`
      UPDATE owner_cheques
      SET status = ?, deposit_account_id = ?, deposit_account_name = ?,
          bank_entry_id = ?, status_reason = ?, updated_at_ms = ?
      WHERE sequence = ? AND status = ? AND ${auth.sql}
      RETURNING cheque_id
    `).bind(
      target, resolvedBank.id, resolvedBank.name, bankEntryId, cleanReason,
      nowMs, cheque.sequence, cheque.status, ...auth.bindings,
    ),
  );

  if (hasAudit) {
    const audId = nextOwnerRecordId('AUD-CS-', nowMs);
    stmts.push(
      auth.db.prepare(`
        INSERT INTO owner_audit_events(
          event_id, source_module, action, reference_id, actor_id, summary_text, payload_json, created_at_ms
        )
        SELECT ?, 'cheques', 'UPDATE_CHEQUE_STATUS', ?, ?, ?, ?, ?
        WHERE ${auth.sql} AND ${transitionGuard()}
      `).bind(
        audId, cheque.cheque_id, actorId,
        `Cheque #${cheque.cheque_number} marked ${target}`,
        JSON.stringify({
          chequeId: cheque.cheque_id,
          from: cheque.status,
          to: target,
          bankAccountId: resolvedBank.id,
          bankEntryId,
          reason: cleanReason,
        }),
        nowMs, ...auth.bindings,
        cheque.sequence, target, bankEntryId,
      ),
    );
  }
  stmts.push(auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings));
  const res = await auth.db.batch(stmts);
  if (res[res.length - 1]?.results?.[0]?.allowed !== 1) return { status: 'denied' };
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
