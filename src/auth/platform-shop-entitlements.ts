/**
 * M03/M09 Phase 6 (M13-W6 TypeScript): SaaS Control Center Per-Shop Feature Entitlements &
 * Premium Invoice Unlock Permission Grants (`invoices.premium`).
 *
 * Security invariants:
 * - Every write/list admin call requires a live, TOTP-verified Super Admin
 *   session cookie (`CURRENT_PLATFORM_ADMIN_FROM`) fenced at SQL write time inside Control D1.
 * - Grant/Revoke writes both `platform_shop_feature_grants` and an immutable
 *   `platform_shop_feature_grant_events` audit row in one atomic `batch`.
 * - Read helper for Owner Worker fails closed (`premiumInvoiceUnlocked: false`)
 *   when no active unexpired grant exists, while gracefully returning
 *   `tableReady: false` on older databases before migration 0015 is applied.
 */
import type { D1DatabaseLike, D1QueryResultLike } from '../types/worker-env.js';
import { CURRENT_PLATFORM_ADMIN_FROM } from './platform-superadmin-session.ts';
import { hashOpaqueSessionToken } from './session-token.ts';

export const PREMIUM_INVOICE_FEATURE = 'invoices.premium' as const;
export const PARTY_PROFILE_PHOTO_FEATURE = 'parties.profile_photo' as const;
export const RECEIPT_MULTI_ROLE_BALANCE_FEATURE = 'receipts.multi_role_balance' as const;
export const FEATURE_KEY_RE = /^[a-z][a-z0-9_]{1,24}\.[a-z][a-z0-9_]{1,36}$/;

export type FeatureGrantType = 'GRANT' | 'TRIAL' | 'PLAN';
export type FeatureUsagePeriod = 'NONE' | 'LIFETIME' | 'MONTHLY' | 'DAILY';

export function isValidFeatureKey(value: unknown): value is string {
  return typeof value === 'string' && FEATURE_KEY_RE.test(value);
}

export interface SetShopFeatureGrantOptions {
  readonly shopId?: unknown;
  readonly featureKey?: unknown;
  readonly enabled?: unknown;
  readonly grantType?: unknown;
  readonly days?: unknown;
  readonly usageLimit?: unknown;
  readonly usagePeriod?: unknown;
  readonly resetUsage?: unknown;
  readonly reason?: unknown;
  readonly nowMs?: number;
}

export type SetShopFeatureGrantResult =
  | { readonly status: 'unavailable' }
  | { readonly status: 'denied' }
  | { readonly status: 'invalid'; readonly message: string }
  | { readonly status: 'not-found'; readonly message: string }
  | {
      readonly status: 'granted' | 'revoked';
      readonly eventId: string;
      readonly shopId: string;
      readonly businessName: string | undefined;
      readonly featureKey: string;
      readonly enabled: boolean;
      readonly grantType: FeatureGrantType;
      readonly expiresAtMs: number | null;
      readonly usageLimit?: number | null;
      readonly usagePeriod?: FeatureUsagePeriod;
      readonly reason: string;
      readonly grantedBy: string;
      readonly updatedAtMs: number;
    };

export interface ListShopFeatureGrantsOptions {
  readonly shopId?: unknown;
  readonly limit?: number;
  readonly nowMs?: number;
}

export interface ShopFeatureGrantItem {
  readonly shopId: string;
  readonly businessName: string;
  readonly featureKey: string;
  readonly enabled: boolean;
  readonly active: boolean;
  readonly grantType: string;
  readonly expiresAtMs: number | null;
  readonly usageLimit?: number | null;
  readonly usageUsed?: number;
  readonly usagePeriod?: FeatureUsagePeriod;
  readonly usagePeriodKey?: string;
  readonly reason: string;
  readonly grantedBy: string;
  readonly updatedAtMs: number;
}

export interface ShopFeatureGrantEventItem {
  readonly eventId: string;
  readonly shopId: string;
  readonly featureKey: string;
  readonly action: string;
  readonly grantType: string;
  readonly expiresAtMs: number | null;
  readonly usageLimit?: number | null;
  readonly usagePeriod?: FeatureUsagePeriod;
  readonly actorSubject: string;
  readonly reason: string;
  readonly createdAtMs: number;
}

