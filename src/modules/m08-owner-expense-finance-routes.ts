/**
 * M08 (M13-W3b TypeScript): Owner Expenses, Expense Settings & Finance Module HTTP installer.
 * Flag-OFF by default (OWNER_EXPENSE_FINANCE_ENABLED + OWNER_WRITE_GRANTS_ENABLED).
 */
import type {
  HonoRouteAppLike,
  HonoRouteContextLike,
  OwnerRouteInstallerDeps,
} from '../types/worker-env.js';
import {
  readOwnerExpenseSettingsBootstrap,
  readOwnerExpensePayees,
  addOwnerExpenseCategory,
  updateOwnerExpenseCategory,
  setOwnerExpenseCategoryStatus,
  addOwnerExpensePayee,
  updateOwnerExpensePayee,
  setOwnerExpensePayeeStatus,
  readOwnerExpenseBootstrap,
  addOwnerExpense,
  readOwnerExpenseLedger,
  readOwnerExpenseDetail,
  updateOwnerExpense,
  readOwnerFinanceBootstrap,
  addOwnerFinancePerson,
  updateOwnerFinancePerson,
  setOwnerFinancePersonStatus,
  addOwnerFinanceTransaction,
  readOwnerFinanceLedger,
} from '../db/m03-owner-expense-finance.js';

interface ExpenseFinanceWriteResult {
  readonly status?: string;
  readonly message?: string;
  readonly id?: string;
  readonly name?: string;
  readonly itemStatus?: string;
  readonly expenseId?: string;
  readonly financeId?: string;
  readonly roles?: unknown;
}

