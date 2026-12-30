/**
 * M14-W1: Control D1 SaaS Core Commerce, Subscriptions, Catalog, Invoices,
 * Atomic CAS Payment Verification, Cumulative Refund Cap, Append-Only SMS Ledger,
 * Reports Summary, Audit Log & Platform Settings.
 *
 * Security & D1 invariants:
 * - Every Admin read/write requires a live, TOTP-verified Super Admin session
 *   (`CURRENT_PLATFORM_ADMIN_FROM`), fenced at SQL write time.
 * - Reads Control D1 metadata ONLY — never touches any tenant Shop D1 database.
 * - Payment approval/rejection uses an atomic SQL batch anchored by a unique
 *   per-attempt `saas_audit_log` sentinel row so concurrent double-verify
 *   commits side effects at most once, even at the exact same millisecond.
 * - Early renewal stacking, SMS credit running balance, and cumulative refund
 *   caps are computed inside SQL at commit time (never trusted from stale JS reads).
 */
import type {
  D1DatabaseLike,
  D1PreparedStatementLike,
  D1QueryResultLike,
} from '../types/worker-env.js';
import { CURRENT_PLATFORM_ADMIN_FROM } from '../auth/platform-superadmin-session.ts';
import {
  CURRENT_PLATFORM_STAFF_FROM,
  resolvePlatformAdminPrincipal,
} from '../auth/platform-staff-auth.ts';
import { hashOpaqueSessionToken } from '../auth/session-token.ts';
import {
  computeShopDeleteWarnings,
  hasLifecycleTable,
  isPilotShopTarget,
  type ShopLifecycleState,
} from './m15-shop-lifecycle.ts';
import {
  autoConvertCrmLeadForPaidOwner,
  hasCrmTables,
  listAdminNotifications,
  listCrmLeads,
} from './m15-crm.ts';
import {
  getShopAccountControlState,
  hasShopAccountControlsTable,
} from './m17-account-controls.ts';
import {
  ADDON_KINDS,
  ALLOWED_SAAS_SETTING_KEYS,
  CATALOG_CODE_RE,
  CATALOG_STATUSES,
  DAY_MS,
  FEATURE_KEY_RE,
  INVOICE_KINDS,
  INVOICE_STATUSES,
  MONTH_DAYS,
  OFFER_DISCOUNT_TYPES,
  OFFER_STATUSES,
  OPERATION_ID_RE,
  PAYMENT_METHODS,
  PAYMENT_STATUSES,
  PLAN_CODE_RE,
  REFUND_STATUSES,
  SHOP_BILLING_STATES,
  SMS_LEDGER_KINDS,
  SUBSCRIPTION_STATUSES,
  USAGE_PERIODS,
  applyOfferDiscount,
  cleanText,
  generateDocumentNumber,
  isCheckConstraintError,
  isOperationIdUniqueError,
  isPlainObject,
  isUniqueConstraintError,
  isUuid,
  normalizeTrxId,
  parseIntInRange,
  parseSafeLimit,
  parseTimestampMs,
  safeJsonParse,
  validateFeatureList,
  validateSaasSettingEntry,
} from './m14-saas-validation.ts';

export interface SaasAdminIdentity {
  readonly subject: string;
  readonly sessionHash: string;
  readonly isStaff?: boolean;
  readonly fromSql: string;
  readonly existsSql: string;
}

export interface SaasAdminSessionInput {
  readonly token: unknown;
  readonly allowStaff?: boolean;
}

interface AdminSubjectRow {
  readonly subject?: string;
}

interface CountRow {
  readonly n?: number | string;
}

interface OwnerAccountRow {
  readonly owner_account_id: string;
  readonly primary_email: string;
  readonly google_subject: string | null;
  readonly display_name: string;
  readonly created_at_ms: number;
  readonly updated_at_ms: number;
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
  readonly created_at_ms: number;
  readonly updated_at_ms: number;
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
  readonly created_at_ms: number;
  readonly updated_at_ms: number;
}

interface OfferRow {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly discount_type: string;
  readonly discount_value: number;
  readonly valid_from_ms: number | null;
  readonly valid_to_ms: number | null;
  readonly max_redemptions: number | null;
  readonly redemptions_count: number;
  readonly status: string;
  readonly created_at_ms: number;
  readonly updated_at_ms: number;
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
  readonly meta_json: string;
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
  readonly verified_by_subject: string | null;
  readonly verified_at_ms: number | null;
  readonly rejection_reason: string;
  readonly created_at_ms: number;
}

interface RefundRow {
  readonly id: string;
  readonly refund_number: string;
  readonly operation_id: string | null;
  readonly payment_id: string;
  readonly invoice_id: string;
  readonly owner_account_id: string;
  readonly shop_id: string | null;
  readonly amount_minor: number;
  readonly method: string;
  readonly reason: string;
  readonly status: string;
  readonly processed_by_subject: string | null;
  readonly processed_at_ms: number | null;
  readonly created_at_ms: number;
}

interface SmsLedgerRow {
  readonly id: string;
  readonly operation_id: string | null;
  readonly owner_account_id: string;
  readonly shop_id: string | null;
  readonly delta_credits: number;
  readonly balance_after: number;
  readonly kind: string;
  readonly reference_id: string;
  readonly note: string;
  readonly actor_id: string;
  readonly created_at_ms: number;
}

interface ShopListRow {
  readonly shop_id: string;
  readonly display_name: string;
  readonly created_at_ms: number;
  readonly owner_account_id: string | null;
  readonly primary_email: string | null;
  readonly billing_state: string | null;
  readonly legacy_full_access: number | null;
  readonly frozen_reason: string | null;
  readonly plan_code: string | null;
  readonly subscription_status: string | null;
  readonly starts_at_ms: number | null;
  readonly ends_at_ms: number | null;
  readonly grace_ends_at_ms: number | null;
  readonly expiry_note: string | null;
  readonly max_shops: number | null;
  readonly max_users: number | null;
  readonly owner_access_enabled: number | null;
  readonly provisioning_stage: string | null;
  readonly binding_key: string | null;
  readonly bound_database_id: string | null;
  readonly prov_database_id?: string | null;
  readonly lifecycle_state?: string | null;
  readonly deleted_at_ms?: number | null;
  readonly deleted_by_subject?: string | null;
  readonly delete_reason?: string | null;
  readonly restored_at_ms?: number | null;
  readonly purged_at_ms?: number | null;
  readonly purged_by_subject?: string | null;
  readonly purge_reason?: string | null;
  readonly released_binding_key?: string | null;
  readonly mobile_key?: string | null;
  readonly signin_blocked?: number | null;
  readonly signin_block_reason?: string | null;
  readonly suspended?: number | null;
  readonly suspend_reason?: string | null;
  readonly sessions_revoked_before_ms?: number | null;
}

const ADMIN_EXISTS_SQL = `EXISTS(SELECT 1 ${CURRENT_PLATFORM_ADMIN_FROM})`;
const STAFF_EXISTS_SQL = `EXISTS(SELECT 1 ${CURRENT_PLATFORM_STAFF_FROM})`;

export async function requirePlatformSaasAdmin(
  db: D1DatabaseLike | null | undefined,
  sessionToken: unknown,
): Promise<SaasAdminIdentity | null> {
  if (typeof db?.prepare !== 'function') return null;
  let rawToken: unknown = sessionToken;
  let allowStaff = false;
  if (sessionToken && typeof sessionToken === 'object' && 'token' in sessionToken) {
    const wrapped = sessionToken as SaasAdminSessionInput;
    rawToken = wrapped.token;
    allowStaff = wrapped.allowStaff === true;
  }
  if (allowStaff) {
    const principal = await resolvePlatformAdminPrincipal(db, rawToken, true);
    if (!principal) return null;
    const isStaff = !principal.isRootSuperAdmin;
    return {
      subject: principal.subject,
      sessionHash: principal.sessionHash,
      isStaff,
      fromSql: isStaff ? CURRENT_PLATFORM_STAFF_FROM : CURRENT_PLATFORM_ADMIN_FROM,
      existsSql: isStaff ? STAFF_EXISTS_SQL : ADMIN_EXISTS_SQL,
    };
  }
  const hash = await hashOpaqueSessionToken(rawToken);
  if (!hash) return null;
  const row = await db
    .prepare(`SELECT f.subject ${CURRENT_PLATFORM_ADMIN_FROM}`)
    .bind(hash)
    .first<AdminSubjectRow>();
  return row?.subject
    ? {
        subject: row.subject,
        sessionHash: hash,
        isStaff: false,
        fromSql: CURRENT_PLATFORM_ADMIN_FROM,
        existsSql: ADMIN_EXISTS_SQL,
      }
    : null;
}

function mapInvoiceRow(row: InvoiceRow): Record<string, unknown> {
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
    meta: safeJsonParse<Record<string, unknown>>(row.meta_json, {}),
    createdAtMs: Number(row.created_at_ms),
    updatedAtMs: Number(row.updated_at_ms),
  };
}

function mapPaymentRow(row: PaymentRow): Record<string, unknown> {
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
    verifiedBySubject: row.verified_by_subject,
    verifiedAtMs: row.verified_at_ms != null ? Number(row.verified_at_ms) : null,
    rejectionReason: row.rejection_reason,
    createdAtMs: Number(row.created_at_ms),
  };
}

function mapRefundRow(row: RefundRow): Record<string, unknown> {
  return {
    id: row.id,
    refundNumber: row.refund_number,
    operationId: row.operation_id,
    paymentId: row.payment_id,
    invoiceId: row.invoice_id,
    ownerAccountId: row.owner_account_id,
    shopId: row.shop_id,
    amountMinor: Number(row.amount_minor),
    method: row.method,
    reason: row.reason,
    status: row.status,
    processedBySubject: row.processed_by_subject,
    processedAtMs: row.processed_at_ms != null ? Number(row.processed_at_ms) : null,
    createdAtMs: Number(row.created_at_ms),
  };
}

function mapSmsRow(row: SmsLedgerRow): Record<string, unknown> {
  return {
    id: row.id,
    operationId: row.operation_id,
    ownerAccountId: row.owner_account_id,
    shopId: row.shop_id,
    deltaCredits: Number(row.delta_credits),
    balanceAfter: Number(row.balance_after),
    kind: row.kind,
    referenceId: row.reference_id,
    note: row.note,
    actorId: row.actor_id,
    createdAtMs: Number(row.created_at_ms),
  };
}

interface ResolvedOwnerResult {
  readonly ownerAccountId: string | null;
  readonly mismatch?: boolean;
}

async function verifyShopBelongsToOwner(
  db: D1DatabaseLike,
  shopId: string,
  ownerAccountId: string,
): Promise<boolean> {
  const row = await db
    .prepare('SELECT 1 AS ok FROM saas_shop_billing_state WHERE shop_id = ? AND owner_account_id = ? LIMIT 1')
    .bind(shopId, ownerAccountId)
    .first<{ readonly ok?: number }>();
  return Boolean(row?.ok);
}

async function resolveOwnerAccountId(
  db: D1DatabaseLike,
  ownerAccountId: unknown,
  shopId: unknown,
): Promise<ResolvedOwnerResult> {
  const hasOwner = isUuid(ownerAccountId);
  const hasShop = isUuid(shopId);
  if (hasOwner && hasShop) {
    const owned = await verifyShopBelongsToOwner(db, shopId, ownerAccountId);
    if (!owned) return { ownerAccountId: null, mismatch: true };
    return { ownerAccountId };
  }
  if (hasOwner) {
    const row = await db
      .prepare('SELECT owner_account_id FROM saas_owner_accounts WHERE owner_account_id = ? LIMIT 1')
      .bind(ownerAccountId)
      .first<{ readonly owner_account_id?: string }>();
    return { ownerAccountId: row?.owner_account_id ?? null };
  }
  if (hasShop) {
    const row = await db
      .prepare('SELECT owner_account_id FROM saas_shop_billing_state WHERE shop_id = ? LIMIT 1')
      .bind(shopId)
      .first<{ readonly owner_account_id?: string }>();
    return { ownerAccountId: row?.owner_account_id ?? null };
  }
  return { ownerAccountId: null };
}

/** 1. Actionable SaaS Control Center Inbox (Control D1 metadata only). */
export async function getSaasInbox(
  db: D1DatabaseLike | null | undefined,
  sessionToken: unknown,
  {
    nowMs = Date.now(),
    demoDb = null,
    adminSubject = '',
  }: {
    readonly nowMs?: number;
    readonly demoDb?: D1DatabaseLike | null;
    readonly adminSubject?: string;
  } = {},
): Promise<Record<string, unknown>> {
  if (typeof db?.prepare !== 'function') return { status: 'unavailable' };
  const admin = await requirePlatformSaasAdmin(db, sessionToken);
  if (!admin) return { status: 'denied' };
  const ts = parseTimestampMs(nowMs) ?? Date.now();
  const soonThresholdMs = ts + 7 * DAY_MS;

  const pendingSignups = await db
    .prepare("SELECT COUNT(*) AS n FROM platform_signup_requests WHERE status = 'PENDING'")
    .first<CountRow>();
  const pendingPayments = await db
    .prepare("SELECT COUNT(*) AS n FROM saas_payments WHERE status = 'VERIFICATION_PENDING'")
    .first<CountRow>();
  const pendingRefunds = await db
    .prepare("SELECT COUNT(*) AS n FROM saas_refunds WHERE status = 'REQUESTED'")
    .first<CountRow>();
  const expiringSubs = await db
    .prepare(`
      SELECT COUNT(*) AS n FROM saas_subscriptions
      WHERE status IN ('GRACE', 'PAST_DUE', 'EXPIRED')
         OR (status IN ('TRIAL', 'ACTIVE') AND ends_at_ms IS NOT NULL AND ends_at_ms <= ?)
    `)
    .bind(soonThresholdMs)
    .first<CountRow>();
  const pendingSupportRequests = await db
    .prepare(`
      SELECT COUNT(*) AS n FROM saas_support_access_requests
      WHERE status = 'PENDING' AND request_expires_at_ms > ?
    `)
    .bind(ts)
    .first<CountRow>();
  const activeSupportSessions = await db
    .prepare(`
      SELECT COUNT(*) AS n FROM saas_support_sessions
      WHERE ended_at_ms IS NULL AND expires_at_ms > ?
    `)
    .bind(ts)
    .first<CountRow>();

  const recentPayments = await db
    .prepare(`
      SELECT * FROM saas_payments
      WHERE status = 'VERIFICATION_PENDING'
      ORDER BY created_at_ms ASC LIMIT 10
    `)
    .all<PaymentRow>();

  let newDemoLeads = 0;
  let dueFollowups = 0;
  let unreadNotifications = 0;
  let recentDemoLeads: readonly unknown[] = [];
  let dueFollowupLeads: readonly unknown[] = [];

  if (await hasCrmTables(db)) {
    const resolvedSubject = adminSubject.trim() || admin.subject;
    const notifRes = await listAdminNotifications(db, {
      adminSubject: resolvedSubject,
      demoDb,
      skipAutoSync: true,
      limit: 10,
      nowMs: ts,
    });
    unreadNotifications = Number(notifRes.unreadCount ?? 0);

    const demoList = await listCrmLeads(db, sessionToken, {
      source: 'DEMO',
      limit: 5,
      skipAutoSync: true,
      demoDb,
      nowMs: ts,
    });
    if (demoList.status === 'ok') {
      const c = demoList.counts as Record<string, number> | undefined;
      newDemoLeads = Number(c?.demoActive ?? 0) + Number(c?.newLead ?? 0);
      dueFollowups = Number(c?.dueFollowups ?? 0);
      recentDemoLeads = Array.isArray(demoList.leads) ? demoList.leads : [];
    }

    const dueList = await listCrmLeads(db, sessionToken, {
      followupFilter: 'OVERDUE',
      limit: 5,
      skipAutoSync: true,
      demoDb,
      nowMs: ts,
    });
    const todayList = await listCrmLeads(db, sessionToken, {
      followupFilter: 'DUE_TODAY',
      limit: 5,
      skipAutoSync: true,
      demoDb,
      nowMs: ts,
    });
    const combinedDue = [
      ...(Array.isArray(dueList.leads) ? dueList.leads : []),
      ...(Array.isArray(todayList.leads) ? todayList.leads : []),
    ];
    dueFollowupLeads = combinedDue.slice(0, 5);
  }

  return {
    status: 'ok',
    counts: {
      pendingSignups: Number(pendingSignups?.n ?? 0),
      pendingPayments: Number(pendingPayments?.n ?? 0),
      pendingRefunds: Number(pendingRefunds?.n ?? 0),
      expiringSubscriptions: Number(expiringSubs?.n ?? 0),
      pendingSupportRequests: Number(pendingSupportRequests?.n ?? 0),
      activeSupportSessions: Number(activeSupportSessions?.n ?? 0),
      newDemoLeads,
      dueFollowups,
      unreadNotifications,
    },
    pendingPayments: (recentPayments?.results || []).map(mapPaymentRow),
    recentDemoLeads,
    dueFollowupLeads,
  };
}

