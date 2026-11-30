/**
 * M03/M08 Owner Bank Accounts, Bank Transfers, Bank Ledger & Cash Reconciliation D1 adapter.
 * Exact integer paisa accounting with SQL-time shop_identity + shop_owner_write_grant checks.
 */
import { hashOpaqueSessionToken } from '../auth/session-token.js';
import { nextOwnerRecordId, nextOwnerRecordSuffix } from './m03-owner-record-id.js';

const BANK_ID = /^BNK-[A-Za-z0-9_-]{4,28}$/;
const ENTRY_ID = /^BKE-[A-Za-z0-9_-]{4,28}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MONEY_RE = /^-?(?:0|[1-9]\d{0,11})(?:\.\d{1,2})?$/;
const ACCOUNT_TYPES = new Set(['Bank', 'MFS', 'CashEquivalent', 'Other']);
const BANK_MANUAL_ENTRY_TYPES = Object.freeze([
  Object.freeze({ key: 'Bank Charge', label: 'Bank Charge / Fee', direction: 'debit', contra: null }),
  Object.freeze({ key: 'Interest Received', label: 'Interest Received', direction: 'credit', contra: null }),
  Object.freeze({ key: 'Cheque Bounced (Received)', label: 'Cheque Bounced — we received', direction: 'debit', contra: null }),
  Object.freeze({ key: 'Cheque Bounced (Issued)', label: 'Cheque Bounced — we issued', direction: 'credit', contra: null }),
  Object.freeze({ key: 'Cash Deposit', label: 'Cash Deposited into Bank', direction: 'credit', contra: 'cash' }),
  Object.freeze({ key: 'Cash Withdrawal', label: 'Cash Withdrawn from Bank', direction: 'debit', contra: 'cash' }),
  Object.freeze({ key: 'Bank Adjustment', label: 'Other Adjustment', direction: 'either', contra: null }),
]);

function normalizeAccountType(raw) {
  if (raw === 'Mobile Banking') return 'MFS';
  return ACCOUNT_TYPES.has(raw) ? raw : 'Bank';
}

function dhakaTodayIso(ms = Date.now()) {
  return new Date(ms + 21_600_000).toISOString().slice(0, 10);
}

const AUTH = `EXISTS(SELECT 1 FROM shop_identity i
  JOIN shop_owner_write_grant g ON g.singleton=i.singleton
  WHERE i.singleton=1 AND i.shop_id=? AND i.database_id=? AND i.database_marker=?
    AND g.enabled=1 AND g.token_hash=?
    AND g.expires_at_ms>CAST(unixepoch('subsec')*1000 AS INTEGER))`;

function cleanText(value, max = 160) {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string' || value.length > max || /[\u0000-\u001f\u007f]/.test(value)) return null;
  return value.trim();
}

