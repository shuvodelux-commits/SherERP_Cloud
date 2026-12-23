/**
 * M03 Phase 2, 3, 5 & M14-W3: Protected Super Admin Control Center SPA (`/control`,
 * `/control/assets/:file`), Business Signup Approvals, Pool DB Bootstrap,
 * Owner Account Recovery, Shop Freeze & Feature/Quota Grant HTTP routes.
 *
 * - `/control` & `/control/assets/:file` require `PLATFORM_SIGNUP_APPROVALS_ENABLED === 'true'`
 *   or `PLATFORM_SAAS_CONTROL_ENABLED === 'true'` (`404` when both are off).
 * - `/control/assets/:file` requires an active Super Admin TOTP cookie (`401` signed-out),
 *   validates strict filename allowlist, bypasses the 20/min `PLATFORM_INGRESS` rate limit,
 *   and serves `Cache-Control: private, max-age=31536000, immutable`.
 * - Every route enforces live Super Admin TOTP cookie (`__Host-shererp-platform-session`)
 *   verified against `CONTROL_DB` and zero URL query strings.
 */
import { getCookie } from 'hono/cookie';
import type {
  HonoRouteAppLike,
  HonoRouteContextLike,
  OwnerWorkerEnv,
  PlatformAdminRouteInstallerDeps,
} from '../types/worker-env.js';
import { CURRENT_PLATFORM_ADMIN_FROM } from '../auth/platform-superadmin-session.ts';
import { resolvePlatformAdminPrincipal } from '../auth/platform-staff-auth.ts';
import { requireRolePermission } from './m14-platform-team-routes.ts';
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
import {
  listPlatformShopFeatureGrants,
  PREMIUM_INVOICE_FEATURE,
  setPlatformShopFeatureGrant,
} from '../auth/platform-shop-entitlements.ts';

export const PLATFORM_SESSION_COOKIE = '__Host-shererp-platform-session' as const;

const CONTROL_ASSET_RE = /^[A-Za-z0-9._-]{1,120}\.(?:js|css|svg|png|woff2|webp|ico|json)$/;
const CONTROL_MIME_BY_EXT: Readonly<Record<string, string>> = Object.freeze({
  js: 'text/javascript; charset=utf-8',
  css: 'text/css; charset=utf-8',
  svg: 'image/svg+xml',
  png: 'image/png',
  woff2: 'font/woff2',
  webp: 'image/webp',
  ico: 'image/x-icon',
  json: 'application/json; charset=utf-8',
});

interface AssetsBindingLike {
  fetch(request: Request): Promise<Response>;
}

