/**
 * M03/M04 Phase 1 & Phase 5: Public Business Signup Intake & Super Admin Approval Pipeline
 * (M13-W8 TypeScript).
 *
 * Flow:
 * 1. Public signup collects ONLY Gmail, valid BD mobile, Business Name, and
 *    Bangladeshi Business Category (plus optional allowlisted Demo-to-Trial
 *    funnel metadata `trialDays` and `source`) -> stored as `PENDING` in CONTROL_DB.
 * 2. TOTP-authenticated Super Admin reviews in Control Center and clicks Approve
 *    (or Reject).
 * 3. Approve atomically transitions signup -> `APPROVED`, reserves `shop_id`,
 *    records `platform_owner_identities` (Gmail + canonical BD mobile for future
 *    SMS OTP), creates `platform_shop_provisioning` (`allocated` when claiming a
 *    pre-warmed pool slot in `pool` mode, or `reserved` for `dynamic` mode).
 * 4. When `SHOP_BOOTSTRAP_MIGRATION_SQL` is supplied in pool mode (automatically
 *    injected by `build-admin-control-deploy.mjs`), Approve automatically bootstraps
 *    the claimed `SHOP_POOL_01..09` D1 database (`shop_identity`, `shop_owner_write_grant`,
 *    and all ERP tables through `0033`) in bounded chunks, promotes `stage = 'ready'`
 *    (firing the `0011` trigger to populate `platform_shop_bindings` and
 *    `platform_owner_gmail_approvals`), and sends the Brevo/Resend approval email.
 */
import type {
  D1DatabaseLike,
  D1QueryResultLike,
  OwnerWorkerEnv,
  ShopBootstrapMigrationSqlLike,
} from '../types/worker-env.js';
import { normalizeGoogleGmail } from './google-id-token.ts';
import { CURRENT_PLATFORM_ADMIN_FROM } from './platform-superadmin-session.ts';
import { hashOpaqueSessionToken } from './session-token.ts';
import { canonicalStaffLoginPhone, requestValues } from './m04-shop-staff-session-scope.ts';
import { buildShopApprovedEmail, sendPlatformEmail } from '../notifications/email-provider.ts';
import {
  listAvailablePoolSlots,
  resolveProvisioningMode,
  resolveShopDbBinding,
  type PoolSlotEntry,
} from '../provisioning/shop-provisioning-router.ts';
import { bootstrapPoolShopDatabase } from '../provisioning/shop-pool-bootstrap.ts';
import { BD_BUSINESS_CATEGORIES } from '../modules/business-type-presets.ts';

export { BD_BUSINESS_CATEGORIES };

export interface SubmitSignupResult {
  readonly status: 'unavailable' | 'invalid' | 'conflict' | 'created';
  readonly message: string;
  readonly signupId?: string;
  readonly gmail?: string;
  readonly mobileKey?: string;
  readonly businessName?: string;
  readonly businessCategory?: string;
  readonly trialDays?: number;
  readonly source?: string;
}

export interface ListSignupsOptions {
  readonly statusFilter?: string;
  readonly limit?: number;
}

export interface ListSignupsResult {
  readonly status: 'unavailable' | 'denied' | 'ok';
  readonly signups?: readonly Record<string, unknown>[];
}

export interface ApproveSignupOptions {
  readonly signupId?: unknown;
  readonly operationId?: unknown;
  readonly nowMs?: number;
  readonly fetchImpl?: typeof fetch;
}

export interface SignupAdminActionResult {
  readonly status: 'unavailable' | 'invalid' | 'denied' | 'not-found' | 'conflict' | 'approved' | 'ready' | 'rejected';
  readonly message?: string;
  readonly signupId?: string;
  readonly shopId?: string;
  readonly gmail?: string;
  readonly ownerEmail?: string;
  readonly mobileKey?: string;
  readonly businessName?: string;
  readonly businessCategory?: string;
  readonly provisioningMode?: string;
  readonly provisioningStage?: string;
  readonly poolBinding?: string | null;
  readonly bootstrap?: Record<string, unknown>;
  readonly email?: Record<string, unknown>;
}

interface ParsedSignupInput {
  readonly gmail: unknown;
  readonly mobile: unknown;
  readonly businessName: unknown;
  readonly businessCategory: unknown;
  readonly trialDays: number | null;
  readonly source: string;
}

interface ExistingSignupRow {
  readonly signup_id: string;
  readonly status: string;
}

interface AdminSubjectRow {
  readonly subject?: string;
}

