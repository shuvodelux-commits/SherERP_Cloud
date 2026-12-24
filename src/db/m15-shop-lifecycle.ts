/**
 * M15-W1: Two-Stage Safe Shop Delete, Restore & Pool D1 Wipe/Recycle Engine (Issue #1195).
 *
 * Security & architecture invariants:
 * - Strict erasable TypeScript; every D1 handle in this module is literally named `db`
 *   and every terminal call is directly awaited (M03 Run 2 gate compliant).
 * - Stage 1 (`softDeleteSaasShop`):
 *   - Revokes Owner sessions, trusted devices, quick PINs, active identities, support sessions,
 *     and write-grant claims; sets `platform_shop_owner_access.enabled = 0`; fences Shop D1
 *     write grant and revokes Shop D1 staff sessions if reachable.
 *   - Preserves sibling shops & multi-shop owner subscriptions (only cancels `saas_subscriptions`
 *     when 0 non-deleted shops remain for the owner account).
 *   - Returns `409 BILLING_WARNING_ACK_REQUIRED` if active paid subscription or pending payment
 *     exists and `acknowledgeBillingWarning !== true`.
 * - Stage 2 (`purgeAndReleaseSaasShop`):
 *   - Hard-blocks `PLATFORM_PILOT_DB` (`403 PILOT_SHOP_PURGE_FORBIDDEN`) before TOTP consumption.
 *   - Requires `SOFT_DELETED` state, exact `confirmShopName`, and live 6-digit Super Admin TOTP
 *     cross-surface replay-fenced via `deriveAdminTotpStepAuditUuid` (`action = 'SHOP_PURGE_AND_RELEASE'`,
 *     `target_id = shopId`, checked on EVERY batch statement so denied replays cause zero phantom writes).
 *   - Releases `platform_shop_bindings` & `platform_shop_provisioning` via `released_at_ms` while
 *     keeping `platform_shop_reservations`, invoices, payments, refunds, and `saas_audit_log` immutable.
 *   - Wipes all triggers and tables from the recycled `SHOP_POOL_01..09` D1 database so
 *     `bootstrapPoolShopDatabase()` can re-bootstrap it cleanly for a new tenant.
 */
import type {
  D1DatabaseLike,
  D1PreparedStatementLike,
  D1QueryResultLike,
  OwnerWorkerEnv,
} from '../types/worker-env.js';
import { matchingStep } from '../auth/platform-superadmin-session.ts';
import { readBrowserAdminFactorRecord } from '../auth/browser-first-admin-setup.ts';
import {
  decryptStaffTotpSecret,
  parseStaffKekConfig,
  type TeamTotpEnvView,
} from '../auth/platform-staff-auth.ts';
import { fenceOwnerWriteGrant } from './shop-owner-write-grant.ts';
import { requirePlatformSaasAdmin } from './m14-saas-commerce.ts';
import { deriveAdminTotpStepAuditUuid } from './m14-saas-support.ts';
import {
  HEX_TOTP_SECRET_RE,
  TOTP_CODE_RE,
  cleanText,
  isUniqueConstraintError,
  isUuid,
  parseTimestampMs,
} from './m14-saas-validation.ts';

const STEP_MS = 30_000;
const POOL_BINDING_RE = /^SHOP_POOL_0[1-9]$/;
const SAFE_SQLITE_IDENT_RE = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
const CROSS_SURFACE_TOTP_ACTIONS_SQL =
  "'SUPPORT_CONFIG_EDIT', 'TEAM_STAFF_INVITE', 'TEAM_ROLE_UPDATE', 'TEAM_STATUS_UPDATE', 'TEAM_TOTP_RESET', 'TEAM_STAFF_ENROLL', 'SHOP_PURGE_AND_RELEASE'";

export type ShopLifecycleState = 'ACTIVE' | 'SOFT_DELETED' | 'PURGED';

export interface ShopDeleteWarnings {
  readonly hasActivePaidSubscription: boolean;
  readonly hasPendingPayments: boolean;
  readonly pendingPaymentCount: number;
  readonly unpaidInvoiceCount: number;
  readonly isMultiShopOwner: boolean;
  readonly remainingActiveSiblingShops: number;
}

export interface ShopLifecycleMetadata {
  readonly state: ShopLifecycleState;
  readonly deletedAtMs: number | null;
  readonly deletedBy: string | null;
  readonly deleteReason: string;
  readonly restoredAtMs: number | null;
  readonly purgedAtMs: number | null;
  readonly purgedBy: string | null;
  readonly purgeReason: string;
  readonly releasedBindingKey: string | null;
  readonly isPilotShop: boolean;
  readonly canSoftDelete: boolean;
  readonly canRestore: boolean;
  readonly canPurge: boolean;
}

interface ShopTargetRow {
  readonly shop_id: string;
  readonly display_name: string;
  readonly owner_account_id: string | null;
  readonly billing_state: string | null;
  readonly binding_key: string | null;
  readonly prov_database_id: string | null;
  readonly bound_database_id: string | null;
  readonly bound_database_marker: string | null;
  readonly lifecycle_state: string | null;
  readonly deleted_at_ms: number | null;
  readonly deleted_by_subject: string | null;
  readonly delete_reason: string | null;
  readonly restored_at_ms: number | null;
  readonly purged_at_ms: number | null;
  readonly purged_by_subject: string | null;
  readonly purge_reason: string | null;
  readonly released_binding_key: string | null;
}

interface GrantClaimRow {
  readonly token_hash: string;
  readonly generation: number | string;
}

interface StaffCryptoRow {
  readonly staff_id: string;
  readonly totp_ciphertext: string | null;
  readonly totp_iv: string | null;
  readonly totp_kek_version: number | null;
  readonly factor_version: number;
}

interface SqliteMasterObjectRow {
  readonly name: string;
}

interface CountRow {
  readonly n?: number | string;
}

export function isPilotShopTarget({
  shopId,
  databaseId,
  bindingKey,
  pilotShopId,
  pilotD1Id,
}: {
  readonly shopId: string;
  readonly databaseId?: string | null;
  readonly bindingKey?: string | null;
  readonly pilotShopId?: unknown;
  readonly pilotD1Id?: unknown;
}): boolean {
  const cleanBinding = typeof bindingKey === 'string' ? bindingKey.trim() : '';
  if (cleanBinding === 'PLATFORM_PILOT_DB') return true;
  const cleanPilotShopId = typeof pilotShopId === 'string' ? pilotShopId.trim().toLowerCase() : '';
  if (cleanPilotShopId && shopId.toLowerCase() === cleanPilotShopId) return true;
  const cleanPilotD1Id = typeof pilotD1Id === 'string' ? pilotD1Id.trim().toLowerCase() : '';
  const cleanDbId = typeof databaseId === 'string' ? databaseId.trim().toLowerCase() : '';
  if (cleanPilotD1Id && cleanDbId && cleanDbId === cleanPilotD1Id) return true;
  return false;
}

