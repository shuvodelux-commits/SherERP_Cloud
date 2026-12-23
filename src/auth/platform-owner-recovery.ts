/**
 * M03/M04 Phase 3 & 7: Super Admin Owner Account Recovery & Shop Freeze Controls
 * (M13-W8 TypeScript).
 *
 * Security invariants:
 * - Every mutation requires a live, TOTP-verified Super Admin session cookie
 *   (`CURRENT_PLATFORM_ADMIN_FROM`) fenced at SQL write time inside Control D1.
 * - Whenever an active `platform_owner_grant_claim` exists for the shop, both
 *   Freeze and Gmail Recovery fence `shop_owner_write_grant` on the allowlisted
 *   Shop D1 (`PLATFORM_PILOT_DB` or `SHOP_POOL_01..09`) FIRST and fail closed
 *   if Shop D1 fencing does not succeed, then release `platform_owner_grant_claim`
 *   inside the SQL-fenced Control D1 batch before removing the Owner session.
 * - Freezing a shop disables `platform_shop_owner_access` (automatically deleting
 *   active `platform_shop_owner_sessions` via 0005 trigger), revokes all trusted
 *   devices & quick PINs, bumps `security_epoch`, and writes an immutable audit row.
 * - Recovering an Owner Gmail bumps `security_epoch`, revokes all prior identities,
 *   sessions, trusted devices, and quick PINs, arms `platform_owner_recovery_overrides`
 *   (`PENDING_REENROLL`) to eject the superseded `platform_first_shop_owners` Google
 *   `sub`, updates approved Gmail, writes an immutable `RECOVER_OWNER_GMAIL` audit
 *   row, and dispatches the recovery email via pluggable Brevo/Resend provider.
 */
import type {
  D1DatabaseLike,
  D1PreparedStatementLike,
  D1QueryResultLike,
  OwnerWorkerEnv,
} from '../types/worker-env.js';
import { normalizeGoogleGmail } from './google-id-token.ts';
import { CURRENT_PLATFORM_ADMIN_FROM } from './platform-superadmin-session.ts';
import { hashOpaqueSessionToken } from './session-token.ts';
import { fenceOwnerWriteGrant } from '../db/shop-owner-write-grant.ts';
import { buildAccountRecoveryEmail, sendPlatformEmail } from '../notifications/email-provider.ts';

export interface FreezeShopOptions {
  readonly shopId?: unknown;
  readonly reason?: unknown;
  readonly nowMs?: number;
}

export interface RecoverOwnerGmailOptions {
  readonly shopId?: unknown;
  readonly newGmail?: unknown;
  readonly reason?: unknown;
  readonly applyToAllOwnerShops?: boolean;
  readonly nowMs?: number;
  readonly fetchImpl?: typeof fetch;
}

export interface ListRecoveryEventsOptions {
  readonly shopId?: unknown;
  readonly limit?: unknown;
}

export interface RecoveryOperationResult {
  readonly status: 'unavailable' | 'invalid' | 'denied' | 'not-found' | 'frozen' | 'unfrozen' | 'recovered' | 'ok';
  readonly message?: string;
  readonly shopId?: string;
  readonly recoveredShopIds?: readonly string[];
  readonly eventId?: string;
  readonly securityEpoch?: number;
  readonly writeGrantFenced?: boolean;
  readonly previousGmail?: string;
  readonly newGmail?: string;
  readonly subjectRotationArmed?: boolean;
  readonly email?: Record<string, unknown>;
  readonly events?: readonly Record<string, unknown>[];
}

interface AdminSubjectRow {
  readonly subject?: string;
}

interface TableNameRow {
  readonly name?: string;
}

interface GrantClaimRow {
  readonly shop_id: string;
  readonly token_hash: string;
  readonly generation: number | string;
  readonly database_id: string;
  readonly database_marker: string;
}

interface ProvisioningBindingRow {
  readonly binding_key?: string | null;
}

interface ReservationRow {
  readonly shop_id: string;
  readonly display_name: string;
}

interface IdentitySnapshotRow {
  readonly max_epoch?: number | string | null;
  readonly active_gmail?: string | null;
  readonly mobile_key?: string | null;
}

interface ApprovalRow {
  readonly email?: string | null;
}

interface RecoverySnapshot {
  readonly shopId: string;
  readonly displayName: string;
  readonly currentEpoch: number;
  readonly previousGmail: string;
  readonly mobileKey: string | null;
  readonly hasApprovalRow: boolean;
}