interface SignupDetailRow {
  readonly signup_id: string;
  readonly gmail: string;
  readonly mobile_key: string;
  readonly business_name: string;
  readonly business_category: string;
  readonly status: string;
  readonly shop_id: string | null;
}

interface ProvisioningRow {
  readonly shop_id: string;
  readonly owner_email: string;
  readonly database_id: string | null;
  readonly database_marker: string | null;
  readonly binding_key: string | null;
  readonly stage: string;
}

interface ShopIdRow {
  readonly shop_id?: string;
}

interface SignupIdRow {
  readonly signup_id?: string;
}

const CATEGORY_SET = new Set<string>(BD_BUSINESS_CATEGORIES);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const NAME_RE = /^[^\u0000-\u001f\u007f]{2,120}$/u;
const REASON_RE = /^[^\u0000-\u001f\u007f]{0,250}$/u;
const FUNNEL_SOURCE_RE = /^[a-z0-9_-]{1,40}$/;
const FUNNEL_TABLE_DDL = `CREATE TABLE IF NOT EXISTS platform_signup_funnel_metadata (
  signup_id TEXT PRIMARY KEY
    REFERENCES platform_signup_requests(signup_id) ON DELETE RESTRICT
    CHECK(length(signup_id) = 36),
  trial_days INTEGER CHECK(trial_days IS NULL OR trial_days BETWEEN 1 AND 90),
  source TEXT NOT NULL DEFAULT '' CHECK(length(source) <= 40),
  created_at_ms INTEGER NOT NULL CHECK(created_at_ms > 0)
) STRICT`;