function resolvePoolShopDbFromEnv(
  env: Partial<OwnerWorkerEnv> | Record<string, unknown> | null | undefined,
  bindingKey: string | null | undefined,
): D1DatabaseLike | null {
  if (!env || typeof bindingKey !== 'string') return null;
  const key = bindingKey.trim();
  if (!POOL_BINDING_RE.test(key) || !Object.hasOwn(env, key)) return null;
  const candidate = (env as Record<string, unknown>)[key] as Partial<D1DatabaseLike> | undefined;
  return typeof candidate?.prepare === 'function' ? (candidate as D1DatabaseLike) : null;
}

function resolveReachableShopDbForSoftDelete(
  env: Partial<OwnerWorkerEnv> | Record<string, unknown> | null | undefined,
  row: { readonly shop_id: string; readonly binding_key: string | null; readonly bound_database_id: string | null },
): D1DatabaseLike | null {
  const poolDb = resolvePoolShopDbFromEnv(env, row.binding_key);
  if (poolDb) return poolDb;
  if (!env) return null;
  const pilotDb = (env as Partial<OwnerWorkerEnv>).PLATFORM_PILOT_DB;
  if (
    typeof pilotDb?.prepare === 'function' &&
    isPilotShopTarget({
      shopId: row.shop_id,
      databaseId: row.bound_database_id,
      bindingKey: row.binding_key,
      pilotShopId: (env as Partial<OwnerWorkerEnv>).PLATFORM_PILOT_SHOP_ID,
      pilotD1Id: (env as Partial<OwnerWorkerEnv>).PLATFORM_PILOT_D1_ID,
    })
  ) {
    return pilotDb;
  }
  return null;
}

async function revokeShopD1StaffSessionsIfPresent(db: D1DatabaseLike, nowMs: number): Promise<void> {
  try {
    const tbl = await db
      .prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = 'owner_staff_sessions' LIMIT 1")
      .first();
    if (!tbl) return;
    await db
      .prepare("UPDATE owner_staff_sessions SET status = 'Revoked', revoked_at = ? WHERE status = 'Active'")
      .bind(new Date(nowMs).toISOString())
      .run();
  } catch {
    // Non-fatal: Shop D1 may not be initialized or may use a different staff session schema.
  }
}

async function verifyPoolShopIdentityMatchesOrEmpty(
  db: D1DatabaseLike,
  expected: {
    readonly shopId: string;
    readonly databaseId: string | null;
    readonly databaseMarker: string | null;
  },
): Promise<boolean> {
  if (typeof db?.prepare !== 'function') return false;
  const hasIdentityTable = await db
    .prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = 'shop_identity' LIMIT 1")
    .first();
  if (!hasIdentityTable) return true;
  const row = await db
    .prepare('SELECT shop_id, database_id, database_marker FROM shop_identity WHERE singleton = 1 LIMIT 1')
    .first<{
      readonly shop_id?: string;
      readonly database_id?: string;
      readonly database_marker?: string;
    }>();
  if (!row) return true;
  if (row.shop_id !== expected.shopId) return false;
  if (expected.databaseId && row.database_id !== expected.databaseId) return false;
  if (expected.databaseMarker && row.database_marker !== expected.databaseMarker) return false;
  return true;
}

/**
 * Drops all user triggers, views, and tables from a recycled `SHOP_POOL_01..09` D1 database
 * in a SINGLE atomic `db.batch()` transaction with `PRAGMA defer_foreign_keys = ON`.
 * Keeps total D1 calls to 3 (far below Cloudflare Workers Free's 50-subrequest limit) and
 * works on real Cloudflare D1 where `PRAGMA foreign_keys = OFF` is ignored.
 */
async function wipePoolShopDatabase(db: D1DatabaseLike): Promise<number> {
  if (typeof db?.prepare !== 'function' || typeof db?.batch !== 'function') return 0;

  const objectsRes = await db
    .prepare(
      "SELECT type, name FROM sqlite_master WHERE type IN ('trigger', 'view', 'table') AND name NOT LIKE 'sqlite_%' AND name <> '_cf_KV'",
    )
    .all<{ readonly type: string; readonly name: string }>();

  const triggers: string[] = [];
  const views: string[] = [];
  const tables: string[] = [];
  for (const row of objectsRes?.results || []) {
    if (!SAFE_SQLITE_IDENT_RE.test(row.name)) continue;
    if (row.type === 'trigger') triggers.push(row.name);
    else if (row.type === 'view') views.push(row.name);
    else if (row.type === 'table') tables.push(row.name);
  }

  if (triggers.length === 0 && views.length === 0 && tables.length === 0) return 0;

  const dropStmts: D1PreparedStatementLike[] = [
    db.prepare('PRAGMA defer_foreign_keys = ON'),
    ...triggers.map((name) => db.prepare(`DROP TRIGGER IF EXISTS "${name}"`)),
    ...views.map((name) => db.prepare(`DROP VIEW IF EXISTS "${name}"`)),
    ...tables.map((name) => db.prepare(`DROP TABLE IF EXISTS "${name}"`)),
  ];
  await db.batch<D1QueryResultLike>(dropStmts);

  const leftover = await db
    .prepare(
      "SELECT name FROM sqlite_master WHERE type IN ('table', 'trigger', 'view') AND name NOT LIKE 'sqlite_%' AND name <> '_cf_KV'",
    )
    .all<SqliteMasterObjectRow>();
  const leftoverRows = leftover?.results || [];
  if (leftoverRows.length > 0) {
    throw new Error(`POOL_D1_WIPE_INCOMPLETE:${leftoverRows.map((r) => r.name).join(',')}`);
  }
  return tables.length;
}

export async function hasLifecycleTable(db: D1DatabaseLike): Promise<boolean> {
  try {
    const row = await db
      .prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = 'saas_shop_lifecycle' LIMIT 1")
      .first();
    return Boolean(row);
  } catch {
    return false;
  }
}

