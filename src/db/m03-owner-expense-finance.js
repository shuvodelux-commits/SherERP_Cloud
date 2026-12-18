/**
 * M03/M08 Owner Expenses, Expense Settings & Finance Module D1 adapter.
 * Exact integer paisa accounting, SQL-time shop_identity + shop_owner_write_grant checks,
 * and strict non-netting gross balances across Lender, Borrower, and Owner roles.
 */
import { resolveOwnerOrStaffAuthContext } from './m03-owner-sql-auth.js';
import { nextOwnerRecordId } from './m03-owner-record-id.js';
import { dhakaTodayIso } from './m03-owner-dhaka-date.js';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MONEY_RE = /^(?:0|[1-9]\d{0,11})(?:\.\d{1,2})?$/;
const ID_RE = /^[A-Z]{2,5}-[A-Za-z0-9_-]{3,28}$/;
const BANK_ID = /^BNK-[A-Za-z0-9_-]{4,28}$/;
const FINANCE_ROLES = new Set(['Lender', 'Borrower', 'Owner']);

export const FINANCE_TRANSACTION_SPECS = Object.freeze({
  'Owner Investment': Object.freeze({ label: 'Owner Credit', account: 'owner', accountLabel: 'Owner', role: 'Owner', balanceEffect: 1, cashDirection: 'in', isOpening: false }),
  'Owner Withdrawal': Object.freeze({ label: 'Owner Debit', account: 'owner', accountLabel: 'Owner', role: 'Owner', balanceEffect: -1, cashDirection: 'out', isOpening: false }),
  'Loan Received': Object.freeze({ label: 'Lender Credit', account: 'loanPayable', accountLabel: 'Lender', role: 'Lender', balanceEffect: 1, cashDirection: 'in', isOpening: false }),
  'Loan Repayment': Object.freeze({ label: 'Lender Debit', account: 'loanPayable', accountLabel: 'Lender', role: 'Lender', balanceEffect: -1, cashDirection: 'out', isOpening: false }),
  'Borrower Loan': Object.freeze({ label: 'Borrower Debit', account: 'borrowerReceivable', accountLabel: 'Borrower', role: 'Borrower', balanceEffect: 1, cashDirection: 'out', isOpening: false }),
  'Borrower Repayment': Object.freeze({ label: 'Borrower Credit', account: 'borrowerReceivable', accountLabel: 'Borrower', role: 'Borrower', balanceEffect: -1, cashDirection: 'in', isOpening: false }),
  'Opening Owner Capital': Object.freeze({ label: 'Opening Owner Capital', account: 'owner', accountLabel: 'Owner', role: 'Owner', balanceEffect: 1, cashDirection: 'none', isOpening: true }),
  'Opening Loan': Object.freeze({ label: 'Opening Loan', account: 'loanPayable', accountLabel: 'Lender', role: 'Lender', balanceEffect: 1, cashDirection: 'none', isOpening: true }),
  'Opening Borrower Loan': Object.freeze({ label: 'Opening Borrower Loan', account: 'borrowerReceivable', accountLabel: 'Borrower', role: 'Borrower', balanceEffect: 1, cashDirection: 'none', isOpening: true }),
});

const FINANCE_TRANSACTION_TYPES = Object.freeze(
  Object.entries(FINANCE_TRANSACTION_SPECS).map(([key, spec]) => Object.freeze({
    key,
    label: spec.label,
    account: spec.account,
    balanceEffect: spec.balanceEffect,
    cashDirection: spec.cashDirection,
    role: spec.role,
    isOpening: spec.isOpening,
  }))
);
const PAYMENT_METHOD_OPTIONS = Object.freeze(['Cash', 'Bank', 'Mobile Banking']);

function escapeLike(str) {
  return '%' + str.toLowerCase().replace(/[\\%_]/g, ch => '\\' + ch) + '%';
}

function summarizeFinanceBuckets(aggRows) {
  const rolePaisa = { Lender: 0, Borrower: 0, Owner: 0 };
  const byPerson = new Map();
  for (const r of aggRows) {
    const spec = Object.hasOwn(FINANCE_TRANSACTION_SPECS, r.tx_type)
      ? FINANCE_TRANSACTION_SPECS[r.tx_type]
      : null;
    const effect = spec ? spec.balanceEffect : 1;
    const sumPaisa = Number(r.sum_paisa ?? r.amount_paisa ?? 0);
    const signedPaisa = effect * sumPaisa;
    if (Object.hasOwn(rolePaisa, r.role_type)) {
      rolePaisa[r.role_type] += signedPaisa;
    }
    let pb = byPerson.get(r.person_id);
    if (!pb) {
      pb = { Owner: 0, Lender: 0, Borrower: 0 };
      byPerson.set(r.person_id, pb);
    }
    if (Object.hasOwn(pb, r.role_type)) {
      pb[r.role_type] += signedPaisa;
    }
  }
  let ownerCapitalPaisa = 0;
  let ownerAdvancePaisa = 0;
  let outstandingLoanPaisa = 0;
  let lenderCreditPaisa = 0;
  let borrowerReceivablePaisa = 0;
  let borrowerCreditPaisa = 0;
  const personBalances = {};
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
  const summary = {
    ownerCapital: ownerCapitalPaisa / 100,
    ownerAdvance: ownerAdvancePaisa / 100,
    outstandingLoan: outstandingLoanPaisa / 100,
    lenderCredit: lenderCreditPaisa / 100,
    borrowerReceivable: borrowerReceivablePaisa / 100,
    borrowerCredit: borrowerCreditPaisa / 100,
  };
  return {
    roleTotals: { Lender: rolePaisa.Lender / 100, Borrower: rolePaisa.Borrower / 100, Owner: rolePaisa.Owner / 100 },
    summary,
    personBalances,
  };
}

function normalizePaymentMethod(raw) {
  return raw === 'Bank' || raw === 'Mobile Banking' ? 'Bank' : 'Cash';
}

async function readActiveBankAccounts(db) {
  if (!await hasTable(db, 'owner_bank_accounts')) return [];
  const res = await db.prepare(`
    SELECT account_id, account_name, bank_name, account_type, current_balance_paisa
    FROM owner_bank_accounts
    WHERE status='Active'
    ORDER BY sequence ASC LIMIT 500
  `).all();
  return (res?.results || []).map(a => ({
    id: a.account_id,
    name: a.account_name,
    bankName: a.bank_name || '',
    accountType: a.account_type || 'Bank',
    currentBalance: a.current_balance_paisa / 100,
  }));
}

function cleanText(value, max = 160) {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string' || value.length > max || /[\u0000-\u001f\u007f]/.test(value)) return null;
  return value.trim();
}

function parsePositivePaisa(value) {
  const s = String(value ?? '').trim();
  if (!MONEY_RE.test(s)) return null;
  const [w, f = ''] = s.split('.');
  const paisa = Number(w) * 100 + Number(f.padEnd(2, '0'));
  return Number.isSafeInteger(paisa) && paisa > 0 ? paisa : null;
}

