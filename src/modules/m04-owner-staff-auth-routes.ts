/**
 * M04/M03 Issue #867 (M13-W4 TypeScript): Private Shop Staff Activation, Sign-In, Session & Logout
 * HTTP route installer (plus flag-gated public business signup, quick-PIN,
 * warranty/serials, bulk import/purchase drafts, and audit/recycle/alerts routes).
 *
 * - Separate host-only HttpOnly cookie `__Host-shererp-staff-session`
 *   (never shares or inherits the Owner Google session cookie).
 * - Staff login/activate/session/logout routes stay 404 unless
 *   `OWNER_STAFF_LOGIN_ENABLED === 'true'` (flag-OFF by default).
 * - Owner invite/reissue routes require `OWNER_STAFF_VENDORS_ENABLED === 'true'`
 *   + `OWNER_WRITE_GRANTS_ENABLED === 'true'` and verified Owner context.
 * - Public signup routes stay 404 unless `OWNER_PUBLIC_SIGNUP_ENABLED === 'true'`.
 * - Trusted Device + Quick-PIN routes stay 404 unless `OWNER_QUICK_PIN_ENABLED === 'true'`.
 * - Warranty/Serials, Bulk Import/Purchase Drafts, and Audit/Recycle/Alerts stay 404
 *   unless their respective Owner write flags are enabled.
 */
import { getCookie, setCookie } from 'hono/cookie';
import type {
  HonoRouteAppLike,
  HonoRouteContextLike,
  OwnerRouteInstallerDeps,
  VerifiedOwnerScope,
} from '../types/worker-env.js';
import { pilotShopConfiguration } from '../auth/platform-shop-binding.ts';
import {
  activateOwnerStaffAccount,
  issueOwnerStaffInvite,
  loginOwnerStaff,
  reissueOwnerStaffInvite,
  revokeOwnerStaffSession,
  validateOwnerStaffSession,
} from '../auth/m04-owner-staff-browser-auth.ts';
import { registerPublicSignupRoutes } from './m03-public-signup-routes.ts';
import { registerOwnerQuickPinRoutes } from './m04-owner-quick-pin-routes.ts';
import { registerOwnerWarrantyRoutes } from './m05-owner-warranty-routes.ts';
import { registerOwnerImportDraftsRoutes } from './m05-owner-import-drafts-routes.ts';
import { registerOwnerAuditRecycleAlertsRoutes } from './m09-owner-audit-recycle-alerts-routes.ts';
import { registerOwnerFullTransactionsV2Routes } from './m06-owner-full-transactions-v2-routes.ts';
import { registerOwnerQuotationsChequesRoutes } from './m06-owner-quotations-cheques-routes.ts';
import {
  countShopStaffSeats,
  readShopMaxUsersLimit,
  resolveShopBillingContext,
} from '../db/m14-tenant-portal.ts';

export const STAFF_SESSION_COOKIE = '__Host-shererp-staff-session' as const;
export const STAFF_SHOP_COOKIE = '__Host-shererp-staff-shop' as const;

interface StaffInviteResult {
  readonly status?: string;
  readonly message?: string;
  readonly shopId?: string;
  readonly userId?: string;
  readonly mobile?: string;
  readonly roleName?: string;
  readonly activationToken?: string;
  readonly expiresAtMs?: number;
}

interface StaffActivateResult {
  readonly activated?: boolean;
  readonly shopId?: string;
  readonly userId?: string;
}

interface StaffLoginOrSessionResult {
  readonly authenticated?: boolean;
  readonly token?: string;
  readonly shopId?: string;
  readonly role?: string;
  readonly user?: unknown;
  readonly permissions?: unknown;
  readonly allowedModules?: unknown;
}

const CLIENT_IP_RE = /^[0-9a-fA-F:.]{3,45}$/;
const STAFF_COOKIE_OPTS = Object.freeze({
  path: '/',
  secure: true,
  httpOnly: true,
  sameSite: 'Strict' as const,
});
const STAFF_SESSION_MAX_AGE_SECONDS = 12 * 60 * 60;

