import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerOwnerExpenseFinanceRoutes } from '../src/modules/m08-owner-expense-finance-routes.js';

function createEfDb({ allowed = true } = {}) {
  const categories = new Map();
  const payees = new Map();
  const expenses = new Map();
  const persons = new Map();
  const finTxs = [];
  function queryAll(sql, args = []) {
    if (sql.includes('FROM expense_categories')) return { success: true, results: Array.from(categories.values()) };
    if (sql.includes('FROM owner_expense_payees')) return { success: true, results: Array.from(payees.values()) };
    if (sql.includes('FROM owner_expenses')) {
      let rows = Array.from(expenses.values());
      if (sql.includes('status = ?')) rows = rows.filter(r => r.status === args[0]);
      return { success: true, results: rows };
    }
    if (sql.includes('FROM owner_finance_persons')) return { success: true, results: Array.from(persons.values()) };
    if (sql.includes('FROM owner_finance_transactions')) {
      let rows = finTxs;
      if (sql.includes('person_id = ?') || sql.includes('person_id=?')) {
        rows = rows.filter(r => r.person_id === args[0]);
      }
      if (sql.includes('GROUP BY person_id, role_type, tx_type')) {
        const grouped = new Map();
        for (const r of rows) {
          const k = `${r.person_id}|${r.role_type}|${r.tx_type}`;
          const prev = grouped.get(k) || { person_id: r.person_id, role_type: r.role_type, tx_type: r.tx_type, sum_paisa: 0 };
          prev.sum_paisa += Number(r.amount_paisa || 0);
          grouped.set(k, prev);
        }
        return { success: true, results: Array.from(grouped.values()) };
      }
      return { success: true, results: rows };
    }
    return { success: true, results: [] };
  }
  function queryFirst(sql, args = []) {
    if (sql.includes('sqlite_master')) return { ok: 1 };
    if (sql.includes('FROM owner_expenses WHERE expense_id=?')) return expenses.get(args[0]) || null;
    if (sql.includes('FROM owner_finance_persons WHERE person_id=?')) return persons.get(args[0]) || null;
    if (sql.includes('SUM(amount_paisa)') && sql.includes('FROM owner_expenses')) {
      const total_paisa = Array.from(expenses.values())
        .filter(r => r.status === 'Active')
        .reduce((sum, r) => sum + Number(r.amount_paisa || 0), 0);
      return { total_paisa };
    }
    return null;
  }
  return {
    prepare(sql) {
      return {
        bind(...args) {
          return {
            async first() { return queryFirst(sql, args); },
            async all() { return queryAll(sql, args); },
            _sql: sql,
            _args: args,
          };
        },
        async first() { return queryFirst(sql, []); },
        async all() { return queryAll(sql, []); },
      };
    },
    async batch(statements) {
      return statements.map(stmt => {
        if (stmt._sql.includes('AS allowed')) return { success: true, results: [{ allowed: allowed ? 1 : 0 }] };
        if (!allowed) return { success: true, results: [] };
        if (stmt._sql.includes('INSERT INTO expense_categories')) {
          const [category_id, category_name, description] = stmt._args;
          categories.set(category_id, { category_id, category_name, description, status: 'Active' });
          return { success: true, results: [{ category_id }] };
        }
        if (stmt._sql.includes('UPDATE expense_categories SET category_name=?')) {
          const c = categories.get(stmt._args[2]);
          if (!c) return { success: true, results: [] };
          c.category_name = stmt._args[0];
          return { success: true, results: [{ category_id: c.category_id }] };
        }
        if (stmt._sql.includes('UPDATE expense_categories SET status=?')) {
          const c = categories.get(stmt._args[1]);
          if (!c) return { success: true, results: [] };
          c.status = stmt._args[0];
          return { success: true, results: [{ category_id: c.category_id }] };
        }
        if (stmt._sql.includes('INSERT INTO owner_expense_payees')) {
          const [payee_id, payee_name, phone, description] = stmt._args;
          payees.set(payee_id, { payee_id, payee_name, phone, description, status: 'Active' });
          return { success: true, results: [{ payee_id }] };
        }
        if (stmt._sql.includes('UPDATE owner_expense_payees SET payee_name=?')) {
          const p = payees.get(stmt._args[3]);
          if (!p) return { success: true, results: [] };
          p.payee_name = stmt._args[0];
          return { success: true, results: [{ payee_id: p.payee_id }] };
        }
        if (stmt._sql.includes('UPDATE owner_expense_payees SET status=?')) {
          const p = payees.get(stmt._args[1]);
          if (!p) return { success: true, results: [] };
          p.status = stmt._args[0];
          return { success: true, results: [{ payee_id: p.payee_id }] };
        }
        if (stmt._sql.includes('INSERT INTO owner_expenses')) {
          const isBank = stmt._sql.includes("'Bank'");
          const [expense_id, expense_date, category_id, category_name, payee_id, payee_name, amount_paisa] = stmt._args;
          const payment_method = isBank ? 'Bank' : 'Cash';
          const bank_account_id = isBank ? stmt._args[7] : '';
          const reference_text = isBank ? stmt._args[8] : stmt._args[7];
          const notes_text = isBank ? stmt._args[9] : stmt._args[8];
          expenses.set(expense_id, {
            expense_id, expense_date, category_id, category_name, payee_id, payee_name,
            amount_paisa, payment_method, bank_account_id, reference_text, notes_text,
            status: 'Active', updated_at_ms: 1,
          });
          return { success: true, results: [{ expense_id }] };
        }
        if (stmt._sql.includes('UPDATE owner_expenses')) {
          const e = expenses.get(stmt._args[7]);
          if (!e) return { success: true, results: [] };
          e.category_name = stmt._args[0];
          e.amount_paisa = stmt._args[1];
          e.payment_method = stmt._args[2];
          e.bank_account_id = stmt._args[3];
          e.updated_at_ms = stmt._args[6];
          return { success: true, results: [{ expense_id: e.expense_id }] };
        }
        if (stmt._sql.includes('INSERT INTO owner_finance_persons')) {
          const [person_id, person_name, roles_json, phone, description] = stmt._args;
          persons.set(person_id, { person_id, person_name, roles_json, phone, description, status: 'Active' });
          return { success: true, results: [{ person_id }] };
        }
        if (stmt._sql.includes('UPDATE owner_finance_persons SET person_name=?')) {
          const p = persons.get(stmt._args[4]);
          if (!p) return { success: true, results: [] };
          p.person_name = stmt._args[0];
          return { success: true, results: [{ person_id: p.person_id }] };
        }
        if (stmt._sql.includes('UPDATE owner_finance_persons SET status=?')) {
          const p = persons.get(stmt._args[1]);
          if (!p) return { success: true, results: [] };
          p.status = stmt._args[0];
          return { success: true, results: [{ person_id: p.person_id }] };
        }
        if (stmt._sql.includes('INSERT INTO owner_finance_transactions')) {
          const isBank = stmt._sql.includes("'Bank'");
          const [finance_id, tx_date, person_id, role_type, tx_type, amount_paisa] = stmt._args;
          const payment_method = isBank ? 'Bank' : 'Cash';
          const bank_account_id = isBank ? stmt._args[6] : '';
          const reference_text = isBank ? stmt._args[7] : stmt._args[6];
          const notes_text = isBank ? stmt._args[8] : stmt._args[7];
          if (!persons.has(person_id)) return { success: true, results: [] };
          finTxs.push({ finance_id, tx_date, person_id, person_name: persons.get(person_id).person_name, role_type, tx_type, amount_paisa, payment_method, bank_account_id, reference_text, notes_text });
          return { success: true, results: [{ finance_id }] };
        }
        return { success: true, results: [] };
      });
    },
  };
}

