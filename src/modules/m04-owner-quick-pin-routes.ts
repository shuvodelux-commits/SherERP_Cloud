/**
 * M04/M03 Phase 3 & 4 (M13-W4 TypeScript): Flag-gated Trusted Device, 6-Digit Quick PIN & Auth
 * Capabilities HTTP routes.
 *
 * - Quick-PIN routes remain 404 unless `OWNER_QUICK_PIN_ENABLED === 'true'`.
 * - `GET /api/owner/auth/capabilities` (under `protectLogin`) safely reports
 *   enabled sign-in capabilities, optional Turnstile site key, and whether the
 *   browser holds an HttpOnly trusted-device cookie without exposing token values.
 * - Stores the opaque 256-bit device secret exclusively in host-only HttpOnly cookie
 *   `__Host-shererp-trusted-device` (30-day rolling TTL, SameSite=Strict, Secure).
 * - Never returns raw `deviceToken` or `sessionToken` in JSON responses.
 */
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import type {
  HonoRouteAppLike,
  HonoRouteContextLike,
  OwnerRouteInstallerDeps,
} from '../types/worker-env.js';
import {
  disableOwnerQuickPin,
  listOwnerTrustedDevices,
  quickLoginOwnerWithPinAndDevice,
  readOwnerQuickPinStatus,
  registerOwnerQuickPinAndDevice,
  revokeOwnerTrustedDevice,
  TRUSTED_DEVICE_LIFETIME_MS,
} from '../auth/m04-owner-trusted-device-pin.ts';
import { resolveTurnstileSiteKey } from '../auth/turnstile-verify.ts';

export const TRUSTED_DEVICE_COOKIE = '__Host-shererp-trusted-device' as const;
export const OWNER_SESSION_COOKIE = '__Host-shererp-owner-session' as const;

interface QuickPinRegisterResult {
  readonly status?: string;
  readonly message?: string;
  readonly deviceToken?: string;
  readonly shopId?: string;
  readonly deviceId?: string;
  readonly deviceLabel?: string;
  readonly mobileKey?: string;
  readonly expiresAtMs?: number;
}

interface QuickLoginResult {
  readonly authenticated?: boolean;
  readonly locked?: boolean;
  readonly sessionToken?: string;
  readonly shopId?: string;
  readonly deviceId?: string;
  readonly mobileKey?: string;
  readonly deviceExpiresAtMs?: number;
}

interface TrustedDevicesListResult {
  readonly devices?: unknown;
}

interface QuickPinStatusResult {
  readonly configured?: boolean;
  readonly mobileKey?: string | null;
  readonly updatedAtMs?: number | null;
  readonly lockedUntilMs?: number | null;
}

interface QuickPinDisableResult {
  readonly status?: string;
}

interface TrustedDeviceRevokeResult {
  readonly status?: string;
  readonly deviceId?: string;
}

const CLIENT_IP_RE = /^[0-9a-fA-F:.]{3,45}$/;
const HOST_COOKIE_OPTS = Object.freeze({
  path: '/',
  secure: true,
  httpOnly: true,
  sameSite: 'Strict' as const,
});
const DEVICE_MAX_AGE_SECONDS = Math.floor(TRUSTED_DEVICE_LIFETIME_MS / 1000);
const OWNER_SESSION_MAX_AGE_SECONDS = 12 * 60 * 60;

async function enforceStrictAuthLimit(
  c: HonoRouteContextLike,
  bucket: string,
): Promise<Response | null> {
  const limiter = c.env?.OWNER_OTP_LIMITER ?? c.env?.OWNER_SIGNUP_INGRESS;
  if (typeof limiter?.limit !== 'function') return null;
  const rawIp = c.req.header('CF-Connecting-IP') ?? '';
  const ip = CLIENT_IP_RE.test(rawIp) ? rawIp.toLowerCase() : 'unidentified';
  const verdict = await limiter
    .limit({ key: `ip:${ip}:${bucket}`.slice(0, 128) })
    .catch(() => ({ success: false }));
  if (verdict?.success !== true) {
    return c.json(
      { success: false, message: 'Too many quick login attempts. Please wait a minute and try again.' },
      429,
    );
  }
  return null;
}

