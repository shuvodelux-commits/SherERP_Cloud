/**
 * M05/M06/M08 (M13-W3a TypeScript): Owner Full Daily Transaction Engine (V2) HTTP routes.
 * Flag-gated fail-closed (404 when off); zero URL query string parsing.
 */
import type {
  HonoRouteAppLike,
  HonoRouteContextLike,
  OwnerRouteInstallerDeps,
} from '../types/worker-env.js';
import {
  deleteOwnerPurchaseV2,
  postOwnerFullPurchaseV2,
  postOwnerFullSaleV2,
  postOwnerSupplierPaymentV2,
  readOwnerFullPurchasesV2,
  readOwnerFullSalesV2,
  readOwnerSupplierPaymentsV2,
  voidOwnerSaleV2,
} from '../db/m03-owner-full-transactions-v2.ts';
import { updateOwnerSaleDeliveryNote } from '../db/m06-sales-returns-delivery-engine.ts';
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

interface TxWriteResult {
  readonly status?: string;
  readonly message?: string;
  readonly invoiceId?: string;
  readonly [key: string]: unknown;
}

export function registerOwnerFullTransactionsV2Routes(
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
    throw new TypeError('Trusted M03 Full Transactions V2 route integration required');
  }

  const enabled = (c: HonoRouteContextLike): boolean =>
    (c.env?.OWNER_FULL_TRANSACTIONS_V2_ENABLED === 'true' ||
      c.env?.OWNER_POS_DRAFTS_ENABLED === 'true') &&
    c.env?.OWNER_WRITE_GRANTS_ENABLED === 'true';

  const unauth = (c: HonoRouteContextLike): Response =>
    c.json({ success: false, message: 'Owner session required.' }, 401);
  const denied = (c: HonoRouteContextLike): Response =>
    c.json({ success: false, message: 'Transaction access denied.' }, 403);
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

  // --- Full Multi-Item POS Sales V2 ---
  app.get('/api/owner/v2/sales', protectLogin, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.scope?.shopDb) return unauth(c);
    try {
      const rawSales = await readOwnerFullSalesV2(ctx.scope.shopDb);
      const visible = filterRowsByStaffViewWindow(
        ctx,
        'sales',
        rawSales,
        (s) => {
          const r = s as Record<string, unknown>;
          return String(r.date || r.saleDate || r['Date'] || '');
        },
        dhakaTodayIso(),
      );
      const sales = canStaffViewCost(ctx) ? visible : stripCostAndProfitFields(visible);
      return c.json({ success: true, data: { sales } }, 200);
    } catch {
      return unavailable(c, 'Sales V2 history unavailable.');
    }
  });

  app.post('/api/owner/v2/sales', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token || !ctx.scope?.shopDb) return unauth(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      const saleDate =
        typeof body.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.date)
          ? body.date
          : dhakaTodayIso();
      const lockCheck = await checkPostingLockDate(ctx.scope.shopDb, ctx, saleDate, body);
      if (!lockCheck.allowed) {
        return c.json(
          { success: false, code: lockCheck.code, message: lockCheck.message },
          lockCheck.status,
        );
      }
      const capCheck = await evaluateSalesDiscountAndPriceCaps(ctx.scope.shopDb, ctx, body);
      if (!capCheck.allowed) {
        return c.json(
          { success: false, code: capCheck.code, message: capCheck.message },
          capCheck.status,
        );
      }
      const res = (await postOwnerFullSaleV2(ctx.scope, {
        token: ctx.token,
        ownerSubject: ctx.ownerSubject,
        isStaff: ctx.isStaff === true,
        payload: body,
      })) as TxWriteResult;
      if (res.status === 'created' || res.status === 'replayed') {
        if (res.status === 'created' && lockCheck.overrideAudit) {
          await recordLockDateOverrideAudit(ctx.scope, ctx, {
            sourceModule: 'pos_v2',
            referenceId: String(res.invoiceId || 'sale'),
            override: lockCheck.overrideAudit,
          });
        }
        const safeData = canStaffViewCost(ctx) ? res : stripCostAndProfitFields(res);
        return c.json({ success: true, data: safeData }, res.status === 'created' ? 201 : 200);
      }
      if (res.status === 'invalid') return c.json({ success: false, message: res.message }, 400);
      if (res.status === 'customer-required') {
        return c.json({ success: false, code: 'customer-required', message: res.message }, 400);
      }
      if (res.status === 'denied') return denied(c);
      if (res.status === 'duplicate-phone') {
        return c.json({ success: false, code: 'duplicate-phone', match: res.match, message: res.message }, 409);
      }
      if (res.status === 'insufficient-stock' || res.status === 'conflict' || res.status === 'session-required') {
        return c.json({ success: false, code: res.code || res.status, message: res.message }, 409);
      }
      return unavailable(c, 'Could not complete V2 sale.');
    } catch {
      return unavailable(c, 'Could not complete V2 sale.');
    }
  });

  app.post('/api/owner/v2/sales/void', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token || !ctx.scope?.shopDb) return unauth(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      let lockCheck: Awaited<ReturnType<typeof checkPostingLockDate>> = { allowed: true };
      if (typeof body.invoiceId === 'string' && body.invoiceId.trim()) {
        const saleRow = await ctx.scope.shopDb.prepare(
          'SELECT sale_date FROM owner_v2_sales WHERE invoice_id = ? LIMIT 1',
        ).bind(body.invoiceId.trim()).first<{ readonly sale_date?: string }>().catch(() => null);
        if (saleRow?.sale_date) {
          if (!isOwnerBypassContext(ctx)) {
            const today = dhakaTodayIso();
            const delWin = evaluateSalesStaffTimeWindow(ctx.staffSession, 'sales', 'delete', saleRow.sale_date, today);
            if (!delWin.allowed && delWin.window !== 'none') {
              return c.json({
                success: false,
                code: delWin.code || 'STAFF_DELETE_WINDOW_DENIED',
                message: 'Your role cannot void/delete a sale outside the configured delete window.',
              }, 403);
            }
            if (!delWin.allowed) {
              const editWin = evaluateSalesStaffTimeWindow(ctx.staffSession, 'sales', 'edit', saleRow.sale_date, today);
              if (!editWin.allowed) {
                return c.json({
                  success: false,
                  code: editWin.code || 'STAFF_DELETE_WINDOW_DENIED',
                  message: 'Your role cannot void/delete a sale outside the configured window.',
                }, 403);
              }
            }
          }
          lockCheck = await checkPostingLockDate(ctx.scope.shopDb, ctx, saleRow.sale_date, body);
          if (!lockCheck.allowed) {
            return c.json({ success: false, code: lockCheck.code, message: lockCheck.message }, lockCheck.status);
          }
        }
      }
      const res = (await voidOwnerSaleV2(ctx.scope, {
        token: ctx.token,
        ownerSubject: ctx.ownerSubject,
        isStaff: ctx.isStaff === true,
        invoiceId: body.invoiceId,
        reason: typeof body.reason === 'string' ? body.reason : '',
        damagedSerials: Array.isArray(body.damagedSerials) ? body.damagedSerials : [],
        postSaleCollectionPolicy:
          typeof body.postSaleCollectionPolicy === 'string' ? body.postSaleCollectionPolicy : 'convert_advance',
      })) as TxWriteResult;
      if (res.status === 'voided') {
        if (lockCheck.overrideAudit) {
          await recordLockDateOverrideAudit(ctx.scope, ctx, {
            sourceModule: 'pos_v2',
            referenceId: String(res.invoiceId || body.invoiceId || 'sale-void'),
            override: lockCheck.overrideAudit,
          });
        }
        return c.json(
          {
            success: true,
            data: {
              invoiceId: res.invoiceId,
              voided: true,
              ...(res.preservedAdvanceAmount !== undefined
                ? { preservedAdvanceAmount: res.preservedAdvanceAmount }
                : {}),
            },
          },
          200,
        );
      }
      if (res.status === 'invalid') return c.json({ success: false, message: res.message }, 400);
      if (res.status === 'denied') return denied(c);
      if (res.status === 'not-found') return c.json({ success: false, message: res.message }, 404);
      if (res.status === 'conflict' || res.status === 'insufficient-drawer' || res.status === 'session-required') {
        return c.json({ success: false, code: res.code || res.status, message: res.message }, 409);
      }
      return unavailable(c, 'Could not void V2 sale.');
    } catch {
      return unavailable(c, 'Could not void V2 sale.');
    }
  });

  // Non-transactional pre-print Courier / Booking Memo / Delivery Address / Invoice Note update (S35)
  app.post('/api/owner/v2/sales/delivery-note', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token || !ctx.scope?.shopDb) return unauth(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      if (!isOwnerBypassContext(ctx) && typeof body.invoiceId === 'string' && body.invoiceId.trim()) {
        const saleRow = await ctx.scope.shopDb.prepare(
          'SELECT sale_date FROM owner_v2_sales WHERE invoice_id = ? LIMIT 1',
        ).bind(body.invoiceId.trim()).first<{ readonly sale_date?: string }>().catch(() => null);
        if (saleRow?.sale_date) {
          const win = evaluateSalesStaffTimeWindow(ctx.staffSession, 'sales', 'edit', saleRow.sale_date, dhakaTodayIso());
          if (!win.allowed) {
            return c.json({
              success: false,
              code: win.code || 'STAFF_EDIT_WINDOW_DENIED',
              message: 'Your role cannot edit a delivery note outside the configured edit window.',
            }, 403);
          }
        }
      }
      const res = (await updateOwnerSaleDeliveryNote(ctx.scope, {
        token: ctx.token,
        ownerSubject: ctx.ownerSubject,
        isStaff: ctx.isStaff === true,
        invoiceId: body.invoiceId,
        expectedVersion: body.expectedVersion,
        operationId: body.operationId,
        courierName: body.courierName,
        bookingMemoNo: body.bookingMemoNo,
        deliveryAddress: body.deliveryAddress,
        invoiceNote: body.invoiceNote,
      })) as TxWriteResult;
      if (res.status === 'updated' || res.status === 'replayed') {
        return c.json({ success: true, data: res }, 200);
      }
      if (res.status === 'invalid') return c.json({ success: false, message: res.message }, 400);
      if (res.status === 'denied') return denied(c);
      if (res.status === 'not-found') return c.json({ success: false, message: res.message }, 404);
      if (res.status === 'conflict') return c.json({ success: false, code: 'conflict', message: res.message }, 409);
      return unavailable(c, 'Could not update delivery note.');
    } catch {
      return unavailable(c, 'Could not update delivery note.');
    }
  });

  // --- Full Multi-Item Purchases V2 ---
  app.get('/api/owner/v2/purchases', protectLogin, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.scope?.shopDb) return unauth(c);
    try {
      const rawPurchases = await readOwnerFullPurchasesV2(ctx.scope.shopDb);
      const visible = filterPurchaseRowsByStaffViewWindow(
        ctx,
        'purchases',
        rawPurchases,
        (p) => {
          const r = p as Record<string, unknown>;
          return String(r.date || r.purchaseDate || r['Date'] || '');
        },
        dhakaTodayIso(),
      );
      const purchases = canStaffViewPurchaseCost(ctx) ? visible : stripPurchaseCostsForStaff(visible);
      return c.json({ success: true, data: { purchases } }, 200);
    } catch {
      return unavailable(c, 'Purchases V2 history unavailable.');
    }
  });

  app.post('/api/owner/v2/purchases', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token || !ctx.scope?.shopDb) return unauth(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      const purchaseDate =
        typeof body.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.date)
          ? body.date
          : typeof body.purchaseDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.purchaseDate)
            ? body.purchaseDate
            : dhakaTodayIso();
      const lockCheck = await checkPurchasePostingLockDate(ctx.scope.shopDb, ctx, purchaseDate, body);
      if (!lockCheck.allowed) {
        return c.json(
          { success: false, code: lockCheck.code, message: lockCheck.message },
          lockCheck.status,
        );
      }
      const res = (await postOwnerFullPurchaseV2(ctx.scope, {
        token: ctx.token,
        ownerSubject: ctx.ownerSubject,
        isStaff: ctx.isStaff === true,
        payload: body,
      })) as TxWriteResult;
      if (res.status === 'created' || res.status === 'replayed') {
        if (res.status === 'created' && lockCheck.overrideAudit) {
          await recordLockDateOverrideAudit(ctx.scope, ctx, {
            sourceModule: 'purchases_v2',
            referenceId: String(res.purchaseId || 'purchase'),
            override: lockCheck.overrideAudit,
          });
        }
        const safeData = canStaffViewPurchaseCost(ctx) ? res : stripPurchaseCostsForStaff(res);
        return c.json({ success: true, data: safeData }, res.status === 'created' ? 201 : 200);
      }
      if (res.status === 'invalid') return c.json({ success: false, message: res.message }, 400);
      if (res.status === 'disabled') {
        return c.json({ success: false, code: res.code || 'FEATURE_DISABLED', message: res.message }, 403);
      }
      if (res.status === 'denied') return denied(c);
      if (res.status === 'insufficient-cash' || res.status === 'conflict' || res.status === 'session-required') {
        return c.json({ success: false, code: res.code || res.status, message: res.message }, 409);
      }
      return unavailable(c, 'Could not post V2 purchase.');
    } catch {
      return unavailable(c, 'Could not post V2 purchase.');
    }
  });

  app.post('/api/owner/v2/purchases/delete', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token || !ctx.scope?.shopDb) return unauth(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      let lockCheck: Awaited<ReturnType<typeof checkPurchasePostingLockDate>> = { allowed: true };
      const rawPurId = typeof body.purchaseId === 'string'
        ? body.purchaseId.trim()
        : (typeof body.id === 'string' ? body.id.trim() : '');
      if (rawPurId) {
        const purRow = await ctx.scope.shopDb
          .prepare('SELECT purchase_date FROM owner_v2_purchases WHERE purchase_id = ? LIMIT 1')
          .bind(rawPurId)
          .first<{ readonly purchase_date?: string }>()
          .catch(() => null);
        if (purRow?.purchase_date) {
          if (!isOwnerBypassContext(ctx)) {
            const win = evaluatePurchaseStaffTimeWindow(
              ctx,
              'purchases',
              'delete',
              purRow.purchase_date,
              dhakaTodayIso(),
            );
            if (!win.allowed) {
              return c.json({
                success: false,
                code: win.code || 'STAFF_DELETE_WINDOW_DENIED',
                message: 'Your role cannot delete a purchase outside the configured delete window.',
              }, 403);
            }
          }
          lockCheck = await checkPurchasePostingLockDate(ctx.scope.shopDb, ctx, purRow.purchase_date, body);
          if (!lockCheck.allowed) {
            return c.json(
              { success: false, code: lockCheck.code, message: lockCheck.message },
              lockCheck.status,
            );
          }
        }
      }
      const res = (await deleteOwnerPurchaseV2(ctx.scope, {
        token: ctx.token,
        ownerSubject: ctx.ownerSubject,
        isStaff: ctx.isStaff === true,
        purchaseId: body.purchaseId ?? body.id,
        reason: typeof body.reason === 'string' ? body.reason : '',
      })) as TxWriteResult;
      if (res.status === 'deleted') {
        if (lockCheck.overrideAudit) {
          await recordLockDateOverrideAudit(ctx.scope, ctx, {
            sourceModule: 'purchases_v2',
            referenceId: String(res.recordId || rawPurId || 'purchase-delete'),
            override: lockCheck.overrideAudit,
          });
        }
        return c.json({ success: true, data: res }, 200);
      }
      if (res.status === 'invalid') return c.json({ success: false, message: res.message }, 400);
      if (res.status === 'denied') return denied(c);
      if (res.status === 'not-found') return c.json({ success: false, message: res.message }, 404);
      if (res.status === 'conflict' || res.status === 'session-required') {
        return c.json({ success: false, code: res.code || res.status, message: res.message }, 409);
      }
      return unavailable(c, 'Could not delete V2 purchase.');
    } catch {
      return unavailable(c, 'Could not delete V2 purchase.');
    }
  });

  // --- Multi-Method Supplier Payments V2 ---
  app.get('/api/owner/v2/supplier-payments', protectLogin, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.scope?.shopDb) return unauth(c);
    try {
      const payments = await readOwnerSupplierPaymentsV2(ctx.scope.shopDb);
      return c.json({ success: true, data: { payments } }, 200);
    } catch {
      return unavailable(c, 'Supplier payments V2 unavailable.');
    }
  });

  app.post('/api/owner/v2/supplier-payments', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token || !ctx.scope) return unauth(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      const res = (await postOwnerSupplierPaymentV2(ctx.scope, {
        token: ctx.token,
        ownerSubject: ctx.ownerSubject,
        isStaff: ctx.isStaff === true,
        payload: body,
      })) as TxWriteResult;
      if (res.status === 'created' || res.status === 'replayed') {
        return c.json({ success: true, data: res }, res.status === 'created' ? 201 : 200);
      }
      if (res.status === 'invalid') return c.json({ success: false, message: res.message }, 400);
      if (res.status === 'denied') return denied(c);
      if (res.status === 'not-found') return c.json({ success: false, message: res.message }, 404);
      if (res.status === 'insufficient-cash' || res.status === 'conflict' || res.status === 'session-required') {
        return c.json({ success: false, code: res.code || res.status, message: res.message }, 409);
      }
      return unavailable(c, 'Could not post supplier payment.');
    } catch {
      return unavailable(c, 'Could not post supplier payment.');
    }
  });
}