/** 2. List all shops with Control D1 billing/security/subscription metadata. */
export async function listSaasShops(
  db: D1DatabaseLike | null | undefined,
  sessionToken: unknown,
  {
    search = '',
    statusFilter = 'ALL',
    lifecycleFilter = 'ACTIVE',
    pilotShopId = '',
    pilotD1Id = '',
    limit = 50,
  }: {
    readonly search?: unknown;
    readonly statusFilter?: unknown;
    readonly lifecycleFilter?: unknown;
    readonly pilotShopId?: unknown;
    readonly pilotD1Id?: unknown;
    readonly limit?: unknown;
  } = {},
): Promise<Record<string, unknown>> {
  if (typeof db?.prepare !== 'function') return { status: 'unavailable' };
  const admin = await requirePlatformSaasAdmin(db, sessionToken);
  if (!admin) return { status: 'denied' };

  const safeLimit = parseSafeLimit(limit, 50, 200);
  const cleanSearch = typeof search === 'string' ? search.trim().toLowerCase().slice(0, 100) : '';
  const filter = typeof statusFilter === 'string' ? statusFilter.trim().toUpperCase() : 'ALL';
  const lcFilter = typeof lifecycleFilter === 'string' ? lifecycleFilter.trim().toUpperCase() : 'ACTIVE';
  const hasLifecycle = await hasLifecycleTable(db);
  const hasAccountControls = await hasShopAccountControlsTable(db);

  const clauses: string[] = [];
  const binds: unknown[] = [];
  if (cleanSearch) {
    const escapedSearch = cleanSearch
      .replaceAll('\\', '\\\\')
      .replaceAll('%', '\\%')
      .replaceAll('_', '\\_');
    const likePattern = `%${escapedSearch}%`;
    clauses.push(
      "(LOWER(r.display_name) LIKE ? ESCAPE '\\' OR LOWER(COALESCE(oa.primary_email, '')) LIKE ? ESCAPE '\\' OR LOWER(r.shop_id) LIKE ? ESCAPE '\\')",
    );
    binds.push(likePattern, likePattern, likePattern);
  }
  if (filter && filter !== 'ALL') {
    if (filter === 'PLAN_FROZEN') {
      clauses.push("COALESCE(bs.billing_state, 'ACTIVE') = 'PLAN_FROZEN'");
    } else if (filter === 'SECURITY_FROZEN') {
      clauses.push('oa_acc.enabled = 0');
    } else if (filter === 'PAID') {
      clauses.push("COALESCE(sub.status, 'TRIAL') = 'ACTIVE'");
    } else if (filter === 'BLOCKED_OR_SUSPENDED') {
      if (hasAccountControls) {
        clauses.push("(COALESCE(ac.signin_blocked, 0) = 1 OR COALESCE(ac.suspended, 0) = 1 OR COALESCE(sub.status, 'TRIAL') = 'SUSPENDED' OR oa_acc.enabled = 0)");
      } else {
        clauses.push("(COALESCE(sub.status, 'TRIAL') = 'SUSPENDED' OR oa_acc.enabled = 0)");
      }
    } else if (SUBSCRIPTION_STATUSES.has(filter)) {
      clauses.push("COALESCE(sub.status, 'TRIAL') = ?");
      binds.push(filter);
    }
  }
  if (hasLifecycle) {
    if (lcFilter === 'DELETED') {
      clauses.push("lc.state IN ('SOFT_DELETED', 'PURGED')");
    } else if (lcFilter !== 'ALL') {
      clauses.push("COALESCE(lc.state, 'ACTIVE') = 'ACTIVE'");
    }
  }
  const whereSql = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';

  const res = await db
    .prepare(`
      SELECT
        r.shop_id,
        r.display_name,
        r.created_at_ms,
        bs.owner_account_id,
        oa.primary_email,
        bs.billing_state,
        bs.legacy_full_access,
        bs.frozen_reason,
        sub.plan_code,
        sub.status AS subscription_status,
        sub.starts_at_ms,
        sub.ends_at_ms,
        sub.grace_ends_at_ms,
        sub.expiry_note,
        p.max_shops,
        p.max_users,
        oa_acc.enabled AS owner_access_enabled,
        prov.stage AS provisioning_stage,
        prov.binding_key,
        prov.database_id AS prov_database_id,
        b.database_id AS bound_database_id,
        ${hasLifecycle ? "COALESCE(lc.state, 'ACTIVE') AS lifecycle_state, lc.deleted_at_ms, lc.purged_at_ms," : "'ACTIVE' AS lifecycle_state, NULL AS deleted_at_ms, NULL AS purged_at_ms,"}
        ${hasAccountControls ? "COALESCE(ac.signin_blocked, 0) AS signin_blocked, COALESCE(ac.signin_block_reason, '') AS signin_block_reason, COALESCE(ac.suspended, 0) AS suspended, COALESCE(ac.suspend_reason, '') AS suspend_reason, COALESCE(ac.sessions_revoked_before_ms, 0) AS sessions_revoked_before_ms," : "0 AS signin_blocked, '' AS signin_block_reason, 0 AS suspended, '' AS suspend_reason, 0 AS sessions_revoked_before_ms,"}
        (SELECT COALESCE(
           (SELECT idn.mobile_key FROM platform_owner_identities idn WHERE idn.shop_id = r.shop_id AND idn.mobile_key IS NOT NULL ORDER BY idn.created_at_ms DESC LIMIT 1),
           (SELECT sr.mobile_key FROM platform_signup_requests sr WHERE sr.shop_id = r.shop_id ORDER BY sr.created_at_ms DESC LIMIT 1)
        )) AS mobile_key
      FROM platform_shop_reservations r
      LEFT JOIN saas_shop_billing_state bs ON bs.shop_id = r.shop_id
      LEFT JOIN saas_owner_accounts oa ON oa.owner_account_id = bs.owner_account_id
      LEFT JOIN saas_subscriptions sub ON sub.owner_account_id = bs.owner_account_id
      LEFT JOIN saas_plans p ON p.code = sub.plan_code
      LEFT JOIN platform_shop_owner_access oa_acc ON oa_acc.shop_id = r.shop_id
      LEFT JOIN platform_shop_provisioning prov ON prov.shop_id = r.shop_id
      LEFT JOIN platform_shop_bindings b ON b.shop_id = r.shop_id
      ${hasLifecycle ? 'LEFT JOIN saas_shop_lifecycle lc ON lc.shop_id = r.shop_id' : ''}
      ${hasAccountControls ? 'LEFT JOIN saas_shop_account_controls ac ON ac.shop_id = r.shop_id' : ''}
      ${whereSql}
      ORDER BY r.created_at_ms DESC
      LIMIT ?
    `)
    .bind(...binds, safeLimit)
    .all<ShopListRow>();

  const shops = (res?.results || []).map((row) => {
    const lcState = (row.lifecycle_state || 'ACTIVE') as ShopLifecycleState;
    const isPilot = isPilotShopTarget({
      shopId: row.shop_id,
      databaseId: row.bound_database_id || row.prov_database_id || null,
      bindingKey: row.binding_key,
      pilotShopId,
      pilotD1Id,
    });
    return {
      shopId: row.shop_id,
      businessName: row.display_name,
      createdAtMs: Number(row.created_at_ms),
      ownerAccountId: row.owner_account_id,
      ownerEmail: row.primary_email || '',
      mobileKey: row.mobile_key ?? null,
      billingState: row.billing_state || 'ACTIVE',
      legacyFullAccess: Number(row.legacy_full_access ?? 0) === 1,
      frozenReason: row.frozen_reason || '',
      planCode: row.plan_code || 'FREE',
      subscriptionStatus: row.subscription_status || 'TRIAL',
      startsAtMs: row.starts_at_ms != null ? Number(row.starts_at_ms) : null,
      endsAtMs: row.ends_at_ms != null ? Number(row.ends_at_ms) : null,
      graceEndsAtMs: row.grace_ends_at_ms != null ? Number(row.grace_ends_at_ms) : null,
      expiryNote: row.expiry_note || '',
      maxShops: row.max_shops != null ? Number(row.max_shops) : 1,
      maxUsers: row.max_users != null ? Number(row.max_users) : 1,
      securityFrozen: row.owner_access_enabled != null && Number(row.owner_access_enabled) === 0,
      signinBlocked: Number(row.signin_blocked ?? 0) === 1,
      signinBlockReason: row.signin_block_reason || '',
      suspended: Number(row.suspended ?? 0) === 1 || row.subscription_status === 'SUSPENDED',
      suspendReason: row.suspend_reason || '',
      sessionsRevokedBeforeMs: Number(row.sessions_revoked_before_ms ?? 0),
      provisioningStage: row.provisioning_stage || null,
      bindingKey: row.binding_key || null,
      bound: Boolean(row.bound_database_id),
      lifecycleState: lcState,
      deletedAtMs: row.deleted_at_ms != null ? Number(row.deleted_at_ms) : null,
      purgedAtMs: row.purged_at_ms != null ? Number(row.purged_at_ms) : null,
      isPilotShop: isPilot,
    };
  });

  return { status: 'ok', shops };
}

/** 3. Shop Drawer detail — strictly Control D1 metadata only (never queries Shop D1). */
export async function getSaasShopDetail(
  db: D1DatabaseLike | null | undefined,
  sessionToken: unknown,
  {
    shopId,
    pilotShopId = '',
    pilotD1Id = '',
    nowMs = Date.now(),
  }: {
    readonly shopId?: unknown;
    readonly pilotShopId?: unknown;
    readonly pilotD1Id?: unknown;
    readonly nowMs?: number;
  } = {},
): Promise<Record<string, unknown>> {
  if (typeof db?.prepare !== 'function') return { status: 'unavailable' };
  const admin = await requirePlatformSaasAdmin(db, sessionToken);
  if (!admin) return { status: 'denied' };
  if (!isUuid(shopId)) return { status: 'invalid', message: 'Valid shopId (UUID) is required.' };
  const ts = parseTimestampMs(nowMs) ?? Date.now();
  const hasLifecycle = await hasLifecycleTable(db);

  const row = await db
    .prepare(`
      SELECT
        r.shop_id,
        r.display_name,
        r.created_at_ms,
        bs.owner_account_id,
        oa.primary_email,
        bs.billing_state,
        bs.legacy_full_access,
        bs.frozen_reason,
        sub.plan_code,
        sub.status AS subscription_status,
        sub.starts_at_ms,
        sub.ends_at_ms,
        sub.grace_ends_at_ms,
        sub.expiry_note,
        p.max_shops,
        p.max_users,
        oa_acc.enabled AS owner_access_enabled,
        prov.stage AS provisioning_stage,
        prov.binding_key,
        prov.database_id AS prov_database_id,
        b.database_id AS bound_database_id,
        ${
          hasLifecycle
            ? "COALESCE(lc.state, 'ACTIVE') AS lifecycle_state, lc.deleted_at_ms, lc.deleted_by_subject, lc.delete_reason, lc.restored_at_ms, lc.purged_at_ms, lc.purged_by_subject, lc.purge_reason, lc.released_binding_key,"
            : "'ACTIVE' AS lifecycle_state, NULL AS deleted_at_ms, NULL AS deleted_by_subject, '' AS delete_reason, NULL AS restored_at_ms, NULL AS purged_at_ms, NULL AS purged_by_subject, '' AS purge_reason, NULL AS released_binding_key,"
        }
        (SELECT COALESCE(
           (SELECT idn.mobile_key FROM platform_owner_identities idn WHERE idn.shop_id = r.shop_id AND idn.mobile_key IS NOT NULL ORDER BY idn.created_at_ms DESC LIMIT 1),
           (SELECT sr.mobile_key FROM platform_signup_requests sr WHERE sr.shop_id = r.shop_id ORDER BY sr.created_at_ms DESC LIMIT 1)
        )) AS mobile_key
      FROM platform_shop_reservations r
      LEFT JOIN saas_shop_billing_state bs ON bs.shop_id = r.shop_id
      LEFT JOIN saas_owner_accounts oa ON oa.owner_account_id = bs.owner_account_id
      LEFT JOIN saas_subscriptions sub ON sub.owner_account_id = bs.owner_account_id
      LEFT JOIN saas_plans p ON p.code = sub.plan_code
      LEFT JOIN platform_shop_owner_access oa_acc ON oa_acc.shop_id = r.shop_id
      LEFT JOIN platform_shop_provisioning prov ON prov.shop_id = r.shop_id
      LEFT JOIN platform_shop_bindings b ON b.shop_id = r.shop_id
      ${hasLifecycle ? 'LEFT JOIN saas_shop_lifecycle lc ON lc.shop_id = r.shop_id' : ''}
      WHERE r.shop_id = ?
      LIMIT 1
    `)
    .bind(shopId)
    .first<ShopListRow>();

  if (!row) return { status: 'not-found', message: 'Shop not found.' };

  const ownerAccountId = row.owner_account_id;
  let ownerAccount: Record<string, unknown> | null = null;
  let siblingShops: readonly Record<string, unknown>[] = [];
  let smsBalance = 0;
  let recentInvoices: readonly Record<string, unknown>[] = [];
  let recentPayments: readonly Record<string, unknown>[] = [];

  if (ownerAccountId) {
    const oaRow = await db
      .prepare('SELECT * FROM saas_owner_accounts WHERE owner_account_id = ? LIMIT 1')
      .bind(ownerAccountId)
      .first<OwnerAccountRow>();
    if (oaRow) {
      ownerAccount = {
        ownerAccountId: oaRow.owner_account_id,
        primaryEmail: oaRow.primary_email,
        displayName: oaRow.display_name,
        createdAtMs: Number(oaRow.created_at_ms),
        updatedAtMs: Number(oaRow.updated_at_ms),
      };
    }

    const sibRes = await db
      .prepare(`
        SELECT bs.shop_id AS shopId, r.display_name AS businessName, bs.billing_state AS billingState,
               bs.legacy_full_access AS legacyFullAccess
        FROM saas_shop_billing_state bs
        JOIN platform_shop_reservations r ON r.shop_id = bs.shop_id
        WHERE bs.owner_account_id = ?
        ORDER BY r.created_at_ms ASC
      `)
      .bind(ownerAccountId)
      .all<Record<string, unknown>>();
    siblingShops = (sibRes?.results || []).map((s) => ({
      shopId: String(s.shopId ?? ''),
      businessName: String(s.businessName ?? ''),
      billingState: String(s.billingState ?? 'ACTIVE'),
      legacyFullAccess: Number(s.legacyFullAccess ?? 0) === 1,
    }));

    const balRow = await db
      .prepare(`
        SELECT COALESCE(SUM(delta_credits), 0) AS balance
        FROM saas_sms_ledger
        WHERE owner_account_id = ?
      `)
      .bind(ownerAccountId)
      .first<{ readonly balance?: number }>();
    smsBalance = Number(balRow?.balance ?? 0);

    const invRes = await db
      .prepare(`
        SELECT * FROM saas_invoices
        WHERE owner_account_id = ?
        ORDER BY created_at_ms DESC LIMIT 20
      `)
      .bind(ownerAccountId)
      .all<InvoiceRow>();
    recentInvoices = (invRes?.results || []).map(mapInvoiceRow);

    const payRes = await db
      .prepare(`
        SELECT * FROM saas_payments
        WHERE owner_account_id = ?
        ORDER BY created_at_ms DESC LIMIT 20
      `)
      .bind(ownerAccountId)
      .all<PaymentRow>();
    recentPayments = (payRes?.results || []).map(mapPaymentRow);
  }

  const grantsRes = await db
    .prepare(`
      SELECT g.feature_key, g.enabled, g.grant_type, g.expires_at_ms,
             q.usage_limit, COALESCE(q.usage_used, 0) AS usage_used,
             COALESCE(q.usage_period, 'NONE') AS usage_period,
             COALESCE(q.usage_period_key, '') AS usage_period_key,
             g.reason, g.granted_by, g.updated_at_ms
      FROM platform_shop_feature_grants g
      LEFT JOIN saas_shop_feature_quotas q
        ON q.shop_id = g.shop_id AND q.feature_key = g.feature_key
      WHERE g.shop_id = ?
      ORDER BY g.feature_key ASC
    `)
    .bind(shopId)
    .all<Record<string, unknown>>();

  const featureGrants = (grantsRes?.results || []).map((g) => {
    const exp = g.expires_at_ms != null ? Number(g.expires_at_ms) : null;
    return {
      featureKey: String(g.feature_key ?? ''),
      enabled: Number(g.enabled ?? 0) === 1,
      active: Number(g.enabled ?? 0) === 1 && (exp === null || exp > ts),
      grantType: String(g.grant_type ?? 'GRANT'),
      expiresAtMs: exp,
      usageLimit: g.usage_limit != null ? Number(g.usage_limit) : null,
      usageUsed: Number(g.usage_used ?? 0),
      usagePeriod: String(g.usage_period ?? 'NONE'),
      usagePeriodKey: String(g.usage_period_key ?? ''),
      reason: String(g.reason ?? ''),
      grantedBy: String(g.granted_by ?? ''),
      updatedAtMs: Number(g.updated_at_ms ?? 0),
    };
  });

  const planRow = row.plan_code
    ? await db
        .prepare('SELECT * FROM saas_plans WHERE code = ? LIMIT 1')
        .bind(row.plan_code)
        .first<PlanRow>()
    : null;

  const lcState = (row.lifecycle_state || 'ACTIVE') as ShopLifecycleState;
  const isPilot = isPilotShopTarget({
    shopId: row.shop_id,
    databaseId: row.bound_database_id || row.prov_database_id || null,
    bindingKey: row.binding_key,
    pilotShopId,
    pilotD1Id,
  });
  const deleteWarnings = await computeShopDeleteWarnings(db, shopId, ownerAccountId);

  let crmLeadRow: {
    readonly lead_id: string;
    readonly stage: string;
    readonly owner_name: string;
    readonly whatsapp_number: string;
    readonly district: string;
    readonly next_followup_at_ms: number | null;
    readonly last_contacted_at_ms: number | null;
    readonly last_contact_channel: string | null;
    readonly mobile_key: string | null;
    readonly gmail: string | null;
  } | null = null;
  if (await hasCrmTables(db)) {
    const emailLower = (row.primary_email || '').trim().toLowerCase();
    const canonicalLocal = emailLower.includes('@')
      ? `${emailLower.slice(0, emailLower.indexOf('@')).replaceAll('.', '')}@gmail.com`
      : null;
    crmLeadRow = await db
      .prepare(`
        SELECT
          lead_id, stage, owner_name, whatsapp_number, district,
          next_followup_at_ms, last_contacted_at_ms, last_contact_channel,
          mobile_key, gmail
        FROM saas_crm_leads
        WHERE shop_id = ?
           OR (? IS NOT NULL AND canonical_gmail = ?)
           OR (? IS NOT NULL AND mobile_key = ?)
        ORDER BY updated_at_ms DESC
        LIMIT 1
      `)
      .bind(shopId, canonicalLocal, canonicalLocal, row.mobile_key ?? null, row.mobile_key ?? null)
      .first();
  }

  const accountControl = await getShopAccountControlState(db, shopId);

  return {
    status: 'ok',
    shop: {
      shopId: row.shop_id,
      businessName: row.display_name,
      createdAtMs: Number(row.created_at_ms),
      billingState: row.billing_state || 'ACTIVE',
      legacyFullAccess: Number(row.legacy_full_access ?? 0) === 1,
      frozenReason: row.frozen_reason || '',
      securityFrozen: row.owner_access_enabled != null && Number(row.owner_access_enabled) === 0,
      signinBlocked: accountControl.signinBlocked,
      suspended: accountControl.suspended || row.subscription_status === 'SUSPENDED',
      provisioningStage: row.provisioning_stage || null,
      bindingKey: row.binding_key || null,
      bound: Boolean(row.bound_database_id),
    },
    accountControl,
    ownerAccount,
    siblingShops,
    subscription: {
      ownerAccountId,
      planCode: row.plan_code || 'FREE',
      planName: planRow?.name || row.plan_code || 'Free',
      maxShops: planRow ? Number(planRow.max_shops) : 1,
      maxUsers: planRow ? Number(planRow.max_users) : 1,
      features: planRow ? safeJsonParse<string[]>(planRow.features_json, []) : [],
      status: row.subscription_status || 'TRIAL',
      startsAtMs: row.starts_at_ms != null ? Number(row.starts_at_ms) : null,
      endsAtMs: row.ends_at_ms != null ? Number(row.ends_at_ms) : null,
      graceEndsAtMs: row.grace_ends_at_ms != null ? Number(row.grace_ends_at_ms) : null,
      expiryNote: row.expiry_note || '',
    },
    featureGrants,
    smsBalance,
    recentInvoices,
    recentPayments,
    lifecycle: {
      state: lcState,
      deletedAtMs: row.deleted_at_ms != null ? Number(row.deleted_at_ms) : null,
      deletedBy: row.deleted_by_subject ?? null,
      deleteReason: row.delete_reason || '',
      restoredAtMs: row.restored_at_ms != null ? Number(row.restored_at_ms) : null,
      purgedAtMs: row.purged_at_ms != null ? Number(row.purged_at_ms) : null,
      purgedBy: row.purged_by_subject ?? null,
      purgeReason: row.purge_reason || '',
      releasedBindingKey: row.released_binding_key ?? null,
      isPilotShop: isPilot,
      canSoftDelete: lcState === 'ACTIVE',
      canRestore: lcState === 'SOFT_DELETED',
      canPurge: lcState === 'SOFT_DELETED' && !isPilot,
    },
    deleteWarnings,
    contact: {
      gmail: row.primary_email || crmLeadRow?.gmail || '',
      mobileKey: row.mobile_key ?? crmLeadRow?.mobile_key ?? null,
      whatsappNumber: crmLeadRow?.whatsapp_number || row.mobile_key || null,
      ownerName: crmLeadRow?.owner_name || String(ownerAccount?.displayName ?? ''),
      district: crmLeadRow?.district || '',
      crmLeadId: crmLeadRow?.lead_id ?? null,
      crmStage: crmLeadRow?.stage ?? null,
      nextFollowupAtMs: crmLeadRow?.next_followup_at_ms != null ? Number(crmLeadRow.next_followup_at_ms) : null,
      lastContactedAtMs: crmLeadRow?.last_contacted_at_ms != null ? Number(crmLeadRow.last_contacted_at_ms) : null,
      lastContactChannel: crmLeadRow?.last_contact_channel ?? null,
    },
  };
}

