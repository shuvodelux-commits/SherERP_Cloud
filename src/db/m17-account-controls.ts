/**
 * M17-W1: Unified Trial, Paid & Demo Store Account Access Controls (Issue #1210).
 *
 * - Control D1 (`saas_shop_account_controls` from migration `0023`):
 *   Sign-in Block/Unblock, Suspend/Unsuspend, Force Sign-Out All Devices,
 *   Trial Extend (+days), and Expire Trial Now for Trial & Paid shops.
 * - Isolated Demo D1 (`DEMO_DB`: `demo_account_controls` + `demo_store_settings`):
 *   Block/Suspend/Unblock demo user (Gmail + BD mobile), Force Sign-Out,
 *   Unlock/Change Locked Category, Reset OTP Cooldown/Daily Limit, and Global Demo Pause.
 * - Every mutation writes an immutable audit row to Control D1 `saas_audit_log`.
 * - Every D1 handle is literally named `db` and directly awaited (M03 Run 2 D1 audit compliant).
 */
import type { D1DatabaseLike, D1PreparedStatementLike } from '../types/worker-env.js';
import {
  ensureDemoTables,
  normalizeDemoBdMobile,
  normalizeDemoCategory,
  normalizeDemoGmail,
} from '../auth/demo-access-gate.ts';
import { requirePlatformSaasAdmin } from './m14-saas-commerce.ts';
import { cleanText, isUuid, parseTimestampMs } from './m14-saas-validation.ts';

function parseBoundedInt(value: unknown, min: number, max: number): number | null {
  const n = typeof value === 'number' ? value : typeof value === 'string' && value.trim() ? Number(value) : NaN;
  if (!Number.isInteger(n) || n < min || n > max) return null;
  return n;
}

const DAY_MS = 86_400_000;
const VALID_SHOP_ACTIONS = new Set([
  'block_signin',
  'unblock_signin',
  'suspend',
  'unsuspend',
  'force_signout',
  'extend_trial',
  'expire_trial',
]);
const VALID_DEMO_ACTIONS = new Set([
  'block',
  'suspend',
  'unblock',
  'force_signout',
  'change_category',
  'reset_otp',
]);

export interface ShopAccountControlDto {
  readonly tableReady: boolean;
  readonly shopId: string;
  readonly signinBlocked: boolean;
  readonly signinBlockReason: string;
  readonly signinBlockedAtMs: number | null;
  readonly signinBlockedBy: string | null;
  readonly suspended: boolean;
  readonly suspendReason: string;
  readonly suspendedAtMs: number | null;
  readonly suspendedBy: string | null;
  readonly priorSubscriptionStatus: string | null;
  readonly sessionsRevokedBeforeMs: number;
  readonly updatedAtMs: number | null;
}

export interface DemoAccountDto {
  readonly canonicalGmail: string;
  readonly gmail: string;
  readonly mobileKey: string;
  readonly lockedCategory: string;
  readonly shopName: string;
  readonly ownerName: string;
  readonly verifiedAtMs: number | null;
  readonly lastVisitMs: number | null;
  readonly visitCount: number;
  readonly accessStatus: 'ACTIVE' | 'SUSPENDED' | 'BLOCKED';
  readonly controlReason: string;
  readonly sessionsRevokedBeforeMs: number;
  readonly otpResetAfterMs: number;
  readonly updatedBy: string | null;
  readonly controlUpdatedAtMs: number | null;
}

export interface DemoStoreSettingsDto {
  readonly paused: boolean;
  readonly pauseMessage: string;
  readonly updatedBy: string | null;
  readonly updatedAtMs: number | null;
}

interface RawShopAccountControlRow {
  readonly shop_id: string;
  readonly signin_blocked: number;
  readonly signin_block_reason: string;
  readonly signin_blocked_at_ms: number | null;
  readonly signin_blocked_by: string | null;
  readonly suspended: number;
  readonly suspend_reason: string;
  readonly suspended_at_ms: number | null;
  readonly suspended_by: string | null;
  readonly prior_subscription_status: string | null;
  readonly sessions_revoked_before_ms: number;
  readonly updated_at_ms: number;
}

interface RawShopTargetRow {
  readonly shop_id: string;
  readonly display_name: string;
  readonly owner_account_id: string | null;
  readonly plan_code: string | null;
  readonly subscription_status: string | null;
  readonly ends_at_ms: number | null;
}

interface RawDemoAccountJoinRow {
  readonly canonical_gmail: string;
  readonly gmail: string;
  readonly mobile_key: string;
  readonly locked_category: string;
  readonly shop_name: string;
  readonly owner_name: string;
  readonly verified_at_ms: number | null;
  readonly last_visit_ms: number | null;
  readonly visit_count: number | null;
  readonly access_status: string | null;
  readonly control_reason: string | null;
  readonly sessions_revoked_before_ms: number | null;
  readonly otp_reset_after_ms: number | null;
  readonly updated_by: string | null;
  readonly control_updated_at_ms: number | null;
}

