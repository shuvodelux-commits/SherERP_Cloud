/**
 * M06 (M13-W3a TypeScript): Owner POS Drafts, Phone Sales History & Profit Preview HTTP installer.
 * Flag-OFF by default (OWNER_POS_DRAFTS_ENABLED + OWNER_MVP_POS_CASH_ENABLED + OWNER_WRITE_GRANTS_ENABLED).
 */
import type {
  HonoRouteAppLike,
  HonoRouteContextLike,
  OwnerRouteInstallerDeps,
} from '../types/worker-env.js';
import {
  readOwnerSalesDraft,
  readOwnerSalesDraftPreview,
  saveOwnerSalesDraft,
  updateOwnerSalesDraft,
  deleteOwnerSalesDraft,
  findOwnerSalesByPhone,
  previewOwnerPosProfit,
} from '../db/m03-owner-pos-drafts.ts';
import {
  canStaffViewCost,
  evaluateSalesStaffTimeWindow,
  filterRowsByStaffViewWindow,
  isOwnerBypassContext,
  stripCostAndProfitFields,
} from '../db/m06-sales-guardrails.ts';
import { dhakaTodayIso } from '../db/m03-owner-dhaka-date.ts';

interface DraftWriteResult {
  readonly status?: string;
  readonly message?: string;
  readonly draftId?: string;
  readonly draftNo?: string;
  readonly version?: number;
}