/** 4. Super Admin subscription & per-shop billing_state update (atomic + audited). */
export async function updateSaasSubscription(
  db: D1DatabaseLike | null | undefined,
  sessionToken: unknown,
  {
    ownerAccountId,
    shopId,
    planCode,
    status,
    addDays,
    endsAtMs,
    graceEndsAtMs,
    expiryNote = '',
    billingState,
    frozenReason = '',
    reason = 'Subscription updated by Super Admin',
    nowMs = Date.now(),
  }: Record<string, unknown> = {},
): Promise<Record<string, unknown>> {
  if (typeof db?.prepare !== 'function' || typeof db?.batch !== 'function') {
    return { status: 'unavailable' };
  }
  const admin = await requirePlatformSaasAdmin(db, sessionToken);
  if (!admin) return { status: 'denied' };

  const ts = parseTimestampMs(nowMs) ?? Date.now();
  if (shopId !== undefined && shopId !== null && shopId !== '' && !isUuid(shopId)) {
    return { status: 'invalid', message: 'shopId must be a valid UUID.' };
  }
  const resolved = await resolveOwnerAccountId(db, ownerAccountId, shopId);
  if (resolved.mismatch) {
    return { status: 'invalid', code: 'SHOP_OWNER_MISMATCH', message: 'shopId does not belong to ownerAccountId.' };
  }
  const resolvedOwnerId = resolved.ownerAccountId;
  if (!resolvedOwnerId) {
    return { status: 'not-found', message: 'Owner account not found.' };
  }

  const existingSub = await db
    .prepare('SELECT * FROM saas_subscriptions WHERE owner_account_id = ? LIMIT 1')
    .bind(resolvedOwnerId)
    .first<Record<string, unknown>>();

  const nextPlanCode =
    typeof planCode === 'string' && planCode.trim()
      ? planCode.trim().toUpperCase()
      : String(existingSub?.plan_code || 'FREE');
  if (!PLAN_CODE_RE.test(nextPlanCode)) {
    return { status: 'invalid', message: 'Valid planCode is required.' };
  }
  const planExists = await db
    .prepare('SELECT code FROM saas_plans WHERE code = ? LIMIT 1')
    .bind(nextPlanCode)
    .first<{ readonly code?: string }>();
  if (!planExists?.code) {
    return { status: 'not-found', message: `Plan ${nextPlanCode} not found.` };
  }

  const nextStatus =
    typeof status === 'string' && status.trim()
      ? status.trim().toUpperCase()
      : String(existingSub?.status || 'ACTIVE');
  if (!SUBSCRIPTION_STATUSES.has(nextStatus)) {
    return { status: 'invalid', message: 'Invalid subscription status.' };
  }

  const cleanNote = cleanText(expiryNote, 0, 250);
  const cleanReason = cleanText(reason, 1, 250);
  if (cleanNote === null || cleanReason === null) {
    return { status: 'invalid', message: 'Invalid expiryNote or reason.' };
  }

  let nextEndsAtMs: number | null =
    existingSub?.ends_at_ms != null ? Number(existingSub.ends_at_ms) : null;
  if (addDays !== undefined && addDays !== null && addDays !== '') {
    const daysInt = parseIntInRange(addDays, 1, 3650);
    if (daysInt === null) {
      return { status: 'invalid', message: 'addDays must be an integer between 1 and 3650.' };
    }
    const base = nextEndsAtMs !== null && nextEndsAtMs > ts ? nextEndsAtMs : ts;
    nextEndsAtMs = base + daysInt * DAY_MS;
  } else if (endsAtMs !== undefined) {
    if (endsAtMs === null) {
      nextEndsAtMs = null;
    } else {
      const parsedEnd = parseTimestampMs(endsAtMs);
      if (parsedEnd === null) return { status: 'invalid', message: 'endsAtMs must be a positive epoch ms or null.' };
      nextEndsAtMs = parsedEnd;
    }
  }

  let nextGraceEndsAtMs: number | null =
    existingSub?.grace_ends_at_ms != null ? Number(existingSub.grace_ends_at_ms) : null;
  if (graceEndsAtMs !== undefined) {
    if (graceEndsAtMs === null) {
      nextGraceEndsAtMs = null;
    } else {
      const parsedGrace = parseTimestampMs(graceEndsAtMs);
      if (parsedGrace === null) return { status: 'invalid', message: 'graceEndsAtMs must be a positive epoch ms or null.' };
      nextGraceEndsAtMs = parsedGrace;
    }
  }

  let nextBillingState: string | null = null;
  const cleanFrozenReason = cleanText(frozenReason, 0, 250);
  if (cleanFrozenReason === null) return { status: 'invalid', message: 'Invalid frozenReason.' };
  if (billingState !== undefined && billingState !== null && billingState !== '') {
    if (typeof billingState !== 'string' || !SHOP_BILLING_STATES.has(billingState.trim().toUpperCase())) {
      return { status: 'invalid', message: 'billingState must be ACTIVE or PLAN_FROZEN.' };
    }
    if (!isUuid(shopId)) {
      return { status: 'invalid', message: 'shopId is required when updating billingState.' };
    }
    nextBillingState = billingState.trim().toUpperCase();
  }

  const h = admin.sessionHash;
  const auditId = crypto.randomUUID();
  const startsAtMs = existingSub?.starts_at_ms != null ? Number(existingSub.starts_at_ms) : ts;
  const stmts: D1PreparedStatementLike[] = [
    db
      .prepare(`
        INSERT INTO saas_subscriptions(
          owner_account_id, plan_code, status, starts_at_ms, ends_at_ms, grace_ends_at_ms, expiry_note, updated_at_ms
        )
        SELECT ?, ?, ?, ?, ?, ?, ?, ? ${admin.fromSql}
        ON CONFLICT(owner_account_id) DO UPDATE SET
          plan_code = excluded.plan_code,
          status = excluded.status,
          ends_at_ms = excluded.ends_at_ms,
          grace_ends_at_ms = excluded.grace_ends_at_ms,
          expiry_note = excluded.expiry_note,
          updated_at_ms = excluded.updated_at_ms
        WHERE ${admin.existsSql}
      `)
      .bind(resolvedOwnerId, nextPlanCode, nextStatus, startsAtMs, nextEndsAtMs, nextGraceEndsAtMs, cleanNote, ts, h, h),
  ];

  if (nextBillingState && isUuid(shopId)) {
    stmts.push(
      db
        .prepare(`
          UPDATE saas_shop_billing_state
          SET billing_state = ?, frozen_reason = ?, updated_at_ms = ?
          WHERE shop_id = ? AND owner_account_id = ? AND ${admin.existsSql}
        `)
        .bind(nextBillingState, nextBillingState === 'PLAN_FROZEN' ? cleanFrozenReason : '', ts, shopId, resolvedOwnerId, h),
    );
  }

  const auditIdx = stmts.length;
  stmts.push(
    db
      .prepare(`
        INSERT INTO saas_audit_log(
          id, actor_type, actor_id, owner_account_id, shop_id, action, target_type, target_id, details_json, created_at_ms
        )
        SELECT ?, 'ADMIN', f.subject, ?, ?, 'SUBSCRIPTION_UPDATED', 'SUBSCRIPTION', ?, ?, ? ${admin.fromSql}
        RETURNING id
      `)
      .bind(
        auditId,
        resolvedOwnerId,
        isUuid(shopId) ? shopId : null,
        resolvedOwnerId,
        JSON.stringify({
          planCode: nextPlanCode,
          status: nextStatus,
          endsAtMs: nextEndsAtMs,
          graceEndsAtMs: nextGraceEndsAtMs,
          billingState: nextBillingState,
          reason: cleanReason,
        }),
        ts,
        h,
      ),
  );

  const results = await db.batch<D1QueryResultLike>(stmts);
  if (results[auditIdx]?.results?.length !== 1) return { status: 'denied' };

  return {
    status: 'ok',
    subscription: {
      ownerAccountId: resolvedOwnerId,
      planCode: nextPlanCode,
      status: nextStatus,
      startsAtMs,
      endsAtMs: nextEndsAtMs,
      graceEndsAtMs: nextGraceEndsAtMs,
      expiryNote: cleanNote,
      updatedAtMs: ts,
    },
    ...(nextBillingState ? { billingState: nextBillingState } : {}),
    auditId,
  };
}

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

async function hasPlanQuotasTable(db: D1DatabaseLike): Promise<boolean> {
  try {
    const row = await db
      .prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = 'saas_plan_quotas' LIMIT 1")
      .first<{ readonly ok?: number }>();
    return Boolean(row?.ok);
  } catch {
    return false;
  }
}

function parseNullableQuotaInt(value: unknown, min: number, max: number): number | null | undefined {
  if (value === undefined) return undefined;
  if (value === null || value === '') return null;
  const n = typeof value === 'number' ? value : Number(String(value).trim());
  if (!Number.isSafeInteger(n) || n < min || n > max) return undefined;
  return n;
}

/** 5. List SaaS Plans, Addons & Offers. */
export async function listSaasCatalog(
  db: D1DatabaseLike | null | undefined,
  sessionToken: unknown,
  { includeArchived = true }: { readonly includeArchived?: unknown } = {},
): Promise<Record<string, unknown>> {
  if (typeof db?.prepare !== 'function') return { status: 'unavailable' };
  const admin = await requirePlatformSaasAdmin(db, sessionToken);
  if (!admin) return { status: 'denied' };

  const showAll = includeArchived !== false;
  const [hasDesc, hasQuotas] = await Promise.all([
    hasCatalogDescriptionsTable(db),
    hasPlanQuotasTable(db),
  ]);
  const quotaByPlan = new Map<
    string,
    { readonly maxBankAccounts: number | null; readonly maxStaff: number | null; readonly maxShops: number | null }
  >();
  if (hasQuotas) {
    const qRes = await db
      .prepare('SELECT plan_code, max_bank_accounts, max_staff, max_shops FROM saas_plan_quotas')
      .all<{
        readonly plan_code: string;
        readonly max_bank_accounts?: number | null;
        readonly max_staff?: number | null;
        readonly max_shops?: number | null;
      }>();
    for (const q of qRes?.results || []) {
      quotaByPlan.set(String(q.plan_code).toUpperCase(), {
        maxBankAccounts: q.max_bank_accounts == null ? null : Number(q.max_bank_accounts),
        maxStaff: q.max_staff == null ? null : Number(q.max_staff),
        maxShops: q.max_shops == null ? null : Number(q.max_shops),
      });
    }
  }
  const plansRes = hasDesc
    ? showAll
      ? await db
          .prepare(`
            SELECT p.*, COALESCE(d.description, '') AS description
            FROM saas_plans p
            LEFT JOIN saas_catalog_descriptions d ON d.entity = 'plan' AND d.code = p.code
            ORDER BY p.price_minor ASC, p.code ASC
          `)
          .all<PlanRow>()
      : await db
          .prepare(`
            SELECT p.*, COALESCE(d.description, '') AS description
            FROM saas_plans p
            LEFT JOIN saas_catalog_descriptions d ON d.entity = 'plan' AND d.code = p.code
            WHERE p.status = 'ACTIVE'
            ORDER BY p.price_minor ASC, p.code ASC
          `)
          .all<PlanRow>()
    : showAll
      ? await db.prepare('SELECT * FROM saas_plans ORDER BY price_minor ASC, code ASC').all<PlanRow>()
      : await db.prepare("SELECT * FROM saas_plans WHERE status = 'ACTIVE' ORDER BY price_minor ASC, code ASC").all<PlanRow>();
  const addonsRes = hasDesc
    ? showAll
      ? await db
          .prepare(`
            SELECT a.*, COALESCE(d.description, '') AS description
            FROM saas_addons a
            LEFT JOIN saas_catalog_descriptions d ON d.entity = 'addon' AND d.code = a.code
            ORDER BY a.price_minor ASC, a.code ASC
          `)
          .all<AddonRow>()
      : await db
          .prepare(`
            SELECT a.*, COALESCE(d.description, '') AS description
            FROM saas_addons a
            LEFT JOIN saas_catalog_descriptions d ON d.entity = 'addon' AND d.code = a.code
            WHERE a.status = 'ACTIVE'
            ORDER BY a.price_minor ASC, a.code ASC
          `)
          .all<AddonRow>()
    : showAll
      ? await db.prepare('SELECT * FROM saas_addons ORDER BY price_minor ASC, code ASC').all<AddonRow>()
      : await db.prepare("SELECT * FROM saas_addons WHERE status = 'ACTIVE' ORDER BY price_minor ASC, code ASC").all<AddonRow>();
  const offersRes = showAll
    ? await db.prepare('SELECT * FROM saas_offers ORDER BY created_at_ms DESC, code ASC').all<OfferRow>()
    : await db.prepare("SELECT * FROM saas_offers WHERE status = 'ACTIVE' ORDER BY created_at_ms DESC, code ASC").all<OfferRow>();

  return {
    status: 'ok',
    plans: (plansRes?.results || []).map((p) => ({
      id: p.id,
      code: p.code,
      name: p.name,
      description: typeof p.description === 'string' ? p.description : '',
      priceMinor: Number(p.price_minor),
      maxShops: Number(p.max_shops),
      maxUsers: Number(p.max_users),
      features: safeJsonParse<string[]>(p.features_json, []),
      ...(hasQuotas && quotaByPlan.has(String(p.code).toUpperCase())
        ? { quotas: quotaByPlan.get(String(p.code).toUpperCase()) }
        : {}),
      status: p.status,
      createdAtMs: Number(p.created_at_ms),
      updatedAtMs: Number(p.updated_at_ms),
    })),
    addons: (addonsRes?.results || []).map((a) => ({
      id: a.id,
      code: a.code,
      name: a.name,
      description: typeof a.description === 'string' ? a.description : '',
      kind: a.kind,
      priceMinor: Number(a.price_minor),
      payload: safeJsonParse<Record<string, unknown>>(a.payload_json, {}),
      status: a.status,
      createdAtMs: Number(a.created_at_ms),
      updatedAtMs: Number(a.updated_at_ms),
    })),
    offers: (offersRes?.results || []).map((o) => ({
      id: o.id,
      code: o.code,
      name: o.name,
      discountType: o.discount_type,
      discountValue: Number(o.discount_value),
      validFromMs: o.valid_from_ms != null ? Number(o.valid_from_ms) : null,
      validToMs: o.valid_to_ms != null ? Number(o.valid_to_ms) : null,
      maxRedemptions: o.max_redemptions != null ? Number(o.max_redemptions) : null,
      redemptionsCount: Number(o.redemptions_count),
      status: o.status,
      createdAtMs: Number(o.created_at_ms),
      updatedAtMs: Number(o.updated_at_ms),
    })),
  };
}