interface RawDemoStoreSettingsRow {
  readonly paused: number;
  readonly pause_message: string;
  readonly updated_by: string | null;
  readonly updated_at_ms: number | null;
}

export async function hasShopAccountControlsTable(
  db: D1DatabaseLike | null | undefined,
): Promise<boolean> {
  if (!db || typeof db.prepare !== 'function') return false;
  try {
    const row = await db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'saas_shop_account_controls' LIMIT 1")
      .first<{ readonly name?: string }>();
    return row?.name === 'saas_shop_account_controls';
  } catch {
    return false;
  }
}

async function hasControlTableNamed(
  db: D1DatabaseLike,
  tableName: string,
): Promise<boolean> {
  try {
    const row = await db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ? LIMIT 1")
      .bind(tableName)
      .first<{ readonly name?: string }>();
    return row?.name === tableName;
  } catch {
    return false;
  }
}

function emptyShopControl(shopId: string, tableReady: boolean): ShopAccountControlDto {
  return {
    tableReady,
    shopId,
    signinBlocked: false,
    signinBlockReason: '',
    signinBlockedAtMs: null,
    signinBlockedBy: null,
    suspended: false,
    suspendReason: '',
    suspendedAtMs: null,
    suspendedBy: null,
    priorSubscriptionStatus: null,
    sessionsRevokedBeforeMs: 0,
    updatedAtMs: null,
  };
}

function mapShopControlRow(row: RawShopAccountControlRow): ShopAccountControlDto {
  return {
    tableReady: true,
    shopId: row.shop_id,
    signinBlocked: Number(row.signin_blocked) === 1,
    signinBlockReason: row.signin_block_reason || '',
    signinBlockedAtMs: row.signin_blocked_at_ms != null ? Number(row.signin_blocked_at_ms) : null,
    signinBlockedBy: row.signin_blocked_by || null,
    suspended: Number(row.suspended) === 1,
    suspendReason: row.suspend_reason || '',
    suspendedAtMs: row.suspended_at_ms != null ? Number(row.suspended_at_ms) : null,
    suspendedBy: row.suspended_by || null,
    priorSubscriptionStatus: row.prior_subscription_status || null,
    sessionsRevokedBeforeMs: Number(row.sessions_revoked_before_ms || 0),
    updatedAtMs: Number(row.updated_at_ms),
  };
}

export async function getShopAccountControlState(
  db: D1DatabaseLike | null | undefined,
  shopId: string,
): Promise<ShopAccountControlDto> {
  if (!db || typeof db.prepare !== 'function' || !isUuid(shopId)) {
    return emptyShopControl(shopId || '', false);
  }
  const ready = await hasShopAccountControlsTable(db);
  if (!ready) return emptyShopControl(shopId, false);
  const row = await db
    .prepare(`
      SELECT
        shop_id, signin_blocked, signin_block_reason, signin_blocked_at_ms, signin_blocked_by,
        suspended, suspend_reason, suspended_at_ms, suspended_by,
        prior_subscription_status, sessions_revoked_before_ms, updated_at_ms
      FROM saas_shop_account_controls
      WHERE shop_id = ?
      LIMIT 1
    `)
    .bind(shopId)
    .first<RawShopAccountControlRow>();
  return row ? mapShopControlRow(row) : emptyShopControl(shopId, true);
}

/**
 * Unified Trial & Paid Shop Account Control mutation.
 * Actions: block_signin, unblock_signin, suspend, unsuspend, force_signout, extend_trial, expire_trial.
 */
