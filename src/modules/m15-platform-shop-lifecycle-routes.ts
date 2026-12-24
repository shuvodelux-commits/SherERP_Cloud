/**
 * M15-W1: Protected Two-Stage Shop Delete, Restore & Pool D1 Purge HTTP Routes
 * (`/api/platform/saas/shops/{delete,restore,purge}` + lifecycle-aware `list`/`detail`, Issue #1195).
 *
 * Security invariants:
 * - Flag-gated behind `PLATFORM_SAAS_CONTROL_ENABLED === 'true'` (`404` when off).
 * - Zero URL query strings (`POST` JSON only), strict field allowlisting, server `Date.now()` only.
 * - `shops/delete` & `shops/restore` require `SUPER_ADMIN` (`shops.delete`).
 * - `shops/purge` requires `SUPER_ADMIN` (`shops.purge`) + exact `confirmShopName` + live 6-digit TOTP
 *   replay-fenced cross-surface + hard-blocks `PLATFORM_PILOT_DB` (`403 PILOT_SHOP_PURGE_FORBIDDEN`).
 */
import { getCookie } from 'hono/cookie';
import type {
  HonoRouteAppLike,
  HonoRouteContextLike,
  PlatformAdminRouteInstallerDeps,
} from '../types/worker-env.js';
import { PLATFORM_SESSION_COOKIE } from './m03-platform-signup-admin-routes.ts';
import { requireRolePermission } from './m14-platform-team-routes.ts';
import { getSaasShopDetail, listSaasShops } from '../db/m14-saas-commerce.ts';
import {
  purgeAndReleaseSaasShop,
  restoreSaasShop,
  softDeleteSaasShop,
} from '../db/m15-shop-lifecycle.ts';

export const PLATFORM_SHOP_LIFECYCLE_ROUTES = Object.freeze([
  '/api/platform/saas/shops/delete',
  '/api/platform/saas/shops/restore',
  '/api/platform/saas/shops/purge',
]);

export function registerPlatformShopLifecycleRoutes(
  app: HonoRouteAppLike,
  {
    limitIngress = async (_c, next) => next(),
    limitBody = async (_c, next) => next(),
    sessionCookie = PLATFORM_SESSION_COOKIE,
  }: PlatformAdminRouteInstallerDeps = {},
): void {
  if (typeof app?.post !== 'function') {
    throw new TypeError('Trusted M15 shop lifecycle route integration required');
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
    if (st === 'forbidden' || st === 'totp-denied') {
      return c.json({ error: res.error || res.message || 'Forbidden', code: res.code }, 403);
    }
    if (st === 'not-found') return c.json({ error: res.error || res.message || 'Not found', code: res.code }, 404);
    if (st === 'invalid') return c.json({ error: res.error || res.message || 'Invalid request', code: res.code }, 400);
    if (st === 'conflict') {
      return c.json(
        {
          error: res.error || res.message || 'Conflict',
          code: res.code,
          ...(res.warnings !== undefined ? { warnings: res.warnings } : {}),
        },
        409,
      );
    }
    if (st === 'rate-limited') return c.json({ error: res.error || res.message || 'Too many requests', code: res.code }, 429);
    return c.json({ error: res.error || 'SaaS Control Center operation unavailable', code: res.code }, 503);
  }

  // Lifecycle-aware shops/list & shops/detail (mounted before M14 defaults to forward additive M15 filters/pilot IDs)
  app.post('/api/platform/saas/shops/list', limitIngress, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const auth = await authorize(c, 'shops.read');
    if (!auth.ok) return auth.res;
    const body = await readJson(c);
    if (!body) return c.json({ error: 'Invalid JSON request' }, 400);
    const res = await listSaasShops(c.env?.CONTROL_DB, auth.tokenArg, {
      search: body.search,
      statusFilter: body.statusFilter,
      lifecycleFilter: body.lifecycleFilter,
      pilotShopId: c.env?.PLATFORM_PILOT_SHOP_ID,
      pilotD1Id: c.env?.PLATFORM_PILOT_D1_ID,
      limit: body.limit,
    });
    return respond(c, res);
  });

  app.post('/api/platform/saas/shops/detail', limitIngress, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const auth = await authorize(c, 'shops.read');
    if (!auth.ok) return auth.res;
    const body = await readJson(c);
    if (!body) return c.json({ error: 'Invalid JSON request' }, 400);
    const res = await getSaasShopDetail(c.env?.CONTROL_DB, auth.tokenArg, {
      shopId: body.shopId,
      pilotShopId: c.env?.PLATFORM_PILOT_SHOP_ID,
      pilotD1Id: c.env?.PLATFORM_PILOT_D1_ID,
      nowMs: Date.now(),
    });
    return respond(c, res);
  });

  // Stage 1: Safe Soft Delete (SUPER_ADMIN only)
  app.post('/api/platform/saas/shops/delete', limitIngress, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const auth = await authorize(c, 'shops.delete');
    if (!auth.ok) return auth.res;
    const body = await readJson(c);
    if (!body) return c.json({ error: 'Invalid JSON request' }, 400);
    const res = await softDeleteSaasShop(c.env?.CONTROL_DB, auth.tokenArg, {
      shopId: body.shopId,
      reason: body.reason,
      acknowledgeBillingWarning: body.acknowledgeBillingWarning === true,
      env: c.env,
      nowMs: Date.now(),
    });
    return respond(c, res);
  });

  // Restore while SOFT_DELETED (SUPER_ADMIN only)
  app.post('/api/platform/saas/shops/restore', limitIngress, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const auth = await authorize(c, 'shops.delete');
    if (!auth.ok) return auth.res;
    const body = await readJson(c);
    if (!body) return c.json({ error: 'Invalid JSON request' }, 400);
    const res = await restoreSaasShop(c.env?.CONTROL_DB, auth.tokenArg, {
      shopId: body.shopId,
      reason: body.reason,
      nowMs: Date.now(),
    });
    return respond(c, res);
  });

  // Stage 2: Permanent Purge & Pool D1 Recycle (SUPER_ADMIN + TOTP + exact shop name; Pilot 403)
  app.post('/api/platform/saas/shops/purge', limitIngress, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const auth = await authorize(c, 'shops.purge');
    if (!auth.ok) return auth.res;
    const body = await readJson(c);
    if (!body) return c.json({ error: 'Invalid JSON request' }, 400);
    const res = await purgeAndReleaseSaasShop(c.env?.CONTROL_DB, auth.tokenArg, {
      shopId: body.shopId,
      confirmShopName: body.confirmShopName,
      totpCode: body.totpCode,
      reason: body.reason,
      env: c.env,
      nowMs: Date.now(),
    });
    return respond(c, res);
  });
}