export async function computeShopDeleteWarnings(
  db: D1DatabaseLike,
  shopId: string,
  ownerAccountId: string | null,
): Promise<ShopDeleteWarnings> {
  if (!ownerAccountId) {
    return {
      hasActivePaidSubscription: false,
      hasPendingPayments: false,
      pendingPaymentCount: 0,
      unpaidInvoiceCount: 0,
      isMultiShopOwner: false,
      remainingActiveSiblingShops: 0,
    };
  }

  const subRow = await db
    .prepare(`
      SELECT s.plan_code, s.status, COALESCE(p.price_minor, 0) AS price_minor
      FROM saas_subscriptions s
      LEFT JOIN saas_plans p ON p.code = s.plan_code
      WHERE s.owner_account_id = ?
      LIMIT 1
    `)
    .bind(ownerAccountId)
    .first<{ readonly plan_code?: string; readonly status?: string; readonly price_minor?: number }>();

  const hasActivePaidSubscription = Boolean(
    subRow &&
      (subRow.status === 'ACTIVE' || subRow.status === 'GRACE') &&
      subRow.plan_code !== 'FREE' &&
      Number(subRow.price_minor ?? 0) > 0,
  );

  const pendingPayRow = await db
    .prepare(`
      SELECT COUNT(*) AS n FROM saas_payments
      WHERE owner_account_id = ?
        AND (shop_id = ? OR shop_id IS NULL)
        AND status = 'VERIFICATION_PENDING'
    `)
    .bind(ownerAccountId, shopId)
    .first<CountRow>();
  const pendingPaymentCount = Number(pendingPayRow?.n ?? 0);

  const unpaidInvRow = await db
    .prepare(`
      SELECT COUNT(*) AS n FROM saas_invoices
      WHERE owner_account_id = ?
        AND (shop_id = ? OR shop_id IS NULL)
        AND status IN ('UNPAID', 'VERIFICATION_PENDING')
    `)
    .bind(ownerAccountId, shopId)
    .first<CountRow>();
  const unpaidInvoiceCount = Number(unpaidInvRow?.n ?? 0);

  const lifecycleExists = await hasLifecycleTable(db);
  const sibRow = lifecycleExists
    ? await db
        .prepare(`
          SELECT COUNT(*) AS n
          FROM saas_shop_billing_state bs
          LEFT JOIN saas_shop_lifecycle lc ON lc.shop_id = bs.shop_id
          WHERE bs.owner_account_id = ?
            AND bs.shop_id <> ?
            AND COALESCE(lc.state, 'ACTIVE') = 'ACTIVE'
        `)
        .bind(ownerAccountId, shopId)
        .first<CountRow>()
    : await db
        .prepare(`
          SELECT COUNT(*) AS n
          FROM saas_shop_billing_state bs
          WHERE bs.owner_account_id = ?
            AND bs.shop_id <> ?
        `)
        .bind(ownerAccountId, shopId)
        .first<CountRow>();
  const remainingActiveSiblingShops = Number(sibRow?.n ?? 0);

  return {
    hasActivePaidSubscription,
    hasPendingPayments: pendingPaymentCount > 0,
    pendingPaymentCount,
    unpaidInvoiceCount,
    isMultiShopOwner: remainingActiveSiblingShops > 0,
    remainingActiveSiblingShops,
  };
}

async function readShopTarget(db: D1DatabaseLike, shopId: string): Promise<ShopTargetRow | null> {
  return await db
    .prepare(`
      SELECT
        r.shop_id,
        r.display_name,
        bs.owner_account_id,
        bs.billing_state,
        prov.binding_key,
        prov.database_id AS prov_database_id,
        b.database_id AS bound_database_id,
        b.database_marker AS bound_database_marker,
        lc.state AS lifecycle_state,
        lc.deleted_at_ms,
        lc.deleted_by_subject,
        lc.delete_reason,
        lc.restored_at_ms,
        lc.purged_at_ms,
        lc.purged_by_subject,
        lc.purge_reason,
        lc.released_binding_key
      FROM platform_shop_reservations r
      LEFT JOIN saas_shop_billing_state bs ON bs.shop_id = r.shop_id
      LEFT JOIN platform_shop_provisioning prov ON prov.shop_id = r.shop_id
      LEFT JOIN platform_shop_bindings b ON b.shop_id = r.shop_id
      LEFT JOIN saas_shop_lifecycle lc ON lc.shop_id = r.shop_id
      WHERE r.shop_id = ?
      LIMIT 1
    `)
    .bind(shopId)
    .first<ShopTargetRow>();
}

async function verifyPurgeSuperAdminTotp(
  db: D1DatabaseLike,
  env: (Partial<OwnerWorkerEnv> & TeamTotpEnvView) | Record<string, unknown> | null | undefined,
  admin: { readonly subject: string; readonly sessionHash: string; readonly isStaff?: boolean },
  totpCode: unknown,
  nowMs: number,
): Promise<
  | { readonly ok: true; readonly matchedStep: number; readonly staffId: string | null }
  | { readonly ok: false; readonly rateLimited?: boolean; readonly code: string; readonly message: string }