export async function applyShopAccountControl(
  db: D1DatabaseLike | null | undefined,
  sessionToken: unknown,
  {
    shopId,
    action,
    reason = '',
    days,
    nowMs = Date.now(),
  }: {
    readonly shopId?: unknown;
    readonly action?: unknown;
    readonly reason?: unknown;
    readonly days?: unknown;
    readonly nowMs?: number;
  } = {},
): Promise<Record<string, unknown>> {
  if (!db || typeof db.prepare !== 'function' || typeof db.batch !== 'function') {
    return { status: 'unavailable', code: 'CONTROL_DB_UNAVAILABLE', message: 'Control database unavailable.' };
  }
  const admin = await requirePlatformSaasAdmin(db, sessionToken);
  if (!admin) return { status: 'denied', code: 'UNAUTHENTICATED', message: 'Authentication required.' };

  if (!isUuid(shopId)) {
    return { status: 'invalid', code: 'INVALID_SHOP_ID', message: 'Valid shopId (UUID) is required.' };
  }
  const cleanAction = typeof action === 'string' ? action.trim().toLowerCase() : '';
  if (!VALID_SHOP_ACTIONS.has(cleanAction)) {
    return { status: 'invalid', code: 'INVALID_ACTION', message: `Unsupported account control action '${cleanAction}'.` };
  }
  const cleanReason = cleanText(reason, 0, 300) ?? '';
  const ts = parseTimestampMs(nowMs) ?? Date.now();

  const ready = await hasShopAccountControlsTable(db);
  if (!ready) {
    return {
      status: 'unavailable',
      code: 'ACCOUNT_CONTROLS_MIGRATION_REQUIRED',
      message: 'Migration 0023 (saas_shop_account_controls) must be applied first.',
    };
  }

  const target = await db
    .prepare(`
      SELECT r.shop_id, r.display_name, bs.owner_account_id, sub.plan_code, sub.status AS subscription_status, sub.ends_at_ms
      FROM platform_shop_reservations r
      LEFT JOIN saas_shop_billing_state bs ON bs.shop_id = r.shop_id
      LEFT JOIN saas_subscriptions sub ON sub.owner_account_id = bs.owner_account_id
      WHERE r.shop_id = ?
      LIMIT 1
    `)
    .bind(shopId)
    .first<RawShopTargetRow>();

  if (!target) {
    return { status: 'not-found', code: 'SHOP_NOT_FOUND', message: 'Shop not found.' };
  }

  const hasLifecycle = await hasControlTableNamed(db, 'saas_shop_lifecycle');
  if (hasLifecycle) {
    const lc = await db
      .prepare('SELECT state FROM saas_shop_lifecycle WHERE shop_id = ? LIMIT 1')
      .bind(shopId)
      .first<{ readonly state?: string }>();
    if (lc?.state === 'PURGED') {
      return {
        status: 'conflict',
        code: 'SHOP_ALREADY_PURGED',
        message: 'Cannot apply account controls to a permanently purged shop.',
      };
    }
  }

  const existing = await getShopAccountControlState(db, shopId);
  const stmts: D1PreparedStatementLike[] = [];
  let auditAction = '';
  const auditDetails: Record<string, unknown> = {
    action: cleanAction,
    shopId,
    businessName: target.display_name,
    reason: cleanReason,
  };

  if (cleanAction === 'block_signin') {
    const nextRevoked = Math.max(existing.sessionsRevokedBeforeMs, ts);
    stmts.push(
      db
        .prepare(`
          INSERT INTO saas_shop_account_controls(
            shop_id, signin_blocked, signin_block_reason, signin_blocked_at_ms, signin_blocked_by,
            suspended, suspend_reason, suspended_at_ms, suspended_by, prior_subscription_status,
            sessions_revoked_before_ms, updated_at_ms
          ) VALUES (?, 1, ?, ?, ?, 0, '', NULL, NULL, NULL, ?, ?)
          ON CONFLICT(shop_id) DO UPDATE SET
            signin_blocked = 1,
            signin_block_reason = excluded.signin_block_reason,
            signin_blocked_at_ms = excluded.signin_blocked_at_ms,
            signin_blocked_by = excluded.signin_blocked_by,
            sessions_revoked_before_ms = MAX(saas_shop_account_controls.sessions_revoked_before_ms, excluded.sessions_revoked_before_ms),
            updated_at_ms = excluded.updated_at_ms
        `)
        .bind(shopId, cleanReason, ts, admin.subject, nextRevoked, ts),
      db.prepare('DELETE FROM platform_shop_owner_sessions WHERE shop_id = ?').bind(shopId),
    );
    auditAction = 'SHOP_SIGNIN_BLOCKED';
  } else if (cleanAction === 'unblock_signin') {
    stmts.push(
      db
        .prepare(`
          INSERT INTO saas_shop_account_controls(
            shop_id, signin_blocked, signin_block_reason, signin_blocked_at_ms, signin_blocked_by,
            suspended, suspend_reason, suspended_at_ms, suspended_by, prior_subscription_status,
            sessions_revoked_before_ms, updated_at_ms
          ) VALUES (?, 0, '', NULL, NULL, 0, '', NULL, NULL, NULL, 0, ?)
          ON CONFLICT(shop_id) DO UPDATE SET
            signin_blocked = 0,
            signin_block_reason = '',
            updated_at_ms = excluded.updated_at_ms
        `)
        .bind(shopId, ts),
    );
    auditAction = 'SHOP_SIGNIN_UNBLOCKED';
  } else if (cleanAction === 'suspend') {
    const currentSub = target.subscription_status || 'TRIAL';
    const priorStatus =
      currentSub !== 'SUSPENDED'
        ? currentSub
        : existing.priorSubscriptionStatus || (target.plan_code && target.plan_code !== 'FREE' ? 'ACTIVE' : 'TRIAL');
    stmts.push(
      db
        .prepare(`
          INSERT INTO saas_shop_account_controls(
            shop_id, signin_blocked, signin_block_reason, signin_blocked_at_ms, signin_blocked_by,
            suspended, suspend_reason, suspended_at_ms, suspended_by, prior_subscription_status,
            sessions_revoked_before_ms, updated_at_ms
          ) VALUES (?, 0, '', NULL, NULL, 1, ?, ?, ?, ?, 0, ?)
          ON CONFLICT(shop_id) DO UPDATE SET
            suspended = 1,
            suspend_reason = excluded.suspend_reason,
            suspended_at_ms = excluded.suspended_at_ms,
            suspended_by = excluded.suspended_by,
            prior_subscription_status = COALESCE(saas_shop_account_controls.prior_subscription_status, excluded.prior_subscription_status),
            updated_at_ms = excluded.updated_at_ms
        `)
        .bind(shopId, cleanReason, ts, admin.subject, priorStatus, ts),
    );
    if (target.owner_account_id) {
      stmts.push(
        db
          .prepare("UPDATE saas_subscriptions SET status = 'SUSPENDED', expiry_note = ?, updated_at_ms = ? WHERE owner_account_id = ?")
          .bind(cleanReason || 'Suspended by platform admin', ts, target.owner_account_id),
      );
    }
    auditDetails.previousSubscriptionStatus = currentSub;
    auditAction = 'SHOP_SUSPENDED';
  } else if (cleanAction === 'unsuspend') {
    const restoredStatus =
      existing.priorSubscriptionStatus && existing.priorSubscriptionStatus !== 'SUSPENDED'
        ? existing.priorSubscriptionStatus
        : target.plan_code && target.plan_code !== 'FREE'
          ? 'ACTIVE'
          : 'TRIAL';
    stmts.push(
      db
        .prepare(`
          INSERT INTO saas_shop_account_controls(
            shop_id, signin_blocked, signin_block_reason, signin_blocked_at_ms, signin_blocked_by,
            suspended, suspend_reason, suspended_at_ms, suspended_by, prior_subscription_status,
            sessions_revoked_before_ms, updated_at_ms
          ) VALUES (?, 0, '', NULL, NULL, 0, '', NULL, NULL, NULL, 0, ?)
          ON CONFLICT(shop_id) DO UPDATE SET
            suspended = 0,
            suspend_reason = '',
            prior_subscription_status = NULL,
            updated_at_ms = excluded.updated_at_ms
        `)
        .bind(shopId, ts),
    );
    if (target.owner_account_id) {
      stmts.push(
        db
          .prepare("UPDATE saas_subscriptions SET status = ?, expiry_note = '', updated_at_ms = ? WHERE owner_account_id = ? AND status = 'SUSPENDED'")
          .bind(restoredStatus, ts, target.owner_account_id),
      );
    }
    auditDetails.restoredSubscriptionStatus = restoredStatus;
    auditAction = 'SHOP_UNSUSPENDED';
  } else if (cleanAction === 'force_signout') {
    const nextRevoked = Math.max(existing.sessionsRevokedBeforeMs, ts);
    stmts.push(
      db
        .prepare(`
          INSERT INTO saas_shop_account_controls(
            shop_id, signin_blocked, signin_block_reason, signin_blocked_at_ms, signin_blocked_by,
            suspended, suspend_reason, suspended_at_ms, suspended_by, prior_subscription_status,
            sessions_revoked_before_ms, updated_at_ms
          ) VALUES (?, 0, '', NULL, NULL, 0, '', NULL, NULL, NULL, ?, ?)
          ON CONFLICT(shop_id) DO UPDATE SET
            sessions_revoked_before_ms = MAX(saas_shop_account_controls.sessions_revoked_before_ms, excluded.sessions_revoked_before_ms),
            updated_at_ms = excluded.updated_at_ms
        `)
        .bind(shopId, nextRevoked, ts),
      db.prepare('DELETE FROM platform_shop_owner_sessions WHERE shop_id = ?').bind(shopId),
    );
    auditDetails.sessionsRevokedBeforeMs = nextRevoked;
    auditAction = 'SHOP_SESSIONS_REVOKED';
  } else if (cleanAction === 'extend_trial') {
    const safeDays = parseBoundedInt(days, 1, 90);
    if (!safeDays) {
      return { status: 'invalid', code: 'INVALID_TRIAL_DAYS', message: 'days must be an integer between 1 and 90.' };
    }
    if (!target.owner_account_id) {
      return { status: 'conflict', code: 'SUBSCRIPTION_NOT_FOUND', message: 'Shop has no SaaS subscription record yet.' };
    }
    const baseMs = Math.max(ts, Number(target.ends_at_ms || 0));
    const nextEndsAtMs = baseMs + safeDays * DAY_MS;
    const currentSub = target.subscription_status || 'TRIAL';
    const nextStatus =
      currentSub === 'EXPIRED' || currentSub === 'GRACE' || currentSub === 'PAST_DUE' || currentSub === 'TRIAL'
        ? 'TRIAL'
        : currentSub;
    stmts.push(
      db
        .prepare(`
          UPDATE saas_subscriptions
          SET status = ?, ends_at_ms = ?, grace_ends_at_ms = NULL, expiry_note = ?, updated_at_ms = ?
          WHERE owner_account_id = ?
        `)
        .bind(nextStatus, nextEndsAtMs, cleanReason || `Trial extended by +${safeDays}d`, ts, target.owner_account_id),
    );
    auditDetails.daysAdded = safeDays;
    auditDetails.nextEndsAtMs = nextEndsAtMs;
    auditDetails.nextStatus = nextStatus;
    auditAction = 'SHOP_TRIAL_EXTENDED';
  } else if (cleanAction === 'expire_trial') {
    if (!target.owner_account_id) {
      return { status: 'conflict', code: 'SUBSCRIPTION_NOT_FOUND', message: 'Shop has no SaaS subscription record yet.' };
    }
    const expiredAtMs = ts - 1;
    stmts.push(
      db
        .prepare(`
          UPDATE saas_subscriptions
          SET status = 'EXPIRED', ends_at_ms = ?, grace_ends_at_ms = NULL, expiry_note = ?, updated_at_ms = ?
          WHERE owner_account_id = ?
        `)
        .bind(expiredAtMs, cleanReason || 'Trial expired by platform admin', ts, target.owner_account_id),
    );
    auditDetails.expiredAtMs = expiredAtMs;
    auditAction = 'SHOP_TRIAL_EXPIRED';
  }

  stmts.push(
    db
      .prepare(`
        INSERT INTO saas_audit_log(
          id, actor_type, actor_id, owner_account_id, shop_id, action, target_type, target_id, details_json, created_at_ms
        ) VALUES (?, 'ADMIN', ?, ?, ?, ?, 'SHOP_ACCOUNT_CONTROL', ?, ?, ?)
      `)
      .bind(
        crypto.randomUUID(),
        admin.subject,
        target.owner_account_id || null,
        shopId,
        auditAction,
        shopId,
        JSON.stringify(auditDetails),
        ts,
      ),
  );

  await db.batch(stmts);
  const updatedControl = await getShopAccountControlState(db, shopId);
  return {
    status: 'ok',
    shopId,
    action: cleanAction,
    accountControl: updatedControl,
  };
}

