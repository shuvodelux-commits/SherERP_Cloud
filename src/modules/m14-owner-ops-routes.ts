/**
 * M14-W6: Owner Tenant Portal Secondary Ops HTTP Routes (`/api/owner/portal/ops/*`).
 *
 * Security invariants:
 * - Flag-gated behind `OWNER_PORTAL_ENABLED === 'true'` (`404` when off).
 * - Runs `protectLogin` (HTTPS origin, Origin match, zero URL query strings -> 400, rate limit) & `limitBody`.
 * - Strictly Owner-only (Staff sessions rejected with `403 OWNER_SESSION_REQUIRED`).
 * - Strict owner-account isolation; never exposes internal ticket notes or unpublished drafts.
 */
import type {
  HonoRouteAppLike,
  HonoRouteContextLike,
  OwnerRouteInstallerDeps,
  VerifiedOwnerContext,
} from '../types/worker-env.js';
import {
  createOwnerOpsDataRequest,
  createOwnerOpsService,
  createOwnerOpsTicket,
  getOwnerOpsTicketDetail,
  listOwnerOpsAnnouncements,
  listOwnerOpsDataRequests,
  listOwnerOpsKbArticles,
  listOwnerOpsServices,
  listOwnerOpsSmsSenders,
  listOwnerOpsTickets,
  replyOwnerOpsTicket,
  requestOwnerOpsSmsSender,
} from '../db/m14-saas-ops.ts';

export const OWNER_OPS_ROUTES: readonly string[] = Object.freeze([
  '/api/owner/portal/ops/tickets/list',
  '/api/owner/portal/ops/tickets/create',
  '/api/owner/portal/ops/tickets/detail',
  '/api/owner/portal/ops/tickets/reply',
  '/api/owner/portal/ops/announcements/list',
  '/api/owner/portal/ops/services/list',
  '/api/owner/portal/ops/services/create',
  '/api/owner/portal/ops/data-requests/list',
  '/api/owner/portal/ops/data-requests/create',
  '/api/owner/portal/ops/kb/list',
  '/api/owner/portal/ops/sms-senders/list',
  '/api/owner/portal/ops/sms-senders/request',
]);