> {
  if (typeof totpCode !== 'string' || !TOTP_CODE_RE.test(totpCode.trim())) {
    return {
      ok: false,
      code: 'TOTP_INVALID',
      message: 'A live 6-digit Super Admin TOTP code is required.',
    };
  }
  const code = totpCode.trim();
  const currentStep = Math.floor(nowMs / STEP_MS);

  // Bounded rate limit via saas_support_totp_attempts (max 5 / 60s)
  const attemptCount = await db
    .prepare(`
      SELECT COUNT(*) AS n
      FROM saas_support_totp_attempts
      WHERE admin_session_hash = ? AND attempted_at_ms > ?
    `)
    .bind(admin.sessionHash, nowMs - 60_000)
    .first<CountRow>();
  if (Number(attemptCount?.n ?? 0) >= 5) {
    return {
      ok: false,
      rateLimited: true,
      code: 'TOTP_RATE_LIMITED',
      message: 'Too many TOTP verification attempts. Wait 60 seconds and try again.',
    };
  }
  await db
    .prepare('INSERT INTO saas_support_totp_attempts(attempt_id, admin_session_hash, attempted_at_ms) VALUES (?, ?, ?)')
    .bind(crypto.randomUUID(), admin.sessionHash, nowMs)
    .run();

  let secretHex: string | null = null;
  let staffId: string | null = null;

  if (admin.isStaff) {
    const kek = parseStaffKekConfig(env as TeamTotpEnvView | undefined);
    if (!kek) {
      return { ok: false, code: 'TOTP_INVALID', message: 'Staff TOTP encryption key is not configured.' };
    }
    const staffRow = await db
      .prepare(`
        SELECT st.staff_id, st.totp_ciphertext, st.totp_iv, st.totp_kek_version, st.factor_version
        FROM platform_staff_sessions ps
        JOIN platform_staff st ON st.staff_id = ps.staff_id AND st.status = 'ACTIVE' AND st.factor_version = ps.factor_version
        WHERE ps.token_hash = ? AND ps.revoked_at_ms IS NULL
        LIMIT 1
      `)
      .bind(admin.sessionHash)
      .first<StaffCryptoRow>();
    if (!staffRow?.totp_ciphertext || !staffRow.totp_iv || !staffRow.totp_kek_version) {
      return { ok: false, code: 'TOTP_INVALID', message: 'Caller TOTP factor is unavailable.' };
    }
    staffId = staffRow.staff_id;
    secretHex = await decryptStaffTotpSecret({
      ciphertext: staffRow.totp_ciphertext,
      iv: staffRow.totp_iv,
      staffId: staffRow.staff_id,
      factorVersion: staffRow.factor_version,
      kekVersion: staffRow.totp_kek_version,
      kekHex: kek.kekHex,
      currentKekVersion: kek.kekVersion,
      prevKekHex: kek.prevKekHex,
    });
  } else {
    try {
      const browserFactor = await readBrowserAdminFactorRecord({
        CONTROL_DB: db,
        PLATFORM_FACTOR_ENCRYPTION_KEY:
          typeof env?.PLATFORM_FACTOR_ENCRYPTION_KEY === 'string'
            ? env.PLATFORM_FACTOR_ENCRYPTION_KEY
            : undefined,
      });
      if (browserFactor?.secret && HEX_TOTP_SECRET_RE.test(browserFactor.secret)) {
        secretHex = browserFactor.secret.toLowerCase();
      }
    } catch {
      // Fall back to PLATFORM_TOTP_SECRET env secret.
    }
    if (!secretHex) {
      const rawSecret = typeof env?.PLATFORM_TOTP_SECRET === 'string' ? env.PLATFORM_TOTP_SECRET.trim() : '';
      if (HEX_TOTP_SECRET_RE.test(rawSecret)) {
        secretHex = rawSecret.toLowerCase();
      }
    }
  }

  if (!secretHex) {
    return { ok: false, code: 'TOTP_INVALID', message: 'Super Admin TOTP secret is not configured.' };
  }
  const matchedStep = await matchingStep(secretHex, code, currentStep);
  if (matchedStep === null) {
    return { ok: false, code: 'TOTP_INVALID', message: 'Invalid or expired 6-digit Super Admin TOTP code.' };
  }
  return { ok: true, matchedStep, staffId };
}

/**
 * Stage 1: Safe Soft Delete of a Shop (reversible via `restoreSaasShop`).
 */
