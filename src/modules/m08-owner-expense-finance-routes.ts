/**
 * M08 (M13-W3b TypeScript): Owner Expenses, Expense Settings & Finance Module HTTP installer.
 * Flag-OFF by default (OWNER_EXPENSE_FINANCE_ENABLED + OWNER_WRITE_GRANTS_ENABLED).
 */
import type {
  HonoRouteAppLike,
  HonoRouteContextLike,
  OwnerRouteInstallerDeps,
} from '../types/worker-env.js';
import { hasStaffModulePermission } from '../auth/m04-staff-rbac-policy.ts';
import { checkShopFeatureEntitlement } from './m14-subscription-guard.ts';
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
} from '../db/m03-owner-expense-finance.ts';

interface ExpenseFinanceWriteResult {
  readonly status?: string;
  readonly code?: string;
  readonly message?: string;
  readonly id?: string;
  readonly name?: string;
  readonly itemStatus?: string;
  readonly expenseId?: string;
  readonly settlementId?: string;
  readonly payeeId?: string;
  readonly totalPaid?: number;
  readonly allocations?: unknown;
  readonly paymentId?: string;
  readonly voidedPaymentIds?: readonly string[];
  readonly affectedExpenses?: unknown;
  readonly paid?: number;
  readonly due?: number;
  readonly roles?: unknown;
  readonly financeId?: string;
  readonly excessPaisa?: number;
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
  const denied = (c: HonoRouteContextLike, code?: string, msg?: string): Response =>
    c.json(
      {
        success: false,
        ...(code ? { code } : {}),
        message: msg || 'Owner Expense/Finance write access denied.',
      },
      403,
    );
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
    if (res.status === 'created' || res.status === 'updated' || res.status === 'replayed') {
      return c.json({ success: true, data: okData }, res.status === 'created' ? 201 : 200);
    }
    if (res.status === 'invalid') {
      return c.json({ success: false, ...(res.code ? { code: res.code } : {}), message: res.message }, 400);
    }
    if (res.status === 'denied') return denied(c, res.code, res.message);
    if (res.status === 'not-found') return c.json({ success: false, message: res.message || 'Record not found.' }, 404);
    if (res.status === 'session-required' || res.status === 'insufficient-drawer' || res.status === 'conflict') {
      return c.json(
        {
          success: false,
          code: res.code || res.status,
          ...(res.excessPaisa !== undefined ? { excessPaisa: res.excessPaisa } : {}),
          message: res.message || errMsg,
        },
        409,
      );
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
      const res = (await addOwnerExpenseCategory(ctx.scope, { token: ctx.token, payload: body })) as ExpenseFinanceWriteResult;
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
      const res = (await addOwnerExpensePayee(ctx.scope, { token: ctx.token, payload: body })) as ExpenseFinanceWriteResult;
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
    if (ctx.isStaff === true && !hasStaffModulePermission(ctx.staffSession, 'expenses', 'add')) {
      return denied(c, 'STAFF_EXPENSE_ADD_DENIED', 'Your role does not have permission to add expenses.');
    }
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      const res = (await addOwnerExpense(ctx.scope, {
        token: ctx.token,
        ownerSubject: ctx.ownerSubject,
        isStaff: ctx.isStaff === true,
        payload: body,
      })) as ExpenseFinanceWriteResult;
      return mapRes(
        c,
        res,
        {
          expenseId: res.expenseId,
          ...(res.paid !== undefined ? { paid: res.paid } : {}),
          ...(res.due !== undefined ? { due: res.due } : {}),
        },
        'Expense save unavailable.',
      );
    } catch {
      return unavailable(c, 'Expense save unavailable.');
    }
  });

  app.post('/api/owner/expenses/pay-due', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token || !ctx.scope) return unauth(c);
    if (ctx.isStaff === true && !hasStaffModulePermission(ctx.staffSession, 'expenses', 'add')) {
      return denied(c, 'STAFF_EXPENSE_PAY_DUE_DENIED', 'Your role does not have permission to settle due expenses.');
    }
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      const res = (await updateOwnerExpense(ctx.scope, {
        token: ctx.token,
        ownerSubject: ctx.ownerSubject,
        isStaff: ctx.isStaff === true,
        expenseId: body.expenseId,
        payload: { ...body, action: 'pay-due' },
      })) as ExpenseFinanceWriteResult;
      return mapRes(
        c,
        res,
        {
          expenseId: res.expenseId,
          settlementId: res.settlementId,
          ...(res.paid !== undefined ? { paid: res.paid } : {}),
          ...(res.due !== undefined ? { due: res.due } : {}),
        },
        'Expense due payment unavailable.',
      );
    } catch {
      return unavailable(c, 'Expense due payment unavailable.');
    }
  });

  async function requireBulkPayeeEntitlement(
    c: HonoRouteContextLike,
    ctx: { readonly scope?: { readonly shopId?: string | null } | null },
  ): Promise<Response | null> {
    if (c.env?.OWNER_PORTAL_ENABLED !== 'true' || !c.env?.CONTROL_DB || !ctx.scope?.shopId) return null;
    const gate = await checkShopFeatureEntitlement(c.env.CONTROL_DB, ctx.scope.shopId, 'expenses.bulk_pay_due');
    if (!gate.allowed) {
      return c.json({ success: false, code: gate.code, message: gate.message }, gate.status);
    }
    return null;
  }

  app.post('/api/owner/expenses/payee-pay-due', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token || !ctx.scope) return unauth(c);
    if (ctx.isStaff === true && !hasStaffModulePermission(ctx.staffSession, 'expenses', 'add')) {
      return denied(c, 'STAFF_EXPENSE_PAY_DUE_DENIED', 'Your role does not have permission to settle due expenses.');
    }
    const planGate = await requireBulkPayeeEntitlement(c, ctx);
    if (planGate) return planGate;
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      const res = (await updateOwnerExpense(ctx.scope, {
        token: ctx.token,
        ownerSubject: ctx.ownerSubject,
        isStaff: ctx.isStaff === true,
        staffSession: ctx.staffSession,
        expenseId: '',
        payload: { ...body, action: 'payee-pay-due' },
      })) as ExpenseFinanceWriteResult;
      return mapRes(
        c,
        res,
        {
          settlementId: res.settlementId,
          payeeId: res.payeeId,
          totalPaid: res.totalPaid,
          allocations: res.allocations || [],
        },
        'Payee bulk due payment unavailable.',
      );
    } catch {
      return unavailable(c, 'Payee bulk due payment unavailable.');
    }
  });

  app.post('/api/owner/expenses/pay-due/void', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token || !ctx.scope) return unauth(c);
    if (ctx.isStaff === true && !hasStaffModulePermission(ctx.staffSession, 'expenses', 'edit')) {
      return denied(c, 'STAFF_EXPENSE_VOID_PAY_DUE_DENIED', 'Your role does not have permission to void expense due payments.');
    }
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    if (body.paymentId || body.scope === 'settlement' || !body.expenseId) {
      const planGate = await requireBulkPayeeEntitlement(c, ctx);
      if (planGate) return planGate;
    }
    try {
      const res = (await updateOwnerExpense(ctx.scope, {
        token: ctx.token,
        ownerSubject: ctx.ownerSubject,
        isStaff: ctx.isStaff === true,
        staffSession: ctx.staffSession,
        expenseId: body.expenseId,
        payload: { ...body, action: 'void-pay-due' },
      })) as ExpenseFinanceWriteResult;
      return mapRes(
        c,
        res,
        {
          ...(res.expenseId ? { expenseId: res.expenseId } : {}),
          settlementId: res.settlementId,
          ...(res.paymentId ? { paymentId: res.paymentId } : {}),
          ...(res.voidedPaymentIds ? { voidedPaymentIds: res.voidedPaymentIds } : {}),
          ...(res.affectedExpenses ? { affectedExpenses: res.affectedExpenses } : {}),
          ...(res.paid !== undefined ? { paid: res.paid } : {}),
          ...(res.due !== undefined ? { due: res.due } : {}),
        },
        'Expense due payment void unavailable.',
      );
    } catch {
      return unavailable(c, 'Expense due payment void unavailable.');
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
    if (ctx.isStaff === true && !hasStaffModulePermission(ctx.staffSession, 'expenses', 'edit')) {
      return denied(c, 'STAFF_EXPENSE_EDIT_DENIED', 'Your role does not have permission to edit expenses.');
    }
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    const updatePayload =
      body.payload && typeof body.payload === 'object' && !Array.isArray(body.payload)
        ? { ...(body.payload as Record<string, unknown>), action: 'update' }
        : body.payload;
    try {
      const res = (await updateOwnerExpense(ctx.scope, {
        token: ctx.token,
        ownerSubject: ctx.ownerSubject,
        isStaff: ctx.isStaff === true,
        staffSession: ctx.staffSession,
        expenseId: body.expenseId,
        payload: updatePayload,
      })) as ExpenseFinanceWriteResult;
      return mapRes(
        c,
        res,
        {
          expenseId: res.expenseId,
          ...(res.paid !== undefined ? { paid: res.paid } : {}),
          ...(res.due !== undefined ? { due: res.due } : {}),
        },
        'Expense update unavailable.',
      );
    } catch {
      return unavailable(c, 'Expense update unavailable.');
    }
  });

  // Finance Module (8: bootstrap, persons CRUD, transactions create/update/reverse, ledger)
  async function requireFinanceLoansEntitlement(
    c: HonoRouteContextLike,
    ctx: { readonly scope?: { readonly shopId?: string | null; readonly shopDb?: unknown } | null },
    roleType: unknown,
    financeId?: unknown,
  ): Promise<Response | null> {
    if (c.env?.OWNER_PORTAL_ENABLED !== 'true' || !c.env?.CONTROL_DB || !ctx.scope?.shopId) return null;
    const requestedRole = typeof roleType === 'string' ? roleType.trim() : '';
    let existingRole = '';
    if (typeof financeId === 'string' && financeId.trim() && ctx.scope.shopDb) {
      const db = ctx.scope.shopDb as {
        prepare(sql: string): { bind(...args: unknown[]): { first<T>(): Promise<T | null> } };
      };
      try {
        const row = await db
          .prepare('SELECT role_type FROM owner_finance_transactions WHERE finance_id = ? LIMIT 1')
          .bind(financeId.trim())
          .first<{ readonly role_type?: string }>();
        existingRole = String(row?.role_type || '').trim();
      } catch {
        existingRole = '';
      }
    }
    const touchesLoan =
      requestedRole === 'Lender' ||
      requestedRole === 'Borrower' ||
      existingRole === 'Lender' ||
      existingRole === 'Borrower';
    if (!touchesLoan) return null;
    const gate = await checkShopFeatureEntitlement(c.env.CONTROL_DB, ctx.scope.shopId, 'finance.loans');
    if (!gate.allowed) {
      return c.json({ success: false, code: gate.code, message: gate.message }, gate.status);
    }
    return null;
  }

  app.get('/api/owner/finance/bootstrap', protectLogin, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.scope?.shopDb) return unauth(c);
    if (ctx.isStaff === true && !hasStaffModulePermission(ctx.staffSession, 'finance', 'view')) {
      return denied(c, 'STAFF_FINANCE_VIEW_DENIED', 'Your role does not have permission to view Finance.');
    }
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
    if (ctx.isStaff === true && !hasStaffModulePermission(ctx.staffSession, 'finance', 'add')) {
      return denied(c, 'STAFF_FINANCE_ADD_DENIED', 'Your role does not have permission to add Finance people.');
    }
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      const res = (await addOwnerFinancePerson(ctx.scope, { token: ctx.token, payload: body })) as ExpenseFinanceWriteResult;
      return mapRes(c, res, { id: res.id, name: res.name, roles: res.roles }, 'Finance person create unavailable.');
    } catch {
      return unavailable(c, 'Finance person create unavailable.');
    }
  });

  app.post('/api/owner/finance/persons/update', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token || !ctx.scope) return unauth(c);
    if (ctx.isStaff === true && !hasStaffModulePermission(ctx.staffSession, 'finance', 'edit')) {
      return denied(c, 'STAFF_FINANCE_EDIT_DENIED', 'Your role does not have permission to update Finance people.');
    }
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
    if (ctx.isStaff === true && !hasStaffModulePermission(ctx.staffSession, 'finance', 'edit')) {
      return denied(c, 'STAFF_FINANCE_EDIT_DENIED', 'Your role does not have permission to change Finance person status.');
    }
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
    if (ctx.isStaff === true && !hasStaffModulePermission(ctx.staffSession, 'finance', 'add')) {
      return denied(c, 'STAFF_FINANCE_ADD_DENIED', 'Your role does not have permission to record Finance transactions.');
    }
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    const planGate = await requireFinanceLoansEntitlement(c, ctx, body.roleType);
    if (planGate) return planGate;
    try {
      const res = (await addOwnerFinanceTransaction(ctx.scope, {
        token: ctx.token,
        ownerSubject: ctx.ownerSubject,
        isStaff: ctx.isStaff === true,
        staffSession: ctx.staffSession,
        payload: { ...body, action: 'create' },
      })) as ExpenseFinanceWriteResult;
      return mapRes(c, res, { financeId: res.financeId }, 'Finance transaction save unavailable.');
    } catch {
      return unavailable(c, 'Finance transaction save unavailable.');
    }
  });

  app.post('/api/owner/finance/transactions/update', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token || !ctx.scope) return unauth(c);
    if (ctx.isStaff === true && !hasStaffModulePermission(ctx.staffSession, 'finance', 'edit')) {
      return denied(c, 'STAFF_FINANCE_EDIT_DENIED', 'Your role does not have permission to edit Finance transactions.');
    }
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    const planGate = await requireFinanceLoansEntitlement(c, ctx, body.roleType, body.financeId);
    if (planGate) return planGate;
    try {
      const res = (await addOwnerFinanceTransaction(ctx.scope, {
        token: ctx.token,
        ownerSubject: ctx.ownerSubject,
        isStaff: ctx.isStaff === true,
        staffSession: ctx.staffSession,
        payload: { ...body, action: 'update' },
      })) as ExpenseFinanceWriteResult;
      return mapRes(c, res, { financeId: res.financeId }, 'Finance transaction update unavailable.');
    } catch {
      return unavailable(c, 'Finance transaction update unavailable.');
    }
  });

  app.post('/api/owner/finance/transactions/reverse', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token || !ctx.scope) return unauth(c);
    if (ctx.isStaff === true && !hasStaffModulePermission(ctx.staffSession, 'finance', 'delete')) {
      return denied(c, 'STAFF_FINANCE_DELETE_DENIED', 'Your role does not have permission to reverse Finance transactions.');
    }
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    const planGate = await requireFinanceLoansEntitlement(c, ctx, body.roleType, body.financeId);
    if (planGate) return planGate;
    try {
      const res = (await addOwnerFinanceTransaction(ctx.scope, {
        token: ctx.token,
        ownerSubject: ctx.ownerSubject,
        isStaff: ctx.isStaff === true,
        staffSession: ctx.staffSession,
        payload: { ...body, action: 'reverse' },
      })) as ExpenseFinanceWriteResult;
      return mapRes(c, res, { financeId: res.financeId, status: 'Cancelled' }, 'Finance transaction reversal unavailable.');
    } catch {
      return unavailable(c, 'Finance transaction reversal unavailable.');
    }
  });

  app.post('/api/owner/finance/ledger', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.scope?.shopDb) return unauth(c);
    if (ctx.isStaff === true && !hasStaffModulePermission(ctx.staffSession, 'finance', 'view')) {
      return denied(c, 'STAFF_FINANCE_VIEW_DENIED', 'Your role does not have permission to view Finance ledger.');
    }
    const body = await readJson(c);
    try {
      return c.json({ success: true, data: await readOwnerFinanceLedger(ctx.scope.shopDb, body || {}) });
    } catch {
      return unavailable(c, 'Finance ledger unavailable.');
    }
  });
}
