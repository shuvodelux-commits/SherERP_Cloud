/**
 * M17-W1: Unified Demo, Trial & Paid Store Account Controls HTTP Routes (Issue #1210).
 *
 * Endpoints:
 * - POST /api/platform/saas/shops/account-control   (permission: shops.control)
 * - POST /api/platform/saas/demo-accounts/list      (permission: demo.control or crm.read)
 * - POST /api/platform/saas/demo-accounts/control   (permission: demo.control)
 * - POST /api/platform/saas/demo-accounts/global-pause (permission: demo.control)
 */
import { getCookie } from 'hono/cookie';
import type {
  D1DatabaseLike,
  HonoRouteAppLike,
  HonoRouteContextLike,
  PlatformAdminRouteInstallerDeps,
} from '../types/worker-env.js';
import { PLATFORM_SESSION_COOKIE } from './m03-platform-signup-admin-routes.ts';
import { requireRolePermission } from './m14-platform-team-routes.ts';
import { hasPlatformPermission, resolvePlatformAdminPrincipal } from '../auth/platform-staff-auth.ts';
import {
  applyDemoAccountControl,
  applyShopAccountControl,
  listDemoAccountsWithControls,
  setDemoStoreGlobalPause,
} from '../db/m17-account-controls.ts';

export const PLATFORM_ACCOUNT_CONTROL_ROUTES = Object.freeze([
  '/api/platform/saas/shops/account-control',
  '/api/platform/saas/demo-accounts/list',
  '/api/platform/saas/demo-accounts/control',
  '/api/platform/saas/demo-accounts/global-pause',
]);

interface DemoDbEnvView {
  readonly DEMO_DB?: D1DatabaseLike | null;
  readonly PLATFORM_STAFF_AUTH_ENABLED?: unknown;
}

export function registerPlatformAccountControlRoutes(
  app: HonoRouteAppLike,
  {
    limitIngress = async (_c, next) => next(),
    limitBody = async (_c, next) => next(),
    sessionCookie = PLATFORM_SESSION_COOKIE,
  }: PlatformAdminRouteInstallerDeps = {},
): void {
  if (typeof app?.post !== 'function') {
    throw new TypeError('Trusted M17 account control route integration required');
  }

  const enabled = (c: HonoRouteContextLike): boolean =>
    c.env?.PLATFORM_SAAS_CONTROL_ENABLED === 'true';
  const staffAuthEnabled = (c: HonoRouteContextLike): boolean =>
    (c.env as DemoDbEnvView | undefined)?.PLATFORM_STAFF_AUTH_ENABLED === 'true';
  const readToken = (c: HonoRouteContextLike): string | undefined =>
    getCookie(c as Parameters<typeof getCookie>[0], sessionCookie);
  const readDemoDb = (c: HonoRouteContextLike): D1DatabaseLike | null =>
    ((c.env as DemoDbEnvView | undefined)?.DEMO_DB ?? null) as D1DatabaseLike | null;

  async function authorize(
    c: HonoRouteContextLike,
    permission: string,
    alternateReadPermission?: string,
  ): Promise<{ readonly ok: true; readonly tokenArg: unknown } | { readonly ok: false; readonly res: Response }> {
    const token = readToken(c);
    if (!staffAuthEnabled(c)) {
      return { ok: true, tokenArg: token };
    }
    if (alternateReadPermission) {
      const principal = await resolvePlatformAdminPrincipal(c.env?.CONTROL_DB, token, true);
      if (!principal) {
        c.header('Cache-Control', 'no-store');
        return {
          ok: false,
          res: c.json({ error: 'Valid Control Center session required.', code: 'UNAUTHENTICATED' }, 401),
        };
      }
      if (
        !hasPlatformPermission(principal, permission) &&
        !hasPlatformPermission(principal, alternateReadPermission)
      ) {
        c.header('Cache-Control', 'no-store');
        return {
          ok: false,
          res: c.json(
            {
              error: `Role ${principal.role} does not have permission '${permission}'.`,
              code: 'INSUFFICIENT_ROLE_PERMISSION',
            },
            403,
          ),
        };
      }
      return { ok: true, tokenArg: { token, allowStaff: true } };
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
    if (st === 'denied') {
      return c.json({ error: res.error || res.message || 'Authentication required', code: res.code || 'UNAUTHENTICATED' }, 401);
    }
    if (st === 'forbidden') {
      return c.json({ error: res.error || res.message || 'Forbidden', code: res.code }, 403);
    }
    if (st === 'not-found') {
      return c.json({ error: res.error || res.message || 'Not found', code: res.code }, 404);
    }
    if (st === 'invalid') {
      return c.json({ error: res.error || res.message || 'Invalid request', code: res.code }, 400);
    }
    if (st === 'conflict') {
      return c.json({ error: res.error || res.message || 'Conflict', code: res.code }, 409);
    }
    return c.json({ error: res.error || res.message || 'Account control operation unavailable', code: res.code }, 503);
  }

  app.post('/api/platform/saas/shops/account-control', limitIngress, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const auth = await authorize(c, 'shops.control');
    if (!auth.ok) return auth.res;
    const body = await readJson(c);
    if (!body) return c.json({ error: 'Invalid JSON request' }, 400);
    const res = await applyShopAccountControl(c.env?.CONTROL_DB, auth.tokenArg, {
      shopId: body.shopId,
      action: body.action,
      reason: body.reason,
      days: body.days,
      nowMs: Date.now(),
    });
    return respond(c, res);
  });

  app.post('/api/platform/saas/demo-accounts/list', limitIngress, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const auth = await authorize(c, 'demo.control', 'crm.read');
    if (!auth.ok) return auth.res;
    const body = await readJson(c);
    if (!body) return c.json({ error: 'Invalid JSON request' }, 400);
    const res = await listDemoAccountsWithControls(c.env?.CONTROL_DB, readDemoDb(c), auth.tokenArg, {
      search: body.search,
      statusFilter: body.statusFilter,
      limit: body.limit,
    });
    return respond(c, res);
  });

  app.post('/api/platform/saas/demo-accounts/control', limitIngress, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const auth = await authorize(c, 'demo.control');
    if (!auth.ok) return auth.res;
    const body = await readJson(c);
    if (!body) return c.json({ error: 'Invalid JSON request' }, 400);
    const res = await applyDemoAccountControl(c.env?.CONTROL_DB, readDemoDb(c), auth.tokenArg, {
      canonicalGmail: body.canonicalGmail,
      mobileKey: body.mobileKey,
      action: body.action,
      reason: body.reason,
      newCategory: body.newCategory,
      nowMs: Date.now(),
    });
    return respond(c, res);
  });

  app.post('/api/platform/saas/demo-accounts/global-pause', limitIngress, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const auth = await authorize(c, 'demo.control');
    if (!auth.ok) return auth.res;
    const body = await readJson(c);
    if (!body) return c.json({ error: 'Invalid JSON request' }, 400);
    const res = await setDemoStoreGlobalPause(c.env?.CONTROL_DB, readDemoDb(c), auth.tokenArg, {
      paused: body.paused,
      pauseMessage: body.pauseMessage,
      nowMs: Date.now(),
    });
    return respond(c, res);
  });
}