/** 6. Upsert a Plan, Addon, or Offer in the SaaS Catalog. */
export async function upsertSaasCatalogItem(
  db: D1DatabaseLike | null | undefined,
  sessionToken: unknown,
  input: Record<string, unknown> = {},
): Promise<Record<string, unknown>> {
  if (typeof db?.prepare !== 'function' || typeof db?.batch !== 'function') {
    return { status: 'unavailable' };
  }
  const admin = await requirePlatformSaasAdmin(db, sessionToken);
  if (!admin) return { status: 'denied' };

  const ts = parseTimestampMs(input.nowMs) ?? Date.now();
  const entity = typeof input.entity === 'string' ? input.entity.trim().toLowerCase() : '';
  const h = admin.sessionHash;
  const auditId = crypto.randomUUID();

  if (entity === 'plan') {
    const code = typeof input.code === 'string' ? input.code.trim().toUpperCase() : '';
    const name = cleanText(input.name, 1, 80);
    const hasDescriptionInput = input.description !== undefined;
    const description = hasDescriptionInput
      ? input.description === null
        ? ''
        : cleanText(input.description, 0, 240)
      : '';
    const priceMinor = parseIntInRange(input.priceMinor, 0, 100_000_000);
    const maxShops = parseIntInRange(input.maxShops ?? 1, 1, 100);
    const maxUsers = parseIntInRange(input.maxUsers ?? 1, 1, 500);
    const features = input.features === undefined ? [] : validateFeatureList(input.features);
    const itemStatus = typeof input.status === 'string' ? input.status.trim().toUpperCase() : 'ACTIVE';
    if (
      !PLAN_CODE_RE.test(code) ||
      !name ||
      description === null ||
      priceMinor === null ||
      maxShops === null ||
      maxUsers === null ||
      !features ||
      !CATALOG_STATUSES.has(itemStatus)
    ) {
      return { status: 'invalid', message: 'Invalid plan specification.' };
    }
    const id = `plan-${code.toLowerCase()}`;
    const [hasDesc, hasQuotas] = await Promise.all([
      hasCatalogDescriptionsTable(db),
      hasPlanQuotasTable(db),
    ]);
    const hasQuotaInput =
      input.maxBankAccounts !== undefined ||
      input.maxStaff !== undefined ||
      input.maxShopsQuota !== undefined;
    const quotaBank = parseNullableQuotaInt(input.maxBankAccounts, 0, 10000);
    const quotaStaff = parseNullableQuotaInt(input.maxStaff, 0, 10000);
    const quotaShops = parseNullableQuotaInt(input.maxShopsQuota, 1, 1000);
    if (
      (input.maxBankAccounts !== undefined && quotaBank === undefined) ||
      (input.maxStaff !== undefined && quotaStaff === undefined) ||
      (input.maxShopsQuota !== undefined && quotaShops === undefined)
    ) {
      return { status: 'invalid', message: 'Invalid plan quota values.' };
    }
    const stmts: D1PreparedStatementLike[] = [
      db
        .prepare(`
          INSERT INTO saas_plans(
            id, code, name, price_minor, max_shops, max_users, features_json, status, created_at_ms, updated_at_ms
          )
          SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ? ${admin.fromSql}
          ON CONFLICT(code) DO UPDATE SET
            name = excluded.name,
            price_minor = excluded.price_minor,
            max_shops = excluded.max_shops,
            max_users = excluded.max_users,
            features_json = excluded.features_json,
            status = excluded.status,
            updated_at_ms = excluded.updated_at_ms
          WHERE ${admin.existsSql}
        `)
        .bind(id, code, name, priceMinor, maxShops, maxUsers, JSON.stringify(features), itemStatus, ts, ts, h, h),
    ];
    if (hasQuotas && hasQuotaInput) {
      stmts.push(
        db
          .prepare(`
            INSERT INTO saas_plan_quotas(plan_code, max_bank_accounts, max_staff, max_shops, updated_at_ms)
            SELECT ?, ?, ?, ?, ? ${admin.fromSql}
            ON CONFLICT(plan_code) DO UPDATE SET
              max_bank_accounts = excluded.max_bank_accounts,
              max_staff = excluded.max_staff,
              max_shops = excluded.max_shops,
              updated_at_ms = excluded.updated_at_ms
            WHERE ${admin.existsSql}
          `)
          .bind(
            code,
            quotaBank === undefined ? null : quotaBank,
            quotaStaff === undefined ? Math.max(0, maxUsers - 1) : quotaStaff,
            quotaShops === undefined ? maxShops : quotaShops,
            ts,
            h,
            h,
          ),
      );
    }
    if (hasDesc && hasDescriptionInput) {
      stmts.push(
        db
          .prepare(`
            INSERT INTO saas_catalog_descriptions(entity, code, description, updated_at_ms)
            SELECT 'plan', ?, ?, ? ${admin.fromSql}
            ON CONFLICT(entity, code) DO UPDATE SET
              description = excluded.description,
              updated_at_ms = excluded.updated_at_ms
            WHERE ${admin.existsSql}
          `)
          .bind(code, description, ts, h, h),
      );
    }
    const auditIdx = stmts.length;
    stmts.push(
      db
        .prepare(`
          INSERT INTO saas_audit_log(
            id, actor_type, actor_id, owner_account_id, shop_id, action, target_type, target_id, details_json, created_at_ms
          )
          SELECT ?, 'ADMIN', f.subject, NULL, NULL, 'CATALOG_PLAN_UPSERT', 'PLAN', ?, ?, ? ${admin.fromSql}
          RETURNING id
        `)
        .bind(
          auditId,
          code,
          JSON.stringify({
            code,
            name,
            ...(hasDescriptionInput ? { description } : {}),
            priceMinor,
            maxShops,
            maxUsers,
            status: itemStatus,
          }),
          ts,
          h,
        ),
    );
    const results = await db.batch<D1QueryResultLike>(stmts);
    if (results[auditIdx]?.results?.length !== 1) return { status: 'denied' };
    let effectiveDescription = hasDesc && hasDescriptionInput ? description : '';
    if (hasDesc && !hasDescriptionInput) {
      const descRow = await db
        .prepare("SELECT description FROM saas_catalog_descriptions WHERE entity = 'plan' AND code = ? LIMIT 1")
        .bind(code)
        .first<{ readonly description?: string }>();
      effectiveDescription = typeof descRow?.description === 'string' ? descRow.description : '';
    }
    return {
      status: 'ok',
      entity: 'plan',
      item: {
        id,
        code,
        name,
        description: effectiveDescription,
        priceMinor,
        maxShops,
        maxUsers,
        features,
        status: itemStatus,
        updatedAtMs: ts,
      },
    };
  }

  if (entity === 'addon') {
    const code = typeof input.code === 'string' ? input.code.trim().toUpperCase() : '';
    const name = cleanText(input.name, 1, 80);
    const hasDescriptionInput = input.description !== undefined;
    const description = hasDescriptionInput
      ? input.description === null
        ? ''
        : cleanText(input.description, 0, 240)
      : '';
    const kind = typeof input.kind === 'string' ? input.kind.trim().toUpperCase() : '';
    const priceMinor = parseIntInRange(input.priceMinor, 0, 100_000_000);
    const payload = input.payload === undefined ? {} : isPlainObject(input.payload) ? input.payload : null;
    const itemStatus = typeof input.status === 'string' ? input.status.trim().toUpperCase() : 'ACTIVE';
    if (
      !CATALOG_CODE_RE.test(code) ||
      !name ||
      description === null ||
      !ADDON_KINDS.has(kind) ||
      priceMinor === null ||
      !payload ||
      !CATALOG_STATUSES.has(itemStatus)
    ) {
      return { status: 'invalid', message: 'Invalid addon specification.' };
    }
    const id = `addon-${code.toLowerCase()}`;
    const hasDesc = await hasCatalogDescriptionsTable(db);
    const stmts: D1PreparedStatementLike[] = [
      db
        .prepare(`
          INSERT INTO saas_addons(
            id, code, name, kind, price_minor, payload_json, status, created_at_ms, updated_at_ms
          )
          SELECT ?, ?, ?, ?, ?, ?, ?, ?, ? ${admin.fromSql}
          ON CONFLICT(code) DO UPDATE SET
            name = excluded.name,
            kind = excluded.kind,
            price_minor = excluded.price_minor,
            payload_json = excluded.payload_json,
            status = excluded.status,
            updated_at_ms = excluded.updated_at_ms
          WHERE ${admin.existsSql}
        `)
        .bind(id, code, name, kind, priceMinor, JSON.stringify(payload), itemStatus, ts, ts, h, h),
    ];
    if (hasDesc && hasDescriptionInput) {
      stmts.push(
        db
          .prepare(`
            INSERT INTO saas_catalog_descriptions(entity, code, description, updated_at_ms)
            SELECT 'addon', ?, ?, ? ${admin.fromSql}
            ON CONFLICT(entity, code) DO UPDATE SET
              description = excluded.description,
              updated_at_ms = excluded.updated_at_ms
            WHERE ${admin.existsSql}
          `)
          .bind(code, description, ts, h, h),
      );
    }
    const auditIdx = stmts.length;
    stmts.push(
      db
        .prepare(`
          INSERT INTO saas_audit_log(
            id, actor_type, actor_id, owner_account_id, shop_id, action, target_type, target_id, details_json, created_at_ms
          )
          SELECT ?, 'ADMIN', f.subject, NULL, NULL, 'CATALOG_ADDON_UPSERT', 'ADDON', ?, ?, ? ${admin.fromSql}
          RETURNING id
        `)
        .bind(
          auditId,
          code,
          JSON.stringify({
            code,
            name,
            ...(hasDescriptionInput ? { description } : {}),
            kind,
            priceMinor,
            status: itemStatus,
          }),
          ts,
          h,
        ),
    );
    const results = await db.batch<D1QueryResultLike>(stmts);
    if (results[auditIdx]?.results?.length !== 1) return { status: 'denied' };
    let effectiveDescription = hasDesc && hasDescriptionInput ? description : '';
    if (hasDesc && !hasDescriptionInput) {
      const descRow = await db
        .prepare("SELECT description FROM saas_catalog_descriptions WHERE entity = 'addon' AND code = ? LIMIT 1")
        .bind(code)
        .first<{ readonly description?: string }>();
      effectiveDescription = typeof descRow?.description === 'string' ? descRow.description : '';
    }
    return {
      status: 'ok',
      entity: 'addon',
      item: {
        id,
        code,
        name,
        description: effectiveDescription,
        kind,
        priceMinor,
        payload,
        status: itemStatus,
        updatedAtMs: ts,
      },
    };
  }

  if (entity === 'offer') {
    const code = typeof input.code === 'string' ? input.code.trim().toUpperCase() : '';
    const name = cleanText(input.name, 1, 80);
    const discountType = typeof input.discountType === 'string' ? input.discountType.trim().toUpperCase() : '';
    const maxVal = discountType === 'PERCENT' ? 100 : 100_000_000;
    const discountValue = parseIntInRange(input.discountValue, 1, maxVal);
    const validFromMs =
      input.validFromMs === undefined || input.validFromMs === null ? null : parseTimestampMs(input.validFromMs);
    const validToMs =
      input.validToMs === undefined || input.validToMs === null ? null : parseTimestampMs(input.validToMs);
    const maxRedemptions =
      input.maxRedemptions === undefined || input.maxRedemptions === null
        ? null
        : parseIntInRange(input.maxRedemptions, 1, 1_000_000);
    const itemStatus = typeof input.status === 'string' ? input.status.trim().toUpperCase() : 'ACTIVE';
    if (
      !CATALOG_CODE_RE.test(code) ||
      !name ||
      !OFFER_DISCOUNT_TYPES.has(discountType) ||
      discountValue === null ||
      (input.validFromMs !== undefined && input.validFromMs !== null && validFromMs === null) ||
      (input.validToMs !== undefined && input.validToMs !== null && validToMs === null) ||
      (input.maxRedemptions !== undefined && input.maxRedemptions !== null && maxRedemptions === null) ||
      (validFromMs !== null && validToMs !== null && validToMs <= validFromMs) ||
      !OFFER_STATUSES.has(itemStatus)
    ) {
      return { status: 'invalid', message: 'Invalid offer specification.' };
    }
    if (maxRedemptions !== null) {
      const existingOffer = await db
        .prepare('SELECT redemptions_count FROM saas_offers WHERE code = ? LIMIT 1')
        .bind(code)
        .first<{ readonly redemptions_count?: number }>();
      if (existingOffer && Number(existingOffer.redemptions_count ?? 0) > maxRedemptions) {
        return {
          status: 'invalid',
          message: 'maxRedemptions cannot be lower than existing redemptions_count.',
        };
      }
    }
    const id = `offer-${code.toLowerCase()}`;
    let results: readonly D1QueryResultLike[];
    try {
      results = await db.batch<D1QueryResultLike>([
        db
          .prepare(`
            INSERT INTO saas_offers(
              id, code, name, discount_type, discount_value, valid_from_ms, valid_to_ms,
              max_redemptions, redemptions_count, status, created_at_ms, updated_at_ms
            )
            SELECT ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ? ${admin.fromSql}
            ON CONFLICT(code) DO UPDATE SET
              name = excluded.name,
              discount_type = excluded.discount_type,
              discount_value = excluded.discount_value,
              valid_from_ms = excluded.valid_from_ms,
              valid_to_ms = excluded.valid_to_ms,
              max_redemptions = excluded.max_redemptions,
              status = excluded.status,
              updated_at_ms = excluded.updated_at_ms
            WHERE ${admin.existsSql}
          `)
          .bind(id, code, name, discountType, discountValue, validFromMs, validToMs, maxRedemptions, itemStatus, ts, ts, h, h),
        db
          .prepare(`
            INSERT INTO saas_audit_log(
              id, actor_type, actor_id, owner_account_id, shop_id, action, target_type, target_id, details_json, created_at_ms
            )
            SELECT ?, 'ADMIN', f.subject, NULL, NULL, 'CATALOG_OFFER_UPSERT', 'OFFER', ?, ?, ? ${admin.fromSql}
            RETURNING id
          `)
          .bind(auditId, code, JSON.stringify({ code, name, discountType, discountValue, status: itemStatus }), ts, h),
      ]);
    } catch (err: unknown) {
      if (isCheckConstraintError(err)) {
        return {
          status: 'invalid',
          message: 'maxRedemptions cannot be lower than existing redemptions_count.',
        };
      }
      throw err;
    }
    if (results[1]?.results?.length !== 1) return { status: 'denied' };
    return {
      status: 'ok',
      entity: 'offer',
      item: {
        id,
        code,
        name,
        discountType,
        discountValue,
        validFromMs,
        validToMs,
        maxRedemptions,
        status: itemStatus,
        updatedAtMs: ts,
      },
    };
  }

  return { status: 'invalid', message: 'entity must be plan, addon, or offer.' };
}

const PROTECTED_SYSTEM_PLANS: ReadonlySet<string> = new Set(['FREE', 'PRO']);

/** 6b. Safely delete an unused Plan, Addon, or Offer from the SaaS Catalog (atomic + audited). */
export async function deleteSaasCatalogItem(
  db: D1DatabaseLike | null | undefined,
  sessionToken: unknown,
  input: Record<string, unknown> = {},
): Promise<Record<string, unknown>> {
  if (typeof db?.prepare !== 'function' || typeof db?.batch !== 'function') {
    return { status: 'unavailable' };
  }
  const admin = await requirePlatformSaasAdmin(db, sessionToken);
  if (!admin) return { status: 'denied' };

  const ts = parseTimestampMs(input.nowMs) ?? Date.now();
  const entity = typeof input.entity === 'string' ? input.entity.trim().toLowerCase() : '';
  const code = typeof input.code === 'string' ? input.code.trim().toUpperCase() : '';
  const h = admin.sessionHash;
  const auditId = crypto.randomUUID();

  if (entity === 'plan') {
    if (!PLAN_CODE_RE.test(code)) {
      return { status: 'invalid', message: 'Valid plan code is required.' };
    }
    if (PROTECTED_SYSTEM_PLANS.has(code)) {
      return {
        status: 'conflict',
        code: 'SYSTEM_PLAN_PROTECTED',
        message: `System plan ${code} cannot be permanently deleted. Edit or archive it instead.`,
      };
    }
    const existing = await db
      .prepare('SELECT id, code, name, price_minor, status FROM saas_plans WHERE code = ? LIMIT 1')
      .bind(code)
      .first<PlanRow>();
    if (!existing) {
      return { status: 'not-found', message: `Plan ${code} not found.` };
    }
    const subCountRow = await db
      .prepare('SELECT COUNT(*) AS n FROM saas_subscriptions WHERE plan_code = ?')
      .bind(code)
      .first<CountRow>();
    const subCount = Number(subCountRow?.n ?? 0);
    if (subCount > 0) {
      return {
        status: 'conflict',
        code: 'PLAN_IN_USE',
        message: `Cannot delete plan ${code} while ${subCount} subscription(s) use it. Archive it instead.`,
      };
    }
    const pendingInvRow = await db
      .prepare("SELECT COUNT(*) AS n FROM saas_invoices WHERE plan_code = ? AND status IN ('UNPAID', 'VERIFICATION_PENDING')")
      .bind(code)
      .first<CountRow>();
    const pendingInvCount = Number(pendingInvRow?.n ?? 0);
    if (pendingInvCount > 0) {
      return {
        status: 'conflict',
        code: 'CATALOG_ITEM_HAS_PENDING_INVOICES',
        message: `Cannot delete plan ${code} while ${pendingInvCount} pending invoice(s) reference it. Archive it instead.`,
      };
    }

    const hasDesc = await hasCatalogDescriptionsTable(db);
    const deleteStmts: D1PreparedStatementLike[] = [
      db
        .prepare(`
          INSERT INTO saas_audit_log(
            id, actor_type, actor_id, owner_account_id, shop_id, action, target_type, target_id, details_json, created_at_ms
          )
          SELECT ?, 'ADMIN', f.subject, NULL, NULL, 'CATALOG_PLAN_DELETE', 'PLAN', ?, ?, ? ${admin.fromSql}
            AND EXISTS(SELECT 1 FROM saas_plans WHERE code = ? AND code NOT IN ('FREE', 'PRO'))
            AND NOT EXISTS(SELECT 1 FROM saas_subscriptions WHERE plan_code = ?)
            AND NOT EXISTS(SELECT 1 FROM saas_invoices WHERE plan_code = ? AND status IN ('UNPAID', 'VERIFICATION_PENDING'))
          RETURNING id
        `)
        .bind(
          auditId,
          code,
          JSON.stringify({ code, name: existing.name, priceMinor: Number(existing.price_minor), previousStatus: existing.status }),
          ts,
          h,
          code,
          code,
          code,
        ),
      db
        .prepare(`
          DELETE FROM saas_plans
          WHERE code = ?
            AND code NOT IN ('FREE', 'PRO')
            AND EXISTS(SELECT 1 FROM saas_audit_log WHERE id = ?)
          RETURNING code
        `)
        .bind(code, auditId),
    ];
    if (hasDesc) {
      deleteStmts.push(
        db
          .prepare(`
            DELETE FROM saas_catalog_descriptions
            WHERE entity = 'plan'
              AND code = ?
              AND EXISTS(SELECT 1 FROM saas_audit_log WHERE id = ?)
          `)
          .bind(code, auditId),
      );
    }

    let results: readonly D1QueryResultLike[];
    try {
      results = await db.batch<D1QueryResultLike>(deleteStmts);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err ?? '');
      if (/FOREIGN KEY constraint failed/i.test(msg)) {
        return {
          status: 'conflict',
          code: 'PLAN_IN_USE',
          message: `Cannot delete plan ${code} while subscriptions reference it. Archive it instead.`,
        };
      }
      throw err;
    }

    if (results[0]?.results?.length !== 1 || results[1]?.results?.length !== 1) {
      const stillAdmin = await requirePlatformSaasAdmin(db, sessionToken);
      if (!stillAdmin) return { status: 'denied' };
      return {
        status: 'conflict',
        code: 'PLAN_IN_USE',
        message: `Plan ${code} could not be deleted (in use, pending invoices, or already removed).`,
      };
    }
    return { status: 'ok', entity: 'plan', code, deleted: true, auditId };
  }

  if (entity === 'addon') {
    if (!CATALOG_CODE_RE.test(code)) {
      return { status: 'invalid', message: 'Valid add-on code is required.' };
    }
    const existing = await db
      .prepare('SELECT id, code, name, kind, price_minor, status FROM saas_addons WHERE code = ? LIMIT 1')
      .bind(code)
      .first<AddonRow>();
    if (!existing) {
      return { status: 'not-found', message: `Add-on ${code} not found.` };
    }
    const pendingInvRow = await db
      .prepare("SELECT COUNT(*) AS n FROM saas_invoices WHERE addon_code = ? AND status IN ('UNPAID', 'VERIFICATION_PENDING')")
      .bind(code)
      .first<CountRow>();
    const pendingInvCount = Number(pendingInvRow?.n ?? 0);
    if (pendingInvCount > 0) {
      return {
        status: 'conflict',
        code: 'CATALOG_ITEM_HAS_PENDING_INVOICES',
        message: `Cannot delete add-on ${code} while ${pendingInvCount} pending invoice(s) reference it. Archive it instead.`,
      };
    }

    const hasDesc = await hasCatalogDescriptionsTable(db);
    const deleteAddonStmts: D1PreparedStatementLike[] = [
      db
        .prepare(`
          INSERT INTO saas_audit_log(
            id, actor_type, actor_id, owner_account_id, shop_id, action, target_type, target_id, details_json, created_at_ms
          )
          SELECT ?, 'ADMIN', f.subject, NULL, NULL, 'CATALOG_ADDON_DELETE', 'ADDON', ?, ?, ? ${admin.fromSql}
            AND EXISTS(SELECT 1 FROM saas_addons WHERE code = ?)
            AND NOT EXISTS(SELECT 1 FROM saas_invoices WHERE addon_code = ? AND status IN ('UNPAID', 'VERIFICATION_PENDING'))
          RETURNING id
        `)
        .bind(
          auditId,
          code,
          JSON.stringify({ code, name: existing.name, kind: existing.kind, priceMinor: Number(existing.price_minor), previousStatus: existing.status }),
          ts,
          h,
          code,
          code,
        ),
      db
        .prepare(`
          DELETE FROM saas_addons
          WHERE code = ?
            AND EXISTS(SELECT 1 FROM saas_audit_log WHERE id = ?)
          RETURNING code
        `)
        .bind(code, auditId),
    ];
    if (hasDesc) {
      deleteAddonStmts.push(
        db
          .prepare(`
            DELETE FROM saas_catalog_descriptions
            WHERE entity = 'addon'
              AND code = ?
              AND EXISTS(SELECT 1 FROM saas_audit_log WHERE id = ?)
          `)
          .bind(code, auditId),
      );
    }

    const results = await db.batch<D1QueryResultLike>(deleteAddonStmts);

    if (results[0]?.results?.length !== 1 || results[1]?.results?.length !== 1) {
      const stillAdmin = await requirePlatformSaasAdmin(db, sessionToken);
      if (!stillAdmin) return { status: 'denied' };
      return {
        status: 'conflict',
        code: 'CATALOG_ITEM_HAS_PENDING_INVOICES',
        message: `Add-on ${code} could not be deleted (pending invoices or already removed).`,
      };
    }
    return { status: 'ok', entity: 'addon', code, deleted: true, auditId };
  }

  if (entity === 'offer') {
    if (!CATALOG_CODE_RE.test(code)) {
      return { status: 'invalid', message: 'Valid offer code is required.' };
    }
    const existing = await db
      .prepare('SELECT id, code, name, discount_type, discount_value, redemptions_count, status FROM saas_offers WHERE code = ? LIMIT 1')
      .bind(code)
      .first<OfferRow>();
    if (!existing) {
      return { status: 'not-found', message: `Offer ${code} not found.` };
    }
    if (Number(existing.redemptions_count ?? 0) > 0) {
      return {
        status: 'conflict',
        code: 'OFFER_IN_USE',
        message: `Cannot delete offer ${code} because it has ${Number(existing.redemptions_count)} redemption(s). Pause or end it instead.`,
      };
    }
    const pendingInvRow = await db
      .prepare("SELECT COUNT(*) AS n FROM saas_invoices WHERE offer_code = ? AND status IN ('UNPAID', 'VERIFICATION_PENDING')")
      .bind(code)
      .first<CountRow>();
    const pendingInvCount = Number(pendingInvRow?.n ?? 0);
    if (pendingInvCount > 0) {
      return {
        status: 'conflict',
        code: 'CATALOG_ITEM_HAS_PENDING_INVOICES',
        message: `Cannot delete offer ${code} while ${pendingInvCount} pending invoice(s) reference it. Pause or end it instead.`,
      };
    }

    const results = await db.batch<D1QueryResultLike>([
      db
        .prepare(`
          INSERT INTO saas_audit_log(
            id, actor_type, actor_id, owner_account_id, shop_id, action, target_type, target_id, details_json, created_at_ms
          )
          SELECT ?, 'ADMIN', f.subject, NULL, NULL, 'CATALOG_OFFER_DELETE', 'OFFER', ?, ?, ? ${admin.fromSql}
            AND EXISTS(SELECT 1 FROM saas_offers WHERE code = ? AND redemptions_count = 0)
            AND NOT EXISTS(SELECT 1 FROM saas_invoices WHERE offer_code = ? AND status IN ('UNPAID', 'VERIFICATION_PENDING'))
          RETURNING id
        `)
        .bind(
          auditId,
          code,
          JSON.stringify({ code, name: existing.name, discountType: existing.discount_type, discountValue: Number(existing.discount_value), previousStatus: existing.status }),
          ts,
          h,
          code,
          code,
        ),
      db
        .prepare(`
          DELETE FROM saas_offers
          WHERE code = ?
            AND redemptions_count = 0
            AND EXISTS(SELECT 1 FROM saas_audit_log WHERE id = ?)
          RETURNING code
        `)
        .bind(code, auditId),
    ]);

    if (results[0]?.results?.length !== 1 || results[1]?.results?.length !== 1) {
      const stillAdmin = await requirePlatformSaasAdmin(db, sessionToken);
      if (!stillAdmin) return { status: 'denied' };
      return {
        status: 'conflict',
        code: 'OFFER_IN_USE',
        message: `Offer ${code} could not be deleted (in use, pending invoices, or already removed).`,
      };
    }
    return { status: 'ok', entity: 'offer', code, deleted: true, auditId };
  }

  return { status: 'invalid', message: 'entity must be plan, addon, or offer.' };
}

