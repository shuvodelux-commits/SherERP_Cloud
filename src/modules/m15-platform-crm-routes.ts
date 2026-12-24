/**
 * M15-W1: Protected Demo+Trial CRM Leads, Activity Log, Outreach Templates &
 * Per-Admin In-App Notifications HTTP Routes (Issue #1195).
 *
 * Security invariants:
 * - Flag-gated behind `PLATFORM_SAAS_CONTROL_ENABLED === 'true'` (`404` when off).
 * - Zero URL query strings, strict field allowlisting, server `Date.now()` only, `Cache-Control: no-store`.
 * - KISS 5-Role RBAC:
 *   - `crm.read`: all 5 roles (`SUPER_ADMIN`, `OPS_ADMIN`, `BILLING_ADMIN`, `SUPPORT_AGENT`, `READ_ONLY_AUDITOR`).
 *   - `crm.manage`: `SUPER_ADMIN`, `OPS_ADMIN`, `SUPPORT_AGENT`.
 *   - `settings.manage` (`crm/templates/update`): `SUPER_ADMIN` only.
 */
import { getCookie } from 'hono/cookie';
import type {
  HonoRouteAppLike,
  HonoRouteContextLike,
  PlatformAdminRouteInstallerDeps,
} from '../types/worker-env.js';
import { PLATFORM_SESSION_COOKIE } from './m03-platform-signup-admin-routes.ts';
import { requireRolePermission } from './m14-platform-team-routes.ts';
import { getSaasInbox, requirePlatformSaasAdmin } from '../db/m14-saas-commerce.ts';
import {
  createCrmActivity,
  createCrmLead,
  getCrmLeadDetail,
  getCrmOutreachTemplates,
  listAdminNotifications,
  listCrmLeads,
  markAdminNotificationsRead,
  syncCrmLeadsFromSources,
  updateCrmLead,
  updateCrmOutreachTemplates,
} from '../db/m15-crm.ts';

export const PLATFORM_CRM_ROUTES = Object.freeze([
  '/api/platform/saas/crm/sync',
  '/api/platform/saas/crm/leads/list',
  '/api/platform/saas/crm/leads/detail',
  '/api/platform/saas/crm/leads/create',
  '/api/platform/saas/crm/leads/update',
  '/api/platform/saas/crm/activities/create',
  '/api/platform/saas/crm/templates',
  '/api/platform/saas/crm/templates/update',
  '/api/platform/saas/notifications/list',
  '/api/platform/saas/notifications/mark-read',
]);