// --- Demo Store Account Controls (Isolated DEMO_DB helpers using literal `db` identifier) ---

async function readDemoAccountsFromDemoDb(
  db: D1DatabaseLike,
  {
    search = '',
    statusFilter = 'ALL',
    limit = 100,
  }: { readonly search?: string; readonly statusFilter?: string; readonly limit?: number },
): Promise<{
  readonly storeSettings: DemoStoreSettingsDto;
  readonly accounts: readonly DemoAccountDto[];
  readonly summary: {
    readonly total: number;
    readonly active: number;
    readonly suspended: number;
    readonly blocked: number;
  };
}> {
  await ensureDemoTables(db);
  const settingsRow = await db
    .prepare('SELECT paused, pause_message, updated_by, updated_at_ms FROM demo_store_settings WHERE singleton = 1 LIMIT 1')
    .first<RawDemoStoreSettingsRow>();
  const storeSettings: DemoStoreSettingsDto = {
    paused: Number(settingsRow?.paused ?? 0) === 1,
    pauseMessage: settingsRow?.pause_message || '',
    updatedBy: settingsRow?.updated_by || null,
    updatedAtMs: settingsRow?.updated_at_ms != null ? Number(settingsRow.updated_at_ms) : null,
  };

  const rowsRes = await db
    .prepare(`
      SELECT
        l.canonical_gmail,
        l.gmail,
        l.mobile_key,
        l.locked_category,
        l.shop_name,
        l.owner_name,
        l.verified_at_ms,
        l.last_visit_ms,
        l.visit_count,
        COALESCE(c.status, 'ACTIVE') AS access_status,
        COALESCE(c.reason, '') AS control_reason,
        COALESCE(c.sessions_revoked_before_ms, 0) AS sessions_revoked_before_ms,
        COALESCE(c.otp_reset_after_ms, 0) AS otp_reset_after_ms,
        c.updated_by,
        c.updated_at_ms AS control_updated_at_ms
      FROM demo_access_leads l
      LEFT JOIN demo_account_controls c ON c.canonical_gmail = l.canonical_gmail
      ORDER BY l.last_visit_ms DESC
      LIMIT ?
    `)
    .bind(limit)
    .all<RawDemoAccountJoinRow>();

  const allMapped: DemoAccountDto[] = (rowsRes.results || []).map((r) => ({
    canonicalGmail: r.canonical_gmail,
    gmail: r.gmail,
    mobileKey: r.mobile_key,
    lockedCategory: r.locked_category,
    shopName: r.shop_name,
    ownerName: r.owner_name || '',
    verifiedAtMs: r.verified_at_ms != null ? Number(r.verified_at_ms) : null,
    lastVisitMs: r.last_visit_ms != null ? Number(r.last_visit_ms) : null,
    visitCount: Number(r.visit_count || 0),
    accessStatus:
      r.access_status === 'BLOCKED'
        ? 'BLOCKED'
        : r.access_status === 'SUSPENDED'
          ? 'SUSPENDED'
          : 'ACTIVE',
    controlReason: r.control_reason || '',
    sessionsRevokedBeforeMs: Number(r.sessions_revoked_before_ms || 0),
    otpResetAfterMs: Number(r.otp_reset_after_ms || 0),
    updatedBy: r.updated_by || null,
    controlUpdatedAtMs: r.control_updated_at_ms != null ? Number(r.control_updated_at_ms) : null,
  }));

  const summary = {
    total: allMapped.length,
    active: allMapped.filter((a) => a.accessStatus === 'ACTIVE').length,
    suspended: allMapped.filter((a) => a.accessStatus === 'SUSPENDED').length,
    blocked: allMapped.filter((a) => a.accessStatus === 'BLOCKED').length,
  };

  const q = search.trim().toLowerCase();
  const f = statusFilter.trim().toUpperCase();
  const filtered = allMapped.filter((a) => {
    if (f && f !== 'ALL') {
      if (f === 'BLOCKED_OR_SUSPENDED') {
        if (a.accessStatus !== 'BLOCKED' && a.accessStatus !== 'SUSPENDED') return false;
      } else if (a.accessStatus !== f) {
        return false;
      }
    }
    if (!q) return true;
    return (
      a.gmail.toLowerCase().includes(q) ||
      a.canonicalGmail.toLowerCase().includes(q) ||
      a.mobileKey.includes(q) ||
      a.shopName.toLowerCase().includes(q) ||
      a.ownerName.toLowerCase().includes(q) ||
      a.lockedCategory.toLowerCase().includes(q)
    );
  });

  return { storeSettings, accounts: filtered, summary };
}

