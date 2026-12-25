/**
 * M14-W2: Owner Tenant Portal Control D1 Adapter, Feature/Report Gates,
 * Idempotent Receipt-Print Usage Quotas, Staff Seat Caps & Synchronous SMS Credits.
 *
 * Security & D1 invariants:
 * - Every D1 variable is named `db` and every D1 terminal is directly awaited (M03 Run 2).
 * - Strict owner-account isolation derived from authenticated `shopId` -> `saas_shop_billing_state`.
 * - Never trusts client prices or client `nowMs` (callers in HTTP routes pass server `Date.now()`).
 * - Never exposes `SUPER_ADMIN_TOTP_OVERRIDE` (`owner_visible = 0`) sessions or admin subjects.
 * - Gracefully no-ops on pre-0019 Control D1 schemas (zero regression on legacy tests).
 */
import type { D1DatabaseLike, D1QueryResultLike } from '../types/worker-env.js';
import { submitSaasPaymentProof } from './m14-saas-commerce.ts';
import {
  DAY_MS,
  DHAKA_OFFSET_MS,
  FEATURE_KEY_RE,
  OPERATION_ID_RE,
  PAYMENT_METHODS,
  SUPPORT_REQUEST_TTL_MS,
  applyOfferDiscount,
  cleanText,
  computeDhakaYearMonth,
  generateDocumentNumber,
  isUniqueConstraintError,
  isUuid,
  normalizeTrxId,
  parseIntInRange,
  parseSafeLimit,
  parseTimestampMs,
  safeJsonParse,
} from './m14-saas-validation.ts';

const OWNER_PORTAL_INVOICE_KINDS: ReadonlySet<string> = new Set([
  'PLAN_RENEWAL',
  'PLAN_UPGRADE',
  'ADDON',
  'SMS_PACK',
  'FEATURE_UNLOCK',
]);

const PLAN_INVOICE_KINDS: ReadonlySet<string> = new Set(['PLAN_RENEWAL', 'PLAN_UPGRADE']);
const ADDON_INVOICE_KINDS: ReadonlySet<string> = new Set(['ADDON', 'SMS_PACK', 'FEATURE_UNLOCK']);

interface CountRow {
  readonly n?: number | string;
}

interface ShopBillingContextRow {
  readonly shop_id: string;
  readonly owner_account_id: string;
  readonly billing_state: string;
  readonly legacy_full_access: number;
  readonly frozen_reason: string;
  readonly plan_code: string;
  readonly sub_status: string;
  readonly starts_at_ms: number;
  readonly ends_at_ms: number | null;
  readonly grace_ends_at_ms: number | null;
  readonly expiry_note: string;
  readonly plan_name: string;
  readonly plan_price_minor: number;
  readonly max_shops: number;
  readonly max_users: number;
  readonly features_json: string;
  readonly primary_email: string;
  readonly google_subject: string | null;
  readonly owner_display_name: string;
  readonly shop_display_name: string | null;
}

interface FeatureGrantRow {
  readonly feature_key: string;
  readonly enabled: number;
  readonly grant_type: string;
  readonly expires_at_ms: number | null;
  readonly reason: string;
  readonly updated_at_ms: number;
}

interface FeatureQuotaRow {
  readonly feature_key: string;
  readonly usage_limit: number | null;
  readonly usage_used: number;
  readonly usage_period: string;
  readonly usage_period_key: string;
  readonly updated_at_ms: number;
}

interface UsageReceiptRow {
  readonly id: string;
  readonly period_key: string;
  readonly created_at_ms: number;
}

interface PlanRow {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly description?: string | null;
  readonly price_minor: number;
  readonly max_shops: number;
  readonly max_users: number;
  readonly features_json: string;
  readonly status: string;
}

interface AddonRow {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly description?: string | null;
  readonly kind: string;
  readonly price_minor: number;
  readonly payload_json: string;
  readonly status: string;
}

interface OfferRow {
  readonly id: string;
  readonly code: string;
  readonly discount_type: string;
  readonly discount_value: number;
  readonly valid_from_ms: number | null;
  readonly valid_to_ms: number | null;
  readonly max_redemptions: number | null;
  readonly redemptions_count: number;
  readonly status: string;
}

interface InvoiceRow {
  readonly id: string;
  readonly invoice_number: string;
  readonly operation_id: string | null;
  readonly owner_account_id: string;
  readonly shop_id: string | null;
  readonly kind: string;
  readonly plan_code: string | null;
  readonly addon_code: string | null;
  readonly offer_code: string | null;
  readonly months: number;
  readonly description: string;
  readonly amount_minor: number;
  readonly currency: string;
  readonly status: string;
  readonly due_date_ms: number | null;
  readonly paid_at_ms: number | null;
  readonly created_at_ms: number;
  readonly updated_at_ms: number;
}

interface PaymentRow {
  readonly id: string;
  readonly payment_number: string;
  readonly operation_id: string | null;
  readonly invoice_id: string;
  readonly owner_account_id: string;
  readonly shop_id: string | null;
  readonly method: string;
  readonly sender_number: string;
  readonly trx_id: string;
  readonly amount_minor: number;
  readonly reference_note: string;
  readonly status: string;
  readonly verified_at_ms: number | null;
  readonly rejection_reason: string;
  readonly created_at_ms: number;
}

interface SettingRow {
  readonly key: string;
  readonly value_json: string;
}

interface OwnerShopRow {
  readonly shop_id: string;
  readonly display_name: string | null;
  readonly billing_state: string;
  readonly legacy_full_access: number;
  readonly frozen_reason: string;
  readonly access_enabled: number | null;
}

interface SupportRequestRow {
  readonly request_id: string;
  readonly shop_id: string;
  readonly display_name?: string | null;
  readonly owner_account_id: string | null;
  readonly reason: string;
  readonly status: string;
  readonly requested_at_ms: number;
  readonly request_expires_at_ms: number;
  readonly decided_at_ms: number | null;
  readonly approved_until_ms: number | null;
  readonly revoked_at_ms: number | null;
}

interface ActiveSupportSessionRow {
  readonly session_id: string;
  readonly shop_id: string;
  readonly request_id: string | null;
  readonly reason: string;
  readonly started_at_ms: number;
  readonly expires_at_ms: number;
  readonly max_expires_at_ms: number;
  readonly extensions_count: number;
}

interface SmsLedgerRow {
  readonly id: string;
  readonly owner_account_id: string;
  readonly delta_credits: number;
  readonly balance_after: number;
}

export interface ShopBillingContext {
  readonly tableReady: boolean;
  readonly found: boolean;
  readonly shopId?: string;
  readonly ownerAccountId?: string;
  readonly primaryEmail?: string;
  readonly googleSubject?: string | null;
  readonly shopDisplayName?: string;
  readonly billingState?: 'ACTIVE' | 'PLAN_FROZEN';
  readonly legacyFullAccess?: boolean;
  readonly frozenReason?: string;
  readonly planCode?: string;
  readonly planName?: string;
  readonly planPriceMinor?: number;
  readonly maxShops?: number;
  readonly maxUsers?: number;
  readonly planFeatures?: readonly string[];
  readonly status?: string;
  readonly effectiveStatus?: string;
  readonly startsAtMs?: number;
  readonly endsAtMs?: number | null;
  readonly graceEndsAtMs?: number | null;
  readonly expiryNote?: string;
  readonly isPlanFrozen?: boolean;
  readonly isSubscriptionLocked?: boolean;
}

export interface EffectiveShopFeatureAccess {
  readonly tableReady: boolean;
  readonly found: boolean;
  readonly allowed: boolean;
  readonly source: 'pre-0019' | 'untracked' | 'grant' | 'grant-deny' | 'legacy' | 'plan' | 'locked';
  readonly featureKey: string;
}

