/**
 * M03 Phase 2: Protected Super Admin Business Signup Approval HTTP routes.
 *
 * - Strictly requires `PLATFORM_SIGNUP_APPROVALS_ENABLED === 'true'` (`404` when off).
 * - Requires active Super Admin TOTP cookie (`__Host-shererp-platform-session`) verified
 *   against `CONTROL_DB` on every route.
 * - Zero URL query string parsing (filtered reads use POST JSON `/api/platform/signups/list`).
 */
import { getCookie } from 'hono/cookie';
import { CURRENT_PLATFORM_ADMIN_FROM } from '../auth/platform-superadmin-session.js';
import { hashOpaqueSessionToken } from '../auth/session-token.js';
import {
  approveBusinessSignup,
  listBusinessSignups,
  rejectBusinessSignup,
} from '../auth/platform-signup-requests.js';
import { resolveEmailProviderMode } from '../notifications/email-provider.js';
import { resolveProvisioningMode } from '../provisioning/shop-provisioning-router.js';
import { renderPlatformControlMvpHtml } from '../ui/platform-control-mvp-page.js';

export const PLATFORM_SESSION_COOKIE = '__Host-shererp-platform-session';

export function registerPlatformSignupAdminRoutes(
  app,
  {
    limitIngress = async (_c, next) => next(),
    limitBody = async (_c, next) => next(),
    sessionCookie = PLATFORM_SESSION_COOKIE,
  } = {},
) {
  if (typeof app?.get !== 'function' || typeof app?.post !== 'function') {
    throw new TypeError('Trusted Hono app instance required');
  }

  const enabled = c => c.env?.PLATFORM_SIGNUP_APPROVALS_ENABLED === 'true';
  const denied = c => c.json({ error: 'Platform Super Admin session required' }, 401);
  const unavailable = c => c.json({ error: 'Platform signup approvals unavailable' }, 503);

  async function readJson(c) {
    if (c.req.header('Content-Type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
      return null;
    }
    try {
      const body = await c.req.json();
      return body && typeof body === 'object' && !Array.isArray(body) ? body : null;
    } catch {
      return null;
    }
  }

  async function hasValidAdminSession(env, token) {
    if (typeof env?.CONTROL_DB?.prepare !== 'function' || !token) return false;
    const hash = await hashOpaqueSessionToken(token);
    if (!hash) return false;
    const row = await env.CONTROL_DB.prepare(`SELECT 1 ${CURRENT_PLATFORM_ADMIN_FROM}`).bind(hash).first();
    return Boolean(row);
  }

  // Protected Control Center MVP Approval Queue UI
  app.get('/control', async c => {
    if (!enabled(c)) return c.notFound();
    const token = getCookie(c, sessionCookie);
    if (!await hasValidAdminSession(c.env, token)) {
      c.header('Cache-Control', 'no-store');
      return c.redirect('/', 302);
    }
    c.header('Cache-Control', 'no-store');
    c.header('X-Content-Type-Options', 'nosniff');
    c.header('X-Frame-Options', 'DENY');
    c.header('Referrer-Policy', 'no-referrer');
    return c.body(
      renderPlatformControlMvpHtml({
        provisioningMode: resolveProvisioningMode(c.env),
        emailProvider: resolveEmailProviderMode(c.env),
      }),
      200,
      { 'Content-Type': 'text/html; charset=utf-8' },
    );
  });

  // Unfiltered GET list of recent signup applications
  app.get('/api/platform/signups', async c => {
    if (!enabled(c)) return c.notFound();
    const res = await listBusinessSignups(c.env?.CONTROL_DB, getCookie(c, sessionCookie));
    if (res.status === 'denied') return denied(c);
    if (res.status !== 'ok') return unavailable(c);
    c.header('Cache-Control', 'no-store');
    return c.json({ signups: res.signups }, 200);
  });

  // Filtered POST JSON list (zero URL query params)
  app.post('/api/platform/signups/list', limitIngress, limitBody, async c => {
    if (!enabled(c)) return c.notFound();
    const body = await readJson(c);
    if (!body) return c.json({ error: 'Invalid JSON request' }, 400);
    const statusFilter = typeof body.statusFilter === 'string' ? body.statusFilter : 'ALL';
    const limit = Number.isSafeInteger(body.limit) ? body.limit : 50;
    const res = await listBusinessSignups(c.env?.CONTROL_DB, getCookie(c, sessionCookie), { statusFilter, limit });
    if (res.status === 'denied') return denied(c);
    if (res.status !== 'ok') return unavailable(c);
    c.header('Cache-Control', 'no-store');
    return c.json({ signups: res.signups }, 200);
  });

  // Approve a PENDING business signup -> reserve shop, claim pool slot (in pool mode), email owner
  app.post('/api/platform/signups/approve', limitIngress, limitBody, async c => {
    if (!enabled(c)) return c.notFound();
    const body = await readJson(c);
    if (!body || typeof body.signupId !== 'string') {
      return c.json({ error: 'Valid signupId is required' }, 400);
    }
    const res = await approveBusinessSignup(c.env, getCookie(c, sessionCookie), {
      signupId: body.signupId,
      operationId: typeof body.operationId === 'string' ? body.operationId : crypto.randomUUID(),
    });
    if (res.status === 'denied') return denied(c);
    if (res.status === 'invalid') return c.json({ error: res.message }, 400);
    if (res.status === 'not-found') return c.json({ error: 'Signup application not found' }, 404);
    if (res.status === 'conflict') return c.json({ error: res.message }, 409);
    if (res.status !== 'approved') return unavailable(c);
    c.header('Cache-Control', 'no-store');
    return c.json(res, 200);
  });

  // Reject a PENDING business signup with optional reason
  app.post('/api/platform/signups/reject', limitIngress, limitBody, async c => {
    if (!enabled(c)) return c.notFound();
    const body = await readJson(c);
    if (!body || typeof body.signupId !== 'string') {
      return c.json({ error: 'Valid signupId is required' }, 400);
    }
    const res = await rejectBusinessSignup(c.env?.CONTROL_DB, getCookie(c, sessionCookie), {
      signupId: body.signupId,
      reason: typeof body.reason === 'string' ? body.reason : '',
    });
    if (res.status === 'denied') return denied(c);
    if (res.status === 'invalid') return c.json({ error: res.message }, 400);
    if (res.status === 'not-found') return c.json({ error: res.message }, 404);
    if (res.status !== 'rejected') return unavailable(c);
    c.header('Cache-Control', 'no-store');
    return c.json(res, 200);
  });
}