async function hasTable(db, name) {
  const row = await db.prepare(
    `SELECT 1 AS ok FROM sqlite_master WHERE type='table' AND name=? LIMIT 1`
  ).bind(name).first();
  return row?.ok === 1;
}

/**
 * Honors explicit `Require Cash Session = false` in Shop `settings` while
 * preserving strict default-ON behavior when the setting has not been configured.
 */
async function isCashSessionRequired(db) {
  try {
    const row = await db.prepare(
      'SELECT value FROM settings WHERE key = ? LIMIT 1',
    ).bind('Require Cash Session').first();
    if (!row) return true;
    const raw = String(row.value ?? '').trim().toLowerCase();
    if (raw === 'false' || raw === '0' || raw === 'no') return false;
    return true;
  } catch {
    return true;
  }
}

async function authContext(scope, token) {
  return resolveOwnerOrStaffAuthContext(scope, token);
}

// --- Expense Categories & Payees ---

export async function readOwnerExpenseSettingsBootstrap(db) {
  const cats = (await hasTable(db, 'expense_categories'))
    ? ((await db.prepare(`SELECT category_id, category_name, description, status FROM expense_categories ORDER BY row_id ASC LIMIT 500`).all())?.results || [])
    : [];
  const payees = (await hasTable(db, 'owner_expense_payees'))
    ? ((await db.prepare(`SELECT payee_id, payee_name, phone, description, status FROM owner_expense_payees ORDER BY sequence ASC LIMIT 500`).all())?.results || [])
    : [];
  return {
    categories: cats.map(c => ({ id: c.category_id, name: c.category_name, description: c.description || '', status: c.status || 'Active' })),
    payees: payees.map(p => ({ id: p.payee_id, name: p.payee_name, phone: p.phone || '', description: p.description || '', status: p.status })),
  };
}

export async function readOwnerExpensePayees(db) {
  const { payees } = await readOwnerExpenseSettingsBootstrap(db);
  return payees;
}

export async function addOwnerExpenseCategory(scope, { token, payload } = {}) {
  const name = cleanText(payload?.name, 120);
  const description = cleanText(payload?.description ?? '', 250);
  if (!name || description === null) return { status: 'invalid', message: 'Expense category name is required.' };
  const auth = await authContext(scope, token);
  if (!auth) return { status: 'denied' };
  const id = nextOwnerRecordId('EXCAT-');
  const now = new Date().toISOString();
  const [ins, gate] = await auth.db.batch([
    auth.db.prepare(`
      INSERT INTO expense_categories(category_id, category_name, description, status, created_at)
      SELECT ?, ?, ?, 'Active', ? WHERE ${auth.sql}
      RETURNING category_id
    `).bind(id, name, description, now, ...auth.bindings),
    auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings),
  ]);
  if (!ins?.success || !gate?.success) throw new Error('Expense category create unavailable');
  if (gate.results?.[0]?.allowed !== 1) return { status: 'denied' };
  return { status: 'created', id, name };
}

export async function updateOwnerExpenseCategory(scope, { token, categoryId, payload } = {}) {
  if (typeof categoryId !== 'string' || !ID_RE.test(categoryId)) return { status: 'invalid', message: 'Invalid category ID.' };
  const name = cleanText(payload?.name, 120);
  const description = cleanText(payload?.description ?? '', 250);
  if (!name || description === null) return { status: 'invalid', message: 'Category name is required.' };
  const auth = await authContext(scope, token);
  if (!auth) return { status: 'denied' };
  const [upd, gate] = await auth.db.batch([
    auth.db.prepare(`UPDATE expense_categories SET category_name=?, description=? WHERE category_id=? AND ${auth.sql} RETURNING category_id`)
      .bind(name, description, categoryId, ...auth.bindings),
    auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings),
  ]);
  if (!upd?.success || !gate?.success) throw new Error('Expense category update unavailable');
  if (gate.results?.[0]?.allowed !== 1) return { status: 'denied' };
  if (!upd.results?.length) return { status: 'not-found' };
  return { status: 'updated', id: categoryId };
}

export async function setOwnerExpenseCategoryStatus(scope, { token, categoryId, status } = {}) {
  if (typeof categoryId !== 'string' || !ID_RE.test(categoryId) || !['Active', 'Inactive'].includes(status)) {
    return { status: 'invalid', message: 'Invalid category ID or status.' };
  }
  const auth = await authContext(scope, token);
  if (!auth) return { status: 'denied' };
  const [upd, gate] = await auth.db.batch([
    auth.db.prepare(`UPDATE expense_categories SET status=? WHERE category_id=? AND ${auth.sql} RETURNING category_id`)
      .bind(status, categoryId, ...auth.bindings),
    auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings),
  ]);
  if (!upd?.success || !gate?.success) throw new Error('Expense category status unavailable');
  if (gate.results?.[0]?.allowed !== 1) return { status: 'denied' };
  if (!upd.results?.length) return { status: 'not-found' };
  return { status: 'updated', id: categoryId, itemStatus: status };
}

export async function addOwnerExpensePayee(scope, { token, payload } = {}) {
  const name = cleanText(payload?.name, 120);
  const phone = cleanText(payload?.phone ?? '', 40);
  const description = cleanText(payload?.description ?? '', 250);
  if (!name || phone === null || description === null) return { status: 'invalid', message: 'Payee name is required.' };
  const auth = await authContext(scope, token);
  if (!auth) return { status: 'denied' };
  const now = Date.now();
  const id = nextOwnerRecordId('EXPAY-', now);
  const [ins, gate] = await auth.db.batch([
    auth.db.prepare(`
      INSERT INTO owner_expense_payees(payee_id, payee_name, phone, description, status, created_at_ms)
      SELECT ?, ?, ?, ?, 'Active', ? WHERE ${auth.sql}
      RETURNING payee_id
    `).bind(id, name, phone, description, now, ...auth.bindings),
    auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings),
  ]);
  if (!ins?.success || !gate?.success) throw new Error('Expense payee create unavailable');
  if (gate.results?.[0]?.allowed !== 1) return { status: 'denied' };
  return { status: 'created', id, name };
}

export async function updateOwnerExpensePayee(scope, { token, payeeId, payload } = {}) {
  if (typeof payeeId !== 'string' || !ID_RE.test(payeeId)) return { status: 'invalid', message: 'Invalid payee ID.' };
  const name = cleanText(payload?.name, 120);
  const phone = cleanText(payload?.phone ?? '', 40);
  const description = cleanText(payload?.description ?? '', 250);
  if (!name || phone === null || description === null) return { status: 'invalid', message: 'Payee name is required.' };
  const auth = await authContext(scope, token);
  if (!auth) return { status: 'denied' };
  const [upd, gate] = await auth.db.batch([
    auth.db.prepare(`UPDATE owner_expense_payees SET payee_name=?, phone=?, description=? WHERE payee_id=? AND ${auth.sql} RETURNING payee_id`)
      .bind(name, phone, description, payeeId, ...auth.bindings),
    auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings),
  ]);
  if (!upd?.success || !gate?.success) throw new Error('Expense payee update unavailable');
  if (gate.results?.[0]?.allowed !== 1) return { status: 'denied' };
  if (!upd.results?.length) return { status: 'not-found' };
  return { status: 'updated', id: payeeId };
}

