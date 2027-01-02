/**
 * M14-W2 / Wave 1 · Lane 4: Server-Enforced Subscription & Dynamic 4-Plan Entitlement Guard.
 *
 * Security & compatibility invariants:
 * - Completely inert unless `OWNER_PORTAL_ENABLED === 'true'` and Control D1 `0019` tables exist.
 * - Never reveals billing/freeze status to unauthenticated callers (verifies Owner or Staff session first).
 * - Blocks ONLY write/mutation routes for Owners under `EXPIRED` / `PLAN_FROZEN`; preserves ALL
 *   GET/HEAD reads, POST `view` queries (classified via `m04-staff-rbac-policy.ts`), auth/logout,
 *   `/api/owner/portal/*`, R2 backup download/verify, and `cash-session/close`.
 * - Hard-blocks Staff sessions (`403 SHOP_PLAN_FROZEN`) on `PLAN_FROZEN` shops across all routes
 *   except `/api/owner/staff/logout`.
 * - Wave 1 · Lane 4: Zero module-level plan cache, zero hardcoded plan-name feature lists. Reads
 *   `saas_plans.features_json`, `saas_plan_quotas`, and `platform_shop_feature_grants` fresh per request
 *   so Platform Admin edits propagate immediately across all shops.
 */
import { getCookie } from 'hono/cookie';
import type {
  D1DatabaseLike,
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

export type ShopQuotaKey = 'bankAccounts' | 'staff' | 'shops';

export interface ShopQuotaLimits {
  readonly maxBankAccounts: number | null;
  readonly maxStaff: number | null;
  readonly maxShops: number | null;
}

export interface DynamicShopEntitlements {
  readonly tableReady: boolean;
  readonly found: boolean;
  readonly planQuotasTableReady: boolean;
  readonly planCode: string;
  readonly effectivePlanCode: string;
  readonly effectiveStatus: string;
  readonly isTrial: boolean;
  readonly isGrace: boolean;
  readonly isExpired: boolean;
  readonly isPlanFrozen: boolean;
  readonly isReadOnly: boolean;
  readonly legacyFullAccess: boolean;
  readonly features: readonly string[];
  readonly grantedFeatures: readonly string[];
  readonly deniedFeatures: readonly string[];
  readonly quotas: ShopQuotaLimits;
}

export interface ShopFeatureEntitlementCheck {
  readonly allowed: boolean;
  readonly status: 200 | 402 | 403;
  readonly code?: 'PLAN_UPGRADE_REQUIRED' | 'SUBSCRIPTION_EXPIRED' | 'SHOP_PLAN_FROZEN';
  readonly source?: 'plan' | 'grant' | 'legacy' | 'unconfigured';
  readonly featureKey: string;
  readonly planCode?: string;
  readonly message?: string;
}

export interface ShopQuotaCheckResult {
  readonly allowed: boolean;
  readonly status: 200 | 402 | 403;
  readonly code?: 'PLAN_QUOTA_EXCEEDED' | 'SUBSCRIPTION_EXPIRED' | 'SHOP_PLAN_FROZEN';
  readonly quotaKey: ShopQuotaKey;
  readonly limit: number | null;
  readonly currentCount: number;
  readonly planCode?: string;
  readonly message?: string;
}

interface PlanQuotaDbRow {
  readonly max_bank_accounts?: number | null;
  readonly max_staff?: number | null;
  readonly max_shops?: number | null;
}

interface PlanRowLike {
  readonly code?: string;
  readonly max_shops?: number | null;
  readonly max_users?: number | null;
  readonly features_json?: string | null;
}

interface ShopGrantRow {
  readonly feature_key: string;
  readonly enabled: number | string;
  readonly expires_at_ms?: number | string | null;
}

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

/**
 * Maps mutating Owner API routes to their canonical dynamic feature key from `saas_plans.features_json`.
 * Returns `null` for all GET/HEAD reads, read-only view queries, and `cash-session/close`.
 */
export function resolveRouteFeatureRequirement(method: string, pathname: string): string | null {
  const m = String(method || 'GET').toUpperCase();
  const path = String(pathname || '');
  if (isAllowedUnderBillingLock(m, path)) return null;
  if (m !== 'POST' && m !== 'PUT' && m !== 'PATCH' && m !== 'DELETE') return null;

  if (path === '/api/owner/bank/transfers' || path.startsWith('/api/owner/bank/transfers/')) {
    return 'bank.transfers';
  }
  if (path === '/api/owner/expenses/payee-pay-due') {
    return 'expenses.bulk_pay_due';
  }
  if (path === '/api/owner/cheques' || path.startsWith('/api/owner/cheques/')) {
    return 'cheques.manage';
  }
  if (
    path === '/api/owner/returns' ||
    path.startsWith('/api/owner/returns/') ||
    path === '/api/owner/purchase-returns' ||
    path.startsWith('/api/owner/purchase-returns/')
  ) {
    return 'returns.manage';
  }
  if (path === '/api/owner/vendors' || path.startsWith('/api/owner/vendors/')) {
    return 'vendors.manage';
  }
  if (path === '/api/owner/installments' || path.startsWith('/api/owner/installments/')) {
    return 'installments.manage';
  }
  if (
    path === '/api/owner/staff/users' ||
    path.startsWith('/api/owner/staff/users/') ||
    path === '/api/owner/staff/roles' ||
    path.startsWith('/api/owner/staff/roles/')
  ) {
    return 'staff.rbac';
  }
  if (path.startsWith('/api/owner/cash/reconciliation')) {
    return 'cash.reconciliation';
  }
  if (path === '/api/owner/sms/send' || path.startsWith('/api/owner/sms/')) {
    return 'sms.gateway';
  }
  if (path === '/api/owner/backup/r2/run') {
    return 'backup.r2';
  }
  return null;
}

/**
 * Maps resource-creation routes to their canonical quota key in `saas_plan_quotas`.
 */
export function resolveRouteQuotaRequirement(method: string, pathname: string): ShopQuotaKey | null {
  const m = String(method || 'GET').toUpperCase();
  const path = String(pathname || '');
  if (m !== 'POST') return null;
  if (path === '/api/owner/bank/accounts') return 'bankAccounts';
  if (path === '/api/owner/staff/users') return 'staff';
  return null;
}

async function hasControlTable(db: D1DatabaseLike, name: string): Promise<boolean> {
  try {
    const row = await db
      .prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = ? LIMIT 1")
      .bind(name)
      .first<{ readonly ok?: number }>();
    return Number(row?.ok ?? 0) === 1;
  } catch {
    return false;
  }
}

function parseFeatureArray(rawJson: string | null | undefined): string[] {
  try {
    const parsed: unknown = JSON.parse(rawJson || '[]');
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
      .map((item) => item.trim().toLowerCase());
  } catch {
    return [];
  }
}

/**
 * Dynamically resolves a shop's effective plan features, per-shop grant overrides, and quotas
 * directly from Control D1 (`saas_plans`, `saas_plan_quotas`, `platform_shop_feature_grants`)
 * with ZERO stale cache and ZERO hardcoded plan-name feature lists.
 *
 * When a subscription is in `TRIAL` with `plan_code = 'FREE'`, dynamically loads the `'COUNTER'`
 * plan row and its quotas from Control D1 as the trial baseline.
 */
export async function resolveDynamicShopEntitlements(
  controlDb: D1DatabaseLike | null | undefined,
  shopId: unknown,
  { nowMs = Date.now() }: { readonly nowMs?: number } = {},
): Promise<DynamicShopEntitlements> {
  const empty: DynamicShopEntitlements = {
    tableReady: false,
    found: false,
    planQuotasTableReady: false,
    planCode: '',
    effectivePlanCode: '',
    effectiveStatus: '',
    isTrial: false,
    isGrace: false,
    isExpired: false,
    isPlanFrozen: false,
    isReadOnly: false,
    legacyFullAccess: false,
    features: [],
    grantedFeatures: [],
    deniedFeatures: [],
    quotas: { maxBankAccounts: null, maxStaff: null, maxShops: null },
  };
  if (typeof controlDb?.prepare !== 'function' || typeof shopId !== 'string' || !shopId.trim()) {
    return empty;
  }

  const billing = await resolveShopBillingContext(controlDb, shopId, nowMs);
  if (!billing.tableReady || !billing.found) {
    return { ...empty, tableReady: Boolean(billing.tableReady), found: false };
  }

  const planCode = String(billing.planCode || 'FREE').toUpperCase();
  const effectiveStatus = String(billing.effectiveStatus || billing.status || 'ACTIVE').toUpperCase();
  const isTrial = effectiveStatus === 'TRIAL';
  const isGrace = effectiveStatus === 'GRACE';
  const isPlanFrozen = Boolean(billing.isPlanFrozen);
  const isExpired = Boolean(billing.isSubscriptionLocked);
  const isReadOnly = isPlanFrozen || isExpired;

  // Dynamic TRIAL -> COUNTER resolution: reads live COUNTER row from Control D1 (never hardcoded)
  let effectivePlanCode = planCode;
  let planFeatures = Array.isArray(billing.planFeatures)
    ? billing.planFeatures.map((f) => String(f).trim().toLowerCase())
    : [];
  let maxShopsFallback: number | null =
    typeof billing.maxShops === 'number' && Number.isFinite(billing.maxShops) ? billing.maxShops : 1;
  let maxUsersFallback: number | null =
    typeof billing.maxUsers === 'number' && Number.isFinite(billing.maxUsers) ? billing.maxUsers : 1;

  if (isTrial && planCode === 'FREE') {
    const trialBaseline = await controlDb
      .prepare('SELECT code, max_shops, max_users, features_json FROM saas_plans WHERE code = ? LIMIT 1')
      .bind('COUNTER')
      .first<PlanRowLike>();
    if (trialBaseline?.code) {
      effectivePlanCode = String(trialBaseline.code).toUpperCase();
      planFeatures = parseFeatureArray(trialBaseline.features_json);
      if (trialBaseline.max_shops != null) maxShopsFallback = Number(trialBaseline.max_shops);
      if (trialBaseline.max_users != null) maxUsersFallback = Number(trialBaseline.max_users);
    }
  }

  const [hasQuotas, hasGrants] = await Promise.all([
    hasControlTable(controlDb, 'saas_plan_quotas'),
    hasControlTable(controlDb, 'platform_shop_feature_grants'),
  ]);

  let quotas: ShopQuotaLimits = {
    maxBankAccounts: null,
    maxStaff: maxUsersFallback !== null ? Math.max(0, maxUsersFallback - 1) : null,
    maxShops: maxShopsFallback,
  };
  if (hasQuotas) {
    const qRow = await controlDb
      .prepare(
        'SELECT max_bank_accounts, max_staff, max_shops FROM saas_plan_quotas WHERE plan_code = ? LIMIT 1',
      )
      .bind(effectivePlanCode)
      .first<PlanQuotaDbRow>();
    if (qRow) {
      quotas = {
        maxBankAccounts:
          qRow.max_bank_accounts === null || qRow.max_bank_accounts === undefined
            ? null
            : Number(qRow.max_bank_accounts),
        maxStaff:
          qRow.max_staff === null || qRow.max_staff === undefined ? null : Number(qRow.max_staff),
        maxShops:
          qRow.max_shops === null || qRow.max_shops === undefined ? null : Number(qRow.max_shops),
      };
    }
  }

  const grantedFeatures: string[] = [];
  const deniedFeatures: string[] = [];
  if (hasGrants) {
    const grantRes = await controlDb
      .prepare(
        'SELECT feature_key, enabled, expires_at_ms FROM platform_shop_feature_grants WHERE shop_id = ?',
      )
      .bind(shopId)
      .all<ShopGrantRow>();
    for (const row of grantRes?.results ?? []) {
      const key = String(row.feature_key || '').trim().toLowerCase();
      if (!key) continue;
      const exp =
        row.expires_at_ms !== null && row.expires_at_ms !== undefined
          ? Number(row.expires_at_ms)
          : null;
      if (exp !== null && exp <= nowMs) continue;
      if (Number(row.enabled) === 0) {
        deniedFeatures.push(key);
      } else if (Number(row.enabled) === 1) {
        grantedFeatures.push(key);
      }
    }
  }

  const deniedSet = new Set(deniedFeatures);
  const mergedSet = new Set<string>();
  for (const f of planFeatures) {
    if (!deniedSet.has(f)) mergedSet.add(f);
  }
  for (const f of grantedFeatures) {
    if (!deniedSet.has(f)) mergedSet.add(f);
  }

  return {
    tableReady: true,
    found: true,
    planQuotasTableReady: hasQuotas,
    planCode,
    effectivePlanCode,
    effectiveStatus,
    isTrial,
    isGrace,
    isExpired,
    isPlanFrozen,
    isReadOnly,
    legacyFullAccess: Boolean(billing.legacyFullAccess),
    features: Array.from(mergedSet),
    grantedFeatures,
    deniedFeatures,
    quotas,
  };
}

/**
 * Evaluates whether `shopId` is entitled to execute `featureKey`.
 * Precedence:
 * 1. Expired / Plan Frozen -> `402 SUBSCRIPTION_EXPIRED` / `402 SHOP_PLAN_FROZEN`
 * 2. Active per-shop explicit revoke (`enabled = 0`) -> `403 PLAN_UPGRADE_REQUIRED`
 * 3. Active per-shop explicit grant (`enabled = 1`) -> `200` (`source: 'grant'`)
 * 4. `legacy_full_access = 1` -> `200` (`source: 'legacy'`)
 * 5. Effective plan `features_json` contains `featureKey` -> `200` (`source: 'plan'`)
 * 6. Otherwise -> `403 PLAN_UPGRADE_REQUIRED`
 */
export async function checkShopFeatureEntitlement(
  controlDb: D1DatabaseLike | null | undefined,
  shopId: unknown,
  featureKey: string,
  { nowMs = Date.now() }: { readonly nowMs?: number } = {},
): Promise<ShopFeatureEntitlementCheck> {
  const key = String(featureKey || '').trim().toLowerCase();
  const ent = await resolveDynamicShopEntitlements(controlDb, shopId, { nowMs });
  if (!ent.tableReady || !ent.found) {
    return { allowed: true, status: 200, source: 'unconfigured', featureKey: key };
  }
  if (ent.isPlanFrozen) {
    return {
      allowed: false,
      status: 402,
      code: 'SHOP_PLAN_FROZEN',
      featureKey: key,
      planCode: ent.effectivePlanCode,
      message: 'This shop is frozen under your current subscription plan.',
    };
  }
  if (ent.isExpired) {
    return {
      allowed: false,
      status: 402,
      code: 'SUBSCRIPTION_EXPIRED',
      featureKey: key,
      planCode: ent.effectivePlanCode,
      message: 'Your subscription has expired. Renew to unlock write features.',
    };
  }
  if (ent.deniedFeatures.includes(key)) {
    return {
      allowed: false,
      status: 403,
      code: 'PLAN_UPGRADE_REQUIRED',
      featureKey: key,
      planCode: ent.effectivePlanCode,
      message: `Feature "${key}" is currently disabled for this shop.`,
    };
  }
  if (ent.grantedFeatures.includes(key)) {
    return {
      allowed: true,
      status: 200,
      source: 'grant',
      featureKey: key,
      planCode: ent.effectivePlanCode,
    };
  }
  if (ent.legacyFullAccess) {
    return {
      allowed: true,
      status: 200,
      source: 'legacy',
      featureKey: key,
      planCode: ent.effectivePlanCode,
    };
  }
  if (ent.features.includes(key)) {
    return {
      allowed: true,
      status: 200,
      source: 'plan',
      featureKey: key,
      planCode: ent.effectivePlanCode,
    };
  }
  return {
    allowed: false,
    status: 403,
    code: 'PLAN_UPGRADE_REQUIRED',
    featureKey: key,
    planCode: ent.effectivePlanCode,
    message: `Upgrade your plan to unlock "${key}".`,
  };
}

/**
 * Evaluates whether adding one more resource (`currentCount` already active) stays within
 * the shop's dynamic `saas_plan_quotas` cap (`null` = unlimited).
 */
export async function checkShopQuota(
  controlDb: D1DatabaseLike | null | undefined,
  shopId: unknown,
  quotaKey: ShopQuotaKey,
  currentCount: number,
  { nowMs = Date.now() }: { readonly nowMs?: number } = {},
): Promise<ShopQuotaCheckResult> {
  const count = Number.isFinite(currentCount) && currentCount >= 0 ? Math.trunc(currentCount) : 0;
  const ent = await resolveDynamicShopEntitlements(controlDb, shopId, { nowMs });
  if (!ent.tableReady || !ent.found) {
    return { allowed: true, status: 200, quotaKey, limit: null, currentCount: count };
  }
  if (ent.isPlanFrozen) {
    return {
      allowed: false,
      status: 402,
      code: 'SHOP_PLAN_FROZEN',
      quotaKey,
      limit: null,
      currentCount: count,
      planCode: ent.effectivePlanCode,
      message: 'This shop is frozen under your current subscription plan.',
    };
  }
  if (ent.isExpired) {
    return {
      allowed: false,
      status: 402,
      code: 'SUBSCRIPTION_EXPIRED',
      quotaKey,
      limit: null,
      currentCount: count,
      planCode: ent.effectivePlanCode,
      message: 'Your subscription has expired.',
    };
  }
  if (ent.legacyFullAccess) {
    return {
      allowed: true,
      status: 200,
      quotaKey,
      limit: null,
      currentCount: count,
      planCode: ent.effectivePlanCode,
    };
  }
  const limit =
    quotaKey === 'bankAccounts'
      ? ent.quotas.maxBankAccounts
      : quotaKey === 'staff'
        ? ent.quotas.maxStaff
        : ent.quotas.maxShops;

  if (limit === null) {
    return {
      allowed: true,
      status: 200,
      quotaKey,
      limit: null,
      currentCount: count,
      planCode: ent.effectivePlanCode,
    };
  }
  if (count >= limit) {
    return {
      allowed: false,
      status: 403,
      code: 'PLAN_QUOTA_EXCEEDED',
      quotaKey,
      limit,
      currentCount: count,
      planCode: ent.effectivePlanCode,
      message: `Your ${ent.effectivePlanCode} plan allows up to ${limit} ${quotaKey}. Upgrade to add more.`,
    };
  }
  return {
    allowed: true,
    status: 200,
    quotaKey,
    limit,
    currentCount: count,
    planCode: ent.effectivePlanCode,
  };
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

      const staffFeatureReq = resolveRouteFeatureRequirement(method, pathname);
      if (staffFeatureReq && (await hasControlTable(c.env.CONTROL_DB, 'saas_plan_quotas'))) {
        const featCheck = await checkShopFeatureEntitlement(c.env.CONTROL_DB, staffScope.shopId, staffFeatureReq);
        if (!featCheck.allowed) {
          return c.json(
            {
              success: false,
              code: featCheck.code || 'PLAN_UPGRADE_REQUIRED',
              featureKey: staffFeatureReq,
              planCode: featCheck.planCode,
              message: featCheck.message,
            },
            featCheck.status,
          );
        }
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

    const featureReq = resolveRouteFeatureRequirement(method, pathname);
    if (featureReq && (await hasControlTable(c.env.CONTROL_DB, 'saas_plan_quotas'))) {
      const featCheck = await checkShopFeatureEntitlement(c.env.CONTROL_DB, session.shopId, featureReq);
      if (!featCheck.allowed) {
        return c.json(
          {
            success: false,
            code: featCheck.code || 'PLAN_UPGRADE_REQUIRED',
            featureKey: featureReq,
            planCode: featCheck.planCode,
            message: featCheck.message,
          },
          featCheck.status,
        );
      }
    }

    return next();
  };
}