export function registerPlatformCrmRoutes(
  app: HonoRouteAppLike,
  {
    limitIngress = async (_c, next) => next(),
    limitBody = async (_c, next) => next(),
    sessionCookie = PLATFORM_SESSION_COOKIE,
  }: PlatformAdminRouteInstallerDeps = {},
): void {
  if (typeof app?.get !== 'function' || typeof app?.post !== 'function') {
    throw new TypeError('Trusted M15 CRM route integration required');
  }

  const enabled = (c: HonoRouteContextLike): boolean =>
    c.env?.PLATFORM_SAAS_CONTROL_ENABLED === 'true';
  const staffAuthEnabled = (c: HonoRouteContextLike): boolean =>
    (c.env as { readonly PLATFORM_STAFF_AUTH_ENABLED?: unknown } | undefined)
      ?.PLATFORM_STAFF_AUTH_ENABLED === 'true';
  const readToken = (c: HonoRouteContextLike): string | undefined =>
    getCookie(c as Parameters<typeof getCookie>[0], sessionCookie);

  async function authorize(
    c: HonoRouteContextLike,
    permission: string,
  ): Promise<
    | { readonly ok: true; readonly tokenArg: unknown; readonly subject: string; readonly displayName: string }
    | { readonly ok: false; readonly res: Response }
  > {
    const token = readToken(c);
    if (!staffAuthEnabled(c)) {
      const admin = await requirePlatformSaasAdmin(c.env?.CONTROL_DB, token);
      if (!admin) {
        c.header('Cache-Control', 'no-store');
        return { ok: false, res: c.json({ error: 'Authentication required', code: 'UNAUTHENTICATED' }, 401) };
      }
      return { ok: true, tokenArg: token, subject: admin.subject, displayName: 'Root Super Admin' };
    }
    const check = await requireRolePermission(c.env?.CONTROL_DB, token, true, permission);
    if (!check.ok) {
      c.header('Cache-Control', 'no-store');
      return {
        ok: false,
        res: c.json({ error: check.message, code: check.code }, check.status),
      };
    }
    return {
      ok: true,
      tokenArg: { token, allowStaff: true },
      subject: check.principal.subject,
      displayName: check.principal.displayName,
    };
  }

  async function readJson(c: HonoRouteContextLike): Promise<Record<string, unknown> | null> {
    if (c.req.header('Content-Type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
      return null;
    }
    try {
      const parsed: unknown = await c.req.json();
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
      if (Object.prototype.hasOwnProperty.call(parsed, '__proto__')) return null;
      return parsed as Record<string, unknown>;
    } catch {
      return null;
    }
  }

  function respond(c: HonoRouteContextLike, res: Record<string, unknown>): Response {
    c.header('Cache-Control', 'no-store');
    const st = String(res?.status ?? 'unavailable');
    if (st === 'ok') return c.json(res, 200);
    if (st === 'denied') return c.json({ error: res.error || 'Authentication required', code: res.code || 'UNAUTHENTICATED' }, 401);
    if (st === 'forbidden') return c.json({ error: res.error || 'Forbidden', code: res.code }, 403);
    if (st === 'not-found') return c.json({ error: res.error || 'Not found', code: res.code }, 404);
    if (st === 'invalid') return c.json({ error: res.error || 'Invalid request', code: res.code }, 400);
    if (st === 'conflict') {
      return c.json(
        {
          error: res.error || 'Conflict',
          code: res.code,
          ...(res.existingLeadId !== undefined ? { existingLeadId: res.existingLeadId } : {}),
        },
        409,
      );
    }
    return c.json({ error: res.error || 'CRM operation unavailable', code: res.code }, 503);
  }

  // Enhanced inbox with additive CRM & notification fields (mounted before M14 default)
  app.post('/api/platform/saas/inbox', limitIngress, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const auth = await authorize(c, 'saas.read');
    if (!auth.ok) return auth.res;
    const body = await readJson(c);
    if (!body) return c.json({ error: 'Invalid JSON request' }, 400);
    const res = await getSaasInbox(c.env?.CONTROL_DB, auth.tokenArg, {
      nowMs: Date.now(),
      demoDb: c.env?.DEMO_DB ?? null,
      adminSubject: auth.subject,
    });
    return respond(c, res);
  });

  // 1. Sync Demo + Trial sources
  app.post('/api/platform/saas/crm/sync', limitIngress, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const auth = await authorize(c, 'crm.manage');
    if (!auth.ok) return auth.res;
    const body = await readJson(c);
    if (!body) return c.json({ error: 'Invalid JSON request' }, 400);
    const res = await syncCrmLeadsFromSources(c.env?.CONTROL_DB, c.env?.DEMO_DB ?? null, {
      nowMs: Date.now(),
    });
    return respond(c, res);
  });

  // 2. List CRM leads
  app.post('/api/platform/saas/crm/leads/list', limitIngress, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const auth = await authorize(c, 'crm.read');
    if (!auth.ok) return auth.res;
    const body = await readJson(c);
    if (!body) return c.json({ error: 'Invalid JSON request' }, 400);
    const res = await listCrmLeads(c.env?.CONTROL_DB, auth.tokenArg, {
      search: body.search,
      stage: body.stage,
      source: body.source,
      followupFilter: body.followupFilter,
      limit: body.limit,
      skipAutoSync: body.skipAutoSync === true,
      demoDb: c.env?.DEMO_DB ?? null,
      nowMs: Date.now(),
    });
    return respond(c, res);
  });

  // 3. Lead detail + immutable activity timeline + templates
  app.post('/api/platform/saas/crm/leads/detail', limitIngress, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const auth = await authorize(c, 'crm.read');
    if (!auth.ok) return auth.res;
    const body = await readJson(c);
    if (!body) return c.json({ error: 'Invalid JSON request' }, 400);
    const res = await getCrmLeadDetail(c.env?.CONTROL_DB, auth.tokenArg, {
      leadId: body.leadId,
    });
    return respond(c, res);
  });

  // 4. Create manual lead
  app.post('/api/platform/saas/crm/leads/create', limitIngress, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const auth = await authorize(c, 'crm.manage');
    if (!auth.ok) return auth.res;
    const body = await readJson(c);
    if (!body) return c.json({ error: 'Invalid JSON request' }, 400);
    const res = await createCrmLead(c.env?.CONTROL_DB, auth.tokenArg, {
      shopName: body.shopName,
      ownerName: body.ownerName,
      mobile: body.mobile,
      whatsappNumber: body.whatsappNumber,
      gmail: body.gmail,
      businessCategory: body.businessCategory,
      district: body.district,
      targetPlan: body.targetPlan,
      stage: body.stage,
      nextFollowupAtMs: body.nextFollowupAtMs,
      notesSummary: body.notesSummary,
      actorSubject: auth.subject,
      nowMs: Date.now(),
    });
    return respond(c, res);
  });

  // 5. Update lead contact / stage / follow-up
  app.post('/api/platform/saas/crm/leads/update', limitIngress, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const auth = await authorize(c, 'crm.manage');
    if (!auth.ok) return auth.res;
    const body = await readJson(c);
    if (!body) return c.json({ error: 'Invalid JSON request' }, 400);
    const res = await updateCrmLead(c.env?.CONTROL_DB, auth.tokenArg, {
      leadId: body.leadId,
      shopName: body.shopName,
      ownerName: body.ownerName,
      mobile: body.mobile,
      whatsappNumber: body.whatsappNumber,
      gmail: body.gmail,
      businessCategory: body.businessCategory,
      district: body.district,
      targetPlan: body.targetPlan,
      stage: body.stage,
      nextFollowupAtMs: body.nextFollowupAtMs,
      notesSummary: body.notesSummary,
      actorSubject: auth.subject,
      actorName: auth.displayName,
      nowMs: Date.now(),
    });
    return respond(c, res);
  });

  // 6. Log append-only activity
  app.post('/api/platform/saas/crm/activities/create', limitIngress, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const auth = await authorize(c, 'crm.manage');
    if (!auth.ok) return auth.res;
    const body = await readJson(c);
    if (!body) return c.json({ error: 'Invalid JSON request' }, 400);
    const res = await createCrmActivity(c.env?.CONTROL_DB, auth.tokenArg, {
      leadId: body.leadId,
      channel: body.channel,
      outcome: body.outcome,
      messagePreview: body.messagePreview,
      note: body.note,
      nextFollowupAtMs: body.nextFollowupAtMs,
      newStage: body.newStage,
      actorId: auth.subject,
      actorName: auth.displayName,
      nowMs: Date.now(),
    });
    return respond(c, res);
  });

  // 7. Read outreach templates (unfiltered GET)
  app.get('/api/platform/saas/crm/templates', limitIngress, async (c) => {
    if (!enabled(c)) return c.notFound();
    const auth = await authorize(c, 'crm.read');
    if (!auth.ok) return auth.res;
    const res = await getCrmOutreachTemplates(c.env?.CONTROL_DB, auth.tokenArg);
    return respond(c, res);
  });

  // 8. Update outreach templates (SUPER_ADMIN / settings.manage)
  app.post('/api/platform/saas/crm/templates/update', limitIngress, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const auth = await authorize(c, 'settings.manage');
    if (!auth.ok) return auth.res;
    const body = await readJson(c);
    if (!body) return c.json({ error: 'Invalid JSON request' }, 400);
    const res = await updateCrmOutreachTemplates(c.env?.CONTROL_DB, auth.tokenArg, {
      templates: body.templates,
      nowMs: Date.now(),
    });
    return respond(c, res);
  });

  // 9. Per-admin in-app notifications list
  app.post('/api/platform/saas/notifications/list', limitIngress, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const auth = await authorize(c, 'crm.read');
    if (!auth.ok) return auth.res;
    const body = await readJson(c);
    if (!body) return c.json({ error: 'Invalid JSON request' }, 400);
    const res = await listAdminNotifications(c.env?.CONTROL_DB, {
      adminSubject: auth.subject,
      unreadOnly: body.unreadOnly === true,
      limit: body.limit,
      demoDb: c.env?.DEMO_DB ?? null,
      nowMs: Date.now(),
    });
    return respond(c, res);
  });

  // 10. Mark notifications read for current admin only
  app.post('/api/platform/saas/notifications/mark-read', limitIngress, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const auth = await authorize(c, 'crm.read');
    if (!auth.ok) return auth.res;
    const body = await readJson(c);
    if (!body) return c.json({ error: 'Invalid JSON request' }, 400);
    const res = await markAdminNotificationsRead(c.env?.CONTROL_DB, {
      adminSubject: auth.subject,
      notificationIds: body.notificationIds,
      markAll: body.markAll === true,
      nowMs: Date.now(),
    });
    return respond(c, res);
  });
}