function parsePaisa(value, { allowNegative = false, allowZero = false } = {}) {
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

async function hasTable(db, name) {
  const row = await db.prepare(
    `SELECT 1 AS ok FROM sqlite_master WHERE type='table' AND name=? LIMIT 1`
  ).bind(name).first();
  return row?.ok === 1;
}

async function authContext(scope, token) {
  if (typeof scope?.shopDb?.batch !== 'function') return null;
  const digest = await hashOpaqueSessionToken(token);
  if (!digest) return null;
  return {
    db: scope.shopDb,
    bindings: [scope.shopId, scope.databaseId, scope.databaseMarker, digest],
  };
}

function mapBankAccountRow(r) {
  return {
    'Bank Account ID': r.account_id,
    'Account Name': r.account_name,
    'Bank Name': r.bank_name || '',
    'Account Type': r.account_type || 'Bank',
    'Account Number': r.account_number || '',
    'Opening Balance': r.opening_paisa / 100,
    'Current Balance': r.current_balance_paisa / 100,
    'Status': r.status,
    'Notes': r.notes || '',
  };
}

export async function readOwnerBankAccountsBootstrap(db) {
  if (!await hasTable(db, 'owner_bank_accounts')) {
    return { accounts: [], bankAccounts: [], currencySymbol: '৳', totalBalance: 0 };
  }
  const res = await db.prepare(`
    SELECT account_id, account_name, bank_name, account_type, account_number,
           opening_paisa, current_balance_paisa, status, notes
    FROM owner_bank_accounts
    ORDER BY sequence ASC LIMIT 500
  `).all();
  if (res?.success !== true || !Array.isArray(res.results)) throw new Error('Bank accounts unavailable');
  const accounts = res.results.map(mapBankAccountRow);
  const totalPaisa = res.results
    .filter(r => r.status === 'Active')
    .reduce((sum, r) => sum + r.current_balance_paisa, 0);
  return { accounts, bankAccounts: accounts, currencySymbol: '৳', totalBalance: totalPaisa / 100 };
}

export async function readOwnerBankLedgerBootstrap(db) {
  const { accounts, currencySymbol } = await readOwnerBankAccountsBootstrap(db);
  const today = dhakaTodayIso();
  return {
    accounts: accounts
      .filter(a => a.Status !== 'Inactive')
      .map(a => ({
        id: a['Bank Account ID'],
        name: a['Account Name'],
        bankName: a['Bank Name'] || '',
        currentBalance: a['Current Balance'],
        type: a['Account Type'] === 'MFS' ? 'Mobile Banking' : a['Account Type'],
      })),
    entryTypes: BANK_MANUAL_ENTRY_TYPES.map(t => ({ ...t })),
    currencySymbol,
    defaultFrom: today.slice(0, 8) + '01',
    defaultTo: today,
  };
}

export async function readOwnerSalesBankAccounts(db) {
  const { accounts } = await readOwnerBankAccountsBootstrap(db);
  return accounts
    .filter(a => a.Status === 'Active')
    .map(a => ({ id: a['Bank Account ID'], name: a['Account Name'], bankName: a['Bank Name'], currentBalance: a['Current Balance'] }));
}

export async function addOwnerBankAccount(scope, { token, payload } = {}) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return { status: 'invalid', message: 'Invalid bank account payload.' };
  const name = cleanText(payload.accountName ?? payload.name, 120);
  const bankName = cleanText(payload.bankName ?? '', 120);
  const accountType = normalizeAccountType(payload.accountType);
  const accountNumber = cleanText(payload.accountNumber ?? '', 80);
  const notes = cleanText(payload.notes ?? '', 250);
  const openingPaisa = parsePaisa(payload.openingBalance ?? '0', { allowNegative: true, allowZero: true });
  if (!name || bankName === null || accountNumber === null || notes === null || openingPaisa === null) {
    return { status: 'invalid', message: 'Valid account name and opening balance are required.' };
  }
  const auth = await authContext(scope, token);
  if (!auth) return { status: 'denied' };
  const now = Date.now();
  const id = nextOwnerRecordId('BNK-', now);

  const [ins, gate] = await auth.db.batch([
    auth.db.prepare(`
      INSERT INTO owner_bank_accounts(
        account_id, account_name, bank_name, account_type, account_number,
        opening_paisa, current_balance_paisa, status, notes, created_at_ms
      )
      SELECT ?, ?, ?, ?, ?, ?, ?, 'Active', ?, ?
      WHERE ${AUTH}
      RETURNING account_id
    `).bind(id, name, bankName, accountType, accountNumber, openingPaisa, openingPaisa, notes, now, ...auth.bindings),
    auth.db.prepare(`SELECT ${AUTH} AS allowed`).bind(...auth.bindings),
  ]);
  if (!ins?.success || !gate?.success) throw new Error('Bank account create unavailable');
  if (gate.results?.[0]?.allowed !== 1) return { status: 'denied' };
  if (!ins.results?.length) return { status: 'conflict', message: 'Bank account could not be created.' };
  return { status: 'created', id };
}

export async function updateOwnerBankAccount(scope, { token, bankAccountId, payload } = {}) {
  if (typeof bankAccountId !== 'string' || !BANK_ID.test(bankAccountId)) return { status: 'invalid', message: 'Invalid bank account ID.' };
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return { status: 'invalid', message: 'Invalid bank account payload.' };
  const name = cleanText(payload.accountName ?? payload.name, 120);
  const bankName = cleanText(payload.bankName ?? '', 120);
  const accountType = normalizeAccountType(payload.accountType);
  const accountNumber = cleanText(payload.accountNumber ?? '', 80);
  const notes = cleanText(payload.notes ?? '', 250);
  if (!name || bankName === null || accountNumber === null || notes === null) {
    return { status: 'invalid', message: 'Valid bank account details are required.' };
  }
  const auth = await authContext(scope, token);
  if (!auth) return { status: 'denied' };

  const [upd, gate] = await auth.db.batch([
    auth.db.prepare(`
      UPDATE owner_bank_accounts
      SET account_name=?, bank_name=?, account_type=?, account_number=?, notes=?
      WHERE account_id=? AND ${AUTH}
      RETURNING account_id
    `).bind(name, bankName, accountType, accountNumber, notes, bankAccountId, ...auth.bindings),
    auth.db.prepare(`SELECT ${AUTH} AS allowed`).bind(...auth.bindings),
  ]);
  if (!upd?.success || !gate?.success) throw new Error('Bank account update unavailable');
  if (gate.results?.[0]?.allowed !== 1) return { status: 'denied' };
  if (!upd.results?.length) return { status: 'not-found' };
  return { status: 'updated', id: bankAccountId };
}