export async function setOwnerExpensePayeeStatus(scope, { token, payeeId, status } = {}) {
  if (typeof payeeId !== 'string' || !ID_RE.test(payeeId) || !['Active', 'Inactive'].includes(status)) {
    return { status: 'invalid', message: 'Invalid payee ID or status.' };
  }
  const auth = await authContext(scope, token);
  if (!auth) return { status: 'denied' };
  const [upd, gate] = await auth.db.batch([
    auth.db.prepare(`UPDATE owner_expense_payees SET status=? WHERE payee_id=? AND ${auth.sql} RETURNING payee_id`)
      .bind(status, payeeId, ...auth.bindings),
    auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings),
  ]);
  if (!upd?.success || !gate?.success) throw new Error('Expense payee status unavailable');
  if (gate.results?.[0]?.allowed !== 1) return { status: 'denied' };
  if (!upd.results?.length) return { status: 'not-found' };
  return { status: 'updated', id: payeeId, itemStatus: status };
}

// --- Expenses ---

export async function readOwnerExpenseBootstrap(db) {
  const [{ categories, payees }, bankAccounts] = await Promise.all([
    readOwnerExpenseSettingsBootstrap(db),
    readActiveBankAccounts(db),
  ]);
  return {
    categories: categories.filter(c => c.status === 'Active'),
    payees: payees.filter(p => p.status === 'Active'),
    bankAccounts,
    currencySymbol: '৳',
  };
}

export async function addOwnerExpense(scope, { token, ownerSubject, payload } = {}) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return { status: 'invalid', message: 'Invalid expense payload.' };
  const date = typeof payload.date === 'string' && DATE_RE.test(payload.date) ? payload.date : dhakaTodayIso();
  const categoryId = cleanText(payload.categoryId ?? '', 40);
  const categoryName = cleanText(payload.categoryName ?? payload.category, 120);
  const payeeId = cleanText(payload.payeeId ?? '', 40);
  const payeeName = cleanText(payload.payeeName ?? payload.payee ?? '', 120);
  const amountPaisa = parsePositivePaisa(payload.amount);
  const paymentMethod = normalizePaymentMethod(payload.paymentMethod);
  const bankAccountId = paymentMethod === 'Bank' ? cleanText(payload.bankAccountId ?? '', 40) : '';
  const reference = cleanText(payload.reference ?? '', 120);
  const notes = cleanText(payload.notes ?? '', 250);
  if (!categoryName || amountPaisa === null || categoryId === null || payeeId === null || payeeName === null ||
      bankAccountId === null || reference === null || notes === null) {
    return { status: 'invalid', message: 'Valid expense category and positive amount are required.' };
  }
  if (paymentMethod === 'Bank' && !BANK_ID.test(bankAccountId)) {
    return { status: 'invalid', message: 'Valid active bank account is required for Bank expense.' };
  }
  const auth = await authContext(scope, token);
  if (!auth) return { status: 'denied' };
  const now = Date.now();
  const expenseId = nextOwnerRecordId('EXP-', now);
  const actorId = 'google:' + String(ownerSubject || 'owner');
  const desc = categoryName + (payeeName ? ' - ' + payeeName : '');
  const requireCashSession = paymentMethod === 'Cash' ? await isCashSessionRequired(auth.db) : false;

  const stmts = [];
  if (paymentMethod === 'Cash') {
    const hasCashBook = await hasTable(auth.db, 'owner_cash_book');
    const sessionCond = requireCashSession
      ? `AND EXISTS(SELECT 1 FROM owner_mvp_cash_sessions WHERE status='Open')`
      : '';
    stmts.push(
      auth.db.prepare(`
        INSERT INTO owner_expenses(
          expense_id, expense_date, category_id, category_name, payee_id, payee_name,
          amount_paisa, payment_method, bank_account_id, reference_text, notes_text,
          status, actor_id, created_at_ms, updated_at_ms
        )
        SELECT ?, ?, ?, ?, ?, ?, ?, 'Cash', '', ?, ?, 'Active', ?, ?, ?
        WHERE ${auth.sql}
          ${sessionCond}
        RETURNING expense_id
      `).bind(expenseId, date, categoryId, categoryName, payeeId, payeeName, amountPaisa, reference, notes, actorId, now, now, ...auth.bindings)
    );
    if (hasCashBook) {
      const cashEntryId = nextOwnerRecordId('CSH-', now);
      stmts.push(
        auth.db.prepare(`
          INSERT INTO owner_cash_book(
            entry_id, operation_id, cash_sequence, entry_date, source_module, source_id,
            debit_paisa, credit_paisa, description_text, notes_text, actor_id, created_at_ms
          )
          SELECT ?, NULL, s.sequence, ?, 'Expense', ?, ?, 0, ?, ?, ?, ?
          FROM owner_mvp_cash_sessions s
          WHERE s.status='Open' AND ${auth.sql}
            AND EXISTS(SELECT 1 FROM owner_expenses WHERE expense_id=?)
          ORDER BY s.sequence DESC LIMIT 1
        `).bind(cashEntryId, date, expenseId, amountPaisa, desc, notes, actorId, now, ...auth.bindings, expenseId)
      );
    }
  } else {
    const bankEntryId = nextOwnerRecordId('BKE-', now);
    stmts.push(
      auth.db.prepare(`
        INSERT INTO owner_expenses(
          expense_id, expense_date, category_id, category_name, payee_id, payee_name,
          amount_paisa, payment_method, bank_account_id, reference_text, notes_text,
          status, actor_id, created_at_ms, updated_at_ms
        )
        SELECT ?, ?, ?, ?, ?, ?, ?, 'Bank', ?, ?, ?, 'Active', ?, ?, ?
        WHERE ${auth.sql}
          AND EXISTS(SELECT 1 FROM owner_bank_accounts WHERE account_id=? AND status='Active')
        RETURNING expense_id
      `).bind(expenseId, date, categoryId, categoryName, payeeId, payeeName, amountPaisa, bankAccountId, reference, notes, actorId, now, now, ...auth.bindings, bankAccountId),
      auth.db.prepare(`
        INSERT INTO owner_bank_book(
          entry_id, bank_account_id, entry_date, entry_type, debit_paisa, credit_paisa,
          reference_text, description_text, notes_text, actor_id, created_at_ms
        )
        SELECT ?, ?, ?, 'Expense', ?, 0, ?, ?, ?, ?, ?
        WHERE ${auth.sql} AND EXISTS(SELECT 1 FROM owner_expenses WHERE expense_id=?)
      `).bind(bankEntryId, bankAccountId, date, amountPaisa, expenseId, desc, notes, actorId, now, ...auth.bindings, expenseId),
      auth.db.prepare(`
        UPDATE owner_bank_accounts
        SET current_balance_paisa = current_balance_paisa - ?
        WHERE account_id=? AND status='Active' AND ${auth.sql}
          AND EXISTS(SELECT 1 FROM owner_bank_book WHERE entry_id=?)
      `).bind(amountPaisa, bankAccountId, ...auth.bindings, bankEntryId)
    );
  }
  stmts.push(auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings));

  let results;
  try {
    results = await auth.db.batch(stmts);
  } catch (err) {
    const msg = String(err?.message || '');
    if (/OWNER_CASH_INSUFFICIENT_DRAWER/.test(msg)) {
      return { status: 'insufficient-drawer', message: 'Insufficient cash in active Cash Session drawer.' };
    }
    if (/OWNER_CASH_SESSION_REQUIRED/.test(msg)) {
      return { status: 'session-required', message: 'Start Day before recording a Cash expense.' };
    }
    throw err;
  }
  if (results.some(r => r?.success !== true)) throw new Error('Expense save unavailable');
  if (results[results.length - 1]?.results?.[0]?.allowed !== 1) return { status: 'denied' };
  if (!results[0]?.results?.length) {
    return paymentMethod === 'Cash'
      ? { status: 'session-required', message: 'Start Day before recording a Cash expense.' }
      : { status: 'conflict', message: 'Selected bank account is inactive or missing.' };
  }
  return { status: 'created', expenseId };
}