export function registerOwnerOpsRoutes(
  app: HonoRouteAppLike,
  { protectLogin, limitBody, currentOwnerContext }: OwnerRouteInstallerDeps = {},
): void {
  if (
    typeof app?.post !== 'function' ||
    typeof protectLogin !== 'function' ||
    typeof limitBody !== 'function' ||
    typeof currentOwnerContext !== 'function'
  ) {
    throw new TypeError('Trusted M03 Owner route integration required');
  }

  const resolveOwnerContext = currentOwnerContext;
  const enabled = (c: HonoRouteContextLike): boolean => c.env?.OWNER_PORTAL_ENABLED === 'true';

  async function readJsonBody(c: HonoRouteContextLike): Promise<Record<string, unknown> | null> {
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

  async function requireOwnerOnly(
    c: HonoRouteContextLike,
  ): Promise<{ readonly ok: true; readonly ctx: VerifiedOwnerContext } | { readonly ok: false; readonly response: Response }> {
    const ctx = await resolveOwnerContext(c);
    if (!ctx || !ctx.scope?.shopId) {
      return { ok: false, response: c.json({ success: false, message: 'Owner session required.' }, 401) };
    }
    if (ctx.isStaff === true) {
      return {
        ok: false,
        response: c.json(
          { success: false, code: 'OWNER_SESSION_REQUIRED', message: 'Owner session required for this action.' },
          403,
        ),
      };
    }
    return { ok: true, ctx };
  }

  function mapReply(c: HonoRouteContextLike, res: Record<string, unknown>): Response {
    const st = String(res.status ?? '');
    if (st === 'ok' || st === 'created') {
      const { status: _st, ...data } = res;
      return c.json({ success: true, data }, st === 'created' ? 201 : 200);
    }
    const code = typeof res.code === 'string' ? res.code : undefined;
    const message = typeof res.message === 'string' ? res.message : 'Request could not be processed.';
    if (st === 'invalid') return c.json({ success: false, ...(code ? { code } : {}), message }, 400);
    if (st === 'forbidden') return c.json({ success: false, ...(code ? { code } : {}), message }, 403);
    if (st === 'not-found') return c.json({ success: false, ...(code ? { code } : {}), message }, 404);
    if (st === 'conflict') return c.json({ success: false, ...(code ? { code } : {}), message }, 409);
    return c.json({ success: false, message: 'Owner Ops Portal temporarily unavailable.' }, 503);
  }

  // 1. Tickets
  app.post('/api/owner/portal/ops/tickets/list', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const auth = await requireOwnerOnly(c);
    if (!auth.ok) return auth.response;
    const body = await readJsonBody(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON request.' }, 400);
    return mapReply(c, await listOwnerOpsTickets(c.env?.CONTROL_DB, {
      shopId: auth.ctx.scope!.shopId,
      limit: body.limit,
      nowMs: Date.now(),
    }));
  });

  app.post('/api/owner/portal/ops/tickets/create', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const auth = await requireOwnerOnly(c);
    if (!auth.ok) return auth.response;
    const body = await readJsonBody(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON request.' }, 400);
    return mapReply(c, await createOwnerOpsTicket(c.env?.CONTROL_DB, {
      shopId: auth.ctx.scope!.shopId,
      actorId: auth.ctx.ownerSubject || auth.ctx.scope!.shopId,
      subject: body.subject,
      category: body.category,
      priority: body.priority,
      message: body.message,
      nowMs: Date.now(),
    }));
  });

  app.post('/api/owner/portal/ops/tickets/detail', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const auth = await requireOwnerOnly(c);
    if (!auth.ok) return auth.response;
    const body = await readJsonBody(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON request.' }, 400);
    return mapReply(c, await getOwnerOpsTicketDetail(c.env?.CONTROL_DB, {
      shopId: auth.ctx.scope!.shopId,
      ticketId: body.ticketId,
      nowMs: Date.now(),
    }));
  });

  app.post('/api/owner/portal/ops/tickets/reply', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const auth = await requireOwnerOnly(c);
    if (!auth.ok) return auth.response;
    const body = await readJsonBody(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON request.' }, 400);
    return mapReply(c, await replyOwnerOpsTicket(c.env?.CONTROL_DB, {
      shopId: auth.ctx.scope!.shopId,
      actorId: auth.ctx.ownerSubject || auth.ctx.scope!.shopId,
      ticketId: body.ticketId,
      body: body.body,
      nowMs: Date.now(),
    }));
  });

  // 2. Announcements
  app.post('/api/owner/portal/ops/announcements/list', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const auth = await requireOwnerOnly(c);
    if (!auth.ok) return auth.response;
    const body = await readJsonBody(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON request.' }, 400);
    return mapReply(c, await listOwnerOpsAnnouncements(c.env?.CONTROL_DB, {
      shopId: auth.ctx.scope!.shopId,
      limit: body.limit,
      nowMs: Date.now(),
    }));
  });

  // 3. Services
  app.post('/api/owner/portal/ops/services/list', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const auth = await requireOwnerOnly(c);
    if (!auth.ok) return auth.response;
    const body = await readJsonBody(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON request.' }, 400);
    return mapReply(c, await listOwnerOpsServices(c.env?.CONTROL_DB, {
      shopId: auth.ctx.scope!.shopId,
      limit: body.limit,
      nowMs: Date.now(),
    }));
  });

  app.post('/api/owner/portal/ops/services/create', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const auth = await requireOwnerOnly(c);
    if (!auth.ok) return auth.response;
    const body = await readJsonBody(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON request.' }, 400);
    return mapReply(c, await createOwnerOpsService(c.env?.CONTROL_DB, {
      shopId: auth.ctx.scope!.shopId,
      serviceType: body.serviceType,
      title: body.title,
      details: body.details,
      nowMs: Date.now(),
    }));
  });

  // 4. Data Requests
  app.post('/api/owner/portal/ops/data-requests/list', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const auth = await requireOwnerOnly(c);
    if (!auth.ok) return auth.response;
    const body = await readJsonBody(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON request.' }, 400);
    return mapReply(c, await listOwnerOpsDataRequests(c.env?.CONTROL_DB, {
      shopId: auth.ctx.scope!.shopId,
      limit: body.limit,
      nowMs: Date.now(),
    }));
  });

  app.post('/api/owner/portal/ops/data-requests/create', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const auth = await requireOwnerOnly(c);
    if (!auth.ok) return auth.response;
    const body = await readJsonBody(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON request.' }, 400);
    return mapReply(c, await createOwnerOpsDataRequest(c.env?.CONTROL_DB, {
      shopId: auth.ctx.scope!.shopId,
      requestType: body.requestType,
      reason: body.reason,
      nowMs: Date.now(),
    }));
  });

  // 5. Knowledge Base
  app.post('/api/owner/portal/ops/kb/list', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const auth = await requireOwnerOnly(c);
    if (!auth.ok) return auth.response;
    const body = await readJsonBody(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON request.' }, 400);
    return mapReply(c, await listOwnerOpsKbArticles(c.env?.CONTROL_DB, {
      category: body.category,
      limit: body.limit,
    }));
  });

  // 6. SMS Sender ID Approvals
  app.post('/api/owner/portal/ops/sms-senders/list', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const auth = await requireOwnerOnly(c);
    if (!auth.ok) return auth.response;
    const body = await readJsonBody(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON request.' }, 400);
    return mapReply(c, await listOwnerOpsSmsSenders(c.env?.CONTROL_DB, {
      shopId: auth.ctx.scope!.shopId,
      limit: body.limit,
      nowMs: Date.now(),
    }));
  });

  app.post('/api/owner/portal/ops/sms-senders/request', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const auth = await requireOwnerOnly(c);
    if (!auth.ok) return auth.response;
    const body = await readJsonBody(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON request.' }, 400);
    return mapReply(c, await requestOwnerOpsSmsSender(c.env?.CONTROL_DB, {
      shopId: auth.ctx.scope!.shopId,
      senderId: body.senderId,
      sampleMessage: body.sampleMessage,
      nowMs: Date.now(),
    }));
  });
}
