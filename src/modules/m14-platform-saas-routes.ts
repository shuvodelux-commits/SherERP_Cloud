/**
 * M14-W1 / M14-W7: Protected Unified SaaS Control Center HTTP Routes
 * (`/api/platform/saas/*`).
 *
 * Security invariants:
 * - Flag-gated behind `PLATFORM_SAAS_CONTROL_ENABLED === 'true'` (`404` when off).
 * - Every route enforces `limitIngress`, `limitBody` (on POST), live session cookie
 *   (`__Host-shererp-platform-session`) verified in `CONTROL_DB`, and KISS 5-role RBAC
 *   when `PLATFORM_STAFF_AUTH_ENABLED === 'true'`.
 * - Zero URL query string parsing (unfiltered GET only for `/reports/summary` and `/settings`;
 *   all filtered reads and writes use `POST` JSON).
 * - Strict field allowlisting on every route: NEVER spread raw request JSON and NEVER
 *   accept client-supplied `nowMs` over HTTP (server clock `Date.now()` is authoritative).
 * - Control D1 metadata ONLY — zero tenant Shop D1 access from these routes.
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
  adjustSaasSmsCredits,
  createSaasInvoice,
  createSaasRefund,
  deleteSaasCatalogItem,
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
  '/api/platform/saas/catalog/delete',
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

  function respond(c: HonoRouteContextLike, res: Record<string, unknown>): Response {
    c.header('Cache-Control', 'no-store');
    const st = String(res.status ?? '');
    if (st === 'denied') return c.json({ error: 'Platform Super Admin session required' }, 401);
    if (st === 'totp-denied') {
      return c.json(
        {
          error: String(res.message || 'Super Admin TOTP verification failed'),
          ...(typeof res.code === 'string' ? { code: res.code } : {}),
        },
        403,
      );
    }
    if (st === 'rate-limited') {
      return c.json({ error: String(res.message || 'Too many attempts; try again later') }, 429);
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
    const auth = await authorize(c, 'saas.read');
    if (!auth.ok) return auth.res;
    const body = await readJson(c);
    if (!body) return c.json({ error: 'Invalid JSON request' }, 400);
    const res = await getSaasInbox(c.env?.CONTROL_DB, auth.tokenArg, { nowMs: Date.now() });
    return respond(c, res);
  });

  app.post('/api/platform/saas/shops/list', limitIngress, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const auth = await authorize(c, 'shops.read');
    if (!auth.ok) return auth.res;
    const body = await readJson(c);
    if (!body) return c.json({ error: 'Invalid JSON request' }, 400);
    const res = await listSaasShops(c.env?.CONTROL_DB, auth.tokenArg, {
      search: body.search,
      statusFilter: body.statusFilter,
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
      nowMs: Date.now(),
    });
    return respond(c, res);
  });

  app.post('/api/platform/saas/subscriptions/update', limitIngress, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const auth = await authorize(c, 'subscriptions.manage');
    if (!auth.ok) return auth.res;
    const body = await readJson(c);
    if (!body) return c.json({ error: 'Invalid JSON request' }, 400);
    const res = await updateSaasSubscription(c.env?.CONTROL_DB, auth.tokenArg, {
      ownerAccountId: body.ownerAccountId,
      shopId: body.shopId,
      planCode: body.planCode,
      status: body.status,
      addDays: body.addDays,
      endsAtMs: body.endsAtMs,
      graceEndsAtMs: body.graceEndsAtMs,
      expiryNote: body.expiryNote,
      billingState: body.billingState,
      frozenReason: body.frozenReason,
      reason: body.reason,
      nowMs: Date.now(),
    });
    return respond(c, res);
  });

  app.post('/api/platform/saas/catalog/list', limitIngress, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const auth = await authorize(c, 'catalog.read');
    if (!auth.ok) return auth.res;
    const body = await readJson(c);
    if (!body) return c.json({ error: 'Invalid JSON request' }, 400);
    const res = await listSaasCatalog(c.env?.CONTROL_DB, auth.tokenArg, {
      includeArchived: body.includeArchived,
    });
    return respond(c, res);
  });

  app.post('/api/platform/saas/catalog/upsert', limitIngress, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const auth = await authorize(c, 'catalog.manage');
    if (!auth.ok) return auth.res;
    const body = await readJson(c);
    if (!body) return c.json({ error: 'Invalid JSON request' }, 400);
    const res = await upsertSaasCatalogItem(c.env?.CONTROL_DB, auth.tokenArg, {
      entity: body.entity,
      code: body.code,
      name: body.name,
      description: body.description,
      priceMinor: body.priceMinor,
      maxShops: body.maxShops,
      maxUsers: body.maxUsers,
      features: body.features,
      kind: body.kind,
      payload: body.payload,
      discountType: body.discountType,
      discountValue: body.discountValue,
      validFromMs: body.validFromMs,
      validToMs: body.validToMs,
      maxRedemptions: body.maxRedemptions,
      status: body.status,
      nowMs: Date.now(),
    });
    return respond(c, res);
  });

  app.post('/api/platform/saas/catalog/delete', limitIngress, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const auth = await authorize(c, 'catalog.manage');
    if (!auth.ok) return auth.res;
    const body = await readJson(c);
    if (!body) return c.json({ error: 'Invalid JSON request' }, 400);
    const res = await deleteSaasCatalogItem(c.env?.CONTROL_DB, auth.tokenArg, {
      entity: body.entity,
      code: body.code,
      nowMs: Date.now(),
    });
    return respond(c, res);
  });

  app.post('/api/platform/saas/invoices/list', limitIngress, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const auth = await authorize(c, 'billing.read');
    if (!auth.ok) return auth.res;
    const body = await readJson(c);
    if (!body) return c.json({ error: 'Invalid JSON request' }, 400);
    const res = await listSaasInvoices(c.env?.CONTROL_DB, auth.tokenArg, {
      ownerAccountId: body.ownerAccountId,
      shopId: body.shopId,
      status: body.status,
      limit: body.limit,
    });
    return respond(c, res);
  });

  app.post('/api/platform/saas/invoices/create', limitIngress, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const auth = await authorize(c, 'invoices.manage');
    if (!auth.ok) return auth.res;
    const body = await readJson(c);
    if (!body) return c.json({ error: 'Invalid JSON request' }, 400);
    const res = await createSaasInvoice(c.env?.CONTROL_DB, auth.tokenArg, {
      ownerAccountId: body.ownerAccountId,
      shopId: body.shopId,
      kind: body.kind,
      planCode: body.planCode,
      addonCode: body.addonCode,
      offerCode: body.offerCode,
      months: body.months,
      description: body.description,
      amountMinor: body.amountMinor,
      dueDateMs: body.dueDateMs,
      operationId: body.operationId,
      meta: body.meta,
      nowMs: Date.now(),
    });
    return respond(c, res);
  });

  app.post('/api/platform/saas/payments/list', limitIngress, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const auth = await authorize(c, 'billing.read');
    if (!auth.ok) return auth.res;
    const body = await readJson(c);
    if (!body) return c.json({ error: 'Invalid JSON request' }, 400);
    const res = await listSaasPayments(c.env?.CONTROL_DB, auth.tokenArg, {
      ownerAccountId: body.ownerAccountId,
      shopId: body.shopId,
      invoiceId: body.invoiceId,
      status: body.status,
      limit: body.limit,
    });
    return respond(c, res);
  });

  app.post('/api/platform/saas/payments/verify', limitIngress, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const auth = await authorize(c, 'payments.verify');
    if (!auth.ok) return auth.res;
    const body = await readJson(c);
    if (!body) return c.json({ error: 'Invalid JSON request' }, 400);
    const res = await verifySaasPayment(c.env?.CONTROL_DB, auth.tokenArg, {
      paymentId: body.paymentId,
      decision: body.decision,
      rejectionReason: body.rejectionReason,
      nowMs: Date.now(),
    });
    return respond(c, res);
  });

  app.post('/api/platform/saas/refunds/list', limitIngress, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const auth = await authorize(c, 'billing.read');
    if (!auth.ok) return auth.res;
    const body = await readJson(c);
    if (!body) return c.json({ error: 'Invalid JSON request' }, 400);
    const res = await listSaasRefunds(c.env?.CONTROL_DB, auth.tokenArg, {
      ownerAccountId: body.ownerAccountId,
      shopId: body.shopId,
      paymentId: body.paymentId,
      status: body.status,
      limit: body.limit,
    });
    return respond(c, res);
  });

  app.post('/api/platform/saas/refunds/create', limitIngress, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const auth = await authorize(c, 'refunds.manage');
    if (!auth.ok) return auth.res;
    const body = await readJson(c);
    if (!body) return c.json({ error: 'Invalid JSON request' }, 400);
    const res = await createSaasRefund(c.env?.CONTROL_DB, auth.tokenArg, {
      paymentId: body.paymentId,
      amountMinor: body.amountMinor,
      method: body.method,
      reason: body.reason,
      operationId: body.operationId,
      nowMs: Date.now(),
    });
    return respond(c, res);
  });

  app.post('/api/platform/saas/refunds/process', limitIngress, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const auth = await authorize(c, 'refunds.manage');
    if (!auth.ok) return auth.res;
    const body = await readJson(c);
    if (!body) return c.json({ error: 'Invalid JSON request' }, 400);
    const res = await processSaasRefund(c.env?.CONTROL_DB, auth.tokenArg, {
      refundId: body.refundId,
      decision: body.decision,
      note: body.note,
      nowMs: Date.now(),
    });
    return respond(c, res);
  });

  app.post('/api/platform/saas/sms/ledger', limitIngress, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const auth = await authorize(c, 'sms.read');
    if (!auth.ok) return auth.res;
    const body = await readJson(c);
    if (!body) return c.json({ error: 'Invalid JSON request' }, 400);
    const res = await listSaasSmsLedger(c.env?.CONTROL_DB, auth.tokenArg, {
      ownerAccountId: body.ownerAccountId,
      shopId: body.shopId,
      limit: body.limit,
    });
    return respond(c, res);
  });

  app.post('/api/platform/saas/sms/adjust', limitIngress, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const auth = await authorize(c, 'sms.ledger');
    if (!auth.ok) return auth.res;
    const body = await readJson(c);
    if (!body) return c.json({ error: 'Invalid JSON request' }, 400);
    const res = await adjustSaasSmsCredits(c.env?.CONTROL_DB, auth.tokenArg, {
      ownerAccountId: body.ownerAccountId,
      shopId: body.shopId,
      deltaCredits: body.deltaCredits,
      kind: body.kind,
      referenceId: body.referenceId,
      note: body.note,
      operationId: body.operationId,
      nowMs: Date.now(),
    });
    return respond(c, res);
  });

  app.get('/api/platform/saas/reports/summary', limitIngress, async (c) => {
    if (!enabled(c)) return c.notFound();
    const auth = await authorize(c, 'reports.read');
    if (!auth.ok) return auth.res;
    const res = await getSaasReportsSummary(c.env?.CONTROL_DB, auth.tokenArg);
    return respond(c, res);
  });

  app.post('/api/platform/saas/audit/list', limitIngress, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const auth = await authorize(c, 'audit.read');
    if (!auth.ok) return auth.res;
    const body = await readJson(c);
    if (!body) return c.json({ error: 'Invalid JSON request' }, 400);
    const res = await listSaasAuditLog(c.env?.CONTROL_DB, auth.tokenArg, {
      ownerAccountId: body.ownerAccountId,
      shopId: body.shopId,
      action: body.action,
      actorType: body.actorType,
      limit: body.limit,
    });
    return respond(c, res);
  });

  app.get('/api/platform/saas/settings', limitIngress, async (c) => {
    if (!enabled(c)) return c.notFound();
    const auth = await authorize(c, 'settings.read');
    if (!auth.ok) return auth.res;
    const res = await getSaasSettings(c.env?.CONTROL_DB, auth.tokenArg);
    return respond(c, res);
  });

  app.post('/api/platform/saas/settings/update', limitIngress, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const auth = await authorize(c, 'settings.manage');
    if (!auth.ok) return auth.res;
    const body = await readJson(c);
    if (!body) return c.json({ error: 'Invalid JSON request' }, 400);
    const res = await updateSaasSettings(c.env?.CONTROL_DB, auth.tokenArg, {
      settings: body.settings,
      nowMs: Date.now(),
    });
    return respond(c, res);
  });

  app.post('/api/platform/saas/support/requests/list', limitIngress, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const auth = await authorize(c, 'support.read');
    if (!auth.ok) return auth.res;
    const body = await readJson(c);
    if (!body) return c.json({ error: 'Invalid JSON request' }, 400);
    const res = await listSaasSupportRequests(c.env?.CONTROL_DB, auth.tokenArg, {
      shopId: body.shopId,
      status: body.status,
      limit: body.limit,
      nowMs: Date.now(),
    });
    return respond(c, res);
  });

  app.post('/api/platform/saas/support/requests/create', limitIngress, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const auth = await authorize(c, 'support.request');
    if (!auth.ok) return auth.res;
    const body = await readJson(c);
    if (!body) return c.json({ error: 'Invalid JSON request' }, 400);
    const res = await createSaasSupportRequest(c.env?.CONTROL_DB, auth.tokenArg, {
      shopId: body.shopId,
      reason: body.reason,
      nowMs: Date.now(),
    });
    return respond(c, res);
  });

  app.post('/api/platform/saas/support/sessions/start', limitIngress, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const body = await readJson(c);
    if (!body) return c.json({ error: 'Invalid JSON request' }, 400);
    const perm = body.overrideMode === true ? 'support.override' : 'support.request';
    const auth = await authorize(c, perm);
    if (!auth.ok) return auth.res;
    const res = await startSaasSupportSession(c.env?.CONTROL_DB, auth.tokenArg, {
      shopId: body.shopId,
      requestId: body.requestId,
      overrideMode: body.overrideMode,
      totpCode: body.totpCode,
      reason: body.reason,
      env: c.env,
      nowMs: Date.now(),
    });
    return respond(c, res);
  });

  app.post('/api/platform/saas/support/sessions/extend', limitIngress, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const auth = await authorize(c, 'support.request');
    if (!auth.ok) return auth.res;
    const body = await readJson(c);
    if (!body) return c.json({ error: 'Invalid JSON request' }, 400);
    const res = await extendSaasSupportSession(c.env?.CONTROL_DB, auth.tokenArg, {
      sessionId: body.sessionId,
      addMinutes: body.addMinutes,
      nowMs: Date.now(),
    });
    return respond(c, res);
  });

  app.post('/api/platform/saas/support/sessions/end', limitIngress, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const auth = await authorize(c, 'support.request');
    if (!auth.ok) return auth.res;
    const body = await readJson(c);
    if (!body) return c.json({ error: 'Invalid JSON request' }, 400);
    const res = await endSaasSupportSession(c.env?.CONTROL_DB, auth.tokenArg, {
      sessionId: body.sessionId,
      reason: body.reason,
      nowMs: Date.now(),
    });
    return respond(c, res);
  });

  app.post('/api/platform/saas/support/sessions/list', limitIngress, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const auth = await authorize(c, 'support.read');
    if (!auth.ok) return auth.res;
    const body = await readJson(c);
    if (!body) return c.json({ error: 'Invalid JSON request' }, 400);
    const res = await listSaasSupportSessions(c.env?.CONTROL_DB, auth.tokenArg, {
      shopId: body.shopId,
      activeOnly: body.activeOnly,
      limit: body.limit,
      nowMs: Date.now(),
    });
    return respond(c, res);
  });
}
