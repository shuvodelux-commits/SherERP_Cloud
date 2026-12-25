/**
 * M14-W2: Server-Enforced `402 SUBSCRIPTION_EXPIRED` / `402 SHOP_PLAN_FROZEN` Write Guard
 * & `403 SHOP_PLAN_FROZEN` Staff Block Middleware.
 *
 * Security & compatibility invariants:
 * - Completely inert unless `OWNER_PORTAL_ENABLED === 'true'` and Control D1 `0019` tables exist.
 * - Never reveals billing/freeze status to unauthenticated callers (verifies Owner or Staff session first).
 * - Blocks ONLY write/mutation routes for Owners under `EXPIRED` / `PLAN_FROZEN`; preserves ALL
 *   GET/HEAD reads, POST `view` queries (classified via `m04-staff-rbac-policy.ts`), auth/logout,
 *   `/api/owner/portal/*`, R2 backup download/verify, and `cash-session/close`.
 * - Hard-blocks Staff sessions (`403 SHOP_PLAN_FROZEN`) on `PLAN_FROZEN` shops across all routes
 *   except `/api/owner/staff/logout`.
 */
import { getCookie } from 'hono/cookie';
import type {
  HonoRouteContextLike,
  HonoRouteMiddlewareLike,
  StaffSessionSnapshot,
  VerifiedOwnerScope,
} from '../types/worker-env.js';
import {
  resolveStaffRouteRequirement,
  STAFF_SESSION_COOKIE,
} from '../auth/m04-staff-rbac-policy.ts';
import { validateOwnerStaffSession } from '../auth/m04-owner-staff-browser-auth.ts';
import { validateOwnerSession } from '../auth/platform-owner-sessions.ts';
import { pilotShopConfiguration, pilotShopIdentityMatches } from '../auth/platform-shop-binding.ts';
import { resolveShopBillingContext } from '../db/m14-tenant-portal.ts';
import { getShopAccountControlState } from '../db/m17-account-controls.ts';

const OWNER_SESSION_COOKIE = '__Host-shererp-owner-session';

interface HonoContextWithVars extends HonoRouteContextLike {
  get?(key: string): unknown;
}

const PRE_AUTH_OR_LOGOUT_EXACT: ReadonlySet<string> = new Set([
  '/api/owner/quick-login',
  '/api/owner/staff/logout',
]);

const BILLING_LOCK_ALLOWED_EXACT: ReadonlySet<string> = new Set([
  '/api/owner/quick-login',
  '/api/owner/staff/logout',
  '/api/owner/backup/r2/download',
  '/api/owner/backup/r2/verify',
  '/api/owner/cash-session/close',
]);

/**
 * Returns true if the `(method, pathname)` route MUST remain accessible for an Owner
 * even when the subscription is `EXPIRED` / `SUSPENDED` / `CANCELLED` or the shop is `PLAN_FROZEN`.
 */
export function isAllowedUnderBillingLock(method: string, pathname: string): boolean {
  const m = String(method || 'GET').toUpperCase();
  const path = String(pathname || '');

  if (m === 'GET' || m === 'HEAD') return true;
  if (path.startsWith('/api/owner/auth/')) return true;
  if (path.startsWith('/api/owner/portal/')) return true;
  if (BILLING_LOCK_ALLOWED_EXACT.has(path)) return true;

  if (m === 'POST') {
    const req = resolveStaffRouteRequirement('POST', path);
    if (!req.ownerOnly && req.action === 'view') {
      return true;
    }
  }
  return false;
}