export function registerOwnerExpenseFinanceRoutes(
  app: HonoRouteAppLike,
  { protectLogin, limitBody, currentOwnerContext }: OwnerRouteInstallerDeps = {},
): void {
  if (
    typeof app?.get !== 'function' ||
    typeof app?.post !== 'function' ||
    typeof protectLogin !== 'function' ||
    typeof limitBody !== 'function' ||
    typeof currentOwnerContext !== 'function'
  ) {
    throw new TypeError('Trusted M03 Owner route integration required');
  }

  const enabled = (c: HonoRouteContextLike): boolean =>
    c.env?.OWNER_EXPENSE_FINANCE_ENABLED === 'true' &&
    c.env?.OWNER_WRITE_GRANTS_ENABLED === 'true';
  const unauth = (c: HonoRouteContextLike): Response =>
    c.json({ success: false, message: 'Owner session required.' }, 401);
  const denied = (c: HonoRouteContextLike): Response =>
    c.json({ success: false, message: 'Owner Expense/Finance write access denied.' }, 403);
  const unavailable = (c: HonoRouteContextLike, msg: string): Response =>
    c.json({ success: false, message: msg }, 503);

  async function readJson(c: HonoRouteContextLike): Promise<Record<string, unknown> | null> {
    if (c.req.header('Content-Type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
      return null;
    }
    try {
      const body: unknown = await c.req.json();
      return body && typeof body === 'object' && !Array.isArray(body)
        ? (body as Record<string, unknown>)
        : null;
    } catch {
      return null;
    }
  }

  function mapRes(
    c: HonoRouteContextLike,
    res: ExpenseFinanceWriteResult,
    okData: Record<string, unknown>,
    errMsg: string,
  ): Response {
    if (res.status === 'created' || res.status === 'updated') {
      return c.json({ success: true, data: okData }, res.status === 'created' ? 201 : 200);
    }
    if (res.status === 'invalid') return c.json({ success: false, message: res.message }, 400);
    if (res.status === 'denied') return denied(c);
    if (res.status === 'not-found') return c.json({ success: false, message: 'Record not found.' }, 404);
    if (res.status === 'session-required' || res.status === 'insufficient-drawer' || res.status === 'conflict') {
      return c.json({ success: false, code: res.status, message: res.message || errMsg }, 409);
    }
    return unavailable(c, errMsg);
  }

  // Expense Settings (8)
  app.get('/api/owner/expenses/settings', protectLogin, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.scope?.shopDb) return unauth(c);
    try {
      return c.json({ success: true, data: await readOwnerExpenseSettingsBootstrap(ctx.scope.shopDb) });
    } catch {
      return unavailable(c, 'Expense settings unavailable.');
    }
  });

  app.get('/api/owner/expenses/payees', protectLogin, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.scope?.shopDb) return unauth(c);
    try {
      return c.json({ success: true, data: await readOwnerExpensePayees(ctx.scope.shopDb) });
    } catch {
      return unavailable(c, 'Expense payees unavailable.');
    }
  });

  app.post('/api/owner/expenses/categories', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token || !ctx.scope) return unauth(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      const res = (await addOwnerExpenseCategory(ctx.scope, {
        token: ctx.token,
        payload: body,
      })) as ExpenseFinanceWriteResult;
      return mapRes(c, res, { id: res.id, name: res.name }, 'Category create unavailable.');
    } catch {
      return unavailable(c, 'Category create unavailable.');
    }
  });

  app.post('/api/owner/expenses/categories/update', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token || !ctx.scope) return unauth(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      const res = (await updateOwnerExpenseCategory(ctx.scope, {
        token: ctx.token,
        categoryId: body.categoryId,
        payload: body.payload,
      })) as ExpenseFinanceWriteResult;
      return mapRes(c, res, { id: res.id }, 'Category update unavailable.');
    } catch {
      return unavailable(c, 'Category update unavailable.');
    }
  });

  app.post('/api/owner/expenses/categories/status', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token || !ctx.scope) return unauth(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      const res = (await setOwnerExpenseCategoryStatus(ctx.scope, {
        token: ctx.token,
        categoryId: body.categoryId,
        status: body.status,
      })) as ExpenseFinanceWriteResult;
      return mapRes(c, res, { id: res.id, status: res.itemStatus }, 'Category status unavailable.');
    } catch {
      return unavailable(c, 'Category status unavailable.');
    }
  });

  app.post('/api/owner/expenses/payees', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token || !ctx.scope) return unauth(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      const res = (await addOwnerExpensePayee(ctx.scope, {
        token: ctx.token,
        payload: body,
      })) as ExpenseFinanceWriteResult;
      return mapRes(c, res, { id: res.id, name: res.name }, 'Payee create unavailable.');
    } catch {
      return unavailable(c, 'Payee create unavailable.');
    }
  });

  app.post('/api/owner/expenses/payees/update', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token || !ctx.scope) return unauth(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      const res = (await updateOwnerExpensePayee(ctx.scope, {
        token: ctx.token,
        payeeId: body.payeeId,
        payload: body.payload,
      })) as ExpenseFinanceWriteResult;
      return mapRes(c, res, { id: res.id }, 'Payee update unavailable.');
    } catch {
      return unavailable(c, 'Payee update unavailable.');
    }
  });

  app.post('/api/owner/expenses/payees/status', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token || !ctx.scope) return unauth(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      const res = (await setOwnerExpensePayeeStatus(ctx.scope, {
        token: ctx.token,
        payeeId: body.payeeId,
        status: body.status,
      })) as ExpenseFinanceWriteResult;
      return mapRes(c, res, { id: res.id, status: res.itemStatus }, 'Payee status unavailable.');
    } catch {
      return unavailable(c, 'Payee status unavailable.');
    }
  });

  // Expenses (5)
  app.get('/api/owner/expenses/bootstrap', protectLogin, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.scope?.shopDb) return unauth(c);
    try {
      return c.json({ success: true, data: await readOwnerExpenseBootstrap(ctx.scope.shopDb) });
    } catch {
      return unavailable(c, 'Expense bootstrap unavailable.');
    }
  });

  app.post('/api/owner/expenses', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token || !ctx.scope) return unauth(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      const res = (await addOwnerExpense(ctx.scope, {
        token: ctx.token,
        ownerSubject: ctx.ownerSubject,
        payload: body,
      })) as ExpenseFinanceWriteResult;
      return mapRes(c, res, { expenseId: res.expenseId }, 'Expense save unavailable.');
    } catch {
      return unavailable(c, 'Expense save unavailable.');
    }
  });

  app.post('/api/owner/expenses/ledger', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.scope?.shopDb) return unauth(c);
    const body = await readJson(c);
    try {
      return c.json({ success: true, data: await readOwnerExpenseLedger(ctx.scope.shopDb, body || {}) });
    } catch {
      return unavailable(c, 'Expense ledger unavailable.');
    }
  });

  app.get('/api/owner/expenses/:expenseId', protectLogin, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.scope?.shopDb) return unauth(c);
    try {
      const data = await readOwnerExpenseDetail(ctx.scope.shopDb, c.req.param('expenseId'));
      return data ? c.json({ success: true, data }) : c.notFound();
    } catch (e: unknown) {
      if (e instanceof TypeError) return c.json({ success: false, message: e.message }, 400);
      return unavailable(c, 'Expense detail unavailable.');
    }
  });

  app.post('/api/owner/expenses/update', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token || !ctx.scope) return unauth(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      const res = (await updateOwnerExpense(ctx.scope, {
        token: ctx.token,
        ownerSubject: ctx.ownerSubject,
        expenseId: body.expenseId,
        payload: body.payload,
      })) as ExpenseFinanceWriteResult;
      return mapRes(c, res, { expenseId: res.expenseId }, 'Expense update unavailable.');
    } catch {
      return unavailable(c, 'Expense update unavailable.');
    }
  });

  // Finance Module (6)
  app.get('/api/owner/finance/bootstrap', protectLogin, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.scope?.shopDb) return unauth(c);
    try {
      return c.json({ success: true, data: await readOwnerFinanceBootstrap(ctx.scope.shopDb) });
    } catch {
      return unavailable(c, 'Finance bootstrap unavailable.');
    }
  });

  app.post('/api/owner/finance/persons', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token || !ctx.scope) return unauth(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      const res = (await addOwnerFinancePerson(ctx.scope, {
        token: ctx.token,
        payload: body,
      })) as ExpenseFinanceWriteResult;
      return mapRes(c, res, { id: res.id, name: res.name, roles: res.roles }, 'Finance person create unavailable.');
    } catch {
      return unavailable(c, 'Finance person create unavailable.');
    }
  });

  app.post('/api/owner/finance/persons/update', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token || !ctx.scope) return unauth(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      const res = (await updateOwnerFinancePerson(ctx.scope, {
        token: ctx.token,
        personId: body.personId,
        payload: body.payload,
      })) as ExpenseFinanceWriteResult;
      return mapRes(c, res, { id: res.id }, 'Finance person update unavailable.');
    } catch {
      return unavailable(c, 'Finance person update unavailable.');
    }
  });

  app.post('/api/owner/finance/persons/status', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token || !ctx.scope) return unauth(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      const res = (await setOwnerFinancePersonStatus(ctx.scope, {
        token: ctx.token,
        personId: body.personId,
        status: body.status,
      })) as ExpenseFinanceWriteResult;
      return mapRes(c, res, { id: res.id, status: res.itemStatus }, 'Finance person status unavailable.');
    } catch {
      return unavailable(c, 'Finance person status unavailable.');
    }
  });

  app.post('/api/owner/finance/transactions', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token || !ctx.scope) return unauth(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      const res = (await addOwnerFinanceTransaction(ctx.scope, {
        token: ctx.token,
        ownerSubject: ctx.ownerSubject,
        payload: body,
      })) as ExpenseFinanceWriteResult;
      return mapRes(c, res, { financeId: res.financeId }, 'Finance transaction save unavailable.');
    } catch {
      return unavailable(c, 'Finance transaction save unavailable.');
    }
  });

  app.post('/api/owner/finance/ledger', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.scope?.shopDb) return unauth(c);
    const body = await readJson(c);
    try {
      return c.json({ success: true, data: await readOwnerFinanceLedger(ctx.scope.shopDb, body || {}) });
    } catch {
      return unavailable(c, 'Finance ledger unavailable.');
    }
  });
}
