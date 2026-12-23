/**
 * M14-W6 / M14-W7: Protected Control Center Secondary Ops HTTP Routes (`/api/platform/saas/ops/*`).
 *
 * Security invariants:
 * - Flag-gated behind `PLATFORM_SAAS_CONTROL_ENABLED === 'true'` (`404` when off).
 * - Every route enforces `limitIngress`, `limitBody`, live Admin cookie verified in `CONTROL_DB`,
 *   KISS 5-role RBAC when `PLATFORM_STAFF_AUTH_ENABLED === 'true'`, `Cache-Control: no-store`,
 *   and ZERO URL query parameters (`POST` JSON bodies only).
 * - Strict field allowlisting: never spread raw request JSON and never trust client `nowMs`.
 */
import { getCookie } from 'hono/cookie';
import type {
  HonoRouteAppLike,
  HonoRouteContextLike,
  PlatformAdminRouteInstallerDeps,
} from '../types/worker-env.js';
import { PLATFORM_SESSION_COOKIE } from './m03-platform-signup-admin-routes.ts';
import { requireRolePermission } from './m14-platform-team-routes.ts';
import {
  decideAdminOpsSmsSender,
  getAdminOpsTicketDetail,
  listAdminOpsAnnouncements,
  listAdminOpsDataRequests,
  listAdminOpsKbArticles,
  listAdminOpsServices,
  listAdminOpsSmsSenders,
  listAdminOpsTickets,
  replyAdminOpsTicket,
  updateAdminOpsDataRequest,
  updateAdminOpsService,
  updateAdminOpsTicketStatus,
  upsertAdminOpsAnnouncement,
  upsertAdminOpsKbArticle,
} from '../db/m14-saas-ops.ts';

export const PLATFORM_OPS_ROUTES: readonly string[] = Object.freeze([
  '/api/platform/saas/ops/tickets/list',
  '/api/platform/saas/ops/tickets/detail',
  '/api/platform/saas/ops/tickets/reply',
  '/api/platform/saas/ops/tickets/status',
  '/api/platform/saas/ops/announcements/list',
  '/api/platform/saas/ops/announcements/upsert',
  '/api/platform/saas/ops/services/list',
  '/api/platform/saas/ops/services/update',
  '/api/platform/saas/ops/data-requests/list',
  '/api/platform/saas/ops/data-requests/update',
  '/api/platform/saas/ops/kb/list',
  '/api/platform/saas/ops/kb/upsert',
  '/api/platform/saas/ops/sms-senders/list',
  '/api/platform/saas/ops/sms-senders/decide',
]);

