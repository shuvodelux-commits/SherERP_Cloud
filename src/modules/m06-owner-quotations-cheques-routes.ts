/**
 * M06/M08 (M13-W3b TypeScript): Owner Quotations & Cheque Register HTTP routes.
 * Flag-gated fail-closed (404 when off); zero URL query string parsing.
 */
import type {
  HonoRouteAppLike,
  HonoRouteContextLike,
  OwnerRouteInstallerDeps,
} from '../types/worker-env.js';
import {
  convertOwnerQuotationToSaleV2,
  readOwnerQuotations,
  saveOwnerQuotation,
  transitionOwnerQuotationStatus,
} from '../db/m06-owner-quotations.ts';
import {
  createOwnerCheque,
  readOwnerCheques,
  transitionOwnerChequeStatus,
  updateOwnerCheque,
} from '../db/m08-owner-cheques.ts';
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
import { dhakaTodayIso } from '../db/m03-owner-dhaka-date.ts';

interface QuotationChequeWriteResult {
  readonly status?: string;
  readonly message?: string;
  readonly [key: string]: unknown;
}

export function registerOwnerQuotationsChequesRoutes(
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
    throw new TypeError('Trusted M06/M08 Quotations & Cheques route integration required');
  }

  const enabled = (c: HonoRouteContextLike): boolean =>
    (c.env?.OWNER_QUOTATIONS_CHEQUES_ENABLED === 'true' ||
      c.env?.OWNER_FULL_TRANSACTIONS_V2_ENABLED === 'true') &&
    c.env?.OWNER_WRITE_GRANTS_ENABLED === 'true';

  const unauth = (c: HonoRouteContextLike): Response =>
    c.json({ success: false, message: 'Owner session required.' }, 401);
  const denied = (c: HonoRouteContextLike): Response =>
    c.json({ success: false, message: 'Access denied.' }, 403);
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

  // --- Quotations & Estimates ---
  app.get('/api/owner/quotations', protectLogin, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.scope?.shopDb) return unauth(c);
    try {
      const rawQuotes = await readOwnerQuotations(ctx.scope.shopDb);
      const visible = filterRowsByStaffViewWindow(
        ctx,
        'quotations',
        rawQuotes,
        (q) => String(q.date || ''),
        dhakaTodayIso(),
      );
      const quotes = canStaffViewCost(ctx) ? visible : stripCostAndProfitFields(visible);
      return c.json({ success: true, data: { quotes } }, 200);
    } catch {
      return unavailable(c, 'Quotations unavailable.');
    }
  });

  app.post('/api/owner/quotations', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token || !ctx.scope?.shopDb) return unauth(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      const editId = typeof body.quoteId === 'string' ? body.quoteId.trim() : (typeof body.id === 'string' ? body.id.trim() : '');
      let lockCheck: Awaited<ReturnType<typeof checkPostingLockDate>> = { allowed: true };
      if (editId) {
        const existingQ = await ctx.scope.shopDb
          .prepare('SELECT quote_date FROM owner_quotations WHERE quote_id = ? LIMIT 1')
          .bind(editId)
          .first<{ readonly quote_date?: string }>()
          .catch(() => null);
        if (existingQ?.quote_date) {
          if (!isOwnerBypassContext(ctx)) {
            const win = evaluateSalesStaffTimeWindow(ctx.staffSession, 'quotations', 'edit', existingQ.quote_date, dhakaTodayIso());
            if (!win.allowed) {
              return c.json({
                success: false,
                code: win.code || 'STAFF_EDIT_WINDOW_DENIED',
                message: 'Your role cannot edit a quotation outside the configured edit window.',
              }, 403);
            }
          }
          lockCheck = await checkPostingLockDate(ctx.scope.shopDb, ctx, existingQ.quote_date, body);
          if (!lockCheck.allowed) {
            return c.json({ success: false, code: lockCheck.code, message: lockCheck.message }, lockCheck.status);
          }
        }
      }
      const targetDate = typeof body.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.date) ? body.date : dhakaTodayIso();
      const targetLock = await checkPostingLockDate(ctx.scope.shopDb, ctx, targetDate, body);
      if (!targetLock.allowed) {
        return c.json({ success: false, code: targetLock.code, message: targetLock.message }, targetLock.status);
      }
      if (targetLock.overrideAudit) lockCheck = targetLock;
      const capCheck = await evaluateSalesDiscountAndPriceCaps(ctx.scope.shopDb, ctx, body);
      if (!capCheck.allowed) {
        return c.json({ success: false, code: capCheck.code, message: capCheck.message }, capCheck.status);
      }
      const res = (await saveOwnerQuotation(ctx.scope, {
        token: ctx.token,
        ownerSubject: ctx.ownerSubject,
        isStaff: ctx.isStaff === true,
        payload: body,
      })) as QuotationChequeWriteResult;
      if (res.status === 'created' || res.status === 'updated') {
        if (lockCheck.overrideAudit) {
          await recordLockDateOverrideAudit(ctx.scope, ctx, {
            sourceModule: 'quotations',
            referenceId: String(res.quoteId || editId || 'quote'),
            override: lockCheck.overrideAudit,
          });
        }
        return c.json({ success: true, data: res }, res.status === 'created' ? 201 : 200);
      }
      if (res.status === 'invalid') return c.json({ success: false, message: res.message }, 400);
      if (res.status === 'denied') return denied(c);
      if (res.status === 'conflict') return c.json({ success: false, message: res.message }, 409);
      return unavailable(c, 'Could not save quotation.');
    } catch {
      return unavailable(c, 'Could not save quotation.');
    }
  });

  app.post('/api/owner/quotations/status', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token || !ctx.scope?.shopDb) return unauth(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      const qId = typeof body.quoteId === 'string' ? body.quoteId.trim() : (typeof body.id === 'string' ? body.id.trim() : '');
      let lockCheck: Awaited<ReturnType<typeof checkPostingLockDate>> = { allowed: true };
      if (qId) {
        const existingQ = await ctx.scope.shopDb
          .prepare('SELECT quote_date FROM owner_quotations WHERE quote_id = ? LIMIT 1')
          .bind(qId)
          .first<{ readonly quote_date?: string }>()
          .catch(() => null);
        if (existingQ?.quote_date) {
          if (!isOwnerBypassContext(ctx)) {
            const win = evaluateSalesStaffTimeWindow(ctx.staffSession, 'quotations', 'edit', existingQ.quote_date, dhakaTodayIso());
            if (!win.allowed) {
              return c.json({
                success: false,
                code: win.code || 'STAFF_EDIT_WINDOW_DENIED',
                message: 'Your role cannot update a quotation outside the configured edit window.',
              }, 403);
            }
          }
          lockCheck = await checkPostingLockDate(ctx.scope.shopDb, ctx, existingQ.quote_date, body);
          if (!lockCheck.allowed) {
            return c.json({ success: false, code: lockCheck.code, message: lockCheck.message }, lockCheck.status);
          }
        }
      }
      const res = (await transitionOwnerQuotationStatus(ctx.scope, {
        token: ctx.token,
        ownerSubject: ctx.ownerSubject,
        isStaff: ctx.isStaff === true,
        quoteId: body.quoteId ?? body.id,
        status: body.status,
      })) as QuotationChequeWriteResult;
      if (res.status === 'updated') {
        if (lockCheck.overrideAudit) {
          await recordLockDateOverrideAudit(ctx.scope, ctx, {
            sourceModule: 'quotations',
            referenceId: String(res.quoteId || qId || 'quote-status'),
            override: lockCheck.overrideAudit,
          });
        }
        return c.json({ success: true, data: res }, 200);
      }
      if (res.status === 'invalid') return c.json({ success: false, message: res.message }, 400);
      if (res.status === 'denied') return denied(c);
      if (res.status === 'not-found') return c.json({ success: false, message: res.message }, 404);
      if (res.status === 'conflict') return c.json({ success: false, message: res.message }, 409);
      return unavailable(c, 'Could not update quotation status.');
    } catch {
      return unavailable(c, 'Could not update quotation status.');
    }
  });

  app.post('/api/owner/quotations/convert', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token || !ctx.scope?.shopDb) return unauth(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      const convertDate = typeof body.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.date) ? body.date : dhakaTodayIso();
      const lockCheck = await checkPostingLockDate(ctx.scope.shopDb, ctx, convertDate, body);
      if (!lockCheck.allowed) {
        return c.json({ success: false, code: lockCheck.code, message: lockCheck.message }, lockCheck.status);
      }
      // F-02: Enforce discountLimit & priceOverride caps on Staff Quotation -> Sale conversion
      const convQuoteId = typeof body.quoteId === 'string' ? body.quoteId.trim() : (typeof body.id === 'string' ? body.id.trim() : '');
      if (!isOwnerBypassContext(ctx) && convQuoteId) {
        const qMeta = await ctx.scope.shopDb
          .prepare('SELECT sequence, discount_paisa FROM owner_quotations WHERE quote_id = ? LIMIT 1')
          .bind(convQuoteId)
          .first<{ readonly sequence?: number; readonly discount_paisa?: number }>()
          .catch(() => null);
        if (qMeta && typeof qMeta.sequence === 'number') {
          const qLinesRes = await ctx.scope.shopDb
            .prepare('SELECT product_id, quantity_micro, unit_price_paisa, line_total_paisa FROM owner_quotation_lines WHERE quote_sequence = ? ORDER BY line_number ASC')
            .bind(qMeta.sequence)
            .all<{
              readonly product_id?: string;
              readonly quantity_micro?: number;
              readonly unit_price_paisa?: number;
              readonly line_total_paisa?: number;
            }>()
            .catch(() => null);
          const qLines = (qLinesRes?.results || []).map((l) => ({
            productId: String(l.product_id || ''),
            qty: Number(l.quantity_micro || 0) / 1_000_000,
            ...(body.refreshCurrentPrices === true
              ? {}
              : {
                  unitPrice: Number(l.unit_price_paisa || 0) / 100,
                  lineTotal: Number(l.line_total_paisa || 0) / 100,
                }),
          }));
          if (qLines.length > 0) {
            const capCheck = await evaluateSalesDiscountAndPriceCaps(ctx.scope.shopDb, ctx, {
              discount: Number(qMeta.discount_paisa || 0) / 100,
              items: qLines,
            });
            if (!capCheck.allowed) {
              return c.json({ success: false, code: capCheck.code, message: capCheck.message }, capCheck.status);
            }
          }
        }
      }
      const res = (await convertOwnerQuotationToSaleV2(ctx.scope, {
        token: ctx.token,
        ownerSubject: ctx.ownerSubject,
        isStaff: ctx.isStaff === true,
        quoteId: body.quoteId ?? body.id,
        payload: body,
      })) as QuotationChequeWriteResult;
      if (res.status === 'converted' || res.status === 'replayed') {
        if (res.status === 'converted' && lockCheck.overrideAudit) {
          await recordLockDateOverrideAudit(ctx.scope, ctx, {
            sourceModule: 'quotations',
            referenceId: String(res.invoiceId || res.quoteId || body.quoteId || 'quote-convert'),
            override: lockCheck.overrideAudit,
          });
        }
        const safeData = canStaffViewCost(ctx) ? res : stripCostAndProfitFields(res);
        return c.json({ success: true, data: safeData }, res.status === 'converted' ? 201 : 200);
      }
      if (res.status === 'invalid') return c.json({ success: false, message: res.message }, 400);
      if (res.status === 'denied') return denied(c);
      if (res.status === 'not-found') return c.json({ success: false, message: res.message }, 404);
      if (res.status === 'conflict' || res.status === 'insufficient-stock' || res.status === 'session-required') {
        return c.json({ success: false, message: res.message }, 409);
      }
      return unavailable(c, 'Could not convert quotation to sale.');
    } catch {
      return unavailable(c, 'Could not convert quotation to sale.');
    }
  });

  // --- Cheque Register ---
  app.get('/api/owner/cheques', protectLogin, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.scope?.shopDb) return unauth(c);
    try {
      const cheques = await readOwnerCheques(ctx.scope.shopDb);
      return c.json({ success: true, data: { cheques } }, 200);
    } catch {
      return unavailable(c, 'Cheque register unavailable.');
    }
  });

  app.post('/api/owner/cheques', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token || !ctx.scope) return unauth(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      const res = (await createOwnerCheque(ctx.scope, {
        token: ctx.token,
        ownerSubject: ctx.ownerSubject,
        isStaff: ctx.isStaff === true,
        payload: body,
      })) as QuotationChequeWriteResult;
      if (res.status === 'created' || res.status === 'replayed') {
        return c.json({ success: true, data: res }, res.status === 'created' ? 201 : 200);
      }
      if (res.status === 'invalid') return c.json({ success: false, message: res.message }, 400);
      if (res.status === 'denied') return denied(c);
      if (res.status === 'conflict') return c.json({ success: false, message: res.message }, 409);
      return unavailable(c, 'Could not create cheque.');
    } catch {
      return unavailable(c, 'Could not create cheque.');
    }
  });

  app.post('/api/owner/cheques/update', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token || !ctx.scope) return unauth(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      const res = (await updateOwnerCheque(ctx.scope, {
        token: ctx.token,
        ownerSubject: ctx.ownerSubject,
        isStaff: ctx.isStaff === true,
        chequeId: body.chequeId ?? body.id,
        payload: body.payload ?? body,
      })) as QuotationChequeWriteResult;
      if (res.status === 'updated') return c.json({ success: true, data: res }, 200);
      if (res.status === 'invalid') return c.json({ success: false, message: res.message }, 400);
      if (res.status === 'denied') return denied(c);
      if (res.status === 'not-found') return c.json({ success: false, message: res.message }, 404);
      if (res.status === 'conflict') return c.json({ success: false, message: res.message }, 409);
      return unavailable(c, 'Could not update cheque.');
    } catch {
      return unavailable(c, 'Could not update cheque.');
    }
  });

  app.post('/api/owner/cheques/status', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token || !ctx.scope) return unauth(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      const res = (await transitionOwnerChequeStatus(ctx.scope, {
        token: ctx.token,
        ownerSubject: ctx.ownerSubject,
        isStaff: ctx.isStaff === true,
        chequeId: body.chequeId ?? body.id,
        nextStatus: body.nextStatus ?? body.status,
        depositAccountId: typeof body.depositAccountId === 'string' ? body.depositAccountId : '',
        depositAccountName: typeof body.depositAccount === 'string' ? body.depositAccount : '',
        reason: typeof body.reason === 'string' ? body.reason : '',
        confirmEarlyClear: body.confirmEarlyClear === true,
      })) as QuotationChequeWriteResult & { readonly code?: string };
      if (res.status === 'updated') return c.json({ success: true, data: res }, 200);
      if (res.status === 'invalid') return c.json({ success: false, message: res.message }, 400);
      if (res.status === 'denied') return denied(c);
      if (res.status === 'not-found') return c.json({ success: false, message: res.message }, 404);
      if (res.status === 'conflict') {
        return c.json(
          { success: false, ...(res.code ? { code: res.code } : {}), message: res.message },
          409,
        );
      }
      return unavailable(c, 'Could not update cheque status.');
    } catch {
      return unavailable(c, 'Could not update cheque status.');
    }
  });
}