export async function readOwnerExpenseLedger(db, filters = {}) {
  const settings = await readOwnerExpenseSettingsBootstrap(db);
  if (!await hasTable(db, 'owner_expenses')) {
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
  const from = typeof filters?.dateFrom === 'string' && DATE_RE.test(filters.dateFrom) ? filters.dateFrom : null;
  const to = typeof filters?.dateTo === 'string' && DATE_RE.test(filters.dateTo) ? filters.dateTo : null;
  const categoryId = typeof filters?.categoryId === 'string' && filters.categoryId.trim() ? filters.categoryId.trim().slice(0, 40) : null;
  const payeeId = typeof filters?.payeeId === 'string' && filters.payeeId.trim() ? filters.payeeId.trim().slice(0, 40) : null;
  const rawMethod = typeof filters?.paymentMethod === 'string' && filters.paymentMethod.trim() ? filters.paymentMethod.trim() : null;
  const paymentMethod = rawMethod === 'Cash' ? 'Cash' : (rawMethod === 'Bank' || rawMethod === 'Mobile Banking' ? 'Bank' : null);
  const statusFilter = filters?.status === 'Cancelled' ? 'Cancelled' : (filters?.status === 'All' ? null : 'Active');
  const rawQuery = typeof filters?.query === 'string'
    ? filters.query.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 80) : '';
  const queryLike = rawQuery ? escapeLike(rawQuery) : null;

  const whereParts = [];
  const binds = [];
  if (statusFilter) { whereParts.push('status = ?'); binds.push(statusFilter); }
  if (from) { whereParts.push('expense_date >= ?'); binds.push(from); }
  if (to) { whereParts.push('expense_date <= ?'); binds.push(to); }
  if (categoryId) { whereParts.push('category_id = ?'); binds.push(categoryId); }
  if (payeeId) { whereParts.push('payee_id = ?'); binds.push(payeeId); }
  if (paymentMethod) { whereParts.push('payment_method = ?'); binds.push(paymentMethod); }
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
    binds.length ? db.prepare(listSql).bind(...binds).all() : db.prepare(listSql).all(),
    binds.length ? db.prepare(filteredSumSql).bind(...binds).first() : db.prepare(filteredSumSql).first(),
    db.prepare(`
      SELECT COALESCE(SUM(amount_paisa), 0) AS total_paisa
      FROM owner_expenses
      WHERE status = 'Active'
    `).first(),
  ]);
  if (res?.success !== true || !Array.isArray(res.results)) throw new Error('Expense ledger unavailable');

  const rawRows = res.results;
  const hasMore = rawRows.length > 1000;
  const windowedDesc = rawRows.slice(0, 1000);
  const chronological = windowedDesc.slice().reverse();

  let runningPaisa = 0;
  if (chronological.length > 0 && Number.isSafeInteger(chronological[0].sequence)) {
    const oldest = chronological[0];
    const preWhere = [`status = 'Active'`, `(expense_date < ? OR (expense_date = ? AND sequence < ?))`];
    const preBinds = [oldest.expense_date, oldest.expense_date, oldest.sequence];
    if (payeeId) {
      preWhere.push('payee_id = ?');
      preBinds.push(payeeId);
    }
    const pre = await db.prepare(`
      SELECT COALESCE(SUM(amount_paisa), 0) AS pre_paisa
      FROM owner_expenses
      WHERE ${preWhere.join(' AND ')}
    `).bind(...preBinds).first();
    if (Number.isSafeInteger(pre?.pre_paisa)) runningPaisa = pre.pre_paisa;
  }

  const shapedChrono = chronological.map(r => {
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

  const fallbackWindowPaisa = windowedDesc.reduce((sum, r) => sum + (r.status === 'Cancelled' ? 0 : r.amount_paisa), 0);
  const filteredPaisa = Number.isSafeInteger(filteredSumRow?.total_paisa) ? filteredSumRow.total_paisa : fallbackWindowPaisa;
  const totalExpensePaisa = Number.isSafeInteger(allSumRow?.total_paisa) ? allSumRow.total_paisa : filteredPaisa;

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

export async function readOwnerExpenseDetail(db, expenseId) {
  if (typeof expenseId !== 'string' || !ID_RE.test(expenseId)) throw new TypeError('Invalid expense ID');
  if (!await hasTable(db, 'owner_expenses')) return null;
  const r = await db.prepare(`
    SELECT expense_id, expense_date, category_id, category_name, payee_id, payee_name,
           amount_paisa, payment_method, bank_account_id, reference_text, notes_text, status
    FROM owner_expenses WHERE expense_id=? LIMIT 1
  `).bind(expenseId).first();
  if (!r) return null;
  return {
    expenseId: r.expense_id, date: r.expense_date, categoryId: r.category_id, categoryName: r.category_name,
    payeeId: r.payee_id, payeeName: r.payee_name, amount: r.amount_paisa / 100,
    paymentMethod: r.payment_method, bankAccountId: r.bank_account_id,
    reference: r.reference_text, notes: r.notes_text, status: r.status,
  };
}

export async function updateOwnerExpense(scope, { token, ownerSubject, expenseId, payload } = {}) {
  if (typeof expenseId !== 'string' || !ID_RE.test(expenseId)) return { status: 'invalid', message: 'Invalid expense ID.' };
  const categoryName = cleanText(payload?.categoryName ?? payload?.category, 120);
  const amountPaisa = parsePositivePaisa(payload?.amount);
  const notes = cleanText(payload?.notes ?? '', 250);
  const reference = cleanText(payload?.reference ?? '', 120);
  if (!categoryName || amountPaisa === null || notes === null || reference === null) {
    return { status: 'invalid', message: 'Valid category and positive amount are required.' };
  }
  const auth = await authContext(scope, token);
  if (!auth) return { status: 'denied' };

  const existing = await auth.db.prepare(`
    SELECT expense_id, expense_date, category_name, amount_paisa, payment_method, bank_account_id, status, updated_at_ms
    FROM owner_expenses WHERE expense_id=? LIMIT 1
  `).bind(expenseId).first();
  if (!existing || existing.status !== 'Active') {
    const allowedRow = await auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings).first();
    if (allowedRow?.allowed !== 1) return { status: 'denied' };
    return { status: 'not-found' };
  }

  const oldAmount = Number(existing.amount_paisa);
  const oldMethod = existing.payment_method === 'Bank' ? 'Bank' : 'Cash';
  const oldBankId = oldMethod === 'Bank' ? String(existing.bank_account_id || '') : '';
  const newMethod = payload?.paymentMethod !== undefined
    ? normalizePaymentMethod(payload.paymentMethod)
    : oldMethod;
  const rawNewBank = payload?.bankAccountId !== undefined ? cleanText(payload.bankAccountId ?? '', 40) : oldBankId;
  const newBankId = newMethod === 'Bank' ? rawNewBank : '';
  if (newBankId === null || (newMethod === 'Bank' && !BANK_ID.test(newBankId))) {
    return { status: 'invalid', message: 'Valid active bank account is required for Bank expense.' };
  }

  const now = Math.max(Date.now(), Number(existing.updated_at_ms || 0) + 1);
  const actorId = 'google:' + String(ownerSubject || 'owner');
  const today = dhakaTodayIso(now);
  const hasCashBook = await hasTable(auth.db, 'owner_cash_book');

  const sameMethod = oldMethod === newMethod && oldBankId === newBankId;
  const amountDelta = amountPaisa - oldAmount;
  const movesCash = (sameMethod && newMethod === 'Cash' && amountDelta !== 0) ||
    (!sameMethod && (oldMethod === 'Cash' || newMethod === 'Cash'));
  const needsNewBankCheck = newMethod === 'Bank' && (!sameMethod || amountDelta !== 0);
  const requireCashSession = movesCash ? await isCashSessionRequired(auth.db) : false;

  const extraWhere = [];
  const extraBinds = [];
  if (movesCash && requireCashSession) {
    extraWhere.push(`AND EXISTS(SELECT 1 FROM owner_mvp_cash_sessions WHERE status='Open')`);
  }
  if (needsNewBankCheck) {
    extraWhere.push(`AND EXISTS(SELECT 1 FROM owner_bank_accounts WHERE account_id=? AND status='Active')`);
    extraBinds.push(newBankId);
  }

  const stmts = [
    auth.db.prepare(`
      UPDATE owner_expenses
      SET category_name=?, amount_paisa=?, payment_method=?, bank_account_id=?,
          reference_text=?, notes_text=?, updated_at_ms=?
      WHERE expense_id=? AND status='Active' AND amount_paisa=? AND payment_method=? AND bank_account_id=?
        ${extraWhere.join(' ')} AND ${auth.sql}
      RETURNING expense_id
    `).bind(
      categoryName, amountPaisa, newMethod, newBankId, reference, notes, now,
      expenseId, oldAmount, oldMethod, oldBankId, ...extraBinds, ...auth.bindings
    ),
  ];

  const expUpdatedGuard = `EXISTS(SELECT 1 FROM owner_expenses WHERE expense_id=? AND updated_at_ms=?)`;
  const pushCashDelta = (debitPaisa, creditPaisa, desc) => {
    if (!hasCashBook) return;
    const cshId = nextOwnerRecordId('CSH-', now);
    stmts.push(
      auth.db.prepare(`
        INSERT INTO owner_cash_book(
          entry_id, operation_id, cash_sequence, entry_date, source_module, source_id,
          debit_paisa, credit_paisa, description_text, notes_text, actor_id, created_at_ms
        )
        SELECT ?, NULL, s.sequence, ?, 'Expense Update', ?, ?, ?, ?, ?, ?, ?
        FROM owner_mvp_cash_sessions s
        WHERE s.status='Open' AND ${auth.sql} AND ${expUpdatedGuard}
        ORDER BY s.sequence DESC LIMIT 1
      `).bind(cshId, today, expenseId, debitPaisa, creditPaisa, desc, notes, actorId, now, ...auth.bindings, expenseId, now)
    );
  };
  const pushBankDelta = (bankId, debitPaisa, creditPaisa, desc) => {
    const bkeId = nextOwnerRecordId('BKE-', now);
    const balDelta = creditPaisa - debitPaisa;
    stmts.push(
      auth.db.prepare(`
        INSERT INTO owner_bank_book(
          entry_id, bank_account_id, entry_date, entry_type, debit_paisa, credit_paisa,
          reference_text, description_text, notes_text, actor_id, created_at_ms
        )
        SELECT ?, ?, ?, 'Expense Update', ?, ?, ?, ?, ?, ?, ?
        WHERE ${auth.sql} AND ${expUpdatedGuard}
      `).bind(bkeId, bankId, today, debitPaisa, creditPaisa, expenseId, desc, notes, actorId, now, ...auth.bindings, expenseId, now),
      auth.db.prepare(`
        UPDATE owner_bank_accounts
        SET current_balance_paisa = current_balance_paisa + ?
        WHERE account_id=? AND ${auth.sql}
          AND EXISTS(SELECT 1 FROM owner_bank_book WHERE entry_id=?)
      `).bind(balDelta, bankId, ...auth.bindings, bkeId)
    );
  };

  if (sameMethod) {
    if (amountDelta > 0) {
      if (newMethod === 'Cash') pushCashDelta(amountDelta, 0, 'Additional cash for expense update ' + expenseId);
      else pushBankDelta(newBankId, amountDelta, 0, 'Additional funds for expense update ' + expenseId);
    } else if (amountDelta < 0) {
      const refund = -amountDelta;
      if (newMethod === 'Cash') pushCashDelta(0, refund, 'Cash reversed from expense update ' + expenseId);
      else pushBankDelta(newBankId, 0, refund, 'Funds reversed from expense update ' + expenseId);
    }
  } else {
    if (oldMethod === 'Cash') pushCashDelta(0, oldAmount, 'Cash reversed from expense update ' + expenseId);
    else pushBankDelta(oldBankId, 0, oldAmount, 'Funds reversed from expense update ' + expenseId);

    if (newMethod === 'Cash') pushCashDelta(amountPaisa, 0, 'Additional cash for expense update ' + expenseId);
    else pushBankDelta(newBankId, amountPaisa, 0, 'Additional funds for expense update ' + expenseId);
  }

  stmts.push(auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings));

  let results;
  try {
    results = await auth.db.batch(stmts);
  } catch (err) {
    const msg = String(err?.message || '');
    if (/OWNER_CASH_INSUFFICIENT_DRAWER/.test(msg)) {
      return { status: 'insufficient-drawer', message: 'Insufficient cash in active Cash Session drawer for expense increase.' };
    }
    if (/OWNER_CASH_SESSION_REQUIRED/.test(msg)) {
      return { status: 'session-required', message: 'Start Day before updating a Cash expense.' };
    }
    throw err;
  }
  if (results.some(r => r?.success !== true)) throw new Error('Expense update unavailable');
  if (results[results.length - 1]?.results?.[0]?.allowed !== 1) return { status: 'denied' };
  if (!results[0]?.results?.length) {
    if (movesCash && requireCashSession) {
      const openSess = await auth.db.prepare(`SELECT 1 AS ok FROM owner_mvp_cash_sessions WHERE status='Open' LIMIT 1`).first();
      if (openSess?.ok !== 1) return { status: 'session-required', message: 'Start Day before updating a Cash expense.' };
    }
    return { status: 'conflict', message: 'Expense changed concurrently or target bank account is inactive.' };
  }
  return { status: 'updated', expenseId };
}

