/**
 * M14-W5: Protected Super Admin Support Assisted Non-Financial Config HTTP Routes
 * (`/api/platform/saas/support/config/*` + fail-closed `/api/platform/support/erp/*` mutation guards).
 *
 * Security invariants:
 * - Flag-gated behind `PLATFORM_SAAS_CONTROL_ENABLED === 'true'` (`404` when off) for `/api/platform/saas/support/config/*`.
 * - Every route enforces `limitIngress`, `limitBody` (on POST/PUT/PATCH), live Super Admin session cookie
 *   (`__Host-shererp-platform-session`) verified in `CONTROL_DB`, and `Cache-Control: no-store`.
 * - Strict field allowlisting: NEVER spread raw request JSON and NEVER accept client-supplied `nowMs`
 *   over HTTP (server clock `Date.now()` is authoritative).
 * - Hard `403 SUPPORT_FINANCIAL_OR_DELETE_FORBIDDEN` catch-all guards on all delete/financial paths
 *   and all non-GET mutations under `/api/platform/support/erp/*` — even for Super Admin with valid TOTP.
 */
import { getCookie } from 'hono/cookie';
import type {
  HonoRouteAppLike,
  HonoRouteContextLike,
  HonoRouteMiddlewareLike,
  PlatformAdminRouteInstallerDeps,
} from '../types/worker-env.js';
import { PLATFORM_SESSION_COOKIE } from './m03-platform-signup-admin-routes.ts';
import { requireRolePermission } from './m14-platform-team-routes.ts';
import { requirePlatformSaasAdmin } from '../db/m14-saas-commerce.ts';
import {
  SUPPORT_FINANCIAL_OR_DELETE_ERROR_MESSAGE,
  readSupportSafeConfig,
  updateSupportSafeConfig,
} from '../db/m14-support-config-edit.ts';

interface SupportConfigRouteAppLike extends HonoRouteAppLike {
  delete?(path: string, ...handlers: readonly HonoRouteMiddlewareLike[]): unknown;
  put?(path: string, ...handlers: readonly HonoRouteMiddlewareLike[]): unknown;
  patch?(path: string, ...handlers: readonly HonoRouteMiddlewareLike[]): unknown;
}

export const PLATFORM_SUPPORT_CONFIG_ROUTES: readonly string[] = Object.freeze([
  '/api/platform/saas/support/config/read',
  '/api/platform/saas/support/config/update',
  '/api/platform/saas/support/config/delete',
  '/api/platform/saas/support/config/financial',
]);