/** 7. List SaaS Invoices. */
export async function listSaasInvoices(
  db: D1DatabaseLike | null | undefined,
  sessionToken: unknown,
  {
    ownerAccountId = null,
    shopId = null,
    status = 'ALL',
    limit = 50,
  }: Record<string, unknown> = {},
): Promise<Record<string, unknown>> {
  if (typeof db?.prepare !== 'function') return { status: 'unavailable' };
  const admin = await requirePlatformSaasAdmin(db, sessionToken);
  if (!admin) return { status: 'denied' };

  const safeLimit = parseSafeLimit(limit, 50, 200);
  const filterStatus = typeof status === 'string' && INVOICE_STATUSES.has(status.trim().toUpperCase())
    ? status.trim().toUpperCase()
    : null;
  const filterOwner = isUuid(ownerAccountId) ? ownerAccountId : null;
  const filterShop = isUuid(shopId) ? shopId : null;

  const clauses: string[] = [];
  const binds: unknown[] = [];
  if (filterOwner) {
    clauses.push('owner_account_id = ?');
    binds.push(filterOwner);
  }
  if (filterShop) {
    clauses.push('shop_id = ?');
    binds.push(filterShop);
  }
  if (filterStatus) {
    clauses.push('status = ?');
    binds.push(filterStatus);
  }
  const whereSql = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
  const res = await db
    .prepare(`SELECT * FROM saas_invoices ${whereSql} ORDER BY created_at_ms DESC LIMIT ?`)
    .bind(...binds, safeLimit)
    .all<InvoiceRow>();

  return { status: 'ok', invoices: (res?.results || []).map(mapInvoiceRow) };
}