export function createOwnerSubscriptionGuardMiddleware(): HonoRouteMiddlewareLike {
  return async (c: HonoContextWithVars, next: () => Promise<void>): Promise<Response | void> => {
    if (c.env?.OWNER_PORTAL_ENABLED !== 'true') return next();
    if (typeof c.env?.CONTROL_DB?.prepare !== 'function') return next();

    let pathname = '';
    try {
      pathname = new URL(c.req.url).pathname;
    } catch {
      return next();
    }
    const method = String(c.req.method || 'GET').toUpperCase();

    if (
      pathname.startsWith('/api/owner/auth/') ||
      pathname.startsWith('/api/owner/setup') ||
      pathname.startsWith('/api/owner/signup') ||
      PRE_AUTH_OR_LOGOUT_EXACT.has(pathname)
    ) {
      return next();
    }

    // 1. Authenticated Staff session (populated by RBAC middleware, or verified via cookie fallback)
    let staffSession =
      typeof c.get === 'function' ? (c.get('verifiedStaffSession') as StaffSessionSnapshot | null) : null;
    let staffScope =
      typeof c.get === 'function' ? (c.get('verifiedStaffScope') as VerifiedOwnerScope | null) : null;

    const ownerToken = getCookie(c as Parameters<typeof getCookie>[0], OWNER_SESSION_COOKIE);
    if (!ownerToken && (!staffSession || !staffScope)) {
      const staffToken = getCookie(c as Parameters<typeof getCookie>[0], STAFF_SESSION_COOKIE);
      if (staffToken && !pathname.startsWith('/api/owner/staff/')) {
        const candidateScope = pilotShopConfiguration(c.env) as VerifiedOwnerScope | null;
        if (candidateScope && (await pilotShopIdentityMatches(candidateScope).catch(() => false))) {
          const validated = await validateOwnerStaffSession(candidateScope, {
            selectedShopId: candidateScope.shopId,
            token: staffToken,
          }).catch(() => null);
          if (validated?.authenticated === true) {
            staffSession = validated as unknown as StaffSessionSnapshot;
            staffScope = candidateScope;
          }
        }
      }
    }

    if (staffSession?.authenticated === true && staffScope?.shopId) {
      const accountControl = await getShopAccountControlState(c.env.CONTROL_DB, staffScope.shopId).catch(() => null);
      if (accountControl?.tableReady) {
        if (accountControl.signinBlocked) {
          return c.json(
            {
              success: false,
              code: 'SHOP_SIGNIN_BLOCKED',
              message: accountControl.signinBlockReason
                ? `Sign-in for this shop is blocked (${accountControl.signinBlockReason}).`
                : 'Sign-in for this shop is currently blocked by platform administration.',
            },
            403,
          );
        }
        const staffCreatedAt = Number((staffSession as unknown as { readonly createdAtMs?: number })?.createdAtMs ?? 0);
        if (
          accountControl.sessionsRevokedBeforeMs > 0 &&
          (staffCreatedAt === 0 || staffCreatedAt < accountControl.sessionsRevokedBeforeMs)
        ) {
          return c.json(
            {
              success: false,
              code: 'SESSION_REVOKED',
              message: 'Your session was signed out by an administrator. Please sign in again.',
            },
            401,
          );
        }
        if (accountControl.suspended && !isAllowedUnderBillingLock(method, pathname)) {
          return c.json(
            {
              success: false,
              code: 'SHOP_SUSPENDED',
              message: accountControl.suspendReason
                ? `This shop is suspended (${accountControl.suspendReason}).`
                : 'This shop is currently suspended. Contact the shop owner or support.',
            },
            402,
          );
        }
      }

      const billing = await resolveShopBillingContext(c.env.CONTROL_DB, staffScope.shopId, Date.now());
      if (!billing.tableReady || !billing.found) return next();
      if (billing.isPlanFrozen) {
        return c.json(
          {
            success: false,
            code: 'SHOP_PLAN_FROZEN',
            message: 'This shop is currently frozen under the owner subscription plan.',
          },
          403,
        );
      }
      if (billing.isSubscriptionLocked && !isAllowedUnderBillingLock(method, pathname)) {
        return c.json(
          {
            success: false,
            code: 'SUBSCRIPTION_EXPIRED',
            message: 'Subscription expired. Ask the shop owner to renew in Subscription & Billing.',
          },
          402,
        );
      }
      return next();
    }

    // 2. Authenticated Owner session
    if (!ownerToken) return next();

    const session = await validateOwnerSession(c.env, ownerToken).catch(() => null);
    if (!session?.shopId) return next();

    const accountControl = await getShopAccountControlState(c.env.CONTROL_DB, session.shopId).catch(() => null);
    if (accountControl?.tableReady && accountControl.signinBlocked) {
      return c.json(
        {
          success: false,
          code: 'SHOP_SIGNIN_BLOCKED',
          message: accountControl.signinBlockReason
            ? `Sign-in for this shop is blocked (${accountControl.signinBlockReason}).`
            : 'Sign-in for this shop is currently blocked. Contact HisabIQ support.',
        },
        403,
      );
    }

    // Fast path: safe read/portal routes stay allowed for Owners when not sign-in blocked
    if (isAllowedUnderBillingLock(method, pathname)) return next();

    if (accountControl?.tableReady && accountControl.suspended) {
      return c.json(
        {
          success: false,
          code: 'SHOP_SUSPENDED',
          message: accountControl.suspendReason
            ? `This shop is currently suspended (${accountControl.suspendReason}).`
            : 'This shop is currently suspended. Visit Subscription & Billing or contact support.',
        },
        402,
      );
    }

    const billing = await resolveShopBillingContext(c.env.CONTROL_DB, session.shopId, Date.now());
    if (!billing.tableReady || !billing.found) return next();

    if (billing.isPlanFrozen) {
      return c.json(
        {
          success: false,
          code: 'SHOP_PLAN_FROZEN',
          message:
            'This shop is frozen under your current subscription plan. Upgrade or swap active shops in Subscription & Billing.',
        },
        402,
      );
    }
    if (billing.isSubscriptionLocked) {
      return c.json(
        {
          success: false,
          code: 'SUBSCRIPTION_EXPIRED',
          message: 'Your subscription has expired. Renew in Subscription & Billing to resume write operations.',
        },
        402,
      );
    }

    return next();
  };
}