export function registerOwnerPosDraftsRoutes(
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
    c.env?.OWNER_POS_DRAFTS_ENABLED === 'true' &&
    c.env?.OWNER_MVP_POS_CASH_ENABLED === 'true' &&
    c.env?.OWNER_WRITE_GRANTS_ENABLED === 'true';
  const unauth = (c: HonoRouteContextLike): Response =>
    c.json({ success: false, message: 'Owner session required.' }, 401);
  const denied = (c: HonoRouteContextLike): Response =>
    c.json({ success: false, message: 'Owner POS draft access denied.' }, 403);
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

  app.post('/api/owner/pos/drafts', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token || !ctx.scope) return unauth(c);
    const payload = await readJson(c);
    if (!payload) return c.json({ success: false, message: 'Invalid draft JSON.' }, 400);
    try {
      const res = (await saveOwnerSalesDraft(ctx.scope, {
        token: ctx.token,
        ownerSubject: ctx.ownerSubject,
        payload,
      })) as DraftWriteResult;
      if (res.status === 'created') {
        return c.json({ success: true, data: { draftId: res.draftId, draftNo: res.draftNo, version: res.version } }, 201);
      }
      if (res.status === 'invalid') return c.json({ success: false, message: res.message }, 400);
      if (res.status === 'denied') return denied(c);
      return unavailable(c, 'Draft save unavailable.');
    } catch {
      return unavailable(c, 'Draft save unavailable.');
    }
  });

  app.post('/api/owner/pos/drafts/update', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token || !ctx.scope?.shopDb) return unauth(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid draft update JSON.' }, 400);
    try {
      if (!isOwnerBypassContext(ctx) && typeof body.draftId === 'string' && body.draftId.trim()) {
        const meta = await ctx.scope.shopDb
          .prepare('SELECT updated_at_ms FROM owner_sales_drafts WHERE draft_id = ? LIMIT 1')
          .bind(body.draftId.trim())
          .first<{ readonly updated_at_ms?: number }>()
          .catch(() => null);
        if (typeof meta?.updated_at_ms === 'number') {
          const win = evaluateSalesStaffTimeWindow(ctx.staffSession, 'pos', 'edit', dhakaTodayIso(meta.updated_at_ms), dhakaTodayIso());
          if (!win.allowed) {
            return c.json({
              success: false,
              code: win.code || 'STAFF_EDIT_WINDOW_DENIED',
              message: 'Your role cannot edit a draft outside the configured edit window.',
            }, 403);
          }
        }
      }
      const res = (await updateOwnerSalesDraft(ctx.scope, {
        token: ctx.token,
        draftId: body.draftId,
        expectedVersion: body.version,
        payload: body.payload,
      })) as DraftWriteResult;
      if (res.status === 'updated') {
        return c.json({ success: true, data: { draftId: res.draftId, draftNo: res.draftNo, version: res.version } });
      }
      if (res.status === 'invalid') return c.json({ success: false, message: res.message }, 400);
      if (res.status === 'denied') return denied(c);
      if (res.status === 'conflict') return c.json({ success: false, message: res.message }, 409);
      return unavailable(c, 'Draft update unavailable.');
    } catch {
      return unavailable(c, 'Draft update unavailable.');
    }
  });

  app.post('/api/owner/pos/drafts/delete', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token || !ctx.scope?.shopDb) return unauth(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid draft delete JSON.' }, 400);
    try {
      if (!isOwnerBypassContext(ctx) && typeof body.draftId === 'string' && body.draftId.trim()) {
        const meta = await ctx.scope.shopDb
          .prepare('SELECT updated_at_ms FROM owner_sales_drafts WHERE draft_id = ? LIMIT 1')
          .bind(body.draftId.trim())
          .first<{ readonly updated_at_ms?: number }>()
          .catch(() => null);
        if (typeof meta?.updated_at_ms === 'number') {
          const win = evaluateSalesStaffTimeWindow(ctx.staffSession, 'pos', 'delete', dhakaTodayIso(meta.updated_at_ms), dhakaTodayIso());
          if (!win.allowed) {
            return c.json({
              success: false,
              code: win.code || 'STAFF_DELETE_WINDOW_DENIED',
              message: 'Your role cannot delete a draft outside the configured delete window.',
            }, 403);
          }
        }
      }
      const staffUserObj =
        ctx.staffSession?.user && typeof ctx.staffSession.user === 'object'
          ? (ctx.staffSession.user as Record<string, unknown>)
          : null;
      const staffUid =
        typeof staffUserObj?.id === 'string' && staffUserObj.id
          ? staffUserObj.id
          : typeof ctx.staffSession?.staffId === 'string' && ctx.staffSession.staffId
            ? ctx.staffSession.staffId
            : typeof ctx.staffSession?.userId === 'string' && ctx.staffSession.userId
              ? ctx.staffSession.userId
              : '';
      const res = (await deleteOwnerSalesDraft(ctx.scope, {
        token: ctx.token,
        draftId: body.draftId,
        expectedVersion: body.version,
        reason: body.reason as string | undefined,
        isStaff: ctx.isStaff === true,
        actorSubject: staffUid ? `staff:${staffUid}` : ctx.ownerSubject,
        staffRoleName: ctx.staffSession?.role ?? ctx.staffSession?.roleName ?? '',
      })) as DraftWriteResult;
      if (res.status === 'deleted') {
        return c.json({ success: true, data: { draftId: res.draftId, deleted: true } });
      }
      if (res.status === 'invalid') return c.json({ success: false, message: res.message }, 400);
      if (res.status === 'denied') return denied(c);
      if (res.status === 'conflict') return c.json({ success: false, message: res.message }, 409);
      return unavailable(c, 'Draft delete unavailable.');
    } catch {
      return unavailable(c, 'Draft delete unavailable.');
    }
  });

  app.get('/api/owner/pos/drafts/:draftId/preview', protectLogin, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.scope?.shopDb) return unauth(c);
    try {
      const data = await readOwnerSalesDraftPreview(ctx.scope.shopDb, c.req.param('draftId'));
      if (!data) return c.notFound();
      if (!isOwnerBypassContext(ctx)) {
        const updatedMs = typeof data.updatedAt === 'string' ? Date.parse(data.updatedAt) : Number.NaN;
        const draftIso = Number.isFinite(updatedMs) ? dhakaTodayIso(updatedMs) : '';
        if (draftIso) {
          const win = evaluateSalesStaffTimeWindow(ctx.staffSession, 'pos', 'view', draftIso, dhakaTodayIso());
          if (!win.allowed) {
            return c.json({
              success: false,
              code: win.code || 'STAFF_VIEW_WINDOW_DENIED',
              message: 'Your role cannot view a draft outside the configured view window.',
            }, 403);
          }
        }
      }
      const safeData = canStaffViewCost(ctx) ? data : stripCostAndProfitFields(data);
      return c.json({ success: true, data: safeData });
    } catch (e: unknown) {
      if (e instanceof TypeError) return c.json({ success: false, message: e.message }, 400);
      return unavailable(c, 'Draft preview unavailable.');
    }
  });

  app.get('/api/owner/pos/drafts/:draftId', protectLogin, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.scope?.shopDb) return unauth(c);
    try {
      const data = await readOwnerSalesDraft(ctx.scope.shopDb, c.req.param('draftId'));
      if (!data) return c.notFound();
      if (!isOwnerBypassContext(ctx)) {
        const updatedMs = typeof data.updatedAt === 'string' ? Date.parse(data.updatedAt) : Number.NaN;
        const draftIso = Number.isFinite(updatedMs) ? dhakaTodayIso(updatedMs) : '';
        if (draftIso) {
          const win = evaluateSalesStaffTimeWindow(ctx.staffSession, 'pos', 'view', draftIso, dhakaTodayIso());
          if (!win.allowed) {
            return c.json({
              success: false,
              code: win.code || 'STAFF_VIEW_WINDOW_DENIED',
              message: 'Your role cannot view a draft outside the configured view window.',
            }, 403);
          }
        }
      }
      const safeData = canStaffViewCost(ctx) ? data : stripCostAndProfitFields(data);
      return c.json({ success: true, data: safeData });
    } catch (e: unknown) {
      if (e instanceof TypeError) return c.json({ success: false, message: e.message }, 400);
      return unavailable(c, 'Draft unavailable.');
    }
  });

  app.post('/api/owner/pos/phone-history', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.scope?.shopDb) return unauth(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid phone query JSON.' }, 400);
    try {
      const rawData = await findOwnerSalesByPhone(ctx.scope.shopDb, {
        phone: body.phone as string | undefined,
        customerId: body.customerId as string | undefined,
      });
      const visible = filterRowsByStaffViewWindow(
        ctx,
        'sales',
        rawData,
        (r) => String(r.date || ''),
        dhakaTodayIso(),
      );
      const safeData = canStaffViewCost(ctx) ? visible : stripCostAndProfitFields(visible);
      return c.json({ success: true, data: safeData });
    } catch {
      return unavailable(c, 'Phone sales history unavailable.');
    }
  });

  app.post('/api/owner/pos/profit-preview', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.scope?.shopDb) return unauth(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid profit preview JSON.' }, 400);
    try {
      const data = await previewOwnerPosProfit(ctx.scope.shopDb, body);
      const safeData = canStaffViewCost(ctx) ? data : stripCostAndProfitFields(data);
      return c.json({ success: true, data: safeData });
    } catch {
      return unavailable(c, 'Profit preview unavailable.');
    }
  });
}
