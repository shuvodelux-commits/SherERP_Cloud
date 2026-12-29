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
import {
  checkPostingLockDate,
  evaluateSalesStaffTimeWindow,
  isOwnerBypassContext,
  recordLockDateOverrideAudit,
} from '../db/m06-sales-guardrails.ts';
import { dhakaTodayIso } from '../db/m03-owner-dhaka-date.ts';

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
      const rawAgreements = await readOwnerInstallmentAgreements(ctx.scope.shopDb);
      if (isOwnerBypassContext(ctx)) {
        return c.json({ success: true, data: { agreements: rawAgreements } }, 200);
      }
      const dateMap = new Map<string, string>();
      const dRes = await ctx.scope.shopDb
        .prepare('SELECT agreement_id, created_at_ms FROM owner_installment_agreements ORDER BY created_at_ms DESC LIMIT 500')
        .all<{ readonly agreement_id?: string; readonly created_at_ms?: number }>()
        .catch(() => null);
      for (const r of dRes?.results || []) {
        if (typeof r?.agreement_id === 'string' && typeof r?.created_at_ms === 'number') {
          dateMap.set(r.agreement_id, dhakaTodayIso(r.created_at_ms));
        }
      }
      const today = dhakaTodayIso();
      const agreements = rawAgreements.filter((a) => {
        const createdIso = dateMap.get(a.agreementId);
        if (!createdIso) return false;
        return evaluateSalesStaffTimeWindow(ctx.staffSession, 'installments', 'view', createdIso, today).allowed;
      });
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
      const agreementId = c.req.param('agreementId');
      if (!isOwnerBypassContext(ctx) && typeof agreementId === 'string') {
        const meta = await ctx.scope.shopDb
          .prepare('SELECT created_at_ms FROM owner_installment_agreements WHERE agreement_id = ? LIMIT 1')
          .bind(agreementId)
          .first<{ readonly created_at_ms?: number }>()
          .catch(() => null);
        if (typeof meta?.created_at_ms === 'number') {
          const win = evaluateSalesStaffTimeWindow(
            ctx.staffSession,
            'installments',
            'view',
            dhakaTodayIso(meta.created_at_ms),
            dhakaTodayIso(),
          );
          if (!win.allowed) {
            return c.json({
              success: false,
              code: win.code || 'STAFF_VIEW_WINDOW_DENIED',
              message: 'Your role cannot view an installment agreement outside the configured view window.',
            }, 403);
          }
        }
      }
      const data = await readOwnerInstallmentAgreementDetail(
        ctx.scope.shopDb,
        agreementId,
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
    if (!ctx || !ctx.token || !ctx.scope?.shopDb) return unauth(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      const lockDateTarget = dhakaTodayIso();
      const lockCheck = await checkPostingLockDate(ctx.scope.shopDb, ctx, lockDateTarget, body);
      if (!lockCheck.allowed) {
        return c.json({ success: false, code: lockCheck.code, message: lockCheck.message }, lockCheck.status);
      }
      const res = (await createOwnerInstallmentAgreement(ctx.scope, {
        token: ctx.token,
        ownerSubject: ctx.ownerSubject,
        isStaff: ctx.isStaff === true,
        payload: body,
      })) as InstallmentWriteResult;
      if (res.status === 'created' && lockCheck.overrideAudit) {
        await recordLockDateOverrideAudit(ctx.scope, ctx, {
          sourceModule: 'installments',
          referenceId: String(res.agreementId || 'installment'),
          override: lockCheck.overrideAudit,
        });
      }
      return mapWriteRes(c, res, 'Could not create installment agreement.');
    } catch {
      return unavailable(c, 'Could not create installment agreement.');
    }
  });

  app.post('/api/owner/installments/receipts', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token || !ctx.scope?.shopDb) return unauth(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      const paidDate = typeof body.paidDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.paidDate) ? body.paidDate : dhakaTodayIso();
      const lockCheck = await checkPostingLockDate(ctx.scope.shopDb, ctx, paidDate, body);
      if (!lockCheck.allowed) {
        return c.json({ success: false, code: lockCheck.code, message: lockCheck.message }, lockCheck.status);
      }
      const res = (await recordOwnerInstallmentReceipt(ctx.scope, {
        token: ctx.token,
        ownerSubject: ctx.ownerSubject,
        isStaff: ctx.isStaff === true,
        payload: body,
      })) as InstallmentWriteResult;
      if (res.status === 'created' && lockCheck.overrideAudit) {
        await recordLockDateOverrideAudit(ctx.scope, ctx, {
          sourceModule: 'installments',
          referenceId: String(res.receiptId || res.agreementId || 'installment-receipt'),
          override: lockCheck.overrideAudit,
        });
      }
      return mapWriteRes(c, res, 'Could not record installment receipt.');
    } catch {
      return unavailable(c, 'Could not record installment receipt.');
    }
  });

  app.post('/api/owner/installments/receipts/reverse', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token || !ctx.scope?.shopDb) return unauth(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      const receiptId = typeof body.receiptId === 'string' ? body.receiptId.trim() : '';
      let lockDateTarget = dhakaTodayIso();
      if (receiptId) {
        const rRow = await ctx.scope.shopDb
          .prepare('SELECT paid_date FROM owner_installment_receipts WHERE receipt_id = ? LIMIT 1')
          .bind(receiptId)
          .first<{ readonly paid_date?: string }>()
          .catch(() => null);
        if (rRow?.paid_date) {
          lockDateTarget = rRow.paid_date;
          if (!isOwnerBypassContext(ctx)) {
            const win = evaluateSalesStaffTimeWindow(ctx.staffSession, 'installments', 'delete', rRow.paid_date, dhakaTodayIso());
            if (!win.allowed) {
              return c.json({
                success: false,
                code: win.code || 'STAFF_DELETE_WINDOW_DENIED',
                message: 'Your role cannot reverse an installment receipt outside the configured delete window.',
              }, 403);
            }
          }
        }
      }
      const lockCheck = await checkPostingLockDate(ctx.scope.shopDb, ctx, lockDateTarget, body);
      if (!lockCheck.allowed) {
        return c.json({ success: false, code: lockCheck.code, message: lockCheck.message }, lockCheck.status);
      }
      const res = (await reverseOwnerInstallmentReceipt(ctx.scope, {
        token: ctx.token,
        ownerSubject: ctx.ownerSubject,
        isStaff: ctx.isStaff === true,
        payload: body,
      })) as InstallmentWriteResult;
      if (res.status === 'reversed' && lockCheck.overrideAudit) {
        await recordLockDateOverrideAudit(ctx.scope, ctx, {
          sourceModule: 'installments',
          referenceId: String(res.receiptId || receiptId || 'installment-reverse'),
          override: lockCheck.overrideAudit,
        });
      }
      return mapWriteRes(c, res, 'Could not reverse installment receipt.');
    } catch {
      return unavailable(c, 'Could not reverse installment receipt.');
    }
  });

  app.post('/api/owner/installments/reschedule', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token || !ctx.scope?.shopDb) return unauth(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      const agrId = typeof body.agreementId === 'string' ? body.agreementId.trim() : '';
      let lockDateTarget = dhakaTodayIso();
      if (agrId) {
        const meta = await ctx.scope.shopDb
          .prepare('SELECT created_at_ms FROM owner_installment_agreements WHERE agreement_id = ? LIMIT 1')
          .bind(agrId)
          .first<{ readonly created_at_ms?: number }>()
          .catch(() => null);
        if (typeof meta?.created_at_ms === 'number') {
          lockDateTarget = dhakaTodayIso(meta.created_at_ms);
          if (!isOwnerBypassContext(ctx)) {
            const win = evaluateSalesStaffTimeWindow(ctx.staffSession, 'installments', 'edit', lockDateTarget, dhakaTodayIso());
            if (!win.allowed) {
              return c.json({
                success: false,
                code: win.code || 'STAFF_EDIT_WINDOW_DENIED',
                message: 'Your role cannot reschedule an installment agreement outside the configured edit window.',
              }, 403);
            }
          }
        }
      }
      const lockCheck = await checkPostingLockDate(ctx.scope.shopDb, ctx, lockDateTarget, body);
      if (!lockCheck.allowed) {
        return c.json({ success: false, code: lockCheck.code, message: lockCheck.message }, lockCheck.status);
      }
      const res = (await rescheduleOwnerInstallmentAgreement(ctx.scope, {
        token: ctx.token,
        ownerSubject: ctx.ownerSubject,
        isStaff: ctx.isStaff === true,
        payload: body,
      })) as InstallmentWriteResult;
      if (res.status === 'updated' && lockCheck.overrideAudit) {
        await recordLockDateOverrideAudit(ctx.scope, ctx, {
          sourceModule: 'installments',
          referenceId: String(res.agreementId || agrId || 'installment-reschedule'),
          override: lockCheck.overrideAudit,
        });
      }
      return mapWriteRes(c, res, 'Could not reschedule installment agreement.');
    } catch {
      return unavailable(c, 'Could not reschedule installment agreement.');
    }
  });

  app.post('/api/owner/installments/settle', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token || !ctx.scope?.shopDb) return unauth(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      const paidDate = typeof body.paidDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.paidDate) ? body.paidDate : dhakaTodayIso();
      const lockCheck = await checkPostingLockDate(ctx.scope.shopDb, ctx, paidDate, body);
      if (!lockCheck.allowed) {
        return c.json({ success: false, code: lockCheck.code, message: lockCheck.message }, lockCheck.status);
      }
      const res = (await settleOwnerInstallmentEarly(ctx.scope, {
        token: ctx.token,
        ownerSubject: ctx.ownerSubject,
        isStaff: ctx.isStaff === true,
        payload: body,
      })) as InstallmentWriteResult;
      if (res.status === 'settled' && lockCheck.overrideAudit) {
        await recordLockDateOverrideAudit(ctx.scope, ctx, {
          sourceModule: 'installments',
          referenceId: String(res.agreementId || body.agreementId || 'installment-settle'),
          override: lockCheck.overrideAudit,
        });
      }
      return mapWriteRes(c, res, 'Could not settle installment agreement.');
    } catch {
      return unavailable(c, 'Could not settle installment agreement.');
    }
  });

  app.post('/api/owner/installments/return-adjustment', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token || !ctx.scope?.shopDb) return unauth(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      const lockCheck = await checkPostingLockDate(ctx.scope.shopDb, ctx, dhakaTodayIso(), body);
      if (!lockCheck.allowed) {
        return c.json({ success: false, code: lockCheck.code, message: lockCheck.message }, lockCheck.status);
      }
      const res = (await applyOwnerInstallmentReturnAdjustment(ctx.scope, {
        token: ctx.token,
        ownerSubject: ctx.ownerSubject,
        isStaff: ctx.isStaff === true,
        payload: body,
      })) as InstallmentWriteResult;
      if (res.status === 'adjusted' && lockCheck.overrideAudit) {
        await recordLockDateOverrideAudit(ctx.scope, ctx, {
          sourceModule: 'installments',
          referenceId: String(res.agreementId || body.agreementId || 'installment-return-adj'),
          override: lockCheck.overrideAudit,
        });
      }
      return mapWriteRes(c, res, 'Could not apply installment return adjustment.');
    } catch {
      return unavailable(c, 'Could not apply installment return adjustment.');
    }
  });
}