async function mutateDemoAccountInDemoDb(
  db: D1DatabaseLike,
  {
    canonicalGmail,
    mobileKey,
    action,
    reason,
    newCategory,
    actorSubject,
    ts,
  }: {
    readonly canonicalGmail: string;
    readonly mobileKey: string;
    readonly action: string;
    readonly reason: string;
    readonly newCategory: string | null;
    readonly actorSubject: string;
    readonly ts: number;
  },
): Promise<{ readonly ok: true; readonly account: DemoAccountDto } | { readonly ok: false; readonly status: 'not-found' | 'invalid'; readonly code: string; readonly message: string }> {
  await ensureDemoTables(db);
  const lead = await db
    .prepare(`
      SELECT canonical_gmail, gmail, mobile_key, locked_category, shop_name, owner_name,
             verified_at_ms, last_visit_ms, visit_count
      FROM demo_access_leads
      WHERE canonical_gmail = ?
      LIMIT 1
    `)
    .bind(canonicalGmail)
    .first<{
      readonly canonical_gmail: string;
      readonly gmail: string;
      readonly mobile_key: string;
      readonly locked_category: string;
      readonly shop_name: string;
      readonly owner_name: string;
      readonly verified_at_ms: number;
      readonly last_visit_ms: number;
      readonly visit_count: number;
    }>();

  if (action === 'change_category' && !lead) {
    return { ok: false, status: 'not-found', code: 'DEMO_ACCOUNT_NOT_FOUND', message: 'Demo account not found.' };
  }

  const effectiveMobile = lead?.mobile_key || mobileKey || '';
  const prevCtrl = await db
    .prepare(`
      SELECT status, reason, sessions_revoked_before_ms, otp_reset_after_ms
      FROM demo_account_controls
      WHERE canonical_gmail = ?
      LIMIT 1
    `)
    .bind(canonicalGmail)
    .first<{
      readonly status: 'ACTIVE' | 'SUSPENDED' | 'BLOCKED';
      readonly reason: string;
      readonly sessions_revoked_before_ms: number;
      readonly otp_reset_after_ms: number;
    }>();

  let nextStatus: 'ACTIVE' | 'SUSPENDED' | 'BLOCKED' = prevCtrl?.status || 'ACTIVE';
  let nextReason = prevCtrl?.reason || '';
  let nextRevokedBefore = Number(prevCtrl?.sessions_revoked_before_ms || 0);
  let nextOtpResetAfter = Number(prevCtrl?.otp_reset_after_ms || 0);

  if (action === 'block') {
    nextStatus = 'BLOCKED';
    nextReason = reason;
    nextRevokedBefore = Math.max(nextRevokedBefore, ts);
  } else if (action === 'suspend') {
    nextStatus = 'SUSPENDED';
    nextReason = reason;
    nextRevokedBefore = Math.max(nextRevokedBefore, ts);
  } else if (action === 'unblock') {
    nextStatus = 'ACTIVE';
    nextReason = '';
  } else if (action === 'force_signout') {
    nextRevokedBefore = Math.max(nextRevokedBefore, ts);
  } else if (action === 'reset_otp') {
    nextOtpResetAfter = Math.max(nextOtpResetAfter, ts);
  }

  if (action === 'change_category' && newCategory && lead) {
    await db
      .prepare('UPDATE demo_access_leads SET locked_category = ? WHERE canonical_gmail = ?')
      .bind(newCategory, canonicalGmail)
      .run();
  }

  await db
    .prepare(`
      INSERT INTO demo_account_controls(
        canonical_gmail, mobile_key, status, reason, sessions_revoked_before_ms, otp_reset_after_ms, updated_by, updated_at_ms
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(canonical_gmail) DO UPDATE SET
        mobile_key = CASE WHEN length(excluded.mobile_key) = 11 THEN excluded.mobile_key ELSE demo_account_controls.mobile_key END,
        status = excluded.status,
        reason = excluded.reason,
        sessions_revoked_before_ms = excluded.sessions_revoked_before_ms,
        otp_reset_after_ms = excluded.otp_reset_after_ms,
        updated_by = excluded.updated_by,
        updated_at_ms = excluded.updated_at_ms
    `)
    .bind(canonicalGmail, effectiveMobile, nextStatus, nextReason, nextRevokedBefore, nextOtpResetAfter, actorSubject, ts)
    .run();

  return {
    ok: true,
    account: {
      canonicalGmail,
      gmail: lead?.gmail || canonicalGmail,
      mobileKey: effectiveMobile,
      lockedCategory: (action === 'change_category' && newCategory) ? newCategory : (lead?.locked_category || ''),
      shopName: lead?.shop_name || '',
      ownerName: lead?.owner_name || '',
      verifiedAtMs: lead?.verified_at_ms != null ? Number(lead.verified_at_ms) : null,
      lastVisitMs: lead?.last_visit_ms != null ? Number(lead.last_visit_ms) : null,
      visitCount: Number(lead?.visit_count || 0),
      accessStatus: nextStatus,
      controlReason: nextReason,
      sessionsRevokedBeforeMs: nextRevokedBefore,
      otpResetAfterMs: nextOtpResetAfter,
      updatedBy: actorSubject,
      controlUpdatedAtMs: ts,
    },
  };
}

