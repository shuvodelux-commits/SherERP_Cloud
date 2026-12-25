/**
 * M14-W2: Multi-Shop Owner Login Resolution, Shop Switcher Queries, Self-Service Shop Creation,
 * Downgrade PLAN_FROZEN Picker, and 1/Month Asia/Dhaka Freeze/Unfreeze Swap.
 *
 * Security & D1 invariants:
 * - Every D1 variable is named `db` and every D1 terminal is directly awaited (M03 Run 2).
 * - Multi-shop ownership is cryptographically anchored on verified Google `(issuer, subject)`
 *   respecting `0017` `platform_owner_recovery_overrides`.
 * - Security-frozen shops (`platform_shop_owner_access.enabled = 0`) can NEVER be switched into
 *   or swapped via billing controls.
 * - Monthly swap cap is enforced in SQL via `UNIQUE(owner_account_id, dhaka_year_month)`.
 */
import type {
  D1DatabaseLike,
  D1PreparedStatementLike,
  D1QueryResultLike,
  OwnerWorkerEnv,
  ShopBootstrapMigrationSqlLike,
} from '../types/worker-env.js';
import { createOpaqueSessionToken } from '../auth/session-token.ts';
import { BD_BUSINESS_CATEGORIES } from '../modules/business-type-presets.ts';
import { bootstrapPoolShopDatabase } from '../provisioning/shop-pool-bootstrap.ts';
import {
  listAvailablePoolSlots,
  resolveShopDbBinding,
} from '../provisioning/shop-provisioning-router.ts';
import { hasSaasCoreTables, resolveShopBillingContext } from './m14-tenant-portal.ts';
import {
  OPERATION_ID_RE,
  cleanText,
  computeDhakaYearMonth,
  isUniqueConstraintError,
  isUuid,
  parseTimestampMs,
} from './m14-saas-validation.ts';

const CATEGORY_SET: ReadonlySet<string> = new Set(BD_BUSINESS_CATEGORIES);
const DEFAULT_ISSUER = 'https://accounts.google.com';
const CHALLENGE_TTL_MS = 120_000;

interface TableRow {
  readonly name?: string;
}

interface CountRow {
  readonly n?: number | string;
}

interface EligibleShopDbRow {
  readonly shop_id: string;
  readonly display_name: string | null;
  readonly database_id: string;
  readonly database_marker: string;
  readonly binding_key: string | null;
  readonly billing_state?: string | null;
  readonly access_enabled?: number | null;
  readonly created_at_ms?: number | null;
  readonly approved_by_subject?: string | null;
}

interface PlanRow {
  readonly code: string;
  readonly name: string;
  readonly price_minor: number;
  readonly max_shops: number;
  readonly status: string;
}

interface OwnerShopStateRow {
  readonly shop_id: string;
  readonly billing_state: string;
  readonly access_enabled: number | null;
}

export interface EligibleOwnerShop {
  readonly shopId: string;
  readonly shop_id: string;
  readonly displayName: string;
  readonly database_id: string;
  readonly database_marker: string;
  readonly binding_key: string | null;
  readonly billingState: 'ACTIVE' | 'PLAN_FROZEN';
  readonly accessEnabled: boolean;
  readonly source: 'recovered-active' | 'enrolled' | 'first-time-gmail';
  readonly approved_by_subject?: string | null;
  readonly createdAtMs: number;
}

export interface OwnerAuthenticatedShop {
  readonly shopId: string;
  readonly shop_id: string;
  readonly displayName: string;
  readonly database_id: string;
  readonly database_marker: string;
  readonly binding_key: string | null;
  readonly billingState: 'ACTIVE' | 'PLAN_FROZEN';
  readonly accessEnabled: boolean;
  readonly isCurrent: boolean;
}

async function hasTable(db: D1DatabaseLike, tableName: string): Promise<boolean> {
  try {
    const row = await db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ? LIMIT 1")
      .bind(tableName)
      .first<TableRow>();
    return row?.name === tableName;
  } catch {
    return false;
  }
}

function hasBootstrapSql(
  env: OwnerWorkerEnv | Record<string, unknown> | null | undefined,
): env is OwnerWorkerEnv & {
  readonly SHOP_BOOTSTRAP_MIGRATION_SQL: Required<
    Pick<ShopBootstrapMigrationSqlLike, 'identitySql' | 'schemaSql'>
  > &
    ShopBootstrapMigrationSqlLike;
} {
  const bundle = (env as OwnerWorkerEnv | null | undefined)?.SHOP_BOOTSTRAP_MIGRATION_SQL;
  return Boolean(
    bundle &&
      Array.isArray(bundle.identitySql) &&
      bundle.identitySql.length > 0 &&
      Array.isArray(bundle.schemaSql) &&
      bundle.schemaSql.length > 0,
  );
}

async function deriveReservationOperationUuid(operationId: string): Promise<string> {
  if (isUuid(operationId)) return operationId.toLowerCase();
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(`m14-owner-shop-op:${operationId}`),
  );
  const hex = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/**
 * 1. Collects ALL eligible shops for a freshly verified Google identity during multi-shop login.
 * Prefers `ACTIVE` billingState shops before `PLAN_FROZEN` shops.
 */