export type ListShopFeatureGrantsResult =
  | { readonly status: 'unavailable' }
  | { readonly status: 'denied' }
  | {
      readonly status: 'ok';
      readonly grants: ShopFeatureGrantItem[];
      readonly events: ShopFeatureGrantEventItem[];
    };

export interface ShopEntitlementsReadResult {
  readonly tableReady: boolean;
  readonly premiumInvoiceUnlocked: boolean;
  readonly grantType: string | null;
  readonly expiresAtMs: number | null;
}

export interface ShopFeatureEntitlementResult {
  readonly tableReady: boolean;
  readonly unlocked: boolean;
  readonly source: 'grant' | 'plan' | 'legacy' | null;
  readonly planCode: string | null;
  readonly grantType: string | null;
  readonly expiresAtMs: number | null;
}

interface AdminSessionRow {
  readonly subject?: string;
}

interface ShopReservationRow {
  readonly shop_id?: string;
  readonly display_name?: string;
}

interface CountRow {
  readonly n?: number | string;
}

interface GrantJoinRow {
  readonly shop_id?: string;
  readonly display_name?: string | null;
  readonly feature_key?: string;
  readonly enabled?: number | string;
  readonly grant_type?: string;
  readonly expires_at_ms?: number | string | null;
  readonly usage_limit?: number | string | null;
  readonly usage_used?: number | string | null;
  readonly usage_period?: string | null;
  readonly usage_period_key?: string | null;
  readonly reason?: string | null;
  readonly granted_by?: string | null;
  readonly updated_at_ms?: number | string | null;
}

interface GrantEventRow {
  readonly event_id?: string;
  readonly shop_id?: string;
  readonly feature_key?: string;
  readonly action?: string;
  readonly grant_type?: string;
  readonly expires_at_ms?: number | string | null;
  readonly usage_limit?: number | string | null;
  readonly usage_period?: string | null;
  readonly actor_subject?: string;
  readonly reason?: string | null;
  readonly created_at_ms?: number | string | null;
}

interface SingleGrantRow {
  readonly enabled?: number | string;
  readonly grant_type?: string | null;
  readonly expires_at_ms?: number | string | null;
}

const ALLOWED_GRANT_TYPES: ReadonlySet<string> = new Set(['GRANT', 'TRIAL', 'PLAN']);
const ALLOWED_USAGE_PERIODS: ReadonlySet<string> = new Set(['NONE', 'LIFETIME', 'MONTHLY', 'DAILY']);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const REASON_RE = /^[^\u0000-\u001f\u007f]{0,250}$/u;
const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_DAYS = 3650;
const MAX_USAGE_LIMIT = 1_000_000;
const ADMIN_EXISTS_SQL = `EXISTS(SELECT 1 ${CURRENT_PLATFORM_ADMIN_FROM})`;

async function requireSuperAdmin(
  controlDb: D1DatabaseLike | null | undefined,
  sessionToken: unknown,
): Promise<{ readonly subject: string; readonly sessionHash: string } | null> {
  if (typeof controlDb?.prepare !== 'function') return null;
  const hash = await hashOpaqueSessionToken(sessionToken);
  if (!hash) return null;
  const row = await controlDb.prepare(`SELECT f.subject ${CURRENT_PLATFORM_ADMIN_FROM}`).bind(hash).first<AdminSessionRow>();
  return row?.subject ? { subject: row.subject, sessionHash: hash } : null;
}

async function hasGrantTable(controlDb: D1DatabaseLike | null | undefined): Promise<boolean> {
  if (typeof controlDb?.prepare !== 'function') return false;
  try {
    const row = await controlDb.prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'platform_shop_feature_grants' LIMIT 1",
    ).first<{ readonly name?: string }>();
    return Boolean(row?.name);
  } catch {
    return false;
  }
}

async function hasQuotaGrantTables(controlDb: D1DatabaseLike | null | undefined): Promise<boolean> {
  if (typeof controlDb?.prepare !== 'function') return false;
  try {
    const row = await controlDb.prepare(
      "SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table' AND name IN ('saas_shop_feature_quotas', 'saas_shop_feature_quota_events')",
    ).first<CountRow>();
    return Number(row?.n ?? 0) === 2;
  } catch {
    return false;
  }
}

/**
 * Super Admin only: Grant or revoke a feature permission (e.g. `invoices.premium`,
 * `reports.profit`, `pos.receipt_print` with optional usage quota) for a specific
 * Shop in Control D1 with immutable audit logging.
 */