export async function softDeleteSaasShop(
  db: D1DatabaseLike | null | undefined,
  sessionToken: unknown,
  {
    shopId,
    reason,
    acknowledgeBillingWarning = false,
    env,
    nowMs = Date.now(),
  }: {
    readonly shopId?: unknown;
    readonly reason?: unknown;
    readonly acknowledgeBillingWarning?: unknown;
    readonly env?: Partial<OwnerWorkerEnv> | Record<string, unknown> | null;
    readonly nowMs?: number;
  } = {},
): Promise<Record<string, unknown>> {
  if (typeof db?.prepare !== 'function' || typeof db?.batch !== 'function') {
    return { status: 'unavailable', code: 'CONTROL_DB_UNAVAILABLE', error: 'Control database unavailable.' };
  }
  const admin = await requirePlatformSaasAdmin(db, sessionToken);
  if (!admin) return { status: 'denied', code: 'UNAUTHENTICATED', error: 'Super Admin session required.' };

  const cleanReason = cleanText(reason, 3, 250);
  if (!isUuid(shopId) || !cleanReason) {
    return {
      status: 'invalid',
      code: 'INVALID_SHOP_DELETE_INPUT',
      error: 'Valid shopId (UUID) and reason (3–250 chars) are required.',
    };
  }
  const ts = parseTimestampMs(nowMs) ?? Date.now();
  const target = await readShopTarget(db, shopId);
  if (!target) {
    return { status: 'not-found', code: 'SHOP_NOT_FOUND', error: 'Shop not found.' };
  }
  const currentState = (target.lifecycle_state || 'ACTIVE') as ShopLifecycleState;
  if (currentState === 'PURGED') {
    return { status: 'conflict', code: 'SHOP_ALREADY_PURGED', error: 'Shop is already permanently purged.' };
  }
  if (currentState === 'SOFT_DELETED') {
    return { status: 'conflict', code: 'SHOP_ALREADY_DELETED', error: 'Shop is already soft-deleted.' };
  }

  const warnings = await computeShopDeleteWarnings(db, shopId, target.owner_account_id);
  const needsBillingAck = warnings.hasActivePaidSubscription || warnings.hasPendingPayments;
  if (needsBillingAck && acknowledgeBillingWarning !== true) {
    return {
      status: 'conflict',
      code: 'BILLING_WARNING_ACK_REQUIRED',
      error: 'Active paid subscription or pending payment detected. Confirm billing warning to proceed.',
      warnings,
    };
  }

  // Fence active Shop D1 write grant & revoke Shop D1 staff sessions if reachable
  const shopDb = resolveReachableShopDbForSoftDelete(env, target);
  if (shopDb && target.bound_database_id && target.bound_database_marker) {
    const claim = await db
      .prepare('SELECT token_hash, generation FROM platform_owner_grant_claim WHERE shop_id = ? LIMIT 1')
      .bind(shopId)
      .first<GrantClaimRow>()
      .catch(() => null);
    if (claim) {
      await fenceOwnerWriteGrant(
        shopDb,
        {
          shopId,
          databaseId: target.bound_database_id,
          databaseMarker: target.bound_database_marker,
        },
        claim.token_hash,
        Number(claim.generation),
      ).catch(() => false);
    }
    await revokeShopD1StaffSessionsIfPresent(shopDb, ts);
  }

  const shouldCancelSubscription = Boolean(
    target.owner_account_id && warnings.remainingActiveSiblingShops === 0,
  );
  const auditId = crypto.randomUUID();
  const h = admin.sessionHash;
  const auditDetails = JSON.stringify({
    businessName: target.display_name,
    reason: cleanReason,
    acknowledgeBillingWarning: acknowledgeBillingWarning === true,
    accountSubscriptionCancelled: shouldCancelSubscription,
    remainingActiveSiblingShops: warnings.remainingActiveSiblingShops,
  });

  const stmts: D1PreparedStatementLike[] = [
    db
      .prepare(`
        INSERT INTO saas_audit_log(
          id, actor_type, actor_id, owner_account_id, shop_id, action, target_type, target_id, details_json, created_at_ms
        )
        SELECT ?, 'ADMIN', f.subject, ?, ?, 'SHOP_SOFT_DELETED', 'SHOP', ?, ?, ? ${admin.fromSql}
          AND NOT EXISTS(
            SELECT 1 FROM saas_shop_lifecycle lc
            WHERE lc.shop_id = ? AND lc.state IN ('SOFT_DELETED', 'PURGED')
          )
        RETURNING id
      `)
      .bind(auditId, target.owner_account_id, shopId, shopId, auditDetails, ts, h, shopId),
    db
      .prepare(`
        INSERT INTO saas_shop_lifecycle(
          shop_id, state, deleted_at_ms, deleted_by_subject, delete_reason,
          restored_at_ms, restored_by_subject, purged_at_ms, purged_by_subject, purge_reason,
          released_binding_key, released_database_id, updated_at_ms
        )
        SELECT ?, 'SOFT_DELETED', ?, ?, ?, NULL, NULL, NULL, NULL, '', NULL, NULL, ?
        WHERE EXISTS(SELECT 1 FROM saas_audit_log WHERE id = ? AND action = 'SHOP_SOFT_DELETED' AND target_id = ?)
        ON CONFLICT(shop_id) DO UPDATE SET
          state = 'SOFT_DELETED',
          deleted_at_ms = excluded.deleted_at_ms,
          deleted_by_subject = excluded.deleted_by_subject,
          delete_reason = excluded.delete_reason,
          updated_at_ms = excluded.updated_at_ms
        WHERE saas_shop_lifecycle.state = 'ACTIVE'
          AND EXISTS(SELECT 1 FROM saas_audit_log WHERE id = ? AND action = 'SHOP_SOFT_DELETED' AND target_id = ?)
      `)
      .bind(shopId, ts, admin.subject, cleanReason, ts, auditId, shopId, auditId, shopId),
    db
      .prepare(`
        DELETE FROM platform_owner_grant_claim
        WHERE shop_id = ?
          AND EXISTS(SELECT 1 FROM saas_audit_log WHERE id = ? AND action = 'SHOP_SOFT_DELETED' AND target_id = ?)
      `)
      .bind(shopId, auditId, shopId),
    db
      .prepare(`
        UPDATE platform_shop_owner_access
        SET enabled = 0
        WHERE shop_id = ?
          AND EXISTS(SELECT 1 FROM saas_audit_log WHERE id = ? AND action = 'SHOP_SOFT_DELETED' AND target_id = ?)
      `)
      .bind(shopId, auditId, shopId),
    db
      .prepare(`
        DELETE FROM platform_shop_owner_sessions
        WHERE shop_id = ?
          AND EXISTS(SELECT 1 FROM saas_audit_log WHERE id = ? AND action = 'SHOP_SOFT_DELETED' AND target_id = ?)
      `)
      .bind(shopId, auditId, shopId),
    db
      .prepare(`
        UPDATE platform_shop_trusted_devices
        SET status = 'Revoked', revoked_at_ms = ?
        WHERE shop_id = ? AND status = 'Active'
          AND EXISTS(SELECT 1 FROM saas_audit_log WHERE id = ? AND action = 'SHOP_SOFT_DELETED' AND target_id = ?)
      `)
      .bind(ts, shopId, auditId, shopId),
    db
      .prepare(`
        UPDATE platform_owner_quick_pins
        SET status = 'Revoked', updated_at_ms = ?
        WHERE shop_id = ? AND status = 'Active'
          AND EXISTS(SELECT 1 FROM saas_audit_log WHERE id = ? AND action = 'SHOP_SOFT_DELETED' AND target_id = ?)
      `)
      .bind(ts, shopId, auditId, shopId),
    db
      .prepare(`
        UPDATE platform_owner_identities
        SET status = 'Revoked', revoked_at_ms = ?, security_epoch = security_epoch + 1
        WHERE shop_id = ? AND status = 'Active'
          AND EXISTS(SELECT 1 FROM saas_audit_log WHERE id = ? AND action = 'SHOP_SOFT_DELETED' AND target_id = ?)
      `)
      .bind(ts, shopId, auditId, shopId),
    db
      .prepare(`
        UPDATE saas_support_sessions
        SET ended_at_ms = ?
        WHERE shop_id = ? AND ended_at_ms IS NULL
          AND EXISTS(SELECT 1 FROM saas_audit_log WHERE id = ? AND action = 'SHOP_SOFT_DELETED' AND target_id = ?)
      `)
      .bind(ts, shopId, auditId, shopId),
  ];

  let cancelIdx = -1;
  if (shouldCancelSubscription && target.owner_account_id) {
    cancelIdx = stmts.length;
    stmts.push(
      db
        .prepare(`
          UPDATE saas_subscriptions
          SET status = 'CANCELLED', expiry_note = ?, updated_at_ms = ?
          WHERE owner_account_id = ?
            AND status <> 'CANCELLED'
            AND NOT EXISTS(
              SELECT 1 FROM saas_shop_billing_state bs
              LEFT JOIN saas_shop_lifecycle lc ON lc.shop_id = bs.shop_id
              WHERE bs.owner_account_id = ?
                AND bs.shop_id <> ?
                AND COALESCE(lc.state, 'ACTIVE') = 'ACTIVE'
            )
            AND EXISTS(SELECT 1 FROM saas_audit_log WHERE id = ? AND action = 'SHOP_SOFT_DELETED' AND target_id = ?)
        `)
        .bind(`Cancelled on shop soft delete: ${cleanReason}`.slice(0, 250), ts, target.owner_account_id, target.owner_account_id, shopId, auditId, shopId),
    );
  }

  const results = await db.batch<D1QueryResultLike>(stmts);
  if (results[0]?.results?.length !== 1) {
    return { status: 'conflict', code: 'SHOP_DELETE_CONFLICT', error: 'Shop could not be soft-deleted (already deleted or session expired).' };
  }
  const accountSubscriptionCancelled =
    cancelIdx >= 0 && Number(results[cancelIdx]?.meta?.changes ?? 0) > 0;

  return {
    status: 'ok',
    shopId,
    lifecycleState: 'SOFT_DELETED',
    deletedAtMs: ts,
    deleteReason: cleanReason,
    accountSubscriptionCancelled,
    remainingActiveSiblingShops: warnings.remainingActiveSiblingShops,
    warnings,
  };
}