async function writeDemoGlobalPauseInDemoDb(
  db: D1DatabaseLike,
  {
    paused,
    pauseMessage,
    actorSubject,
    ts,
  }: { readonly paused: boolean; readonly pauseMessage: string; readonly actorSubject: string; readonly ts: number },
): Promise<DemoStoreSettingsDto> {
  await ensureDemoTables(db);
  await db
    .prepare(`
      INSERT INTO demo_store_settings(singleton, paused, pause_message, updated_by, updated_at_ms)
      VALUES (1, ?, ?, ?, ?)
      ON CONFLICT(singleton) DO UPDATE SET
        paused = excluded.paused,
        pause_message = excluded.pause_message,
        updated_by = excluded.updated_by,
        updated_at_ms = excluded.updated_at_ms
    `)
    .bind(paused ? 1 : 0, pauseMessage, actorSubject, ts)
    .run();
  return {
    paused,
    pauseMessage,
    updatedBy: actorSubject,
    updatedAtMs: ts,
  };
}

export async function listDemoAccountsWithControls(
  db: D1DatabaseLike | null | undefined,
  demoDb: D1DatabaseLike | null | undefined,
  sessionToken: unknown,
  {
    search = '',
    statusFilter = 'ALL',
    limit = 100,
  }: { readonly search?: unknown; readonly statusFilter?: unknown; readonly limit?: unknown } = {},
): Promise<Record<string, unknown>> {
  if (!db || typeof db.prepare !== 'function') {
    return { status: 'unavailable', code: 'CONTROL_DB_UNAVAILABLE', message: 'Control database unavailable.' };
  }
  const admin = await requirePlatformSaasAdmin(db, sessionToken);
  if (!admin) return { status: 'denied', code: 'UNAUTHENTICATED', message: 'Authentication required.' };

  if (!demoDb || typeof demoDb.prepare !== 'function') {
    return {
      status: 'ok',
      demoDbConnected: false,
      storeSettings: { paused: false, pauseMessage: '', updatedBy: null, updatedAtMs: null },
      summary: { total: 0, active: 0, suspended: 0, blocked: 0 },
      accounts: [],
    };
  }

  const cleanSearch = cleanText(search, 0, 120) ?? '';
  const cleanStatus = typeof statusFilter === 'string' ? statusFilter.trim().toUpperCase() : 'ALL';
  const safeLimit = parseBoundedInt(limit, 1, 200) ?? 100;
  const result = await readDemoAccountsFromDemoDb(demoDb, {
    search: cleanSearch,
    statusFilter: cleanStatus,
    limit: safeLimit,
  });
  return {
    status: 'ok',
    demoDbConnected: true,
    ...result,
  };
}