export async function setPlatformShopFeatureGrant(
  controlDb: D1DatabaseLike | null | undefined,
  sessionToken: unknown,
  {
    shopId,
    featureKey = PREMIUM_INVOICE_FEATURE,
    enabled,
    grantType = 'GRANT',
    days = null,
    usageLimit = null,
    usagePeriod = undefined,
    resetUsage = false,
    reason = '',
    nowMs = Date.now(),
  }: SetShopFeatureGrantOptions = {},
): Promise<SetShopFeatureGrantResult> {
  if (typeof controlDb?.prepare !== 'function' || typeof controlDb?.batch !== 'function') {
    return { status: 'unavailable' };
  }
  if (typeof shopId !== 'string' || !UUID_RE.test(shopId)) {
    return { status: 'invalid', message: 'Valid shopId (UUID v4) is required.' };
  }
  if (!isValidFeatureKey(featureKey)) {
    return { status: 'invalid', message: 'Unsupported featureKey.' };
  }
  if (typeof enabled !== 'boolean') {
    return { status: 'invalid', message: 'Boolean enabled flag is required.' };
  }
  const normalizedGrantType =
    typeof grantType === 'string' && ALLOWED_GRANT_TYPES.has(grantType.trim().toUpperCase())
      ? (grantType.trim().toUpperCase() as FeatureGrantType)
      : null;
  if (!normalizedGrantType) {
    return { status: 'invalid', message: 'grantType must be GRANT, TRIAL, or PLAN.' };
  }
  if (typeof reason !== 'string' || !REASON_RE.test(reason)) {
    return { status: 'invalid', message: 'Reason must be plain text up to 250 characters.' };
  }
  if (!Number.isSafeInteger(nowMs) || nowMs <= 0) {
    return { status: 'invalid', message: 'Invalid timestamp.' };
  }

  let parsedUsageLimit: number | null = null;
  if (usageLimit !== null && usageLimit !== undefined && usageLimit !== '') {
    const n = Number(usageLimit);
    if (!Number.isSafeInteger(n) || n < 0 || n > MAX_USAGE_LIMIT) {
      return { status: 'invalid', message: `usageLimit must be an integer between 0 and ${MAX_USAGE_LIMIT}.` };
    }
    parsedUsageLimit = n;
  }

  let normalizedUsagePeriod: FeatureUsagePeriod = parsedUsageLimit !== null ? 'LIFETIME' : 'NONE';
  if (usagePeriod !== undefined && usagePeriod !== null && usagePeriod !== '') {
    if (typeof usagePeriod !== 'string') {
      return { status: 'invalid', message: 'usagePeriod must be NONE, LIFETIME, MONTHLY, or DAILY.' };
    }
    const upper = usagePeriod.trim().toUpperCase();
    if (!ALLOWED_USAGE_PERIODS.has(upper)) {
      return { status: 'invalid', message: 'usagePeriod must be NONE, LIFETIME, MONTHLY, or DAILY.' };
    }
    normalizedUsagePeriod = upper as FeatureUsagePeriod;
  }
  if (parsedUsageLimit !== null && normalizedUsagePeriod === 'NONE') {
    return { status: 'invalid', message: 'usagePeriod cannot be NONE when usageLimit is set.' };
  }

  let expiresAtMs: number | null = null;
  if (enabled && days !== null && days !== undefined && days !== '' && days !== 0) {
    const parsedDays = Number(days);
    if (!Number.isSafeInteger(parsedDays) || parsedDays < 1 || parsedDays > MAX_DAYS) {
      return { status: 'invalid', message: `Duration days must be empty/0 (lifetime) or 1–${MAX_DAYS}.` };
    }
    expiresAtMs = nowMs + parsedDays * DAY_MS;
  }

  const admin = await requireSuperAdmin(controlDb, sessionToken);
  if (!admin) return { status: 'denied' };

  const shop = await controlDb.prepare(
    'SELECT shop_id, display_name FROM platform_shop_reservations WHERE shop_id = ? LIMIT 1',
  ).bind(shopId).first<ShopReservationRow>();
  if (!shop) return { status: 'not-found', message: 'Shop not found.' };

  const quotaReady = await hasQuotaGrantTables(controlDb);
  if (!quotaReady) {
    if (featureKey !== PREMIUM_INVOICE_FEATURE) {
      return { status: 'invalid', message: 'Granular feature keys require Control D1 migration 0019.' };
    }
    if (parsedUsageLimit !== null || normalizedUsagePeriod !== 'NONE') {
      return { status: 'invalid', message: 'Usage quota grants require Control D1 migration 0019.' };
    }
  }

  const cleanReason =
    reason.trim() ||
    (enabled
      ? `${featureKey} unlocked by Super Admin`
      : `${featureKey} revoked by Super Admin`);
  const eventId = crypto.randomUUID();
  const action = enabled ? 'GRANT' : 'REVOKE';
  const h = admin.sessionHash;
  const effectiveUsageLimit = enabled ? parsedUsageLimit : null;
  const effectiveUsagePeriod: FeatureUsagePeriod = enabled ? normalizedUsagePeriod : 'NONE';
  const shouldResetUsage = resetUsage === true || !enabled;

  const stmts = [
    controlDb.prepare(`
      INSERT INTO platform_shop_feature_grants(
        shop_id, feature_key, enabled, grant_type, expires_at_ms, reason, granted_by, updated_at_ms
      )
      SELECT ?, ?, ?, ?, ?, ?, f.subject, ? ${CURRENT_PLATFORM_ADMIN_FROM}
      ON CONFLICT(shop_id, feature_key) DO UPDATE SET
        enabled = excluded.enabled,
        grant_type = excluded.grant_type,
        expires_at_ms = excluded.expires_at_ms,
        reason = excluded.reason,
        granted_by = excluded.granted_by,
        updated_at_ms = excluded.updated_at_ms
      WHERE ${ADMIN_EXISTS_SQL}
    `).bind(
      shopId,
      featureKey,
      enabled ? 1 : 0,
      normalizedGrantType,
      enabled ? expiresAtMs : null,
      cleanReason,
      nowMs,
      h,
      h,
    ),
    controlDb.prepare(`
      INSERT INTO platform_shop_feature_grant_events(
        event_id, shop_id, feature_key, action, grant_type, expires_at_ms, actor_subject, reason, created_at_ms
      )
      SELECT ?, ?, ?, ?, ?, ?, f.subject, ?, ? ${CURRENT_PLATFORM_ADMIN_FROM}
      RETURNING event_id
    `).bind(
      eventId,
      shopId,
      featureKey,
      action,
      normalizedGrantType,
      enabled ? expiresAtMs : null,
      cleanReason,
      nowMs,
      h,
    ),
  ];

  if (quotaReady) {
    stmts.push(
      controlDb.prepare(`
        INSERT INTO saas_shop_feature_quotas(
          shop_id, feature_key, usage_limit, usage_used, usage_period, usage_period_key, updated_at_ms
        )
        SELECT ?, ?, ?, 0, ?, '', ? ${CURRENT_PLATFORM_ADMIN_FROM}
        ON CONFLICT(shop_id, feature_key) DO UPDATE SET
          usage_limit = excluded.usage_limit,
          usage_used = CASE WHEN ? = 1 THEN 0 ELSE saas_shop_feature_quotas.usage_used END,
          usage_period = excluded.usage_period,
          usage_period_key = CASE WHEN ? = 1 THEN '' ELSE saas_shop_feature_quotas.usage_period_key END,
          updated_at_ms = excluded.updated_at_ms
        WHERE ${ADMIN_EXISTS_SQL}
      `).bind(
        shopId,
        featureKey,
        effectiveUsageLimit,
        effectiveUsagePeriod,
        nowMs,
        h,
        shouldResetUsage ? 1 : 0,
        shouldResetUsage ? 1 : 0,
        h,
      ),
      controlDb.prepare(`
        INSERT INTO saas_shop_feature_quota_events(
          event_id, shop_id, feature_key, action, usage_limit, usage_period, actor_subject, created_at_ms
        )
        SELECT ?, ?, ?, ?, ?, ?, f.subject, ? ${CURRENT_PLATFORM_ADMIN_FROM}
      `).bind(
        eventId,
        shopId,
        featureKey,
        action,
        effectiveUsageLimit,
        effectiveUsagePeriod,
        nowMs,
        h,
      ),
    );
  }

  const results = await controlDb.batch<D1QueryResultLike>(stmts);
  if (!Array.isArray(results) || results.some((r) => r?.success !== true)) {
    return { status: 'unavailable' };
  }
  if (results[1]?.results?.length !== 1) {
    return { status: 'denied' };
  }

  return {
    status: enabled ? 'granted' : 'revoked',
    eventId,
    shopId,
    businessName: shop.display_name,
    featureKey,
    enabled,
    grantType: normalizedGrantType,
    expiresAtMs: enabled ? expiresAtMs : null,
    ...(quotaReady ? { usageLimit: effectiveUsageLimit, usagePeriod: effectiveUsagePeriod } : {}),
    reason: cleanReason,
    grantedBy: admin.subject,
    updatedAtMs: nowMs,
  };
}