export async function listEligibleShopsForGoogleIdentity(
  db: D1DatabaseLike | null | undefined,
  identity: { readonly issuer?: string; readonly subject?: string; readonly email?: string | null },
  { allowFirstTimeGmail = false }: { readonly allowFirstTimeGmail?: boolean } = {},
): Promise<EligibleOwnerShop[]> {
  if (!db || typeof db.prepare !== 'function' || !identity?.issuer || !identity?.subject) {
    return [];
  }
  const hasRecovery = await hasTable(db, 'platform_owner_recovery_overrides');
  const hasSaas = await hasSaasCoreTables(db);
  const hasLifecycle = await hasTable(db, 'saas_shop_lifecycle');
  const hasAccountControls = await hasTable(db, 'saas_shop_account_controls');
  const billingSelect = hasSaas ? ", COALESCE(bs.billing_state, 'ACTIVE') AS billing_state" : ", 'ACTIVE' AS billing_state";
  const billingJoin = hasSaas ? 'LEFT JOIN saas_shop_billing_state bs ON bs.shop_id = b.shop_id' : '';
  const lifecycleGuard = hasLifecycle
    ? "AND NOT EXISTS(SELECT 1 FROM saas_shop_lifecycle lc WHERE lc.shop_id = b.shop_id AND lc.state IN ('SOFT_DELETED', 'PURGED'))"
    : '';
  const signinBlockGuard = hasAccountControls
    ? 'AND NOT EXISTS(SELECT 1 FROM saas_shop_account_controls ac WHERE ac.shop_id = b.shop_id AND ac.signin_blocked = 1)'
    : '';

  const byShop = new Map<string, EligibleOwnerShop>();

  // A. Recovered ACTIVE shops
  if (hasRecovery) {
    const recRes = await db
      .prepare(`
        SELECT r.shop_id, res.display_name, b.database_id, b.database_marker, p.binding_key,
               res.created_at_ms, a.enabled AS access_enabled ${billingSelect}
        FROM platform_owner_recovery_overrides r
        JOIN platform_shop_owner_access a ON a.shop_id = r.shop_id AND a.enabled = 1
        JOIN platform_shop_bindings b ON b.shop_id = r.shop_id
        LEFT JOIN platform_shop_provisioning p ON p.shop_id = r.shop_id
        LEFT JOIN platform_shop_reservations res ON res.shop_id = r.shop_id
        ${billingJoin}
        WHERE r.status = 'ACTIVE' AND r.issuer = ? AND r.subject = ?
          ${lifecycleGuard}
          ${signinBlockGuard}
        ORDER BY res.created_at_ms ASC
      `)
      .bind(identity.issuer, identity.subject)
      .all<EligibleShopDbRow>();
    for (const row of recRes?.results || []) {
      byShop.set(row.shop_id, {
        shopId: row.shop_id,
        shop_id: row.shop_id,
        displayName: row.display_name || '',
        database_id: row.database_id,
        database_marker: row.database_marker,
        binding_key: row.binding_key,
        billingState: row.billing_state === 'PLAN_FROZEN' ? 'PLAN_FROZEN' : 'ACTIVE',
        accessEnabled: true,
        source: 'recovered-active',
        createdAtMs: Number(row.created_at_ms ?? 0),
      });
    }
  }

  // B. Returning enrolled shops (excluding any shop with a recovery override row)
  const enrolledRes = await db
    .prepare(`
      SELECT o.shop_id, res.display_name, b.database_id, b.database_marker, p.binding_key,
             res.created_at_ms, a.enabled AS access_enabled ${billingSelect}
      FROM platform_first_shop_owners o
      JOIN platform_shop_owner_access a ON a.shop_id = o.shop_id AND a.enabled = 1
      JOIN platform_shop_bindings b ON b.shop_id = o.shop_id
      LEFT JOIN platform_shop_provisioning p ON p.shop_id = o.shop_id
      LEFT JOIN platform_shop_reservations res ON res.shop_id = o.shop_id
      ${billingJoin}
      WHERE o.issuer = ? AND o.subject = ?
        ${hasRecovery ? 'AND NOT EXISTS(SELECT 1 FROM platform_owner_recovery_overrides r WHERE r.shop_id = o.shop_id)' : ''}
        ${lifecycleGuard}
        ${signinBlockGuard}
      ORDER BY res.created_at_ms ASC
    `)
    .bind(identity.issuer, identity.subject)
    .all<EligibleShopDbRow>();

  for (const row of enrolledRes?.results || []) {
    if (!byShop.has(row.shop_id)) {
      byShop.set(row.shop_id, {
        shopId: row.shop_id,
        shop_id: row.shop_id,
        displayName: row.display_name || '',
        database_id: row.database_id,
        database_marker: row.database_marker,
        binding_key: row.binding_key,
        billingState: row.billing_state === 'PLAN_FROZEN' ? 'PLAN_FROZEN' : 'ACTIVE',
        accessEnabled: true,
        source: 'enrolled',
        createdAtMs: Number(row.created_at_ms ?? 0),
      });
    }
  }

  // C. First-time approved Gmail shops (when OWNER_GMAIL_SIGNUP_ENABLED === 'true')
  if (allowFirstTimeGmail && identity.email) {
    const gmailRes = await db
      .prepare(`
        SELECT ga.shop_id, ga.approved_by_subject, res.display_name, b.database_id, b.database_marker, p.binding_key,
               res.created_at_ms ${billingSelect}
        FROM platform_owner_gmail_approvals ga
        JOIN platform_shop_bindings b ON b.shop_id = ga.shop_id
        LEFT JOIN platform_shop_provisioning p ON p.shop_id = ga.shop_id
        LEFT JOIN platform_shop_reservations res ON res.shop_id = ga.shop_id
        ${billingJoin}
        WHERE ga.email = ?
          AND NOT EXISTS(SELECT 1 FROM platform_first_shop_owners o WHERE o.shop_id = ga.shop_id)
          ${hasRecovery ? 'AND NOT EXISTS(SELECT 1 FROM platform_owner_recovery_overrides r WHERE r.shop_id = ga.shop_id)' : ''}
          AND NOT EXISTS(SELECT 1 FROM platform_shop_owner_access a WHERE a.shop_id = ga.shop_id AND a.enabled = 0)
          ${lifecycleGuard}
          ${signinBlockGuard}
        ORDER BY res.created_at_ms ASC
      `)
      .bind(identity.email)
      .all<EligibleShopDbRow>();

    for (const row of gmailRes?.results || []) {
      if (!byShop.has(row.shop_id)) {
        byShop.set(row.shop_id, {
          shopId: row.shop_id,
          shop_id: row.shop_id,
          displayName: row.display_name || '',
          database_id: row.database_id,
          database_marker: row.database_marker,
          binding_key: row.binding_key,
          billingState: row.billing_state === 'PLAN_FROZEN' ? 'PLAN_FROZEN' : 'ACTIVE',
          accessEnabled: true,
          source: 'first-time-gmail',
          approved_by_subject: row.approved_by_subject ?? null,
          createdAtMs: Number(row.created_at_ms ?? 0),
        });
      }
    }
  }

  const list = Array.from(byShop.values());
  list.sort((a, b) => {
    if (a.billingState !== b.billingState) {
      return a.billingState === 'ACTIVE' ? -1 : 1;
    }
    return a.createdAtMs - b.createdAtMs;
  });
  return list;
}

/**
 * 2. Lists ALL shops belonging to the currently authenticated Owner's verified Google `(issuer, subject)`,
 * including `accessEnabled` so `/api/owner/auth/switch-shop` rejects security-frozen shops explicitly (`403`).
 */