export function registerPlatformSupportConfigRoutes(
  app: SupportConfigRouteAppLike,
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
  const readTokenArg = (c: HonoRouteContextLike): unknown => {
    const token = readToken(c);
    return staffAuthEnabled(c) ? { token, allowStaff: true } : token;
  };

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

  function respond(c: HonoRouteContextLike, res: Record<string, unknown>): Response {
    c.header('Cache-Control', 'no-store');
    const st = String(res.status ?? '');
    if (st === 'denied') return c.json({ error: 'Platform Super Admin session required' }, 401);
    if (st === 'forbidden' || st === 'totp-denied') {
      return c.json(
        {
          error: String(res.message || 'Forbidden'),
          ...(typeof res.code === 'string' ? { code: res.code } : {}),
        },
        403,
      );
    }
    if (st === 'rate-limited') {
      return c.json(
        {
          error: String(res.message || 'Too many attempts; try again later'),
          ...(typeof res.code === 'string' ? { code: res.code } : {}),
        },
        429,
      );
    }
    if (st === 'invalid') {
      return c.json(
        {
          error: String(res.message || 'Invalid request'),
          ...(typeof res.code === 'string' ? { code: res.code } : {}),
        },
        400,
      );
    }
    if (st === 'not-found') return c.json({ error: String(res.message || 'Not found') }, 404);
    if (st === 'conflict') {
      return c.json(
        {
          error: String(res.message || 'Conflict'),
          ...(typeof res.code === 'string' ? { code: res.code } : {}),
        },
        409,
      );
    }
    if (st === 'ok' || st === 'updated') {
      return c.json(res, 200);
    }
    return c.json(
      {
        error: String(res.message || 'Support safe config operation unavailable'),
        ...(typeof res.code === 'string' ? { code: res.code } : {}),
      },
      503,
    );
  }

  async function denyFinancialOrDelete(
    c: HonoRouteContextLike,
    { requireFlag }: { readonly requireFlag: boolean },
  ): Promise<Response> {
    c.header('Cache-Control', 'no-store');
    if (requireFlag && !enabled(c)) return c.notFound();
    const admin = await requirePlatformSaasAdmin(c.env?.CONTROL_DB, readTokenArg(c));
    if (!admin) {
      return c.json({ error: 'Platform Super Admin session required' }, 401);
    }
    return c.json(
      {
        error: SUPPORT_FINANCIAL_OR_DELETE_ERROR_MESSAGE,
        code: 'SUPPORT_FINANCIAL_OR_DELETE_FORBIDDEN',
      },
      403,
    );
  }

  app.post('/api/platform/saas/support/config/read', limitIngress, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    if (staffAuthEnabled(c)) {
      const check = await requireRolePermission(c.env?.CONTROL_DB, readToken(c), true, 'support.config_edit');
      if (!check.ok) {
        c.header('Cache-Control', 'no-store');
        return c.json({ error: check.message, code: check.code }, check.status);
      }
    }
    const body = await readJson(c);
    if (!body) return c.json({ error: 'Invalid JSON request' }, 400);
    const res = await readSupportSafeConfig(c.env, readTokenArg(c), {
      shopId: body.shopId,
      sessionId: body.sessionId,
      nowMs: Date.now(),
    });
    return respond(c, res);
  });

  app.post('/api/platform/saas/support/config/update', limitIngress, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    if (staffAuthEnabled(c)) {
      const check = await requireRolePermission(c.env?.CONTROL_DB, readToken(c), true, 'support.config_edit');
      if (!check.ok) {
        c.header('Cache-Control', 'no-store');
        return c.json({ error: check.message, code: check.code }, check.status);
      }
    }
    const body = await readJson(c);
    if (!body) return c.json({ error: 'Invalid JSON request' }, 400);
    const res = await updateSupportSafeConfig(c.env, readTokenArg(c), {
      shopId: body.shopId,
      sessionId: body.sessionId,
      configKey: body.configKey,
      value: body.value,
      reason: body.reason,
      totpCode: body.totpCode,
      operationId: body.operationId,
      action: body.action,
      operation: body.operation,
      domain: body.domain,
      table: body.table,
      nowMs: Date.now(),
    });
    return respond(c, res);
  });

  // Explicit fail-closed zero-delete & zero-financial guards
  app.post('/api/platform/saas/support/config/delete', limitIngress, limitBody, (c) =>
    denyFinancialOrDelete(c, { requireFlag: true }),
  );
  app.post('/api/platform/saas/support/config/financial', limitIngress, limitBody, (c) =>
    denyFinancialOrDelete(c, { requireFlag: true }),
  );
  app.post('/api/platform/saas/support/config/*', limitIngress, limitBody, (c) =>
    denyFinancialOrDelete(c, { requireFlag: true }),
  );

  if (typeof app.delete === 'function') {
    app.delete('/api/platform/saas/support/config/*', limitIngress, (c) =>
      denyFinancialOrDelete(c, { requireFlag: true }),
    );
    app.delete('/api/platform/support/erp/*', limitIngress, (c) =>
      denyFinancialOrDelete(c, { requireFlag: false }),
    );
  }
  if (typeof app.put === 'function') {
    app.put('/api/platform/saas/support/config/*', limitIngress, limitBody, (c) =>
      denyFinancialOrDelete(c, { requireFlag: true }),
    );
    app.put('/api/platform/support/erp/*', limitIngress, limitBody, (c) =>
      denyFinancialOrDelete(c, { requireFlag: false }),
    );
  }
  if (typeof app.patch === 'function') {
    app.patch('/api/platform/saas/support/config/*', limitIngress, limitBody, (c) =>
      denyFinancialOrDelete(c, { requireFlag: true }),
    );
    app.patch('/api/platform/support/erp/*', limitIngress, limitBody, (c) =>
      denyFinancialOrDelete(c, { requireFlag: false }),
    );
  }

  // Hard fail-closed guard on ANY POST mutation under /api/platform/support/erp/*
  // (GET /api/platform/support/erp/* continues to delegate to platformAuthWorker untouched.)
  app.post('/api/platform/support/erp/*', limitIngress, limitBody, (c) =>
    denyFinancialOrDelete(c, { requireFlag: false }),
  );
}