/** Super Admin only: List per-shop feature grants and immutable audit events. */
export async function listPlatformShopFeatureGrants(
  controlDb: D1DatabaseLike | null | undefined,
  sessionToken: unknown,
  { shopId = null, limit = 50, nowMs = Date.now() }: ListShopFeatureGrantsOptions = {},
): Promise<ListShopFeatureGrantsResult> {
  if (typeof controlDb?.prepare !== 'function') return { status: 'unavailable' };
  const admin = await requireSuperAdmin(controlDb, sessionToken);
  if (!admin?.subject) return { status: 'denied' };

  const safeLimit = Number.isSafeInteger(limit) ? Math.min(Math.max(limit, 1), 200) : 50;
  const filterShop = typeof shopId === 'string' && UUID_RE.test(shopId) ? shopId : null;
  const quotaReady = await hasQuotaGrantTables(controlDb);

  const grantsRes = quotaReady
    ? filterShop
      ? await controlDb.prepare(`
          SELECT g.shop_id, r.display_name, g.feature_key, g.enabled, g.grant_type, g.expires_at_ms,
                 q.usage_limit, COALESCE(q.usage_used, 0) AS usage_used,
                 COALESCE(q.usage_period, 'NONE') AS usage_period,
                 COALESCE(q.usage_period_key, '') AS usage_period_key,
                 g.reason, g.granted_by, g.updated_at_ms
          FROM platform_shop_feature_grants g
          LEFT JOIN platform_shop_reservations r ON r.shop_id = g.shop_id
          LEFT JOIN saas_shop_feature_quotas q ON q.shop_id = g.shop_id AND q.feature_key = g.feature_key
          WHERE g.shop_id = ?
          ORDER BY g.updated_at_ms DESC
          LIMIT ?
        `).bind(filterShop, safeLimit).all<GrantJoinRow>()
      : await controlDb.prepare(`
          SELECT g.shop_id, r.display_name, g.feature_key, g.enabled, g.grant_type, g.expires_at_ms,
                 q.usage_limit, COALESCE(q.usage_used, 0) AS usage_used,
                 COALESCE(q.usage_period, 'NONE') AS usage_period,
                 COALESCE(q.usage_period_key, '') AS usage_period_key,
                 g.reason, g.granted_by, g.updated_at_ms
          FROM platform_shop_feature_grants g
          LEFT JOIN platform_shop_reservations r ON r.shop_id = g.shop_id
          LEFT JOIN saas_shop_feature_quotas q ON q.shop_id = g.shop_id AND q.feature_key = g.feature_key
          ORDER BY g.updated_at_ms DESC
          LIMIT ?
        `).bind(safeLimit).all<GrantJoinRow>()
    : filterShop
      ? await controlDb.prepare(`
          SELECT g.shop_id, r.display_name, g.feature_key, g.enabled, g.grant_type, g.expires_at_ms,
                 g.reason, g.granted_by, g.updated_at_ms
          FROM platform_shop_feature_grants g
          LEFT JOIN platform_shop_reservations r ON r.shop_id = g.shop_id
          WHERE g.shop_id = ?
          ORDER BY g.updated_at_ms DESC
          LIMIT ?
        `).bind(filterShop, safeLimit).all<GrantJoinRow>()
      : await controlDb.prepare(`
          SELECT g.shop_id, r.display_name, g.feature_key, g.enabled, g.grant_type, g.expires_at_ms,
                 g.reason, g.granted_by, g.updated_at_ms
          FROM platform_shop_feature_grants g
          LEFT JOIN platform_shop_reservations r ON r.shop_id = g.shop_id
          ORDER BY g.updated_at_ms DESC
          LIMIT ?
        `).bind(safeLimit).all<GrantJoinRow>();

  const eventsRes = quotaReady
    ? filterShop
      ? await controlDb.prepare(`
          SELECT e.event_id, e.shop_id, e.feature_key, e.action, e.grant_type, e.expires_at_ms,
                 qe.usage_limit, COALESCE(qe.usage_period, 'NONE') AS usage_period,
                 e.actor_subject, e.reason, e.created_at_ms
          FROM platform_shop_feature_grant_events e
          LEFT JOIN saas_shop_feature_quota_events qe ON qe.event_id = e.event_id
          WHERE e.shop_id = ?
          ORDER BY e.created_at_ms DESC
          LIMIT ?
        `).bind(filterShop, safeLimit).all<GrantEventRow>()
      : await controlDb.prepare(`
          SELECT e.event_id, e.shop_id, e.feature_key, e.action, e.grant_type, e.expires_at_ms,
                 qe.usage_limit, COALESCE(qe.usage_period, 'NONE') AS usage_period,
                 e.actor_subject, e.reason, e.created_at_ms
          FROM platform_shop_feature_grant_events e
          LEFT JOIN saas_shop_feature_quota_events qe ON qe.event_id = e.event_id
          ORDER BY e.created_at_ms DESC
          LIMIT ?
        `).bind(safeLimit).all<GrantEventRow>()
    : filterShop
      ? await controlDb.prepare(`
          SELECT event_id, shop_id, feature_key, action, grant_type, expires_at_ms,
                 actor_subject, reason, created_at_ms
          FROM platform_shop_feature_grant_events
          WHERE shop_id = ?
          ORDER BY created_at_ms DESC
          LIMIT ?
        `).bind(filterShop, safeLimit).all<GrantEventRow>()
      : await controlDb.prepare(`
          SELECT event_id, shop_id, feature_key, action, grant_type, expires_at_ms,
                 actor_subject, reason, created_at_ms
          FROM platform_shop_feature_grant_events
          ORDER BY created_at_ms DESC
          LIMIT ?
        `).bind(safeLimit).all<GrantEventRow>();

  const grants: ShopFeatureGrantItem[] = (grantsRes?.results || []).map((row) => {
    const exp = row.expires_at_ms !== null && row.expires_at_ms !== undefined ? Number(row.expires_at_ms) : null;
    const isActive = Number(row.enabled) === 1 && (exp === null || exp > nowMs);
    return {
      shopId: String(row.shop_id ?? ''),
      businessName: row.display_name || '',
      featureKey: String(row.feature_key ?? ''),
      enabled: Number(row.enabled) === 1,
      active: isActive,
      grantType: String(row.grant_type ?? ''),
      expiresAtMs: exp,
      ...(quotaReady
        ? {
            usageLimit: row.usage_limit !== null && row.usage_limit !== undefined ? Number(row.usage_limit) : null,
            usageUsed: Number(row.usage_used ?? 0),
            usagePeriod: (String(row.usage_period || 'NONE') as FeatureUsagePeriod),
            usagePeriodKey: String(row.usage_period_key ?? ''),
          }
        : {}),
      reason: row.reason || '',
      grantedBy: row.granted_by || '',
      updatedAtMs: Number(row.updated_at_ms || 0),
    };
  });

  const events: ShopFeatureGrantEventItem[] = (eventsRes?.results || []).map((ev) => ({
    eventId: String(ev.event_id ?? ''),
    shopId: String(ev.shop_id ?? ''),
    featureKey: String(ev.feature_key ?? ''),
    action: String(ev.action ?? ''),
    grantType: String(ev.grant_type ?? ''),
    expiresAtMs: ev.expires_at_ms !== null && ev.expires_at_ms !== undefined ? Number(ev.expires_at_ms) : null,
    ...(quotaReady
      ? {
          usageLimit: ev.usage_limit !== null && ev.usage_limit !== undefined ? Number(ev.usage_limit) : null,
          usagePeriod: (String(ev.usage_period || 'NONE') as FeatureUsagePeriod),
        }
      : {}),
    actorSubject: String(ev.actor_subject ?? ''),
    reason: ev.reason || '',
    createdAtMs: Number(ev.created_at_ms || 0),
  }));

  return { status: 'ok', grants, events };
}