export async function listOwnerAuthenticatedShops(
  db: D1DatabaseLike | null | undefined,
  {
    currentShopId,
    ownerSubject,
    issuer = DEFAULT_ISSUER,
  }: { readonly currentShopId?: unknown; readonly ownerSubject?: unknown; readonly issuer?: string } = {},
): Promise<OwnerAuthenticatedShop[]> {
  if (!db || typeof db.prepare !== 'function' || typeof ownerSubject !== 'string' || !ownerSubject.trim()) {
    return [];
  }
  const hasRecovery = await hasTable(db, 'platform_owner_recovery_overrides');
  const hasSaas = await hasSaasCoreTables(db);
  const hasLifecycle = await hasTable(db, 'saas_shop_lifecycle');
  const billingSelect = hasSaas ? ", COALESCE(bs.billing_state, 'ACTIVE') AS billing_state" : ", 'ACTIVE' AS billing_state";
  const billingJoin = hasSaas ? 'LEFT JOIN saas_shop_billing_state bs ON bs.shop_id = b.shop_id' : '';
  const lifecycleGuard = hasLifecycle
    ? "AND NOT EXISTS(SELECT 1 FROM saas_shop_lifecycle lc WHERE lc.shop_id = b.shop_id AND lc.state IN ('SOFT_DELETED', 'PURGED'))"
    : '';

  const byShop = new Map<string, OwnerAuthenticatedShop & { readonly createdAtMs: number }>();

  if (hasRecovery) {
    const recRes = await db
      .prepare(`
        SELECT r.shop_id, res.display_name, b.database_id, b.database_marker, p.binding_key,
               a.enabled AS access_enabled, res.created_at_ms ${billingSelect}
        FROM platform_owner_recovery_overrides r
        JOIN platform_shop_bindings b ON b.shop_id = r.shop_id
        LEFT JOIN platform_shop_owner_access a ON a.shop_id = r.shop_id
        LEFT JOIN platform_shop_provisioning p ON p.shop_id = r.shop_id
        LEFT JOIN platform_shop_reservations res ON res.shop_id = r.shop_id
        ${billingJoin}
        WHERE r.status = 'ACTIVE' AND r.issuer = ? AND r.subject = ?
          ${lifecycleGuard}
        ORDER BY res.created_at_ms ASC
      `)
      .bind(issuer, ownerSubject)
      .all<EligibleShopDbRow>();
    for (const row of recRes?.results || []) {
      byShop.set(row.shop_id, {
        shopId: row.shop_id,
        shop_id: row.shop_id,
        displayName: row.display_name || '',
        database_id: row.database_id,
        database_marker: row.database_marker,
        binding_key: row.binding_key,
        billingState: row.billing_state === 'PLAN_FROZEN' ? 'PLAN_FROZEN' : 'ACTIVE',
        accessEnabled: Number(row.access_enabled ?? 0) === 1,
        isCurrent: row.shop_id === currentShopId,
        createdAtMs: Number(row.created_at_ms ?? 0),
      });
    }
  }

  const enrolledRes = await db
    .prepare(`
      SELECT o.shop_id, res.display_name, b.database_id, b.database_marker, p.binding_key,
             a.enabled AS access_enabled, res.created_at_ms ${billingSelect}
      FROM platform_first_shop_owners o
      JOIN platform_shop_bindings b ON b.shop_id = o.shop_id
      LEFT JOIN platform_shop_owner_access a ON a.shop_id = o.shop_id
      LEFT JOIN platform_shop_provisioning p ON p.shop_id = o.shop_id
      LEFT JOIN platform_shop_reservations res ON res.shop_id = o.shop_id
      ${billingJoin}
      WHERE o.issuer = ? AND o.subject = ?
        ${hasRecovery ? 'AND NOT EXISTS(SELECT 1 FROM platform_owner_recovery_overrides r WHERE r.shop_id = o.shop_id)' : ''}
        ${lifecycleGuard}
      ORDER BY res.created_at_ms ASC
    `)
    .bind(issuer, ownerSubject)
    .all<EligibleShopDbRow>();

  for (const row of enrolledRes?.results || []) {
    if (!byShop.has(row.shop_id)) {
      byShop.set(row.shop_id, {
        shopId: row.shop_id,
        shop_id: row.shop_id,
        displayName: row.display_name || '',
        database_id: row.database_id,
        database_marker: row.database_marker,
        binding_key: row.binding_key,
        billingState: row.billing_state === 'PLAN_FROZEN' ? 'PLAN_FROZEN' : 'ACTIVE',
        accessEnabled: Number(row.access_enabled ?? 0) === 1,
        isCurrent: row.shop_id === currentShopId,
        createdAtMs: Number(row.created_at_ms ?? 0),
      });
    }
  }

  const sorted = Array.from(byShop.values()).sort((a, b) => {
    if (a.billingState !== b.billingState) return a.billingState === 'ACTIVE' ? -1 : 1;
    return a.createdAtMs - b.createdAtMs;
  });

  return sorted.map(({ createdAtMs: _createdAtMs, ...shop }) => shop);
}

/**
 * 3. Self-Service Create Shop within active subscription `max_shops`:
 * - Claims next free pre-warmed `SHOP_POOL_01..09` slot and bootstraps it ready (`201`).
 * - Falls back cleanly to a `PENDING` `platform_signup_requests` row (`202`) if pool is full.
 */