/**
 * Restore a `SOFT_DELETED` shop back to `ACTIVE`.
 */
export async function restoreSaasShop(
  db: D1DatabaseLike | null | undefined,
  sessionToken: unknown,
  {
    shopId,
    reason,
    nowMs = Date.now(),
  }: {
    readonly shopId?: unknown;
    readonly reason?: unknown;
    readonly nowMs?: number;
  } = {},
): Promise<Record<string, unknown>> {
  if (typeof db?.prepare !== 'function' || typeof db?.batch !== 'function') {
    return { status: 'unavailable', code: 'CONTROL_DB_UNAVAILABLE', error: 'Control database unavailable.' };
  }
  const admin = await requirePlatformSaasAdmin(db, sessionToken);
  if (!admin) return { status: 'denied', code: 'UNAUTHENTICATED', error: 'Super Admin session required.' };

  const cleanReason = cleanText(reason, 3, 250);
  if (!isUuid(shopId) || !cleanReason) {
    return {
      status: 'invalid',
      code: 'INVALID_SHOP_RESTORE_INPUT',
      error: 'Valid shopId (UUID) and reason (3–250 chars) are required.',
    };
  }
  const ts = parseTimestampMs(nowMs) ?? Date.now();
  const target = await readShopTarget(db, shopId);
  if (!target) {
    return { status: 'not-found', code: 'SHOP_NOT_FOUND', error: 'Shop not found.' };
  }
  const currentState = (target.lifecycle_state || 'ACTIVE') as ShopLifecycleState;
  if (currentState === 'PURGED') {
    return { status: 'conflict', code: 'SHOP_ALREADY_PURGED', error: 'Purged shops cannot be restored.' };
  }
  if (currentState !== 'SOFT_DELETED') {
    return { status: 'conflict', code: 'SHOP_NOT_DELETED', error: 'Only soft-deleted shops can be restored.' };
  }

  let restoredAsPlanFrozen = false;
  if (target.owner_account_id) {
    const planCapRow = await db
      .prepare(`
        SELECT COALESCE(p.max_shops, 1) AS max_shops
        FROM saas_subscriptions s
        LEFT JOIN saas_plans p ON p.code = s.plan_code
        WHERE s.owner_account_id = ?
        LIMIT 1
      `)
      .bind(target.owner_account_id)
      .first<{ readonly max_shops?: number }>();
    const activeCountRow = await db
      .prepare(`
        SELECT COUNT(*) AS n
        FROM saas_shop_billing_state bs
        LEFT JOIN saas_shop_lifecycle lc ON lc.shop_id = bs.shop_id
        WHERE bs.owner_account_id = ?
          AND bs.shop_id <> ?
          AND bs.billing_state = 'ACTIVE'
          AND COALESCE(lc.state, 'ACTIVE') = 'ACTIVE'
      `)
      .bind(target.owner_account_id, shopId)
      .first<CountRow>();
    const maxShops = Number(planCapRow?.max_shops ?? 1);
    const activeOthers = Number(activeCountRow?.n ?? 0);
    if (activeOthers >= maxShops) {
      restoredAsPlanFrozen = true;
    }
  }

  const auditId = crypto.randomUUID();
  const h = admin.sessionHash;
  const auditDetails = JSON.stringify({
    businessName: target.display_name,
    reason: cleanReason,
    restoredAsPlanFrozen,
  });

  const stmts: D1PreparedStatementLike[] = [
    db
      .prepare(`
        INSERT INTO saas_audit_log(
          id, actor_type, actor_id, owner_account_id, shop_id, action, target_type, target_id, details_json, created_at_ms
        )
        SELECT ?, 'ADMIN', f.subject, ?, ?, 'SHOP_RESTORED', 'SHOP', ?, ?, ? ${admin.fromSql}
          AND EXISTS(
            SELECT 1 FROM saas_shop_lifecycle lc
            WHERE lc.shop_id = ? AND lc.state = 'SOFT_DELETED'
          )
        RETURNING id
      `)
      .bind(auditId, target.owner_account_id, shopId, shopId, auditDetails, ts, h, shopId),
    db
      .prepare(`
        UPDATE saas_shop_lifecycle
        SET state = 'ACTIVE', restored_at_ms = ?, restored_by_subject = ?, updated_at_ms = ?
        WHERE shop_id = ? AND state = 'SOFT_DELETED'
          AND EXISTS(SELECT 1 FROM saas_audit_log WHERE id = ? AND action = 'SHOP_RESTORED' AND target_id = ?)
      `)
      .bind(ts, admin.subject, ts, shopId, auditId, shopId),
    db
      .prepare(`
        UPDATE platform_shop_owner_access
        SET enabled = 1
        WHERE shop_id = ?
          AND EXISTS(SELECT 1 FROM saas_audit_log WHERE id = ? AND action = 'SHOP_RESTORED' AND target_id = ?)
      `)
      .bind(shopId, auditId, shopId),
    db
      .prepare(`
        UPDATE platform_owner_identities
        SET status = 'Active', revoked_at_ms = NULL
        WHERE shop_id = ? AND status = 'Revoked'
          AND EXISTS(SELECT 1 FROM saas_audit_log WHERE id = ? AND action = 'SHOP_RESTORED' AND target_id = ?)
      `)
      .bind(shopId, auditId, shopId),
  ];

  if (target.owner_account_id) {
    stmts.push(
      db
        .prepare(`
          UPDATE saas_shop_billing_state
          SET billing_state = ?, frozen_reason = ?, updated_at_ms = ?
          WHERE shop_id = ? AND owner_account_id = ?
            AND EXISTS(SELECT 1 FROM saas_audit_log WHERE id = ? AND action = 'SHOP_RESTORED' AND target_id = ?)
        `)
        .bind(
          restoredAsPlanFrozen ? 'PLAN_FROZEN' : 'ACTIVE',
          restoredAsPlanFrozen ? 'Restored above plan max_shops cap' : '',
          ts,
          shopId,
          target.owner_account_id,
          auditId,
          shopId,
        ),
      db
        .prepare(`
          UPDATE saas_subscriptions
          SET status = CASE WHEN ends_at_ms IS NULL OR ends_at_ms > ? THEN 'ACTIVE' ELSE 'EXPIRED' END,
              updated_at_ms = ?
          WHERE owner_account_id = ? AND status = 'CANCELLED'
            AND EXISTS(SELECT 1 FROM saas_audit_log WHERE id = ? AND action = 'SHOP_RESTORED' AND target_id = ?)
        `)
        .bind(ts, ts, target.owner_account_id, auditId, shopId),
    );
  }

  const results = await db.batch<D1QueryResultLike>(stmts);
  if (results[0]?.results?.length !== 1) {
    return { status: 'conflict', code: 'SHOP_RESTORE_CONFLICT', error: 'Shop could not be restored.' };
  }

  return {
    status: 'ok',
    shopId,
    lifecycleState: 'ACTIVE',
    restoredAtMs: ts,
    restoredAsPlanFrozen,
  };
}

