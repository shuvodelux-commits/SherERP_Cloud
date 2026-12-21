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
} from '../db/m06-owner-quotations.js';
import {
  createOwnerCheque,
  readOwnerCheques,
  transitionOwnerChequeStatus,
  updateOwnerCheque,
} from '../db/m08-owner-cheques.js';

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
      const quotes = await readOwnerQuotations(ctx.scope.shopDb);
      return c.json({ success: true, data: { quotes } }, 200);
    } catch {
      return unavailable(c, 'Quotations unavailable.');
    }
  });

  app.post('/api/owner/quotations', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token || !ctx.scope) return unauth(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      const res = (await saveOwnerQuotation(ctx.scope, {
        token: ctx.token,
        ownerSubject: ctx.ownerSubject,
        isStaff: ctx.isStaff === true,
        payload: body,
      })) as QuotationChequeWriteResult;
      if (res.status === 'created' || res.status === 'updated') {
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
    if (!ctx || !ctx.token || !ctx.scope) return unauth(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      const res = (await transitionOwnerQuotationStatus(ctx.scope, {
        token: ctx.token,
        ownerSubject: ctx.ownerSubject,
        isStaff: ctx.isStaff === true,
        quoteId: body.quoteId ?? body.id,
        status: body.status,
      })) as QuotationChequeWriteResult;
      if (res.status === 'updated') return c.json({ success: true, data: res }, 200);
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
    if (!ctx || !ctx.token || !ctx.scope) return unauth(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      const res = (await convertOwnerQuotationToSaleV2(ctx.scope, {
        token: ctx.token,
        ownerSubject: ctx.ownerSubject,
        isStaff: ctx.isStaff === true,
        quoteId: body.quoteId ?? body.id,
        payload: body,
      })) as QuotationChequeWriteResult;
      if (res.status === 'converted' || res.status === 'replayed') {
        return c.json({ success: true, data: res }, res.status === 'converted' ? 201 : 200);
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
      })) as QuotationChequeWriteResult;
      if (res.status === 'updated') return c.json({ success: true, data: res }, 200);
      if (res.status === 'invalid') return c.json({ success: false, message: res.message }, 400);
      if (res.status === 'denied') return denied(c);
      if (res.status === 'not-found') return c.json({ success: false, message: res.message }, 404);
      if (res.status === 'conflict') return c.json({ success: false, message: res.message }, 409);
      return unavailable(c, 'Could not update cheque status.');
    } catch {
      return unavailable(c, 'Could not update cheque status.');
    }
  });
}