export async function createOwnerSelfServiceShop(
  db: D1DatabaseLike | null | undefined,
  env: OwnerWorkerEnv | Record<string, unknown> | null | undefined,
  {
    currentShopId,
    ownerSubject,
    issuer = DEFAULT_ISSUER,
    businessName,
    businessCategory,
    operationId = null,
    nowMs = Date.now(),
  }: Record<string, unknown> = {},
): Promise<Record<string, unknown>> {
  if (!db || typeof db.prepare !== 'function' || typeof db.batch !== 'function') {
    return { status: 'unavailable' };
  }
  const cleanName = cleanText(businessName, 2, 120);
  const cleanCategory = typeof businessCategory === 'string' ? businessCategory.trim() : '';
  const cleanSubject = typeof ownerSubject === 'string' && ownerSubject.trim() ? ownerSubject.trim() : null;
  if (!cleanName || !CATEGORY_SET.has(cleanCategory) || !cleanSubject) {
    return { status: 'invalid', message: 'Valid businessName (2–120 chars) and businessCategory are required.' };
  }
  const cleanOpId =
    operationId === null || operationId === undefined || operationId === ''
      ? null
      : typeof operationId === 'string' && OPERATION_ID_RE.test(operationId.trim())
        ? operationId.trim()
        : undefined;
  if (cleanOpId === undefined) {
    return { status: 'invalid', message: 'operationId must be 8–64 safe characters.' };
  }

  const ts = parseTimestampMs(nowMs) ?? Date.now();
  const billing = await resolveShopBillingContext(db, currentShopId, ts);
  if (!billing.tableReady) return { status: 'unavailable' };
  if (!billing.found || !billing.ownerAccountId || !billing.primaryEmail) {
    return { status: 'not-found', message: 'Owner subscription account not found.' };
  }
  const ownerAccountId = billing.ownerAccountId;
  const ownerEmail = billing.primaryEmail.trim().toLowerCase();

  if (billing.isSubscriptionLocked) {
    return {
      status: 'payment-required',
      code: 'SUBSCRIPTION_EXPIRED',
      message: 'Renew your subscription before creating an additional shop.',
    };
  }

  // Idempotent replay check when operationId provided
  const reservationOpUuid = cleanOpId
    ? await deriveReservationOperationUuid(cleanOpId)
    : crypto.randomUUID();
  if (cleanOpId) {
    const existingRes = await db
      .prepare(`
        SELECT r.shop_id, r.display_name, p.binding_key, p.stage, bs.owner_account_id
        FROM platform_shop_reservations r
        LEFT JOIN platform_shop_provisioning p ON p.shop_id = r.shop_id
        LEFT JOIN saas_shop_billing_state bs ON bs.shop_id = r.shop_id
        WHERE r.operation_id = ?
        LIMIT 1
      `)
      .bind(reservationOpUuid)
      .first<{
        readonly shop_id: string;
        readonly display_name: string;
        readonly binding_key: string | null;
        readonly stage: string | null;
        readonly owner_account_id: string | null;
      }>();
    if (existingRes) {
      if (existingRes.owner_account_id !== ownerAccountId) {
        return {
          status: 'conflict',
          code: 'DUPLICATE_OPERATION_ID',
          message: 'This operationId has already been used.',
        };
      }
      return {
        status: 'created',
        idempotentReplay: true,
        shopId: existingRes.shop_id,
        displayName: existingRes.display_name,
        businessCategory: cleanCategory,
        poolBinding: existingRes.binding_key,
        provisioningStage: existingRes.stage || 'ready',
      };
    }
  }

  const hasLifecycle = await hasTable(db, 'saas_shop_lifecycle');
  const activeCountRow = await db
    .prepare(`
      SELECT COUNT(*) AS n
      FROM saas_shop_billing_state bs
      WHERE bs.owner_account_id = ?
        AND bs.billing_state = 'ACTIVE'
        ${hasLifecycle ? "AND NOT EXISTS(SELECT 1 FROM saas_shop_lifecycle lc WHERE lc.shop_id = bs.shop_id AND lc.state IN ('SOFT_DELETED', 'PURGED'))" : ''}
    `)
    .bind(ownerAccountId)
    .first<CountRow>();
  const activeShopCount = Number(activeCountRow?.n ?? 0);
  const maxShops = Number(billing.maxShops ?? 1);
  if (activeShopCount >= maxShops) {
    return {
      status: 'payment-required',
      code: 'PLAN_SHOP_LIMIT_REACHED',
      activeShopCount,
      maxShops,
      message: `Your ${billing.planCode} plan allows up to ${maxShops} active shop(s). Upgrade your plan to add more shops.`,
    };
  }

  const existingMobileRow = await db
    .prepare(`
      SELECT mobile_key FROM platform_owner_identities
      WHERE shop_id IN (SELECT shop_id FROM saas_shop_billing_state WHERE owner_account_id = ?)
        AND mobile_key IS NOT NULL
      ORDER BY created_at_ms DESC
      LIMIT 1
    `)
    .bind(ownerAccountId)
    .first<{ readonly mobile_key?: string | null }>();
  const mobileKey =
    typeof existingMobileRow?.mobile_key === 'string' && /^01[3-9][0-9]{8}$/.test(existingMobileRow.mobile_key)
      ? existingMobileRow.mobile_key
      : '01700000000';

  const freeSlots = await listAvailablePoolSlots(env, db);
  const chosenSlot = freeSlots[0] ?? null;
  const chosenShopDb = chosenSlot ? resolveShopDbBinding(env, { binding: chosenSlot.binding }) : null;
  const emailValidForProvisioning =
    ownerEmail.length >= 11 && ownerEmail.length <= 74 && ownerEmail.endsWith('@gmail.com');

  // Case B: No free pool slot (or bootstrap SQL missing) -> queue cleanly in platform_signup_requests (202)
  if (!chosenSlot || !chosenShopDb || !hasBootstrapSql(env) || !emailValidForProvisioning) {
    const signupId = crypto.randomUUID();
    const auditId = crypto.randomUUID();
    const queueEmail = emailValidForProvisioning
      ? ownerEmail
      : `owner-${ownerAccountId.slice(0, 8)}@gmail.com`;
    const hasFunnel = await hasTable(db, 'platform_signup_funnel_metadata');
    const queueStmts: D1PreparedStatementLike[] = [
      db
        .prepare(`
          INSERT INTO platform_signup_requests(
            signup_id, gmail, mobile_key, business_name, business_category, status, created_at_ms
          )
          SELECT ?, ?, ?, ?, ?, 'PENDING', ?
          WHERE (
            (
              SELECT COUNT(*) FROM saas_shop_billing_state bs
              WHERE bs.owner_account_id = ? AND bs.billing_state = 'ACTIVE'
                ${hasLifecycle ? "AND NOT EXISTS(SELECT 1 FROM saas_shop_lifecycle lc WHERE lc.shop_id = bs.shop_id AND lc.state IN ('SOFT_DELETED', 'PURGED'))" : ''}
            ) + (
              SELECT COUNT(*) FROM platform_signup_requests
              WHERE gmail = ? AND status = 'PENDING'
            )
          ) < (
            SELECT p.max_shops FROM saas_subscriptions s JOIN saas_plans p ON p.code = s.plan_code
            WHERE s.owner_account_id = ?
          )
          RETURNING signup_id
        `)
        .bind(
          signupId,
          queueEmail,
          mobileKey,
          cleanName,
          cleanCategory,
          ts,
          ownerAccountId,
          queueEmail,
          ownerAccountId,
        ),
    ];
    if (hasFunnel) {
      queueStmts.push(
        db
          .prepare(`
            INSERT OR IGNORE INTO platform_signup_funnel_metadata(signup_id, trial_days, source, created_at_ms)
            SELECT ?, NULL, 'owner_self_service', ?
            WHERE EXISTS(SELECT 1 FROM platform_signup_requests WHERE signup_id = ?)
          `)
          .bind(signupId, ts, signupId),
      );
    }
    queueStmts.push(
      db
        .prepare(`
          INSERT INTO saas_audit_log(
            id, actor_type, actor_id, owner_account_id, shop_id, action, target_type, target_id, details_json, created_at_ms
          )
          SELECT ?, 'OWNER', ?, ?, ?, 'OWNER_SHOP_CREATE_QUEUED', 'SIGNUP_REQUEST', ?, ?, ?
          WHERE EXISTS(SELECT 1 FROM platform_signup_requests WHERE signup_id = ?)
        `)
        .bind(
          auditId,
          cleanSubject,
          ownerAccountId,
          currentShopId,
          signupId,
          JSON.stringify({ businessName: cleanName, businessCategory: cleanCategory }),
          ts,
          signupId,
        ),
    );

    const queuedRes = await db.batch<D1QueryResultLike>(queueStmts);
    if (queuedRes[0]?.results?.length !== 1) {
      return {
        status: 'payment-required',
        code: 'PLAN_SHOP_LIMIT_REACHED',
        activeShopCount,
        maxShops,
        message: `Your ${billing.planCode} plan allows up to ${maxShops} active shop(s).`,
      };
    }

    return {
      status: 'provisioning_pending',
      signupId,
      displayName: cleanName,
      businessCategory: cleanCategory,
      message: 'No pre-warmed D1 slot available right now; queued for Admin provisioning.',
    };
  }

  // Case A: Claim free pool slot atomically (re-checking max_shops in SQL!), bootstrap Shop D1, promote ready & enroll Owner
  const newShopId = crypto.randomUUID();
  const databaseMarker = crypto.randomUUID();
  const inviteHash = createOpaqueSessionToken();
  const auditId = crypto.randomUUID();

  let reserveResults: readonly D1QueryResultLike[];
  try {
    reserveResults = await db.batch<D1QueryResultLike>([
      db
        .prepare(`
          INSERT INTO platform_shop_reservations(
            shop_id, operation_id, display_name, created_by_subject, created_at_ms
          )
          SELECT ?, ?, ?, ?, ?
          WHERE (
            SELECT COUNT(*) FROM saas_shop_billing_state bs
            WHERE bs.owner_account_id = ? AND bs.billing_state = 'ACTIVE'
              ${hasLifecycle ? "AND NOT EXISTS(SELECT 1 FROM saas_shop_lifecycle lc WHERE lc.shop_id = bs.shop_id AND lc.state IN ('SOFT_DELETED', 'PURGED'))" : ''}
          ) < (
            SELECT p.max_shops FROM saas_subscriptions s JOIN saas_plans p ON p.code = s.plan_code
            WHERE s.owner_account_id = ?
          )
          RETURNING shop_id
        `)
        .bind(
          newShopId,
          reservationOpUuid,
          cleanName,
          cleanSubject,
          ts,
          ownerAccountId,
          ownerAccountId,
        ),
      db
        .prepare(`
          INSERT INTO platform_shop_provisioning(
            shop_id, owner_email, database_marker, stage, database_id, binding_key, allocation_evidence, failed_stage
          )
          SELECT ?, ?, ?, 'allocated', ?, ?, ?, NULL
          WHERE EXISTS(SELECT 1 FROM platform_shop_reservations WHERE shop_id = ?)
          RETURNING shop_id
        `)
        .bind(
          newShopId,
          ownerEmail,
          databaseMarker,
          chosenSlot.databaseId,
          chosenSlot.binding,
          `owner-self-service-pool:${chosenSlot.binding}`,
          newShopId,
        ),
      db
        .prepare(`
          INSERT INTO saas_shop_billing_state(
            shop_id, owner_account_id, billing_state, legacy_full_access, frozen_reason, updated_at_ms
          )
          SELECT ?, ?, 'ACTIVE', 0, '', ?
          WHERE EXISTS(SELECT 1 FROM platform_shop_provisioning WHERE shop_id = ?)
          RETURNING shop_id
        `)
        .bind(newShopId, ownerAccountId, ts, newShopId),
    ]);
  } catch (err: unknown) {
    if (isUniqueConstraintError(err)) {
      return {
        status: 'conflict',
        code: 'POOL_SLOT_CONFLICT',
        message: 'Could not claim pre-warmed database slot; please retry.',
      };
    }
    throw err;
  }

  if (
    reserveResults[0]?.results?.length !== 1 ||
    reserveResults[1]?.results?.length !== 1 ||
    reserveResults[2]?.results?.length !== 1
  ) {
    return {
      status: 'payment-required',
      code: 'PLAN_SHOP_LIMIT_REACHED',
      activeShopCount,
      maxShops,
      message: `Your ${billing.planCode} plan allows up to ${maxShops} active shop(s).`,
    };
  }

  try {
    await bootstrapPoolShopDatabase({
      shopDb: chosenShopDb,
      shopId: newShopId,
      databaseId: chosenSlot.databaseId,
      databaseMarker,
      identitySql: env.SHOP_BOOTSTRAP_MIGRATION_SQL.identitySql,
      schemaSql: env.SHOP_BOOTSTRAP_MIGRATION_SQL.schemaSql,
      upgradeSql: env.SHOP_BOOTSTRAP_MIGRATION_SQL.upgradeSql || [],
      businessName: cleanName,
      businessCategory: cleanCategory,
    });
  } catch {
    await db
      .prepare("UPDATE platform_shop_provisioning SET failed_stage = 'schema-migrations' WHERE shop_id = ? AND stage = 'allocated'")
      .bind(newShopId)
      .run()
      .catch(() => {});
    return { status: 'unavailable', message: 'Shop database initialization failed.' };
  }

  const readyResults = await db.batch<D1QueryResultLike>([
    db
      .prepare(`
        UPDATE platform_shop_provisioning
        SET stage = 'ready', failed_stage = NULL
        WHERE shop_id = ? AND stage = 'allocated'
        RETURNING shop_id
      `)
      .bind(newShopId),
    db
      .prepare(`
        INSERT INTO platform_owner_invitations(
          token_hash, shop_id, recipient_issuer, recipient_subject, issued_by_subject, issued_at_ms, expires_at_ms
        )
        SELECT ?, b.shop_id, ?, ?, ?, ?, ?
        FROM platform_shop_bindings b
        WHERE b.shop_id = ?
      `)
      .bind(inviteHash, issuer, cleanSubject, cleanSubject, ts, ts + CHALLENGE_TTL_MS, newShopId),
    db
      .prepare(`
        INSERT INTO platform_first_shop_owners(shop_id, invite_hash, issuer, subject, accepted_at_ms)
        SELECT shop_id, token_hash, recipient_issuer, recipient_subject, ?
        FROM platform_owner_invitations
        WHERE token_hash = ? AND shop_id = ?
        RETURNING shop_id
      `)
      .bind(ts, inviteHash, newShopId),
    db
      .prepare(`
        INSERT OR IGNORE INTO platform_owner_identities(
          identity_id, shop_id, identity_type, identity_key, mobile_key, status, security_epoch, created_at_ms
        )
        VALUES (?, ?, 'google_gmail', ?, ?, 'Active', 1, ?)
      `)
      .bind(crypto.randomUUID(), newShopId, ownerEmail, mobileKey, ts),
    db
      .prepare(`
        INSERT INTO saas_audit_log(
          id, actor_type, actor_id, owner_account_id, shop_id, action, target_type, target_id, details_json, created_at_ms
        )
        VALUES (?, 'OWNER', ?, ?, ?, 'OWNER_SHOP_SELF_CREATED', 'SHOP', ?, ?, ?)
      `)
      .bind(
        auditId,
        cleanSubject,
        ownerAccountId,
        newShopId,
        newShopId,
        JSON.stringify({ businessName: cleanName, businessCategory: cleanCategory, poolBinding: chosenSlot.binding }),
        ts,
      ),
  ]);

  if (readyResults[0]?.results?.length !== 1 || readyResults[2]?.results?.length !== 1) {
    return { status: 'unavailable', message: 'Shop readiness promotion failed.' };
  }

  return {
    status: 'created',
    idempotentReplay: false,
    shopId: newShopId,
    displayName: cleanName,
    businessCategory: cleanCategory,
    poolBinding: chosenSlot.binding,
    provisioningStage: 'ready',
  };
}

