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
import {
  canStaffViewCost,
  checkPostingLockDate,
  evaluateSalesDiscountAndPriceCaps,
  evaluateSalesStaffTimeWindow,
  filterRowsByStaffViewWindow,
  isOwnerBypassContext,
  recordLockDateOverrideAudit,
  stripCostAndProfitFields,
} from '../db/m06-sales-guardrails.ts';
import {
  canStaffViewPurchaseCost,
  checkPurchasePostingLockDate,
  evaluatePurchaseStaffTimeWindow,
  filterPurchaseRowsByStaffViewWindow,
  stripPurchaseCostsForStaff,
} from '../db/m05-purchase-guardrails.ts';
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
    if (res.status === 'disabled') {
      return c.json({ success: false, code: res.code || 'FEATURE_DISABLED', message: res.message }, 403);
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
      if (!data) return c.notFound();
      if (!isOwnerBypassContext(ctx)) {
        const purDate = String(
          (data as Record<string, unknown>).purchaseDate || (data as Record<string, unknown>).date || '',
        );
        if (purDate) {
          const win = evaluatePurchaseStaffTimeWindow(ctx, 'purchases', 'edit', purDate, dhakaTodayIso());
          if (!win.allowed) {
            return c.json({
              success: false,
              code: win.code || 'STAFF_EDIT_WINDOW_DENIED',
              message: 'Your role cannot edit a purchase outside the configured edit window.',
            }, 403);
          }
        }
      }
      const safeData = canStaffViewPurchaseCost(ctx) ? data : stripPurchaseCostsForStaff(data);
      return c.json({ success: true, data: safeData });
    } catch (e: unknown) {
      if (e instanceof TypeError) return c.json({ success: false, message: e.message }, 400);
      return unavailable(c, 'Purchase edit data unavailable.');
    }
  });

  app.post('/api/owner/purchases/update', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token || !ctx.scope?.shopDb) return unauth(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      const purchaseId = typeof body.purchaseId === 'string' ? body.purchaseId.trim() : '';
      const innerPayload =
        body.payload && typeof body.payload === 'object' && !Array.isArray(body.payload)
          ? (body.payload as Record<string, unknown>)
          : {};
      let lockCheck: Awaited<ReturnType<typeof checkPurchasePostingLockDate>> = { allowed: true };
      if (purchaseId) {
        let existingPurDate = '';
        if (/^PUR-V2-[A-Za-z0-9_-]{3,40}$/.test(purchaseId)) {
          const purRow = await ctx.scope.shopDb
            .prepare('SELECT purchase_date FROM owner_v2_purchases WHERE purchase_id = ? LIMIT 1')
            .bind(purchaseId)
            .first<{ readonly purchase_date?: string }>()
            .catch(() => null);
          existingPurDate = String(purRow?.purchase_date || '');
        } else {
          const mV1 = purchaseId.match(/^PUR-0*(\d{1,12})$/);
          if (mV1) {
            const purRow = await ctx.scope.shopDb
              .prepare('SELECT purchase_date FROM owner_mvp_purchase_receipts WHERE sequence = ? LIMIT 1')
              .bind(Number(mV1[1]))
              .first<{ readonly purchase_date?: string }>()
              .catch(() => null);
            existingPurDate = String(purRow?.purchase_date || '');
          }
        }
        if (existingPurDate) {
          if (!isOwnerBypassContext(ctx)) {
            const win = evaluatePurchaseStaffTimeWindow(ctx, 'purchases', 'edit', existingPurDate, dhakaTodayIso());
            if (!win.allowed) {
              return c.json({
                success: false,
                code: win.code || 'STAFF_EDIT_WINDOW_DENIED',
                message: 'Your role cannot edit a purchase outside the configured edit window.',
              }, 403);
            }
          }
          lockCheck = await checkPurchasePostingLockDate(ctx.scope.shopDb, ctx, existingPurDate, body);
          if (!lockCheck.allowed) {
            return c.json(
              { success: false, code: lockCheck.code, message: lockCheck.message },
              lockCheck.status,
            );
          }
        }
      }
      const incomingPurDate =
        typeof innerPayload.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(innerPayload.date)
          ? innerPayload.date
          : typeof innerPayload.purchaseDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(innerPayload.purchaseDate)
            ? innerPayload.purchaseDate
            : '';
      if (incomingPurDate) {
        if (!isOwnerBypassContext(ctx)) {
          const newDateWin = evaluatePurchaseStaffTimeWindow(ctx, 'purchases', 'edit', incomingPurDate, dhakaTodayIso());
          if (!newDateWin.allowed) {
            return c.json({
              success: false,
              code: newDateWin.code || 'STAFF_EDIT_WINDOW_DENIED',
              message: 'Your role cannot backdate a purchase outside the configured edit window.',
            }, 403);
          }
        }
        const newDateLock = await checkPurchasePostingLockDate(ctx.scope.shopDb, ctx, incomingPurDate, body);
        if (!newDateLock.allowed) {
          return c.json(
            { success: false, code: newDateLock.code, message: newDateLock.message },
            newDateLock.status,
          );
        }
        if (newDateLock.overrideAudit) lockCheck = newDateLock;
      }
      const res = (await updateOwnerPurchase(ctx.scope, {
        token: ctx.token,
        ownerSubject: ctx.ownerSubject,
        isStaff: ctx.isStaff === true,
        purchaseId: body.purchaseId,
        expectedVersion: body.expectedVersion,
        payload: body.payload,
      })) as ReturnsEditsWriteResult & { readonly extraCostTotal?: number };
      if (res.status === 'updated' && lockCheck.overrideAudit) {
        await recordLockDateOverrideAudit(ctx.scope, ctx, {
          sourceModule: 'purchases_v2',
          referenceId: String(res.purchaseId || purchaseId || 'purchase-edit'),
          override: lockCheck.overrideAudit,
        });
      }
      const okData = {
        purchaseId: res.purchaseId,
        logId: res.logId,
        ...(res.version !== undefined ? { version: res.version } : {}),
        ...(res.extraCostTotal !== undefined ? { extraCostTotal: res.extraCostTotal } : {}),
      };
      return mapRes(
        c,
        res,
        canStaffViewPurchaseCost(ctx) ? okData : stripPurchaseCostsForStaff(okData),
        'Purchase update unavailable.',
      );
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
      const raw = await searchOwnerPurchasesForReturn(ctx.scope.shopDb, (body?.query || '') as string);
      const visible = Array.isArray(raw)
        ? filterPurchaseRowsByStaffViewWindow(
            ctx,
            'purchaseReturns',
            raw,
            (r) => {
              const rec = r as Record<string, unknown>;
              return String(rec.date || rec.purchaseDate || rec['Date'] || '');
            },
            dhakaTodayIso(),
          )
        : raw;
      const safe = canStaffViewPurchaseCost(ctx) ? visible : stripPurchaseCostsForStaff(visible);
      return c.json({ success: true, data: safe });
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
      if (!data) return c.notFound();
      if (!isOwnerBypassContext(ctx)) {
        const purDate = String(
          (data as Record<string, unknown>).date || (data as Record<string, unknown>).purchaseDate || '',
        );
        if (purDate) {
          const win = evaluatePurchaseStaffTimeWindow(ctx, 'purchaseReturns', 'view', purDate, dhakaTodayIso());
          if (!win.allowed) {
            return c.json({
              success: false,
              code: win.code || 'STAFF_VIEW_WINDOW_DENIED',
              message: 'Your role cannot view a purchase outside the configured view window.',
            }, 403);
          }
        }
      }
      const safe = canStaffViewPurchaseCost(ctx) ? data : stripPurchaseCostsForStaff(data);
      return c.json({ success: true, data: safe });
    } catch (e: unknown) {
      if (e instanceof TypeError) return c.json({ success: false, message: e.message }, 400);
      return unavailable(c, 'Purchase return data unavailable.');
    }
  });

  app.post('/api/owner/purchase-returns', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token || !ctx.scope?.shopDb) return unauth(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      const retDate =
        typeof body.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.date)
          ? body.date
          : dhakaTodayIso();
      const lockCheck = await checkPurchasePostingLockDate(ctx.scope.shopDb, ctx, retDate, body);
      if (!lockCheck.allowed) {
        return c.json(
          { success: false, code: lockCheck.code, message: lockCheck.message },
          lockCheck.status,
        );
      }
      const res = (await completeOwnerPurchaseReturn(ctx.scope, {
        token: ctx.token,
        ownerSubject: ctx.ownerSubject,
        payload: body,
      })) as ReturnsEditsWriteResult & {
        readonly supplierInvoiceCredit?: number;
        readonly landedCostReversed?: number;
      };
      if (res.status === 'created' && lockCheck.overrideAudit) {
        await recordLockDateOverrideAudit(ctx.scope, ctx, {
          sourceModule: 'purchase_returns',
          referenceId: String(res.returnId || 'purchase-return'),
          override: lockCheck.overrideAudit,
        });
      }
      const okData = {
        returnId: res.returnId,
        purchaseId: res.purchaseId,
        totalAmount: res.totalAmount,
        cautions: res.cautions || [],
        ...(res.dueReduced !== undefined ? { dueReduced: res.dueReduced } : {}),
        ...(res.excessRefund !== undefined ? { excessRefund: res.excessRefund } : {}),
        ...(res.supplierInvoiceCredit !== undefined ? { supplierInvoiceCredit: res.supplierInvoiceCredit } : {}),
        ...(res.landedCostReversed !== undefined ? { landedCostReversed: res.landedCostReversed } : {}),
      };
      return mapRes(
        c,
        res,
        canStaffViewPurchaseCost(ctx) ? okData : stripPurchaseCostsForStaff(okData),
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
      let lockCheck: Awaited<ReturnType<typeof checkPurchasePostingLockDate>> = { allowed: true };
      const retId = typeof body.returnId === 'string' ? body.returnId.trim() : '';
      if (retId) {
        const prRow = await ctx.scope.shopDb.prepare(
          'SELECT return_date FROM owner_purchase_returns WHERE return_id = ? LIMIT 1',
        ).bind(retId).first<{ readonly return_date?: string }>().catch(() => null);
        if (prRow?.return_date) {
          if (!isOwnerBypassContext(ctx)) {
            const win = evaluatePurchaseStaffTimeWindow(ctx, 'purchaseReturns', 'delete', prRow.return_date, dhakaTodayIso());
            if (!win.allowed) {
              return c.json({
                success: false,
                code: win.code || 'STAFF_DELETE_WINDOW_DENIED',
                message: 'Your role cannot delete a purchase return outside the configured delete window.',
              }, 403);
            }
          }
          lockCheck = await checkPurchasePostingLockDate(ctx.scope.shopDb, ctx, prRow.return_date, body);
          if (!lockCheck.allowed) {
            return c.json(
              { success: false, code: lockCheck.code, message: lockCheck.message },
              lockCheck.status,
            );
          }
        }
      }
      const res = (await deleteOwnerPurchaseReturn(ctx.scope, {
        token: ctx.token,
        ownerSubject: ctx.ownerSubject,
        returnId: body.returnId,
        reason: (body.reason || '') as string,
      })) as ReturnsEditsWriteResult;
      if (res.status === 'deleted' && lockCheck.overrideAudit) {
        await recordLockDateOverrideAudit(ctx.scope, ctx, {
          sourceModule: 'purchase_returns',
          referenceId: String(res.returnId || retId || 'purchase-return-delete'),
          override: lockCheck.overrideAudit,
        });
      }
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
      const rawHistory = await readOwnerPurchaseReturnHistory(ctx.scope.shopDb);
      const visible = Array.isArray(rawHistory)
        ? filterPurchaseRowsByStaffViewWindow(
            ctx,
            'purchaseReturns',
            rawHistory,
            (r) => {
              const rec = r as Record<string, unknown>;
              return String(rec.date || rec.returnDate || rec['Date'] || '');
            },
            dhakaTodayIso(),
          )
        : rawHistory;
      const safe = canStaffViewPurchaseCost(ctx) ? visible : stripPurchaseCostsForStaff(visible);
      return c.json({ success: true, data: safe });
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
      if (!data) return c.notFound();
      if (!isOwnerBypassContext(ctx)) {
        const retDate = String(
          (data as Record<string, unknown>).date || (data as Record<string, unknown>).returnDate || '',
        );
        if (retDate) {
          const win = evaluatePurchaseStaffTimeWindow(ctx, 'purchaseReturns', 'view', retDate, dhakaTodayIso());
          if (!win.allowed) {
            return c.json({
              success: false,
              code: win.code || 'STAFF_VIEW_WINDOW_DENIED',
              message: 'Your role cannot view a purchase return outside the configured view window.',
            }, 403);
          }
        }
      }
      const safe = canStaffViewPurchaseCost(ctx) ? data : stripPurchaseCostsForStaff(data);
      return c.json({ success: true, data: safe });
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
      const invoiceId = c.req.param('invoiceId');
      const data = await readOwnerSaleForUpdate(ctx.scope.shopDb, invoiceId);
      if (!data) return c.notFound();
      if (!isOwnerBypassContext(ctx)) {
        const saleDate = String((data as Record<string, unknown>).date || (data as Record<string, unknown>).saleDate || '');
        if (saleDate) {
          const win = evaluateSalesStaffTimeWindow(ctx.staffSession, 'sales', 'edit', saleDate, dhakaTodayIso());
          if (!win.allowed) {
            return c.json({
              success: false,
              code: win.code || 'STAFF_EDIT_WINDOW_DENIED',
              message: 'Your role cannot edit a sale outside the configured edit window.',
            }, 403);
          }
        }
      }
      const safeData = canStaffViewCost(ctx) ? data : stripCostAndProfitFields(data);
      return c.json({ success: true, data: safeData });
    } catch (e: unknown) {
      if (e instanceof TypeError) return c.json({ success: false, message: e.message }, 400);
      return unavailable(c, 'Sale edit data unavailable.');
    }
  });

  app.post('/api/owner/sales/update', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token || !ctx.scope?.shopDb) return unauth(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      const invoiceId = typeof body.invoiceId === 'string' ? body.invoiceId.trim() : '';
      const innerPayload =
        body.payload && typeof body.payload === 'object' && !Array.isArray(body.payload)
          ? (body.payload as Record<string, unknown>)
          : {};
      let lockCheck: Awaited<ReturnType<typeof checkPostingLockDate>> = { allowed: true };
      if (invoiceId) {
        const saleRow = await ctx.scope.shopDb
          .prepare('SELECT sale_date FROM owner_v2_sales WHERE invoice_id = ? LIMIT 1')
          .bind(invoiceId)
          .first<{ readonly sale_date?: string }>()
          .catch(() => null);
        if (saleRow?.sale_date) {
          if (!isOwnerBypassContext(ctx)) {
            const win = evaluateSalesStaffTimeWindow(ctx.staffSession, 'sales', 'edit', saleRow.sale_date, dhakaTodayIso());
            if (!win.allowed) {
              return c.json({
                success: false,
                code: win.code || 'STAFF_EDIT_WINDOW_DENIED',
                message: 'Your role cannot edit a sale outside the configured edit window.',
              }, 403);
            }
          }
          lockCheck = await checkPostingLockDate(ctx.scope.shopDb, ctx, saleRow.sale_date, body);
          if (!lockCheck.allowed) {
            return c.json({ success: false, code: lockCheck.code, message: lockCheck.message }, lockCheck.status);
          }
        }
      }
      if (typeof innerPayload.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(innerPayload.date)) {
        const newDateLock = await checkPostingLockDate(ctx.scope.shopDb, ctx, innerPayload.date, body);
        if (!newDateLock.allowed) {
          return c.json({ success: false, code: newDateLock.code, message: newDateLock.message }, newDateLock.status);
        }
        if (newDateLock.overrideAudit) lockCheck = newDateLock;
      }
      const capCheck = await evaluateSalesDiscountAndPriceCaps(ctx.scope.shopDb, ctx, innerPayload);
      if (!capCheck.allowed) {
        return c.json({ success: false, code: capCheck.code, message: capCheck.message }, capCheck.status);
      }
      const res = (await updateOwnerSale(ctx.scope, {
        token: ctx.token,
        ownerSubject: ctx.ownerSubject,
        isStaff: ctx.isStaff === true,
        invoiceId: body.invoiceId,
        payload: body.payload,
      })) as ReturnsEditsWriteResult;
      if (res.status === 'updated' && lockCheck.overrideAudit) {
        await recordLockDateOverrideAudit(ctx.scope, ctx, {
          sourceModule: 'pos_v2',
          referenceId: String(res.invoiceId || invoiceId || 'sale-edit'),
          override: lockCheck.overrideAudit,
        });
      }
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
    if (!ctx || !ctx.token || !ctx.scope?.shopDb) return unauth(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      const retDate =
        typeof body.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.date)
          ? body.date
          : dhakaTodayIso();
      const lockCheck = await checkPostingLockDate(ctx.scope.shopDb, ctx, retDate, body);
      if (!lockCheck.allowed) {
        return c.json({ success: false, code: lockCheck.code, message: lockCheck.message }, lockCheck.status);
      }
      const capCheck = await evaluateSalesDiscountAndPriceCaps(ctx.scope.shopDb, ctx, body, {
        checkReturnOverrideOnly: true,
      });
      if (!capCheck.allowed) {
        return c.json({ success: false, code: capCheck.code, message: capCheck.message }, capCheck.status);
      }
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
      if (res.status === 'created' && lockCheck.overrideAudit) {
        await recordLockDateOverrideAudit(ctx.scope, ctx, {
          sourceModule: 'returns',
          referenceId: String(res.batchId || 'return-batch'),
          override: lockCheck.overrideAudit,
        });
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
      const rawHistory = await readOwnerReturnHistory(ctx.scope.shopDb);
      if (Array.isArray(rawHistory)) {
        const visible = filterRowsByStaffViewWindow(
          ctx,
          'returns',
          rawHistory,
          (r) => {
            const rec = r as Record<string, unknown>;
            return String(rec.date || rec.returnDate || rec['Date'] || '');
          },
          dhakaTodayIso(),
        );
        const safe = canStaffViewCost(ctx) ? visible : stripCostAndProfitFields(visible);
        return c.json({ success: true, data: safe });
      }
      const safe = canStaffViewCost(ctx) ? rawHistory : stripCostAndProfitFields(rawHistory);
      return c.json({ success: true, data: safe });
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
      const rawItems = await listOwnerVendorReplacements(ctx.scope.shopDb);
      const items = canStaffViewCost(ctx) ? rawItems : stripCostAndProfitFields(rawItems);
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
      const safeRes = canStaffViewCost(ctx) ? (res as Record<string, unknown>) : stripCostAndProfitFields(res as Record<string, unknown>);
      return mapRes(c, res, safeRes, 'Vendor replacement collection unavailable.');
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
      if (!data) return c.notFound();
      if (!isOwnerBypassContext(ctx)) {
        const retDate = String((data as Record<string, unknown>).date || (data as Record<string, unknown>).returnDate || '');
        if (retDate) {
          const win = evaluateSalesStaffTimeWindow(ctx.staffSession, 'returns', 'view', retDate, dhakaTodayIso());
          if (!win.allowed) {
            return c.json({
              success: false,
              code: win.code || 'STAFF_VIEW_WINDOW_DENIED',
              message: 'Your role cannot view a sales return outside the configured view window.',
            }, 403);
          }
        }
      }
      const safe = canStaffViewCost(ctx) ? data : stripCostAndProfitFields(data);
      return c.json({ success: true, data: safe });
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
      if (!data) return c.notFound();
      if (!isOwnerBypassContext(ctx)) {
        const retDate = String((data as Record<string, unknown>).date || (data as Record<string, unknown>).returnDate || '');
        if (retDate) {
          const win = evaluateSalesStaffTimeWindow(ctx.staffSession, 'returns', 'edit', retDate, dhakaTodayIso());
          if (!win.allowed) {
            return c.json({
              success: false,
              code: win.code || 'STAFF_EDIT_WINDOW_DENIED',
              message: 'Your role cannot edit a sales return outside the configured edit window.',
            }, 403);
          }
        }
      }
      const safe = canStaffViewCost(ctx) ? data : stripCostAndProfitFields(data);
      return c.json({ success: true, data: safe });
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
      if (!data) return c.notFound();
      if (!isOwnerBypassContext(ctx)) {
        const retDate = String((data as Record<string, unknown>).date || (data as Record<string, unknown>).returnDate || '');
        if (retDate) {
          const win = evaluateSalesStaffTimeWindow(ctx.staffSession, 'returns', 'view', retDate, dhakaTodayIso());
          if (!win.allowed) {
            return c.json({
              success: false,
              code: win.code || 'STAFF_VIEW_WINDOW_DENIED',
              message: 'Your role cannot view a sales return outside the configured view window.',
            }, 403);
          }
        }
      }
      const safe = canStaffViewCost(ctx) ? data : stripCostAndProfitFields(data);
      return c.json({ success: true, data: safe });
    } catch (e: unknown) {
      if (e instanceof TypeError) return c.json({ success: false, message: e.message }, 400);
      return unavailable(c, 'Return detail unavailable.');
    }
  });

  app.post('/api/owner/returns/update', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token || !ctx.scope?.shopDb) return unauth(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      const retId = typeof body.returnId === 'string' ? body.returnId.trim() : (typeof body.batchId === 'string' ? body.batchId.trim() : '');
      let lockCheck: Awaited<ReturnType<typeof checkPostingLockDate>> = { allowed: true };
      if (retId) {
        const rbRow = await ctx.scope.shopDb
          .prepare('SELECT return_date FROM owner_return_batches WHERE batch_id = ? LIMIT 1')
          .bind(retId)
          .first<{ readonly return_date?: string }>()
          .catch(() => null);
        if (rbRow?.return_date) {
          if (!isOwnerBypassContext(ctx)) {
            const win = evaluateSalesStaffTimeWindow(ctx.staffSession, 'returns', 'edit', rbRow.return_date, dhakaTodayIso());
            if (!win.allowed) {
              return c.json({
                success: false,
                code: win.code || 'STAFF_EDIT_WINDOW_DENIED',
                message: 'Your role cannot edit a sales return outside the configured edit window.',
              }, 403);
            }
          }
          lockCheck = await checkPostingLockDate(ctx.scope.shopDb, ctx, rbRow.return_date, body);
          if (!lockCheck.allowed) {
            return c.json({ success: false, code: lockCheck.code, message: lockCheck.message }, lockCheck.status);
          }
        }
      }
      const incomingRetDate =
        typeof body.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.date)
          ? body.date
          : typeof body.returnDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.returnDate)
            ? body.returnDate
            : '';
      if (incomingRetDate) {
        const newDateLock = await checkPostingLockDate(ctx.scope.shopDb, ctx, incomingRetDate, body);
        if (!newDateLock.allowed) {
          return c.json({ success: false, code: newDateLock.code, message: newDateLock.message }, newDateLock.status);
        }
        if (newDateLock.overrideAudit) lockCheck = newDateLock;
      }
      const capCheck = await evaluateSalesDiscountAndPriceCaps(ctx.scope.shopDb, ctx, body, {
        checkReturnOverrideOnly: true,
      });
      if (!capCheck.allowed) {
        return c.json({ success: false, code: capCheck.code, message: capCheck.message }, capCheck.status);
      }
      const res = (await updateOwnerSalesReturn(ctx.scope, {
        token: ctx.token,
        ownerSubject: ctx.ownerSubject,
        payload: body,
      })) as ReturnsEditsWriteResult;
      if (res.status === 'updated' && lockCheck.overrideAudit) {
        await recordLockDateOverrideAudit(ctx.scope, ctx, {
          sourceModule: 'returns',
          referenceId: String(res.returnId || retId || 'return-edit'),
          override: lockCheck.overrideAudit,
        });
      }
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
      let lockCheck: Awaited<ReturnType<typeof checkPostingLockDate>> = { allowed: true };
      const retId = typeof body.returnId === 'string' ? body.returnId.trim() : '';
      if (retId) {
        const rbRow = await ctx.scope.shopDb.prepare(
          'SELECT return_date FROM owner_return_batches WHERE batch_id = ? LIMIT 1',
        ).bind(retId).first<{ readonly return_date?: string }>().catch(() => null);
        if (rbRow?.return_date) {
          if (!isOwnerBypassContext(ctx)) {
            const win = evaluateSalesStaffTimeWindow(ctx.staffSession, 'returns', 'delete', rbRow.return_date, dhakaTodayIso());
            if (!win.allowed) {
              return c.json({
                success: false,
                code: win.code || 'STAFF_DELETE_WINDOW_DENIED',
                message: 'Your role cannot delete a sales return outside the configured delete window.',
              }, 403);
            }
          }
          lockCheck = await checkPostingLockDate(ctx.scope.shopDb, ctx, rbRow.return_date, body);
          if (!lockCheck.allowed) {
            return c.json({ success: false, code: lockCheck.code, message: lockCheck.message }, lockCheck.status);
          }
        }
      }
      const res = (await deleteOwnerSalesReturn(ctx.scope, {
        token: ctx.token,
        ownerSubject: ctx.ownerSubject,
        returnId: body.returnId,
        reason: body.reason as string | undefined,
      })) as ReturnsEditsWriteResult;
      if (res.status === 'deleted' && lockCheck.overrideAudit) {
        await recordLockDateOverrideAudit(ctx.scope, ctx, {
          sourceModule: 'returns',
          referenceId: String(res.returnId || retId || 'return-delete'),
          override: lockCheck.overrideAudit,
        });
      }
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
