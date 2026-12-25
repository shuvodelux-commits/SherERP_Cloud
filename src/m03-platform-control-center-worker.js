/**
 * M03 Phase 4, 5 & M14-W3: Composed Private Platform Control Center Worker Entrypoint.
 *
 * Wraps the existing `src/m03-private-platform-auth-worker.js` (Google + TOTP
 * Super Admin auth, Business Directory, Read-Only Support Mode) and mounts:
 * - Hardened Admin Control Center SPA (`/control`, `/control/assets/:file`) served
 *   from `dist-admin/` with `script-src 'self'; style-src 'self'` (zero `unsafe-inline`).
 * - Flag-gated Phase 2, 3, 5, 6 & M14-W1 Admin APIs (`/api/platform/signups/*`,
 *   `/api/platform/shops/*`, `/api/platform/saas/*`).
 */
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import platformAuthWorker from './m03-private-platform-auth-worker.js';
import { registerPlatformSignupAdminRoutes } from './modules/m03-platform-signup-admin-routes.ts';
import {
  PLATFORM_SAAS_ROUTES,
  registerPlatformSaasRoutes,
} from './modules/m14-platform-saas-routes.ts';
import {
  PLATFORM_SUPPORT_CONFIG_ROUTES,
  registerPlatformSupportConfigRoutes,
} from './modules/m14-platform-support-config-routes.ts';
import {
  PLATFORM_OPS_ROUTES,
  registerPlatformOpsRoutes,
} from './modules/m14-platform-ops-routes.ts';
import {
  PLATFORM_TEAM_ROUTE_PATHS,
  registerPlatformTeamRoutes,
} from './modules/m14-platform-team-routes.ts';
import {
  PLATFORM_SHOP_LIFECYCLE_ROUTES,
  registerPlatformShopLifecycleRoutes,
} from './modules/m15-platform-shop-lifecycle-routes.ts';
import {
  PLATFORM_CRM_ROUTES,
  registerPlatformCrmRoutes,
} from './modules/m15-platform-crm-routes.ts';
import {
  PLATFORM_ACCOUNT_CONTROL_ROUTES,
  registerPlatformAccountControlRoutes,
} from './modules/m17-account-controls-routes.ts';
import { hostedSupportEnabled } from './auth/m03-hosted-support-scope.ts';

const CONTROL_ROUTES = new Set([
  '/control',
  '/control/',
  '/api/platform/signups',
  '/api/platform/signups/list',
  '/api/platform/signups/approve',
  '/api/platform/signups/reject',
  '/api/platform/shops/bootstrap-pool-db',
  '/api/platform/shops/freeze',
  '/api/platform/shops/unfreeze',
  '/api/platform/shops/recover-owner',
  '/api/platform/shops/recovery-events',
  '/api/platform/shops/feature-grants/list',
  '/api/platform/shops/feature-grants/set',
  ...PLATFORM_SAAS_ROUTES,
  ...PLATFORM_SUPPORT_CONFIG_ROUTES,
  ...PLATFORM_OPS_ROUTES,
  ...PLATFORM_TEAM_ROUTE_PATHS,
  ...PLATFORM_SHOP_LIFECYCLE_ROUTES,
  ...PLATFORM_CRM_ROUTES,
  ...PLATFORM_ACCOUNT_CONTROL_ROUTES,
]);

const API_CSP = "default-src 'none'; frame-ancestors 'none'; base-uri 'none'";
export const CONTROL_PAGE_CSP = [
  "default-src 'none'",
  "base-uri 'none'",
  "frame-ancestors 'none'",
  "form-action 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data:",
  "font-src 'self' data:",
  "connect-src 'self'",
].join('; ');

function isHttpsOrigin(value) {
  if (typeof value !== 'string' || !value) return false;
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'https:' && parsed.origin === value && !parsed.username && !parsed.password;
  } catch {
    return false;
  }
}

const CLIENT_IP_RE = /^[0-9a-fA-F:.]{3,45}$/;
const HSTS_HEADER = 'max-age=31536000; includeSubDomains';

const controlApp = new Hono();

controlApp.onError((_err, c) => c.json({ error: 'Platform Control Center unavailable' }, 503));