/** 8. Create a SaaS Invoice (supports plan/addon pricing, offer discounts & operationId idempotency). */
export async function createSaasInvoice(
  db: D1DatabaseLike | null | undefined,
  sessionToken: unknown,
  input: Record<string, unknown> = {},
): Promise<Record<string, unknown>> {
  if (typeof db?.prepare !== 'function' || typeof db?.batch !== 'function') {
    return { status: 'unavailable' };
  }
  const admin = await requirePlatformSaasAdmin(db, sessionToken);
  if (!admin) return { status: 'denied' };

  const ts = parseTimestampMs(input.nowMs) ?? Date.now();
  const operationId =
    input.operationId === undefined || input.operationId === null || input.operationId === ''
      ? null
      : typeof input.operationId === 'string' && OPERATION_ID_RE.test(input.operationId.trim())
        ? input.operationId.trim()
        : undefined;
  if (operationId === undefined) {
    return { status: 'invalid', message: 'operationId must be 8–64 safe characters.' };
  }

  if (operationId) {
    const existing = await db
      .prepare('SELECT * FROM saas_invoices WHERE operation_id = ? LIMIT 1')
      .bind(operationId)
      .first<InvoiceRow>();
    if (existing) {
      return { status: 'ok', idempotentReplay: true, invoice: mapInvoiceRow(existing) };
    }
  }

  const shopId = isUuid(input.shopId) ? input.shopId : null;
  if (input.shopId !== undefined && input.shopId !== null && input.shopId !== '' && !shopId) {
    return { status: 'invalid', message: 'shopId must be a valid UUID.' };
  }
  const resolved = await resolveOwnerAccountId(db, input.ownerAccountId, shopId);
  if (resolved.mismatch) {
    return { status: 'invalid', code: 'SHOP_OWNER_MISMATCH', message: 'shopId does not belong to ownerAccountId.' };
  }
  const resolvedOwnerId = resolved.ownerAccountId;
  if (!resolvedOwnerId) {
    return { status: 'not-found', message: 'Owner account not found.' };
  }

  const kind = typeof input.kind === 'string' ? input.kind.trim().toUpperCase() : '';
  if (!INVOICE_KINDS.has(kind)) {
    return { status: 'invalid', message: 'Valid invoice kind is required.' };
  }

  const months = parseIntInRange(input.months ?? 1, 1, 36);
  if (months === null) return { status: 'invalid', message: 'months must be between 1 and 36.' };

  const planCode =
    typeof input.planCode === 'string' && input.planCode.trim()
      ? input.planCode.trim().toUpperCase()
      : null;
  const addonCode =
    typeof input.addonCode === 'string' && input.addonCode.trim()
      ? input.addonCode.trim().toUpperCase()
      : null;
  const offerCode =
    typeof input.offerCode === 'string' && input.offerCode.trim()
      ? input.offerCode.trim().toUpperCase()
      : null;

  let baseAmountMinor: number | null =
    input.amountMinor !== undefined && input.amountMinor !== null && input.amountMinor !== ''
      ? parseIntInRange(input.amountMinor, 0, 100_000_000)
      : null;
  if (input.amountMinor !== undefined && input.amountMinor !== null && input.amountMinor !== '' && baseAmountMinor === null) {
    return { status: 'invalid', message: 'amountMinor must be a non-negative integer.' };
  }

  if (planCode) {
    const plan = await db
      .prepare('SELECT * FROM saas_plans WHERE code = ? LIMIT 1')
      .bind(planCode)
      .first<PlanRow>();
    if (!plan) return { status: 'not-found', message: `Plan ${planCode} not found.` };
    if (baseAmountMinor === null) {
      baseAmountMinor = Number(plan.price_minor) * months;
    }
  }
  if (addonCode) {
    const addon = await db
      .prepare('SELECT * FROM saas_addons WHERE code = ? LIMIT 1')
      .bind(addonCode)
      .first<AddonRow>();
    if (!addon) return { status: 'not-found', message: `Addon ${addonCode} not found.` };
    if (baseAmountMinor === null) {
      baseAmountMinor = Number(addon.price_minor);
    }
  }
  if (baseAmountMinor === null) {
    return { status: 'invalid', message: 'Specify amountMinor, planCode, or addonCode.' };
  }

  let finalAmountMinor = baseAmountMinor;
  if (offerCode) {
    const offer = await db
      .prepare('SELECT * FROM saas_offers WHERE code = ? LIMIT 1')
      .bind(offerCode)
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
      return { status: 'conflict', message: 'Offer code redemption limit reached.' };
    }
    finalAmountMinor = applyOfferDiscount(baseAmountMinor, {
      discountType: offer.discount_type,
      discountValue: Number(offer.discount_value),
    });
  }

  const description = cleanText(input.description ?? `${kind} invoice`, 1, 250);
  if (!description) return { status: 'invalid', message: 'Valid description is required.' };
  const dueDateMs =
    input.dueDateMs === undefined || input.dueDateMs === null
      ? ts + 7 * DAY_MS
      : parseTimestampMs(input.dueDateMs);
  if (dueDateMs === null) return { status: 'invalid', message: 'Invalid dueDateMs.' };
  const meta = input.meta === undefined ? {} : isPlainObject(input.meta) ? input.meta : null;
  if (!meta) return { status: 'invalid', message: 'meta must be a plain JSON object.' };

  const invoiceId = crypto.randomUUID();
  const invoiceNumber = generateDocumentNumber('INV', ts);
  const auditId = crypto.randomUUID();
  const h = admin.sessionHash;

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
          SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'BDT', 'UNPAID', ?, NULL, ?, ?, ? ${admin.fromSql}
            AND (? IS NULL OR EXISTS(SELECT 1 FROM saas_shop_billing_state WHERE shop_id = ? AND owner_account_id = ?))
          RETURNING id
        `)
        .bind(
          invoiceId,
          invoiceNumber,
          operationId,
          resolvedOwnerId,
          shopId,
          kind,
          planCode,
          addonCode,
          offerCode,
          months,
          description,
          finalAmountMinor,
          dueDateMs,
          JSON.stringify(meta),
          ts,
          ts,
          h,
          shopId,
          shopId,
          resolvedOwnerId,
        ),
      db
        .prepare(`
          INSERT INTO saas_audit_log(
            id, actor_type, actor_id, owner_account_id, shop_id, action, target_type, target_id, details_json, created_at_ms
          )
          SELECT ?, 'ADMIN', f.subject, ?, ?, 'INVOICE_CREATED', 'INVOICE', ?, ?, ? ${admin.fromSql}
            AND EXISTS(SELECT 1 FROM saas_invoices WHERE id = ?)
          RETURNING id
        `)
        .bind(
          auditId,
          resolvedOwnerId,
          shopId,
          invoiceId,
          JSON.stringify({ invoiceNumber, kind, amountMinor: finalAmountMinor, offerCode }),
          ts,
          h,
          invoiceId,
        ),
    ]);
  } catch (err: unknown) {
    if (isUniqueConstraintError(err) && operationId) {
      const existing = await db
        .prepare('SELECT * FROM saas_invoices WHERE operation_id = ? LIMIT 1')
        .bind(operationId)
        .first<InvoiceRow>();
      if (existing) {
        return { status: 'ok', idempotentReplay: true, invoice: mapInvoiceRow(existing) };
      }
    }
    throw err;
  }

  if (results[0]?.results?.length !== 1) {
    if (shopId && !(await verifyShopBelongsToOwner(db, shopId, resolvedOwnerId))) {
      return { status: 'invalid', code: 'SHOP_OWNER_MISMATCH', message: 'shopId does not belong to ownerAccountId.' };
    }
    return { status: 'denied' };
  }

  const created = await db
    .prepare('SELECT * FROM saas_invoices WHERE id = ? LIMIT 1')
    .bind(invoiceId)
    .first<InvoiceRow>();
  return { status: 'ok', invoice: created ? mapInvoiceRow(created) : { id: invoiceId, invoiceNumber } };
}

/**
 * 9a. Submit Payment Proof (shared atomic D1 helper for W1 verification tests & W2 Owner Portal).
 * Transitions `saas_invoices` via CAS `UNPAID -> VERIFICATION_PENDING` and inserts `saas_payments`
 * protected by partial unique index `UNIQUE(method, trx_id COLLATE NOCASE) WHERE status <> 'REJECTED'`.
 */
export async function submitSaasPaymentProof(
  db: D1DatabaseLike | null | undefined,
  {
    invoiceId,
    ownerAccountId,
    shopId = null,
    method,
    senderNumber = '',
    trxId,
    amountMinor,
    referenceNote = '',
    operationId = null,
    actorType = 'OWNER',
    actorId = '',
    nowMs = Date.now(),
  }: Record<string, unknown> = {},
): Promise<Record<string, unknown>> {
  if (typeof db?.prepare !== 'function' || typeof db?.batch !== 'function') {
    return { status: 'unavailable' };
  }
  const ts = parseTimestampMs(nowMs) ?? Date.now();
  const cleanOpId =
    operationId === null || operationId === undefined || operationId === ''
      ? null
      : typeof operationId === 'string' && OPERATION_ID_RE.test(operationId.trim())
        ? operationId.trim()
        : undefined;
  if (cleanOpId === undefined) return { status: 'invalid', message: 'Invalid operationId.' };
  if (cleanOpId) {
    const existing = await db
      .prepare('SELECT * FROM saas_payments WHERE operation_id = ? LIMIT 1')
      .bind(cleanOpId)
      .first<PaymentRow>();
    if (existing) return { status: 'created', idempotentReplay: true, payment: mapPaymentRow(existing) };
  }

  const normMethod = typeof method === 'string' ? method.trim().toUpperCase() : '';
  const cleanTrx = normalizeTrxId(trxId);
  const cleanSender = cleanText(senderNumber, 0, 40);
  const cleanNote = cleanText(referenceNote, 0, 250);
  const parsedAmount = parseIntInRange(amountMinor, 1, 100_000_000);
  if (shopId !== null && shopId !== undefined && shopId !== '' && !isUuid(shopId)) {
    return { status: 'invalid', message: 'shopId must be a valid UUID.' };
  }
  if (
    !isUuid(invoiceId) ||
    !isUuid(ownerAccountId) ||
    !PAYMENT_METHODS.has(normMethod) ||
    !cleanTrx ||
    cleanSender === null ||
    cleanNote === null ||
    parsedAmount === null
  ) {
    return { status: 'invalid', message: 'Valid invoiceId, ownerAccountId, method, trxId, and positive amountMinor are required.' };
  }

  const inv = await db
    .prepare('SELECT * FROM saas_invoices WHERE id = ? AND owner_account_id = ? LIMIT 1')
    .bind(invoiceId, ownerAccountId)
    .first<InvoiceRow>();
  if (!inv) return { status: 'not-found', message: 'Invoice not found.' };
  if (inv.status !== 'UNPAID') {
    return { status: 'conflict', code: 'INVOICE_NOT_UNPAID', message: `Invoice status is ${inv.status}.` };
  }
  if (parsedAmount !== Number(inv.amount_minor)) {
    return {
      status: 'invalid',
      code: 'AMOUNT_MISMATCH',
      message: 'Payment amountMinor must exactly match invoice amountMinor.',
    };
  }

  const requestedShopId = isUuid(shopId) ? shopId : null;
  if (inv.shop_id && requestedShopId && requestedShopId !== inv.shop_id) {
    return {
      status: 'invalid',
      code: 'SHOP_OWNER_MISMATCH',
      message: 'Submitted shopId does not match the invoice shopId.',
    };
  }
  const resolvedShopId = inv.shop_id ?? requestedShopId;
  if (resolvedShopId && !(await verifyShopBelongsToOwner(db, resolvedShopId, ownerAccountId))) {
    return {
      status: 'invalid',
      code: 'SHOP_OWNER_MISMATCH',
      message: 'shopId does not belong to the invoice ownerAccountId.',
    };
  }

  const paymentId = crypto.randomUUID();
  const paymentNumber = generateDocumentNumber('PAY', ts);
  const auditId = crypto.randomUUID();
  const resolvedActorType = actorType === 'ADMIN' || actorType === 'SYSTEM' ? actorType : 'OWNER';
  const resolvedActorId = cleanText(actorId, 1, 128) ?? ownerAccountId;

  let results: readonly D1QueryResultLike[];
  try {
    results = await db.batch<D1QueryResultLike>([
      db
        .prepare(`
          INSERT INTO saas_audit_log(
            id, actor_type, actor_id, owner_account_id, shop_id, action, target_type, target_id, details_json, created_at_ms
          )
          SELECT ?, ?, ?, ?, ?, 'PAYMENT_SUBMITTED', 'PAYMENT', ?, ?, ?
          WHERE EXISTS(
            SELECT 1 FROM saas_invoices
            WHERE id = ? AND owner_account_id = ? AND status = 'UNPAID' AND amount_minor = ?
          )
          AND (? IS NULL OR EXISTS(
            SELECT 1 FROM saas_shop_billing_state
            WHERE shop_id = ? AND owner_account_id = ?
          ))
          RETURNING id
        `)
        .bind(
          auditId,
          resolvedActorType,
          resolvedActorId,
          ownerAccountId,
          resolvedShopId,
          paymentId,
          JSON.stringify({ invoiceId, method: normMethod, trxId: cleanTrx, amountMinor: parsedAmount }),
          ts,
          invoiceId,
          ownerAccountId,
          parsedAmount,
          resolvedShopId,
          resolvedShopId,
          ownerAccountId,
        ),
      db
        .prepare(`
          UPDATE saas_invoices
          SET status = 'VERIFICATION_PENDING', updated_at_ms = ?
          WHERE id = ? AND owner_account_id = ? AND status = 'UNPAID' AND amount_minor = ?
            AND EXISTS(SELECT 1 FROM saas_audit_log WHERE id = ?)
          RETURNING id
        `)
        .bind(ts, invoiceId, ownerAccountId, parsedAmount, auditId),
      db
        .prepare(`
          INSERT INTO saas_payments(
            id, payment_number, operation_id, invoice_id, owner_account_id, shop_id,
            method, sender_number, trx_id, amount_minor, reference_note, status, created_at_ms
          )
          SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'VERIFICATION_PENDING', ?
          WHERE EXISTS(SELECT 1 FROM saas_audit_log WHERE id = ?)
          RETURNING id
        `)
        .bind(
          paymentId,
          paymentNumber,
          cleanOpId,
          invoiceId,
          ownerAccountId,
          resolvedShopId,
          normMethod,
          cleanSender,
          cleanTrx,
          parsedAmount,
          cleanNote,
          ts,
          auditId,
        ),
    ]);
  } catch (err: unknown) {
    if (isUniqueConstraintError(err)) {
      if (cleanOpId) {
        const existingByOp = await db
          .prepare('SELECT * FROM saas_payments WHERE operation_id = ? LIMIT 1')
          .bind(cleanOpId)
          .first<PaymentRow>();
        if (existingByOp) {
          return { status: 'created', idempotentReplay: true, payment: mapPaymentRow(existingByOp) };
        }
      }
      if (isOperationIdUniqueError(err)) {
        return {
          status: 'conflict',
          code: 'DUPLICATE_OPERATION_ID',
          message: 'This operationId has already been used.',
        };
      }
      return {
        status: 'conflict',
        code: 'DUPLICATE_TRX_ID',
        message: 'This transaction ID has already been submitted for this payment method.',
      };
    }
    throw err;
  }

  if (results[0]?.results?.length !== 1 || results[1]?.results?.length !== 1 || results[2]?.results?.length !== 1) {
    return { status: 'conflict', code: 'INVOICE_NOT_UNPAID', message: 'Invoice is no longer awaiting payment.' };
  }

  const created = await db
    .prepare('SELECT * FROM saas_payments WHERE id = ? LIMIT 1')
    .bind(paymentId)
    .first<PaymentRow>();
  return { status: 'created', payment: created ? mapPaymentRow(created) : { id: paymentId, paymentNumber } };
}

/** 9b. List SaaS Payments. */
export async function listSaasPayments(
  db: D1DatabaseLike | null | undefined,
  sessionToken: unknown,
  {
    ownerAccountId = null,
    shopId = null,
    invoiceId = null,
    status = 'ALL',
    limit = 50,
  }: Record<string, unknown> = {},
): Promise<Record<string, unknown>> {
  if (typeof db?.prepare !== 'function') return { status: 'unavailable' };
  const admin = await requirePlatformSaasAdmin(db, sessionToken);
  if (!admin) return { status: 'denied' };

  const safeLimit = parseSafeLimit(limit, 50, 200);
  const filterStatus = typeof status === 'string' && PAYMENT_STATUSES.has(status.trim().toUpperCase())
    ? status.trim().toUpperCase()
    : null;
  const clauses: string[] = [];
  const binds: unknown[] = [];
  if (isUuid(ownerAccountId)) {
    clauses.push('owner_account_id = ?');
    binds.push(ownerAccountId);
  }
  if (isUuid(shopId)) {
    clauses.push('shop_id = ?');
    binds.push(shopId);
  }
  if (isUuid(invoiceId)) {
    clauses.push('invoice_id = ?');
    binds.push(invoiceId);
  }
  if (filterStatus) {
    clauses.push('status = ?');
    binds.push(filterStatus);
  }
  const whereSql = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
  const res = await db
    .prepare(`SELECT * FROM saas_payments ${whereSql} ORDER BY created_at_ms DESC LIMIT ?`)
    .bind(...binds, safeLimit)
    .all<PaymentRow>();

  return { status: 'ok', payments: (res?.results || []).map(mapPaymentRow) };
}

/**
 * 10. Atomic CAS Payment Verification (`APPROVE` or `REJECT`).
 * Uses a unique per-attempt `saas_audit_log` sentinel row inside the D1 batch so
 * concurrent double-verify calls commit side effects (early-renewal stacking,
 * SMS ledger credits, feature/quota grants, offer redemptions) AT MOST ONCE.
 */
export async function verifySaasPayment(
  db: D1DatabaseLike | null | undefined,
  sessionToken: unknown,
  {
    paymentId,
    decision,
    rejectionReason = '',
    nowMs = Date.now(),
  }: Record<string, unknown> = {},
): Promise<Record<string, unknown>> {
  if (typeof db?.prepare !== 'function' || typeof db?.batch !== 'function') {
    return { status: 'unavailable' };
  }
  const admin = await requirePlatformSaasAdmin(db, sessionToken);
  if (!admin) return { status: 'denied' };

  const ts = parseTimestampMs(nowMs) ?? Date.now();
  const normDecision = typeof decision === 'string' ? decision.trim().toUpperCase() : '';
  if (!isUuid(paymentId) || (normDecision !== 'APPROVE' && normDecision !== 'REJECT')) {
    return { status: 'invalid', message: 'Valid paymentId and decision (APPROVE or REJECT) are required.' };
  }

  const payment = await db
    .prepare('SELECT * FROM saas_payments WHERE id = ? LIMIT 1')
    .bind(paymentId)
    .first<PaymentRow>();
  if (!payment) return { status: 'not-found', message: 'Payment not found.' };
  if (payment.status !== 'VERIFICATION_PENDING') {
    return { status: 'conflict', code: 'ALREADY_VERIFIED', message: `Payment is already ${payment.status}.` };
  }

  const invoice = await db
    .prepare('SELECT * FROM saas_invoices WHERE id = ? LIMIT 1')
    .bind(payment.invoice_id)
    .first<InvoiceRow>();
  if (!invoice) return { status: 'not-found', message: 'Linked invoice not found.' };

  const h = admin.sessionHash;
  const auditId = crypto.randomUUID();

  if (normDecision === 'REJECT') {
    const cleanReason = cleanText(rejectionReason, 3, 250);
    if (!cleanReason) {
      return { status: 'invalid', message: 'Rejection reason (3–250 chars) is required.' };
    }
    const results = await db.batch<D1QueryResultLike>([
      db
        .prepare(`
          INSERT INTO saas_audit_log(
            id, actor_type, actor_id, owner_account_id, shop_id, action, target_type, target_id, details_json, created_at_ms
          )
          SELECT ?, 'ADMIN', f.subject, ?, ?, 'PAYMENT_REJECTED', 'PAYMENT', ?, ?, ? ${admin.fromSql}
            AND EXISTS(SELECT 1 FROM saas_payments WHERE id = ? AND status = 'VERIFICATION_PENDING')
          RETURNING id
        `)
        .bind(
          auditId,
          payment.owner_account_id,
          payment.shop_id,
          payment.id,
          JSON.stringify({ invoiceId: payment.invoice_id, trxId: payment.trx_id, reason: cleanReason }),
          ts,
          h,
          payment.id,
        ),
      db
        .prepare(`
          UPDATE saas_payments
          SET status = 'REJECTED', verified_by_subject = ?, verified_at_ms = ?, rejection_reason = ?
          WHERE id = ? AND status = 'VERIFICATION_PENDING'
            AND EXISTS(SELECT 1 FROM saas_audit_log WHERE id = ?)
          RETURNING id
        `)
        .bind(admin.subject, ts, cleanReason, payment.id, auditId),
      db
        .prepare(`
          UPDATE saas_invoices
          SET status = 'UNPAID', updated_at_ms = ?
          WHERE id = ? AND status = 'VERIFICATION_PENDING'
            AND EXISTS(SELECT 1 FROM saas_audit_log WHERE id = ?)
        `)
        .bind(ts, payment.invoice_id, auditId),
    ]);

    if (results[0]?.results?.length !== 1 || results[1]?.results?.length !== 1) {
      return { status: 'conflict', code: 'ALREADY_VERIFIED', message: 'Payment was already processed.' };
    }
    return { status: 'rejected', paymentId: payment.id, invoiceId: payment.invoice_id, invoiceStatus: 'UNPAID', auditId };
  }

  // APPROVE path: enforce exact amount & shop ownership before assembling single atomic SQL batch
  if (Number(payment.amount_minor) !== Number(invoice.amount_minor)) {
    return {
      status: 'conflict',
      code: 'AMOUNT_MISMATCH',
      message: 'Payment amount does not match invoice amount.',
    };
  }
  if (invoice.shop_id && payment.shop_id && invoice.shop_id !== payment.shop_id) {
    return {
      status: 'conflict',
      code: 'SHOP_OWNER_MISMATCH',
      message: 'Payment shopId does not match invoice shopId.',
    };
  }
  const targetShopId = invoice.shop_id ?? payment.shop_id;
  if (targetShopId && !(await verifyShopBelongsToOwner(db, targetShopId, invoice.owner_account_id))) {
    return {
      status: 'conflict',
      code: 'SHOP_OWNER_MISMATCH',
      message: 'Target shopId does not belong to invoice ownerAccountId.',
    };
  }

  const addon = invoice.addon_code
    ? await db
        .prepare('SELECT * FROM saas_addons WHERE code = ? LIMIT 1')
        .bind(invoice.addon_code)
        .first<AddonRow>()
    : null;
  const addonPayload = addon ? safeJsonParse<Record<string, unknown>>(addon.payload_json, {}) : {};
  const invoiceMeta = safeJsonParse<Record<string, unknown>>(invoice.meta_json, {});

  const offerGuardSql = invoice.offer_code
    ? `AND EXISTS(
         SELECT 1 FROM saas_offers o
         WHERE o.code = ? AND o.status = 'ACTIVE'
           AND (o.valid_from_ms IS NULL OR ? >= o.valid_from_ms)
           AND (o.valid_to_ms IS NULL OR ? <= o.valid_to_ms)
           AND (o.max_redemptions IS NULL OR o.redemptions_count < o.max_redemptions)
       )`
    : '';
  const sentinelBinds: unknown[] = [
    auditId,
    invoice.owner_account_id,
    targetShopId,
    payment.id,
    JSON.stringify({
      invoiceId: payment.invoice_id,
      kind: invoice.kind,
      amountMinor: Number(payment.amount_minor),
      trxId: payment.trx_id,
    }),
    ts,
    h,
    payment.id,
    payment.invoice_id,
  ];
  if (invoice.offer_code) {
    sentinelBinds.push(invoice.offer_code, ts, ts);
  }

  const stmts: D1PreparedStatementLike[] = [
    // Statement 0: atomic sentinel — succeeds ONLY if payment & invoice are VERIFICATION_PENDING,
    // amount & owner/shop invariants match, and any applied offer is still active & below max_redemptions
    db
      .prepare(`
        INSERT INTO saas_audit_log(
          id, actor_type, actor_id, owner_account_id, shop_id, action, target_type, target_id, details_json, created_at_ms
        )
        SELECT ?, 'ADMIN', f.subject, ?, ?, 'PAYMENT_APPROVED', 'PAYMENT', ?, ?, ? ${admin.fromSql}
          AND EXISTS(
            SELECT 1 FROM saas_payments p
            JOIN saas_invoices i ON i.id = p.invoice_id
            WHERE p.id = ? AND i.id = ?
              AND p.status = 'VERIFICATION_PENDING'
              AND i.status = 'VERIFICATION_PENDING'
              AND p.owner_account_id = i.owner_account_id
              AND p.amount_minor = i.amount_minor
              AND (i.shop_id IS NULL OR p.shop_id IS NULL OR p.shop_id = i.shop_id)
              AND (
                COALESCE(i.shop_id, p.shop_id) IS NULL
                OR EXISTS(
                  SELECT 1 FROM saas_shop_billing_state bs
                  WHERE bs.shop_id = COALESCE(i.shop_id, p.shop_id)
                    AND bs.owner_account_id = i.owner_account_id
                )
              )
          )
          ${offerGuardSql}
        RETURNING id
      `)
      .bind(...sentinelBinds),
    // Statement 1: CAS payment status -> APPROVED
    db
      .prepare(`
        UPDATE saas_payments
        SET status = 'APPROVED', verified_by_subject = ?, verified_at_ms = ?, rejection_reason = ''
        WHERE id = ? AND status = 'VERIFICATION_PENDING'
          AND EXISTS(SELECT 1 FROM saas_audit_log WHERE id = ?)
        RETURNING id
      `)
      .bind(admin.subject, ts, payment.id, auditId),
    // Statement 2: CAS invoice status -> PAID
    db
      .prepare(`
        UPDATE saas_invoices
        SET status = 'PAID', paid_at_ms = ?, updated_at_ms = ?
        WHERE id = ? AND status = 'VERIFICATION_PENDING'
          AND EXISTS(SELECT 1 FROM saas_audit_log WHERE id = ?)
        RETURNING id
      `)
      .bind(ts, ts, payment.invoice_id, auditId),
  ];

  // Side effect A: Subscription activation + SQL-atomic early renewal stacking
  if ((invoice.kind === 'PLAN_RENEWAL' || invoice.kind === 'PLAN_UPGRADE') && invoice.plan_code) {
    const addMs = Number(invoice.months) * MONTH_DAYS * DAY_MS;
    stmts.push(
      db
        .prepare(`
          INSERT INTO saas_subscriptions(
            owner_account_id, plan_code, status, starts_at_ms, ends_at_ms, grace_ends_at_ms, expiry_note, updated_at_ms
          )
          SELECT ?, ?, 'ACTIVE', ?, ? + ?, NULL, '', ?
          WHERE EXISTS(SELECT 1 FROM saas_audit_log WHERE id = ?)
          ON CONFLICT(owner_account_id) DO UPDATE SET
            plan_code = excluded.plan_code,
            status = 'ACTIVE',
            ends_at_ms = CASE
              WHEN saas_subscriptions.ends_at_ms IS NOT NULL AND saas_subscriptions.ends_at_ms > ?
              THEN saas_subscriptions.ends_at_ms + ?
              ELSE ? + ?
            END,
            grace_ends_at_ms = NULL,
            expiry_note = '',
            updated_at_ms = excluded.updated_at_ms
          WHERE EXISTS(SELECT 1 FROM saas_audit_log WHERE id = ?)
        `)
        .bind(
          invoice.owner_account_id,
          invoice.plan_code,
          ts,
          ts,
          addMs,
          ts,
          auditId,
          ts,
          addMs,
          ts,
          addMs,
          auditId,
        ),
    );
  }

  // Side effect B: SMS pack credits (SQL commit-order SUM running balance, immune to clock skew)
  const creditsCandidate =
    invoice.kind === 'SMS_PACK' || addon?.kind === 'SMS_PACK'
      ? parseIntInRange(addonPayload.credits ?? invoiceMeta.credits, 1, 1_000_000)
      : null;
  if (creditsCandidate !== null) {
    const smsRowId = crypto.randomUUID();
    const smsOpId = `pay-sms-${payment.id}`;
    stmts.push(
      db
        .prepare(`
          INSERT INTO saas_sms_ledger(
            id, operation_id, owner_account_id, shop_id, delta_credits, balance_after,
            kind, reference_id, note, actor_id, created_at_ms
          )
          SELECT
            ?, ?, ?, ?, ?,
            COALESCE((SELECT SUM(delta_credits) FROM saas_sms_ledger WHERE owner_account_id = ?), 0) + ?,
            'PURCHASE', ?, ?, ?, ?
          WHERE EXISTS(SELECT 1 FROM saas_audit_log WHERE id = ?)
        `)
        .bind(
          smsRowId,
          smsOpId,
          invoice.owner_account_id,
          targetShopId,
          creditsCandidate,
          invoice.owner_account_id,
          creditsCandidate,
          payment.id,
          `Approved ${invoice.addon_code || 'SMS_PACK'} payment ${payment.payment_number}`,
          admin.subject,
          ts,
          auditId,
        ),
    );
  }

  // Side effect C: Granular feature + additive usage quota unlock (lossless across 0019 re-apply)
  const featureKeyRaw = addonPayload.featureKey ?? invoiceMeta.featureKey;
  if (
    targetShopId &&
    (invoice.kind === 'FEATURE_UNLOCK' || addon?.kind === 'FEATURE') &&
    typeof featureKeyRaw === 'string' &&
    FEATURE_KEY_RE.test(featureKeyRaw)
  ) {
    const daysVal = parseIntInRange(addonPayload.days ?? invoiceMeta.days, 1, 3650);
    const featureExpiresAt = daysVal !== null ? ts + daysVal * DAY_MS : null;
    const usageLimitVal = parseIntInRange(addonPayload.usageLimit ?? invoiceMeta.usageLimit, 0, 1_000_000);
    const usagePeriodRaw = String(addonPayload.usagePeriod ?? invoiceMeta.usagePeriod ?? (usageLimitVal !== null ? 'LIFETIME' : 'NONE')).toUpperCase();
    const usagePeriodVal = USAGE_PERIODS.has(usagePeriodRaw) ? usagePeriodRaw : 'NONE';
    const grantEventId = crypto.randomUUID();
    const grantReason = `Unlocked via payment ${payment.payment_number}`;
    stmts.push(
      db
        .prepare(`
          INSERT INTO platform_shop_feature_grants(
            shop_id, feature_key, enabled, grant_type, expires_at_ms, reason, granted_by, updated_at_ms
          )
          SELECT ?, ?, 1, 'GRANT', ?, ?, ?, ?
          WHERE EXISTS(SELECT 1 FROM saas_audit_log WHERE id = ?)
          ON CONFLICT(shop_id, feature_key) DO UPDATE SET
            enabled = 1,
            grant_type = 'GRANT',
            expires_at_ms = excluded.expires_at_ms,
            reason = excluded.reason,
            granted_by = excluded.granted_by,
            updated_at_ms = excluded.updated_at_ms
          WHERE EXISTS(SELECT 1 FROM saas_audit_log WHERE id = ?)
        `)
        .bind(
          targetShopId,
          featureKeyRaw,
          featureExpiresAt,
          grantReason,
          admin.subject,
          ts,
          auditId,
          auditId,
        ),
      db
        .prepare(`
          INSERT INTO platform_shop_feature_grant_events(
            event_id, shop_id, feature_key, action, grant_type, expires_at_ms, actor_subject, reason, created_at_ms
          )
          SELECT ?, ?, ?, 'GRANT', 'GRANT', ?, ?, ?, ?
          WHERE EXISTS(SELECT 1 FROM saas_audit_log WHERE id = ?)
        `)
        .bind(
          grantEventId,
          targetShopId,
          featureKeyRaw,
          featureExpiresAt,
          admin.subject,
          grantReason,
          ts,
          auditId,
        ),
      db
        .prepare(`
          INSERT INTO saas_shop_feature_quotas(
            shop_id, feature_key, usage_limit, usage_used, usage_period, usage_period_key, updated_at_ms
          )
          SELECT ?, ?, ?, 0, ?, '', ?
          WHERE EXISTS(SELECT 1 FROM saas_audit_log WHERE id = ?)
          ON CONFLICT(shop_id, feature_key) DO UPDATE SET
            usage_limit = CASE
              WHEN excluded.usage_limit IS NOT NULL AND saas_shop_feature_quotas.usage_limit IS NOT NULL
              THEN saas_shop_feature_quotas.usage_limit + excluded.usage_limit
              ELSE excluded.usage_limit
            END,
            usage_period = excluded.usage_period,
            updated_at_ms = excluded.updated_at_ms
          WHERE EXISTS(SELECT 1 FROM saas_audit_log WHERE id = ?)
        `)
        .bind(
          targetShopId,
          featureKeyRaw,
          usageLimitVal,
          usagePeriodVal,
          ts,
          auditId,
          auditId,
        ),
      db
        .prepare(`
          INSERT INTO saas_shop_feature_quota_events(
            event_id, shop_id, feature_key, action, usage_limit, usage_period, actor_subject, created_at_ms
          )
          SELECT ?, ?, ?, 'GRANT', ?, ?, ?, ?
          WHERE EXISTS(SELECT 1 FROM saas_audit_log WHERE id = ?)
        `)
        .bind(
          grantEventId,
          targetShopId,
          featureKeyRaw,
          usageLimitVal,
          usagePeriodVal,
          admin.subject,
          ts,
          auditId,
        ),
    );
  }

  // Side effect D: Offer redemption count increment (atomic, bounded by max_redemptions)
  if (invoice.offer_code) {
    stmts.push(
      db
        .prepare(`
          UPDATE saas_offers
          SET redemptions_count = redemptions_count + 1, updated_at_ms = ?
          WHERE code = ?
            AND status = 'ACTIVE'
            AND EXISTS(SELECT 1 FROM saas_audit_log WHERE id = ?)
            AND (max_redemptions IS NULL OR redemptions_count < max_redemptions)
        `)
        .bind(ts, invoice.offer_code, auditId),
    );
  }

  const results = await db.batch<D1QueryResultLike>(stmts);
  if (results[0]?.results?.length !== 1 || results[1]?.results?.length !== 1 || results[2]?.results?.length !== 1) {
    if (invoice.offer_code) {
      const latestPay = await db
        .prepare('SELECT status FROM saas_payments WHERE id = ? LIMIT 1')
        .bind(payment.id)
        .first<{ readonly status?: string }>();
      if (latestPay?.status === 'VERIFICATION_PENDING') {
        const latestOffer = await db
          .prepare('SELECT status, valid_from_ms, valid_to_ms, max_redemptions, redemptions_count FROM saas_offers WHERE code = ? LIMIT 1')
          .bind(invoice.offer_code)
          .first<OfferRow>();
        if (
          !latestOffer ||
          latestOffer.status !== 'ACTIVE' ||
          (latestOffer.valid_from_ms != null && ts < Number(latestOffer.valid_from_ms)) ||
          (latestOffer.valid_to_ms != null && ts > Number(latestOffer.valid_to_ms)) ||
          (latestOffer.max_redemptions != null && Number(latestOffer.redemptions_count) >= Number(latestOffer.max_redemptions))
        ) {
          return {
            status: 'conflict',
            code: 'OFFER_EXHAUSTED_OR_INACTIVE',
            message: 'Applied offer is exhausted, expired, or no longer active.',
          };
        }
      }
    }
    return { status: 'conflict', code: 'ALREADY_VERIFIED', message: 'Payment was already processed.' };
  }

  await autoConvertCrmLeadForPaidOwner(db, {
    ownerAccountId: invoice.owner_account_id,
    shopId: targetShopId,
    nowMs: ts,
  }).catch(() => 0);

  return {
    status: 'approved',
    paymentId: payment.id,
    invoiceId: payment.invoice_id,
    invoiceStatus: 'PAID',
    auditId,
  };
}

/** 11. Refunds: list, create (SQL cumulative refund cap), and process (COMPLETE / REJECT). */
export async function listSaasRefunds(
  db: D1DatabaseLike | null | undefined,
  sessionToken: unknown,
  {
    ownerAccountId = null,
    shopId = null,
    paymentId = null,
    status = 'ALL',
    limit = 50,
  }: Record<string, unknown> = {},
): Promise<Record<string, unknown>> {
  if (typeof db?.prepare !== 'function') return { status: 'unavailable' };
  const admin = await requirePlatformSaasAdmin(db, sessionToken);
  if (!admin) return { status: 'denied' };

  const safeLimit = parseSafeLimit(limit, 50, 200);
  const filterStatus = typeof status === 'string' && REFUND_STATUSES.has(status.trim().toUpperCase())
    ? status.trim().toUpperCase()
    : null;
  const clauses: string[] = [];
  const binds: unknown[] = [];
  if (isUuid(ownerAccountId)) {
    clauses.push('owner_account_id = ?');
    binds.push(ownerAccountId);
  }
  if (isUuid(shopId)) {
    clauses.push('shop_id = ?');
    binds.push(shopId);
  }
  if (isUuid(paymentId)) {
    clauses.push('payment_id = ?');
    binds.push(paymentId);
  }
  if (filterStatus) {
    clauses.push('status = ?');
    binds.push(filterStatus);
  }
  const whereSql = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
  const res = await db
    .prepare(`SELECT * FROM saas_refunds ${whereSql} ORDER BY created_at_ms DESC LIMIT ?`)
    .bind(...binds, safeLimit)
    .all<RefundRow>();

  return { status: 'ok', refunds: (res?.results || []).map(mapRefundRow) };
}

export async function createSaasRefund(
  db: D1DatabaseLike | null | undefined,
  sessionToken: unknown,
  {
    paymentId,
    amountMinor,
    method,
    reason,
    operationId = null,
    nowMs = Date.now(),
  }: Record<string, unknown> = {},
): Promise<Record<string, unknown>> {
  if (typeof db?.prepare !== 'function' || typeof db?.batch !== 'function') {
    return { status: 'unavailable' };
  }
  const admin = await requirePlatformSaasAdmin(db, sessionToken);
  if (!admin) return { status: 'denied' };

  const ts = parseTimestampMs(nowMs) ?? Date.now();
  const cleanOpId =
    operationId === null || operationId === undefined || operationId === ''
      ? null
      : typeof operationId === 'string' && OPERATION_ID_RE.test(operationId.trim())
        ? operationId.trim()
        : undefined;
  if (cleanOpId === undefined) return { status: 'invalid', message: 'Invalid operationId.' };
  if (cleanOpId) {
    const existing = await db
      .prepare('SELECT * FROM saas_refunds WHERE operation_id = ? LIMIT 1')
      .bind(cleanOpId)
      .first<RefundRow>();
    if (existing) return { status: 'created', idempotentReplay: true, refund: mapRefundRow(existing) };
  }

  const parsedAmount = parseIntInRange(amountMinor, 1, 100_000_000);
  const normMethod = typeof method === 'string' ? method.trim().toUpperCase() : '';
  const cleanReason = cleanText(reason, 3, 250);
  if (!isUuid(paymentId) || parsedAmount === null || !PAYMENT_METHODS.has(normMethod) || !cleanReason) {
    return { status: 'invalid', message: 'Valid paymentId, positive amountMinor, method, and reason (3–250 chars) are required.' };
  }

  const payment = await db
    .prepare('SELECT * FROM saas_payments WHERE id = ? LIMIT 1')
    .bind(paymentId)
    .first<PaymentRow>();
  if (!payment) return { status: 'not-found', message: 'Payment not found.' };
  if (payment.status !== 'APPROVED') {
    return { status: 'conflict', code: 'PAYMENT_NOT_APPROVED', message: 'Only APPROVED payments can be refunded.' };
  }

  const refundId = crypto.randomUUID();
  const refundNumber = generateDocumentNumber('RFD', ts);
  const auditId = crypto.randomUUID();
  const h = admin.sessionHash;

  let results: readonly D1QueryResultLike[];
  try {
    results = await db.batch<D1QueryResultLike>([
      db
        .prepare(`
          INSERT INTO saas_refunds(
            id, refund_number, operation_id, payment_id, invoice_id, owner_account_id, shop_id,
            amount_minor, method, reason, status, created_at_ms
          )
          SELECT ?, ?, ?, p.id, p.invoice_id, p.owner_account_id, p.shop_id, ?, ?, ?, 'REQUESTED', ?
          FROM saas_payments p
          WHERE p.id = ? AND p.status = 'APPROVED'
            AND ${admin.existsSql}
            AND (
              COALESCE((
                SELECT SUM(r.amount_minor) FROM saas_refunds r
                WHERE r.payment_id = p.id AND r.status IN ('REQUESTED', 'COMPLETED')
              ), 0) + ? <= p.amount_minor
            )
          RETURNING id
        `)
        .bind(refundId, refundNumber, cleanOpId, parsedAmount, normMethod, cleanReason, ts, paymentId, h, parsedAmount),
      db
        .prepare(`
          INSERT INTO saas_audit_log(
            id, actor_type, actor_id, owner_account_id, shop_id, action, target_type, target_id, details_json, created_at_ms
          )
          SELECT ?, 'ADMIN', f.subject, ?, ?, 'REFUND_REQUESTED', 'REFUND', ?, ?, ? ${admin.fromSql}
            AND EXISTS(SELECT 1 FROM saas_refunds WHERE id = ?)
        `)
        .bind(
          auditId,
          payment.owner_account_id,
          payment.shop_id,
          refundId,
          JSON.stringify({ paymentId, amountMinor: parsedAmount, method: normMethod, reason: cleanReason }),
          ts,
          h,
          refundId,
        ),
    ]);
  } catch (err: unknown) {
    if (isUniqueConstraintError(err) && cleanOpId) {
      const existing = await db
        .prepare('SELECT * FROM saas_refunds WHERE operation_id = ? LIMIT 1')
        .bind(cleanOpId)
        .first<RefundRow>();
      if (existing) {
        return { status: 'created', idempotentReplay: true, refund: mapRefundRow(existing) };
      }
    }
    throw err;
  }

  if (results[0]?.results?.length !== 1) {
    return {
      status: 'conflict',
      code: 'REFUND_CAP_EXCEEDED',
      message: 'Cumulative refund amount exceeds the approved payment amount.',
    };
  }

  const created = await db
    .prepare('SELECT * FROM saas_refunds WHERE id = ? LIMIT 1')
    .bind(refundId)
    .first<RefundRow>();
  return { status: 'created', refund: created ? mapRefundRow(created) : { id: refundId, refundNumber } };
}

export async function processSaasRefund(
  db: D1DatabaseLike | null | undefined,
  sessionToken: unknown,
  {
    refundId,
    decision,
    note = '',
    nowMs = Date.now(),
  }: Record<string, unknown> = {},
): Promise<Record<string, unknown>> {
  if (typeof db?.prepare !== 'function' || typeof db?.batch !== 'function') {
    return { status: 'unavailable' };
  }
  const admin = await requirePlatformSaasAdmin(db, sessionToken);
  if (!admin) return { status: 'denied' };

  const ts = parseTimestampMs(nowMs) ?? Date.now();
  const normDecision = typeof decision === 'string' ? decision.trim().toUpperCase() : '';
  const cleanNote = cleanText(note, 0, 250);
  if (!isUuid(refundId) || (normDecision !== 'COMPLETE' && normDecision !== 'REJECT') || cleanNote === null) {
    return { status: 'invalid', message: 'Valid refundId and decision (COMPLETE or REJECT) are required.' };
  }

  const refund = await db
    .prepare('SELECT * FROM saas_refunds WHERE id = ? LIMIT 1')
    .bind(refundId)
    .first<RefundRow>();
  if (!refund) return { status: 'not-found', message: 'Refund not found.' };
  if (refund.status !== 'REQUESTED') {
    return { status: 'conflict', code: 'ALREADY_PROCESSED', message: `Refund is already ${refund.status}.` };
  }

  const nextStatus = normDecision === 'COMPLETE' ? 'COMPLETED' : 'REJECTED';
  const auditId = crypto.randomUUID();
  const h = admin.sessionHash;

  const stmts: D1PreparedStatementLike[] =
    nextStatus === 'COMPLETED'
      ? [
          db
            .prepare(`
              INSERT INTO saas_audit_log(
                id, actor_type, actor_id, owner_account_id, shop_id, action, target_type, target_id, details_json, created_at_ms
              )
              SELECT ?, 'ADMIN', f.subject, ?, ?, 'REFUND_COMPLETED', 'REFUND', ?, ?, ? ${admin.fromSql}
                AND EXISTS(
                  SELECT 1
                  FROM saas_refunds r0
                  JOIN saas_payments p0 ON p0.id = r0.payment_id
                  WHERE r0.id = ?
                    AND r0.status = 'REQUESTED'
                    AND p0.status = 'APPROVED'
                    AND COALESCE((
                      SELECT SUM(rc.amount_minor)
                      FROM saas_refunds rc
                      WHERE rc.payment_id = r0.payment_id
                        AND rc.status = 'COMPLETED'
                    ), 0) + r0.amount_minor <= p0.amount_minor
                )
              RETURNING id
            `)
            .bind(
              auditId,
              refund.owner_account_id,
              refund.shop_id,
              refund.id,
              JSON.stringify({ paymentId: refund.payment_id, amountMinor: Number(refund.amount_minor), note: cleanNote }),
              ts,
              h,
              refund.id,
            ),
          db
            .prepare(`
              UPDATE saas_refunds
              SET status = 'COMPLETED', processed_by_subject = ?, processed_at_ms = ?
              WHERE id = ? AND status = 'REQUESTED'
                AND EXISTS(SELECT 1 FROM saas_audit_log WHERE id = ?)
                AND EXISTS(
                  SELECT 1
                  FROM saas_payments p0
                  WHERE p0.id = saas_refunds.payment_id
                    AND p0.status = 'APPROVED'
                    AND COALESCE((
                      SELECT SUM(rc.amount_minor)
                      FROM saas_refunds rc
                      WHERE rc.payment_id = saas_refunds.payment_id
                        AND rc.status = 'COMPLETED'
                    ), 0) + saas_refunds.amount_minor <= p0.amount_minor
                )
              RETURNING id
            `)
            .bind(admin.subject, ts, refund.id, auditId),
        ]
      : [
          db
            .prepare(`
              INSERT INTO saas_audit_log(
                id, actor_type, actor_id, owner_account_id, shop_id, action, target_type, target_id, details_json, created_at_ms
              )
              SELECT ?, 'ADMIN', f.subject, ?, ?, 'REFUND_REJECTED', 'REFUND', ?, ?, ? ${admin.fromSql}
                AND EXISTS(SELECT 1 FROM saas_refunds WHERE id = ? AND status = 'REQUESTED')
              RETURNING id
            `)
            .bind(
              auditId,
              refund.owner_account_id,
              refund.shop_id,
              refund.id,
              JSON.stringify({ paymentId: refund.payment_id, amountMinor: Number(refund.amount_minor), note: cleanNote }),
              ts,
              h,
              refund.id,
            ),
          db
            .prepare(`
              UPDATE saas_refunds
              SET status = 'REJECTED', processed_by_subject = ?, processed_at_ms = ?
              WHERE id = ? AND status = 'REQUESTED'
                AND EXISTS(SELECT 1 FROM saas_audit_log WHERE id = ?)
              RETURNING id
            `)
            .bind(admin.subject, ts, refund.id, auditId),
        ];

  if (nextStatus === 'COMPLETED') {
    stmts.push(
      db
        .prepare(`
          UPDATE saas_invoices
          SET status = 'REFUNDED', updated_at_ms = ?
          WHERE id = ? AND status = 'PAID'
            AND EXISTS(SELECT 1 FROM saas_audit_log WHERE id = ?)
            AND COALESCE((
              SELECT SUM(r.amount_minor) FROM saas_refunds r
              WHERE r.invoice_id = saas_invoices.id AND r.status = 'COMPLETED'
            ), 0) >= saas_invoices.amount_minor
        `)
        .bind(ts, refund.invoice_id, auditId),
    );
  }

  const results = await db.batch<D1QueryResultLike>(stmts);
  if (results[0]?.results?.length !== 1 || results[1]?.results?.length !== 1) {
    if (nextStatus === 'COMPLETED') {
      const latest = await db
        .prepare('SELECT status FROM saas_refunds WHERE id = ? LIMIT 1')
        .bind(refund.id)
        .first<{ readonly status?: string }>();
      if (latest?.status === 'REQUESTED') {
        return {
          status: 'conflict',
          code: 'REFUND_CAP_EXCEEDED',
          message: 'Cumulative completed refunds would exceed the approved payment amount.',
        };
      }
    }
    return { status: 'conflict', code: 'ALREADY_PROCESSED', message: 'Refund was already processed.' };
  }

  return { status: 'ok', refundId: refund.id, refundStatus: nextStatus, auditId };
}

/** 12. Append-Only SMS Credit Ledger: list & adjust (with SQL commit-order non-negative balance guard). */
export async function listSaasSmsLedger(
  db: D1DatabaseLike | null | undefined,
  sessionToken: unknown,
  { ownerAccountId = null, shopId = null, limit = 50 }: Record<string, unknown> = {},
): Promise<Record<string, unknown>> {
  if (typeof db?.prepare !== 'function') return { status: 'unavailable' };
  const admin = await requirePlatformSaasAdmin(db, sessionToken);
  if (!admin) return { status: 'denied' };

  const safeLimit = parseSafeLimit(limit, 50, 200);
  const hasOwnerInput =
    ownerAccountId !== null &&
    ownerAccountId !== undefined &&
    (typeof ownerAccountId !== 'string' || ownerAccountId.trim() !== '');
  const hasShopInput =
    shopId !== null &&
    shopId !== undefined &&
    (typeof shopId !== 'string' || shopId.trim() !== '');

  let resolvedOwner: string | null = null;
  if (hasOwnerInput || hasShopInput) {
    if ((hasOwnerInput && !isUuid(ownerAccountId)) || (hasShopInput && !isUuid(shopId))) {
      return { status: 'ok', ownerAccountId: null, balance: 0, entries: [] };
    }
    const resolved = await resolveOwnerAccountId(db, ownerAccountId, shopId);
    if (resolved.mismatch) {
      return { status: 'invalid', code: 'SHOP_OWNER_MISMATCH', message: 'shopId does not belong to ownerAccountId.' };
    }
    if (!resolved.ownerAccountId) {
      return { status: 'ok', ownerAccountId: null, balance: 0, entries: [] };
    }
    resolvedOwner = resolved.ownerAccountId;
  }

  const entriesRes = resolvedOwner
    ? await db
        .prepare(`
          SELECT * FROM saas_sms_ledger
          WHERE owner_account_id = ?
          ORDER BY rowid DESC
          LIMIT ?
        `)
        .bind(resolvedOwner, safeLimit)
        .all<SmsLedgerRow>()
    : await db
        .prepare(`
          SELECT * FROM saas_sms_ledger
          ORDER BY rowid DESC
          LIMIT ?
        `)
        .bind(safeLimit)
        .all<SmsLedgerRow>();

  let balance = 0;
  if (resolvedOwner) {
    const sumRow = await db
      .prepare(`
        SELECT COALESCE(SUM(delta_credits), 0) AS balance
        FROM saas_sms_ledger
        WHERE owner_account_id = ?
      `)
      .bind(resolvedOwner)
      .first<{ readonly balance?: number }>();
    balance = Number(sumRow?.balance ?? 0);
  }

  return {
    status: 'ok',
    ownerAccountId: resolvedOwner,
    balance,
    entries: (entriesRes?.results || []).map(mapSmsRow),
  };
}

export async function adjustSaasSmsCredits(
  db: D1DatabaseLike | null | undefined,
  sessionToken: unknown,
  {
    ownerAccountId,
    shopId = null,
    deltaCredits,
    kind = 'ADJUSTMENT',
    referenceId = '',
    note = '',
    operationId = null,
    nowMs = Date.now(),
  }: Record<string, unknown> = {},
): Promise<Record<string, unknown>> {
  if (typeof db?.prepare !== 'function' || typeof db?.batch !== 'function') {
    return { status: 'unavailable' };
  }
  const admin = await requirePlatformSaasAdmin(db, sessionToken);
  if (!admin) return { status: 'denied' };

  const ts = parseTimestampMs(nowMs) ?? Date.now();
  const cleanOpId =
    operationId === null || operationId === undefined || operationId === ''
      ? null
      : typeof operationId === 'string' && OPERATION_ID_RE.test(operationId.trim())
        ? operationId.trim()
        : undefined;
  if (cleanOpId === undefined) return { status: 'invalid', message: 'Invalid operationId.' };
  if (cleanOpId) {
    const existing = await db
      .prepare('SELECT * FROM saas_sms_ledger WHERE operation_id = ? LIMIT 1')
      .bind(cleanOpId)
      .first<SmsLedgerRow>();
    if (existing) {
      return {
        status: 'ok',
        idempotentReplay: true,
        balanceAfter: Number(existing.balance_after),
        entry: mapSmsRow(existing),
      };
    }
  }

  const resolvedShop = isUuid(shopId) ? shopId : null;
  if (shopId !== null && shopId !== undefined && shopId !== '' && !resolvedShop) {
    return { status: 'invalid', message: 'shopId must be a valid UUID.' };
  }
  const resolved = await resolveOwnerAccountId(db, ownerAccountId, resolvedShop);
  if (resolved.mismatch) {
    return { status: 'invalid', code: 'SHOP_OWNER_MISMATCH', message: 'shopId does not belong to ownerAccountId.' };
  }
  const resolvedOwner = resolved.ownerAccountId;
  if (!resolvedOwner) return { status: 'not-found', message: 'Owner account not found.' };

  const parsedDelta = parseIntInRange(deltaCredits, -1_000_000, 1_000_000);
  const normKind = typeof kind === 'string' ? kind.trim().toUpperCase() : '';
  const cleanRef = cleanText(referenceId, 0, 128);
  const cleanNote = cleanText(note, 0, 250);
  if (
    parsedDelta === null ||
    parsedDelta === 0 ||
    !SMS_LEDGER_KINDS.has(normKind) ||
    cleanRef === null ||
    cleanNote === null
  ) {
    return { status: 'invalid', message: 'Non-zero deltaCredits and valid kind are required.' };
  }

  const entryId = crypto.randomUUID();
  const auditId = crypto.randomUUID();
  const h = admin.sessionHash;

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
            COALESCE((SELECT SUM(delta_credits) FROM saas_sms_ledger WHERE owner_account_id = ?), 0) + ?,
            ?, ?, ?, f.subject, ?
          ${admin.fromSql}
            AND EXISTS(SELECT 1 FROM saas_owner_accounts WHERE owner_account_id = ?)
            AND (? IS NULL OR EXISTS(SELECT 1 FROM saas_shop_billing_state WHERE shop_id = ? AND owner_account_id = ?))
            AND (
              COALESCE((SELECT SUM(delta_credits) FROM saas_sms_ledger WHERE owner_account_id = ?), 0) + ? >= 0
            )
          RETURNING id, balance_after
        `)
        .bind(
          entryId,
          cleanOpId,
          resolvedOwner,
          resolvedShop,
          parsedDelta,
          resolvedOwner,
          parsedDelta,
          normKind,
          cleanRef,
          cleanNote,
          ts,
          h,
          resolvedOwner,
          resolvedShop,
          resolvedShop,
          resolvedOwner,
          resolvedOwner,
          parsedDelta,
        ),
      db
        .prepare(`
          INSERT INTO saas_audit_log(
            id, actor_type, actor_id, owner_account_id, shop_id, action, target_type, target_id, details_json, created_at_ms
          )
          SELECT ?, 'ADMIN', f.subject, ?, ?, 'SMS_CREDITS_ADJUSTED', 'SMS_LEDGER', ?, ?, ? ${admin.fromSql}
            AND EXISTS(SELECT 1 FROM saas_sms_ledger WHERE id = ?)
        `)
        .bind(
          auditId,
          resolvedOwner,
          resolvedShop,
          entryId,
          JSON.stringify({ deltaCredits: parsedDelta, kind: normKind, referenceId: cleanRef, note: cleanNote }),
          ts,
          h,
          entryId,
        ),
    ]);
  } catch (err: unknown) {
    if (isUniqueConstraintError(err) && cleanOpId) {
      const existing = await db
        .prepare('SELECT * FROM saas_sms_ledger WHERE operation_id = ? LIMIT 1')
        .bind(cleanOpId)
        .first<SmsLedgerRow>();
      if (existing) {
        return {
          status: 'ok',
          idempotentReplay: true,
          balanceAfter: Number(existing.balance_after),
          entry: mapSmsRow(existing),
        };
      }
    }
    throw err;
  }

  const inserted = results[0]?.results?.[0] as { readonly id?: string; readonly balance_after?: number } | undefined;
  if (!inserted?.id) {
    return {
      status: 'conflict',
      code: 'INSUFFICIENT_SMS_BALANCE',
      message: 'SMS credit balance cannot become negative.',
    };
  }

  return {
    status: 'ok',
    entryId: inserted.id,
    balanceAfter: Number(inserted.balance_after ?? 0),
    auditId,
  };
}