export async function applyDemoAccountControl(
  db: D1DatabaseLike | null | undefined,
  demoDb: D1DatabaseLike | null | undefined,
  sessionToken: unknown,
  {
    canonicalGmail,
    mobileKey = '',
    action,
    reason = '',
    newCategory,
    nowMs = Date.now(),
  }: {
    readonly canonicalGmail?: unknown;
    readonly mobileKey?: unknown;
    readonly action?: unknown;
    readonly reason?: unknown;
    readonly newCategory?: unknown;
    readonly nowMs?: number;
  } = {},
): Promise<Record<string, unknown>> {
  if (!db || typeof db.prepare !== 'function') {
    return { status: 'unavailable', code: 'CONTROL_DB_UNAVAILABLE', message: 'Control database unavailable.' };
  }
  const admin = await requirePlatformSaasAdmin(db, sessionToken);
  if (!admin) return { status: 'denied', code: 'UNAUTHENTICATED', message: 'Authentication required.' };

  if (!demoDb || typeof demoDb.prepare !== 'function') {
    return { status: 'unavailable', code: 'DEMO_DB_UNBOUND', message: 'Demo database (DEMO_DB) is not bound on this Worker.' };
  }

  const parsedGmail = normalizeDemoGmail(canonicalGmail);
  if (!parsedGmail) {
    return { status: 'invalid', code: 'INVALID_GMAIL', message: 'Valid @gmail.com address is required.' };
  }
  const cleanAction = typeof action === 'string' ? action.trim().toLowerCase() : '';
  if (!VALID_DEMO_ACTIONS.has(cleanAction)) {
    return { status: 'invalid', code: 'INVALID_ACTION', message: `Unsupported demo control action '${cleanAction}'.` };
  }
  const safeCategory = cleanAction === 'change_category' ? normalizeDemoCategory(newCategory) : null;
  if (cleanAction === 'change_category' && !safeCategory) {
    return { status: 'invalid', code: 'INVALID_CATEGORY', message: 'Valid newCategory is required for change_category.' };
  }
  const safeMobile = mobileKey ? (normalizeDemoBdMobile(mobileKey) || '') : '';
  const cleanReason = cleanText(reason, 0, 300) ?? '';
  const ts = parseTimestampMs(nowMs) ?? Date.now();

  const mutated = await mutateDemoAccountInDemoDb(demoDb, {
    canonicalGmail: parsedGmail.canonicalGmail,
    mobileKey: safeMobile,
    action: cleanAction,
    reason: cleanReason,
    newCategory: safeCategory,
    actorSubject: admin.subject,
    ts,
  });
  if (!mutated.ok) {
    return { status: mutated.status, code: mutated.code, message: mutated.message };
  }

  const actionMap: Readonly<Record<string, string>> = {
    block: 'DEMO_ACCOUNT_BLOCKED',
    suspend: 'DEMO_ACCOUNT_SUSPENDED',
    unblock: 'DEMO_ACCOUNT_UNBLOCKED',
    force_signout: 'DEMO_ACCOUNT_FORCE_SIGNOUT',
    change_category: 'DEMO_ACCOUNT_CATEGORY_CHANGED',
    reset_otp: 'DEMO_ACCOUNT_OTP_RESET',
  };

  await db
    .prepare(`
      INSERT INTO saas_audit_log(
        id, actor_type, actor_id, owner_account_id, shop_id, action, target_type, target_id, details_json, created_at_ms
      ) VALUES (?, 'ADMIN', ?, NULL, NULL, ?, 'DEMO_ACCOUNT', ?, ?, ?)
    `)
    .bind(
      crypto.randomUUID(),
      admin.subject,
      actionMap[cleanAction] || 'DEMO_ACCOUNT_UPDATED',
      parsedGmail.canonicalGmail,
      JSON.stringify({
        canonicalGmail: parsedGmail.canonicalGmail,
        action: cleanAction,
        reason: cleanReason,
        ...(safeCategory ? { newCategory: safeCategory } : {}),
      }),
      ts,
    )
    .run();

  return {
    status: 'ok',
    action: cleanAction,
    account: mutated.account,
  };
}

