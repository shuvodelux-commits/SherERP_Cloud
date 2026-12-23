/**
 * M03 Phase 2, 3 & 5 (M13-W5 TypeScript): Protected Super Admin Business Signup Approvals,
 * Pool DB Bootstrap, Owner Account Recovery & Shop Freeze HTTP routes.
 *
 * - Signup approval & pool bootstrap routes require `PLATFORM_SIGNUP_APPROVALS_ENABLED === 'true'` (`404` when off).
 * - Owner recovery/freeze routes require `PLATFORM_OWNER_RECOVERY_ENABLED === 'true'` (`404` when off).
 * - Every route enforces `limitIngress` and requires an active Super Admin TOTP cookie
 *   (`__Host-shererp-platform-session`) verified against `CONTROL_DB`.
 * - Zero URL query string parsing (filtered reads use POST JSON).
 */
import { getCookie } from 'hono/cookie';
import type {
  HonoRouteAppLike,
  HonoRouteContextLike,
  OwnerWorkerEnv,
  PlatformAdminRouteInstallerDeps,
} from '../types/worker-env.js';
import { CURRENT_PLATFORM_ADMIN_FROM } from '../auth/platform-superadmin-session.ts';
import { hashOpaqueSessionToken } from '../auth/session-token.ts';
import {
  approveBusinessSignup,
  bootstrapApprovedPoolShop,
  listBusinessSignups,
  rejectBusinessSignup,
} from '../auth/platform-signup-requests.ts';
import {
  freezeOwnerShop,
  listOwnerRecoveryEvents,
  recoverOwnerAccountGmail,
  unfreezeOwnerShop,
} from '../auth/platform-owner-recovery.ts';
import { resolveEmailProviderMode } from '../notifications/email-provider.ts';
import { resolveProvisioningMode } from '../provisioning/shop-provisioning-router.ts';
import { renderPlatformControlMvpHtml } from '../ui/platform-control-mvp-page.ts';
import {
  listPlatformShopFeatureGrants,
  PREMIUM_INVOICE_FEATURE,
  setPlatformShopFeatureGrant,
} from '../auth/platform-shop-entitlements.ts';

export const PLATFORM_SESSION_COOKIE = '__Host-shererp-platform-session' as const;

interface PlatformAdminOpResult {
  readonly status?: string;
  readonly message?: string;
  readonly signups?: unknown;
  readonly events?: unknown;
  readonly grants?: unknown;
  readonly [key: string]: unknown;
}

