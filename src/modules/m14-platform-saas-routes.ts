/**
 * M14-W1: Protected Super Admin Unified SaaS Control Center HTTP Routes
 * (`/api/platform/saas/*`).
 *
 * Security invariants:
 * - Flag-gated behind `PLATFORM_SAAS_CONTROL_ENABLED === 'true'` (`404` when off).
 * - Every route enforces `limitIngress`, `limitBody` (on POST), and live TOTP-verified
 *   Super Admin session cookie (`__Host-shererp-platform-session`) verified in `CONTROL_DB`.
 * - Zero URL query string parsing (unfiltered GET only for `/reports/summary` and `/settings`;
 *   all filtered reads and writes use `POST` JSON).
 * - Control D1 metadata ONLY — zero tenant Shop D1 access from these routes.
 */
import { getCookie } from 'hono/cookie';
import type {
  HonoRouteAppLike,
  HonoRouteContextLike,
  PlatformAdminRouteInstallerDeps,
} from '../types/worker-env.js';
import { PLATFORM_SESSION_COOKIE } from './m03-platform-signup-admin-routes.ts';
import {
  adjustSaasSmsCredits,
  createSaasInvoice,
  createSaasRefund,
  getSaasInbox,
  getSaasReportsSummary,
  getSaasSettings,
  getSaasShopDetail,
  listSaasAuditLog,
  listSaasCatalog,
  listSaasInvoices,
  listSaasPayments,
  listSaasRefunds,
  listSaasShops,
  listSaasSmsLedger,
  processSaasRefund,
  updateSaasSettings,
  updateSaasSubscription,
  upsertSaasCatalogItem,
  verifySaasPayment,
} from '../db/m14-saas-commerce.ts';
import {
  createSaasSupportRequest,
  endSaasSupportSession,
  extendSaasSupportSession,
  listSaasSupportRequests,
  listSaasSupportSessions,
  startSaasSupportSession,
} from '../db/m14-saas-support.ts';

export const PLATFORM_SAAS_ROUTES: readonly string[] = Object.freeze([
  '/api/platform/saas/inbox',
  '/api/platform/saas/shops/list',
  '/api/platform/saas/shops/detail',
  '/api/platform/saas/subscriptions/update',
  '/api/platform/saas/catalog/list',
  '/api/platform/saas/catalog/upsert',
  '/api/platform/saas/invoices/list',
  '/api/platform/saas/invoices/create',
  '/api/platform/saas/payments/list',
  '/api/platform/saas/payments/verify',
  '/api/platform/saas/refunds/list',
  '/api/platform/saas/refunds/create',
  '/api/platform/saas/refunds/process',
  '/api/platform/saas/sms/ledger',
  '/api/platform/saas/sms/adjust',
  '/api/platform/saas/reports/summary',
  '/api/platform/saas/audit/list',
  '/api/platform/saas/settings',
  '/api/platform/saas/settings/update',
  '/api/platform/saas/support/requests/list',
  '/api/platform/saas/support/requests/create',
  '/api/platform/saas/support/sessions/start',
  '/api/platform/saas/support/sessions/extend',
  '/api/platform/saas/support/sessions/end',
  '/api/platform/saas/support/sessions/list',
]);