controlApp.use('*', async (c, next) => {
  const isControlPage = c.req.path === '/control' || c.req.path === '/control/';
  const isControlAsset = c.req.path.startsWith('/control/assets/');
  if (!isControlAsset) {
    c.header('Cache-Control', 'no-store');
  }
  c.header('Referrer-Policy', 'no-referrer');
  c.header('Strict-Transport-Security', HSTS_HEADER);
  c.header('X-Content-Type-Options', 'nosniff');
  c.header('X-Frame-Options', 'DENY');
  c.header('Content-Security-Policy', isControlPage ? CONTROL_PAGE_CSP : API_CSP);

  const env = c.env ?? {};
  const adminOrigin = env.PLATFORM_AUTH_ORIGIN;
  if (!isHttpsOrigin(adminOrigin)) {
    c.header('Cache-Control', 'no-store');
    return c.json({ error: 'Platform origin unconfigured' }, 503);
  }
  const url = new URL(c.req.url);
  if (url.origin !== adminOrigin) {
    c.header('Cache-Control', 'no-store');
    return c.json({ error: 'Origin forbidden' }, 403);
  }
  const reqOrigin = c.req.header('Origin');
  const isStateMutating = c.req.method !== 'GET' && c.req.method !== 'HEAD';
  if ((isStateMutating || reqOrigin !== undefined) && reqOrigin !== adminOrigin) {
    c.header('Cache-Control', 'no-store');
    return c.json({ error: 'Origin forbidden' }, 403);
  }
  if (url.search) {
    c.header('Cache-Control', 'no-store');
    return c.json({ error: 'Query parameters are unsupported' }, 400);
  }
  await next();
});

const limitIngress = async (c, next) => {
  const limiter = c.env?.PLATFORM_INGRESS;
  if (typeof limiter?.limit === 'function') {
    const rawIp = c.req.header('CF-Connecting-IP') ?? '';
    const ip = CLIENT_IP_RE.test(rawIp) ? rawIp.toLowerCase() : 'unidentified';
    const verdict = await limiter.limit({ key: `ip:${ip}:${c.req.path}` }).catch(() => ({ success: false }));
    if (verdict?.success !== true) {
      return c.json({ error: 'Try again later' }, 429);
    }
  }
  await next();
};

const limitBody = bodyLimit({
  maxSize: 16 * 1024,
  onError: c => c.json({ error: 'Request too large' }, 413),
});

registerPlatformSignupAdminRoutes(controlApp, { limitIngress, limitBody });
registerPlatformShopLifecycleRoutes(controlApp, { limitIngress, limitBody });
registerPlatformCrmRoutes(controlApp, { limitIngress, limitBody });
registerPlatformSaasRoutes(controlApp, { limitIngress, limitBody });
registerPlatformSupportConfigRoutes(controlApp, { limitIngress, limitBody });
registerPlatformOpsRoutes(controlApp, { limitIngress, limitBody });
registerPlatformTeamRoutes(controlApp, { limitIngress, limitBody });
registerPlatformAccountControlRoutes(controlApp, { limitIngress, limitBody });

export default {
  async fetch(request, env, ctx) {
    let pathname = '';
    try {
      pathname = new URL(request.url).pathname;
    } catch {
      return new Response('Bad Request', { status: 400 });
    }
    const isSupportConfigPath =
      pathname === '/api/platform/saas/support/config' ||
      pathname.startsWith('/api/platform/saas/support/config/');
    const isSupportErpMutation =
      pathname.startsWith('/api/platform/support/erp/') &&
      request.method !== 'GET' &&
      request.method !== 'HEAD';
    if (
      CONTROL_ROUTES.has(pathname) ||
      pathname.startsWith('/control/assets/') ||
      isSupportConfigPath ||
      isSupportErpMutation
    ) {
      return controlApp.fetch(request, env, ctx);
    }
    const delegatedEnv = hostedSupportEnabled(env)
      ? { ...env, PLATFORM_HOSTED_SUPPORT_READY: 'true' }
      : env;
    return platformAuthWorker.fetch(request, delegatedEnv, ctx);
  },
};