export function computeDhakaIsoDate(nowMs: number): string {
  const shifted = new Date(nowMs + DHAKA_OFFSET_MS);
  const y = shifted.getUTCFullYear();
  const m = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const d = String(shifted.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function computeQuotaPeriodKey(usagePeriod: string, nowMs: number): string {
  if (usagePeriod === 'MONTHLY') return computeDhakaYearMonth(nowMs);
  if (usagePeriod === 'DAILY') return computeDhakaIsoDate(nowMs);
  return '';
}

export function computeEffectiveSubscriptionStatus(
  sub: {
    readonly status: string;
    readonly endsAtMs: number | null;
    readonly graceEndsAtMs: number | null;
  },
  nowMs: number,
): string {
  const st = String(sub.status || '').toUpperCase();
  if (st === 'EXPIRED' || st === 'SUSPENDED' || st === 'CANCELLED') {
    return st;
  }
  if (sub.endsAtMs !== null && Number.isSafeInteger(sub.endsAtMs)) {
    const graceDeadline =
      sub.graceEndsAtMs !== null && Number.isSafeInteger(sub.graceEndsAtMs)
        ? sub.graceEndsAtMs
        : sub.endsAtMs;
    if (graceDeadline < nowMs) return 'EXPIRED';
    if (sub.endsAtMs < nowMs) return 'GRACE';
  }
  return st;
}

export function isSubscriptionBillingLocked(
  sub: {
    readonly status: string;
    readonly endsAtMs: number | null;
    readonly graceEndsAtMs: number | null;
  },
  nowMs: number,
): boolean {
  const effective = computeEffectiveSubscriptionStatus(sub, nowMs);
  return effective === 'EXPIRED' || effective === 'SUSPENDED' || effective === 'CANCELLED';
}

export async function hasSaasCoreTables(db: D1DatabaseLike | null | undefined): Promise<boolean> {
  if (typeof db?.prepare !== 'function') return false;
  try {
    const row = await db
      .prepare(
        "SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table' AND name IN ('saas_subscriptions', 'saas_shop_billing_state')",
      )
      .first<CountRow>();
    return Number(row?.n ?? 0) === 2;
  } catch {
    return false;
  }
}

export async function resolveShopBillingContext(
  db: D1DatabaseLike | null | undefined,
  shopId: unknown,
  nowMs = Date.now(),
): Promise<ShopBillingContext> {
  if (!isUuid(shopId) || !(await hasSaasCoreTables(db))) {
    return { tableReady: false, found: false };
  }
  const ts = parseTimestampMs(nowMs) ?? Date.now();
  const row = await db!
    .prepare(`
      SELECT
        bs.shop_id, bs.owner_account_id, bs.billing_state, bs.legacy_full_access, bs.frozen_reason,
        sub.plan_code, sub.status AS sub_status, sub.starts_at_ms, sub.ends_at_ms, sub.grace_ends_at_ms, sub.expiry_note,
        p.name AS plan_name, p.price_minor AS plan_price_minor, p.max_shops, p.max_users, p.features_json,
        oa.primary_email, oa.google_subject, oa.display_name AS owner_display_name,
        r.display_name AS shop_display_name
      FROM saas_shop_billing_state bs
      JOIN saas_owner_accounts oa ON oa.owner_account_id = bs.owner_account_id
      JOIN saas_subscriptions sub ON sub.owner_account_id = bs.owner_account_id
      JOIN saas_plans p ON p.code = sub.plan_code
      LEFT JOIN platform_shop_reservations r ON r.shop_id = bs.shop_id
      WHERE bs.shop_id = ?
      LIMIT 1
    `)
    .bind(shopId)
    .first<ShopBillingContextRow>();

  if (!row) {
    return { tableReady: true, found: false };
  }

  const endsAtMs = row.ends_at_ms != null ? Number(row.ends_at_ms) : null;
  const graceEndsAtMs = row.grace_ends_at_ms != null ? Number(row.grace_ends_at_ms) : null;
  const effectiveStatus = computeEffectiveSubscriptionStatus(
    { status: row.sub_status, endsAtMs, graceEndsAtMs },
    ts,
  );
  const locked = isSubscriptionBillingLocked(
    { status: row.sub_status, endsAtMs, graceEndsAtMs },
    ts,
  );
  const billingState: 'ACTIVE' | 'PLAN_FROZEN' =
    row.billing_state === 'PLAN_FROZEN' ? 'PLAN_FROZEN' : 'ACTIVE';
  const planFeatures = safeJsonParse<string[]>(row.features_json, []).filter(
    (f): f is string => typeof f === 'string',
  );

  return {
    tableReady: true,
    found: true,
    shopId: row.shop_id,
    ownerAccountId: row.owner_account_id,
    primaryEmail: row.primary_email,
    googleSubject: row.google_subject,
    shopDisplayName: row.shop_display_name || '',
    billingState,
    legacyFullAccess: Number(row.legacy_full_access) === 1,
    frozenReason: row.frozen_reason || '',
    planCode: row.plan_code,
    planName: row.plan_name,
    planPriceMinor: Number(row.plan_price_minor),
    maxShops: Number(row.max_shops),
    maxUsers: Number(row.max_users),
    planFeatures,
    status: row.sub_status,
    effectiveStatus,
    startsAtMs: Number(row.starts_at_ms),
    endsAtMs,
    graceEndsAtMs,
    expiryNote: row.expiry_note || '',
    isPlanFrozen: billingState === 'PLAN_FROZEN',
    isSubscriptionLocked: locked,
  };
}

/**
 * Evaluates effective shop feature access with strict override precedence:
 * 1. Active explicit grant override `enabled = 0` ALWAYS denies (even over plan/legacy).
 * 2. Active explicit grant override `enabled = 1` ALWAYS allows.
 * 3. `legacy_full_access = 1` allows.
 * 4. Plan `features_json` includes `featureKey` allows.
 * 5. Otherwise denied (`FEATURE_LOCKED`).
 */
export async function resolveEffectiveShopFeatureAccess(
  db: D1DatabaseLike | null | undefined,
  shopId: unknown,
  featureKey: string,
  nowMs = Date.now(),
): Promise<EffectiveShopFeatureAccess> {
  const cleanKey = typeof featureKey === 'string' ? featureKey.trim().toLowerCase() : '';
  const ts = parseTimestampMs(nowMs) ?? Date.now();
  const billing = await resolveShopBillingContext(db, shopId, ts);
  if (!billing.tableReady) {
    return { tableReady: false, found: false, allowed: true, source: 'pre-0019', featureKey: cleanKey };
  }
  if (!billing.found) {
    return { tableReady: true, found: false, allowed: true, source: 'untracked', featureKey: cleanKey };
  }
  if (!FEATURE_KEY_RE.test(cleanKey)) {
    return { tableReady: true, found: true, allowed: false, source: 'locked', featureKey: cleanKey };
  }

  const grant = await db!
    .prepare(`
      SELECT feature_key, enabled, grant_type, expires_at_ms, reason, updated_at_ms
      FROM platform_shop_feature_grants
      WHERE shop_id = ? AND feature_key = ?
      LIMIT 1
    `)
    .bind(shopId, cleanKey)
    .first<FeatureGrantRow>();

  if (grant) {
    const active = grant.expires_at_ms == null || Number(grant.expires_at_ms) > ts;
    if (active) {
      if (Number(grant.enabled) === 0) {
        return { tableReady: true, found: true, allowed: false, source: 'grant-deny', featureKey: cleanKey };
      }
      if (Number(grant.enabled) === 1) {
        return { tableReady: true, found: true, allowed: true, source: 'grant', featureKey: cleanKey };
      }
    }
  }

  if (billing.legacyFullAccess) {
    return { tableReady: true, found: true, allowed: true, source: 'legacy', featureKey: cleanKey };
  }

  if (billing.planFeatures?.includes(cleanKey)) {
    return { tableReady: true, found: true, allowed: true, source: 'plan', featureKey: cleanKey };
  }

  return { tableReady: true, found: true, allowed: false, source: 'locked', featureKey: cleanKey };
}

function mapOwnerInvoice(row: InvoiceRow): Record<string, unknown> {
  return {
    id: row.id,
    invoiceNumber: row.invoice_number,
    operationId: row.operation_id,
    ownerAccountId: row.owner_account_id,
    shopId: row.shop_id,
    kind: row.kind,
    planCode: row.plan_code,
    addonCode: row.addon_code,
    offerCode: row.offer_code,
    months: Number(row.months),
    description: row.description,
    amountMinor: Number(row.amount_minor),
    currency: row.currency,
    status: row.status,
    dueDateMs: row.due_date_ms != null ? Number(row.due_date_ms) : null,
    paidAtMs: row.paid_at_ms != null ? Number(row.paid_at_ms) : null,
    createdAtMs: Number(row.created_at_ms),
    updatedAtMs: Number(row.updated_at_ms),
  };
}

function mapOwnerPayment(row: PaymentRow): Record<string, unknown> {
  return {
    id: row.id,
    paymentNumber: row.payment_number,
    operationId: row.operation_id,
    invoiceId: row.invoice_id,
    ownerAccountId: row.owner_account_id,
    shopId: row.shop_id,
    method: row.method,
    senderNumber: row.sender_number,
    trxId: row.trx_id,
    amountMinor: Number(row.amount_minor),
    referenceNote: row.reference_note,
    status: row.status,
    verifiedAtMs: row.verified_at_ms != null ? Number(row.verified_at_ms) : null,
    rejectionReason: row.rejection_reason,
    createdAtMs: Number(row.created_at_ms),
  };
}

function mapOwnerSupportRequest(row: SupportRequestRow, nowMs: number): Record<string, unknown> {
  let effectiveStatus = row.status;
  if (row.status === 'PENDING' && Number(row.request_expires_at_ms) <= nowMs) {
    effectiveStatus = 'EXPIRED';
  } else if (
    row.status === 'APPROVED' &&
    row.approved_until_ms != null &&
    Number(row.approved_until_ms) <= nowMs
  ) {
    effectiveStatus = 'EXPIRED';
  }
  return {
    requestId: row.request_id,
    shopId: row.shop_id,
    businessName: row.display_name || '',
    reason: row.reason,
    status: row.status,
    effectiveStatus,
    requestedAtMs: Number(row.requested_at_ms),
    requestExpiresAtMs: Number(row.request_expires_at_ms),
    decidedAtMs: row.decided_at_ms != null ? Number(row.decided_at_ms) : null,
    approvedUntilMs: row.approved_until_ms != null ? Number(row.approved_until_ms) : null,
    revokedAtMs: row.revoked_at_ms != null ? Number(row.revoked_at_ms) : null,
    actor: 'Platform Super Admin',
  };
}

/** 1. GET /api/owner/portal/subscription */
async function hasCatalogDescriptionsTable(db: D1DatabaseLike): Promise<boolean> {
  try {
    const row = await db
      .prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = 'saas_catalog_descriptions' LIMIT 1")
      .first<{ readonly ok?: number }>();
    return Boolean(row?.ok);
  } catch {
    return false;
  }
}

export async function getOwnerPortalSubscription(
  db: D1DatabaseLike | null | undefined,
  { shopId, nowMs = Date.now() }: { readonly shopId?: unknown; readonly nowMs?: number } = {},
): Promise<Record<string, unknown>> {
  const ts = parseTimestampMs(nowMs) ?? Date.now();
  const billing = await resolveShopBillingContext(db, shopId, ts);
  if (!billing.tableReady) return { status: 'unavailable' };
  if (!billing.found || !billing.ownerAccountId || !billing.shopId) {
    return { status: 'not-found', message: 'Shop subscription record not found.' };
  }

  const ownerAccountId = billing.ownerAccountId;
  const currentShopId = billing.shopId;
  const dhakaYearMonth = computeDhakaYearMonth(ts);
  const hasDesc = await hasCatalogDescriptionsTable(db!);

  const [
    grantsRes,
    quotasRes,
    smsRow,
    invoicesRes,
    paymentsRes,
    plansRes,
    addonsRes,
    settingsRes,
    shopsRes,
    swapRow,
  ] = await Promise.all([
    db!
      .prepare(`
        SELECT feature_key, enabled, grant_type, expires_at_ms, reason, updated_at_ms
        FROM platform_shop_feature_grants
        WHERE shop_id = ?
        ORDER BY feature_key ASC
      `)
      .bind(currentShopId)
      .all<FeatureGrantRow>(),
    db!
      .prepare(`
        SELECT feature_key, usage_limit, usage_used, usage_period, usage_period_key, updated_at_ms
        FROM saas_shop_feature_quotas
        WHERE shop_id = ?
        ORDER BY feature_key ASC
      `)
      .bind(currentShopId)
      .all<FeatureQuotaRow>(),
    db!
      .prepare('SELECT COALESCE(SUM(delta_credits), 0) AS balance FROM saas_sms_ledger WHERE owner_account_id = ?')
      .bind(ownerAccountId)
      .first<{ readonly balance?: number | string }>(),
    db!
      .prepare(`
        SELECT * FROM saas_invoices
        WHERE owner_account_id = ?
        ORDER BY created_at_ms DESC
        LIMIT 30
      `)
      .bind(ownerAccountId)
      .all<InvoiceRow>(),
    db!
      .prepare(`
        SELECT * FROM saas_payments
        WHERE owner_account_id = ?
        ORDER BY created_at_ms DESC
        LIMIT 30
      `)
      .bind(ownerAccountId)
      .all<PaymentRow>(),
    hasDesc
      ? db!
          .prepare(`
            SELECT p.*, COALESCE(d.description, '') AS description
            FROM saas_plans p
            LEFT JOIN saas_catalog_descriptions d ON d.entity = 'plan' AND d.code = p.code
            WHERE p.status = 'ACTIVE'
            ORDER BY p.price_minor ASC, p.code ASC
          `)
          .all<PlanRow>()
      : db!
          .prepare("SELECT * FROM saas_plans WHERE status = 'ACTIVE' ORDER BY price_minor ASC, code ASC")
          .all<PlanRow>(),
    hasDesc
      ? db!
          .prepare(`
            SELECT a.*, COALESCE(d.description, '') AS description
            FROM saas_addons a
            LEFT JOIN saas_catalog_descriptions d ON d.entity = 'addon' AND d.code = a.code
            WHERE a.status = 'ACTIVE'
            ORDER BY a.price_minor ASC, a.code ASC
          `)
          .all<AddonRow>()
      : db!
          .prepare("SELECT * FROM saas_addons WHERE status = 'ACTIVE' ORDER BY price_minor ASC, code ASC")
          .all<AddonRow>(),
    db!
      .prepare('SELECT key, value_json FROM saas_platform_settings')
      .all<SettingRow>(),
    db!
      .prepare(`
        SELECT bs.shop_id, r.display_name, bs.billing_state, bs.legacy_full_access, bs.frozen_reason,
               a.enabled AS access_enabled
        FROM saas_shop_billing_state bs
        LEFT JOIN platform_shop_reservations r ON r.shop_id = bs.shop_id
        LEFT JOIN platform_shop_owner_access a ON a.shop_id = bs.shop_id
        WHERE bs.owner_account_id = ?
        ORDER BY bs.billing_state ASC, r.created_at_ms ASC
      `)
      .bind(ownerAccountId)
      .all<OwnerShopRow>(),
    db!
      .prepare(`
        SELECT swap_id FROM saas_shop_freeze_swaps
        WHERE owner_account_id = ? AND dhaka_year_month = ?
        LIMIT 1
      `)
      .bind(ownerAccountId, dhakaYearMonth)
      .first<{ readonly swap_id?: string }>(),
  ]);

  const grantByKey = new Map<string, FeatureGrantRow>();
  for (const g of grantsRes?.results || []) {
    grantByKey.set(g.feature_key, g);
  }
  const quotaByKey = new Map<string, FeatureQuotaRow>();
  for (const q of quotasRes?.results || []) {
    quotaByKey.set(q.feature_key, q);
  }

  const allFeatureKeys = new Set<string>([
    ...(billing.planFeatures || []),
    ...grantByKey.keys(),
    ...quotaByKey.keys(),
  ]);
  const effectiveFeatures: Record<string, Record<string, unknown>> = {};
  for (const key of Array.from(allFeatureKeys).sort()) {
    const g = grantByKey.get(key);
    const q = quotaByKey.get(key);
    const activeGrant = g && (g.expires_at_ms == null || Number(g.expires_at_ms) > ts) ? g : null;
    let enabled = false;
    let source = 'locked';
    if (activeGrant) {
      enabled = Number(activeGrant.enabled) === 1;
      source = enabled ? 'grant' : 'grant-deny';
    } else if (billing.legacyFullAccess) {
      enabled = true;
      source = 'legacy';
    } else if (billing.planFeatures?.includes(key)) {
      enabled = true;
      source = 'plan';
    }

    const usageLimit = q?.usage_limit != null ? Number(q.usage_limit) : null;
    const usagePeriod = q?.usage_period || 'NONE';
    const currentPeriodKey = computeQuotaPeriodKey(usagePeriod, ts);
    const rawUsed = q ? Number(q.usage_used) : 0;
    const effectiveUsed =
      (usagePeriod === 'MONTHLY' || usagePeriod === 'DAILY') && q?.usage_period_key !== currentPeriodKey
        ? 0
        : rawUsed;

    effectiveFeatures[key] = {
      enabled,
      source,
      grantType: activeGrant?.grant_type ?? null,
      expiresAtMs: activeGrant?.expires_at_ms != null ? Number(activeGrant.expires_at_ms) : null,
      usageLimit,
      usageUsed: effectiveUsed,
      usagePeriod,
      usagePeriodKey: currentPeriodKey,
      remaining: usageLimit !== null ? Math.max(0, usageLimit - effectiveUsed) : null,
    };
  }

  const settingsMap: Record<string, unknown> = {};
  for (const row of settingsRes?.results || []) {
    settingsMap[row.key] = safeJsonParse<unknown>(row.value_json, null);
  }

  const shops = (shopsRes?.results || []).map((s) => ({
    shopId: s.shop_id,
    displayName: s.display_name || '',
    billingState: s.billing_state,
    legacyFullAccess: Number(s.legacy_full_access) === 1,
    frozenReason: s.frozen_reason || '',
    accessEnabled: s.access_enabled === null ? true : Number(s.access_enabled) === 1,
    isCurrent: s.shop_id === currentShopId,
  }));
  const activeShopCount = shops.filter((s) => s.billingState === 'ACTIVE').length;

  return {
    status: 'ok',
    data: {
      ownerAccountId,
      subscription: {
        planCode: billing.planCode,
        planName: billing.planName,
        status: billing.status,
        effectiveStatus: billing.effectiveStatus,
        isLocked: billing.isSubscriptionLocked,
        startsAtMs: billing.startsAtMs,
        endsAtMs: billing.endsAtMs,
        graceEndsAtMs: billing.graceEndsAtMs,
        maxShops: billing.maxShops,
        maxUsers: billing.maxUsers,
        planFeatures: billing.planFeatures,
      },
      shop: {
        shopId: currentShopId,
        displayName: billing.shopDisplayName,
        billingState: billing.billingState,
        legacyFullAccess: billing.legacyFullAccess,
        frozenReason: billing.frozenReason,
      },
      effectiveFeatures,
      smsBalance: Number(smsRow?.balance ?? 0),
      invoices: (invoicesRes?.results || []).map(mapOwnerInvoice),
      payments: (paymentsRes?.results || []).map(mapOwnerPayment),
      catalog: {
        plans: (plansRes?.results || []).map((p) => ({
          id: p.id,
          code: p.code,
          name: p.name,
          description: typeof p.description === 'string' ? p.description : '',
          priceMinor: Number(p.price_minor),
          maxShops: Number(p.max_shops),
          maxUsers: Number(p.max_users),
          features: safeJsonParse<string[]>(p.features_json, []),
        })),
        addons: (addonsRes?.results || []).map((a) => ({
          id: a.id,
          code: a.code,
          name: a.name,
          description: typeof a.description === 'string' ? a.description : '',
          kind: a.kind,
          priceMinor: Number(a.price_minor),
          payload: safeJsonParse<Record<string, unknown>>(a.payload_json, {}),
        })),
      },
      settings: {
        payment_channels: settingsMap.payment_channels ?? {},
        support_contact: settingsMap.support_contact ?? {},
      },
      shopsSummary: {
        activeShopCount,
        totalShopCount: shops.length,
        maxShops: billing.maxShops,
        monthlySwapUsed: Boolean(swapRow?.swap_id),
        dhakaYearMonth,
        shops,
      },
    },
  };
}

/** 2. POST /api/owner/portal/invoices (strict server-side catalog pricing + offer validation) */
export async function createOwnerPortalInvoice(
  db: D1DatabaseLike | null | undefined,
  {
    shopId,
    actorId,
    kind,
    planCode = null,
    addonCode = null,
    offerCode = null,
    months = 1,
    targetShopId = null,
    operationId = null,
    nowMs = Date.now(),
  }: Record<string, unknown> = {},
): Promise<Record<string, unknown>> {
  if (typeof db?.prepare !== 'function' || typeof db?.batch !== 'function') {
    return { status: 'unavailable' };
  }
  const ts = parseTimestampMs(nowMs) ?? Date.now();
  const billing = await resolveShopBillingContext(db, shopId, ts);
  if (!billing.tableReady) return { status: 'unavailable' };
  if (!billing.found || !billing.ownerAccountId || !billing.shopId) {
    return { status: 'not-found', message: 'Owner account not found.' };
  }
  const ownerAccountId = billing.ownerAccountId;

  const cleanOpId =
    operationId === null || operationId === undefined || operationId === ''
      ? null
      : typeof operationId === 'string' && OPERATION_ID_RE.test(operationId.trim())
        ? operationId.trim()
        : undefined;
  if (cleanOpId === undefined) {
    return { status: 'invalid', message: 'operationId must be 8–64 safe characters.' };
  }
  if (cleanOpId) {
    const existing = await db
      .prepare('SELECT * FROM saas_invoices WHERE operation_id = ? LIMIT 1')
      .bind(cleanOpId)
      .first<InvoiceRow>();
    if (existing) {
      if (existing.owner_account_id !== ownerAccountId) {
        return {
          status: 'conflict',
          code: 'DUPLICATE_OPERATION_ID',
          message: 'This operationId has already been used.',
        };
      }
      return { status: 'ok', idempotentReplay: true, invoice: mapOwnerInvoice(existing) };
    }
  }

  const normKind = typeof kind === 'string' ? kind.trim().toUpperCase() : '';
  if (!OWNER_PORTAL_INVOICE_KINDS.has(normKind)) {
    return { status: 'invalid', message: 'Unsupported invoice kind.' };
  }

  const parsedMonths = parseIntInRange(months ?? 1, 1, 36);
  if (parsedMonths === null) {
    return { status: 'invalid', message: 'months must be an integer between 1 and 36.' };
  }

  let resolvedTargetShopId = billing.shopId;
  if (targetShopId !== null && targetShopId !== undefined && targetShopId !== '') {
    if (!isUuid(targetShopId)) {
      return { status: 'invalid', message: 'shopId must be a valid UUID.' };
    }
    const ownShop = await db
      .prepare('SELECT shop_id FROM saas_shop_billing_state WHERE shop_id = ? AND owner_account_id = ? LIMIT 1')
      .bind(targetShopId, ownerAccountId)
      .first<{ readonly shop_id?: string }>();
    if (!ownShop?.shop_id) {
      return {
        status: 'forbidden',
        code: 'SHOP_OWNER_MISMATCH',
        message: 'Target shop does not belong to this owner account.',
      };
    }
    resolvedTargetShopId = ownShop.shop_id;
  }

  const normPlan =
    typeof planCode === 'string' && planCode.trim() ? planCode.trim().toUpperCase() : null;
  const normAddon =
    typeof addonCode === 'string' && addonCode.trim() ? addonCode.trim().toUpperCase() : null;
  const normOffer =
    typeof offerCode === 'string' && offerCode.trim() ? offerCode.trim().toUpperCase() : null;

  let baseAmountMinor: number | null = null;
  let description = '';
  let effectiveMonths = parsedMonths;

  if (PLAN_INVOICE_KINDS.has(normKind)) {
    if (!normPlan) {
      return { status: 'invalid', message: 'planCode is required for plan renewal or upgrade.' };
    }
    const plan = await db
      .prepare("SELECT * FROM saas_plans WHERE code = ? AND status = 'ACTIVE' LIMIT 1")
      .bind(normPlan)
      .first<PlanRow>();
    if (!plan) return { status: 'not-found', message: `Active plan ${normPlan} not found.` };
    baseAmountMinor = Number(plan.price_minor) * effectiveMonths;
    description = `${plan.name} plan (${effectiveMonths} month${effectiveMonths === 1 ? '' : 's'})`;
  } else if (ADDON_INVOICE_KINDS.has(normKind)) {
    if (!normAddon) {
      return { status: 'invalid', message: 'addonCode is required for addon or SMS pack invoices.' };
    }
    const addon = await db
      .prepare("SELECT * FROM saas_addons WHERE code = ? AND status = 'ACTIVE' LIMIT 1")
      .bind(normAddon)
      .first<AddonRow>();
    if (!addon) return { status: 'not-found', message: `Active addon ${normAddon} not found.` };
    effectiveMonths = 1;
    baseAmountMinor = Number(addon.price_minor);
    description = `${addon.name} (${addon.code})`;
  }

  if (baseAmountMinor === null) {
    return { status: 'invalid', message: 'Unable to compute invoice amount from catalog.' };
  }

  let finalAmountMinor = baseAmountMinor;
  if (normOffer) {
    const offer = await db
      .prepare('SELECT * FROM saas_offers WHERE code = ? LIMIT 1')
      .bind(normOffer)
      .first<OfferRow>();
    if (!offer || offer.status !== 'ACTIVE') {
      return { status: 'invalid', message: 'Offer code is inactive or not found.' };
    }
    if (
      (offer.valid_from_ms != null && ts < Number(offer.valid_from_ms)) ||
      (offer.valid_to_ms != null && ts > Number(offer.valid_to_ms))
    ) {
      return { status: 'invalid', message: 'Offer code is outside its validity window.' };
    }
    if (offer.max_redemptions != null && Number(offer.redemptions_count) >= Number(offer.max_redemptions)) {
      return { status: 'conflict', code: 'OFFER_LIMIT_REACHED', message: 'Offer code redemption limit reached.' };
    }
    finalAmountMinor = applyOfferDiscount(baseAmountMinor, {
      discountType: offer.discount_type,
      discountValue: Number(offer.discount_value),
    });
  }

  const invoiceId = crypto.randomUUID();
  const invoiceNumber = generateDocumentNumber('INV', ts);
  const dueDateMs = ts + 7 * DAY_MS;
  const auditId = crypto.randomUUID();
  const cleanActorId = cleanText(actorId, 1, 128) ?? ownerAccountId;

  let results: readonly D1QueryResultLike[];
  try {
    results = await db.batch<D1QueryResultLike>([
      db
        .prepare(`
          INSERT INTO saas_invoices(
            id, invoice_number, operation_id, owner_account_id, shop_id, kind,
            plan_code, addon_code, offer_code, months, description, amount_minor,
            currency, status, due_date_ms, paid_at_ms, meta_json, created_at_ms, updated_at_ms
          )
          SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'BDT', 'UNPAID', ?, NULL, '{}', ?, ?
          WHERE EXISTS(
            SELECT 1 FROM saas_shop_billing_state
            WHERE shop_id = ? AND owner_account_id = ?
          )
          RETURNING id
        `)
        .bind(
          invoiceId,
          invoiceNumber,
          cleanOpId,
          ownerAccountId,
          resolvedTargetShopId,
          normKind,
          PLAN_INVOICE_KINDS.has(normKind) ? normPlan : null,
          ADDON_INVOICE_KINDS.has(normKind) ? normAddon : null,
          normOffer,
          effectiveMonths,
          description,
          finalAmountMinor,
          dueDateMs,
          ts,
          ts,
          resolvedTargetShopId,
          ownerAccountId,
        ),
      db
        .prepare(`
          INSERT INTO saas_audit_log(
            id, actor_type, actor_id, owner_account_id, shop_id, action, target_type, target_id, details_json, created_at_ms
          )
          SELECT ?, 'OWNER', ?, ?, ?, 'OWNER_INVOICE_CREATED', 'INVOICE', ?, ?, ?
          WHERE EXISTS(SELECT 1 FROM saas_invoices WHERE id = ?)
        `)
        .bind(
          auditId,
          cleanActorId,
          ownerAccountId,
          resolvedTargetShopId,
          invoiceId,
          JSON.stringify({ invoiceNumber, kind: normKind, amountMinor: finalAmountMinor, offerCode: normOffer }),
          ts,
          invoiceId,
        ),
    ]);
  } catch (err: unknown) {
    if (isUniqueConstraintError(err) && cleanOpId) {
      const existing = await db
        .prepare('SELECT * FROM saas_invoices WHERE operation_id = ? LIMIT 1')
        .bind(cleanOpId)
        .first<InvoiceRow>();
      if (existing) {
        if (existing.owner_account_id !== ownerAccountId) {
          return {
            status: 'conflict',
            code: 'DUPLICATE_OPERATION_ID',
            message: 'This operationId has already been used.',
          };
        }
        return { status: 'ok', idempotentReplay: true, invoice: mapOwnerInvoice(existing) };
      }
    }
    throw err;
  }

  if (results[0]?.results?.length !== 1) {
    return { status: 'forbidden', code: 'SHOP_OWNER_MISMATCH', message: 'Target shop does not belong to this owner.' };
  }

  const created = await db
    .prepare('SELECT * FROM saas_invoices WHERE id = ? LIMIT 1')
    .bind(invoiceId)
    .first<InvoiceRow>();

  return {
    status: 'created',
    idempotentReplay: false,
    invoice: created ? mapOwnerInvoice(created) : { id: invoiceId, invoiceNumber, amountMinor: finalAmountMinor },
  };
}

/** 3. POST /api/owner/portal/payments (Owner-scoped wrapper around atomic submitSaasPaymentProof) */
export async function submitOwnerPortalPayment(
  db: D1DatabaseLike | null | undefined,
  {
    shopId,
    actorId,
    invoiceId,
    method,
    senderNumber = '',
    trxId,
    amountMinor,
    referenceNote = '',
    operationId = null,
    nowMs = Date.now(),
  }: Record<string, unknown> = {},
): Promise<Record<string, unknown>> {
  if (typeof db?.prepare !== 'function' || typeof db?.batch !== 'function') {
    return { status: 'unavailable' };
  }
  const ts = parseTimestampMs(nowMs) ?? Date.now();
  const billing = await resolveShopBillingContext(db, shopId, ts);
  if (!billing.tableReady) return { status: 'unavailable' };
  if (!billing.found || !billing.ownerAccountId || !billing.shopId) {
    return { status: 'not-found', message: 'Owner account not found.' };
  }
  const ownerAccountId = billing.ownerAccountId;

  const cleanOpId =
    operationId === null || operationId === undefined || operationId === ''
      ? null
      : typeof operationId === 'string' && OPERATION_ID_RE.test(operationId.trim())
        ? operationId.trim()
        : undefined;
  if (cleanOpId === undefined) {
    return { status: 'invalid', message: 'Invalid operationId.' };
  }
  // Fence cross-owner operationId replay before delegating to submitSaasPaymentProof
  if (cleanOpId) {
    const existing = await db
      .prepare('SELECT * FROM saas_payments WHERE operation_id = ? LIMIT 1')
      .bind(cleanOpId)
      .first<PaymentRow>();
    if (existing) {
      if (existing.owner_account_id !== ownerAccountId) {
        return {
          status: 'conflict',
          code: 'DUPLICATE_OPERATION_ID',
          message: 'This operationId has already been used.',
        };
      }
      return { status: 'created', idempotentReplay: true, payment: mapOwnerPayment(existing) };
    }
  }

  const normMethod = typeof method === 'string' ? method.trim().toUpperCase() : '';
  const cleanTrx = normalizeTrxId(trxId);
  if (!isUuid(invoiceId) || !PAYMENT_METHODS.has(normMethod) || !cleanTrx) {
    return { status: 'invalid', message: 'Valid invoiceId, payment method, and trxId are required.' };
  }

  const inv = await db
    .prepare('SELECT id, owner_account_id, shop_id FROM saas_invoices WHERE id = ? AND owner_account_id = ? LIMIT 1')
    .bind(invoiceId, ownerAccountId)
    .first<{ readonly id?: string; readonly owner_account_id?: string; readonly shop_id?: string | null }>();
  if (!inv?.id) {
    return { status: 'not-found', message: 'Invoice not found.' };
  }

  return submitSaasPaymentProof(db, {
    invoiceId,
    ownerAccountId,
    shopId: inv.shop_id ?? billing.shopId,
    method: normMethod,
    senderNumber,
    trxId: cleanTrx,
    amountMinor,
    referenceNote,
    operationId: cleanOpId,
    actorType: 'OWNER',
    actorId: cleanText(actorId, 1, 128) ?? ownerAccountId,
    nowMs: ts,
  });
}

/** 4a. POST /api/owner/portal/support/requests/list (excludes SUPER_ADMIN_TOTP_OVERRIDE) */
export async function listOwnerSupportRequests(
  db: D1DatabaseLike | null | undefined,
  { shopId, targetShopId = null, limit = 50, nowMs = Date.now() }: Record<string, unknown> = {},
): Promise<Record<string, unknown>> {
  const ts = parseTimestampMs(nowMs) ?? Date.now();
  const billing = await resolveShopBillingContext(db, shopId, ts);
  if (!billing.tableReady) return { status: 'unavailable' };
  if (!billing.found || !billing.ownerAccountId || !billing.shopId) {
    return { status: 'not-found', message: 'Owner account not found.' };
  }
  const ownerAccountId = billing.ownerAccountId;
  let filterShopId = billing.shopId;
  if (targetShopId !== null && targetShopId !== undefined && targetShopId !== '') {
    if (!isUuid(targetShopId)) return { status: 'invalid', message: 'shopId must be a valid UUID.' };
    const own = await db!
      .prepare('SELECT shop_id FROM saas_shop_billing_state WHERE shop_id = ? AND owner_account_id = ? LIMIT 1')
      .bind(targetShopId, ownerAccountId)
      .first<{ readonly shop_id?: string }>();
    if (!own?.shop_id) {
      return { status: 'forbidden', code: 'SHOP_OWNER_MISMATCH', message: 'Shop does not belong to this owner.' };
    }
    filterShopId = own.shop_id;
  }

  const safeLimit = parseSafeLimit(limit, 50, 200);
  const [reqRes, sessRes] = await Promise.all([
    db!
      .prepare(`
        SELECT req.request_id, req.shop_id, r.display_name, req.owner_account_id, req.reason,
               req.status, req.requested_at_ms, req.request_expires_at_ms,
               req.decided_at_ms, req.approved_until_ms, req.revoked_at_ms
        FROM saas_support_access_requests req
        LEFT JOIN platform_shop_reservations r ON r.shop_id = req.shop_id
        WHERE req.shop_id = ?
        ORDER BY req.requested_at_ms DESC
        LIMIT ?
      `)
      .bind(filterShopId, safeLimit)
      .all<SupportRequestRow>(),
    db!
      .prepare(`
        SELECT session_id, shop_id, request_id, reason, started_at_ms, expires_at_ms, max_expires_at_ms, extensions_count
        FROM saas_support_sessions
        WHERE shop_id = ?
          AND access_mode = 'OWNER_APPROVED'
          AND owner_visible = 1
          AND ended_at_ms IS NULL
          AND expires_at_ms > ?
        ORDER BY started_at_ms DESC
        LIMIT 20
      `)
      .bind(filterShopId, ts)
      .all<ActiveSupportSessionRow>(),
  ]);

  return {
    status: 'ok',
    requests: (reqRes?.results || []).map((r) => mapOwnerSupportRequest(r, ts)),
    activeSessions: (sessRes?.results || []).map((s) => ({
      sessionId: s.session_id,
      shopId: s.shop_id,
      requestId: s.request_id,
      reason: s.reason,
      startedAtMs: Number(s.started_at_ms),
      expiresAtMs: Number(s.expires_at_ms),
      maxExpiresAtMs: Number(s.max_expires_at_ms),
      extensionsCount: Number(s.extensions_count),
      actor: 'Platform Super Admin',
    })),
  };
}

/** 4b. POST /api/owner/portal/support/requests/approve */
export async function approveOwnerSupportRequest(
  db: D1DatabaseLike | null | undefined,
  { shopId, actorId, requestId, nowMs = Date.now() }: Record<string, unknown> = {},
): Promise<Record<string, unknown>> {
  if (typeof db?.prepare !== 'function' || typeof db?.batch !== 'function') {
    return { status: 'unavailable' };
  }
  if (!isUuid(requestId)) return { status: 'invalid', message: 'Valid requestId is required.' };
  const ts = parseTimestampMs(nowMs) ?? Date.now();
  const billing = await resolveShopBillingContext(db, shopId, ts);
  if (!billing.tableReady) return { status: 'unavailable' };
  if (!billing.found || !billing.ownerAccountId) {
    return { status: 'not-found', message: 'Owner account not found.' };
  }
  const ownerAccountId = billing.ownerAccountId;

  const existing = await db
    .prepare(`
      SELECT req.request_id, req.shop_id, req.status, req.request_expires_at_ms
      FROM saas_support_access_requests req
      JOIN saas_shop_billing_state bs ON bs.shop_id = req.shop_id AND bs.owner_account_id = ?
      WHERE req.request_id = ?
      LIMIT 1
    `)
    .bind(ownerAccountId, requestId)
    .first<{ readonly request_id: string; readonly shop_id: string; readonly status: string; readonly request_expires_at_ms: number }>();
  if (!existing) return { status: 'not-found', message: 'Support request not found.' };

  const approvedUntilMs = ts + SUPPORT_REQUEST_TTL_MS;
  const auditId = crypto.randomUUID();
  const cleanActorId = cleanText(actorId, 1, 128) ?? ownerAccountId;

  const results = await db.batch<D1QueryResultLike>([
    db
      .prepare(`
        UPDATE saas_support_access_requests
        SET status = 'APPROVED', decided_at_ms = ?, approved_until_ms = ?
        WHERE request_id = ?
          AND shop_id IN (SELECT shop_id FROM saas_shop_billing_state WHERE owner_account_id = ?)
          AND status = 'PENDING'
          AND request_expires_at_ms > ?
        RETURNING request_id, shop_id, approved_until_ms
      `)
      .bind(ts, approvedUntilMs, requestId, ownerAccountId, ts),
    db
      .prepare(`
        INSERT INTO saas_audit_log(
          id, actor_type, actor_id, owner_account_id, shop_id, action, target_type, target_id, details_json, created_at_ms
        )
        SELECT ?, 'OWNER', ?, ?, req.shop_id, 'SUPPORT_REQUEST_APPROVED', 'SUPPORT_REQUEST', req.request_id, ?, ?
        FROM saas_support_access_requests req
        WHERE req.request_id = ? AND req.status = 'APPROVED' AND req.decided_at_ms = ?
      `)
      .bind(auditId, cleanActorId, ownerAccountId, JSON.stringify({ approvedUntilMs }), ts, requestId, ts),
  ]);

  if (results[0]?.results?.length !== 1) {
    return {
      status: 'conflict',
      code: 'SUPPORT_REQUEST_NOT_PENDING',
      message: 'Support request is expired or already decided.',
    };
  }

  const updated = await db
    .prepare(`
      SELECT req.request_id, req.shop_id, r.display_name, req.owner_account_id, req.reason,
             req.status, req.requested_at_ms, req.request_expires_at_ms,
             req.decided_at_ms, req.approved_until_ms, req.revoked_at_ms
      FROM saas_support_access_requests req
      LEFT JOIN platform_shop_reservations r ON r.shop_id = req.shop_id
      WHERE req.request_id = ?
      LIMIT 1
    `)
    .bind(requestId)
    .first<SupportRequestRow>();

  return {
    status: 'ok',
    request: updated ? mapOwnerSupportRequest(updated, ts) : { requestId, status: 'APPROVED', approvedUntilMs },
  };
}

/** 4c. POST /api/owner/portal/support/requests/reject */
export async function rejectOwnerSupportRequest(
  db: D1DatabaseLike | null | undefined,
  { shopId, actorId, requestId, nowMs = Date.now() }: Record<string, unknown> = {},
): Promise<Record<string, unknown>> {
  if (typeof db?.prepare !== 'function' || typeof db?.batch !== 'function') {
    return { status: 'unavailable' };
  }
  if (!isUuid(requestId)) return { status: 'invalid', message: 'Valid requestId is required.' };
  const ts = parseTimestampMs(nowMs) ?? Date.now();
  const billing = await resolveShopBillingContext(db, shopId, ts);
  if (!billing.tableReady) return { status: 'unavailable' };
  if (!billing.found || !billing.ownerAccountId) {
    return { status: 'not-found', message: 'Owner account not found.' };
  }
  const ownerAccountId = billing.ownerAccountId;

  const existing = await db
    .prepare(`
      SELECT req.request_id
      FROM saas_support_access_requests req
      JOIN saas_shop_billing_state bs ON bs.shop_id = req.shop_id AND bs.owner_account_id = ?
      WHERE req.request_id = ?
      LIMIT 1
    `)
    .bind(ownerAccountId, requestId)
    .first<{ readonly request_id?: string }>();
  if (!existing?.request_id) return { status: 'not-found', message: 'Support request not found.' };

  const auditId = crypto.randomUUID();
  const cleanActorId = cleanText(actorId, 1, 128) ?? ownerAccountId;

  const results = await db.batch<D1QueryResultLike>([
    db
      .prepare(`
        UPDATE saas_support_access_requests
        SET status = 'REJECTED', decided_at_ms = ?
        WHERE request_id = ?
          AND shop_id IN (SELECT shop_id FROM saas_shop_billing_state WHERE owner_account_id = ?)
          AND status = 'PENDING'
        RETURNING request_id, shop_id
      `)
      .bind(ts, requestId, ownerAccountId),
    db
      .prepare(`
        INSERT INTO saas_audit_log(
          id, actor_type, actor_id, owner_account_id, shop_id, action, target_type, target_id, details_json, created_at_ms
        )
        SELECT ?, 'OWNER', ?, ?, req.shop_id, 'SUPPORT_REQUEST_REJECTED', 'SUPPORT_REQUEST', req.request_id, '{}', ?
        FROM saas_support_access_requests req
        WHERE req.request_id = ? AND req.status = 'REJECTED' AND req.decided_at_ms = ?
      `)
      .bind(auditId, cleanActorId, ownerAccountId, ts, requestId, ts),
  ]);

  if (results[0]?.results?.length !== 1) {
    return {
      status: 'conflict',
      code: 'SUPPORT_REQUEST_NOT_PENDING',
      message: 'Support request is no longer pending.',
    };
  }

  const updated = await db
    .prepare(`
      SELECT req.request_id, req.shop_id, r.display_name, req.owner_account_id, req.reason,
             req.status, req.requested_at_ms, req.request_expires_at_ms,
             req.decided_at_ms, req.approved_until_ms, req.revoked_at_ms
      FROM saas_support_access_requests req
      LEFT JOIN platform_shop_reservations r ON r.shop_id = req.shop_id
      WHERE req.request_id = ?
      LIMIT 1
    `)
    .bind(requestId)
    .first<SupportRequestRow>();

  return {
    status: 'ok',
    request: updated ? mapOwnerSupportRequest(updated, ts) : { requestId, status: 'REJECTED' },
  };
}

/**
 * 4d. POST /api/owner/portal/support/requests/revoke
 * Transitions PENDING/APPROVED/CONSUMED -> REVOKED and atomically terminates any active
 * OWNER_APPROVED support session for that request (NEVER touches SUPER_ADMIN_TOTP_OVERRIDE).
 */
export async function revokeOwnerSupportRequest(
  db: D1DatabaseLike | null | undefined,
  { shopId, actorId, requestId, nowMs = Date.now() }: Record<string, unknown> = {},
): Promise<Record<string, unknown>> {
  if (typeof db?.prepare !== 'function' || typeof db?.batch !== 'function') {
    return { status: 'unavailable' };
  }
  if (!isUuid(requestId)) return { status: 'invalid', message: 'Valid requestId is required.' };
  const ts = parseTimestampMs(nowMs) ?? Date.now();
  const billing = await resolveShopBillingContext(db, shopId, ts);
  if (!billing.tableReady) return { status: 'unavailable' };
  if (!billing.found || !billing.ownerAccountId) {
    return { status: 'not-found', message: 'Owner account not found.' };
  }
  const ownerAccountId = billing.ownerAccountId;

  const existing = await db
    .prepare(`
      SELECT req.request_id
      FROM saas_support_access_requests req
      JOIN saas_shop_billing_state bs ON bs.shop_id = req.shop_id AND bs.owner_account_id = ?
      WHERE req.request_id = ?
      LIMIT 1
    `)
    .bind(ownerAccountId, requestId)
    .first<{ readonly request_id?: string }>();
  if (!existing?.request_id) return { status: 'not-found', message: 'Support request not found.' };

  const auditId = crypto.randomUUID();
  const cleanActorId = cleanText(actorId, 1, 128) ?? ownerAccountId;

  const results = await db.batch<D1QueryResultLike>([
    db
      .prepare(`
        UPDATE saas_support_access_requests
        SET status = 'REVOKED', revoked_at_ms = ?
        WHERE request_id = ?
          AND shop_id IN (SELECT shop_id FROM saas_shop_billing_state WHERE owner_account_id = ?)
          AND status IN ('PENDING', 'APPROVED', 'CONSUMED')
        RETURNING request_id, shop_id
      `)
      .bind(ts, requestId, ownerAccountId),
    db
      .prepare(`
        INSERT INTO saas_support_session_events(
          event_id, session_id, shop_id, event_type, owner_visible, actor_subject, details_json, created_at_ms
        )
        SELECT
          lower(
            hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' ||
            substr(hex(randomblob(2)), 2) || '-' ||
            substr('89ab', 1 + (abs(random()) % 4), 1) ||
            substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6))
          ),
          s.session_id,
          s.shop_id,
          'REVOKE',
          1,
          ?,
          ?,
          ?
        FROM saas_support_sessions s
        WHERE s.request_id = ?
          AND s.access_mode = 'OWNER_APPROVED'
          AND s.owner_visible = 1
          AND s.ended_at_ms IS NULL
          AND EXISTS(
            SELECT 1 FROM saas_support_access_requests r
            WHERE r.request_id = ? AND r.status = 'REVOKED' AND r.revoked_at_ms = ?
          )
      `)
      .bind(cleanActorId, JSON.stringify({ revokedByOwner: true, requestId }), ts, requestId, requestId, ts),
    db
      .prepare(`
        UPDATE saas_support_sessions
        SET ended_at_ms = ?
        WHERE request_id = ?
          AND access_mode = 'OWNER_APPROVED'
          AND owner_visible = 1
          AND ended_at_ms IS NULL
          AND EXISTS(
            SELECT 1 FROM saas_support_access_requests r
            WHERE r.request_id = ? AND r.status = 'REVOKED' AND r.revoked_at_ms = ?
          )
        RETURNING session_id
      `)
      .bind(ts, requestId, requestId, ts),
    db
      .prepare(`
        INSERT INTO saas_audit_log(
          id, actor_type, actor_id, owner_account_id, shop_id, action, target_type, target_id, details_json, created_at_ms
        )
        SELECT ?, 'OWNER', ?, ?, req.shop_id, 'SUPPORT_REQUEST_REVOKED', 'SUPPORT_REQUEST', req.request_id, '{}', ?
        FROM saas_support_access_requests req
        WHERE req.request_id = ? AND req.status = 'REVOKED' AND req.revoked_at_ms = ?
      `)
      .bind(auditId, cleanActorId, ownerAccountId, ts, requestId, ts),
  ]);

  if (results[0]?.results?.length !== 1) {
    return {
      status: 'conflict',
      code: 'SUPPORT_REQUEST_CANNOT_REVOKE',
      message: 'Support request cannot be revoked from its current state.',
    };
  }

  const revokedSessionsCount = Array.isArray(results[2]?.results) ? results[2].results.length : 0;
  const updated = await db
    .prepare(`
      SELECT req.request_id, req.shop_id, r.display_name, req.owner_account_id, req.reason,
             req.status, req.requested_at_ms, req.request_expires_at_ms,
             req.decided_at_ms, req.approved_until_ms, req.revoked_at_ms
      FROM saas_support_access_requests req
      LEFT JOIN platform_shop_reservations r ON r.shop_id = req.shop_id
      WHERE req.request_id = ?
      LIMIT 1
    `)
    .bind(requestId)
    .first<SupportRequestRow>();

  return {
    status: 'ok',
    revokedSessionsCount,
    request: updated ? mapOwnerSupportRequest(updated, ts) : { requestId, status: 'REVOKED' },
  };
}

/**
 * 5. Idempotent Feature Usage Quota Consume (e.g. `pos.receipt_print`: 1 unique invoice = 1 print credit).
 * Re-printing the same referenceId returns `idempotentReplay: true` without double-charging.
 */
export async function consumeShopFeatureQuota(
  db: D1DatabaseLike | null | undefined,
  {
    shopId,
    featureKey,
    referenceId,
    nowMs = Date.now(),
  }: {
    readonly shopId?: unknown;
    readonly featureKey?: unknown;
    readonly referenceId?: unknown;
    readonly nowMs?: number;
  } = {},
): Promise<Record<string, unknown>> {
  if (typeof db?.prepare !== 'function' || typeof db?.batch !== 'function') {
    return { status: 'unavailable' };
  }
  const cleanFeature = typeof featureKey === 'string' ? featureKey.trim().toLowerCase() : '';
  const cleanRef = cleanText(referenceId, 1, 128);
  if (!isUuid(shopId) || !FEATURE_KEY_RE.test(cleanFeature) || !cleanRef) {
    return { status: 'invalid', message: 'Valid shopId, featureKey, and referenceId are required.' };
  }
  const ts = parseTimestampMs(nowMs) ?? Date.now();

  const access = await resolveEffectiveShopFeatureAccess(db, shopId, cleanFeature, ts);
  if (!access.tableReady) {
    return { status: 'ok', allowed: true, unlimited: true, featureKey: cleanFeature };
  }
  if (!access.allowed) {
    return {
      status: 'locked',
      code: 'FEATURE_LOCKED',
      featureKey: cleanFeature,
      message: `Feature ${cleanFeature} is not unlocked for this shop.`,
    };
  }

  const quota = await db
    .prepare(`
      SELECT feature_key, usage_limit, usage_used, usage_period, usage_period_key, updated_at_ms
      FROM saas_shop_feature_quotas
      WHERE shop_id = ? AND feature_key = ?
      LIMIT 1
    `)
    .bind(shopId, cleanFeature)
    .first<FeatureQuotaRow>();

  if (!quota || quota.usage_limit === null || quota.usage_limit === undefined) {
    return { status: 'ok', allowed: true, unlimited: true, featureKey: cleanFeature, referenceId: cleanRef };
  }

  const usageLimit = Number(quota.usage_limit);
  const usagePeriod = quota.usage_period || 'LIFETIME';
  const currentPeriodKey = computeQuotaPeriodKey(usagePeriod, ts);

  // Check immutable usage receipt first (reprint due to paper jam never charges twice!)
  const existingReceipt = await db
    .prepare(`
      SELECT id, period_key, created_at_ms
      FROM saas_feature_usage_receipts
      WHERE shop_id = ? AND feature_key = ? AND reference_id = ?
      LIMIT 1
    `)
    .bind(shopId, cleanFeature, cleanRef)
    .first<UsageReceiptRow>();

  if (existingReceipt) {
    const effectiveUsed =
      (usagePeriod === 'MONTHLY' || usagePeriod === 'DAILY') && quota.usage_period_key !== currentPeriodKey
        ? 0
        : Number(quota.usage_used);
    return {
      status: 'ok',
      allowed: true,
      idempotentReplay: true,
      featureKey: cleanFeature,
      referenceId: cleanRef,
      usageUsed: effectiveUsed,
      usageLimit,
      remaining: Math.max(0, usageLimit - effectiveUsed),
      usagePeriod,
      periodKey: existingReceipt.period_key,
    };
  }

  const receiptId = crypto.randomUUID();
  let results: readonly D1QueryResultLike[];
  try {
    results = await db.batch<D1QueryResultLike>([
      db
        .prepare(`
          UPDATE saas_shop_feature_quotas
          SET usage_used = 0, usage_period_key = ?, updated_at_ms = ?
          WHERE shop_id = ? AND feature_key = ?
            AND usage_period IN ('MONTHLY', 'DAILY')
            AND usage_period_key <> ?
        `)
        .bind(currentPeriodKey, ts, shopId, cleanFeature, currentPeriodKey),
      db
        .prepare(`
          INSERT INTO saas_feature_usage_receipts(
            id, shop_id, feature_key, reference_id, period_key, created_at_ms
          )
          SELECT ?, ?, ?, ?, ?, ?
          WHERE EXISTS(
            SELECT 1 FROM saas_shop_feature_quotas q
            WHERE q.shop_id = ? AND q.feature_key = ?
              AND q.usage_limit IS NOT NULL
              AND q.usage_used < q.usage_limit
          )
          AND NOT EXISTS(
            SELECT 1 FROM saas_feature_usage_receipts r
            WHERE r.shop_id = ? AND r.feature_key = ? AND r.reference_id = ?
          )
          RETURNING id
        `)
        .bind(
          receiptId,
          shopId,
          cleanFeature,
          cleanRef,
          currentPeriodKey,
          ts,
          shopId,
          cleanFeature,
          shopId,
          cleanFeature,
          cleanRef,
        ),
      db
        .prepare(`
          UPDATE saas_shop_feature_quotas
          SET usage_used = usage_used + 1,
              usage_period_key = CASE WHEN usage_period IN ('MONTHLY', 'DAILY') THEN ? ELSE usage_period_key END,
              updated_at_ms = ?
          WHERE shop_id = ? AND feature_key = ?
            AND EXISTS(SELECT 1 FROM saas_feature_usage_receipts WHERE id = ?)
          RETURNING usage_used, usage_limit, usage_period, usage_period_key
        `)
        .bind(currentPeriodKey, ts, shopId, cleanFeature, receiptId),
    ]);
  } catch (err: unknown) {
    if (isUniqueConstraintError(err)) {
      const raced = await db
        .prepare(`
          SELECT q.usage_used, q.usage_limit, q.usage_period, q.usage_period_key
          FROM saas_shop_feature_quotas q
          WHERE q.shop_id = ? AND q.feature_key = ?
          LIMIT 1
        `)
        .bind(shopId, cleanFeature)
        .first<FeatureQuotaRow>();
      const used = raced ? Number(raced.usage_used) : Number(quota.usage_used);
      const lim = raced?.usage_limit != null ? Number(raced.usage_limit) : usageLimit;
      return {
        status: 'ok',
        allowed: true,
        idempotentReplay: true,
        featureKey: cleanFeature,
        referenceId: cleanRef,
        usageUsed: used,
        usageLimit: lim,
        remaining: Math.max(0, lim - used),
        usagePeriod,
        periodKey: currentPeriodKey,
      };
    }
    throw err;
  }

  const insertedReceipt = results[1]?.results?.length === 1;
  const updatedQuota = results[2]?.results?.[0] as FeatureQuotaRow | undefined;

  if (!insertedReceipt || !updatedQuota) {
    // Check whether a concurrent request inserted the exact same receipt
    const racedReceipt = await db
      .prepare(`
        SELECT id, period_key, created_at_ms
        FROM saas_feature_usage_receipts
        WHERE shop_id = ? AND feature_key = ? AND reference_id = ?
        LIMIT 1
      `)
      .bind(shopId, cleanFeature, cleanRef)
      .first<UsageReceiptRow>();
    const latestQuota = await db
      .prepare(`
        SELECT usage_used, usage_limit, usage_period, usage_period_key
        FROM saas_shop_feature_quotas
        WHERE shop_id = ? AND feature_key = ?
        LIMIT 1
      `)
      .bind(shopId, cleanFeature)
      .first<FeatureQuotaRow>();
    const latestUsed = latestQuota ? Number(latestQuota.usage_used) : usageLimit;
    const latestLimit = latestQuota?.usage_limit != null ? Number(latestQuota.usage_limit) : usageLimit;

    if (racedReceipt) {
      return {
        status: 'ok',
        allowed: true,
        idempotentReplay: true,
        featureKey: cleanFeature,
        referenceId: cleanRef,
        usageUsed: latestUsed,
        usageLimit: latestLimit,
        remaining: Math.max(0, latestLimit - latestUsed),
        usagePeriod,
        periodKey: racedReceipt.period_key,
      };
    }

    return {
      status: 'quota-exceeded',
      code: 'FEATURE_QUOTA_EXCEEDED',
      featureKey: cleanFeature,
      usageUsed: latestUsed,
      usageLimit: latestLimit,
      remaining: 0,
      message: `Usage quota reached for ${cleanFeature} (${latestUsed}/${latestLimit}).`,
    };
  }

  const newUsed = Number(updatedQuota.usage_used);
  const newLimit = Number(updatedQuota.usage_limit ?? usageLimit);
  return {
    status: 'ok',
    allowed: true,
    idempotentReplay: false,
    featureKey: cleanFeature,
    referenceId: cleanRef,
    usageUsed: newUsed,
    usageLimit: newLimit,
    remaining: Math.max(0, newLimit - newUsed),
    usagePeriod: updatedQuota.usage_period,
    periodKey: updatedQuota.usage_period_key,
  };
}

/** 6a. Control D1: Read plan `max_users` cap for a Shop (no-ops cleanly on pre-0019 DBs). */
export async function readShopMaxUsersLimit(
  db: D1DatabaseLike | null | undefined,
  shopId: unknown,
): Promise<{ readonly enforced: boolean; readonly maxUsers?: number; readonly planCode?: string }> {
  const billing = await resolveShopBillingContext(db, shopId, Date.now());
  if (!billing.tableReady || !billing.found || typeof billing.maxUsers !== 'number') {
    return { enforced: false };
  }
  return {
    enforced: true,
    maxUsers: billing.maxUsers,
    planCode: billing.planCode,
  };
}

/** 6b. Shop D1: Count active + pending-invite staff seats in `owner_staff_users`. */
export async function countShopStaffSeats(
  db: D1DatabaseLike | null | undefined,
  nowMs = Date.now(),
): Promise<number> {
  if (typeof db?.prepare !== 'function') return 0;
  const ts = parseTimestampMs(nowMs) ?? Date.now();
  try {
    const hasTickets = await db
      .prepare(
        "SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = 'owner_staff_activation_tickets' LIMIT 1",
      )
      .first<{ readonly ok?: number }>();
    if (hasTickets?.ok === 1) {
      const row = await db
        .prepare(`
          SELECT COUNT(*) AS n
          FROM owner_staff_users u
          WHERE u.status = 'Active'
             OR (
               u.status = 'Inactive'
               AND EXISTS(
                 SELECT 1 FROM owner_staff_activation_tickets t
                 WHERE t.user_id = u.user_id
                   AND t.consumed_at_ms IS NULL
                   AND t.expires_at_ms > ?
               )
             )
        `)
        .bind(ts)
        .first<CountRow>();
      return Number(row?.n ?? 0);
    }
    const fallback = await db
      .prepare("SELECT COUNT(*) AS n FROM owner_staff_users WHERE status = 'Active'")
      .first<CountRow>();
    return Number(fallback?.n ?? 0);
  } catch {
    return 0;
  }
}

function buildSmsOperationId(prefix: 'sms-usage:' | 'sms-refund:', key: unknown): string {
  const raw = typeof key === 'string' && key.trim() ? key.trim() : crypto.randomUUID();
  const sanitized = raw.replace(/[^A-Za-z0-9._:-]/g, '_');
  const maxBody = 64 - prefix.length;
  return `${prefix}${sanitized.slice(0, maxBody)}`;
}

/** 7a. Control D1: Atomically debit SMS credits before calling external paid gateway. */
export async function debitOwnerSmsCredits(
  db: D1DatabaseLike | null | undefined,
  {
    shopId,
    segments,
    referenceId = '',
    operationId = null,
    actorId = '',
    nowMs = Date.now(),
  }: Record<string, unknown> = {},
): Promise<Record<string, unknown>> {
  if (typeof db?.prepare !== 'function' || typeof db?.batch !== 'function') {
    return { status: 'skipped' };
  }
  if (!(await hasSaasCoreTables(db))) {
    return { status: 'skipped' };
  }
  const ts = parseTimestampMs(nowMs) ?? Date.now();
  const segCount = parseIntInRange(segments, 1, 100);
  if (!isUuid(shopId) || segCount === null) {
    return { status: 'invalid', message: 'Valid shopId and positive segment count required.' };
  }

  const bs = await db
    .prepare('SELECT owner_account_id FROM saas_shop_billing_state WHERE shop_id = ? LIMIT 1')
    .bind(shopId)
    .first<{ readonly owner_account_id?: string }>();
  if (!bs?.owner_account_id) {
    return { status: 'skipped' };
  }
  const ownerAccountId = bs.owner_account_id;
  const debitOpId = buildSmsOperationId('sms-usage:', operationId);
  const cleanRef = cleanText(referenceId, 0, 128) ?? '';
  const cleanActor = cleanText(actorId, 1, 128) ?? ownerAccountId;

  const existing = await db
    .prepare('SELECT id, owner_account_id, delta_credits, balance_after FROM saas_sms_ledger WHERE operation_id = ? LIMIT 1')
    .bind(debitOpId)
    .first<SmsLedgerRow>();
  if (existing && existing.owner_account_id === ownerAccountId) {
    return {
      status: 'replayed',
      ownerAccountId,
      debitOpId,
      entryId: existing.id,
      balanceAfter: Number(existing.balance_after),
    };
  }

  const entryId = crypto.randomUUID();
  let results: readonly D1QueryResultLike[];
  try {
    results = await db.batch<D1QueryResultLike>([
      db
        .prepare(`
          INSERT INTO saas_sms_ledger(
            id, operation_id, owner_account_id, shop_id, delta_credits, balance_after,
            kind, reference_id, note, actor_id, created_at_ms
          )
          SELECT
            ?, ?, ?, ?, ?,
            COALESCE((SELECT SUM(delta_credits) FROM saas_sms_ledger WHERE owner_account_id = ?), 0) - ?,
            'USAGE', ?, ?, ?, ?
          WHERE COALESCE((SELECT SUM(delta_credits) FROM saas_sms_ledger WHERE owner_account_id = ?), 0) >= ?
          RETURNING id, balance_after
        `)
        .bind(
          entryId,
          debitOpId,
          ownerAccountId,
          shopId,
          -segCount,
          ownerAccountId,
          segCount,
          cleanRef,
          `Gateway SMS send (${segCount} segment${segCount === 1 ? '' : 's'})`,
          cleanActor,
          ts,
          ownerAccountId,
          segCount,
        ),
    ]);
  } catch (err: unknown) {
    if (isUniqueConstraintError(err)) {
      const raced = await db
        .prepare('SELECT id, owner_account_id, balance_after FROM saas_sms_ledger WHERE operation_id = ? LIMIT 1')
        .bind(debitOpId)
        .first<SmsLedgerRow>();
      if (raced && raced.owner_account_id === ownerAccountId) {
        return {
          status: 'replayed',
          ownerAccountId,
          debitOpId,
          entryId: raced.id,
          balanceAfter: Number(raced.balance_after),
        };
      }
    }
    throw err;
  }

  const inserted = results[0]?.results?.[0] as { readonly id?: string; readonly balance_after?: number } | undefined;
  if (!inserted?.id) {
    const balRow = await db
      .prepare('SELECT COALESCE(SUM(delta_credits), 0) AS balance FROM saas_sms_ledger WHERE owner_account_id = ?')
      .bind(ownerAccountId)
      .first<{ readonly balance?: number | string }>();
    return {
      status: 'insufficient',
      code: 'INSUFFICIENT_SMS_CREDITS',
      required: segCount,
      balance: Number(balRow?.balance ?? 0),
    };
  }

  return {
    status: 'debited',
    ownerAccountId,
    debitOpId,
    entryId: inserted.id,
    balanceAfter: Number(inserted.balance_after ?? 0),
  };
}

/** 7b. Control D1: Atomically refund SMS credits when external gateway fails or throws. */
export async function refundOwnerSmsCredits(
  db: D1DatabaseLike | null | undefined,
  {
    ownerAccountId,
    shopId,
    segments,
    referenceId = '',
    operationId = null,
    actorId = '',
    reason = 'Auto-refund: SMS gateway delivery failed',
    nowMs = Date.now(),
  }: Record<string, unknown> = {},
): Promise<Record<string, unknown>> {
  if (typeof db?.prepare !== 'function' || typeof db?.batch !== 'function') {
    return { status: 'skipped' };
  }
  const ts = parseTimestampMs(nowMs) ?? Date.now();
  const segCount = parseIntInRange(segments, 1, 100);
  if (!isUuid(ownerAccountId) || !isUuid(shopId) || segCount === null) {
    return { status: 'invalid' };
  }
  const refundOpId = buildSmsOperationId('sms-refund:', operationId);
  const cleanRef = cleanText(referenceId, 0, 128) ?? '';
  const cleanNote = cleanText(reason, 1, 250) ?? 'Auto-refund: SMS gateway delivery failed';
  const cleanActor = cleanText(actorId, 1, 128) ?? ownerAccountId;
  const entryId = crypto.randomUUID();

  try {
    const results = await db.batch<D1QueryResultLike>([
      db
        .prepare(`
          INSERT INTO saas_sms_ledger(
            id, operation_id, owner_account_id, shop_id, delta_credits, balance_after,
            kind, reference_id, note, actor_id, created_at_ms
          )
          SELECT
            ?, ?, ?, ?, ?,
            COALESCE((SELECT SUM(delta_credits) FROM saas_sms_ledger WHERE owner_account_id = ?), 0) + ?,
            'REFUND', ?, ?, ?, ?
          WHERE EXISTS(SELECT 1 FROM saas_owner_accounts WHERE owner_account_id = ?)
          RETURNING id, balance_after
        `)
        .bind(
          entryId,
          refundOpId,
          ownerAccountId,
          shopId,
          segCount,
          ownerAccountId,
          segCount,
          cleanRef,
          cleanNote,
          cleanActor,
          ts,
          ownerAccountId,
        ),
    ]);
    const inserted = results[0]?.results?.[0] as { readonly id?: string; readonly balance_after?: number } | undefined;
    return {
      status: inserted?.id ? 'refunded' : 'skipped',
      entryId: inserted?.id,
      balanceAfter: Number(inserted?.balance_after ?? 0),
    };
  } catch (err: unknown) {
    if (isUniqueConstraintError(err)) {
      return { status: 'replayed' };
    }
    throw err;
  }
}