function resolveAssetsBinding(env: OwnerWorkerEnv | undefined): AssetsBindingLike | null {
  const candidate = (env as { readonly ASSETS?: unknown } | undefined)?.ASSETS;
  if (candidate && typeof (candidate as { fetch?: unknown }).fetch === 'function') {
    return candidate as AssetsBindingLike;
  }
  return null;
}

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
  const controlUiEnabled = (c: HonoRouteContextLike): boolean =>
    approvalsEnabled(c) || c.env?.PLATFORM_SAAS_CONTROL_ENABLED === 'true';
  const denied = (c: HonoRouteContextLike): Response => {
    c.header('Cache-Control', 'no-store');
    return c.json({ error: 'Platform Super Admin session required' }, 401);
  };
  const unavailable = (c: HonoRouteContextLike): Response => {
    c.header('Cache-Control', 'no-store');
    return c.json({ error: 'Platform admin operation unavailable' }, 503);
  };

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
    const staffAuthEnabled = (env as { readonly PLATFORM_STAFF_AUTH_ENABLED?: unknown })?.PLATFORM_STAFF_AUTH_ENABLED === 'true';
    if (staffAuthEnabled) {
      const principal = await resolvePlatformAdminPrincipal(env.CONTROL_DB, token, true);
      return Boolean(principal);
    }
    const hash = await hashOpaqueSessionToken(token);
    if (!hash) return false;
    const row = await env.CONTROL_DB.prepare(`SELECT 1 ${CURRENT_PLATFORM_ADMIN_FROM}`).bind(hash).first();
    return Boolean(row);
  }

  const readSessionToken = (c: HonoRouteContextLike): string | undefined =>
    getCookie(c as Parameters<typeof getCookie>[0], sessionCookie);

  const staffAuthEnabled = (c: HonoRouteContextLike): boolean =>
    (c.env as { readonly PLATFORM_STAFF_AUTH_ENABLED?: unknown } | undefined)
      ?.PLATFORM_STAFF_AUTH_ENABLED === 'true';

  async function enforceStaffRbac(c: HonoRouteContextLike, permission: string): Promise<Response | null> {
    if (!staffAuthEnabled(c)) return null;
    const check = await requireRolePermission(c.env?.CONTROL_DB, readSessionToken(c), true, permission);
    if (!check.ok) {
      c.header('Cache-Control', 'no-store');
      return c.json({ error: check.message, code: check.code }, check.status);
    }
    return null;
  }

  // Protected Admin Control Center SPA shell served from dist-admin ASSETS (/control/index.html)
  const serveControlShell = async (c: HonoRouteContextLike): Promise<Response> => {
    if (!controlUiEnabled(c)) return c.notFound();
    const token = readSessionToken(c);
    if (!(await hasValidAdminSession(c.env, token))) {
      c.header('Cache-Control', 'no-store');
      return typeof c.redirect === 'function'
        ? c.redirect('/', 302)
        : new Response(null, { status: 302, headers: { Location: '/' } });
    }
    const assets = resolveAssetsBinding(c.env);
    if (!assets) return unavailable(c);
    const reply = await assets.fetch(new Request(new URL('/control/index.html', c.req.url)));
    if (reply.status !== 200) return unavailable(c);
    c.header('Cache-Control', 'no-store');
    c.header('X-Content-Type-Options', 'nosniff');
    c.header('X-Frame-Options', 'DENY');
    c.header('Referrer-Policy', 'no-referrer');
    return c.body(await reply.text(), 200, { 'Content-Type': 'text/html; charset=utf-8' });
  };

  app.get('/control', limitIngress, serveControlShell);
  app.get('/control/', limitIngress, serveControlShell);

  // Authenticated hashed static assets for /control SPA (skips 20/min PLATFORM_INGRESS rate limit)
  app.get('/control/assets/:file', async (c) => {
    if (!controlUiEnabled(c)) {
      c.header('Cache-Control', 'no-store');
      return c.notFound();
    }
    const rawUrl = new URL(c.req.url);
    const rawSuffix = rawUrl.pathname.slice('/control/assets/'.length);
    const filename = typeof c.req.param === 'function' ? c.req.param('file') || '' : rawSuffix;
    if (
      !filename ||
      filename !== rawSuffix ||
      filename.includes('..') ||
      filename.includes('/') ||
      filename.includes('\\') ||
      !CONTROL_ASSET_RE.test(filename)
    ) {
      c.header('Cache-Control', 'no-store');
      return c.notFound();
    }
    const token = readSessionToken(c);
    if (!(await hasValidAdminSession(c.env, token))) {
      return denied(c);
    }
    const assets = resolveAssetsBinding(c.env);
    if (!assets) return unavailable(c);
    const reply = await assets.fetch(new Request(new URL(`/control/assets/${filename}`, c.req.url)));
    if (reply.status !== 200) {
      c.header('Cache-Control', 'no-store');
      return c.notFound();
    }
    const ext = filename.slice(filename.lastIndexOf('.') + 1).toLowerCase();
    c.header('Cache-Control', 'private, max-age=31536000, immutable');
    c.header('X-Content-Type-Options', 'nosniff');
    return c.body(await reply.arrayBuffer(), 200, {
      'Content-Type': CONTROL_MIME_BY_EXT[ext] || 'application/octet-stream',
    });
  });

  // Unfiltered GET list of recent signup applications
  app.get('/api/platform/signups', limitIngress, async (c) => {
    if (!approvalsEnabled(c)) return c.notFound();
    const rbacDenied = await enforceStaffRbac(c, 'signups.manage');
    if (rbacDenied) return rbacDenied;
    const res = (await listBusinessSignups(c.env?.CONTROL_DB, readSessionToken(c))) as PlatformAdminOpResult;
    if (res.status === 'denied') return denied(c);
    if (res.status !== 'ok') return unavailable(c);
    c.header('Cache-Control', 'no-store');
    return c.json({ signups: res.signups }, 200);
  });

  // Filtered POST JSON list (zero URL query params)
  app.post('/api/platform/signups/list', limitIngress, limitBody, async (c) => {
    if (!approvalsEnabled(c)) return c.notFound();
    const rbacDenied = await enforceStaffRbac(c, 'signups.manage');
    if (rbacDenied) return rbacDenied;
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
    const rbacDenied = await enforceStaffRbac(c, 'signups.manage');
    if (rbacDenied) return rbacDenied;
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
    const rbacDenied = await enforceStaffRbac(c, 'signups.manage');
    if (rbacDenied) return rbacDenied;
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
    const rbacDenied = await enforceStaffRbac(c, 'signups.manage');
    if (rbacDenied) return rbacDenied;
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
    const rbacDenied = await enforceStaffRbac(c, 'shops.security');
    if (rbacDenied) return rbacDenied;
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
    const rbacDenied = await enforceStaffRbac(c, 'shops.security');
    if (rbacDenied) return rbacDenied;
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
    const rbacDenied = await enforceStaffRbac(c, 'shops.security');
    if (rbacDenied) return rbacDenied;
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
    const rbacDenied = await enforceStaffRbac(c, 'shops.security');
    if (rbacDenied) return rbacDenied;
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
    const rbacDenied = await enforceStaffRbac(c, 'shops.read');
    if (rbacDenied) return rbacDenied;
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
    const rbacDenied = await enforceStaffRbac(c, 'subscriptions.manage');
    if (rbacDenied) return rbacDenied;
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