/**
 * Stage 2: Permanent Purge & Pool D1 Recycle (`SHOP_POOL_01..09` only; Pilot hard-blocked).
 */
export async function purgeAndReleaseSaasShop(
  db: D1DatabaseLike | null | undefined,
  sessionToken: unknown,
  {
    shopId,
    confirmShopName,
    totpCode,
    reason,
    env,
    nowMs = Date.now(),
  }: {
    readonly shopId?: unknown;
    readonly confirmShopName?: unknown;
    readonly totpCode?: unknown;
    readonly reason?: unknown;
    readonly env?: (Partial<OwnerWorkerEnv> & TeamTotpEnvView) | Record<string, unknown> | null;
    readonly nowMs?: number;
  } = {},
): Promise<Record<string, unknown>> {
  if (typeof db?.prepare !== 'function' || typeof db?.batch !== 'function') {
    return { status: 'unavailable', code: 'CONTROL_DB_UNAVAILABLE', error: 'Control database unavailable.' };
  }
  const admin = await requirePlatformSaasAdmin(db, sessionToken);
  if (!admin) return { status: 'denied', code: 'UNAUTHENTICATED', error: 'Super Admin session required.' };

  const cleanReason = cleanText(reason, 3, 250);
  if (!isUuid(shopId) || !cleanReason) {
    return {
      status: 'invalid',
      code: 'INVALID_SHOP_PURGE_INPUT',
      error: 'Valid shopId (UUID), confirmShopName, totpCode, and reason (3–250 chars) are required.',
    };
  }
  const ts = parseTimestampMs(nowMs) ?? Date.now();
  const target = await readShopTarget(db, shopId);
  if (!target) {
    return { status: 'not-found', code: 'SHOP_NOT_FOUND', error: 'Shop not found.' };
  }

  const effectiveDatabaseId = target.bound_database_id || target.prov_database_id || null;
  const effectiveBindingKey = target.binding_key || null;

  // Hard-block Pilot shop BEFORE consuming any TOTP step
  if (
    isPilotShopTarget({
      shopId,
      databaseId: effectiveDatabaseId,
      bindingKey: effectiveBindingKey,
      pilotShopId: (env as Partial<OwnerWorkerEnv> | undefined)?.PLATFORM_PILOT_SHOP_ID,
      pilotD1Id: (env as Partial<OwnerWorkerEnv> | undefined)?.PLATFORM_PILOT_D1_ID,
    })
  ) {
    return {
      status: 'forbidden',
      code: 'PILOT_SHOP_PURGE_FORBIDDEN',
      error: 'Pilot shop database (PLATFORM_PILOT_DB) is permanently protected and cannot be purged.',
    };
  }

  const currentState = (target.lifecycle_state || 'ACTIVE') as ShopLifecycleState;
  if (currentState === 'PURGED') {
    return { status: 'conflict', code: 'SHOP_ALREADY_PURGED', error: 'Shop is already permanently purged.' };
  }
  if (currentState !== 'SOFT_DELETED') {
    return {
      status: 'conflict',
      code: 'SOFT_DELETE_REQUIRED',
      error: 'Stage-1 soft delete is required before permanent purge.',
    };
  }

  const typedName = typeof confirmShopName === 'string' ? confirmShopName.trim() : '';
  if (!typedName || typedName !== target.display_name.trim()) {
    return {
      status: 'invalid',
      code: 'CONFIRM_SHOP_NAME_MISMATCH',
      error: 'Typed shop name does not match the exact business name.',
    };
  }

  const totpCheck = await verifyPurgeSuperAdminTotp(db, env, admin, totpCode, ts);
  if (!totpCheck.ok) {
    return {
      status: totpCheck.rateLimited ? 'rate-limited' : 'totp-denied',
      code: totpCheck.code,
      error: totpCheck.message,
    };
  }

  const releasedBindingKey =
    effectiveBindingKey && POOL_BINDING_RE.test(effectiveBindingKey) ? effectiveBindingKey : null;
  const releasedDatabaseId = releasedBindingKey ? effectiveDatabaseId : null;
  const poolDb = resolvePoolShopDbFromEnv(env, releasedBindingKey);

  // Verify physical shop_identity on the target pool D1 BEFORE consuming TOTP or mutating Control D1
  if (poolDb) {
    const identityMatches = await verifyPoolShopIdentityMatchesOrEmpty(poolDb, {
      shopId,
      databaseId: effectiveDatabaseId,
      databaseMarker: target.bound_database_marker,
    });
    if (!identityMatches) {
      return {
        status: 'conflict',
        code: 'POOL_SHOP_IDENTITY_MISMATCH',
        error: 'Physical shop_identity on the bound pool database does not match this shop; purge aborted.',
      };
    }
  }

  const auditId = await deriveAdminTotpStepAuditUuid(admin.subject, totpCheck.matchedStep);
  const h = admin.sessionHash;
  const auditDetails = JSON.stringify({
    businessName: target.display_name,
    reason: cleanReason,
    releasedBindingKey,
    releasedDatabaseId,
    totpOtpStep: totpCheck.matchedStep,
  });

  // Statement 0: Cross-surface TOTP anti-replay sentinel (identical PK + monotonic guard)
  const auditStmt = admin.isStaff
    ? db
        .prepare(`
          INSERT INTO saas_audit_log(
            id, actor_type, actor_id, owner_account_id, shop_id, action, target_type, target_id, details_json, created_at_ms
          )
          SELECT ?, 'ADMIN', f.subject, ?, ?, 'SHOP_PURGE_AND_RELEASE', 'SHOP', ?, ?, ? ${admin.fromSql}
            AND EXISTS(SELECT 1 FROM saas_shop_lifecycle lc WHERE lc.shop_id = ? AND lc.state = 'SOFT_DELETED')
            AND NOT EXISTS(
              SELECT 1 FROM platform_staff_sessions ps
              WHERE ps.staff_id = ? AND ps.otp_step >= ?
            )
            AND NOT EXISTS(
              SELECT 1 FROM saas_support_sessions ss
              WHERE ss.actor_subject = f.subject AND ss.totp_otp_step IS NOT NULL AND ss.totp_otp_step >= ?
            )
            AND NOT EXISTS(
              SELECT 1 FROM saas_audit_log al
              WHERE al.actor_type = 'ADMIN'
                AND al.actor_id = f.subject
                AND al.action IN (${CROSS_SURFACE_TOTP_ACTIONS_SQL})
                AND CAST(json_extract(al.details_json, '$.totpOtpStep') AS INTEGER) >= ?
            )
          RETURNING id
        `)
        .bind(
          auditId,
          target.owner_account_id,
          shopId,
          shopId,
          auditDetails,
          ts,
          h,
          shopId,
          totpCheck.staffId ?? admin.subject,
          totpCheck.matchedStep,
          totpCheck.matchedStep,
          totpCheck.matchedStep,
        )
    : db
        .prepare(`
          INSERT INTO saas_audit_log(
            id, actor_type, actor_id, owner_account_id, shop_id, action, target_type, target_id, details_json, created_at_ms
          )
          SELECT ?, 'ADMIN', f.subject, ?, ?, 'SHOP_PURGE_AND_RELEASE', 'SHOP', ?, ?, ? ${admin.fromSql}
            AND EXISTS(SELECT 1 FROM saas_shop_lifecycle lc WHERE lc.shop_id = ? AND lc.state = 'SOFT_DELETED')
            AND NOT EXISTS(
              SELECT 1 FROM platform_admin_sessions p_sess
              WHERE p_sess.otp_step >= ?
            )
            AND NOT EXISTS(
              SELECT 1 FROM saas_support_sessions ss
              WHERE ss.totp_otp_step IS NOT NULL AND ss.totp_otp_step >= ?
            )
            AND NOT EXISTS(
              SELECT 1 FROM saas_audit_log al
              WHERE al.actor_type = 'ADMIN'
                AND al.actor_id = f.subject
                AND al.action IN (${CROSS_SURFACE_TOTP_ACTIONS_SQL})
                AND CAST(json_extract(al.details_json, '$.totpOtpStep') AS INTEGER) >= ?
            )
          RETURNING id
        `)
        .bind(
          auditId,
          target.owner_account_id,
          shopId,
          shopId,
          auditDetails,
          ts,
          h,
          shopId,
          totpCheck.matchedStep,
          totpCheck.matchedStep,
          totpCheck.matchedStep,
        );

  const releaseSlotStmts: D1PreparedStatementLike[] = [
    db
      .prepare(`
        UPDATE platform_shop_bindings
        SET released_at_ms = ?, released_reason = ?
        WHERE shop_id = ?
          AND released_at_ms IS NULL
          AND EXISTS(
            SELECT 1 FROM saas_audit_log
            WHERE id = ? AND action = 'SHOP_PURGE_AND_RELEASE' AND target_id = ?
          )
      `)
      .bind(ts, cleanReason, shopId, auditId, shopId),
    db
      .prepare(`
        UPDATE platform_shop_provisioning
        SET released_at_ms = ?, released_reason = ?
        WHERE shop_id = ?
          AND released_at_ms IS NULL
          AND EXISTS(
            SELECT 1 FROM saas_audit_log
            WHERE id = ? AND action = 'SHOP_PURGE_AND_RELEASE' AND target_id = ?
          )
      `)
      .bind(ts, cleanReason, shopId, auditId, shopId),
  ];

  // Every subsequent statement in Batch 1 verifies the exact auditId + action + target_id sentinel
  // so denied TOTP replays produce ZERO phantom mutations.
  // When a pool D1 is bound, defer setting released_at_ms until AFTER wipePoolShopDatabase succeeds
  // so a failed wipe can NEVER hand an unwiped database slot to a future tenant.
  const batch1Stmts: D1PreparedStatementLike[] = [
    auditStmt,
    db
      .prepare(`
        UPDATE saas_shop_lifecycle
        SET state = 'PURGED',
            purged_at_ms = ?,
            purged_by_subject = ?,
            purge_reason = ?,
            released_binding_key = ?,
            released_database_id = ?,
            updated_at_ms = ?
        WHERE shop_id = ?
          AND state = 'SOFT_DELETED'
          AND EXISTS(
            SELECT 1 FROM saas_audit_log
            WHERE id = ? AND action = 'SHOP_PURGE_AND_RELEASE' AND target_id = ?
          )
      `)
      .bind(ts, admin.subject, cleanReason, releasedBindingKey, releasedDatabaseId, ts, shopId, auditId, shopId),
    ...(!poolDb && !releasedBindingKey ? releaseSlotStmts : []),
  ];

  let batchRes: readonly D1QueryResultLike[];
  try {
    batchRes = await db.batch<D1QueryResultLike>(batch1Stmts);
  } catch (err) {
    if (isUniqueConstraintError(err)) {
      return {
        status: 'totp-denied',
        code: 'TOTP_REPLAYED',
        error: 'This 6-digit Super Admin TOTP code was already used. Wait for the next 30-second code.',
      };
    }
    throw err;
  }

  const insertedAudit = Array.isArray(batchRes[0]?.results) && batchRes[0].results.length === 1;
  if (!insertedAudit) {
    return {
      status: 'totp-denied',
      code: 'TOTP_REPLAYED',
      error: 'This 6-digit Super Admin TOTP code step was already used.',
    };
  }

  // Wipe the recycled SHOP_POOL_01..09 D1 database atomically BEFORE releasing its slot in Control D1
  let droppedTablesCount = 0;
  if (poolDb) {
    droppedTablesCount = await wipePoolShopDatabase(poolDb);
    await db.batch<D1QueryResultLike>(releaseSlotStmts);
  }

  return {
    status: 'ok',
    shopId,
    lifecycleState: 'PURGED',
    purgedAtMs: ts,
    releasedBindingKey: poolDb ? releasedBindingKey : null,
    releasedDatabaseId: poolDb ? releasedDatabaseId : null,
    droppedTablesCount,
  };
}
