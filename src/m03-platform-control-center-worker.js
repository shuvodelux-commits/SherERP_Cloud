/**
 * M03 Phase 4 & 5: Composed Private Platform Control Center Worker Entrypoint.
 *
 * Wraps the existing `src/m03-private-platform-auth-worker.js` (Google + TOTP
 * Super Admin auth, Business Directory, Read-Only Support Mode) and mounts the
 * flag-gated Phase 2, 3 & 5 Control Center MVP routes (`/control`,
 * `/api/platform/signups/*`, `/api/platform/shops/bootstrap-pool-db`,
 * `/api/platform/shops/freeze|unfreeze|recover-owner|recovery-events`,
 * `/api/platform/shops/feature-grants/list|set`)
 * under identical HTTPS Origin, no-query-string, body-limit, and ingress rate-limit
 * boundaries—without modifying a single line of the legacy platform auth worker.
 */
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import platformAuthWorker from './m03-private-platform-auth-worker.js';
import { registerPlatformSignupAdminRoutes } from './modules/m03-platform-signup-admin-routes.ts';
import {
  PLATFORM_SAAS_ROUTES,
  registerPlatformSaasRoutes,
} from './modules/m14-platform-saas-routes.ts';
import { hostedSupportEnabled } from './auth/m03-hosted-support-scope.ts';

const CONTROL_ROUTES = new Set([
  '/control',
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
]);

const API_CSP = "default-src 'none'; frame-ancestors 'none'; base-uri 'none'";
const CONTROL_PAGE_CSP = [
  "default-src 'none'",
  "base-uri 'none'",
  "frame-ancestors 'none'",
  "form-action 'none'",
  "script-src 'unsafe-inline'",
  "style-src 'unsafe-inline'",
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
  const isControlPage = c.req.path === '/control';
  c.header('Cache-Control', 'no-store');
  c.header('Referrer-Policy', 'no-referrer');
  c.header('Strict-Transport-Security', HSTS_HEADER);
  c.header('X-Content-Type-Options', 'nosniff');
  c.header('X-Frame-Options', 'DENY');
  c.header('Content-Security-Policy', isControlPage ? CONTROL_PAGE_CSP : API_CSP);

  const env = c.env ?? {};
  const adminOrigin = env.PLATFORM_AUTH_ORIGIN;
  if (!isHttpsOrigin(adminOrigin)) {
    return c.json({ error: 'Platform origin unconfigured' }, 503);
  }
  const url = new URL(c.req.url);
  if (url.origin !== adminOrigin) {
    return c.json({ error: 'Origin forbidden' }, 403);
  }
  const reqOrigin = c.req.header('Origin');
  if ((c.req.method === 'POST' || reqOrigin !== undefined) && reqOrigin !== adminOrigin) {
    return c.json({ error: 'Origin forbidden' }, 403);
  }
  if (url.search) {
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
registerPlatformSaasRoutes(controlApp, { limitIngress, limitBody });

export default {
  async fetch(request, env, ctx) {
    let pathname = '';
    try {
      pathname = new URL(request.url).pathname;
    } catch {
      return new Response('Bad Request', { status: 400 });
    }
    if (CONTROL_ROUTES.has(pathname)) {
      return controlApp.fetch(request, env, ctx);
    }
    const delegatedEnv = hostedSupportEnabled(env)
      ? { ...env, PLATFORM_HOSTED_SUPPORT_READY: 'true' }
      : env;
    return platformAuthWorker.fetch(request, delegatedEnv, ctx);
  },
};