export function registerOwnerQuickPinRoutes(
  app: HonoRouteAppLike,
  { protectLogin, limitBody, currentOwnerContext }: OwnerRouteInstallerDeps = {},
): void {
  if (
    typeof app?.get !== 'function' ||
    typeof app?.post !== 'function' ||
    typeof protectLogin !== 'function' ||
    typeof limitBody !== 'function' ||
    typeof currentOwnerContext !== 'function'
  ) {
    throw new TypeError('Trusted M03 Quick-PIN route integration required');
  }

  const enabled = (c: HonoRouteContextLike): boolean => c.env?.OWNER_QUICK_PIN_ENABLED === 'true';

  // Opt-in Turnstile CSP & site-key marker on GET / without touching legacy Worker entrypoint.
  if (typeof app.use === 'function') {
    app.use('/', async (c, next) => {
      await next();
      if (c.req.method !== 'GET' || c.req.path !== '/' || !c.res || c.res.status !== 200) return;
      const siteKey = resolveTurnstileSiteKey(c.env);
      if (!siteKey) return;
      const contentType = c.res.headers.get('Content-Type') || '';
      if (!contentType.includes('text/html')) return;
      const currentCsp = c.res.headers.get('Content-Security-Policy') || '';
      const updatedCsp = currentCsp && !currentCsp.includes('challenges.cloudflare.com')
        ? currentCsp
            .replace(/script-src ([^;]+)/, 'script-src $1 https://challenges.cloudflare.com')
            .replace(/frame-src ([^;]+)/, 'frame-src $1 https://challenges.cloudflare.com')
        : currentCsp;
      const html = await c.res.text();
      const updatedHtml = html.includes('data-turnstile-site-key=')
        ? html
        : html.replace(/<body([^>]*)>/, `<body$1 data-turnstile-site-key="${siteKey}">`);
      const headers = new Headers(c.res.headers);
      // Hono's `c.res` setter copies headers from the previous response onto the replacement;
      // apply updated CSP after reassigning `c.res` so the Turnstile directives persist.
      c.res = new Response(updatedHtml, { status: c.res.status, headers });
      if (updatedCsp) {
        c.res.headers.set('Content-Security-Policy', updatedCsp);
      }
    });
  }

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

  // Safe non-secret capability discovery for Owner sign-in UI
  app.get('/api/owner/auth/capabilities', protectLogin, async (c) => {
    c.header('Cache-Control', 'no-store');
    const quickPinEnabled = enabled(c);
    const hasTrustedDevice =
      quickPinEnabled &&
      Boolean(getCookie(c as Parameters<typeof getCookie>[0], TRUSTED_DEVICE_COOKIE));
    const turnstileSiteKey = resolveTurnstileSiteKey(c.env);
    return c.json({
      quickPinEnabled,
      publicSignupEnabled: c.env?.OWNER_PUBLIC_SIGNUP_ENABLED === 'true',
      staffLoginEnabled: c.env?.OWNER_STAFF_LOGIN_ENABLED === 'true',
      hasTrustedDevice,
      ...(turnstileSiteKey ? { turnstileSiteKey } : {}),
    }, 200);
  });

  // Owner-authenticated: set 6-digit quick PIN + register current device as Trusted Device
  app.post('/api/owner/trusted-device/setup', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.scope?.shopId || !ctx.ownerSubject) {
      return c.json({ success: false, message: 'Owner session required.' }, 401);
    }
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON payload.' }, 400);

    try {
      const res = (await registerOwnerQuickPinAndDevice(c.env?.CONTROL_DB, {
        shopId: ctx.scope.shopId,
        ownerSubject: ctx.ownerSubject,
        mobile: body.mobile,
        pin: body.pin,
        deviceLabel: typeof body.deviceLabel === 'string' && body.deviceLabel.trim()
          ? body.deviceLabel.trim()
          : 'Trusted Browser',
      })) as QuickPinRegisterResult;
      if (res.status === 'invalid') return c.json({ success: false, message: res.message }, 400);
      if (res.status === 'denied') return c.json({ success: false, message: res.message }, 403);
      if (res.status !== 'registered') {
        return c.json({ success: false, message: 'Could not register trusted device.' }, 503);
      }

      setCookie(
        c as Parameters<typeof setCookie>[0],
        TRUSTED_DEVICE_COOKIE,
        res.deviceToken as string,
        {
          ...HOST_COOKIE_OPTS,
          maxAge: DEVICE_MAX_AGE_SECONDS,
        },
      );
      return c.json({
        success: true,
        data: {
          shopId: res.shopId,
          deviceId: res.deviceId,
          deviceLabel: res.deviceLabel,
          mobileKey: res.mobileKey,
          expiresAtMs: res.expiresAtMs,
        },
      }, 201);
    } catch {
      return c.json({ success: false, message: 'Trusted device setup unavailable.' }, 503);
    }
  });

  // Device-bound Quick Login (Trusted Device cookie + BD mobile + 6-digit PIN)
  app.post('/api/owner/quick-login', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const rateBlocked = await enforceStrictAuthLimit(c, 'quick-login');
    if (rateBlocked) return rateBlocked;
    const deviceToken = getCookie(c as Parameters<typeof getCookie>[0], TRUSTED_DEVICE_COOKIE);
    if (!deviceToken) {
      return c.json({ success: false, message: 'This device is not trusted. Sign in with Google first.' }, 401);
    }
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON payload.' }, 400);

    try {
      const res = (await quickLoginOwnerWithPinAndDevice(c.env?.CONTROL_DB, {
        mobile: body.mobile,
        pin: body.pin,
        deviceToken,
      })) as QuickLoginResult;
      if (res.authenticated !== true) {
        if (res.locked) {
          return c.json({ success: false, message: 'Too many incorrect PIN attempts. Try again in 15 minutes.' }, 429);
        }
        return c.json({ success: false, message: 'Quick login denied. Sign in with Google.' }, 401);
      }

      if (res.sessionToken) {
        setCookie(
          c as Parameters<typeof setCookie>[0],
          OWNER_SESSION_COOKIE,
          res.sessionToken,
          {
            ...HOST_COOKIE_OPTS,
            maxAge: OWNER_SESSION_MAX_AGE_SECONDS,
          },
        );
      }
      return c.json({
        success: true,
        data: {
          authenticated: true,
          shopId: res.shopId,
          deviceId: res.deviceId,
          mobileKey: res.mobileKey,
          deviceExpiresAtMs: res.deviceExpiresAtMs,
        },
      }, 200);
    } catch {
      return c.json({ success: false, message: 'Quick login unavailable.' }, 503);
    }
  });

  // Owner-authenticated: list trusted devices and Quick-PIN status for this shop
  app.get('/api/owner/trusted-devices', protectLogin, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.scope?.shopId) {
      return c.json({ success: false, message: 'Owner session required.' }, 401);
    }
    c.header('Cache-Control', 'no-store');
    const [res, pinStatus] = (await Promise.all([
      listOwnerTrustedDevices(c.env?.CONTROL_DB, { shopId: ctx.scope.shopId }),
      readOwnerQuickPinStatus(c.env?.CONTROL_DB, { shopId: ctx.scope.shopId }),
    ])) as [TrustedDevicesListResult, QuickPinStatusResult];
    return c.json({
      success: true,
      devices: res.devices,
      hasTrustedDevice: Boolean(getCookie(c as Parameters<typeof getCookie>[0], TRUSTED_DEVICE_COOKIE)),
      quickPin: {
        configured: pinStatus.configured,
        mobileKey: pinStatus.mobileKey,
        updatedAtMs: pinStatus.updatedAtMs,
        lockedUntilMs: pinStatus.lockedUntilMs,
      },
    }, 200);
  });

  // Owner-authenticated: disable Quick-PIN and revoke all active trusted devices
  app.post('/api/owner/trusted-device/disable', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.scope?.shopId || !ctx.ownerSubject) {
      return c.json({ success: false, message: 'Owner session required.' }, 401);
    }
    try {
      const res = (await disableOwnerQuickPin(c.env?.CONTROL_DB, {
        shopId: ctx.scope.shopId,
      })) as QuickPinDisableResult;
      if (res.status !== 'disabled') {
        return c.json({ success: false, message: 'Could not disable Quick-PIN.' }, 503);
      }
      deleteCookie(
        c as Parameters<typeof deleteCookie>[0],
        TRUSTED_DEVICE_COOKIE,
        HOST_COOKIE_OPTS,
      );
      return c.json({ success: true, disabled: true }, 200);
    } catch {
      return c.json({ success: false, message: 'Could not disable Quick-PIN.' }, 503);
    }
  });

  // Owner-authenticated: revoke a lost/stolen trusted device
  app.post('/api/owner/trusted-device/revoke', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.scope?.shopId) {
      return c.json({ success: false, message: 'Owner session required.' }, 401);
    }
    const body = await readJson(c);
    if (!body || typeof body.deviceId !== 'string') {
      return c.json({ success: false, message: 'Valid deviceId is required.' }, 400);
    }
    const res = (await revokeOwnerTrustedDevice(c.env?.CONTROL_DB, {
      shopId: ctx.scope.shopId,
      deviceId: body.deviceId,
    })) as TrustedDeviceRevokeResult;
    if (res.status === 'not-found') {
      return c.json({ success: false, message: 'Active trusted device not found.' }, 404);
    }
    if (res.status !== 'revoked') {
      return c.json({ success: false, message: 'Invalid device revocation request.' }, 400);
    }
    return c.json({ success: true, revoked: true, deviceId: res.deviceId }, 200);
  });
}