export function registerPlatformSignupAdminRoutes(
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

  const approvalsEnabled = (c: HonoRouteContextLike): boolean =>
    c.env?.PLATFORM_SIGNUP_APPROVALS_ENABLED === 'true';
  const recoveryEnabled = (c: HonoRouteContextLike): boolean =>
    c.env?.PLATFORM_OWNER_RECOVERY_ENABLED === 'true';
  const denied = (c: HonoRouteContextLike): Response =>
    c.json({ error: 'Platform Super Admin session required' }, 401);
  const unavailable = (c: HonoRouteContextLike): Response =>
    c.json({ error: 'Platform admin operation unavailable' }, 503);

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

  async function hasValidAdminSession(
    env: OwnerWorkerEnv | undefined,
    token: string | undefined,
  ): Promise<boolean> {
    if (typeof env?.CONTROL_DB?.prepare !== 'function' || !token) return false;
    const hash = await hashOpaqueSessionToken(token);
    if (!hash) return false;
    const row = await env.CONTROL_DB.prepare(`SELECT 1 ${CURRENT_PLATFORM_ADMIN_FROM}`).bind(hash).first();
    return Boolean(row);
  }

  const readSessionToken = (c: HonoRouteContextLike): string | undefined =>
    getCookie(c as Parameters<typeof getCookie>[0], sessionCookie);

  // Protected Control Center MVP Approval Queue UI
  app.get('/control', limitIngress, async (c) => {
    if (!approvalsEnabled(c)) return c.notFound();
    const token = readSessionToken(c);
    if (!(await hasValidAdminSession(c.env, token))) {
      c.header('Cache-Control', 'no-store');
      return typeof c.redirect === 'function'
        ? c.redirect('/', 302)
        : new Response(null, { status: 302, headers: { Location: '/' } });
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
  app.get('/api/platform/signups', limitIngress, async (c) => {
    if (!approvalsEnabled(c)) return c.notFound();
    const res = (await listBusinessSignups(c.env?.CONTROL_DB, readSessionToken(c))) as PlatformAdminOpResult;
    if (res.status === 'denied') return denied(c);
    if (res.status !== 'ok') return unavailable(c);
    c.header('Cache-Control', 'no-store');
    return c.json({ signups: res.signups }, 200);
  });

  // Filtered POST JSON list (zero URL query params)
  app.post('/api/platform/signups/list', limitIngress, limitBody, async (c) => {
    if (!approvalsEnabled(c)) return c.notFound();
    const body = await readJson(c);
    if (!body) return c.json({ error: 'Invalid JSON request' }, 400);
    const statusFilter = typeof body.statusFilter === 'string' ? body.statusFilter : 'ALL';
    const limit = Number.isSafeInteger(body.limit) ? (body.limit as number) : 50;
    const res = (await listBusinessSignups(c.env?.CONTROL_DB, readSessionToken(c), {
      statusFilter,
      limit,
    })) as PlatformAdminOpResult;
    if (res.status === 'denied') return denied(c);
    if (res.status !== 'ok') return unavailable(c);
    c.header('Cache-Control', 'no-store');
    return c.json({ signups: res.signups }, 200);
  });

  // Approve a PENDING business signup -> reserve shop, claim & bootstrap pool slot, promote ready, email owner
  app.post('/api/platform/signups/approve', limitIngress, limitBody, async (c) => {
    if (!approvalsEnabled(c)) return c.notFound();
    const body = await readJson(c);
    if (!body || typeof body.signupId !== 'string') {
      return c.json({ error: 'Valid signupId is required' }, 400);
    }
    const res = (await approveBusinessSignup(c.env, readSessionToken(c), {
      signupId: body.signupId,
      operationId: typeof body.operationId === 'string' ? body.operationId : crypto.randomUUID(),
    })) as PlatformAdminOpResult;
    if (res.status === 'denied') return denied(c);
    if (res.status === 'invalid') return c.json({ error: res.message }, 400);
    if (res.status === 'not-found') return c.json({ error: 'Signup application not found' }, 404);
    if (res.status === 'conflict') return c.json({ error: res.message }, 409);
    if (res.status !== 'approved') return unavailable(c);
    c.header('Cache-Control', 'no-store');
    return c.json(res, 200);
  });

  // Idempotently initialize or sync an approved shop's pre-warmed D1 pool database
  app.post('/api/platform/shops/bootstrap-pool-db', limitIngress, limitBody, async (c) => {
    if (!approvalsEnabled(c)) return c.notFound();
    const body = await readJson(c);
    if (!body || typeof body.shopId !== 'string') {
      return c.json({ error: 'Valid shopId is required' }, 400);
    }
    const res = (await bootstrapApprovedPoolShop(c.env, readSessionToken(c), {
      shopId: body.shopId,
    })) as PlatformAdminOpResult;
    if (res.status === 'denied') return denied(c);
    if (res.status === 'invalid') return c.json({ error: res.message }, 400);
    if (res.status === 'not-found') return c.json({ error: res.message }, 404);
    if (res.status === 'conflict') return c.json({ error: res.message }, 409);
    if (res.status !== 'ready') return unavailable(c);
    c.header('Cache-Control', 'no-store');
    return c.json(res, 200);
  });

  // Reject a PENDING business signup with optional reason
  app.post('/api/platform/signups/reject', limitIngress, limitBody, async (c) => {
    if (!approvalsEnabled(c)) return c.notFound();
    const body = await readJson(c);
    if (!body || typeof body.signupId !== 'string') {
      return c.json({ error: 'Valid signupId is required' }, 400);
    }
    const res = (await rejectBusinessSignup(c.env?.CONTROL_DB, readSessionToken(c), {
      signupId: body.signupId,
      reason: typeof body.reason === 'string' ? body.reason : '',
    })) as PlatformAdminOpResult;
    if (res.status === 'denied') return denied(c);
    if (res.status === 'invalid') return c.json({ error: res.message }, 400);
    if (res.status === 'not-found') return c.json({ error: res.message }, 404);
    if (res.status !== 'rejected') return unavailable(c);
    c.header('Cache-Control', 'no-store');
    return c.json(res, 200);
  });

  // --- Phase 3 & 7: Super Admin Shop Freeze, Unfreeze & Owner Account Recovery ---
  app.post('/api/platform/shops/freeze', limitIngress, limitBody, async (c) => {
    if (!recoveryEnabled(c)) return c.notFound();
    const body = await readJson(c);
    if (!body || typeof body.shopId !== 'string') return c.json({ error: 'Valid shopId is required' }, 400);
    const res = (await freezeOwnerShop(c.env, readSessionToken(c), {
      shopId: body.shopId,
      reason: typeof body.reason === 'string' ? body.reason : 'Suspended by Super Admin',
    })) as PlatformAdminOpResult;
    if (res.status === 'denied') return denied(c);
    if (res.status === 'invalid') return c.json({ error: res.message }, 400);
    if (res.status === 'not-found') return c.json({ error: 'Shop not found' }, 404);
    if (res.status !== 'frozen') return unavailable(c);
    c.header('Cache-Control', 'no-store');
    return c.json(res, 200);
  });

  app.post('/api/platform/shops/unfreeze', limitIngress, limitBody, async (c) => {
    if (!recoveryEnabled(c)) return c.notFound();
    const body = await readJson(c);
    if (!body || typeof body.shopId !== 'string') return c.json({ error: 'Valid shopId is required' }, 400);
    const res = (await unfreezeOwnerShop(c.env?.CONTROL_DB, readSessionToken(c), {
      shopId: body.shopId,
      reason: typeof body.reason === 'string' ? body.reason : 'Re-enabled by Super Admin',
    })) as PlatformAdminOpResult;
    if (res.status === 'denied') return denied(c);
    if (res.status === 'invalid') return c.json({ error: res.message }, 400);
    if (res.status === 'not-found') return c.json({ error: 'Shop not found' }, 404);
    if (res.status !== 'unfrozen') return unavailable(c);
    c.header('Cache-Control', 'no-store');
    return c.json(res, 200);
  });

  app.post('/api/platform/shops/recover-owner', limitIngress, limitBody, async (c) => {
    if (!recoveryEnabled(c)) return c.notFound();
    const body = await readJson(c);
    if (!body || typeof body.shopId !== 'string' || typeof body.newGmail !== 'string') {
      return c.json({ error: 'Valid shopId and newGmail are required' }, 400);
    }
    const res = (await recoverOwnerAccountGmail(c.env, readSessionToken(c), {
      shopId: body.shopId,
      newGmail: body.newGmail,
      reason: typeof body.reason === 'string' ? body.reason : 'Owner account recovery',
      applyToAllOwnerShops: body.applyToAllOwnerShops === true,
    })) as PlatformAdminOpResult;
    if (res.status === 'denied') return denied(c);
    if (res.status === 'invalid') return c.json({ error: res.message }, 400);
    if (res.status === 'not-found') return c.json({ error: 'Shop not found' }, 404);
    if (res.status !== 'recovered') return unavailable(c);
    c.header('Cache-Control', 'no-store');
    return c.json(res, 200);
  });

  app.post('/api/platform/shops/recovery-events', limitIngress, limitBody, async (c) => {
    if (!recoveryEnabled(c)) return c.notFound();
    const body = await readJson(c);
    if (!body) return c.json({ error: 'Invalid JSON request' }, 400);
    const res = (await listOwnerRecoveryEvents(c.env?.CONTROL_DB, readSessionToken(c), {
      shopId: typeof body.shopId === 'string' ? body.shopId : null,
      limit: Number.isSafeInteger(body.limit) ? (body.limit as number) : 50,
    })) as PlatformAdminOpResult;
    if (res.status === 'denied') return denied(c);
    if (res.status !== 'ok') return unavailable(c);
    c.header('Cache-Control', 'no-store');
    return c.json({ events: res.events }, 200);
  });

  // --- Phase 6 / M14-W1: Super Admin Shop Feature & Quota Grants ---
  app.post('/api/platform/shops/feature-grants/list', limitIngress, limitBody, async (c) => {
    if (!approvalsEnabled(c) && !recoveryEnabled(c) && c.env?.PLATFORM_SAAS_CONTROL_ENABLED !== 'true') {
      return c.notFound();
    }
    const body = await readJson(c);
    if (!body) return c.json({ error: 'Invalid JSON request' }, 400);
    const res = (await listPlatformShopFeatureGrants(c.env?.CONTROL_DB, readSessionToken(c), {
      shopId: typeof body.shopId === 'string' ? body.shopId : null,
      limit: Number.isSafeInteger(body.limit) ? (body.limit as number) : 50,
    })) as PlatformAdminOpResult;
    if (res.status === 'denied') return denied(c);
    if (res.status !== 'ok') return unavailable(c);
    c.header('Cache-Control', 'no-store');
    return c.json({ grants: res.grants, events: res.events }, 200);
  });

  app.post('/api/platform/shops/feature-grants/set', limitIngress, limitBody, async (c) => {
    if (!approvalsEnabled(c) && !recoveryEnabled(c) && c.env?.PLATFORM_SAAS_CONTROL_ENABLED !== 'true') {
      return c.notFound();
    }
    const body = await readJson(c);
    if (!body || typeof body.shopId !== 'string' || typeof body.enabled !== 'boolean') {
      return c.json({ error: 'Valid shopId and boolean enabled are required' }, 400);
    }
    const res = (await setPlatformShopFeatureGrant(c.env?.CONTROL_DB, readSessionToken(c), {
      shopId: body.shopId,
      featureKey: typeof body.featureKey === 'string' && body.featureKey.trim()
        ? body.featureKey.trim()
        : PREMIUM_INVOICE_FEATURE,
      enabled: body.enabled,
      grantType: typeof body.grantType === 'string' ? body.grantType : 'GRANT',
      days: body.days ?? null,
      usageLimit: body.usageLimit ?? null,
      usagePeriod: body.usagePeriod,
      resetUsage: body.resetUsage === true,
      reason: typeof body.reason === 'string' ? body.reason : '',
    })) as PlatformAdminOpResult;
    if (res.status === 'denied') return denied(c);
    if (res.status === 'invalid') return c.json({ error: res.message }, 400);
    if (res.status === 'not-found') return c.json({ error: 'Shop not found' }, 404);
    if (res.status !== 'granted' && res.status !== 'revoked') return unavailable(c);
    c.header('Cache-Control', 'no-store');
    return c.json(res, 200);
  });
}