export function registerPlatformOpsRoutes(
  app: HonoRouteAppLike,
  {
    limitIngress = async (_c, next) => next(),
    limitBody = async (_c, next) => next(),
    sessionCookie = PLATFORM_SESSION_COOKIE,
  }: PlatformAdminRouteInstallerDeps = {},
): void {
  if (typeof app?.post !== 'function') {
    throw new TypeError('Trusted Hono app instance required');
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
  ): Promise<{ readonly ok: true; readonly tokenArg: unknown } | { readonly ok: false; readonly res: Response }> {
    const token = readToken(c);
    if (!staffAuthEnabled(c)) {
      return { ok: true, tokenArg: token };
    }
    const check = await requireRolePermission(c.env?.CONTROL_DB, token, true, permission);
    if (!check.ok) {
      c.header('Cache-Control', 'no-store');
      return {
        ok: false,
        res: c.json({ error: check.message, code: check.code }, check.status),
      };
    }
    return { ok: true, tokenArg: { token, allowStaff: true } };
  }

  async function readJson(c: HonoRouteContextLike): Promise<Record<string, unknown> | null> {
    if (c.req.header('Content-Type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
      return null;
    }
    try {
      const parsed: unknown = await c.req.json();
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : null;
    } catch {
      return null;
    }
  }

  function respond(c: HonoRouteContextLike, res: Record<string, unknown>, createdStatus: 200 | 201 = 200): Response {
    c.header('Cache-Control', 'no-store');
    const st = String(res.status ?? '');
    if (st === 'denied') return c.json({ error: 'Platform Super Admin session required' }, 401);
    if (st === 'invalid') return c.json({ error: String(res.message || 'Invalid request') }, 400);
    if (st === 'not-found') return c.json({ error: String(res.message || 'Not found') }, 404);
    if (st === 'conflict') {
      return c.json(
        { error: String(res.message || 'Conflict'), ...(typeof res.code === 'string' ? { code: res.code } : {}) },
        409,
      );
    }
    if (st === 'created') return c.json(res, createdStatus);
    if (st === 'ok') return c.json(res, 200);
    return c.json({ error: 'Ops control module unavailable' }, 503);
  }

  // 1. Tickets
  app.post('/api/platform/saas/ops/tickets/list', limitIngress, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const auth = await authorize(c, 'tickets.read');
    if (!auth.ok) return auth.res;
    const body = await readJson(c);
    if (!body) return c.json({ error: 'Invalid JSON request' }, 400);
    return respond(c, await listAdminOpsTickets(c.env?.CONTROL_DB, auth.tokenArg, {
      status: body.status,
      shopId: body.shopId,
      limit: body.limit,
    }));
  });

  app.post('/api/platform/saas/ops/tickets/detail', limitIngress, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const auth = await authorize(c, 'tickets.read');
    if (!auth.ok) return auth.res;
    const body = await readJson(c);
    if (!body) return c.json({ error: 'Invalid JSON request' }, 400);
    return respond(c, await getAdminOpsTicketDetail(c.env?.CONTROL_DB, auth.tokenArg, {
      ticketId: body.ticketId,
    }));
  });

  app.post('/api/platform/saas/ops/tickets/reply', limitIngress, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const auth = await authorize(c, 'tickets.manage');
    if (!auth.ok) return auth.res;
    const body = await readJson(c);
    if (!body) return c.json({ error: 'Invalid JSON request' }, 400);
    return respond(
      c,
      await replyAdminOpsTicket(c.env?.CONTROL_DB, auth.tokenArg, {
        ticketId: body.ticketId,
        body: body.body,
        isInternal: body.isInternal,
        status: body.status,
        nowMs: Date.now(),
      }),
      201,
    );
  });

  app.post('/api/platform/saas/ops/tickets/status', limitIngress, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const auth = await authorize(c, 'tickets.manage');
    if (!auth.ok) return auth.res;
    const body = await readJson(c);
    if (!body) return c.json({ error: 'Invalid JSON request' }, 400);
    return respond(c, await updateAdminOpsTicketStatus(c.env?.CONTROL_DB, auth.tokenArg, {
      ticketId: body.ticketId,
      status: body.status,
      priority: body.priority,
      nowMs: Date.now(),
    }));
  });

  // 2. Announcements
  app.post('/api/platform/saas/ops/announcements/list', limitIngress, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const auth = await authorize(c, 'ops.read');
    if (!auth.ok) return auth.res;
    const body = await readJson(c);
    if (!body) return c.json({ error: 'Invalid JSON request' }, 400);
    return respond(c, await listAdminOpsAnnouncements(c.env?.CONTROL_DB, auth.tokenArg, {
      status: body.status,
      limit: body.limit,
    }));
  });

  app.post('/api/platform/saas/ops/announcements/upsert', limitIngress, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const auth = await authorize(c, 'announcements.manage');
    if (!auth.ok) return auth.res;
    const body = await readJson(c);
    if (!body) return c.json({ error: 'Invalid JSON request' }, 400);
    return respond(c, await upsertAdminOpsAnnouncement(c.env?.CONTROL_DB, auth.tokenArg, {
      announcementId: body.announcementId,
      title: body.title,
      titleBn: body.titleBn,
      body: body.body,
      bodyBn: body.bodyBn,
      audience: body.audience,
      severity: body.severity,
      status: body.status,
      startsAtMs: body.startsAtMs,
      endsAtMs: body.endsAtMs,
      nowMs: Date.now(),
    }));
  });

  // 3. Services
  app.post('/api/platform/saas/ops/services/list', limitIngress, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const auth = await authorize(c, 'services.read');
    if (!auth.ok) return auth.res;
    const body = await readJson(c);
    if (!body) return c.json({ error: 'Invalid JSON request' }, 400);
    return respond(c, await listAdminOpsServices(c.env?.CONTROL_DB, auth.tokenArg, {
      status: body.status,
      limit: body.limit,
    }));
  });

  app.post('/api/platform/saas/ops/services/update', limitIngress, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const auth = await authorize(c, 'services.manage');
    if (!auth.ok) return auth.res;
    const body = await readJson(c);
    if (!body) return c.json({ error: 'Invalid JSON request' }, 400);
    return respond(c, await updateAdminOpsService(c.env?.CONTROL_DB, auth.tokenArg, {
      serviceId: body.serviceId,
      status: body.status,
      resolutionNote: body.resolutionNote,
      nowMs: Date.now(),
    }));
  });

  // 4. Data Requests
  app.post('/api/platform/saas/ops/data-requests/list', limitIngress, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const auth = await authorize(c, 'ops.read');
    if (!auth.ok) return auth.res;
    const body = await readJson(c);
    if (!body) return c.json({ error: 'Invalid JSON request' }, 400);
    return respond(c, await listAdminOpsDataRequests(c.env?.CONTROL_DB, auth.tokenArg, {
      status: body.status,
      limit: body.limit,
    }));
  });

  app.post('/api/platform/saas/ops/data-requests/update', limitIngress, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const auth = await authorize(c, 'data_requests.manage');
    if (!auth.ok) return auth.res;
    const body = await readJson(c);
    if (!body) return c.json({ error: 'Invalid JSON request' }, 400);
    return respond(c, await updateAdminOpsDataRequest(c.env?.CONTROL_DB, auth.tokenArg, {
      requestId: body.requestId,
      status: body.status,
      resolutionNote: body.resolutionNote,
      nowMs: Date.now(),
    }));
  });

  // 5. Knowledge Base
  app.post('/api/platform/saas/ops/kb/list', limitIngress, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const auth = await authorize(c, 'kb.read');
    if (!auth.ok) return auth.res;
    const body = await readJson(c);
    if (!body) return c.json({ error: 'Invalid JSON request' }, 400);
    return respond(c, await listAdminOpsKbArticles(c.env?.CONTROL_DB, auth.tokenArg, {
      status: body.status,
      category: body.category,
      limit: body.limit,
    }));
  });

  app.post('/api/platform/saas/ops/kb/upsert', limitIngress, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const auth = await authorize(c, 'kb.manage');
    if (!auth.ok) return auth.res;
    const body = await readJson(c);
    if (!body) return c.json({ error: 'Invalid JSON request' }, 400);
    return respond(c, await upsertAdminOpsKbArticle(c.env?.CONTROL_DB, auth.tokenArg, {
      articleId: body.articleId,
      slug: body.slug,
      title: body.title,
      titleBn: body.titleBn,
      category: body.category,
      body: body.body,
      bodyBn: body.bodyBn,
      status: body.status,
      nowMs: Date.now(),
    }));
  });

  // 6. SMS Sender ID Approvals
  app.post('/api/platform/saas/ops/sms-senders/list', limitIngress, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const auth = await authorize(c, 'ops.read');
    if (!auth.ok) return auth.res;
    const body = await readJson(c);
    if (!body) return c.json({ error: 'Invalid JSON request' }, 400);
    return respond(c, await listAdminOpsSmsSenders(c.env?.CONTROL_DB, auth.tokenArg, {
      status: body.status,
      limit: body.limit,
    }));
  });

  app.post('/api/platform/saas/ops/sms-senders/decide', limitIngress, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const auth = await authorize(c, 'sms_senders.manage');
    if (!auth.ok) return auth.res;
    const body = await readJson(c);
    if (!body) return c.json({ error: 'Invalid JSON request' }, 400);
    return respond(c, await decideAdminOpsSmsSender(c.env?.CONTROL_DB, auth.tokenArg, {
      requestId: body.requestId,
      decision: body.decision,
      note: body.note,
      nowMs: Date.now(),
    }));
  });
}