/**
 * 4. Downgrade Freeze Picker:
 * Owner picks up to `effectiveMaxShops` shops to keep `ACTIVE`; excess owned shops become `PLAN_FROZEN`.
 * Never permits free self-upgrade (`targetPlan.price_minor <= currentPlan.price_minor` required).
 */
export async function downgradeFreezeOwnerShops(
  db: D1DatabaseLike | null | undefined,
  {
    currentShopId,
    actorId,
    keepActiveShopIds,
    targetPlanCode = null,
    reason = '',
    nowMs = Date.now(),
  }: Record<string, unknown> = {},
): Promise<Record<string, unknown>> {
  if (!db || typeof db.prepare !== 'function' || typeof db.batch !== 'function') {
    return { status: 'unavailable' };
  }
  const ts = parseTimestampMs(nowMs) ?? Date.now();
  const billing = await resolveShopBillingContext(db, currentShopId, ts);
  if (!billing.tableReady) return { status: 'unavailable' };
  if (!billing.found || !billing.ownerAccountId || !billing.planCode) {
    return { status: 'not-found', message: 'Owner subscription account not found.' };
  }
  const ownerAccountId = billing.ownerAccountId;

  if (!Array.isArray(keepActiveShopIds) || keepActiveShopIds.length === 0) {
    return { status: 'invalid', message: 'keepActiveShopIds must include at least 1 valid shopId.' };
  }
  const keepSet = new Set<string>();
  for (const item of keepActiveShopIds) {
    if (!isUuid(item)) {
      return { status: 'invalid', message: 'Every entry in keepActiveShopIds must be a valid UUID.' };
    }
    keepSet.add(item);
  }
  const cleanReason = cleanText(reason, 0, 250);
  if (cleanReason === null) {
    return { status: 'invalid', message: 'Reason must be plain text up to 250 characters.' };
  }

  let effectivePlanCode = billing.planCode;
  let effectiveMaxShops = Number(billing.maxShops ?? 1);
  const normTargetPlan =
    typeof targetPlanCode === 'string' && targetPlanCode.trim()
      ? targetPlanCode.trim().toUpperCase()
      : null;

  if (normTargetPlan) {
    const plan = await db
      .prepare("SELECT code, name, price_minor, max_shops, status FROM saas_plans WHERE code = ? AND status = 'ACTIVE' LIMIT 1")
      .bind(normTargetPlan)
      .first<PlanRow>();
    if (!plan) return { status: 'not-found', message: `Active plan ${normTargetPlan} not found.` };
    if (Number(plan.price_minor) > Number(billing.planPriceMinor ?? 0)) {
      return {
        status: 'invalid',
        code: 'INVALID_DOWNGRADE_PLAN',
        message: 'Cannot self-upgrade via downgrade-freeze; create a plan upgrade invoice instead.',
      };
    }
    effectivePlanCode = plan.code;
    effectiveMaxShops = Number(plan.max_shops);
  }

  if (keepSet.size > effectiveMaxShops) {
    return {
      status: 'invalid',
      code: 'KEEP_SHOPS_EXCEEDS_PLAN_LIMIT',
      message: `Plan ${effectivePlanCode} allows at most ${effectiveMaxShops} active shop(s).`,
    };
  }

  const hasLifecycle = await hasTable(db, 'saas_shop_lifecycle');
  const lifecycleGuard = hasLifecycle
    ? "AND NOT EXISTS(SELECT 1 FROM saas_shop_lifecycle lc WHERE lc.shop_id = bs.shop_id AND lc.state IN ('SOFT_DELETED', 'PURGED'))"
    : '';

  const allShopsRes = await db
    .prepare(`
      SELECT bs.shop_id, bs.billing_state, a.enabled AS access_enabled
      FROM saas_shop_billing_state bs
      LEFT JOIN platform_shop_owner_access a ON a.shop_id = bs.shop_id
      WHERE bs.owner_account_id = ?
        ${lifecycleGuard}
    `)
    .bind(ownerAccountId)
    .all<OwnerShopStateRow>();
  const ownedShops = allShopsRes?.results || [];
  const ownedById = new Map<string, OwnerShopStateRow>(ownedShops.map((s) => [s.shop_id, s]));

  for (const keepId of keepSet) {
    const shopRow = ownedById.get(keepId);
    if (!shopRow) {
      return {
        status: 'forbidden',
        code: 'SHOP_OWNER_MISMATCH',
        message: 'All keepActiveShopIds must belong to this owner account.',
      };
    }
    if (shopRow.access_enabled === 0) {
      return {
        status: 'forbidden',
        code: 'SHOP_SECURITY_FROZEN',
        message: 'Security-frozen shops cannot be kept active via downgrade selection.',
      };
    }
    if (shopRow.billing_state !== 'ACTIVE') {
      return {
        status: 'conflict',
        code: 'CANNOT_UNFREEZE_VIA_DOWNGRADE',
        message: 'Cannot unfreeze a PLAN_FROZEN shop via downgrade selection. Use the monthly shop swap (1/month) or upgrade your plan.',
      };
    }
  }

  const activeShopIds = Array.from(keepSet);
  const frozenShopIds = ownedShops.map((s) => s.shop_id).filter((id) => !keepSet.has(id));
  const freezeReasonText = cleanReason || `Plan limit freeze (${effectivePlanCode})`;
  const auditId = crypto.randomUUID();
  const cleanActor = cleanText(actorId, 1, 128) ?? ownerAccountId;
  const keepPlaceholders = activeShopIds.map(() => '?').join(', ');
  const keepAllActiveGuardSql = `(
    SELECT COUNT(*)
    FROM saas_shop_billing_state bs
    LEFT JOIN platform_shop_owner_access a ON a.shop_id = bs.shop_id
    WHERE bs.owner_account_id = ?
      AND bs.shop_id IN (${keepPlaceholders})
      AND bs.billing_state = 'ACTIVE'
      AND (a.enabled IS NULL OR a.enabled = 1)
      ${lifecycleGuard}
  ) = ?`;
  const keepAllActiveGuardParams: readonly unknown[] = [ownerAccountId, ...activeShopIds, activeShopIds.length];

  // Defense-in-depth: NEVER UPDATE any shop to 'ACTIVE' inside downgradeFreezeOwnerShops.
  // Only freeze currently-ACTIVE excess shops, guarded atomically on every kept shop still being ACTIVE & not security-frozen.
  const stmts: D1PreparedStatementLike[] = [];
  for (const id of frozenShopIds) {
    stmts.push(
      db
        .prepare(`
          UPDATE saas_shop_billing_state
          SET billing_state = 'PLAN_FROZEN', frozen_reason = ?, updated_at_ms = ?
          WHERE owner_account_id = ? AND shop_id = ? AND billing_state = 'ACTIVE'
            AND ${keepAllActiveGuardSql}
        `)
        .bind(freezeReasonText, ts, ownerAccountId, id, ...keepAllActiveGuardParams),
    );
  }
  if (normTargetPlan && effectivePlanCode !== billing.planCode) {
    stmts.push(
      db
        .prepare(`
          UPDATE saas_subscriptions
          SET plan_code = ?, updated_at_ms = ?
          WHERE owner_account_id = ?
            AND ${keepAllActiveGuardSql}
        `)
        .bind(effectivePlanCode, ts, ownerAccountId, ...keepAllActiveGuardParams),
    );
  }
  stmts.push(
    db
      .prepare(`
        INSERT INTO saas_audit_log(
          id, actor_type, actor_id, owner_account_id, shop_id, action, target_type, target_id, details_json, created_at_ms
        )
        SELECT ?, 'OWNER', ?, ?, ?, 'OWNER_SHOPS_DOWNGRADE_FREEZE', 'SUBSCRIPTION', ?, ?, ?
        WHERE ${keepAllActiveGuardSql}
        RETURNING id
      `)
      .bind(
        auditId,
        cleanActor,
        ownerAccountId,
        currentShopId,
        ownerAccountId,
        JSON.stringify({ planCode: effectivePlanCode, activeShopIds, frozenShopIds, reason: freezeReasonText }),
        ts,
        ...keepAllActiveGuardParams,
      ),
  );

  const batchResults = await db.batch<D1QueryResultLike>(stmts);
  if (batchResults[batchResults.length - 1]?.results?.length !== 1) {
    return {
      status: 'conflict',
      code: 'CANNOT_UNFREEZE_VIA_DOWNGRADE',
      message: 'Shop billing or security state changed concurrently; refresh and retry.',
    };
  }

  return {
    status: 'ok',
    planCode: effectivePlanCode,
    maxShops: effectiveMaxShops,
    activeShopIds,
    frozenShopIds,
  };
}