/**
 * Read-only shop entitlement check for Owner Worker (`GET /api/owner/settings/invoice-design`
 * and `POST /api/owner/invoice-profile`). Fails closed (`premiumInvoiceUnlocked: false`)
 * whenever `platform_shop_feature_grants` exists and no active grant is present.
 */
export async function readShopEntitlementsFromControlDb(
  controlDb: D1DatabaseLike | null | undefined,
  shopId: unknown,
  { nowMs = Date.now() }: { readonly nowMs?: number } = {},
): Promise<ShopEntitlementsReadResult> {
  if (typeof controlDb?.prepare !== 'function' || typeof shopId !== 'string' || !UUID_RE.test(shopId)) {
    return { tableReady: false, premiumInvoiceUnlocked: false, grantType: null, expiresAtMs: null };
  }
  const ready = await hasGrantTable(controlDb);
  if (!ready) {
    return { tableReady: false, premiumInvoiceUnlocked: false, grantType: null, expiresAtMs: null };
  }
  try {
    const row = await controlDb.prepare(`
      SELECT enabled, grant_type, expires_at_ms
      FROM platform_shop_feature_grants
      WHERE shop_id = ? AND feature_key = ?
      LIMIT 1
    `).bind(shopId, PREMIUM_INVOICE_FEATURE).first<SingleGrantRow>();
    if (!row || Number(row.enabled) !== 1) {
      return { tableReady: true, premiumInvoiceUnlocked: false, grantType: null, expiresAtMs: null };
    }
    const exp = row.expires_at_ms !== null && row.expires_at_ms !== undefined ? Number(row.expires_at_ms) : null;
    if (exp !== null && exp <= nowMs) {
      return { tableReady: true, premiumInvoiceUnlocked: false, grantType: row.grant_type || null, expiresAtMs: exp };
    }
    return {
      tableReady: true,
      premiumInvoiceUnlocked: true,
      grantType: row.grant_type || 'GRANT',
      expiresAtMs: exp,
    };
  } catch {
    return { tableReady: true, premiumInvoiceUnlocked: false, grantType: null, expiresAtMs: null };
  }
}