export async function setDemoStoreGlobalPause(
  db: D1DatabaseLike | null | undefined,
  demoDb: D1DatabaseLike | null | undefined,
  sessionToken: unknown,
  {
    paused,
    pauseMessage = '',
    nowMs = Date.now(),
  }: { readonly paused?: unknown; readonly pauseMessage?: unknown; readonly nowMs?: number } = {},
): Promise<Record<string, unknown>> {
  if (!db || typeof db.prepare !== 'function') {
    return { status: 'unavailable', code: 'CONTROL_DB_UNAVAILABLE', message: 'Control database unavailable.' };
  }
  const admin = await requirePlatformSaasAdmin(db, sessionToken);
  if (!admin) return { status: 'denied', code: 'UNAUTHENTICATED', message: 'Authentication required.' };
  if (!demoDb || typeof demoDb.prepare !== 'function') {
    return { status: 'unavailable', code: 'DEMO_DB_UNBOUND', message: 'Demo database (DEMO_DB) is not bound on this Worker.' };
  }
  if (typeof paused !== 'boolean') {
    return { status: 'invalid', code: 'INVALID_PAUSE_VALUE', message: 'paused must be a boolean.' };
  }
  const cleanMsg = cleanText(pauseMessage, 0, 300) ?? '';
  const ts = parseTimestampMs(nowMs) ?? Date.now();

  const storeSettings = await writeDemoGlobalPauseInDemoDb(demoDb, {
    paused,
    pauseMessage: cleanMsg,
    actorSubject: admin.subject,
    ts,
  });

  await db
    .prepare(`
      INSERT INTO saas_audit_log(
        id, actor_type, actor_id, owner_account_id, shop_id, action, target_type, target_id, details_json, created_at_ms
      ) VALUES (?, 'ADMIN', ?, NULL, NULL, ?, 'DEMO_STORE', 'hisabiq-demo', ?, ?)
    `)
    .bind(
      crypto.randomUUID(),
      admin.subject,
      paused ? 'DEMO_STORE_PAUSED' : 'DEMO_STORE_RESUMED',
      JSON.stringify({ paused, pauseMessage: cleanMsg }),
      ts,
    )
    .run();

  return { status: 'ok', storeSettings };
}