async function enforceStrictStaffLimit(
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
      { success: false, message: 'Too many attempts. Please wait a minute and try again.' },
      429,
    );
  }
  return null;
}

export function registerOwnerStaffAuthRoutes(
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
    throw new TypeError('Trusted M03 Owner route integration required');
  }

  const staffVendorsEnabled = (c: HonoRouteContextLike): boolean =>
    c.env?.OWNER_STAFF_VENDORS_ENABLED === 'true' &&
    c.env?.OWNER_WRITE_GRANTS_ENABLED === 'true';
  const staffLoginEnabled = (c: HonoRouteContextLike): boolean =>
    c.env?.OWNER_STAFF_LOGIN_ENABLED === 'true';

  const unauth = (c: HonoRouteContextLike): Response =>
    c.json({ success: false, message: 'Owner session required.' }, 401);
  const denied = (c: HonoRouteContextLike): Response =>
    c.json({ success: false, message: 'Staff access denied.' }, 403);
  const unavailable = (c: HonoRouteContextLike, msg: string): Response =>
    c.json({ success: false, message: msg }, 503);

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

  // Owner-only: issue single-use 15-minute staff activation code
  app.post('/api/owner/users/invite', protectLogin, limitBody, async (c) => {
    if (!staffVendorsEnabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token || !ctx.scope) return unauth(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      // M14-W2: Enforce subscription plan max_users cap (Owner counts as 1 seat)
      if (c.env?.OWNER_PORTAL_ENABLED === 'true' && typeof c.env?.CONTROL_DB?.prepare === 'function') {
        const limit = await readShopMaxUsersLimit(c.env.CONTROL_DB, ctx.scope.shopId);
        if (limit.enforced && typeof limit.maxUsers === 'number') {
          const activeStaffSeats = await countShopStaffSeats(ctx.scope.shopDb, Date.now());
          const currentUsers = 1 + activeStaffSeats;
          if (currentUsers >= limit.maxUsers) {
            return c.json(
              {
                success: false,
                code: 'PLAN_USER_LIMIT_REACHED',
                maxUsers: limit.maxUsers,
                currentUsers,
                message: `Your ${limit.planCode || 'current'} plan allows up to ${limit.maxUsers} user(s) including the owner.`,
              },
              402,
            );
          }
        }
      }

      const res = (await issueOwnerStaffInvite(ctx.scope, {
        token: ctx.token,
        ownerSubject: ctx.ownerSubject,
        payload: body,
      })) as StaffInviteResult;
      if (res.status === 'created') {
        return c.json({
          success: true,
          data: {
            shopId: res.shopId,
            userId: res.userId,
            mobile: res.mobile,
            roleName: res.roleName,
            activationToken: res.activationToken,
            expiresAtMs: res.expiresAtMs,
          },
        }, 201);
      }
      if (res.status === 'invalid') return c.json({ success: false, message: res.message }, 400);
      if (res.status === 'denied') return denied(c);
      if (res.status === 'conflict') return c.json({ success: false, message: res.message }, 409);
      return unavailable(c, 'Staff invitation unavailable.');
    } catch {
      return unavailable(c, 'Staff invitation unavailable.');
    }
  });

  // Owner-only: rotate expired/unused staff activation code
  app.post('/api/owner/users/reissue-invite', protectLogin, limitBody, async (c) => {
    if (!staffVendorsEnabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token || !ctx.scope) return unauth(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      const res = (await reissueOwnerStaffInvite(ctx.scope, {
        token: ctx.token,
        ownerSubject: ctx.ownerSubject,
        userId: body.userId,
      })) as StaffInviteResult;
      if (res.status === 'updated') {
        return c.json({
          success: true,
          data: {
            shopId: res.shopId,
            userId: res.userId,
            activationToken: res.activationToken,
            expiresAtMs: res.expiresAtMs,
          },
        }, 200);
      }
      if (res.status === 'invalid') return c.json({ success: false, message: res.message }, 400);
      if (res.status === 'denied') return denied(c);
      if (res.status === 'not-found') return c.json({ success: false, message: res.message }, 404);
      return unavailable(c, 'Staff invitation rotation unavailable.');
    } catch {
      return unavailable(c, 'Staff invitation rotation unavailable.');
    }
  });

  // Staff self-activation (sets own PBKDF2 password using single-use 15m code)
  app.post('/api/owner/staff/activate', protectLogin, limitBody, async (c) => {
    if (!staffLoginEnabled(c)) return c.notFound();
    const rateBlocked = await enforceStrictStaffLimit(c, 'staff-activate-token');
    if (rateBlocked) return rateBlocked;
    const scope = pilotShopConfiguration(c.env) as VerifiedOwnerScope | null;
    if (!scope) return unavailable(c, 'Shop authentication unavailable.');
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      const res = (await activateOwnerStaffAccount(scope, body)) as StaffActivateResult;
      if (res.activated !== true) {
        return c.json({ success: false, message: 'Activation code is invalid, expired, or already used.' }, 401);
      }
      return c.json({
        success: true,
        data: { activated: true, shopId: res.shopId, userId: res.userId },
      }, 200);
    } catch {
      return unavailable(c, 'Staff activation unavailable.');
    }
  });

  // Staff sign-in (sets dedicated __Host-shererp-staff-session cookie; never leaks token in JSON)
  app.post('/api/owner/staff/login', protectLogin, limitBody, async (c) => {
    if (!staffLoginEnabled(c)) return c.notFound();
    const rateBlocked = await enforceStrictStaffLimit(c, 'staff-login');
    if (rateBlocked) return rateBlocked;
    const scope = pilotShopConfiguration(c.env) as VerifiedOwnerScope | null;
    if (!scope) return unavailable(c, 'Shop authentication unavailable.');
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      const res = (await loginOwnerStaff(scope, body)) as StaffLoginOrSessionResult;
      if (res.authenticated !== true) {
        return c.json({ success: false, message: 'Staff sign-in denied.' }, 401);
      }
      // M14-W2: Block Staff sign-in on PLAN_FROZEN shops (revoke freshly minted token immediately)
      if (c.env?.OWNER_PORTAL_ENABLED === 'true' && typeof c.env?.CONTROL_DB?.prepare === 'function') {
        const billing = await resolveShopBillingContext(c.env.CONTROL_DB, scope.shopId, Date.now());
        if (billing.tableReady && billing.found && billing.isPlanFrozen) {
          if (typeof res.token === 'string' && res.token) {
            await revokeOwnerStaffSession(scope, { selectedShopId: scope.shopId, token: res.token }).catch(() => {});
          }
          return c.json(
            {
              success: false,
              code: 'SHOP_PLAN_FROZEN',
              message: 'This shop is currently frozen under the owner subscription plan.',
            },
            403,
          );
        }
      }
      setCookie(
        c as Parameters<typeof setCookie>[0],
        STAFF_SESSION_COOKIE,
        res.token as string,
        {
          ...STAFF_COOKIE_OPTS,
          maxAge: STAFF_SESSION_MAX_AGE_SECONDS,
        },
      );
      setCookie(
        c as Parameters<typeof setCookie>[0],
        STAFF_SHOP_COOKIE,
        res.shopId as string,
        {
          ...STAFF_COOKIE_OPTS,
          maxAge: STAFF_SESSION_MAX_AGE_SECONDS,
        },
      );
      return c.json({
        success: true,
        data: {
          authenticated: true,
          shopId: res.shopId,
          role: res.role,
          user: res.user,
          permissions: res.permissions,
          allowedModules: res.allowedModules,
        },
      }, 200);
    } catch {
      return unavailable(c, 'Staff sign-in unavailable.');
    }
  });

  // Staff session validation & live RBAC projection
  app.get('/api/owner/staff/session', protectLogin, async (c) => {
    if (!staffLoginEnabled(c)) return c.notFound();
    const scope = pilotShopConfiguration(c.env) as VerifiedOwnerScope | null;
    if (!scope) return unavailable(c, 'Shop authentication unavailable.');
    const token = getCookie(c as Parameters<typeof getCookie>[0], STAFF_SESSION_COOKIE);
    if (!token) {
      return c.json({ authenticated: false, message: 'Staff session required.' }, 401);
    }
    try {
      const res = (await validateOwnerStaffSession(scope, {
        selectedShopId: scope.shopId,
        token,
      })) as StaffLoginOrSessionResult;
      if (res.authenticated !== true) {
        setCookie(c as Parameters<typeof setCookie>[0], STAFF_SESSION_COOKIE, '', {
          ...STAFF_COOKIE_OPTS,
          maxAge: 0,
        });
        setCookie(c as Parameters<typeof setCookie>[0], STAFF_SHOP_COOKIE, '', {
          ...STAFF_COOKIE_OPTS,
          maxAge: 0,
        });
        return c.json({ authenticated: false, message: 'Staff session required.' }, 401);
      }
      // M14-W2: Block Staff sessions on PLAN_FROZEN shops
      if (c.env?.OWNER_PORTAL_ENABLED === 'true' && typeof c.env?.CONTROL_DB?.prepare === 'function') {
        const billing = await resolveShopBillingContext(c.env.CONTROL_DB, scope.shopId, Date.now());
        if (billing.tableReady && billing.found && billing.isPlanFrozen) {
          return c.json(
            {
              authenticated: false,
              success: false,
              code: 'SHOP_PLAN_FROZEN',
              message: 'This shop is currently frozen under the owner subscription plan.',
            },
            403,
          );
        }
      }
      return c.json({
        authenticated: true,
        shopId: res.shopId,
        role: res.role,
        user: res.user,
        permissions: res.permissions,
        allowedModules: res.allowedModules,
      }, 200);
    } catch {
      return unavailable(c, 'Staff session unavailable.');
    }
  });

  // Staff sign-out (revokes token in D1 and clears cookie)
  app.post('/api/owner/staff/logout', protectLogin, async (c) => {
    if (!staffLoginEnabled(c)) return c.notFound();
    const scope = pilotShopConfiguration(c.env) as VerifiedOwnerScope | null;
    const token = getCookie(c as Parameters<typeof getCookie>[0], STAFF_SESSION_COOKIE);
    if (scope && token) {
      try {
        await revokeOwnerStaffSession(scope, { selectedShopId: scope.shopId, token });
      } catch {
        // Always clear browser cookie even if D1 revocation encounters a transient error.
      }
    }
    setCookie(c as Parameters<typeof setCookie>[0], STAFF_SESSION_COOKIE, '', {
      ...STAFF_COOKIE_OPTS,
      maxAge: 0,
    });
    setCookie(c as Parameters<typeof setCookie>[0], STAFF_SHOP_COOKIE, '', {
      ...STAFF_COOKIE_OPTS,
      maxAge: 0,
    });
    return c.json({ signedOut: true }, 200);
  });

  // Public Business Signup page & intake routes (flag-gated by OWNER_PUBLIC_SIGNUP_ENABLED)
  registerPublicSignupRoutes(app, { protectLogin, limitBody });

  // Device-Bound Quick Login (Trusted Device + Mobile + 6-digit PIN; flag-gated by OWNER_QUICK_PIN_ENABLED)
  registerOwnerQuickPinRoutes(app, { protectLogin, limitBody, currentOwnerContext });

  // Warranty & Serial/IMEI, Bulk Excel/CSV Import & Purchase Drafts, Audit Ledger, Recycle Bin & Alerts
  registerOwnerWarrantyRoutes(app, { protectLogin, limitBody, currentOwnerContext });
  registerOwnerImportDraftsRoutes(app, { protectLogin, limitBody, currentOwnerContext });
  registerOwnerAuditRecycleAlertsRoutes(app, { protectLogin, limitBody, currentOwnerContext });

  // Full Daily Transaction Engine V2 (Multi-item POS Sales, Full Purchases & Multi-Method Supplier Payments)
  registerOwnerFullTransactionsV2Routes(app, { protectLogin, limitBody, currentOwnerContext });

  // Quotations & Estimates (with 1-click Convert to V2 Sale) and Cheque Register
  registerOwnerQuotationsChequesRoutes(app, { protectLogin, limitBody, currentOwnerContext });
}