export function registerPlatformSaasRoutes(
  app: HonoRouteAppLike,
  {
    limitIngress = async (_c, next) => next(),
    limitBody = async (_c, next) => next(),
    sessionCookie = PLATFORM_SESSION_COOKIE,
  }: PlatformAdminRouteInstallerDeps = {},
): void {
  if (typeof app?.get !== 'function' || typeof app?.post !== 'function') {
    throw new TypeError('Trusted Hono app instance required');
  }

  const enabled = (c: HonoRouteContextLike): boolean =>
    c.env?.PLATFORM_SAAS_CONTROL_ENABLED === 'true';
  const readToken = (c: HonoRouteContextLike): string | undefined =>
    getCookie(c as Parameters<typeof getCookie>[0], sessionCookie);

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
    if (st === 'totp-denied') {
      return c.json({ error: String(res.message || 'Super Admin TOTP verification failed') }, 403);
    }
    if (st === 'invalid') return c.json({ error: String(res.message || 'Invalid request') }, 400);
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
    if (
      st === 'ok' ||
      st === 'created' ||
      st === 'approved' ||
      st === 'rejected' ||
      st === 'started' ||
      st === 'extended' ||
      st === 'ended'
    ) {
      return c.json(res, 200);
    }
    return c.json({ error: 'SaaS Control Center operation unavailable' }, 503);
  }

  app.post('/api/platform/saas/inbox', limitIngress, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const body = await readJson(c);
    if (!body) return c.json({ error: 'Invalid JSON request' }, 400);
    const res = await getSaasInbox(c.env?.CONTROL_DB, readToken(c));
    return respond(c, res);
  });

  app.post('/api/platform/saas/shops/list', limitIngress, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const body = await readJson(c);
    if (!body) return c.json({ error: 'Invalid JSON request' }, 400);
    const res = await listSaasShops(c.env?.CONTROL_DB, readToken(c), {
      search: body.search,
      statusFilter: body.statusFilter,
      limit: body.limit,
    });
    return respond(c, res);
  });

  app.post('/api/platform/saas/shops/detail', limitIngress, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const body = await readJson(c);
    if (!body) return c.json({ error: 'Invalid JSON request' }, 400);
    const res = await getSaasShopDetail(c.env?.CONTROL_DB, readToken(c), {
      shopId: body.shopId,
    });
    return respond(c, res);
  });

  app.post('/api/platform/saas/subscriptions/update', limitIngress, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const body = await readJson(c);
    if (!body) return c.json({ error: 'Invalid JSON request' }, 400);
    const res = await updateSaasSubscription(c.env?.CONTROL_DB, readToken(c), body);
    return respond(c, res);
  });

  app.post('/api/platform/saas/catalog/list', limitIngress, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const body = await readJson(c);
    if (!body) return c.json({ error: 'Invalid JSON request' }, 400);
    const res = await listSaasCatalog(c.env?.CONTROL_DB, readToken(c), {
      includeArchived: body.includeArchived,
    });
    return respond(c, res);
  });

  app.post('/api/platform/saas/catalog/upsert', limitIngress, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const body = await readJson(c);
    if (!body) return c.json({ error: 'Invalid JSON request' }, 400);
    const res = await upsertSaasCatalogItem(c.env?.CONTROL_DB, readToken(c), body);
    return respond(c, res);
  });

  app.post('/api/platform/saas/invoices/list', limitIngress, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const body = await readJson(c);
    if (!body) return c.json({ error: 'Invalid JSON request' }, 400);
    const res = await listSaasInvoices(c.env?.CONTROL_DB, readToken(c), body);
    return respond(c, res);
  });

  app.post('/api/platform/saas/invoices/create', limitIngress, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const body = await readJson(c);
    if (!body) return c.json({ error: 'Invalid JSON request' }, 400);
    const res = await createSaasInvoice(c.env?.CONTROL_DB, readToken(c), body);
    return respond(c, res);
  });

  app.post('/api/platform/saas/payments/list', limitIngress, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const body = await readJson(c);
    if (!body) return c.json({ error: 'Invalid JSON request' }, 400);
    const res = await listSaasPayments(c.env?.CONTROL_DB, readToken(c), body);
    return respond(c, res);
  });

  app.post('/api/platform/saas/payments/verify', limitIngress, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const body = await readJson(c);
    if (!body) return c.json({ error: 'Invalid JSON request' }, 400);
    const res = await verifySaasPayment(c.env?.CONTROL_DB, readToken(c), body);
    return respond(c, res);
  });

  app.post('/api/platform/saas/refunds/list', limitIngress, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const body = await readJson(c);
    if (!body) return c.json({ error: 'Invalid JSON request' }, 400);
    const res = await listSaasRefunds(c.env?.CONTROL_DB, readToken(c), body);
    return respond(c, res);
  });

  app.post('/api/platform/saas/refunds/create', limitIngress, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const body = await readJson(c);
    if (!body) return c.json({ error: 'Invalid JSON request' }, 400);
    const res = await createSaasRefund(c.env?.CONTROL_DB, readToken(c), body);
    return respond(c, res);
  });

  app.post('/api/platform/saas/refunds/process', limitIngress, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const body = await readJson(c);
    if (!body) return c.json({ error: 'Invalid JSON request' }, 400);
    const res = await processSaasRefund(c.env?.CONTROL_DB, readToken(c), body);
    return respond(c, res);
  });

  app.post('/api/platform/saas/sms/ledger', limitIngress, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const body = await readJson(c);
    if (!body) return c.json({ error: 'Invalid JSON request' }, 400);
    const res = await listSaasSmsLedger(c.env?.CONTROL_DB, readToken(c), body);
    return respond(c, res);
  });

  app.post('/api/platform/saas/sms/adjust', limitIngress, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const body = await readJson(c);
    if (!body) return c.json({ error: 'Invalid JSON request' }, 400);
    const res = await adjustSaasSmsCredits(c.env?.CONTROL_DB, readToken(c), body);
    return respond(c, res);
  });

  app.get('/api/platform/saas/reports/summary', limitIngress, async (c) => {
    if (!enabled(c)) return c.notFound();
    const res = await getSaasReportsSummary(c.env?.CONTROL_DB, readToken(c));
    return respond(c, res);
  });

  app.post('/api/platform/saas/audit/list', limitIngress, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const body = await readJson(c);
    if (!body) return c.json({ error: 'Invalid JSON request' }, 400);
    const res = await listSaasAuditLog(c.env?.CONTROL_DB, readToken(c), body);
    return respond(c, res);
  });

  app.get('/api/platform/saas/settings', limitIngress, async (c) => {
    if (!enabled(c)) return c.notFound();
    const res = await getSaasSettings(c.env?.CONTROL_DB, readToken(c));
    return respond(c, res);
  });

  app.post('/api/platform/saas/settings/update', limitIngress, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const body = await readJson(c);
    if (!body) return c.json({ error: 'Invalid JSON request' }, 400);
    const res = await updateSaasSettings(c.env?.CONTROL_DB, readToken(c), body);
    return respond(c, res);
  });

  app.post('/api/platform/saas/support/requests/list', limitIngress, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const body = await readJson(c);
    if (!body) return c.json({ error: 'Invalid JSON request' }, 400);
    const res = await listSaasSupportRequests(c.env?.CONTROL_DB, readToken(c), body);
    return respond(c, res);
  });

  app.post('/api/platform/saas/support/requests/create', limitIngress, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const body = await readJson(c);
    if (!body) return c.json({ error: 'Invalid JSON request' }, 400);
    const res = await createSaasSupportRequest(c.env?.CONTROL_DB, readToken(c), body);
    return respond(c, res);
  });

  app.post('/api/platform/saas/support/sessions/start', limitIngress, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const body = await readJson(c);
    if (!body) return c.json({ error: 'Invalid JSON request' }, 400);
    const res = await startSaasSupportSession(c.env?.CONTROL_DB, readToken(c), {
      ...body,
      env: c.env,
    });
    return respond(c, res);
  });

  app.post('/api/platform/saas/support/sessions/extend', limitIngress, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const body = await readJson(c);
    if (!body) return c.json({ error: 'Invalid JSON request' }, 400);
    const res = await extendSaasSupportSession(c.env?.CONTROL_DB, readToken(c), body);
    return respond(c, res);
  });

  app.post('/api/platform/saas/support/sessions/end', limitIngress, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const body = await readJson(c);
    if (!body) return c.json({ error: 'Invalid JSON request' }, 400);
    const res = await endSaasSupportSession(c.env?.CONTROL_DB, readToken(c), body);
    return respond(c, res);
  });

  app.post('/api/platform/saas/support/sessions/list', limitIngress, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const body = await readJson(c);
    if (!body) return c.json({ error: 'Invalid JSON request' }, 400);
    const res = await listSaasSupportSessions(c.env?.CONTROL_DB, readToken(c), body);
    return respond(c, res);
  });
}
