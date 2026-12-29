/**
 * M07 (M13-W4 TypeScript): Owner Purchase Returns, Sales/Purchase Edits & Full Sales Returns HTTP installer.
 * Flag-OFF by default (OWNER_RETURNS_EDITS_ENABLED + OWNER_WRITE_GRANTS_ENABLED).
 */
import type {
  HonoRouteAppLike,
  HonoRouteContextLike,
  OwnerRouteInstallerDeps,
} from '../types/worker-env.js';
import {
  readOwnerPurchaseForUpdate,
  updateOwnerPurchase,
  searchOwnerPurchasesForReturn,
  readOwnerPurchaseForReturn,
  completeOwnerPurchaseReturn,
  deleteOwnerPurchaseReturn,
  readOwnerPurchaseReturnHistory,
  readOwnerPurchaseReturnDetail,
  readOwnerSaleForUpdate,
  updateOwnerSale,
  searchOwnerCustomersForReturn,
  readOwnerCustomerInvoicesForReturn,
  completeOwnerReturnBatch,
  readOwnerReturnHistory,
  readOwnerReturnDetail,
  readOwnerReturnBatchDetail,
  updateOwnerSalesReturn,
  deleteOwnerSalesReturn,
} from '../db/m03-owner-returns-edits.ts';
import {
  listOwnerVendorReplacements,
  collectOwnerVendorReplacement,
} from '../db/m06-sales-returns-delivery-engine.ts';
import { evaluateStaffDeleteWindow } from '../auth/m04-staff-rbac-policy.ts';
import { dhakaTodayIso } from '../db/m03-owner-dhaka-date.ts';

interface ReturnsEditsWriteResult {
  readonly status?: string;
  readonly code?: string;
  readonly message?: string;
  readonly cautions?: unknown;
  readonly match?: unknown;
  readonly returnBatchIds?: unknown;
  readonly lockedProductIds?: unknown;
  readonly purchaseId?: string;
  readonly invoiceId?: string;
  readonly logId?: string;
  readonly customerId?: string;
  readonly createdCustomer?: boolean;
  readonly addedCustomerRole?: boolean;
  readonly total?: number;
  readonly paid?: number;
  readonly due?: number;
  readonly excessAdvance?: number;
  readonly cashDelta?: number;
  readonly returnId?: string;
  readonly deleteId?: string;
  readonly batchId?: string;
  readonly totalAmount?: number;
  readonly invoiceIds?: unknown;
  readonly dueReduced?: number;
  readonly excessRefund?: number;
  readonly deliveryDeduction?: number;
  readonly version?: number;
  readonly oversoldShortfalls?: unknown;
  readonly customerDueShortfall?: number;
}