export async function setOwnerBankAccountStatus(scope, { token, bankAccountId, status } = {}) {
  if (typeof bankAccountId !== 'string' || !BANK_ID.test(bankAccountId) || !['Active', 'Inactive'].includes(status)) {
    return { status: 'invalid', message: 'Invalid bank account ID or status.' };
  }
  const auth = await authContext(scope, token);
  if (!auth) return { status: 'denied' };

  const [upd, gate] = await auth.db.batch([
    auth.db.prepare(`UPDATE owner_bank_accounts SET status=? WHERE account_id=? AND ${AUTH} RETURNING account_id`)
      .bind(status, bankAccountId, ...auth.bindings),
    auth.db.prepare(`SELECT ${AUTH} AS allowed`).bind(...auth.bindings),
  ]);
  if (!upd?.success || !gate?.success) throw new Error('Bank status update unavailable');
  if (gate.results?.[0]?.allowed !== 1) return { status: 'denied' };
  if (!upd.results?.length) return { status: 'not-found' };
  return { status: 'updated', id: bankAccountId, accountStatus: status };
}

export async function readOwnerBankTransfers(db) {
  if (!await hasTable(db, 'owner_bank_transfers')) return [];
  const res = await db.prepare(`
    SELECT t.transfer_id, t.from_account_id, t.to_account_id, t.amount_paisa,
           t.transfer_date, t.reference_text, t.notes_text,
           fa.account_name AS from_name, ta.account_name AS to_name
    FROM owner_bank_transfers t
    LEFT JOIN owner_bank_accounts fa ON fa.account_id=t.from_account_id
    LEFT JOIN owner_bank_accounts ta ON ta.account_id=t.to_account_id
    ORDER BY t.sequence DESC LIMIT 500
  `).all();
  if (res?.success !== true || !Array.isArray(res.results)) throw new Error('Bank transfers unavailable');
  return res.results.map(r => {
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
      'Date': r.transfer_date,
      'From Account ID': r.from_account_id,
      'From Account Name': fromName,
      'To Account ID': r.to_account_id,
      'To Account Name': toName,
      'Amount': amount,
      'Notes': notes,
    };
  });
}

export async function transferOwnerBankAccounts(scope, { token, ownerSubject, payload } = {}) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return { status: 'invalid', message: 'Invalid transfer payload.' };
  const fromId = payload.fromAccountId;
  const toId = payload.toAccountId;
  const amountPaisa = parsePaisa(payload.amount, { allowNegative: false, allowZero: false });
  const date = typeof payload.date === 'string' && DATE_RE.test(payload.date)
    ? payload.date : dhakaTodayIso();
  const reference = cleanText(payload.reference ?? '', 120);
  const notes = cleanText(payload.notes ?? '', 250);
  if (typeof fromId !== 'string' || !BANK_ID.test(fromId) || typeof toId !== 'string' || !BANK_ID.test(toId) ||
      fromId === toId || amountPaisa === null || reference === null || notes === null) {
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

  const results = await auth.db.batch([
    auth.db.prepare(`
      INSERT INTO owner_bank_transfers(transfer_id, from_account_id, to_account_id, amount_paisa, transfer_date, reference_text, notes_text, actor_id, created_at_ms)
      SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?
      WHERE ${AUTH}
        AND EXISTS(SELECT 1 FROM owner_bank_accounts WHERE account_id=? AND status='Active')
        AND EXISTS(SELECT 1 FROM owner_bank_accounts WHERE account_id=? AND status='Active')
      RETURNING transfer_id
    `).bind(transferId, fromId, toId, amountPaisa, date, reference, notes, actorId, now, ...auth.bindings, fromId, toId),
    auth.db.prepare(`
      INSERT INTO owner_bank_book(entry_id, bank_account_id, entry_date, entry_type, debit_paisa, credit_paisa, reference_text, description_text, notes_text, actor_id, created_at_ms)
      SELECT ?, ?, ?, 'Transfer Out', ?, 0, ?, ?, ?, ?, ?
      WHERE ${AUTH} AND EXISTS(SELECT 1 FROM owner_bank_transfers WHERE transfer_id=?)
    `).bind(outEntryId, fromId, date, amountPaisa, reference, 'Transfer to ' + toId, notes, actorId, now, ...auth.bindings, transferId),
    auth.db.prepare(`
      INSERT INTO owner_bank_book(entry_id, bank_account_id, entry_date, entry_type, debit_paisa, credit_paisa, reference_text, description_text, notes_text, actor_id, created_at_ms)
      SELECT ?, ?, ?, 'Transfer In', 0, ?, ?, ?, ?, ?, ?
      WHERE ${AUTH} AND EXISTS(SELECT 1 FROM owner_bank_transfers WHERE transfer_id=?)
    `).bind(inEntryId, toId, date, amountPaisa, reference, 'Transfer from ' + fromId, notes, actorId, now, ...auth.bindings, transferId),
    auth.db.prepare(`
      UPDATE owner_bank_accounts SET current_balance_paisa = current_balance_paisa - ?
      WHERE account_id=? AND status='Active' AND ${AUTH}
        AND EXISTS(SELECT 1 FROM owner_bank_transfers WHERE transfer_id=?)
    `).bind(amountPaisa, fromId, ...auth.bindings, transferId),
    auth.db.prepare(`
      UPDATE owner_bank_accounts SET current_balance_paisa = current_balance_paisa + ?
      WHERE account_id=? AND status='Active' AND ${AUTH}
        AND EXISTS(SELECT 1 FROM owner_bank_transfers WHERE transfer_id=?)
    `).bind(amountPaisa, toId, ...auth.bindings, transferId),
    auth.db.prepare(`SELECT ${AUTH} AS allowed`).bind(...auth.bindings),
  ]);
  if (results.some(r => r?.success !== true)) throw new Error('Bank transfer unavailable');
  if (results[results.length - 1]?.results?.[0]?.allowed !== 1) return { status: 'denied' };
  if (!results[0]?.results?.length) return { status: 'conflict', message: 'One or both bank accounts are inactive or missing.' };
  return { status: 'created', transferId };
}