function createHarness({ enabled = true, authed = true, allowed = true } = {}) {
  const routes = new Map();
  const app = {
    get(path, ...handlers) { routes.set('GET ' + path, handlers); },
    post(path, ...handlers) { routes.set('POST ' + path, handlers); },
  };
  const db = createEfDb({ allowed });
  const env = enabled
    ? { OWNER_EXPENSE_FINANCE_ENABLED: 'true', OWNER_WRITE_GRANTS_ENABLED: 'true' }
    : {};
  const protectLogin = async (c, next) => { c.env = env; return next(); };
  const limitBody = async (_c, next) => next();
  const currentOwnerContext = async () => authed
    ? { token: 'e'.repeat(64), ownerSubject: 'owner-1', scope: { shopId: 'SHP-1', databaseId: 'DB-1', databaseMarker: 'MK-1', shopDb: db } }
    : null;
  registerOwnerExpenseFinanceRoutes(app, { protectLogin, limitBody, currentOwnerContext });

  return async function invoke(method, path, body = undefined, params = {}) {
    const handlers = routes.get(method + ' ' + path);
    assert.ok(handlers, 'Route not registered: ' + method + ' ' + path);
    const c = {
      env,
      req: {
        header(name) {
          return name.toLowerCase() === 'content-type' && body !== undefined ? 'application/json' : undefined;
        },
        param(name) { return params[name]; },
        async json() { return body; },
      },
      json(payload, status = 200) { return { status, body: payload }; },
      notFound() { return { status: 404, body: null }; },
    };
    let idx = 0;
    const next = async () => {
      const fn = handlers[idx++];
      return fn ? fn(c, next) : undefined;
    };
    return next();
  };
}

test('expense and finance routes fail closed with 404 when off and 401 when unauthenticated', async () => {
  const off = createHarness({ enabled: false });
  assert.equal((await off('GET', '/api/owner/expenses/bootstrap')).status, 404);
  const unauth = createHarness({ enabled: true, authed: false });
  assert.equal((await unauth('GET', '/api/owner/finance/bootstrap')).status, 401);
});