interface ActiveClaimFenceResult {
  readonly ok: boolean;
  readonly message?: string;
  readonly claim?: {
    readonly shopId: string;
    readonly tokenHash: string;
    readonly generation: number;
  } | null;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const REASON_RE = /^[^\u0000-\u001f\u007f]{0,250}$/u;
const POOL_BINDING_RE = /^SHOP_POOL_0[1-9]$/;
const ADMIN_EXISTS_SQL = `EXISTS(SELECT 1 ${CURRENT_PLATFORM_ADMIN_FROM})`;

async function requireSuperAdmin(
  controlDb: D1DatabaseLike | null | undefined,
  sessionToken: unknown,
): Promise<{ readonly subject: string; readonly sessionHash: string } | null> {
  if (typeof controlDb?.prepare !== 'function') return null;
  const hash = await hashOpaqueSessionToken(sessionToken);
  if (!hash) return null;
  const row = await controlDb.prepare(`SELECT f.subject ${CURRENT_PLATFORM_ADMIN_FROM}`).bind(hash).first<AdminSubjectRow>();
  return row?.subject ? { subject: row.subject, sessionHash: hash } : null;
}

async function hasControlTable(
  controlDb: D1DatabaseLike | null | undefined,
  tableName: string,
): Promise<boolean> {
  if (typeof controlDb?.prepare !== 'function') return false;
  try {
    const row = await controlDb
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ? LIMIT 1")
      .bind(tableName)
      .first<TableNameRow>();
    return row?.name === tableName;
  } catch {
    return false;
  }
}

function resolveAllowlistedShopDbForRecovery(
  env: OwnerWorkerEnv | Record<string, unknown> | null | undefined,
  row: { readonly shop_id?: unknown; readonly database_id?: unknown; readonly binding_key?: unknown } | null | undefined,
): D1DatabaseLike | null {
  if (!env || !row || typeof row.shop_id !== 'string' || typeof row.database_id !== 'string') {
    return null;
  }
  const envRec = env as Record<string, unknown>;
  const bindingKey = typeof row.binding_key === 'string' ? row.binding_key.trim() : '';
  if (bindingKey) {
    if (!POOL_BINDING_RE.test(bindingKey) || !Object.hasOwn(envRec, bindingKey)) {
      return null;
    }
    const poolDb = envRec[bindingKey] as Partial<D1DatabaseLike> | undefined;
    return typeof poolDb?.prepare === 'function' ? (poolDb as D1DatabaseLike) : null;
  }
  const pilotDb = envRec.PLATFORM_PILOT_DB as Partial<D1DatabaseLike> | undefined;
  if (
    row.shop_id === envRec.PLATFORM_PILOT_SHOP_ID &&
    row.database_id === envRec.PLATFORM_PILOT_D1_ID &&
    typeof pilotDb?.prepare === 'function'
  ) {
    return pilotDb as D1DatabaseLike;
  }
  return null;
}

/**
 * If an active `platform_owner_grant_claim` exists for `shopId`, fences the
 * corresponding `shop_owner_write_grant` on the bound Shop D1 before allowing
 * Control D1 session revocation. Fails closed if the Shop D1 cannot be fenced.
 */
async function fenceActiveOwnerWriteGrantIfClaimed(
  env: OwnerWorkerEnv | Record<string, unknown>,
  controlDb: D1DatabaseLike,
  shopId: string,
): Promise<ActiveClaimFenceResult> {
  if (!(await hasControlTable(controlDb, 'platform_owner_grant_claim'))) {
    return { ok: true, claim: null };
  }
  const claim = await controlDb
    .prepare(`
      SELECT c.shop_id, c.token_hash, c.generation, b.database_id, b.database_marker
      FROM platform_owner_grant_claim c
      JOIN platform_shop_bindings b ON b.shop_id = c.shop_id
      WHERE c.shop_id = ?
      LIMIT 1
    `)
    .bind(shopId)
    .first<GrantClaimRow>()
    .catch(() => null);
  if (!claim) {
    return { ok: true, claim: null };
  }

  let bindingKey = '';
  if (await hasControlTable(controlDb, 'platform_shop_provisioning')) {
    const prov = await controlDb
      .prepare('SELECT binding_key FROM platform_shop_provisioning WHERE shop_id = ? LIMIT 1')
      .bind(shopId)
      .first<ProvisioningBindingRow>()
      .catch(() => null);
    if (typeof prov?.binding_key === 'string') bindingKey = prov.binding_key.trim();
  }

  const shopDb = resolveAllowlistedShopDbForRecovery(env, {
    shop_id: claim.shop_id,
    database_id: claim.database_id,
    binding_key: bindingKey,
  });
  if (!shopDb) {
    return { ok: false, message: 'Bound Shop D1 unavailable to fence active Owner write grant.' };
  }

  const generation = Number(claim.generation);
  let fenced = false;
  try {
    fenced = Boolean(
      await fenceOwnerWriteGrant(
        shopDb,
        {
          shopId: claim.shop_id,
          databaseId: claim.database_id,
          databaseMarker: claim.database_marker,
        },
        claim.token_hash,
        generation,
      ),
    );
  } catch {
    fenced = false;
  }
  if (!fenced) {
    return { ok: false, message: 'Could not fence active Owner write grant in Shop D1.' };
  }
  return {
    ok: true,
    claim: {
      shopId: claim.shop_id,
      tokenHash: claim.token_hash,
      generation,
    },
  };
}

async function readShopRecoverySnapshot(
  controlDb: D1DatabaseLike,
  shopId: string,
): Promise<RecoverySnapshot | null> {
  const shop = await controlDb
    .prepare('SELECT shop_id, display_name FROM platform_shop_reservations WHERE shop_id = ? LIMIT 1')
    .bind(shopId)
    .first<ReservationRow>();
  if (!shop) return null;

  const ident = await controlDb
    .prepare(`
      SELECT
        COALESCE(MAX(security_epoch), 1) AS max_epoch,
        (SELECT identity_key FROM platform_owner_identities
          WHERE shop_id = ? AND status = 'Active' AND identity_type = 'google_gmail'
          ORDER BY security_epoch DESC LIMIT 1) AS active_gmail,
        (SELECT mobile_key FROM platform_owner_identities
          WHERE shop_id = ? AND mobile_key IS NOT NULL
          ORDER BY created_at_ms DESC LIMIT 1) AS mobile_key
      FROM platform_owner_identities
      WHERE shop_id = ?
    `)
    .bind(shopId, shopId, shopId)
    .first<IdentitySnapshotRow>()
    .catch(() => null);

  const approval = await controlDb
    .prepare('SELECT email FROM platform_owner_gmail_approvals WHERE shop_id = ? LIMIT 1')
    .bind(shopId)
    .first<ApprovalRow>()
    .catch(() => null);

  return {
    shopId: shop.shop_id,
    displayName: shop.display_name,
    currentEpoch: Math.max(1, Number(ident?.max_epoch ?? 1)),
    previousGmail: ident?.active_gmail || approval?.email || '',
    mobileKey: ident?.mobile_key || null,
    hasApprovalRow: Boolean(approval),
  };
}

/**
 * Super Admin only: immediately freezes a shop, fences any active Shop D1 write
 * grant, and revokes all sessions, PINs, and trusted devices.
 * Accepts either a Worker `env` (preferred, enables Shop D1 grant fencing) or a
 * raw `CONTROL_DB` adapter for legacy unit tests without active write-grant claims.
 */
export async function freezeOwnerShop(
  controlDbOrEnv: D1DatabaseLike | OwnerWorkerEnv | Record<string, unknown> | null | undefined,
  sessionToken: unknown,
  { shopId, reason = 'Suspended by Super Admin', nowMs = Date.now() }: FreezeShopOptions = {},
): Promise<RecoveryOperationResult> {
  const isDb =
    controlDbOrEnv &&
    typeof controlDbOrEnv === 'object' &&
    typeof (controlDbOrEnv as Partial<D1DatabaseLike>).prepare === 'function';
  const env: Record<string, unknown> = isDb
    ? { CONTROL_DB: controlDbOrEnv }
    : controlDbOrEnv && typeof controlDbOrEnv === 'object'
      ? (controlDbOrEnv as Record<string, unknown>)
      : {};
  const controlDb = env.CONTROL_DB as D1DatabaseLike | undefined;
  if (typeof controlDb?.prepare !== 'function' || typeof controlDb?.batch !== 'function') {
    return { status: 'unavailable' };
  }
  if (
    typeof shopId !== 'string' ||
    !UUID_RE.test(shopId) ||
    typeof reason !== 'string' ||
    !REASON_RE.test(reason) ||
    !Number.isSafeInteger(nowMs) ||
    nowMs <= 0
  ) {
    return { status: 'invalid', message: 'Valid shopId and reason are required.' };
  }
  const admin = await requireSuperAdmin(controlDb, sessionToken);
  if (!admin) return { status: 'denied' };

  const snap = await readShopRecoverySnapshot(controlDb, shopId);
  if (!snap) return { status: 'not-found' };

  const grantFence = await fenceActiveOwnerWriteGrantIfClaimed(env, controlDb, shopId);
  if (!grantFence.ok) {
    return { status: 'unavailable', message: grantFence.message };
  }

  const nextEpoch = snap.currentEpoch + 1;
  const eventId = crypto.randomUUID();
  const h = admin.sessionHash;

  const stmts: D1PreparedStatementLike[] = [];
  if (grantFence.claim) {
    stmts.push(
      controlDb
        .prepare(`
          DELETE FROM platform_owner_grant_claim
          WHERE shop_id = ? AND token_hash = ? AND generation = ? AND ${ADMIN_EXISTS_SQL}
        `)
        .bind(shopId, grantFence.claim.tokenHash, grantFence.claim.generation, h),
    );
  }
  stmts.push(
    controlDb
      .prepare(`UPDATE platform_shop_owner_access SET enabled = 0 WHERE shop_id = ? AND ${ADMIN_EXISTS_SQL}`)
      .bind(shopId, h),
    controlDb
      .prepare(`DELETE FROM platform_shop_owner_sessions WHERE shop_id = ? AND ${ADMIN_EXISTS_SQL}`)
      .bind(shopId, h),
    controlDb
      .prepare(`
        UPDATE platform_shop_trusted_devices
        SET status = 'Revoked', revoked_at_ms = ?
        WHERE shop_id = ? AND status = 'Active' AND ${ADMIN_EXISTS_SQL}
      `)
      .bind(nowMs, shopId, h),
    controlDb
      .prepare(`
        UPDATE platform_owner_quick_pins
        SET status = 'Revoked', updated_at_ms = ?
        WHERE shop_id = ? AND status = 'Active' AND ${ADMIN_EXISTS_SQL}
      `)
      .bind(nowMs, shopId, h),
    controlDb
      .prepare(`
        UPDATE platform_owner_identities
        SET security_epoch = ?
        WHERE shop_id = ? AND status = 'Active' AND ${ADMIN_EXISTS_SQL}
      `)
      .bind(nextEpoch, shopId, h),
  );
  const auditIdx = stmts.length;
  stmts.push(
    controlDb
      .prepare(`
        INSERT INTO platform_owner_recovery_events(
          event_id, shop_id, action, actor_subject, previous_gmail, new_gmail,
          new_security_epoch, reason, created_at_ms
        )
        SELECT ?, ?, 'FREEZE_SHOP', f.subject, ?, '', ?, ?, ? ${CURRENT_PLATFORM_ADMIN_FROM}
        RETURNING event_id
      `)
      .bind(eventId, shopId, snap.previousGmail, nextEpoch, reason.trim(), nowMs, h),
  );

  const results = await controlDb.batch<D1QueryResultLike>(stmts);
  if (!Array.isArray(results) || results.some((r) => r?.success !== true)) {
    return { status: 'unavailable' };
  }
  if (results[auditIdx]?.results?.length !== 1) return { status: 'denied' };

  return {
    status: 'frozen',
    shopId,
    eventId,
    securityEpoch: nextEpoch,
    writeGrantFenced: Boolean(grantFence.claim),
  };
}

/** Super Admin only: unfreezes shop access (previously revoked devices & PINs stay revoked). */
export async function unfreezeOwnerShop(
  controlDb: D1DatabaseLike | null | undefined,
  sessionToken: unknown,
  { shopId, reason = 'Re-enabled by Super Admin', nowMs = Date.now() }: FreezeShopOptions = {},
): Promise<RecoveryOperationResult> {
  if (typeof controlDb?.prepare !== 'function' || typeof controlDb?.batch !== 'function') {
    return { status: 'unavailable' };
  }
  if (
    typeof shopId !== 'string' ||
    !UUID_RE.test(shopId) ||
    typeof reason !== 'string' ||
    !REASON_RE.test(reason) ||
    !Number.isSafeInteger(nowMs) ||
    nowMs <= 0
  ) {
    return { status: 'invalid', message: 'Valid shopId and reason are required.' };
  }
  const admin = await requireSuperAdmin(controlDb, sessionToken);
  if (!admin) return { status: 'denied' };

  const snap = await readShopRecoverySnapshot(controlDb, shopId);
  if (!snap) return { status: 'not-found' };

  const eventId = crypto.randomUUID();
  const h = admin.sessionHash;
  const results = await controlDb.batch<D1QueryResultLike>([
    controlDb
      .prepare(`UPDATE platform_shop_owner_access SET enabled = 1 WHERE shop_id = ? AND ${ADMIN_EXISTS_SQL}`)
      .bind(shopId, h),
    controlDb
      .prepare(`
        INSERT INTO platform_owner_recovery_events(
          event_id, shop_id, action, actor_subject, previous_gmail, new_gmail,
          new_security_epoch, reason, created_at_ms
        )
        SELECT ?, ?, 'UNFREEZE_SHOP', f.subject, ?, ?, ?, ?, ? ${CURRENT_PLATFORM_ADMIN_FROM}
        RETURNING event_id
      `)
      .bind(eventId, shopId, snap.previousGmail, snap.previousGmail, snap.currentEpoch, reason.trim(), nowMs, h),
  ]);

  if (results[1]?.results?.length !== 1) return { status: 'denied' };

  return {
    status: 'unfrozen',
    shopId,
    eventId,
    securityEpoch: snap.currentEpoch,
  };
}

/**
 * Super Admin only: recovers an Owner account to a verified replacement Gmail.
 * Fences any active Shop D1 write grant before deleting the old Control session,
 * bumps security_epoch, revokes all old sessions/devices/PINs/identities, arms
 * `platform_owner_recovery_overrides` (`PENDING_REENROLL`) to eject the old
 * Google `sub`, updates approved Gmail, logs an immutable recovery event, and
 * dispatches recovery email.
 */
export async function recoverOwnerAccountGmail(
  env: OwnerWorkerEnv | Record<string, unknown> | null | undefined,
  sessionToken: unknown,
  {
    shopId,
    newGmail,
    reason = 'Owner account recovery',
    applyToAllOwnerShops = false,
    nowMs = Date.now(),
    fetchImpl = globalThis.fetch,
  }: RecoverOwnerGmailOptions = {},
): Promise<RecoveryOperationResult> {
  const controlDb = (env as OwnerWorkerEnv | null | undefined)?.CONTROL_DB;
  if (typeof controlDb?.prepare !== 'function' || typeof controlDb?.batch !== 'function') {
    return { status: 'unavailable' };
  }
  const cleanGmail = typeof newGmail === 'string' ? normalizeGoogleGmail(newGmail.trim()) : null;
  if (
    typeof shopId !== 'string' ||
    !UUID_RE.test(shopId) ||
    !cleanGmail ||
    typeof reason !== 'string' ||
    !REASON_RE.test(reason) ||
    !Number.isSafeInteger(nowMs) ||
    nowMs <= 0
  ) {
    return { status: 'invalid', message: 'Valid shopId, @gmail.com address, and reason are required.' };
  }
  const admin = await requireSuperAdmin(controlDb, sessionToken);
  if (!admin) return { status: 'denied' };

  const primarySnap = await readShopRecoverySnapshot(controlDb, shopId);
  if (!primarySnap) return { status: 'not-found' };

  const hasOverrideTable = await hasControlTable(controlDb, 'platform_owner_recovery_overrides');
  const hasApprovalTable =
    primarySnap.hasApprovalRow || (await hasControlTable(controlDb, 'platform_owner_gmail_approvals'));
  const hasSaasOwnerTables =
    (await hasControlTable(controlDb, 'saas_owner_accounts')) &&
    (await hasControlTable(controlDb, 'saas_shop_billing_state'));
  const hasSaasSubscriptionsTable =
    hasSaasOwnerTables && (await hasControlTable(controlDb, 'saas_subscriptions'));

  let ownerAccountId: string | null = null;
  let saasSyncMode: 'none' | 'update-in-place' | 'detach-shop' = 'none';
  const targetSnapshots: RecoverySnapshot[] = [primarySnap];
  if (hasSaasOwnerTables) {
    const billingRow = await controlDb
      .prepare('SELECT owner_account_id FROM saas_shop_billing_state WHERE shop_id = ? LIMIT 1')
      .bind(shopId)
      .first<{ readonly owner_account_id?: string }>()
      .catch(() => null);
    if (billingRow?.owner_account_id) {
      ownerAccountId = billingRow.owner_account_id;
      const siblingRes = await controlDb
        .prepare('SELECT shop_id FROM saas_shop_billing_state WHERE owner_account_id = ? AND shop_id <> ?')
        .bind(ownerAccountId, shopId)
        .all<{ readonly shop_id?: string }>()
        .catch(() => ({ results: [] }));
      const siblingShopIds = (siblingRes?.results || [])
        .map((s) => s.shop_id)
        .filter((id): id is string => typeof id === 'string' && UUID_RE.test(id));

      if (applyToAllOwnerShops === true || siblingShopIds.length === 0) {
        const conflictOwner = await controlDb
          .prepare('SELECT owner_account_id FROM saas_owner_accounts WHERE primary_email = ? AND owner_account_id <> ? LIMIT 1')
          .bind(cleanGmail, ownerAccountId)
          .first<{ readonly owner_account_id?: string }>()
          .catch(() => null);
        if (conflictOwner?.owner_account_id) {
          return { status: 'invalid', message: 'Replacement Gmail already belongs to another owner account.' };
        }
        saasSyncMode = 'update-in-place';
        if (applyToAllOwnerShops === true) {
          for (const siblingId of siblingShopIds) {
            const sibSnap = await readShopRecoverySnapshot(controlDb, siblingId);
            if (sibSnap) targetSnapshots.push(sibSnap);
          }
        }
      } else {
        saasSyncMode = 'detach-shop';
      }
    }
  }

  // Fence active Shop D1 write grants on every target shop BEFORE revoking Control D1 sessions
  const fencedByShop = new Map<string, ActiveClaimFenceResult['claim']>();
  for (const snap of targetSnapshots) {
    const grantFence = await fenceActiveOwnerWriteGrantIfClaimed(env || {}, controlDb, snap.shopId);
    if (!grantFence.ok) {
      return { status: 'unavailable', message: grantFence.message };
    }
    fencedByShop.set(snap.shopId, grantFence.claim ?? null);
  }

  const h = admin.sessionHash;
  const stmts: D1PreparedStatementLike[] = [];
  let primaryAuditIdx = -1;
  let primaryEventId = '';
  let primaryNextEpoch = primarySnap.currentEpoch + 1;

  for (const snap of targetSnapshots) {
    const nextEpoch = snap.currentEpoch + 1;
    const newIdentityId = crypto.randomUUID();
    const eventId = crypto.randomUUID();
    const claim = fencedByShop.get(snap.shopId);
    if (snap.shopId === shopId) {
      primaryEventId = eventId;
      primaryNextEpoch = nextEpoch;
    }

    if (claim) {
      stmts.push(
        controlDb
          .prepare(`
            DELETE FROM platform_owner_grant_claim
            WHERE shop_id = ? AND token_hash = ? AND generation = ? AND ${ADMIN_EXISTS_SQL}
          `)
          .bind(snap.shopId, claim.tokenHash, claim.generation, h),
      );
    }
    stmts.push(
      controlDb
        .prepare(`DELETE FROM platform_shop_owner_sessions WHERE shop_id = ? AND ${ADMIN_EXISTS_SQL}`)
        .bind(snap.shopId, h),
      controlDb
        .prepare(`
          UPDATE platform_shop_trusted_devices
          SET status = 'Revoked', revoked_at_ms = ?
          WHERE shop_id = ? AND status = 'Active' AND ${ADMIN_EXISTS_SQL}
        `)
        .bind(nowMs, snap.shopId, h),
      controlDb
        .prepare(`
          UPDATE platform_owner_quick_pins
          SET status = 'Revoked', updated_at_ms = ?
          WHERE shop_id = ? AND status = 'Active' AND ${ADMIN_EXISTS_SQL}
        `)
        .bind(nowMs, snap.shopId, h),
      controlDb
        .prepare(`
          UPDATE platform_owner_identities
          SET status = 'Revoked', revoked_at_ms = ?
          WHERE shop_id = ? AND status = 'Active' AND ${ADMIN_EXISTS_SQL}
        `)
        .bind(nowMs, snap.shopId, h),
      controlDb
        .prepare(`
          INSERT INTO platform_owner_identities(
            identity_id, shop_id, identity_type, identity_key, mobile_key, status, security_epoch, created_at_ms
          )
          SELECT ?, ?, 'google_gmail', ?, ?, 'Active', ?, ? ${CURRENT_PLATFORM_ADMIN_FROM}
          ON CONFLICT(identity_type, identity_key, shop_id) DO UPDATE SET
            status = 'Active',
            revoked_at_ms = NULL,
            security_epoch = excluded.security_epoch,
            mobile_key = COALESCE(excluded.mobile_key, platform_owner_identities.mobile_key)
          WHERE ${ADMIN_EXISTS_SQL}
        `)
        .bind(newIdentityId, snap.shopId, cleanGmail, snap.mobileKey, nextEpoch, nowMs, h, h),
    );
    const auditIdx = stmts.length;
    if (snap.shopId === shopId) {
      primaryAuditIdx = auditIdx;
    }
    stmts.push(
      controlDb
        .prepare(`
          INSERT INTO platform_owner_recovery_events(
            event_id, shop_id, action, actor_subject, previous_gmail, new_gmail,
            new_security_epoch, reason, created_at_ms
          )
          SELECT ?, ?, 'RECOVER_OWNER_GMAIL', f.subject, ?, ?, ?, ?, ? ${CURRENT_PLATFORM_ADMIN_FROM}
          RETURNING event_id
        `)
        .bind(eventId, snap.shopId, snap.previousGmail, cleanGmail, nextEpoch, reason.trim(), nowMs, h),
    );

    if (hasOverrideTable) {
      stmts.push(
        controlDb
          .prepare(`
            INSERT INTO platform_owner_recovery_overrides(
              shop_id, recovery_event_id, approved_email, issuer, subject, security_epoch, status, updated_at_ms
            )
            SELECT ?, ?, ?, NULL, NULL, ?, 'PENDING_REENROLL', ? ${CURRENT_PLATFORM_ADMIN_FROM}
              AND EXISTS(SELECT 1 FROM platform_shop_bindings WHERE shop_id = ?)
            ON CONFLICT(shop_id) DO UPDATE SET
              recovery_event_id = excluded.recovery_event_id,
              approved_email = excluded.approved_email,
              issuer = NULL,
              subject = NULL,
              security_epoch = excluded.security_epoch,
              status = 'PENDING_REENROLL',
              updated_at_ms = excluded.updated_at_ms
            WHERE ${ADMIN_EXISTS_SQL}
          `)
          .bind(snap.shopId, eventId, cleanGmail, nextEpoch, nowMs, h, snap.shopId, h),
      );
    }

    if (snap.hasApprovalRow) {
      stmts.push(
        controlDb
          .prepare(`
            UPDATE platform_owner_gmail_approvals
            SET email = ?, approved_by_subject = ?, approved_at_ms = ?
            WHERE shop_id = ? AND ${ADMIN_EXISTS_SQL}
          `)
          .bind(cleanGmail, admin.subject, nowMs, snap.shopId, h),
      );
    } else if (hasApprovalTable) {
      stmts.push(
        controlDb
          .prepare(`
            INSERT INTO platform_owner_gmail_approvals(shop_id, email, approved_by_subject, approved_at_ms)
            SELECT ?, ?, f.subject, ? ${CURRENT_PLATFORM_ADMIN_FROM}
              AND EXISTS(SELECT 1 FROM platform_shop_bindings WHERE shop_id = ?)
            ON CONFLICT(shop_id) DO UPDATE SET
              email = excluded.email,
              approved_by_subject = excluded.approved_by_subject,
              approved_at_ms = excluded.approved_at_ms
            WHERE ${ADMIN_EXISTS_SQL}
          `)
          .bind(snap.shopId, cleanGmail, nowMs, h, snap.shopId, h),
      );
    }
  }

  if (saasSyncMode === 'update-in-place' && ownerAccountId) {
    stmts.push(
      controlDb
        .prepare(`
          UPDATE saas_owner_accounts
          SET primary_email = ?, google_subject = NULL, updated_at_ms = ?
          WHERE owner_account_id = ? AND ${ADMIN_EXISTS_SQL}
        `)
        .bind(cleanGmail, nowMs, ownerAccountId, h),
    );
  } else if (saasSyncMode === 'detach-shop' && ownerAccountId) {
    const detachedOwnerAccountId = crypto.randomUUID();
    const cleanDisplayName = primarySnap.displayName.slice(0, 120);
    stmts.push(
      controlDb
        .prepare(`
          INSERT OR IGNORE INTO saas_owner_accounts(
            owner_account_id, primary_email, google_subject, display_name, created_at_ms, updated_at_ms
          )
          SELECT ?, ?, NULL, ?, ?, ? ${CURRENT_PLATFORM_ADMIN_FROM}
        `)
        .bind(detachedOwnerAccountId, cleanGmail, cleanDisplayName, nowMs, nowMs, h),
    );
    if (hasSaasSubscriptionsTable) {
      stmts.push(
        controlDb
          .prepare(`
            INSERT OR IGNORE INTO saas_subscriptions(
              owner_account_id, plan_code, status, starts_at_ms, ends_at_ms, grace_ends_at_ms, expiry_note, updated_at_ms
            )
            SELECT
              oa.owner_account_id,
              old_sub.plan_code,
              old_sub.status,
              old_sub.starts_at_ms,
              old_sub.ends_at_ms,
              old_sub.grace_ends_at_ms,
              old_sub.expiry_note,
              ?
            FROM saas_owner_accounts oa
            JOIN saas_subscriptions old_sub ON old_sub.owner_account_id = ?
            WHERE oa.primary_email = ?
              AND ${ADMIN_EXISTS_SQL}
          `)
          .bind(nowMs, ownerAccountId, cleanGmail, h),
        controlDb
          .prepare(`
            INSERT OR IGNORE INTO saas_subscriptions(
              owner_account_id, plan_code, status, starts_at_ms, ends_at_ms, grace_ends_at_ms, expiry_note, updated_at_ms
            )
            SELECT oa.owner_account_id, 'FREE', 'ACTIVE', ?, NULL, NULL, '', ?
            FROM saas_owner_accounts oa
            WHERE oa.primary_email = ?
              AND EXISTS(SELECT 1 FROM saas_plans WHERE code = 'FREE')
              AND ${ADMIN_EXISTS_SQL}
          `)
          .bind(nowMs, nowMs, cleanGmail, h),
      );
    }
    stmts.push(
      controlDb
        .prepare(`
          UPDATE saas_shop_billing_state
          SET owner_account_id = (
                SELECT oa.owner_account_id
                FROM saas_owner_accounts oa
                WHERE oa.primary_email = ?
                LIMIT 1
              ),
              updated_at_ms = ?
          WHERE shop_id = ?
            AND EXISTS(SELECT 1 FROM saas_owner_accounts WHERE primary_email = ?)
            AND ${ADMIN_EXISTS_SQL}
        `)
        .bind(cleanGmail, nowMs, shopId, cleanGmail, h),
    );
  }

  const results = await controlDb.batch<D1QueryResultLike>(stmts);
  if (!Array.isArray(results) || results.some((r) => r?.success !== true)) {
    return { status: 'unavailable' };
  }
  if (primaryAuditIdx < 0 || results[primaryAuditIdx]?.results?.length !== 1) return { status: 'denied' };

  let emailResult: Record<string, unknown> = { sent: false, skipped: true, provider: 'disabled' };
  const loginOrigin = String((env as OwnerWorkerEnv | null | undefined)?.OWNER_AUTH_ORIGIN || '');
  if (loginOrigin) {
    try {
      const template = buildAccountRecoveryEmail({
        businessName: primarySnap.displayName,
        newGmail: cleanGmail,
        loginOrigin,
      });
      emailResult = (await sendPlatformEmail(
        env as OwnerWorkerEnv,
        { to: cleanGmail, ...template },
        { fetchImpl },
      )) as unknown as Record<string, unknown>;
    } catch {
      emailResult = { sent: false, error: 'EMAIL_DISPATCH_ERROR' };
    }
  }

  const recoveredShopIds = targetSnapshots.map((s) => s.shopId);
  return {
    status: 'recovered',
    shopId,
    ...(applyToAllOwnerShops === true ? { recoveredShopIds } : {}),
    eventId: primaryEventId,
    previousGmail: primarySnap.previousGmail,
    newGmail: cleanGmail,
    securityEpoch: primaryNextEpoch,
    writeGrantFenced: Array.from(fencedByShop.values()).some(Boolean),
    subjectRotationArmed: hasOverrideTable,
    email: emailResult,
  };
}

/** Super Admin only: reads immutable owner recovery/freeze audit events. */
export async function listOwnerRecoveryEvents(
  controlDb: D1DatabaseLike | null | undefined,
  sessionToken: unknown,
  { shopId = null, limit = 50 }: ListRecoveryEventsOptions = {},
): Promise<RecoveryOperationResult> {
  if (typeof controlDb?.prepare !== 'function') return { status: 'unavailable' };
  const admin = await requireSuperAdmin(controlDb, sessionToken);
  if (!admin?.subject) return { status: 'denied' };

  const safeLimit =
    typeof limit === 'number' && Number.isSafeInteger(limit) && limit >= 1 && limit <= 200 ? limit : 50;
  const query =
    typeof shopId === 'string' && UUID_RE.test(shopId)
      ? controlDb
          .prepare(`
            SELECT event_id AS eventId, shop_id AS shopId, action, actor_subject AS actorSubject,
                   previous_gmail AS previousGmail, new_gmail AS newGmail,
                   new_security_epoch AS newSecurityEpoch, reason, created_at_ms AS createdAtMs
            FROM platform_owner_recovery_events
            WHERE shop_id = ?
            ORDER BY created_at_ms DESC LIMIT ?
          `)
          .bind(shopId, safeLimit)
      : controlDb
          .prepare(`
            SELECT event_id AS eventId, shop_id AS shopId, action, actor_subject AS actorSubject,
                   previous_gmail AS previousGmail, new_gmail AS newGmail,
                   new_security_epoch AS newSecurityEpoch, reason, created_at_ms AS createdAtMs
            FROM platform_owner_recovery_events
            ORDER BY created_at_ms DESC LIMIT ?
          `)
          .bind(safeLimit);

  const res = await query.all();
  return { status: 'ok', events: res?.results || [] };
}