export async function readOwnerBankLedger(db, filters = {}) {
  const bankAccountId = filters?.bankAccountId;
  if (typeof bankAccountId !== 'string' || !BANK_ID.test(bankAccountId)) {
    return { status: 'invalid', message: 'Valid bankAccountId is required.' };
  }
  if (!await hasTable(db, 'owner_bank_book')) {
    return { status: 'ok', data: { entries: [], hasMore: false, totalDebit: 0, totalCredit: 0, openingBalance: 0, closingBalance: 0 } };
  }
  const acc = await db.prepare(`SELECT opening_paisa, current_balance_paisa FROM owner_bank_accounts WHERE account_id=? LIMIT 1`)
    .bind(bankAccountId).first();
  if (!acc) return { status: 'not-found' };

  const from = typeof filters.from === 'string' && DATE_RE.test(filters.from) ? filters.from : null;
  const to = typeof filters.to === 'string' && DATE_RE.test(filters.to) ? filters.to : null;

  const whereParts = ['bank_account_id=?'];
  const binds = [bankAccountId];
  if (from) { whereParts.push('entry_date >= ?'); binds.push(from); }
  if (to) { whereParts.push('entry_date <= ?'); binds.push(to); }

  const res = await db.prepare(`
    SELECT sequence, entry_id, entry_date, entry_type, debit_paisa, credit_paisa,
           reference_text, description_text, notes_text, reversal_of, is_reversed
    FROM owner_bank_book
    WHERE ${whereParts.join(' AND ')}
    ORDER BY entry_date DESC, sequence DESC LIMIT 1001
  `).bind(...binds).all();
  if (res?.success !== true || !Array.isArray(res.results)) throw new Error('Bank ledger unavailable');

  const rawRows = res.results;
  const hasMore = rawRows.length > 1000;
  const windowed = rawRows.slice(0, 1000);
  if (windowed.length > 1 && Number.isSafeInteger(windowed[0].sequence)) {
    windowed.reverse();
  }

  let running = acc.opening_paisa;
  if (windowed.length > 0 && (hasMore || from) && Number.isSafeInteger(windowed[0].sequence)) {
    const first = windowed[0];
    const pre = await db.prepare(`
      SELECT COALESCE(SUM(credit_paisa - debit_paisa), 0) AS pre_net_paisa
      FROM owner_bank_book
      WHERE bank_account_id=?
        AND (entry_date < ? OR (entry_date = ? AND sequence < ?))
    `).bind(bankAccountId, first.entry_date, first.entry_date, first.sequence).first();
    if (Number.isSafeInteger(pre?.pre_net_paisa)) running += pre.pre_net_paisa;
  }

  let totalDebitPaisa = 0;
  let totalCreditPaisa = 0;
  const entries = [];
  for (const r of windowed) {
    running += (r.credit_paisa - r.debit_paisa);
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

export async function addOwnerBankManualEntry(scope, { token, ownerSubject, payload } = {}) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return { status: 'invalid', message: 'Invalid bank entry payload.' };
  const bankAccountId = payload.bankAccountId;
  const rawType = cleanText(payload.entryType ?? payload.type ?? '', 80);
  if (rawType === null) return { status: 'invalid', message: 'Invalid bank entry type.' };
  const typeSpec = BANK_MANUAL_ENTRY_TYPES.find(t => t.key === rawType) || null;
  const direction = typeSpec && typeSpec.direction !== 'either'
    ? typeSpec.direction
    : (payload.direction === 'debit' || rawType === 'Withdrawal' ? 'debit' : 'credit');
  const amountPaisa = parsePaisa(payload.amount, { allowNegative: false, allowZero: false });
  const date = typeof payload.date === 'string' && DATE_RE.test(payload.date)
    ? payload.date : dhakaTodayIso();
  const entryType = rawType || (direction === 'debit' ? 'Manual Debit' : 'Manual Credit');
  const reference = cleanText(payload.reference ?? '', 120);
  const description = cleanText(payload.description ?? '', 250);
  const notes = cleanText(payload.notes ?? '', 250);
  if (typeof bankAccountId !== 'string' || !BANK_ID.test(bankAccountId) || amountPaisa === null ||
      reference === null || description === null || notes === null) {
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

  const results = await auth.db.batch([
    auth.db.prepare(`
      INSERT INTO owner_bank_book(entry_id, bank_account_id, entry_date, entry_type, debit_paisa, credit_paisa, reference_text, description_text, notes_text, actor_id, created_at_ms)
      SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
      WHERE ${AUTH} AND EXISTS(SELECT 1 FROM owner_bank_accounts WHERE account_id=? AND status='Active')
      RETURNING entry_id
    `).bind(entryId, bankAccountId, date, entryType, debitPaisa, creditPaisa, reference, description, notes, actorId, now, ...auth.bindings, bankAccountId),
    auth.db.prepare(`
      UPDATE owner_bank_accounts SET current_balance_paisa = current_balance_paisa + ?
      WHERE account_id=? AND status='Active' AND ${AUTH}
        AND EXISTS(SELECT 1 FROM owner_bank_book WHERE entry_id=?)
    `).bind(deltaPaisa, bankAccountId, ...auth.bindings, entryId),
    auth.db.prepare(`SELECT ${AUTH} AS allowed`).bind(...auth.bindings),
  ]);
  if (results.some(r => r?.success !== true)) throw new Error('Bank manual entry unavailable');
  if (results[results.length - 1]?.results?.[0]?.allowed !== 1) return { status: 'denied' };
  if (!results[0]?.results?.length) return { status: 'not-found' };
  return { status: 'created', entryId };
}

export async function reverseOwnerBankEntry(scope, { token, ownerSubject, entryId, reason = '', deleteLog = null } = {}) {
  if (typeof entryId !== 'string' || !ENTRY_ID.test(entryId)) return { status: 'invalid', message: 'Invalid bank entry ID.' };
  const cleanReason = cleanText(reason, 250);
  if (!cleanReason) return { status: 'invalid', message: 'Reversal reason is required.' };
  const auth = await authContext(scope, token);
  if (!auth) return { status: 'denied' };

  const orig = await auth.db.prepare(`
    SELECT entry_id, bank_account_id, entry_date, debit_paisa, credit_paisa, description_text, is_reversed, reversal_of
    FROM owner_bank_book WHERE entry_id=? LIMIT 1
  `).bind(entryId).first();
  if (!orig) {
    const [gate] = await auth.db.batch([auth.db.prepare(`SELECT ${AUTH} AS allowed`).bind(...auth.bindings)]);
    return gate?.results?.[0]?.allowed === 1 ? { status: 'not-found' } : { status: 'denied' };
  }
  if (orig.reversal_of || orig.is_reversed === 1) {
    const [gate] = await auth.db.batch([auth.db.prepare(`SELECT ${AUTH} AS allowed`).bind(...auth.bindings)]);
    if (gate?.results?.[0]?.allowed !== 1) return { status: 'denied' };
    return orig.reversal_of
      ? { status: 'conflict', message: 'Reversal entries cannot be reversed.' }
      : { status: 'conflict', message: 'Entry was already reversed.' };
  }

  const wantDeleteLog = Boolean(deleteLog && typeof deleteLog.deleteId === 'string' && deleteLog.deleteId);
  if (wantDeleteLog && !await hasTable(auth.db, 'owner_delete_log')) {
    throw new Error('owner_delete_log table required for atomic deletion');
  }

  const now = Date.now();
  const revId = nextOwnerRecordId('BKE-REV-', now);
  const today = dhakaTodayIso(now);
  const deltaPaisa = orig.debit_paisa - orig.credit_paisa;
  const actorId = 'google:' + String(ownerSubject || 'owner');

  const stmts = [
    auth.db.prepare(`
      UPDATE owner_bank_book SET is_reversed=1
      WHERE entry_id=? AND is_reversed=0 AND reversal_of='' AND ${AUTH}
      RETURNING entry_id
    `).bind(entryId, ...auth.bindings),
    auth.db.prepare(`
      INSERT INTO owner_bank_book(entry_id, bank_account_id, entry_date, entry_type, debit_paisa, credit_paisa, reference_text, description_text, notes_text, reversal_of, actor_id, created_at_ms)
      SELECT ?, ?, ?, 'Reversal', ?, ?, ?, ?, ?, ?, ?, ?
      WHERE ${AUTH}
        AND EXISTS(SELECT 1 FROM owner_bank_book WHERE entry_id=? AND is_reversed=1 AND reversal_of='')
        AND NOT EXISTS(SELECT 1 FROM owner_bank_book WHERE reversal_of=?)
    `).bind(revId, orig.bank_account_id, today, orig.credit_paisa, orig.debit_paisa, entryId, 'Reversal of ' + entryId, cleanReason, entryId, actorId, now, ...auth.bindings, entryId, entryId),
    auth.db.prepare(`
      UPDATE owner_bank_accounts SET current_balance_paisa = current_balance_paisa + ?
      WHERE account_id=? AND ${AUTH}
        AND EXISTS(SELECT 1 FROM owner_bank_book WHERE entry_id=?)
    `).bind(deltaPaisa, orig.bank_account_id, ...auth.bindings, revId),
  ];

  if (wantDeleteLog) {
    const amt = Math.max(Number(orig.debit_paisa || 0), Number(orig.credit_paisa || 0));
    stmts.push(
      auth.db.prepare(`
        INSERT INTO owner_delete_log(
          delete_id, module_key, record_id, record_date, amount_paisa, display_name,
          reason_text, snapshot_json, actor_id, created_at_ms
        )
        SELECT ?, 'bank', ?, ?, ?, ?, ?, ?, ?, ?
        WHERE ${AUTH} AND EXISTS(SELECT 1 FROM owner_bank_book WHERE entry_id=?)
      `).bind(
        deleteLog.deleteId, entryId, orig.entry_date || today, amt,
        orig.description_text || entryId, cleanReason,
        JSON.stringify({ reversalEntryId: revId }), actorId, now,
        ...auth.bindings, revId
      )
    );
  }
  stmts.push(auth.db.prepare(`SELECT ${AUTH} AS allowed`).bind(...auth.bindings));

  const results = await auth.db.batch(stmts);
  if (results.some(r => r?.success !== true)) throw new Error('Bank reversal unavailable');
  if (results[results.length - 1]?.results?.[0]?.allowed !== 1) return { status: 'denied' };
  if (!results[0]?.results?.length) return { status: 'conflict', message: 'Entry already reversed.' };
  return { status: 'reversed', reversalEntryId: revId };
}

export async function readOwnerCashReconciliationRows(db) {
  if (!await hasTable(db, 'owner_mvp_cash_sessions')) return { rows: [], summary: { totalSessions: 0 } };
  const res = await db.prepare(`
    SELECT sequence, status, opening_paisa, started_at_ms, closed_at_ms
    FROM owner_mvp_cash_sessions
    ORDER BY sequence DESC LIMIT 200
  `).all();
  if (res?.success !== true || !Array.isArray(res.results)) throw new Error('Cash reconciliation rows unavailable');
  const rows = res.results.map(r => ({
    sessionId: 'CS-' + String(r.sequence).padStart(6, '0'),
    status: r.status,
    date: dhakaTodayIso(r.started_at_ms),
    openingCash: r.opening_paisa / 100,
    startedAt: new Date(r.started_at_ms).toISOString(),
    closedAt: r.closed_at_ms ? new Date(r.closed_at_ms).toISOString() : '',
  }));
  return { rows, summary: { totalSessions: rows.length } };
}

export async function readOwnerCashReconciliationCandidates(db, { sessionId, phase } = {}) {
  if (typeof sessionId !== 'string' || !sessionId.trim() || !['Opening', 'Closing'].includes(phase)) {
    return { status: 'invalid', message: 'Valid sessionId and phase (Opening/Closing) are required.' };
  }
  let selectedEntryIds = [];
  if (await hasTable(db, 'owner_cash_reconciliation_explanations')) {
    const row = await db.prepare(`
      SELECT entry_ids_json FROM owner_cash_reconciliation_explanations
      WHERE session_id=? AND phase=? LIMIT 1
    `).bind(sessionId, phase).first();
    if (row?.entry_ids_json) selectedEntryIds = JSON.parse(row.entry_ids_json);
  }
  return {
    status: 'ok',
    data: { sessionId, phase, requiredAmount: 0, requiredDirection: '', selectedEntryIds, candidates: [] },
  };
}

export async function saveOwnerCashReconciliationExplanation(scope, { token, ownerSubject, sessionId, phase, entryIds } = {}) {
  if (typeof sessionId !== 'string' || !sessionId.trim() || !['Opening', 'Closing'].includes(phase) || !Array.isArray(entryIds)) {
    return { status: 'invalid', message: 'Valid sessionId, phase, and entryIds array are required.' };
  }
  const cleanIds = entryIds.map(id => String(id ?? '').trim()).filter(Boolean).slice(0, 100);
  const auth = await authContext(scope, token);
  if (!auth) return { status: 'denied' };
  const now = Date.now();
  const actorId = 'google:' + String(ownerSubject || 'owner');

  const [ins, gate] = await auth.db.batch([
    auth.db.prepare(`
      INSERT INTO owner_cash_reconciliation_explanations(session_id, phase, entry_ids_json, actor_id, updated_at_ms)
      SELECT ?, ?, ?, ?, ? WHERE ${AUTH}
      ON CONFLICT(session_id, phase) DO UPDATE
        SET entry_ids_json=excluded.entry_ids_json, actor_id=excluded.actor_id, updated_at_ms=excluded.updated_at_ms
        WHERE ${AUTH}
    `).bind(sessionId, phase, JSON.stringify(cleanIds), actorId, now, ...auth.bindings, ...auth.bindings),
    auth.db.prepare(`SELECT ${AUTH} AS allowed`).bind(...auth.bindings),
  ]);
  if (!ins?.success || !gate?.success) throw new Error('Cash reconciliation explanation unavailable');
  if (gate.results?.[0]?.allowed !== 1) return { status: 'denied' };
  return { status: 'saved', sessionId, phase };
}

export const CASH_BOOK_SOURCE_MODULES = Object.freeze(new Set([
  'Expense', 'Expense Update', 'Expense Delete',
  'Finance', 'Finance Edit', 'Finance Delete',
  'Customer Payment', 'Customer Advance Refund', 'Customer Payment Edit', 'Customer Payment Delete',
  'Supplier Payment Edit', 'Supplier Payment Delete',
  'Vendor Pay', 'Vendor Receipt', 'Vendor Edit', 'Vendor Delete',
  'Purchase Return', 'Sales Return Batch', 'Return Reversal', 'Manual Adjustment',
]));

const OP_ID_RE = /^[A-Za-z0-9_-]{8,64}$/;

function matchCashReplay(existing, { sourceModule, sourceId, debitPaisa, creditPaisa, entryDate }) {
  return existing.source_module === sourceModule &&
    existing.source_id === sourceId &&
    existing.debit_paisa === debitPaisa &&
    existing.credit_paisa === creditPaisa &&
    existing.entry_date === entryDate;
}

export async function postOwnerCashBookEntry(scope, {
  token, ownerSubject, operationId = null, sourceModule, sourceId,
  direction, amountPaisa, entryDate, description = '', notes = '',
} = {}) {
  if (typeof sourceModule !== 'string' || !CASH_BOOK_SOURCE_MODULES.has(sourceModule)) {
    return { status: 'invalid', message: 'Unsupported Cash Book source module.' };
  }
  const cleanSourceId = cleanText(sourceId, 64);
  const cleanDesc = cleanText(description ?? '', 250);
  const cleanNotes = cleanText(notes ?? '', 250);
  const date = typeof entryDate === 'string' && DATE_RE.test(entryDate)
    ? entryDate : dhakaTodayIso();
  const opId = operationId === null || operationId === undefined || operationId === ''
    ? null
    : (typeof operationId === 'string' && OP_ID_RE.test(operationId) ? operationId : undefined);
  if (!cleanSourceId || cleanDesc === null || cleanNotes === null || opId === undefined ||
      !['in', 'out'].includes(direction) ||
      !Number.isSafeInteger(amountPaisa) || amountPaisa <= 0 || amountPaisa > 1_000_000_000_000) {
    return { status: 'invalid', message: 'Invalid Cash Book entry.' };
  }

  const auth = await authContext(scope, token);
  if (!auth) return { status: 'denied' };
  const debitPaisa = direction === 'out' ? amountPaisa : 0;
  const creditPaisa = direction === 'in' ? amountPaisa : 0;

  const authCheck = await auth.db.prepare(`SELECT ${AUTH} AS allowed`).bind(...auth.bindings).first();
  if (authCheck?.allowed !== 1) return { status: 'denied' };

  const lookupReplay = async () => {
    if (!opId) return null;
    const row = await auth.db.prepare(`
      SELECT entry_id, cash_sequence, source_module, source_id, debit_paisa, credit_paisa, entry_date
      FROM owner_cash_book WHERE operation_id=? LIMIT 1
    `).bind(opId).first();
    if (!row) return null;
    return matchCashReplay(row, { sourceModule, sourceId: cleanSourceId, debitPaisa, creditPaisa, entryDate: date })
      ? { status: 'replayed', entryId: row.entry_id, cashSequence: row.cash_sequence }
      : { status: 'conflict', message: 'Cash Book operation already exists with different details.' };
  };

  const prior = await lookupReplay();
  if (prior) return prior;

  const now = Date.now();
  const entryId = nextOwnerRecordId('CSH-', now);
  const actorId = 'google:' + String(ownerSubject || 'owner');

  let ins, gate;
  try {
    [ins, gate] = await auth.db.batch([
      auth.db.prepare(`
        INSERT INTO owner_cash_book(
          entry_id, operation_id, cash_sequence, entry_date, source_module, source_id,
          debit_paisa, credit_paisa, description_text, notes_text, actor_id, created_at_ms
        )
        SELECT ?, ?, s.sequence, ?, ?, ?, ?, ?, ?, ?, ?, ?
        FROM owner_mvp_cash_sessions s
        WHERE s.status='Open' AND ${AUTH}
          AND (? IS NULL OR NOT EXISTS(SELECT 1 FROM owner_cash_book WHERE operation_id=?))
        ORDER BY s.sequence DESC LIMIT 1
        RETURNING entry_id, cash_sequence
      `).bind(
        entryId, opId, date, sourceModule, cleanSourceId,
        debitPaisa, creditPaisa, cleanDesc, cleanNotes, actorId, now,
        ...auth.bindings, opId, opId
      ),
      auth.db.prepare(`
        SELECT ${AUTH} AS allowed,
          (SELECT sequence FROM owner_mvp_cash_sessions WHERE status='Open' ORDER BY sequence DESC LIMIT 1) AS open_seq
      `).bind(...auth.bindings),
    ]);
  } catch (err) {
    const msg = String(err?.message || '');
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
  if (gate.results?.[0]?.allowed !== 1) return { status: 'denied' };
  if (ins.results?.length === 1) {
    return { status: 'created', entryId: ins.results[0].entry_id, cashSequence: ins.results[0].cash_sequence };
  }
  const raced = await lookupReplay();
  if (raced) return raced;
  if (!Number.isSafeInteger(gate.results?.[0]?.open_seq)) return { status: 'session-required' };
  return { status: 'conflict' };
}

export async function readOwnerUnifiedCashBook(db, { sessionSequence = null, limit = 200 } = {}) {
  if (!await hasTable(db, 'owner_cash_book')) {
    return { entries: [], inPaisa: 0, outPaisa: 0, netPaisa: 0 };
  }
  const safeLimit = Math.min(Math.max(1, Math.trunc(Number(limit) || 200)), 1000);
  const hasSessionFilter = Number.isSafeInteger(sessionSequence) && sessionSequence > 0;
  const res = hasSessionFilter
    ? await db.prepare(`
        SELECT entry_id, operation_id, cash_sequence, entry_date, source_module, source_id,
               debit_paisa, credit_paisa, description_text, notes_text, actor_id, created_at_ms
        FROM owner_cash_book WHERE cash_sequence=?
        ORDER BY sequence DESC LIMIT ?
      `).bind(sessionSequence, safeLimit).all()
    : await db.prepare(`
        SELECT entry_id, operation_id, cash_sequence, entry_date, source_module, source_id,
               debit_paisa, credit_paisa, description_text, notes_text, actor_id, created_at_ms
        FROM owner_cash_book
        ORDER BY sequence DESC LIMIT ?
      `).bind(safeLimit).all();
  if (res?.success !== true || !Array.isArray(res.results)) throw new Error('Unified Cash Book unavailable');
  let inPaisa = 0;
  let outPaisa = 0;
  const entries = res.results.map(r => {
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