/**
 * 5. 1/Month Asia/Dhaka Freeze/Unfreeze Swap:
 * Atomically swaps one `ACTIVE` shop with one `PLAN_FROZEN` shop owned by the same owner,
 * guarded by SQL `UNIQUE(owner_account_id, dhaka_year_month)` and Security-Freeze exclusion.
 */
export async function swapOwnerFrozenShop(
  db: D1DatabaseLike | null | undefined,
  {
    currentShopId,
    actorId,
    freezeShopId,
    unfreezeShopId,
    reason = '',
    nowMs = Date.now(),
  }: Record<string, unknown> = {},
): Promise<Record<string, unknown>> {
  if (!db || typeof db.prepare !== 'function' || typeof db.batch !== 'function') {
    return { status: 'unavailable' };
  }
  if (!isUuid(freezeShopId) || !isUuid(unfreezeShopId) || freezeShopId === unfreezeShopId) {
    return { status: 'invalid', message: 'Two distinct valid shop IDs (freezeShopId, unfreezeShopId) are required.' };
  }
  const cleanReason = cleanText(reason, 0, 250);
  if (cleanReason === null) {
    return { status: 'invalid', message: 'Reason must be plain text up to 250 characters.' };
  }
  const ts = parseTimestampMs(nowMs) ?? Date.now();
  const billing = await resolveShopBillingContext(db, currentShopId, ts);
  if (!billing.tableReady) return { status: 'unavailable' };
  if (!billing.found || !billing.ownerAccountId) {
    return { status: 'not-found', message: 'Owner subscription account not found.' };
  }
  const ownerAccountId = billing.ownerAccountId;
  const hasLifecycle = await hasTable(db, 'saas_shop_lifecycle');
  const lifecycleGuard = hasLifecycle
    ? "AND NOT EXISTS(SELECT 1 FROM saas_shop_lifecycle lc WHERE lc.shop_id = bs.shop_id AND lc.state IN ('SOFT_DELETED', 'PURGED'))"
    : '';

  const pairRes = await db
    .prepare(`
      SELECT bs.shop_id, bs.billing_state, a.enabled AS access_enabled
      FROM saas_shop_billing_state bs
      LEFT JOIN platform_shop_owner_access a ON a.shop_id = bs.shop_id
      WHERE bs.owner_account_id = ? AND bs.shop_id IN (?, ?)
        ${lifecycleGuard}
    `)
    .bind(ownerAccountId, freezeShopId, unfreezeShopId)
    .all<OwnerShopStateRow>();
  const rows = pairRes?.results || [];
  const freezeRow = rows.find((r) => r.shop_id === freezeShopId);
  const unfreezeRow = rows.find((r) => r.shop_id === unfreezeShopId);

  if (!freezeRow || !unfreezeRow) {
    return {
      status: 'forbidden',
      code: 'SHOP_OWNER_MISMATCH',
      message: 'Both shops must belong to your owner account.',
    };
  }
  if (freezeRow.access_enabled === 0 || unfreezeRow.access_enabled === 0) {
    return {
      status: 'forbidden',
      code: 'SHOP_SECURITY_FROZEN',
      message: 'Security-frozen shops cannot be swapped.',
    };
  }
  if (freezeRow.billing_state !== 'ACTIVE' || unfreezeRow.billing_state !== 'PLAN_FROZEN') {
    return {
      status: 'conflict',
      code: 'INVALID_SWAP_STATE',
      message: 'freezeShopId must be ACTIVE and unfreezeShopId must be PLAN_FROZEN.',
    };
  }

  const dhakaYearMonth = computeDhakaYearMonth(ts);
  const swapId = crypto.randomUUID();
  const auditId = crypto.randomUUID();
  const cleanActor = cleanText(actorId, 1, 128) ?? ownerAccountId;
  const freezeReasonText = cleanReason || `Monthly swap (${dhakaYearMonth})`;

  let results: readonly D1QueryResultLike[];
  try {
    results = await db.batch<D1QueryResultLike>([
      db
        .prepare(`
          INSERT INTO saas_shop_freeze_swaps(
            swap_id, owner_account_id, dhaka_year_month, frozen_shop_id, unfrozen_shop_id, created_at_ms
          )
          SELECT ?, ?, ?, ?, ?, ?
          WHERE EXISTS(
            SELECT 1 FROM saas_shop_billing_state bs
            LEFT JOIN platform_shop_owner_access a ON a.shop_id = bs.shop_id
            WHERE bs.shop_id = ? AND bs.owner_account_id = ? AND bs.billing_state = 'ACTIVE'
              AND (a.enabled IS NULL OR a.enabled = 1)
              ${lifecycleGuard}
          )
          AND EXISTS(
            SELECT 1 FROM saas_shop_billing_state bs
            LEFT JOIN platform_shop_owner_access a ON a.shop_id = bs.shop_id
            WHERE bs.shop_id = ? AND bs.owner_account_id = ? AND bs.billing_state = 'PLAN_FROZEN'
              AND (a.enabled IS NULL OR a.enabled = 1)
              ${lifecycleGuard}
          )
          RETURNING swap_id
        `)
        .bind(
          swapId,
          ownerAccountId,
          dhakaYearMonth,
          freezeShopId,
          unfreezeShopId,
          ts,
          freezeShopId,
          ownerAccountId,
          unfreezeShopId,
          ownerAccountId,
        ),
      db
        .prepare(`
          UPDATE saas_shop_billing_state
          SET billing_state = 'PLAN_FROZEN', frozen_reason = ?, updated_at_ms = ?
          WHERE shop_id = ? AND owner_account_id = ? AND billing_state = 'ACTIVE'
            AND EXISTS(SELECT 1 FROM saas_shop_freeze_swaps WHERE swap_id = ?)
          RETURNING shop_id
        `)
        .bind(freezeReasonText, ts, freezeShopId, ownerAccountId, swapId),
      db
        .prepare(`
          UPDATE saas_shop_billing_state
          SET billing_state = 'ACTIVE', frozen_reason = '', updated_at_ms = ?
          WHERE shop_id = ? AND owner_account_id = ? AND billing_state = 'PLAN_FROZEN'
            AND EXISTS(SELECT 1 FROM saas_shop_freeze_swaps WHERE swap_id = ?)
          RETURNING shop_id
        `)
        .bind(ts, unfreezeShopId, ownerAccountId, swapId),
      db
        .prepare(`
          INSERT INTO saas_audit_log(
            id, actor_type, actor_id, owner_account_id, shop_id, action, target_type, target_id, details_json, created_at_ms
          )
          SELECT ?, 'OWNER', ?, ?, ?, 'OWNER_SHOP_FREEZE_SWAPPED', 'SHOP_SWAP', ?, ?, ?
          WHERE EXISTS(SELECT 1 FROM saas_shop_freeze_swaps WHERE swap_id = ?)
        `)
        .bind(
          auditId,
          cleanActor,
          ownerAccountId,
          currentShopId,
          swapId,
          JSON.stringify({ dhakaYearMonth, freezeShopId, unfreezeShopId, reason: freezeReasonText }),
          ts,
          swapId,
        ),
    ]);
  } catch (err: unknown) {
    if (isUniqueConstraintError(err)) {
      return {
        status: 'conflict',
        code: 'MONTHLY_SWAP_LIMIT_REACHED',
        dhakaYearMonth,
        message: 'You have already used your 1 monthly shop swap for this Asia/Dhaka calendar month.',
      };
    }
    throw err;
  }

  if (
    results[0]?.results?.length !== 1 ||
    results[1]?.results?.length !== 1 ||
    results[2]?.results?.length !== 1
  ) {
    return {
      status: 'conflict',
      code: 'INVALID_SWAP_STATE',
      message: 'Shop state changed concurrently; refresh and retry.',
    };
  }

  return {
    status: 'ok',
    swapId,
    dhakaYearMonth,
    frozenShopId: freezeShopId,
    unfrozenShopId: unfreezeShopId,
  };
}