test('all 19 Expense, ExpenseSettings, and FinanceModule endpoints work end-to-end', async () => {
  const invoke = createHarness({ enabled: true, authed: true, allowed: true });

  const cat = await invoke('POST', '/api/owner/expenses/categories', { name: 'Electricity', description: 'DESCO' });
  assert.equal(cat.status, 201);
  assert.equal((await invoke('POST', '/api/owner/expenses/categories/update', { categoryId: cat.body.data.id, payload: { name: 'Power Bill' } })).status, 200);
  assert.equal((await invoke('POST', '/api/owner/expenses/categories/status', { categoryId: cat.body.data.id, status: 'Active' })).status, 200);

  const pay = await invoke('POST', '/api/owner/expenses/payees', { name: 'DESCO Office', phone: '01711000000' });
  assert.equal(pay.status, 201);
  assert.equal((await invoke('POST', '/api/owner/expenses/payees/update', { payeeId: pay.body.data.id, payload: { name: 'DESCO Rajshahi' } })).status, 200);
  assert.equal((await invoke('POST', '/api/owner/expenses/payees/status', { payeeId: pay.body.data.id, status: 'Active' })).status, 200);

  assert.equal((await invoke('GET', '/api/owner/expenses/settings')).status, 200);
  assert.equal((await invoke('GET', '/api/owner/expenses/payees')).status, 200);
  assert.equal((await invoke('GET', '/api/owner/expenses/bootstrap')).status, 200);

  const exp = await invoke('POST', '/api/owner/expenses', { categoryName: 'Power Bill', amount: '1250.50', date: '2026-11-27' });
  assert.equal(exp.status, 201);
  const expenseId = exp.body.data.expenseId;
  assert.equal((await invoke('GET', '/api/owner/expenses/:expenseId', undefined, { expenseId })).status, 200);
  assert.equal((await invoke('POST', '/api/owner/expenses/update', { expenseId, payload: { categoryName: 'Power Bill', amount: '1300' } })).status, 200);
  const expLed = await invoke('POST', '/api/owner/expenses/ledger', { dateFrom: '2026-11-01', dateTo: '2026-11-30' });
  assert.equal(expLed.status, 200);
  assert.equal(expLed.body.data.totalAmount, 1300);

  const fp = await invoke('POST', '/api/owner/finance/persons', { name: 'Rahim Mia', roles: ['Lender', 'Borrower'], phone: '01811000000' });
  assert.equal(fp.status, 201);
  const personId = fp.body.data.id;
  assert.equal((await invoke('POST', '/api/owner/finance/persons/update', { personId, payload: { name: 'Rahim Mia', roles: ['Lender', 'Borrower'] } })).status, 200);
  assert.equal((await invoke('POST', '/api/owner/finance/persons/status', { personId, status: 'Active' })).status, 200);
  assert.equal((await invoke('GET', '/api/owner/finance/bootstrap')).status, 200);

  assert.equal((await invoke('POST', '/api/owner/finance/transactions', { personId, roleType: 'Lender', type: 'Loan Received', amount: '50000' })).status, 201);
  assert.equal((await invoke('POST', '/api/owner/finance/transactions', { personId, roleType: 'Borrower', type: 'Borrower Loan', amount: '10000' })).status, 201);
  const finLed = await invoke('POST', '/api/owner/finance/ledger', { personId });
  assert.equal(finLed.status, 200);
  assert.equal(finLed.body.data.roleTotals.Lender, 50000);
  assert.equal(finLed.body.data.roleTotals.Borrower, 10000);
});

test('expense and finance writes return 403 when Shop write grant is denied', async () => {
  const invoke = createHarness({ enabled: true, authed: true, allowed: false });
  assert.equal((await invoke('POST', '/api/owner/expenses', { categoryName: 'Rent', amount: '500' })).status, 403);
});

test('Owner Worker registers expense/finance routes and frontend gates all 19 RPCs', () => {
  const worker = readFileSync(new URL('../src/m03-owner-redemption-worker.js', import.meta.url), 'utf8');
  assert.match(worker, /registerOwnerExpenseFinanceRoutes/);
  assert.match(worker, /expenseFinanceEnabled:true/);
  const builder = readFileSync(new URL('../scripts/build-owner-frontend.mjs', import.meta.url), 'utf8');
  assert.match(builder, /__ownerExpenseFinanceEnabled/);
  for (const rpc of [
    'getExpenseBootstrap', 'addExpense', 'getExpenseLedger', 'getExpenseDetail', 'updateExpense',
    'getExpenseSettingsBootstrap', 'addExpenseCategory', 'updateExpenseCategory', 'setExpenseCategoryStatus',
    'getExpensePayeesManagement', 'addExpensePayee', 'updateExpensePayee', 'setExpensePayeeStatus',
    'getFinanceBootstrap', 'addFinancePerson', 'updateFinancePerson', 'setFinancePersonStatus',
    'addFinanceTransaction', 'getFinanceLedger',
  ]) {
    assert.ok(builder.includes("'" + rpc + "'"), 'Missing frontend RPC mapping: ' + rpc);
  }
});