/** 13. Unfiltered SaaS Reports Summary (Control D1 only). */
export async function getSaasReportsSummary(
  db: D1DatabaseLike | null | undefined,
  sessionToken: unknown,
): Promise<Record<string, unknown>> {
  if (typeof db?.prepare !== 'function') return { status: 'unavailable' };
  const admin = await requirePlatformSaasAdmin(db, sessionToken);
  if (!admin) return { status: 'denied' };

  const shopsTotal = await db.prepare('SELECT COUNT(*) AS n FROM platform_shop_reservations').first<CountRow>();
  const shopsPlanFrozen = await db
    .prepare("SELECT COUNT(*) AS n FROM saas_shop_billing_state WHERE billing_state = 'PLAN_FROZEN'")
    .first<CountRow>();
  const shopsSecurityFrozen = await db
    .prepare('SELECT COUNT(*) AS n FROM platform_shop_owner_access WHERE enabled = 0')
    .first<CountRow>();

  const subCountsRes = await db
    .prepare('SELECT status, COUNT(*) AS n FROM saas_subscriptions GROUP BY status')
    .all<{ readonly status?: string; readonly n?: number }>();
  const subscriptionsByStatus: Record<string, number> = {
    TRIAL: 0,
    ACTIVE: 0,
    GRACE: 0,
    PAST_DUE: 0,
    EXPIRED: 0,
    SUSPENDED: 0,
    CANCELLED: 0,
  };
  for (const row of subCountsRes?.results || []) {
    if (row.status && Object.hasOwn(subscriptionsByStatus, row.status)) {
      subscriptionsByStatus[row.status] = Number(row.n ?? 0);
    }
  }

  const mrrRow = await db
    .prepare(`
      SELECT COALESCE(SUM(p.price_minor), 0) AS total
      FROM saas_subscriptions s
      JOIN saas_plans p ON p.code = s.plan_code
      WHERE s.status = 'ACTIVE'
    `)
    .first<{ readonly total?: number }>();

  const revRow = await db
    .prepare("SELECT COALESCE(SUM(amount_minor), 0) AS total FROM saas_payments WHERE status = 'APPROVED'")
    .first<{ readonly total?: number }>();
  const refundRow = await db
    .prepare("SELECT COALESCE(SUM(amount_minor), 0) AS total FROM saas_refunds WHERE status = 'COMPLETED'")
    .first<{ readonly total?: number }>();
  const pendingPayRow = await db
    .prepare("SELECT COUNT(*) AS n, COALESCE(SUM(amount_minor), 0) AS total FROM saas_payments WHERE status = 'VERIFICATION_PENDING'")
    .first<{ readonly n?: number; readonly total?: number }>();
  const smsTotals = await db
    .prepare(`
      SELECT
        COALESCE(SUM(CASE WHEN delta_credits > 0 THEN delta_credits ELSE 0 END), 0) AS issued,
        COALESCE(SUM(CASE WHEN delta_credits < 0 THEN -delta_credits ELSE 0 END), 0) AS used
      FROM saas_sms_ledger
    `)
    .first<{ readonly issued?: number; readonly used?: number }>();

  const revenueApprovedMinor = Number(revRow?.total ?? 0);
  const refundsCompletedMinor = Number(refundRow?.total ?? 0);
  const smsIssued = Number(smsTotals?.issued ?? 0);
  const smsUsed = Number(smsTotals?.used ?? 0);

  return {
    status: 'ok',
    summary: {
      shopsTotal: Number(shopsTotal?.n ?? 0),
      shopsPlanFrozen: Number(shopsPlanFrozen?.n ?? 0),
      shopsSecurityFrozen: Number(shopsSecurityFrozen?.n ?? 0),
      subscriptionsByStatus,
      mrrMinor: Number(mrrRow?.total ?? 0),
      revenueApprovedMinor,
      refundsCompletedMinor,
      netRevenueMinor: revenueApprovedMinor - refundsCompletedMinor,
      pendingPaymentsCount: Number(pendingPayRow?.n ?? 0),
      pendingPaymentsMinor: Number(pendingPayRow?.total ?? 0),
      smsCreditsIssued: smsIssued,
      smsCreditsUsed: smsUsed,
      smsCreditsOutstanding: Math.max(0, smsIssued - smsUsed),
    },
  };
}