// --- Finance Module (Lender / Borrower / Owner — strictly gross per role) ---

export async function readOwnerFinanceBootstrap(db) {
  const [personsRaw, bankAccounts, hasTx] = await Promise.all([
    (async () => (await hasTable(db, 'owner_finance_persons'))
      ? ((await db.prepare(`SELECT person_id, person_name, roles_json, phone, description, status FROM owner_finance_persons ORDER BY sequence ASC LIMIT 500`).all())?.results || [])
      : [])(),
    readActiveBankAccounts(db),
    hasTable(db, 'owner_finance_transactions'),
  ]);
  const personsAll = personsRaw.map(p => ({
    id: p.person_id,
    name: p.person_name,
    roles: JSON.parse(p.roles_json),
    phone: p.phone || '',
    description: p.description || '',
    status: p.status,
  }));
  const persons = personsAll.filter(p => p.status !== 'Inactive');

  let aggRows = [];
  if (hasTx) {
    const aggRes = await db.prepare(`
      SELECT person_id, role_type, tx_type, COALESCE(SUM(amount_paisa), 0) AS sum_paisa
      FROM owner_finance_transactions
      WHERE status='Active'
      GROUP BY person_id, role_type, tx_type
    `).all();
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
    transactionTypes: FINANCE_TRANSACTION_TYPES.map(t => ({ ...t })),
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

export async function addOwnerFinancePerson(scope, { token, payload } = {}) {
  const name = cleanText(payload?.name, 120);
  const roles = Array.isArray(payload?.roles) ? [...new Set(payload.roles)].filter(r => FINANCE_ROLES.has(r)) : [];
  const phone = cleanText(payload?.phone ?? '', 40);
  const description = cleanText(payload?.description ?? '', 250);
  if (!name || roles.length === 0 || phone === null || description === null) {
    return { status: 'invalid', message: 'Name and at least one valid Finance role (Lender, Borrower, Owner) are required.' };
  }
  const auth = await authContext(scope, token);
  if (!auth) return { status: 'denied' };
  const now = Date.now();
  const id = nextOwnerRecordId('FINP-', now);
  const [ins, gate] = await auth.db.batch([
    auth.db.prepare(`
      INSERT INTO owner_finance_persons(person_id, person_name, roles_json, phone, description, status, created_at_ms)
      SELECT ?, ?, ?, ?, ?, 'Active', ? WHERE ${auth.sql}
      RETURNING person_id
    `).bind(id, name, JSON.stringify(roles), phone, description, now, ...auth.bindings),
    auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings),
  ]);
  if (!ins?.success || !gate?.success) throw new Error('Finance person create unavailable');
  if (gate.results?.[0]?.allowed !== 1) return { status: 'denied' };
  return { status: 'created', id, name, roles };
}

export async function updateOwnerFinancePerson(scope, { token, personId, payload } = {}) {
  if (typeof personId !== 'string' || !ID_RE.test(personId)) return { status: 'invalid', message: 'Invalid person ID.' };
  const name = cleanText(payload?.name, 120);
  const roles = Array.isArray(payload?.roles) ? [...new Set(payload.roles)].filter(r => FINANCE_ROLES.has(r)) : [];
  const phone = cleanText(payload?.phone ?? '', 40);
  const description = cleanText(payload?.description ?? '', 250);
  if (!name || roles.length === 0 || phone === null || description === null) {
    return { status: 'invalid', message: 'Valid person details and roles are required.' };
  }
  const auth = await authContext(scope, token);
  if (!auth) return { status: 'denied' };
  const [upd, gate] = await auth.db.batch([
    auth.db.prepare(`UPDATE owner_finance_persons SET person_name=?, roles_json=?, phone=?, description=? WHERE person_id=? AND ${auth.sql} RETURNING person_id`)
      .bind(name, JSON.stringify(roles), phone, description, personId, ...auth.bindings),
    auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings),
  ]);
  if (!upd?.success || !gate?.success) throw new Error('Finance person update unavailable');
  if (gate.results?.[0]?.allowed !== 1) return { status: 'denied' };
  if (!upd.results?.length) return { status: 'not-found' };
  return { status: 'updated', id: personId };
}

