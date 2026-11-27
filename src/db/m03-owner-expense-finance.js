/**
 * M03/M08 Owner Expenses, Expense Settings & Finance Module D1 adapter.
 * Exact integer paisa accounting, SQL-time shop_identity + shop_owner_write_grant checks,
 * and strict non-netting gross balances across Lender, Borrower, and Owner roles.
 */
import { hashOpaqueSessionToken } from '../auth/session-token.js';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MONEY_RE = /^(?:0|[1-9]\d{0,11})(?:\.\d{1,2})?$/;
const ID_RE = /^[A-Z]{2,5}-[A-Za-z0-9_-]{3,28}$/;
const FINANCE_ROLES = new Set(['Lender', 'Borrower', 'Owner']);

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

async function authContext(scope, token) {
  if (typeof scope?.shopDb?.batch !== 'function') return null;
  const digest = await hashOpaqueSessionToken(token);
  if (!digest) return null;
  return {
    db: scope.shopDb,
    bindings: [scope.shopId, scope.databaseId, scope.databaseMarker, digest],
  };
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
  const id = 'EXCAT-' + String(Date.now() % 1_000_000).padStart(6, '0');
  const now = new Date().toISOString();
  const [ins, gate] = await auth.db.batch([
    auth.db.prepare(`
      INSERT INTO expense_categories(category_id, category_name, description, status, created_at)
      SELECT ?, ?, ?, 'Active', ? WHERE ${AUTH}
      RETURNING category_id
    `).bind(id, name, description, now, ...auth.bindings),
    auth.db.prepare(`SELECT ${AUTH} AS allowed`).bind(...auth.bindings),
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
    auth.db.prepare(`UPDATE expense_categories SET category_name=?, description=? WHERE category_id=? AND ${AUTH} RETURNING category_id`)
      .bind(name, description, categoryId, ...auth.bindings),
    auth.db.prepare(`SELECT ${AUTH} AS allowed`).bind(...auth.bindings),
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
    auth.db.prepare(`UPDATE expense_categories SET status=? WHERE category_id=? AND ${AUTH} RETURNING category_id`)
      .bind(status, categoryId, ...auth.bindings),
    auth.db.prepare(`SELECT ${AUTH} AS allowed`).bind(...auth.bindings),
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
  const id = 'EXPAY-' + String(now % 1_000_000).padStart(6, '0');
  const [ins, gate] = await auth.db.batch([
    auth.db.prepare(`
      INSERT INTO owner_expense_payees(payee_id, payee_name, phone, description, status, created_at_ms)
      SELECT ?, ?, ?, ?, 'Active', ? WHERE ${AUTH}
      RETURNING payee_id
    `).bind(id, name, phone, description, now, ...auth.bindings),
    auth.db.prepare(`SELECT ${AUTH} AS allowed`).bind(...auth.bindings),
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
    auth.db.prepare(`UPDATE owner_expense_payees SET payee_name=?, phone=?, description=? WHERE payee_id=? AND ${AUTH} RETURNING payee_id`)
      .bind(name, phone, description, payeeId, ...auth.bindings),
    auth.db.prepare(`SELECT ${AUTH} AS allowed`).bind(...auth.bindings),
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
    auth.db.prepare(`UPDATE owner_expense_payees SET status=? WHERE payee_id=? AND ${AUTH} RETURNING payee_id`)
      .bind(status, payeeId, ...auth.bindings),
    auth.db.prepare(`SELECT ${AUTH} AS allowed`).bind(...auth.bindings),
  ]);
  if (!upd?.success || !gate?.success) throw new Error('Expense payee status unavailable');
  if (gate.results?.[0]?.allowed !== 1) return { status: 'denied' };
  if (!upd.results?.length) return { status: 'not-found' };
  return { status: 'updated', id: payeeId, itemStatus: status };
}

// --- Expenses ---

export async function readOwnerExpenseBootstrap(db) {
  const { categories, payees } = await readOwnerExpenseSettingsBootstrap(db);
  return {
    categories: categories.filter(c => c.status === 'Active'),
    payees: payees.filter(p => p.status === 'Active'),
    bankAccounts: [],
    currencySymbol: '৳',
  };
}

export async function addOwnerExpense(scope, { token, ownerSubject, payload } = {}) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return { status: 'invalid', message: 'Invalid expense payload.' };
  const date = typeof payload.date === 'string' && DATE_RE.test(payload.date) ? payload.date : new Date().toISOString().slice(0, 10);
  const categoryId = cleanText(payload.categoryId ?? '', 40);
  const categoryName = cleanText(payload.categoryName ?? payload.category, 120);
  const payeeId = cleanText(payload.payeeId ?? '', 40);
  const payeeName = cleanText(payload.payeeName ?? payload.payee ?? '', 120);
  const amountPaisa = parsePositivePaisa(payload.amount);
  const paymentMethod = payload.paymentMethod === 'Bank' ? 'Bank' : 'Cash';
  const bankAccountId = paymentMethod === 'Bank' ? cleanText(payload.bankAccountId ?? '', 40) : '';
  const reference = cleanText(payload.reference ?? '', 120);
  const notes = cleanText(payload.notes ?? '', 250);
  if (!categoryName || amountPaisa === null || categoryId === null || payeeId === null || payeeName === null ||
      bankAccountId === null || reference === null || notes === null) {
    return { status: 'invalid', message: 'Valid expense category and positive amount are required.' };
  }
  const auth = await authContext(scope, token);
  if (!auth) return { status: 'denied' };
  const now = Date.now();
  const expenseId = 'EXP-' + String(now % 1_000_000).padStart(6, '0');
  const actorId = 'google:' + String(ownerSubject || 'owner');

  const [ins, gate] = await auth.db.batch([
    auth.db.prepare(`
      INSERT INTO owner_expenses(
        expense_id, expense_date, category_id, category_name, payee_id, payee_name,
        amount_paisa, payment_method, bank_account_id, reference_text, notes_text,
        status, actor_id, created_at_ms, updated_at_ms
      )
      SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Active', ?, ?, ?
      WHERE ${AUTH}
      RETURNING expense_id
    `).bind(expenseId, date, categoryId, categoryName, payeeId, payeeName, amountPaisa, paymentMethod, bankAccountId, reference, notes, actorId, now, now, ...auth.bindings),
    auth.db.prepare(`SELECT ${AUTH} AS allowed`).bind(...auth.bindings),
  ]);
  if (!ins?.success || !gate?.success) throw new Error('Expense save unavailable');
  if (gate.results?.[0]?.allowed !== 1) return { status: 'denied' };
  return { status: 'created', expenseId };
}

export async function readOwnerExpenseLedger(db, filters = {}) {
  if (!await hasTable(db, 'owner_expenses')) return { expenses: [], totalAmount: 0 };
  const res = await db.prepare(`
    SELECT expense_id, expense_date, category_id, category_name, payee_id, payee_name,
           amount_paisa, payment_method, bank_account_id, reference_text, notes_text, status
    FROM owner_expenses
    WHERE status = 'Active'
    ORDER BY expense_date DESC, sequence DESC LIMIT 1000
  `).all();
  if (res?.success !== true || !Array.isArray(res.results)) throw new Error('Expense ledger unavailable');
  const from = typeof filters?.dateFrom === 'string' && DATE_RE.test(filters.dateFrom) ? filters.dateFrom : null;
  const to = typeof filters?.dateTo === 'string' && DATE_RE.test(filters.dateTo) ? filters.dateTo : null;
  const rows = res.results
    .filter(r => (!from || r.expense_date >= from) && (!to || r.expense_date <= to))
    .map(r => ({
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
    }));
  const totalPaisa = res.results
    .filter(r => (!from || r.expense_date >= from) && (!to || r.expense_date <= to))
    .reduce((sum, r) => sum + r.amount_paisa, 0);
  return { expenses: rows, totalAmount: totalPaisa / 100 };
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

export async function updateOwnerExpense(scope, { token, expenseId, payload } = {}) {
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
  const now = Date.now();
  const [upd, gate] = await auth.db.batch([
    auth.db.prepare(`
      UPDATE owner_expenses
      SET category_name=?, amount_paisa=?, reference_text=?, notes_text=?, updated_at_ms=?
      WHERE expense_id=? AND status='Active' AND ${AUTH}
      RETURNING expense_id
    `).bind(categoryName, amountPaisa, reference, notes, now, expenseId, ...auth.bindings),
    auth.db.prepare(`SELECT ${AUTH} AS allowed`).bind(...auth.bindings),
  ]);
  if (!upd?.success || !gate?.success) throw new Error('Expense update unavailable');
  if (gate.results?.[0]?.allowed !== 1) return { status: 'denied' };
  if (!upd.results?.length) return { status: 'not-found' };
  return { status: 'updated', expenseId };
}

// --- Finance Module (Lender / Borrower / Owner — strictly gross per role) ---

export async function readOwnerFinanceBootstrap(db) {
  const persons = (await hasTable(db, 'owner_finance_persons'))
    ? ((await db.prepare(`SELECT person_id, person_name, roles_json, phone, description, status FROM owner_finance_persons ORDER BY sequence ASC LIMIT 500`).all())?.results || [])
    : [];
  return {
    persons: persons.map(p => ({
      id: p.person_id, name: p.person_name, roles: JSON.parse(p.roles_json),
      phone: p.phone || '', description: p.description || '', status: p.status,
    })),
    bankAccounts: [],
    currencySymbol: '৳',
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
  const id = 'FINP-' + String(now % 1_000_000).padStart(6, '0');
  const [ins, gate] = await auth.db.batch([
    auth.db.prepare(`
      INSERT INTO owner_finance_persons(person_id, person_name, roles_json, phone, description, status, created_at_ms)
      SELECT ?, ?, ?, ?, ?, 'Active', ? WHERE ${AUTH}
      RETURNING person_id
    `).bind(id, name, JSON.stringify(roles), phone, description, now, ...auth.bindings),
    auth.db.prepare(`SELECT ${AUTH} AS allowed`).bind(...auth.bindings),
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
    auth.db.prepare(`UPDATE owner_finance_persons SET person_name=?, roles_json=?, phone=?, description=? WHERE person_id=? AND ${AUTH} RETURNING person_id`)
      .bind(name, JSON.stringify(roles), phone, description, personId, ...auth.bindings),
    auth.db.prepare(`SELECT ${AUTH} AS allowed`).bind(...auth.bindings),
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
    auth.db.prepare(`UPDATE owner_finance_persons SET status=? WHERE person_id=? AND ${AUTH} RETURNING person_id`)
      .bind(status, personId, ...auth.bindings),
    auth.db.prepare(`SELECT ${AUTH} AS allowed`).bind(...auth.bindings),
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
  const amountPaisa = parsePositivePaisa(payload.amount);
  const date = typeof payload.date === 'string' && DATE_RE.test(payload.date) ? payload.date : new Date().toISOString().slice(0, 10);
  const paymentMethod = payload.paymentMethod === 'Bank' ? 'Bank' : 'Cash';
  const bankAccountId = paymentMethod === 'Bank' ? cleanText(payload.bankAccountId ?? '', 40) : '';
  const reference = cleanText(payload.reference ?? '', 120);
  const notes = cleanText(payload.notes ?? '', 250);
  if (typeof personId !== 'string' || !ID_RE.test(personId) || !FINANCE_ROLES.has(roleType) ||
      !txType || amountPaisa === null || bankAccountId === null || reference === null || notes === null) {
    return { status: 'invalid', message: 'Valid personId, roleType, type, and positive amount are required.' };
  }
  const auth = await authContext(scope, token);
  if (!auth) return { status: 'denied' };
  const now = Date.now();
  const financeId = 'FIN-' + String(now % 1_000_000).padStart(6, '0');
  const actorId = 'google:' + String(ownerSubject || 'owner');

  const [ins, gate] = await auth.db.batch([
    auth.db.prepare(`
      INSERT INTO owner_finance_transactions(
        finance_id, tx_date, person_id, role_type, tx_type, amount_paisa,
        payment_method, bank_account_id, reference_text, notes_text,
        status, actor_id, created_at_ms, updated_at_ms
      )
      SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Active', ?, ?, ?
      WHERE ${AUTH} AND EXISTS(SELECT 1 FROM owner_finance_persons WHERE person_id=? AND status='Active')
      RETURNING finance_id
    `).bind(financeId, date, personId, roleType, txType, amountPaisa, paymentMethod, bankAccountId, reference, notes, actorId, now, now, ...auth.bindings, personId),
    auth.db.prepare(`SELECT ${AUTH} AS allowed`).bind(...auth.bindings),
  ]);
  if (!ins?.success || !gate?.success) throw new Error('Finance transaction save unavailable');
  if (gate.results?.[0]?.allowed !== 1) return { status: 'denied' };
  if (!ins.results?.length) return { status: 'not-found' };
  return { status: 'created', financeId };
}

export async function readOwnerFinanceLedger(db, filters = {}) {
  if (!await hasTable(db, 'owner_finance_transactions')) {
    return { transactions: [], roleTotals: { Lender: 0, Borrower: 0, Owner: 0 } };
  }
  const res = await db.prepare(`
    SELECT t.finance_id, t.tx_date, t.person_id, p.person_name, t.role_type, t.tx_type,
           t.amount_paisa, t.payment_method, t.bank_account_id, t.reference_text, t.notes_text
    FROM owner_finance_transactions t
    LEFT JOIN owner_finance_persons p ON p.person_id=t.person_id
    WHERE t.status='Active'
    ORDER BY t.tx_date DESC, t.sequence DESC LIMIT 1000
  `).all();
  if (res?.success !== true || !Array.isArray(res.results)) throw new Error('Finance ledger unavailable');
  const personFilter = typeof filters?.personId === 'string' && filters.personId ? filters.personId : null;
  const filtered = res.results.filter(r => !personFilter || r.person_id === personFilter);
  const rolePaisa = { Lender: 0, Borrower: 0, Owner: 0 };
  const transactions = filtered.map(r => {
    if (Object.hasOwn(rolePaisa, r.role_type)) rolePaisa[r.role_type] += r.amount_paisa;
    return {
      financeId: r.finance_id, date: r.tx_date, personId: r.person_id,
      personName: r.person_name || r.person_id, roleType: r.role_type, type: r.tx_type,
      amount: r.amount_paisa / 100, paymentMethod: r.payment_method,
      bankAccountId: r.bank_account_id, reference: r.reference_text, notes: r.notes_text,
    };
  });
  return {
    transactions,
    roleTotals: { Lender: rolePaisa.Lender / 100, Borrower: rolePaisa.Borrower / 100, Owner: rolePaisa.Owner / 100 },
  };
}
