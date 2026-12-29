/**
 * M06 SB-SALES-03: Owner Installments / EMI HTTP routes.
 * Flag-gated fail-closed (404 when off); zero URL query string parsing.
 */
import type {
  HonoRouteAppLike,
  HonoRouteContextLike,
  OwnerRouteInstallerDeps,
} from '../types/worker-env.js';
import {
  applyOwnerInstallmentReturnAdjustment,
  createOwnerInstallmentAgreement,
  readOwnerInstallmentAgreementDetail,
  readOwnerInstallmentAgreements,
  recordOwnerInstallmentReceipt,
  rescheduleOwnerInstallmentAgreement,
  reverseOwnerInstallmentReceipt,
  settleOwnerInstallmentEarly,
} from '../db/m06-owner-installments.ts';

interface InstallmentWriteResult {
  readonly status?: string;
  readonly code?: string;
  readonly message?: string;
  readonly [key: string]: unknown;
}

export function registerOwnerInstallmentsRoutes(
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
    throw new TypeError('Trusted M06 Installments route integration required');
  }

  const enabled = (c: HonoRouteContextLike): boolean =>
    (c.env?.OWNER_FULL_TRANSACTIONS_V2_ENABLED === 'true' ||
      c.env?.OWNER_POS_DRAFTS_ENABLED === 'true') &&
    c.env?.OWNER_WRITE_GRANTS_ENABLED === 'true';

  const unauth = (c: HonoRouteContextLike): Response =>
    c.json({ success: false, message: 'Owner session required.' }, 401);
  const denied = (c: HonoRouteContextLike): Response =>
    c.json({ success: false, message: 'Installments access denied.' }, 403);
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

  function mapWriteRes(c: HonoRouteContextLike, res: InstallmentWriteResult, errMsg: string): Response {
    if (res.status && ['created', 'replayed', 'updated', 'reversed', 'settled', 'adjusted'].includes(res.status)) {
      return c.json({ success: true, data: res }, res.status === 'created' ? 201 : 200);
    }
    if (res.status === 'invalid' || res.status === 'customer-required') {
      return c.json(
        { success: false, ...(res.code ? { code: res.code } : {}), message: res.message },
        400,
      );
    }
    if (res.status === 'disabled') {
      return c.json({ success: false, code: res.code || 'INSTALLMENTS_DISABLED', message: res.message }, 403);
    }
    if (res.status === 'denied') return denied(c);
    if (res.status === 'not-found') return c.json({ success: false, message: res.message || 'Not found.' }, 404);
    if (res.status === 'conflict' || res.status === 'session-required' || res.status === 'insufficient-drawer') {
      return c.json({ success: false, code: res.code || res.status, message: res.message }, 409);
    }
    return unavailable(c, errMsg);
  }

  app.get('/api/owner/installments', protectLogin, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.scope?.shopDb) return unauth(c);
    try {
      const agreements = await readOwnerInstallmentAgreements(ctx.scope.shopDb);
      return c.json({ success: true, data: { agreements } }, 200);
    } catch {
      return unavailable(c, 'Installments unavailable.');
    }
  });

  app.get('/api/owner/installments/:agreementId', protectLogin, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.scope?.shopDb) return unauth(c);
    try {
      const data = await readOwnerInstallmentAgreementDetail(
        ctx.scope.shopDb,
        c.req.param('agreementId'),
      );
      return data ? c.json({ success: true, data }, 200) : c.notFound();
    } catch (e: unknown) {
      if (e instanceof TypeError) return c.json({ success: false, message: e.message }, 400);
      return unavailable(c, 'Installment agreement detail unavailable.');
    }
  });

  app.post('/api/owner/installments', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token || !ctx.scope) return unauth(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      const res = (await createOwnerInstallmentAgreement(ctx.scope, {
        token: ctx.token,
        ownerSubject: ctx.ownerSubject,
        isStaff: ctx.isStaff === true,
        payload: body,
      })) as InstallmentWriteResult;
      return mapWriteRes(c, res, 'Could not create installment agreement.');
    } catch {
      return unavailable(c, 'Could not create installment agreement.');
    }
  });

  app.post('/api/owner/installments/receipts', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token || !ctx.scope) return unauth(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      const res = (await recordOwnerInstallmentReceipt(ctx.scope, {
        token: ctx.token,
        ownerSubject: ctx.ownerSubject,
        isStaff: ctx.isStaff === true,
        payload: body,
      })) as InstallmentWriteResult;
      return mapWriteRes(c, res, 'Could not record installment receipt.');
    } catch {
      return unavailable(c, 'Could not record installment receipt.');
    }
  });

  app.post('/api/owner/installments/receipts/reverse', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token || !ctx.scope) return unauth(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      const res = (await reverseOwnerInstallmentReceipt(ctx.scope, {
        token: ctx.token,
        ownerSubject: ctx.ownerSubject,
        isStaff: ctx.isStaff === true,
        payload: body,
      })) as InstallmentWriteResult;
      return mapWriteRes(c, res, 'Could not reverse installment receipt.');
    } catch {
      return unavailable(c, 'Could not reverse installment receipt.');
    }
  });

  app.post('/api/owner/installments/reschedule', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token || !ctx.scope) return unauth(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      const res = (await rescheduleOwnerInstallmentAgreement(ctx.scope, {
        token: ctx.token,
        ownerSubject: ctx.ownerSubject,
        isStaff: ctx.isStaff === true,
        payload: body,
      })) as InstallmentWriteResult;
      return mapWriteRes(c, res, 'Could not reschedule installment agreement.');
    } catch {
      return unavailable(c, 'Could not reschedule installment agreement.');
    }
  });

  app.post('/api/owner/installments/settle', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token || !ctx.scope) return unauth(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      const res = (await settleOwnerInstallmentEarly(ctx.scope, {
        token: ctx.token,
        ownerSubject: ctx.ownerSubject,
        isStaff: ctx.isStaff === true,
        payload: body,
      })) as InstallmentWriteResult;
      return mapWriteRes(c, res, 'Could not settle installment agreement.');
    } catch {
      return unavailable(c, 'Could not settle installment agreement.');
    }
  });

  app.post('/api/owner/installments/return-adjustment', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token || !ctx.scope) return unauth(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      const res = (await applyOwnerInstallmentReturnAdjustment(ctx.scope, {
        token: ctx.token,
        ownerSubject: ctx.ownerSubject,
        isStaff: ctx.isStaff === true,
        payload: body,
      })) as InstallmentWriteResult;
      return mapWriteRes(c, res, 'Could not apply installment return adjustment.');
    } catch {
      return unavailable(c, 'Could not apply installment return adjustment.');
    }
  });
}