export async function setOwnerFinancePersonStatus(scope, { token, personId, status } = {}) {
  if (typeof personId !== 'string' || !ID_RE.test(personId) || !['Active', 'Inactive'].includes(status)) {
    return { status: 'invalid', message: 'Invalid person ID or status.' };
  }
  const auth = await authContext(scope, token);
  if (!auth) return { status: 'denied' };
  const [upd, gate] = await auth.db.batch([
    auth.db.prepare(`UPDATE owner_finance_persons SET status=? WHERE person_id=? AND ${auth.sql} RETURNING person_id`)
      .bind(status, personId, ...auth.bindings),
    auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings),
  ]);
  if (!upd?.success || !gate?.success) throw new Error('Finance person status unavailable');
  if (gate.results?.[0]?.allowed !== 1) return { status: 'denied' };
  if (!upd.results?.length) return { status: 'not-found' };
  return { status: 'updated', id: personId, itemStatus: status };
}

export async function addOwnerFinanceTransaction(scope, { token, ownerSubject, payload } = {}) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return { status: 'invalid', message: 'Invalid finance transaction payload.' };
  const personId = payload.personId;
  const roleType = payload.roleType;
  const txType = cleanText(payload.type ?? payload.txType, 80);
  const spec = txType && Object.hasOwn(FINANCE_TRANSACTION_SPECS, txType)
    ? FINANCE_TRANSACTION_SPECS[txType]
    : null;
  const amountPaisa = parsePositivePaisa(payload.amount);
  const date = typeof payload.date === 'string' && DATE_RE.test(payload.date) ? payload.date : dhakaTodayIso();
  const paymentMethod = spec?.isOpening ? 'Cash' : normalizePaymentMethod(payload.paymentMethod);
  const bankAccountId = (!spec?.isOpening && paymentMethod === 'Bank') ? cleanText(payload.bankAccountId ?? '', 40) : '';
  const reference = cleanText(payload.reference ?? '', 120);
  const notes = cleanText(payload.notes ?? '', 250);
  if (typeof personId !== 'string' || !ID_RE.test(personId) || !FINANCE_ROLES.has(roleType) ||
      !spec || spec.role !== roleType || amountPaisa === null || bankAccountId === null ||
      reference === null || notes === null) {
    return { status: 'invalid', message: 'Valid personId, matching roleType, canonical transaction type, and positive amount are required.' };
  }
  if (!spec.isOpening && paymentMethod === 'Bank' && !BANK_ID.test(bankAccountId)) {
    return { status: 'invalid', message: 'Valid active bank account is required for Bank finance transaction.' };
  }
  const auth = await authContext(scope, token);
  if (!auth) return { status: 'denied' };
  const now = Date.now();
  const financeId = nextOwnerRecordId('FIN-', now);
  const actorId = 'google:' + String(ownerSubject || 'owner');
  const requireCashSession = (!spec.isOpening && paymentMethod === 'Cash')
    ? await isCashSessionRequired(auth.db)
    : false;

  const personRoleGuard = `EXISTS(SELECT 1 FROM owner_finance_persons p
    WHERE p.person_id=? AND p.status='Active'
      AND EXISTS(SELECT 1 FROM json_each(p.roles_json) j WHERE j.value=?))`;

  const stmts = [];
  if (spec.isOpening) {
    stmts.push(
      auth.db.prepare(`
        INSERT INTO owner_finance_transactions(
          finance_id, tx_date, person_id, role_type, tx_type, amount_paisa,
          payment_method, bank_account_id, reference_text, notes_text,
          status, actor_id, created_at_ms, updated_at_ms
        )
        SELECT ?, ?, ?, ?, ?, ?, 'Cash', '', ?, ?, 'Active', ?, ?, ?
        WHERE ${auth.sql} AND ${personRoleGuard}
        RETURNING finance_id
      `).bind(financeId, date, personId, roleType, txType, amountPaisa, reference, notes, actorId, now, now, ...auth.bindings, personId, roleType)
    );
  } else if (paymentMethod === 'Cash') {
    const hasCashBook = await hasTable(auth.db, 'owner_cash_book');
    const debitPaisa = spec.cashDirection === 'out' ? amountPaisa : 0;
    const creditPaisa = spec.cashDirection === 'in' ? amountPaisa : 0;
    const sessionCond = requireCashSession
      ? `AND EXISTS(SELECT 1 FROM owner_mvp_cash_sessions WHERE status='Open')`
      : '';
    stmts.push(
      auth.db.prepare(`
        INSERT INTO owner_finance_transactions(
          finance_id, tx_date, person_id, role_type, tx_type, amount_paisa,
          payment_method, bank_account_id, reference_text, notes_text,
          status, actor_id, created_at_ms, updated_at_ms
        )
        SELECT ?, ?, ?, ?, ?, ?, 'Cash', '', ?, ?, 'Active', ?, ?, ?
        WHERE ${auth.sql} AND ${personRoleGuard}
          ${sessionCond}
        RETURNING finance_id
      `).bind(financeId, date, personId, roleType, txType, amountPaisa, reference, notes, actorId, now, now, ...auth.bindings, personId, roleType)
    );
    if (hasCashBook) {
      const cashEntryId = nextOwnerRecordId('CSH-', now);
      stmts.push(
        auth.db.prepare(`
          INSERT INTO owner_cash_book(
            entry_id, operation_id, cash_sequence, entry_date, source_module, source_id,
            debit_paisa, credit_paisa, description_text, notes_text, actor_id, created_at_ms
          )
          SELECT ?, NULL, s.sequence, ?, 'Finance', ?, ?, ?, ?, ?, ?, ?
          FROM owner_mvp_cash_sessions s
          WHERE s.status='Open' AND ${auth.sql}
            AND EXISTS(SELECT 1 FROM owner_finance_transactions WHERE finance_id=?)
          ORDER BY s.sequence DESC LIMIT 1
        `).bind(cashEntryId, date, financeId, debitPaisa, creditPaisa, txType, notes, actorId, now, ...auth.bindings, financeId)
      );
    }
  } else {
    const debitPaisa = spec.cashDirection === 'out' ? amountPaisa : 0;
    const creditPaisa = spec.cashDirection === 'in' ? amountPaisa : 0;
    const balDelta = creditPaisa - debitPaisa;
    const bankEntryId = nextOwnerRecordId('BKE-', now);
    stmts.push(
      auth.db.prepare(`
        INSERT INTO owner_finance_transactions(
          finance_id, tx_date, person_id, role_type, tx_type, amount_paisa,
          payment_method, bank_account_id, reference_text, notes_text,
          status, actor_id, created_at_ms, updated_at_ms
        )
        SELECT ?, ?, ?, ?, ?, ?, 'Bank', ?, ?, ?, 'Active', ?, ?, ?
        WHERE ${auth.sql} AND ${personRoleGuard}
          AND EXISTS(SELECT 1 FROM owner_bank_accounts WHERE account_id=? AND status='Active')
        RETURNING finance_id
      `).bind(financeId, date, personId, roleType, txType, amountPaisa, bankAccountId, reference, notes, actorId, now, now, ...auth.bindings, personId, roleType, bankAccountId),
      auth.db.prepare(`
        INSERT INTO owner_bank_book(
          entry_id, bank_account_id, entry_date, entry_type, debit_paisa, credit_paisa,
          reference_text, description_text, notes_text, actor_id, created_at_ms
        )
        SELECT ?, ?, ?, 'Finance', ?, ?, ?, ?, ?, ?, ?
        WHERE ${auth.sql} AND EXISTS(SELECT 1 FROM owner_finance_transactions WHERE finance_id=?)
      `).bind(bankEntryId, bankAccountId, date, debitPaisa, creditPaisa, financeId, txType, notes, actorId, now, ...auth.bindings, financeId),
      auth.db.prepare(`
        UPDATE owner_bank_accounts
        SET current_balance_paisa = current_balance_paisa + ?
        WHERE account_id=? AND status='Active' AND ${auth.sql}
          AND EXISTS(SELECT 1 FROM owner_bank_book WHERE entry_id=?)
      `).bind(balDelta, bankAccountId, ...auth.bindings, bankEntryId)
    );
  }
  stmts.push(
    auth.db.prepare(`
      SELECT ${auth.sql} AS allowed,
        EXISTS(SELECT 1 FROM owner_finance_persons WHERE person_id=? AND status='Active') AS person_ok,
        ${personRoleGuard} AS role_ok,
        EXISTS(SELECT 1 FROM owner_mvp_cash_sessions WHERE status='Open') AS session_ok,
        EXISTS(SELECT 1 FROM owner_bank_accounts WHERE account_id=? AND status='Active') AS bank_ok
    `).bind(...auth.bindings, personId, personId, roleType, bankAccountId)
  );

  let results;
  try {
    results = await auth.db.batch(stmts);
  } catch (err) {
    const msg = String(err?.message || '');
    if (/OWNER_CASH_INSUFFICIENT_DRAWER/.test(msg)) {
      return { status: 'insufficient-drawer', message: 'Insufficient cash in active Cash Session drawer.' };
    }
    if (/OWNER_CASH_SESSION_REQUIRED/.test(msg)) {
      return { status: 'session-required', message: 'Start Day before recording a Cash finance transaction.' };
    }
    throw err;
  }
  if (results.some(r => r?.success !== true)) throw new Error('Finance transaction save unavailable');
  const gateRow = results[results.length - 1]?.results?.[0];
  if (gateRow?.allowed !== 1) return { status: 'denied' };
  if (!results[0]?.results?.length) {
    if (gateRow.person_ok === 0) return { status: 'not-found' };
    if (gateRow.role_ok === 0) return { status: 'invalid', message: 'Finance person does not hold the selected role.' };
    if (!spec.isOpening && paymentMethod === 'Cash' && requireCashSession && gateRow.session_ok === 0) {
      return { status: 'session-required', message: 'Start Day before recording a Cash finance transaction.' };
    }
    if (!spec.isOpening && paymentMethod === 'Bank' && gateRow.bank_ok === 0) {
      return { status: 'conflict', message: 'Selected bank account is inactive or missing.' };
    }
    return { status: 'not-found' };
  }
  return { status: 'created', financeId };
}