function hasBootstrapSql(
  env: OwnerWorkerEnv | Record<string, unknown> | null | undefined,
): env is OwnerWorkerEnv & {
  readonly SHOP_BOOTSTRAP_MIGRATION_SQL: Required<Pick<ShopBootstrapMigrationSqlLike, 'identitySql' | 'schemaSql'>> &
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

function parseSignupInput(input: unknown): ParsedSignupInput | null {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const proto = Object.getPrototypeOf(input);
  if (proto !== Object.prototype && proto !== null) return null;
  const requiredKeys = ['gmail', 'mobile', 'businessName', 'businessCategory'];
  const allowedKeys = new Set([...requiredKeys, 'trialDays', 'source']);
  const rec = input as Record<string, unknown>;
  const keys = Object.keys(rec);
  if (keys.some((k) => !allowedKeys.has(k))) return null;
  const core: Record<string, unknown> = {};
  for (const key of requiredKeys) {
    const desc = Object.getOwnPropertyDescriptor(rec, key);
    if (!desc || !Object.hasOwn(desc, 'value')) return null;
    core[key] = desc.value;
  }
  const checkedCore = requestValues(core, requiredKeys);
  if (!checkedCore) return null;

  let trialDays: number | null = null;
  if (Object.hasOwn(rec, 'trialDays')) {
    const desc = Object.getOwnPropertyDescriptor(rec, 'trialDays');
    if (!desc || !Object.hasOwn(desc, 'value')) return null;
    if (desc.value !== null && desc.value !== undefined && desc.value !== '') {
      const n = Number(desc.value);
      if (!Number.isInteger(n) || n < 1 || n > 90) return null;
      trialDays = n;
    }
  }

  let source = '';
  if (Object.hasOwn(rec, 'source')) {
    const desc = Object.getOwnPropertyDescriptor(rec, 'source');
    if (!desc || !Object.hasOwn(desc, 'value')) return null;
    if (desc.value !== null && desc.value !== undefined && desc.value !== '') {
      if (typeof desc.value !== 'string') return null;
      const cleanSource = desc.value.trim().toLowerCase();
      if (!FUNNEL_SOURCE_RE.test(cleanSource)) return null;
      source = cleanSource;
    }
  }

  return {
    gmail: checkedCore.gmail,
    mobile: checkedCore.mobile,
    businessName: checkedCore.businessName,
    businessCategory: checkedCore.businessCategory,
    trialDays,
    source,
  };
}

async function persistSignupFunnelMetadata(
  controlDb: D1DatabaseLike,
  { signupId, trialDays, source, nowMs }: { readonly signupId: string; readonly trialDays: number | null; readonly source: string; readonly nowMs: number },
): Promise<void> {
  if (trialDays === null && !source) return;
  try {
    await controlDb.prepare(FUNNEL_TABLE_DDL).run();
    await controlDb
      .prepare(`
        INSERT OR REPLACE INTO platform_signup_funnel_metadata(
          signup_id, trial_days, source, created_at_ms
        ) VALUES (?, ?, ?, ?)
      `)
      .bind(signupId, trialDays, source, nowMs)
      .run();
  } catch {
    // Non-fatal: core signup request is already persisted.
  }
}

async function hasFunnelMetadataTable(controlDb: D1DatabaseLike): Promise<boolean> {
  try {
    const row = await controlDb
      .prepare(
        `SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = 'platform_signup_funnel_metadata' LIMIT 1`,
      )
      .first();
    return Boolean(row);
  } catch {
    return false;
  }
}

async function hasShopLifecycleTable(controlDb: D1DatabaseLike): Promise<boolean> {
  try {
    const row = await controlDb
      .prepare(
        `SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = 'saas_shop_lifecycle' LIMIT 1`,
      )
      .first();
    return Boolean(row);
  } catch {
    return false;
  }
}

/** Public signup submission (no session required; caller must rate-limit / Turnstile-gate / OTP-verify). */
export async function submitBusinessSignup(
  controlDb: D1DatabaseLike | null | undefined,
  input: unknown,
  { nowMs = Date.now() }: { readonly nowMs?: number } = {},
): Promise<SubmitSignupResult> {
  if (typeof controlDb?.prepare !== 'function' || !Number.isSafeInteger(nowMs) || nowMs <= 0) {
    return { status: 'unavailable', message: 'Signup storage unavailable.' };
  }
  const parsed = parseSignupInput(input);
  if (!parsed) {
    return { status: 'invalid', message: 'Provide gmail, mobile, businessName, and businessCategory.' };
  }
  const gmail = typeof parsed.gmail === 'string' ? normalizeGoogleGmail(parsed.gmail.trim()) : null;
  const mobileKey = canonicalStaffLoginPhone(parsed.mobile);
  const businessName = typeof parsed.businessName === 'string' ? parsed.businessName.trim() : '';
  const businessCategory = typeof parsed.businessCategory === 'string' ? parsed.businessCategory.trim() : '';

  if (!gmail) return { status: 'invalid', message: 'Enter a valid @gmail.com address.' };
  if (gmail.includes('+')) {
    return { status: 'invalid', message: 'Enter your primary @gmail.com address without "+" aliases.' };
  }
  if (!mobileKey) return { status: 'invalid', message: 'Enter a valid Bangladeshi mobile number (01XXXXXXXXX).' };
  if (!NAME_RE.test(businessName)) return { status: 'invalid', message: 'Enter a valid business name (2–120 characters).' };
  if (!CATEGORY_SET.has(businessCategory)) return { status: 'invalid', message: 'Select a valid business category.' };

  const canonicalLocal = gmail.slice(0, gmail.indexOf('@')).replaceAll('.', '');
  const useLifecycleFilter = await hasShopLifecycleTable(controlDb);
  const activeLifecycleGuard = useLifecycleFilter
    ? `AND (
        status = 'PENDING'
        OR shop_id IS NULL
        OR NOT EXISTS(
          SELECT 1 FROM saas_shop_lifecycle lc
          WHERE lc.shop_id = platform_signup_requests.shop_id
            AND lc.state IN ('SOFT_DELETED', 'PURGED')
        )
      )`
    : '';

  const existing = await controlDb
    .prepare(`
      SELECT signup_id, status FROM platform_signup_requests
      WHERE (
        gmail = ?
        OR replace(substr(gmail, 1, instr(gmail, '@') - 1), '.', '') = ?
        OR mobile_key = ?
      ) AND status IN ('PENDING', 'APPROVED')
      ${activeLifecycleGuard}
      LIMIT 1
    `)
    .bind(gmail, canonicalLocal, mobileKey)
    .first<ExistingSignupRow>();
  if (existing) {
    return {
      status: 'conflict',
      message:
        existing.status === 'PENDING'
          ? 'An application with this Gmail or mobile is already awaiting administrator approval.'
          : 'This Gmail or mobile is already registered for an approved business.',
    };
  }

  const signupId = crypto.randomUUID();
  const inserted = await controlDb
    .prepare(`
      INSERT INTO platform_signup_requests(
        signup_id, gmail, mobile_key, business_name, business_category, status, created_at_ms
      )
      SELECT ?, ?, ?, ?, ?, 'PENDING', ?
      WHERE NOT EXISTS(
        SELECT 1 FROM platform_signup_requests
        WHERE (
          gmail = ?
          OR replace(substr(gmail, 1, instr(gmail, '@') - 1), '.', '') = ?
          OR mobile_key = ?
        ) AND status IN ('PENDING', 'APPROVED')
        ${activeLifecycleGuard}
      )
      RETURNING signup_id
    `)
    .bind(signupId, gmail, mobileKey, businessName, businessCategory, nowMs, gmail, canonicalLocal, mobileKey)
    .first<SignupIdRow>();

  if (!inserted?.signup_id) {
    return { status: 'conflict', message: 'A signup with this Gmail or mobile already exists.' };
  }

  await persistSignupFunnelMetadata(controlDb, {
    signupId: inserted.signup_id,
    trialDays: parsed.trialDays,
    source: parsed.source,
    nowMs,
  });

  return {
    status: 'created',
    signupId: inserted.signup_id,
    gmail,
    mobileKey,
    businessName,
    businessCategory,
    ...(parsed.trialDays !== null ? { trialDays: parsed.trialDays } : {}),
    ...(parsed.source ? { source: parsed.source } : {}),
    message: 'Application submitted. Check your Gmail for administrator approval.',
  };
}

/** Super Admin only: list signup applications from Control D1. */
export async function listBusinessSignups(
  controlDb: D1DatabaseLike | null | undefined,
  sessionToken: unknown,
  { statusFilter = 'ALL', limit = 50 }: ListSignupsOptions = {},
): Promise<ListSignupsResult> {
  if (typeof controlDb?.prepare !== 'function') return { status: 'unavailable' };
  const sessionHash = await hashOpaqueSessionToken(sessionToken);
  if (!sessionHash) return { status: 'denied' };
  const admin = await controlDb
    .prepare(`SELECT f.subject ${CURRENT_PLATFORM_ADMIN_FROM}`)
    .bind(sessionHash)
    .first<AdminSubjectRow>();
  if (!admin) return { status: 'denied' };

  const safeLimit = Number.isSafeInteger(limit) && limit >= 1 && limit <= 200 ? limit : 50;
  const filter = ['PENDING', 'APPROVED', 'REJECTED'].includes(statusFilter) ? statusFilter : 'ALL';
  const includeFunnel = await hasFunnelMetadataTable(controlDb);

  const query = includeFunnel
    ? filter === 'ALL'
      ? controlDb
          .prepare(`
            SELECT r.signup_id AS signupId, r.gmail, r.mobile_key AS mobile, r.business_name AS businessName,
                   r.business_category AS businessCategory, r.status, r.shop_id AS shopId,
                   r.rejection_reason AS rejectionReason, r.created_at_ms AS createdAtMs,
                   r.reviewed_at_ms AS reviewedAtMs,
                   m.trial_days AS trialDays, COALESCE(m.source, '') AS source
            FROM platform_signup_requests r
            LEFT JOIN platform_signup_funnel_metadata m ON m.signup_id = r.signup_id
            ORDER BY r.created_at_ms DESC LIMIT ?
          `)
          .bind(safeLimit)
      : controlDb
          .prepare(`
            SELECT r.signup_id AS signupId, r.gmail, r.mobile_key AS mobile, r.business_name AS businessName,
                   r.business_category AS businessCategory, r.status, r.shop_id AS shopId,
                   r.rejection_reason AS rejectionReason, r.created_at_ms AS createdAtMs,
                   r.reviewed_at_ms AS reviewedAtMs,
                   m.trial_days AS trialDays, COALESCE(m.source, '') AS source
            FROM platform_signup_requests r
            LEFT JOIN platform_signup_funnel_metadata m ON m.signup_id = r.signup_id
            WHERE r.status = ?
            ORDER BY r.created_at_ms DESC LIMIT ?
          `)
          .bind(filter, safeLimit)
    : filter === 'ALL'
      ? controlDb
          .prepare(`
            SELECT signup_id AS signupId, gmail, mobile_key AS mobile, business_name AS businessName,
                   business_category AS businessCategory, status, shop_id AS shopId,
                   rejection_reason AS rejectionReason, created_at_ms AS createdAtMs,
                   reviewed_at_ms AS reviewedAtMs
            FROM platform_signup_requests
            ORDER BY created_at_ms DESC LIMIT ?
          `)
          .bind(safeLimit)
      : controlDb
          .prepare(`
            SELECT signup_id AS signupId, gmail, mobile_key AS mobile, business_name AS businessName,
                   business_category AS businessCategory, status, shop_id AS shopId,
                   rejection_reason AS rejectionReason, created_at_ms AS createdAtMs,
                   reviewed_at_ms AS reviewedAtMs
            FROM platform_signup_requests
            WHERE status = ?
            ORDER BY created_at_ms DESC LIMIT ?
          `)
          .bind(filter, safeLimit);

  const res = await query.all();
  return {
    status: 'ok',
    signups: (res?.results || []).map((row) => ({
      ...row,
      trialDays: includeFunnel && row.trialDays != null ? Number(row.trialDays) : null,
      source: includeFunnel && typeof row.source === 'string' ? row.source : '',
    })),
  };
}

/**
 * Super Admin only: approves a PENDING signup, reserves a Shop ID, creates
 * Owner identity records (Gmail + BD mobile), creates a `platform_shop_provisioning`
 * record (`allocated` for pre-warmed pool or `reserved` for dynamic mode),
 * automatically bootstraps the claimed pool D1 and promotes `stage='ready'` when
 * `SHOP_BOOTSTRAP_MIGRATION_SQL` is present, and dispatches the approval email.
 */
export async function approveBusinessSignup(
  env: OwnerWorkerEnv | Record<string, unknown> | null | undefined,
  sessionToken: unknown,
  {
    signupId,
    operationId = crypto.randomUUID(),
    nowMs = Date.now(),
    fetchImpl = globalThis.fetch,
  }: ApproveSignupOptions = {},
): Promise<SignupAdminActionResult> {
  const controlDb = (env as OwnerWorkerEnv | null | undefined)?.CONTROL_DB;
  if (typeof controlDb?.prepare !== 'function' || typeof controlDb?.batch !== 'function') {
    return { status: 'unavailable' };
  }
  if (
    typeof signupId !== 'string' ||
    !UUID_RE.test(signupId) ||
    typeof operationId !== 'string' ||
    !UUID_RE.test(operationId) ||
    !Number.isSafeInteger(nowMs) ||
    nowMs <= 0
  ) {
    return { status: 'invalid', message: 'Valid signupId and operationId are required.' };
  }
  const sessionHash = await hashOpaqueSessionToken(sessionToken);
  if (!sessionHash) return { status: 'denied' };

  const admin = await controlDb
    .prepare(`SELECT f.subject ${CURRENT_PLATFORM_ADMIN_FROM}`)
    .bind(sessionHash)
    .first<AdminSubjectRow>();
  if (!admin?.subject) return { status: 'denied' };

  const signup = await controlDb
    .prepare(`
      SELECT signup_id, gmail, mobile_key, business_name, business_category, status, shop_id
      FROM platform_signup_requests WHERE signup_id = ? LIMIT 1
    `)
    .bind(signupId)
    .first<SignupDetailRow>();
  if (!signup) return { status: 'not-found' };
  if (signup.status !== 'PENDING') {
    return { status: 'conflict', message: `Signup is already ${signup.status.toLowerCase()}.` };
  }

  const mode = resolveProvisioningMode(env);
  let poolSlot: PoolSlotEntry | null = null;
  if (mode === 'pool') {
    const freeSlots = await listAvailablePoolSlots(env, controlDb);
    poolSlot = freeSlots[0] || null;
  }

  const shopId = crypto.randomUUID();
  const databaseMarker = crypto.randomUUID();
  const identityId = crypto.randomUUID();

  let saasCoreReady = false;
  let trialDays = 14;
  try {
    const saasTables = await controlDb
      .prepare(`
        SELECT COUNT(*) AS n FROM sqlite_master
        WHERE type = 'table'
          AND name IN ('saas_plans', 'saas_owner_accounts', 'saas_subscriptions', 'saas_shop_billing_state')
      `)
      .first<{ readonly n?: number }>();
    saasCoreReady = Number(saasTables?.n ?? 0) === 4;
    if (saasCoreReady) {
      const settingRow = await controlDb
        .prepare("SELECT value_json FROM saas_platform_settings WHERE key = 'default_trial_days' LIMIT 1")
        .first<{ readonly value_json?: string }>()
        .catch(() => null);
      if (typeof settingRow?.value_json === 'string') {
        const parsedSetting = Number(JSON.parse(settingRow.value_json));
        if (Number.isInteger(parsedSetting) && parsedSetting >= 1 && parsedSetting <= 90) {
          trialDays = parsedSetting;
        }
      }
      if (await hasFunnelMetadataTable(controlDb)) {
        const funnelRow = await controlDb
          .prepare('SELECT trial_days FROM platform_signup_funnel_metadata WHERE signup_id = ? LIMIT 1')
          .bind(signupId)
          .first<{ readonly trial_days?: number | null }>()
          .catch(() => null);
        const funnelDays = funnelRow?.trial_days != null ? Number(funnelRow.trial_days) : null;
        if (funnelDays !== null && Number.isInteger(funnelDays) && funnelDays >= 1 && funnelDays <= 90) {
          trialDays = funnelDays;
        }
      }
    }
  } catch {
    saasCoreReady = false;
  }

  const provisioningStmt = poolSlot
    ? controlDb
        .prepare(`
          INSERT INTO platform_shop_provisioning(
            shop_id, owner_email, database_marker, stage, database_id, binding_key, allocation_evidence
          )
          SELECT ?, ?, ?, 'allocated', ?, ?, 'prewarmed-pool-claim'
          WHERE EXISTS(SELECT 1 FROM platform_signup_requests WHERE signup_id = ? AND status = 'APPROVED' AND shop_id = ?)
          RETURNING shop_id
        `)
        .bind(shopId, signup.gmail, databaseMarker, poolSlot.databaseId, poolSlot.binding, signupId, shopId)
    : controlDb
        .prepare(`
          INSERT INTO platform_shop_provisioning(
            shop_id, owner_email, database_marker, stage
          )
          SELECT ?, ?, ?, 'reserved'
          WHERE EXISTS(SELECT 1 FROM platform_signup_requests WHERE signup_id = ? AND status = 'APPROVED' AND shop_id = ?)
          RETURNING shop_id
        `)
        .bind(shopId, signup.gmail, databaseMarker, signupId, shopId);

  const approvalStmts = [
    controlDb
      .prepare(`
        INSERT INTO platform_shop_reservations(shop_id, operation_id, display_name, created_by_subject, created_at_ms)
        SELECT ?, ?, ?, f.subject, ? ${CURRENT_PLATFORM_ADMIN_FROM}
          AND EXISTS(SELECT 1 FROM platform_signup_requests WHERE signup_id = ? AND status = 'PENDING')
        RETURNING shop_id
      `)
      .bind(shopId, operationId, signup.business_name, nowMs, sessionHash, signupId),
    controlDb
      .prepare(`
        UPDATE platform_signup_requests
        SET status = 'APPROVED', shop_id = ?, reviewed_by_subject = ?, reviewed_at_ms = ?
        WHERE signup_id = ? AND status = 'PENDING'
          AND EXISTS(SELECT 1 FROM platform_shop_reservations WHERE shop_id = ?)
        RETURNING signup_id
      `)
      .bind(shopId, admin.subject, nowMs, signupId, shopId),
    controlDb
      .prepare(`
        INSERT INTO platform_owner_identities(
          identity_id, shop_id, identity_type, identity_key, mobile_key, status, security_epoch, created_at_ms
        )
        SELECT ?, ?, 'google_gmail', ?, ?, 'Active', 1, ?
        WHERE EXISTS(SELECT 1 FROM platform_signup_requests WHERE signup_id = ? AND status = 'APPROVED' AND shop_id = ?)
        RETURNING identity_id
      `)
      .bind(identityId, shopId, signup.gmail, signup.mobile_key, nowMs, signupId, shopId),
    provisioningStmt,
  ];

  if (saasCoreReady) {
    const newOwnerAccountId = crypto.randomUUID();
    const trialEndsAtMs = nowMs + trialDays * 24 * 60 * 60 * 1000;
    approvalStmts.push(
      controlDb
        .prepare(`
          INSERT OR IGNORE INTO saas_owner_accounts(
            owner_account_id, primary_email, google_subject, display_name, created_at_ms, updated_at_ms
          )
          SELECT ?, ?, NULL, ?, ?, ?
          WHERE EXISTS(SELECT 1 FROM platform_signup_requests WHERE signup_id = ? AND status = 'APPROVED' AND shop_id = ?)
        `)
        .bind(newOwnerAccountId, signup.gmail, signup.business_name, nowMs, nowMs, signupId, shopId),
      controlDb
        .prepare(`
          INSERT OR IGNORE INTO saas_subscriptions(
            owner_account_id, plan_code, status, starts_at_ms, ends_at_ms, grace_ends_at_ms, expiry_note, updated_at_ms
          )
          SELECT oa.owner_account_id, 'PRO', 'TRIAL', ?, ?, NULL, '', ?
          FROM saas_owner_accounts oa
          WHERE oa.primary_email = ?
            AND EXISTS(SELECT 1 FROM platform_signup_requests WHERE signup_id = ? AND status = 'APPROVED' AND shop_id = ?)
        `)
        .bind(nowMs, trialEndsAtMs, nowMs, signup.gmail, signupId, shopId),
      controlDb
        .prepare(`
          INSERT OR IGNORE INTO saas_shop_billing_state(
            shop_id, owner_account_id, billing_state, legacy_full_access, frozen_reason, updated_at_ms
          )
          SELECT ?, oa.owner_account_id, 'ACTIVE', 0, '', ?
          FROM saas_owner_accounts oa
          WHERE oa.primary_email = ?
            AND EXISTS(SELECT 1 FROM platform_signup_requests WHERE signup_id = ? AND status = 'APPROVED' AND shop_id = ?)
        `)
        .bind(shopId, nowMs, signup.gmail, signupId, shopId),
    );
  }

  const results = await controlDb.batch<D1QueryResultLike>(approvalStmts);

  if (results[0]?.results?.length !== 1 || results[1]?.results?.length !== 1) {
    return { status: 'conflict', message: 'Signup could not be approved (already reviewed or session expired).' };
  }

  let provisioningStage = poolSlot ? 'allocated' : 'reserved';
  let bootstrap: Record<string, unknown> | null = null;

  if (poolSlot && hasBootstrapSql(env)) {
    const shopDb = resolveShopDbBinding(env, { binding: poolSlot.binding });
    if (shopDb) {
      try {
        const bootRes = await bootstrapPoolShopDatabase({
          shopDb,
          shopId,
          databaseId: poolSlot.databaseId,
          databaseMarker,
          identitySql: env.SHOP_BOOTSTRAP_MIGRATION_SQL.identitySql,
          schemaSql: env.SHOP_BOOTSTRAP_MIGRATION_SQL.schemaSql,
          upgradeSql: env.SHOP_BOOTSTRAP_MIGRATION_SQL.upgradeSql || [],
          businessName: signup.business_name,
          businessCategory: signup.business_category,
        });
        bootstrap = { ...bootRes };
        const readyRow = await controlDb
          .prepare(`
            UPDATE platform_shop_provisioning
            SET stage = 'ready', failed_stage = NULL
            WHERE shop_id = ? AND stage = 'allocated'
            RETURNING shop_id
          `)
          .bind(shopId)
          .first<ShopIdRow>();
        if (readyRow?.shop_id === shopId) {
          provisioningStage = 'ready';
        }
      } catch (err: unknown) {
        await controlDb
          .prepare(`
            UPDATE platform_shop_provisioning
            SET failed_stage = 'schema-migrations'
            WHERE shop_id = ? AND stage = 'allocated'
          `)
          .bind(shopId)
          .run()
          .catch(() => {});
        const msg = err instanceof Error ? err.message : '';
        bootstrap = {
          status: 'failed',
          error: msg || 'SHOP_BOOTSTRAP_FAILED',
        };
      }
    }
  }

  let emailResult: Record<string, unknown> = { sent: false, skipped: true, provider: 'disabled' };
  const loginOrigin = String((env as OwnerWorkerEnv | null | undefined)?.OWNER_AUTH_ORIGIN || '');
  if (loginOrigin) {
    try {
      const template = buildShopApprovedEmail({
        businessName: signup.business_name,
        shopId,
        category: signup.business_category,
        loginOrigin,
      });
      emailResult = (await sendPlatformEmail(
        env as OwnerWorkerEnv,
        { to: signup.gmail, ...template },
        { fetchImpl },
      )) as unknown as Record<string, unknown>;
    } catch {
      emailResult = { sent: false, error: 'EMAIL_DISPATCH_ERROR' };
    }
  }

  return {
    status: 'approved',
    signupId,
    shopId,
    gmail: signup.gmail,
    mobileKey: signup.mobile_key,
    businessName: signup.business_name,
    businessCategory: signup.business_category,
    provisioningMode: mode,
    provisioningStage,
    poolBinding: poolSlot?.binding || null,
    ...(bootstrap ? { bootstrap } : {}),
    email: emailResult,
  };
}

/**
 * Super Admin only: idempotently initializes or upgrades an already-approved
 * pool shop's D1 database (`shop_identity`, `shop_owner_write_grant`, full ERP
 * schema + additive upgrades) and promotes `stage = 'allocated'` -> `'ready'` if needed.
 */
export async function bootstrapApprovedPoolShop(
  env: OwnerWorkerEnv | Record<string, unknown> | null | undefined,
  sessionToken: unknown,
  { shopId }: { readonly shopId?: unknown } = {},
): Promise<SignupAdminActionResult> {
  const controlDb = (env as OwnerWorkerEnv | null | undefined)?.CONTROL_DB;
  if (typeof controlDb?.prepare !== 'function') return { status: 'unavailable' };
  if (typeof shopId !== 'string' || !UUID_RE.test(shopId)) {
    return { status: 'invalid', message: 'Valid shopId is required.' };
  }
  const sessionHash = await hashOpaqueSessionToken(sessionToken);
  if (!sessionHash) return { status: 'denied' };

  const admin = await controlDb
    .prepare(`SELECT f.subject ${CURRENT_PLATFORM_ADMIN_FROM}`)
    .bind(sessionHash)
    .first<AdminSubjectRow>();
  if (!admin?.subject) return { status: 'denied' };

  if (!hasBootstrapSql(env)) {
    return { status: 'unavailable', message: 'Shop bootstrap SQL bundle is unavailable in this deployment.' };
  }

  const prov = await controlDb
    .prepare(`
      SELECT shop_id, owner_email, database_id, database_marker, binding_key, stage
      FROM platform_shop_provisioning
      WHERE shop_id = ?
      LIMIT 1
    `)
    .bind(shopId)
    .first<ProvisioningRow>();
  if (!prov) return { status: 'not-found', message: 'Provisioned shop not found.' };
  if (!prov.database_id || !prov.database_marker || !prov.binding_key) {
    return { status: 'conflict', message: 'Shop does not have an assigned pre-warmed D1 pool slot.' };
  }

  const shopDb = resolveShopDbBinding(env, { binding: prov.binding_key });
  if (!shopDb) {
    return { status: 'unavailable', message: `D1 binding ${prov.binding_key} is not attached to this Worker.` };
  }

  let bootstrap: Record<string, unknown>;
  try {
    const res = await bootstrapPoolShopDatabase({
      shopDb,
      shopId: prov.shop_id,
      databaseId: prov.database_id,
      databaseMarker: prov.database_marker,
      identitySql: env.SHOP_BOOTSTRAP_MIGRATION_SQL.identitySql,
      schemaSql: env.SHOP_BOOTSTRAP_MIGRATION_SQL.schemaSql,
      upgradeSql: env.SHOP_BOOTSTRAP_MIGRATION_SQL.upgradeSql || [],
    });
    bootstrap = { ...res };
  } catch (err: unknown) {
    if (err instanceof Error && err.message === 'SHOP_IDENTITY_CONFLICT') {
      return { status: 'conflict', message: 'Target pool database already contains a different shop identity.' };
    }
    return { status: 'unavailable', message: 'Could not bootstrap target shop database.' };
  }

  let finalStage = prov.stage;
  if (prov.stage === 'allocated') {
    const promoted = await controlDb
      .prepare(`
        UPDATE platform_shop_provisioning
        SET stage = 'ready', failed_stage = NULL
        WHERE shop_id = ? AND stage = 'allocated'
        RETURNING shop_id
      `)
      .bind(shopId)
      .first<ShopIdRow>();
    if (promoted?.shop_id === shopId) {
      finalStage = 'ready';
    }
  }

  return {
    status: 'ready',
    shopId: prov.shop_id,
    ownerEmail: prov.owner_email,
    poolBinding: prov.binding_key,
    provisioningStage: finalStage,
    bootstrap,
  };
}

/** Super Admin only: rejects a PENDING signup with an optional reason (SQL-fenced against session revocation). */
export async function rejectBusinessSignup(
  controlDb: D1DatabaseLike | null | undefined,
  sessionToken: unknown,
  { signupId, reason = '', nowMs = Date.now() }: { readonly signupId?: unknown; readonly reason?: unknown; readonly nowMs?: number } = {},
): Promise<SignupAdminActionResult> {
  if (typeof controlDb?.prepare !== 'function') return { status: 'unavailable' };
  if (
    typeof signupId !== 'string' ||
    !UUID_RE.test(signupId) ||
    typeof reason !== 'string' ||
    !REASON_RE.test(reason) ||
    !Number.isSafeInteger(nowMs) ||
    nowMs <= 0
  ) {
    return { status: 'invalid', message: 'Valid signupId and rejection reason are required.' };
  }
  const sessionHash = await hashOpaqueSessionToken(sessionToken);
  if (!sessionHash) return { status: 'denied' };

  const admin = await controlDb
    .prepare(`SELECT f.subject ${CURRENT_PLATFORM_ADMIN_FROM}`)
    .bind(sessionHash)
    .first<AdminSubjectRow>();
  if (!admin?.subject) return { status: 'denied' };

  const updated = await controlDb
    .prepare(`
      UPDATE platform_signup_requests
      SET status = 'REJECTED', rejection_reason = ?, reviewed_by_subject = ?, reviewed_at_ms = ?
      WHERE signup_id = ? AND status = 'PENDING'
        AND EXISTS(SELECT 1 ${CURRENT_PLATFORM_ADMIN_FROM})
      RETURNING signup_id
    `)
    .bind(reason.trim(), admin.subject, nowMs, signupId, sessionHash)
    .first<SignupIdRow>();

  if (!updated?.signup_id) {
    return { status: 'not-found', message: 'Pending signup not found or already reviewed.' };
  }
  return { status: 'rejected', signupId };
}