export function registerOwnerReturnsEditsRoutes(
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
    c.env?.OWNER_RETURNS_EDITS_ENABLED === 'true' &&
    c.env?.OWNER_WRITE_GRANTS_ENABLED === 'true';
  const unauth = (c: HonoRouteContextLike): Response =>
    c.json({ success: false, message: 'Owner session required.' }, 401);
  const denied = (c: HonoRouteContextLike): Response =>
    c.json({ success: false, message: 'Owner edit/return access denied.' }, 403);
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
    res: ReturnsEditsWriteResult,
    okData: Record<string, unknown>,
    errMsg: string,
  ): Response {
    if (res.status && ['created', 'updated', 'deleted', 'replayed', 'collected'].includes(res.status)) {
      return c.json({ success: true, data: okData }, res.status === 'created' ? 201 : 200);
    }
    if (res.status === 'invalid') {
      return c.json(
        { success: false, ...(res.code ? { code: res.code } : {}), message: res.message },
        400,
      );
    }
    if (res.status === 'customer-required') {
      return c.json({ success: false, code: 'customer-required', message: res.message }, 400);
    }
    if (res.status === 'duplicate-phone') {
      return c.json({ success: false, code: 'duplicate-phone', match: res.match, message: res.message }, 409);
    }
    if (res.status === 'denied') return denied(c);
    if (res.status === 'not-found') return c.json({ success: false, message: 'Record not found.' }, 404);
    if (res.status === 'caution-required') {
      return c.json({
        success: false,
        code: 'caution-required',
        requiresConfirmation: true,
        cautions: res.cautions || [],
        message: res.message || 'Caution confirmation required.',
      }, 409);
    }
    if (res.status === 'session-required' || res.status === 'insufficient-drawer' || res.status === 'conflict' || res.status === 'insufficient-stock') {
      return c.json({
        success: false,
        code: res.code || res.status,
        ...(res.returnBatchIds ? { returnBatchIds: res.returnBatchIds } : {}),
        ...(res.lockedProductIds ? { lockedProductIds: res.lockedProductIds } : {}),
        message: res.message || 'Conflict.',
      }, 409);
    }
    return unavailable(c, errMsg);
  }

  // Purchase Edits (2)
  app.get('/api/owner/purchases/:purchaseId/for-update', protectLogin, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.scope?.shopDb) return unauth(c);
    try {
      const data = await readOwnerPurchaseForUpdate(ctx.scope.shopDb, c.req.param('purchaseId'));
      return data ? c.json({ success: true, data }) : c.notFound();
    } catch (e: unknown) {
      if (e instanceof TypeError) return c.json({ success: false, message: e.message }, 400);
      return unavailable(c, 'Purchase edit data unavailable.');
    }
  });

  app.post('/api/owner/purchases/update', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token || !ctx.scope) return unauth(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      const res = (await updateOwnerPurchase(ctx.scope, {
        token: ctx.token,
        ownerSubject: ctx.ownerSubject,
        purchaseId: body.purchaseId,
        payload: body.payload,
      })) as ReturnsEditsWriteResult;
      return mapRes(c, res, { purchaseId: res.purchaseId, logId: res.logId }, 'Purchase update unavailable.');
    } catch {
      return unavailable(c, 'Purchase update unavailable.');
    }
  });

  // Purchase Returns (6)
  app.post('/api/owner/purchase-returns/search', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.scope?.shopDb) return unauth(c);
    const body = await readJson(c);
    try {
      return c.json({ success: true, data: await searchOwnerPurchasesForReturn(ctx.scope.shopDb, (body?.query || '') as string) });
    } catch {
      return unavailable(c, 'Purchase return search unavailable.');
    }
  });

  app.get('/api/owner/purchase-returns/purchase/:purchaseId', protectLogin, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.scope?.shopDb) return unauth(c);
    try {
      const data = await readOwnerPurchaseForReturn(ctx.scope.shopDb, c.req.param('purchaseId'));
      return data ? c.json({ success: true, data }) : c.notFound();
    } catch (e: unknown) {
      if (e instanceof TypeError) return c.json({ success: false, message: e.message }, 400);
      return unavailable(c, 'Purchase return data unavailable.');
    }
  });

  app.post('/api/owner/purchase-returns', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token || !ctx.scope) return unauth(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      const res = (await completeOwnerPurchaseReturn(ctx.scope, {
        token: ctx.token,
        ownerSubject: ctx.ownerSubject,
        payload: body,
      })) as ReturnsEditsWriteResult;
      return mapRes(
        c,
        res,
        {
          returnId: res.returnId,
          purchaseId: res.purchaseId,
          totalAmount: res.totalAmount,
          cautions: res.cautions || [],
        },
        'Purchase return unavailable.',
      );
    } catch {
      return unavailable(c, 'Purchase return unavailable.');
    }
  });

  app.post('/api/owner/purchase-returns/delete', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token || !ctx.scope?.shopDb) return unauth(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      if (ctx.isStaff === true && ctx.staffSession && typeof body.returnId === 'string' && body.returnId.trim()) {
        const prRow = await ctx.scope.shopDb.prepare(
          'SELECT return_date FROM owner_purchase_returns WHERE return_id = ? LIMIT 1',
        ).bind(body.returnId.trim()).first<{ readonly return_date?: string }>().catch(() => null);
        if (prRow?.return_date) {
          const win = evaluateStaffDeleteWindow(ctx.staffSession, 'purchases', prRow.return_date, dhakaTodayIso());
          if (!win.allowed) {
            return c.json({
              success: false,
              code: 'STAFF_DELETE_WINDOW_DENIED',
              message: 'Your role cannot delete a purchase return outside the configured delete window.',
            }, 403);
          }
        }
      }
      const res = (await deleteOwnerPurchaseReturn(ctx.scope, {
        token: ctx.token,
        ownerSubject: ctx.ownerSubject,
        returnId: body.returnId,
        reason: (body.reason || '') as string,
      })) as ReturnsEditsWriteResult;
      return mapRes(
        c,
        res,
        { deleteId: res.deleteId, returnId: res.returnId },
        'Purchase return delete unavailable.',
      );
    } catch {
      return unavailable(c, 'Purchase return delete unavailable.');
    }
  });

  app.get('/api/owner/purchase-returns', protectLogin, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.scope?.shopDb) return unauth(c);
    try {
      return c.json({ success: true, data: await readOwnerPurchaseReturnHistory(ctx.scope.shopDb) });
    } catch {
      return unavailable(c, 'Purchase return history unavailable.');
    }
  });

  app.get('/api/owner/purchase-returns/:returnId', protectLogin, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.scope?.shopDb) return unauth(c);
    try {
      const data = await readOwnerPurchaseReturnDetail(ctx.scope.shopDb, c.req.param('returnId'));
      return data ? c.json({ success: true, data }) : c.notFound();
    } catch (e: unknown) {
      if (e instanceof TypeError) return c.json({ success: false, message: e.message }, 400);
      return unavailable(c, 'Purchase return detail unavailable.');
    }
  });

  // Sale Edits (2)
  app.get('/api/owner/sales/:invoiceId/for-update', protectLogin, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.scope?.shopDb) return unauth(c);
    try {
      const data = await readOwnerSaleForUpdate(ctx.scope.shopDb, c.req.param('invoiceId'));
      return data ? c.json({ success: true, data }) : c.notFound();
    } catch (e: unknown) {
      if (e instanceof TypeError) return c.json({ success: false, message: e.message }, 400);
      return unavailable(c, 'Sale edit data unavailable.');
    }
  });

  app.post('/api/owner/sales/update', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token || !ctx.scope) return unauth(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      const res = (await updateOwnerSale(ctx.scope, {
        token: ctx.token,
        ownerSubject: ctx.ownerSubject,
        isStaff: ctx.isStaff === true,
        invoiceId: body.invoiceId,
        payload: body.payload,
      })) as ReturnsEditsWriteResult;
      return mapRes(
        c,
        res,
        {
          invoiceId: res.invoiceId,
          logId: res.logId,
          ...(res.customerId !== undefined ? { customerId: res.customerId } : {}),
          ...(res.createdCustomer !== undefined ? { createdCustomer: res.createdCustomer } : {}),
          ...(res.addedCustomerRole !== undefined ? { addedCustomerRole: res.addedCustomerRole } : {}),
          ...(res.total !== undefined ? { total: res.total, paid: res.paid, due: res.due, excessAdvance: res.excessAdvance, cashDelta: res.cashDelta } : {}),
        },
        'Sale update unavailable.',
      );
    } catch {
      return unavailable(c, 'Sale update unavailable.');
    }
  });

  // Full Sales Returns (9)
  app.post('/api/owner/returns/search-customers', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.scope?.shopDb) return unauth(c);
    const body = await readJson(c);
    try {
      return c.json({ success: true, data: await searchOwnerCustomersForReturn(ctx.scope.shopDb, (body?.query || '') as string) });
    } catch {
      return unavailable(c, 'Customer return search unavailable.');
    }
  });

  app.get('/api/owner/returns/customers/:customerId/invoices', protectLogin, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.scope?.shopDb) return unauth(c);
    try {
      return c.json({
        success: true,
        data: await readOwnerCustomerInvoicesForReturn(ctx.scope.shopDb, c.req.param('customerId')),
      });
    } catch (e: unknown) {
      if (e instanceof TypeError) return c.json({ success: false, message: e.message }, 400);
      return unavailable(c, 'Customer return invoices unavailable.');
    }
  });

  app.post('/api/owner/returns/batch', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token || !ctx.scope) return unauth(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      const res = (await completeOwnerReturnBatch(ctx.scope, {
        token: ctx.token,
        ownerSubject: ctx.ownerSubject,
        payload: body,
      })) as ReturnsEditsWriteResult;
      if (res.status === 'caution-required') {
        return c.json({
          success: false,
          code: 'caution-required',
          cautions: res.cautions,
          message: res.message,
        }, 409);
      }
      return mapRes(
        c,
        res,
        {
          batchId: res.batchId,
          totalAmount: res.totalAmount,
          invoiceIds: res.invoiceIds,
          cautions: res.cautions,
          ...(res.dueReduced !== undefined ? { dueReduced: res.dueReduced } : {}),
          ...(res.excessRefund !== undefined ? { excessRefund: res.excessRefund } : {}),
          ...(res.deliveryDeduction !== undefined ? { deliveryDeduction: res.deliveryDeduction } : {}),
        },
        'Batch return unavailable.',
      );
    } catch {
      return unavailable(c, 'Batch return unavailable.');
    }
  });

  app.get('/api/owner/returns/history', protectLogin, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.scope?.shopDb) return unauth(c);
    try {
      return c.json({ success: true, data: await readOwnerReturnHistory(ctx.scope.shopDb) });
    } catch {
      return unavailable(c, 'Return history unavailable.');
    }
  });

  // Pending Vendor Replacements (S14)
  app.get('/api/owner/returns/vendor-replacements', protectLogin, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.scope?.shopDb) return unauth(c);
    try {
      const items = await listOwnerVendorReplacements(ctx.scope.shopDb);
      return c.json({ success: true, data: { replacements: items } });
    } catch {
      return unavailable(c, 'Vendor replacements unavailable.');
    }
  });

  app.post('/api/owner/returns/vendor-replacements/collect', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token || !ctx.scope) return unauth(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      const res = (await collectOwnerVendorReplacement(ctx.scope, {
        token: ctx.token,
        ownerSubject: ctx.ownerSubject,
        isStaff: ctx.isStaff === true,
        replacementId: body.replacementId,
        operationId: body.operationId,
        notes: body.notes,
      })) as ReturnsEditsWriteResult;
      return mapRes(c, res, res as Record<string, unknown>, 'Vendor replacement collection unavailable.');
    } catch {
      return unavailable(c, 'Vendor replacement collection unavailable.');
    }
  });

  app.get('/api/owner/returns/batches/:batchId', protectLogin, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.scope?.shopDb) return unauth(c);
    try {
      const data = await readOwnerReturnBatchDetail(ctx.scope.shopDb, c.req.param('batchId'));
      return data ? c.json({ success: true, data }) : c.notFound();
    } catch (e: unknown) {
      if (e instanceof TypeError) return c.json({ success: false, message: e.message }, 400);
      return unavailable(c, 'Return batch detail unavailable.');
    }
  });

  app.get('/api/owner/returns/:returnId/for-edit', protectLogin, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.scope?.shopDb) return unauth(c);
    try {
      const data = await readOwnerReturnDetail(ctx.scope.shopDb, c.req.param('returnId'));
      return data ? c.json({ success: true, data }) : c.notFound();
    } catch (e: unknown) {
      if (e instanceof TypeError) return c.json({ success: false, message: e.message }, 400);
      return unavailable(c, 'Return edit data unavailable.');
    }
  });

  app.get('/api/owner/returns/:returnId', protectLogin, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.scope?.shopDb) return unauth(c);
    try {
      const data = await readOwnerReturnDetail(ctx.scope.shopDb, c.req.param('returnId'));
      return data ? c.json({ success: true, data }) : c.notFound();
    } catch (e: unknown) {
      if (e instanceof TypeError) return c.json({ success: false, message: e.message }, 400);
      return unavailable(c, 'Return detail unavailable.');
    }
  });

  app.post('/api/owner/returns/update', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token || !ctx.scope) return unauth(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      const res = (await updateOwnerSalesReturn(ctx.scope, {
        token: ctx.token,
        ownerSubject: ctx.ownerSubject,
        payload: body,
      })) as ReturnsEditsWriteResult;
      return mapRes(
        c,
        res,
        {
          returnId: res.returnId,
          logId: res.logId,
          ...(res.version !== undefined ? { version: res.version } : {}),
          ...(res.totalAmount !== undefined ? { totalAmount: res.totalAmount } : {}),
          ...(res.oversoldShortfalls !== undefined ? { oversoldShortfalls: res.oversoldShortfalls } : {}),
          ...(res.customerDueShortfall !== undefined ? { customerDueShortfall: res.customerDueShortfall } : {}),
        },
        'Sales return update unavailable.',
      );
    } catch {
      return unavailable(c, 'Sales return update unavailable.');
    }
  });

  app.post('/api/owner/returns/delete', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token || !ctx.scope?.shopDb) return unauth(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      if (ctx.isStaff === true && ctx.staffSession && typeof body.returnId === 'string' && body.returnId.trim()) {
        const rbRow = await ctx.scope.shopDb.prepare(
          'SELECT return_date FROM owner_return_batches WHERE batch_id = ? LIMIT 1',
        ).bind(body.returnId.trim()).first<{ readonly return_date?: string }>().catch(() => null);
        if (rbRow?.return_date) {
          const win = evaluateStaffDeleteWindow(ctx.staffSession, 'returns', rbRow.return_date, dhakaTodayIso());
          if (!win.allowed) {
            return c.json({
              success: false,
              code: 'STAFF_DELETE_WINDOW_DENIED',
              message: 'Your role cannot delete a sales return outside the configured delete window.',
            }, 403);
          }
        }
      }
      const res = (await deleteOwnerSalesReturn(ctx.scope, {
        token: ctx.token,
        ownerSubject: ctx.ownerSubject,
        returnId: body.returnId,
        reason: body.reason as string | undefined,
      })) as ReturnsEditsWriteResult;
      return mapRes(
        c,
        res,
        {
          returnId: res.returnId,
          deleted: true,
          logId: res.logId,
          ...(res.oversoldShortfalls !== undefined ? { oversoldShortfalls: res.oversoldShortfalls } : {}),
          ...(res.customerDueShortfall !== undefined ? { customerDueShortfall: res.customerDueShortfall } : {}),
        },
        'Sales return delete unavailable.',
      );
    } catch {
      return unavailable(c, 'Sales return delete unavailable.');
    }
  });
}