export async function readOwnerFinanceLedger(db, filters = {}) {
  const emptySummary = {
    ownerCapital: 0, ownerAdvance: 0,
    outstandingLoan: 0, lenderCredit: 0,
    borrowerReceivable: 0, borrowerCredit: 0,
  };
  if (!await hasTable(db, 'owner_finance_transactions')) {
    return {
      transactions: [],
      rows: [],
      hasMore: false,
      roleTotals: { Lender: 0, Borrower: 0, Owner: 0 },
      summary: emptySummary,
      selectedPerson: null,
      ...emptySummary,
      personBalances: {},
      transactionTypes: FINANCE_TRANSACTION_TYPES.map(t => ({ ...t })),
      currencySymbol: '৳',
    };
  }

  const personFilter = typeof filters?.personId === 'string' && filters.personId.trim() ? filters.personId.trim().slice(0, 40) : null;
  const from = typeof filters?.dateFrom === 'string' && DATE_RE.test(filters.dateFrom) ? filters.dateFrom : null;
  const to = typeof filters?.dateTo === 'string' && DATE_RE.test(filters.dateTo) ? filters.dateTo : null;
  const typeFilter = typeof filters?.transactionType === 'string' && filters.transactionType.trim()
    ? filters.transactionType.trim().slice(0, 80) : null;
  const rawQuery = typeof filters?.query === 'string'
    ? filters.query.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 80) : '';
  const queryLike = rawQuery ? escapeLike(rawQuery) : null;

  const whereParts = [`t.status = 'Active'`];
  const binds = [];
  if (personFilter) { whereParts.push('t.person_id = ?'); binds.push(personFilter); }
  if (from) { whereParts.push('t.tx_date >= ?'); binds.push(from); }
  if (to) { whereParts.push('t.tx_date <= ?'); binds.push(to); }
  if (typeFilter) { whereParts.push('t.tx_type = ?'); binds.push(typeFilter); }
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
    binds.length ? db.prepare(listSql).bind(...binds).all() : db.prepare(listSql).all(),
    personFilter ? db.prepare(aggSql).bind(personFilter).all() : db.prepare(aggSql).all(),
    personFilter
      ? db.prepare(`SELECT person_id, person_name, roles_json, phone, description, status FROM owner_finance_persons WHERE person_id=? LIMIT 1`).bind(personFilter).first()
      : Promise.resolve(null),
  ]);
  if (res?.success !== true || !Array.isArray(res.results)) throw new Error('Finance ledger unavailable');

  const rawRows = res.results;
  const hasMore = rawRows.length > 1000;
  const windowedDesc = rawRows.slice(0, 1000);
  const chronological = windowedDesc.slice().reverse();

  // Compute exact pre-window running balances per (person, role) before oldest windowed row.
  const runningByPerson = new Map();
  if (chronological.length > 0 && Number.isSafeInteger(chronological[0].sequence)) {
    const oldest = chronological[0];
    const preWhere = [`status='Active'`, `(tx_date < ? OR (tx_date = ? AND sequence < ?))`];
    const preBinds = [oldest.tx_date, oldest.tx_date, oldest.sequence];
    if (personFilter) {
      preWhere.push('person_id = ?');
      preBinds.push(personFilter);
    }
    const preRes = await db.prepare(`
      SELECT person_id, role_type, tx_type, COALESCE(SUM(amount_paisa), 0) AS sum_paisa
      FROM owner_finance_transactions
      WHERE ${preWhere.join(' AND ')}
      GROUP BY person_id, role_type, tx_type
    `).bind(...preBinds).all();
    if (preRes?.success === true && Array.isArray(preRes.results)) {
      for (const pr of preRes.results) {
        const spec = Object.hasOwn(FINANCE_TRANSACTION_SPECS, pr.tx_type) ? FINANCE_TRANSACTION_SPECS[pr.tx_type] : null;
        const effect = spec ? spec.balanceEffect : 1;
        let pb = runningByPerson.get(pr.person_id);
        if (!pb) { pb = { Owner: 0, Lender: 0, Borrower: 0 }; runningByPerson.set(pr.person_id, pb); }
        if (Object.hasOwn(pb, pr.role_type)) pb[pr.role_type] += effect * Number(pr.sum_paisa || 0);
      }
    }
  }

  const shapedChrono = chronological.map(r => {
    const spec = Object.hasOwn(FINANCE_TRANSACTION_SPECS, r.tx_type)
      ? FINANCE_TRANSACTION_SPECS[r.tx_type]
      : null;
    const effect = spec ? spec.balanceEffect : 1;
    const signedPaisa = effect * r.amount_paisa;
    let pb = runningByPerson.get(r.person_id);
    if (!pb) { pb = { Owner: 0, Lender: 0, Borrower: 0 }; runningByPerson.set(r.person_id, pb); }
    let balancePaisa = 0;
    if (Object.hasOwn(pb, r.role_type)) {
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
  });
  const transactions = shapedChrono.reverse();

  const aggSource = (aggRes?.success === true && Array.isArray(aggRes.results))
    ? aggRes.results
    : windowedDesc;
  const { roleTotals, summary, personBalances } = summarizeFinanceBuckets(aggSource);

  const selectedPerson = selectedPersonRow
    ? {
        id: selectedPersonRow.person_id,
        name: selectedPersonRow.person_name,
        roles: JSON.parse(selectedPersonRow.roles_json),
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
    transactionTypes: FINANCE_TRANSACTION_TYPES.map(t => ({ ...t })),
    currencySymbol: '৳',
  };
}