interface ShopPlanEntitlementRow {
  readonly billing_state?: string | null;
  readonly legacy_full_access?: number | string | null;
  readonly plan_code?: string | null;
  readonly sub_status?: string | null;
  readonly ends_at_ms?: number | string | null;
  readonly grace_ends_at_ms?: number | string | null;
  readonly features_json?: string | null;
}

const ACTIVE_SUB_STATUSES: ReadonlySet<string> = new Set(['ACTIVE', 'TRIAL', 'GRACE']);

async function hasSaasBillingTables(controlDb: D1DatabaseLike | null | undefined): Promise<boolean> {
  if (typeof controlDb?.prepare !== 'function') return false;
  try {
    const row = await controlDb.prepare(
      "SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table' AND name IN ('saas_shop_billing_state', 'saas_subscriptions', 'saas_plans')",
    ).first<CountRow>();
    return Number(row?.n ?? 0) === 3;
  } catch {
    return false;
  }
}

/**
 * Premium Plan / Feature Grant evaluator for Owner Worker routes (e.g. Party Profile
 * Photos `parties.profile_photo`, Multi-Role Balance on Receipts `receipts.multi_role_balance`).
 *
 * Unlocks when ANY of the following holds:
 * 1. An active, unexpired Control D1 `platform_shop_feature_grants` row exists for
 *    `featureKey` or `invoices.premium`.
 * 2. The shop has `legacy_full_access = 1` in `saas_shop_billing_state`.
 * 3. The shop's active/trial/grace `saas_subscriptions` plan (`PRO`, `PLUS`, or custom
 *    Premium plan) includes `featureKey` or `invoices.premium` in `saas_plans.features_json`.
 *
 * Fails closed (`unlocked: false`) whenever entitlement tables exist and none of the above holds.
 */