/** 14. List Immutable SaaS Audit Log entries. */
export async function listSaasAuditLog(
  db: D1DatabaseLike | null | undefined,
  sessionToken: unknown,
  {
    ownerAccountId = null,
    shopId = null,
    action = '',
    actorType = '',
    limit = 50,
  }: Record<string, unknown> = {},
): Promise<Record<string, unknown>> {
  if (typeof db?.prepare !== 'function') return { status: 'unavailable' };
  const admin = await requirePlatformSaasAdmin(db, sessionToken);
  if (!admin) return { status: 'denied' };

  const safeLimit = parseSafeLimit(limit, 50, 200);
  const clauses: string[] = [];
  const binds: unknown[] = [];
  if (isUuid(ownerAccountId)) {
    clauses.push('owner_account_id = ?');
    binds.push(ownerAccountId);
  }
  if (isUuid(shopId)) {
    clauses.push('shop_id = ?');
    binds.push(shopId);
  }
  if (typeof action === 'string' && action.trim()) {
    clauses.push('action = ?');
    binds.push(action.trim().toUpperCase());
  }
  if (typeof actorType === 'string' && ['ADMIN', 'OWNER', 'SYSTEM'].includes(actorType.trim().toUpperCase())) {
    clauses.push('actor_type = ?');
    binds.push(actorType.trim().toUpperCase());
  }
  const whereSql = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
  const res = await db
    .prepare(`SELECT * FROM saas_audit_log ${whereSql} ORDER BY created_at_ms DESC, rowid DESC LIMIT ?`)
    .bind(...binds, safeLimit)
    .all<Record<string, unknown>>();

  return {
    status: 'ok',
    events: (res?.results || []).map((row) => ({
      id: String(row.id ?? ''),
      actorType: String(row.actor_type ?? ''),
      actorId: String(row.actor_id ?? ''),
      ownerAccountId: row.owner_account_id ? String(row.owner_account_id) : null,
      shopId: row.shop_id ? String(row.shop_id) : null,
      action: String(row.action ?? ''),
      targetType: String(row.target_type ?? ''),
      targetId: String(row.target_id ?? ''),
      details: safeJsonParse<Record<string, unknown>>(row.details_json, {}),
      createdAtMs: Number(row.created_at_ms ?? 0),
    })),
  };
}

/** 15. Read & Update SaaS Platform Settings. */
export async function getSaasSettings(
  db: D1DatabaseLike | null | undefined,
  sessionToken: unknown,
): Promise<Record<string, unknown>> {
  if (typeof db?.prepare !== 'function') return { status: 'unavailable' };
  const admin = await requirePlatformSaasAdmin(db, sessionToken);
  if (!admin) return { status: 'denied' };

  const res = await db
    .prepare('SELECT key, value_json, updated_by_subject, updated_at_ms FROM saas_platform_settings ORDER BY key ASC')
    .all<{ readonly key: string; readonly value_json: string; readonly updated_by_subject: string; readonly updated_at_ms: number }>();

  const settings: Record<string, unknown> = {};
  const meta: Record<string, unknown> = {};
  for (const row of res?.results || []) {
    settings[row.key] = safeJsonParse<unknown>(row.value_json, null);
    meta[row.key] = { updatedBy: row.updated_by_subject, updatedAtMs: Number(row.updated_at_ms) };
  }
  return { status: 'ok', settings, meta };
}

export async function updateSaasSettings(
  db: D1DatabaseLike | null | undefined,
  sessionToken: unknown,
  { settings, nowMs = Date.now() }: Record<string, unknown> = {},
): Promise<Record<string, unknown>> {
  if (typeof db?.prepare !== 'function' || typeof db?.batch !== 'function') {
    return { status: 'unavailable' };
  }
  const admin = await requirePlatformSaasAdmin(db, sessionToken);
  if (!admin) return { status: 'denied' };

  if (!isPlainObject(settings)) {
    return { status: 'invalid', message: 'settings object is required.' };
  }
  const keys = Object.keys(settings);
  if (keys.length === 0 || keys.length > ALLOWED_SAAS_SETTING_KEYS.size) {
    return { status: 'invalid', message: 'Provide one or more allowed setting keys.' };
  }

  const ts = parseTimestampMs(nowMs) ?? Date.now();
  const h = admin.sessionHash;
  const stmts: D1PreparedStatementLike[] = [];
  const validated: Record<string, unknown> = {};

  for (const key of keys) {
    const check = validateSaasSettingEntry(key, settings[key]);
    if (!check.ok) return { status: 'invalid', message: check.message };
    validated[key] = settings[key];
    stmts.push(
      db
        .prepare(`
          INSERT INTO saas_platform_settings(key, value_json, updated_by_subject, updated_at_ms)
          SELECT ?, ?, f.subject, ? ${admin.fromSql}
          ON CONFLICT(key) DO UPDATE SET
            value_json = excluded.value_json,
            updated_by_subject = excluded.updated_by_subject,
            updated_at_ms = excluded.updated_at_ms
          WHERE ${admin.existsSql}
        `)
        .bind(key, check.json, ts, h, h),
    );
  }

  const auditId = crypto.randomUUID();
  const auditIdx = stmts.length;
  stmts.push(
    db
      .prepare(`
        INSERT INTO saas_audit_log(
          id, actor_type, actor_id, owner_account_id, shop_id, action, target_type, target_id, details_json, created_at_ms
        )
        SELECT ?, 'ADMIN', f.subject, NULL, NULL, 'SETTINGS_UPDATED', 'SETTINGS', 'platform', ?, ? ${admin.fromSql}
        RETURNING id
      `)
      .bind(auditId, JSON.stringify({ keys }), ts, h),
  );

  const results = await db.batch<D1QueryResultLike>(stmts);
  if (results[auditIdx]?.results?.length !== 1) return { status: 'denied' };

  return { status: 'ok', updated: validated, auditId };
}