export async function readShopFeatureEntitlementFromControlDb(
  controlDb: D1DatabaseLike | null | undefined,
  shopId: unknown,
  featureKey: string,
  { nowMs = Date.now() }: { readonly nowMs?: number } = {},
): Promise<ShopFeatureEntitlementResult> {
  if (
    typeof controlDb?.prepare !== 'function' ||
    typeof shopId !== 'string' ||
    !UUID_RE.test(shopId) ||
    !isValidFeatureKey(featureKey)
  ) {
    return { tableReady: false, unlocked: false, source: null, planCode: null, grantType: null, expiresAtMs: null };
  }

  const [grantTableReady, billingTablesReady] = await Promise.all([
    hasGrantTable(controlDb),
    hasSaasBillingTables(controlDb),
  ]);
  if (!grantTableReady && !billingTablesReady) {
    return { tableReady: false, unlocked: false, source: null, planCode: null, grantType: null, expiresAtMs: null };
  }

  try {
    // 1. Explicit per-shop feature grant (exact featureKey or invoices.premium)
    if (grantTableReady) {
      const grantRows = await controlDb.prepare(`
        SELECT feature_key, enabled, grant_type, expires_at_ms
        FROM platform_shop_feature_grants
        WHERE shop_id = ? AND feature_key IN (?, ?)
      `).bind(shopId, featureKey, PREMIUM_INVOICE_FEATURE).all<{
        readonly feature_key?: string;
        readonly enabled?: number | string;
        readonly grant_type?: string | null;
        readonly expires_at_ms?: number | string | null;
      }>();
      const rows = grantRows?.results ?? [];
      for (const row of rows) {
        if (Number(row.enabled) !== 1) continue;
        const exp =
          row.expires_at_ms !== null && row.expires_at_ms !== undefined
            ? Number(row.expires_at_ms)
            : null;
        if (exp !== null && exp <= nowMs) continue;
        return {
          tableReady: true,
          unlocked: true,
          source: 'grant',
          planCode: null,
          grantType: row.grant_type || 'GRANT',
          expiresAtMs: exp,
        };
      }
    }

    // 2. Active SaaS Premium Plan (PRO / PLUS / custom plan granting featureKey or invoices.premium)
    if (billingTablesReady) {
      const planRow = await controlDb.prepare(`
        SELECT b.billing_state, b.legacy_full_access, s.plan_code, s.status AS sub_status,
               s.ends_at_ms, s.grace_ends_at_ms, p.features_json
        FROM saas_shop_billing_state b
        JOIN saas_subscriptions s ON s.owner_account_id = b.owner_account_id
        JOIN saas_plans p ON p.code = s.plan_code
        WHERE b.shop_id = ?
        LIMIT 1
      `).bind(shopId).first<ShopPlanEntitlementRow>();

      if (planRow) {
        if (Number(planRow.legacy_full_access) === 1) {
          return {
            tableReady: true,
            unlocked: true,
            source: 'legacy',
            planCode: planRow.plan_code || null,
            grantType: 'PLAN',
            expiresAtMs: null,
          };
        }
        const billingActive = String(planRow.billing_state || 'ACTIVE').toUpperCase() === 'ACTIVE';
        const subStatus = String(planRow.sub_status || '').toUpperCase();
        const endsAt =
          planRow.ends_at_ms !== null && planRow.ends_at_ms !== undefined
            ? Number(planRow.ends_at_ms)
            : null;
        const graceEndsAt =
          planRow.grace_ends_at_ms !== null && planRow.grace_ends_at_ms !== undefined
            ? Number(planRow.grace_ends_at_ms)
            : null;
        const notExpired =
          subStatus === 'GRACE'
            ? graceEndsAt === null || graceEndsAt > nowMs
            : endsAt === null || endsAt > nowMs;

        if (billingActive && ACTIVE_SUB_STATUSES.has(subStatus) && notExpired) {
          let features: string[] = [];
          try {
            const parsed: unknown = JSON.parse(planRow.features_json || '[]');
            if (Array.isArray(parsed)) {
              features = parsed.filter((f): f is string => typeof f === 'string');
            }
          } catch {
            features = [];
          }
          if (features.includes(featureKey) || features.includes(PREMIUM_INVOICE_FEATURE)) {
            return {
              tableReady: true,
              unlocked: true,
              source: 'plan',
              planCode: planRow.plan_code || null,
              grantType: 'PLAN',
              expiresAtMs: endsAt,
            };
          }
        }
        return {
          tableReady: true,
          unlocked: false,
          source: null,
          planCode: planRow.plan_code || null,
          grantType: null,
          expiresAtMs: endsAt,
        };
      }
    }

    return { tableReady: true, unlocked: false, source: null, planCode: null, grantType: null, expiresAtMs: null };
  } catch {
    return { tableReady: true, unlocked: false, source: null, planCode: null, grantType: null, expiresAtMs: null };
  }
}
