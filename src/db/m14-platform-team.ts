/**
 * M14-W7: Control D1 Multi-Staff Admin Team & Roles Adapter (Issue #1182).
 *
 * Backed by Control D1 migration `0021_platform_admin_team.sql`:
 * - `platform_staff` (encrypted per-staff TOTP, monotonic `factor_version`, zero SQL DELETE)
 * - `platform_staff_assignments` (KISS 5-role RBAC + SQL last-Super-Admin triggers)
 * - `platform_staff_invitations` (single-use hashed tokens + pending encrypted TOTP)
 * - `platform_staff_sessions` (individual opaque hashed sessions + monotonic `otp_step`)
 * - `platform_staff_login_attempts` (bounded 5/60s throttling)
 *
 * Security invariants:
 * - Zero SQL `DELETE` / `DROP` / `TRUNCATE` statements.
 * - Cross-surface TOTP anti-replay with deterministic `deriveAdminTotpStepAuditUuid` PK fencing.
 * - Every dependent batch statement checks the exact `saas_audit_log` action + target_id sentinel
 *   (no phantom mutations on denied replay batches).
 * - Every D1 handle is literally named `db` and awaited directly (M03 Run 2 gate compliant).
 */
import type { D1DatabaseLike, D1QueryResultLike } from '../types/worker-env.js';
import { matchingStep } from '../auth/platform-superadmin-session.ts';
import { readBrowserAdminFactorRecord } from '../auth/browser-first-admin-setup.ts';
import { deriveAdminTotpStepAuditUuid } from './m14-saas-support.ts';
import { cleanText, isUniqueConstraintError, isUuid } from './m14-saas-validation.ts';
import {
  STAFF_INVITE_TTL_MS,
  STAFF_SESSION_MS,
  buildTotpOtpauthUri,
  createOpaqueStaffInviteToken,
  decryptStaffTotpSecret,
  encryptStaffTotpSecret,
  generateStaffTotpSecretHex,
  isValidRoleCode,
  normalizeStaffEmail,
  parseStaffKekConfig,
  verifyStaffGoogleIdToken,
  type PlatformAdminPrincipal,
  type PlatformStaffRoleCode,
  type PlatformStaffStatus,
  type TeamTotpEnvView,
} from '../auth/platform-staff-auth.ts';
import { createOpaqueSessionToken, hashOpaqueSessionToken } from '../auth/session-token.ts';

const STEP_MS = 30_000;
const ATTEMPT_WINDOW_MS = 60_000;
const MAX_ATTEMPTS = 5;
const NOW_SQL = "CAST(unixepoch('subsec') * 1000 AS INTEGER)";
const TEAM_TOTP_ACTIONS_SQL =
  "'SUPPORT_CONFIG_EDIT', 'TEAM_STAFF_INVITE', 'TEAM_ROLE_UPDATE', 'TEAM_STATUS_UPDATE', 'TEAM_TOTP_RESET', 'TEAM_STAFF_ENROLL'";

const VALID_STATUS_SET: ReadonlySet<string> = new Set(['INVITED', 'ACTIVE', 'SUSPENDED', 'REVOKED']);
const VALID_MUTATION_STATUS_SET: ReadonlySet<string> = new Set(['ACTIVE', 'SUSPENDED', 'REVOKED']);

interface RawStaffRow {
  readonly staff_id: string;
  readonly email: string;
  readonly display_name: string;
  readonly role_code: PlatformStaffRoleCode;
  readonly status: PlatformStaffStatus;
  readonly totp_enrolled_at_ms: number | null;
  readonly factor_version: number;
  readonly active_session_count: number;
  readonly invited_by_subject: string;
  readonly last_active_at_ms: number | null;
  readonly created_at_ms: number;
  readonly updated_at_ms: number;
}

interface RawStaffCryptoRow {
  readonly staff_id: string;
  readonly email: string;
  readonly display_name: string;
  readonly google_issuer: string | null;
  readonly google_subject: string | null;
  readonly status: PlatformStaffStatus;
  readonly totp_ciphertext: string | null;
  readonly totp_iv: string | null;
  readonly totp_kek_version: number | null;
  readonly totp_enrolled_at_ms: number | null;
  readonly factor_version: number;
  readonly role_code: PlatformStaffRoleCode | null;
}

interface RawChallengeRow {
  readonly nonce: string;
}

interface RawInviteJoinRow {
  readonly invite_hash: string;
  readonly staff_id: string;
  readonly purpose: 'INITIAL_ENROLL' | 'TOTP_RESET';
  readonly pending_binding_hash: string | null;
  readonly pending_google_issuer: string | null;
  readonly pending_google_subject: string | null;
  readonly pending_totp_ciphertext: string | null;
  readonly pending_totp_iv: string | null;
  readonly pending_totp_kek_version: number | null;
  readonly email: string;
  readonly display_name: string;
  readonly google_issuer: string | null;
  readonly google_subject: string | null;
  readonly status: PlatformStaffStatus;
  readonly factor_version: number;
}

export interface PlatformStaffMemberDto {
  readonly staffId: string;
  readonly email: string;
  readonly displayName: string;
  readonly roleCode: PlatformStaffRoleCode;
  readonly status: PlatformStaffStatus;
  readonly totpEnrolled: boolean;
  readonly totpEnrolledAtMs: number | null;
  readonly factorVersion: number;
  readonly activeSessionCount: number;
  readonly invitedBySubject: string;
  readonly lastActiveAtMs: number | null;
  readonly createdAtMs: number;
  readonly updatedAtMs: number;
}

function mapStaffRow(row: RawStaffRow): PlatformStaffMemberDto {
  return {
    staffId: row.staff_id,
    email: row.email,
    displayName: row.display_name,
    roleCode: row.role_code,
    status: row.status,
    totpEnrolled: row.totp_enrolled_at_ms !== null,
    totpEnrolledAtMs: row.totp_enrolled_at_ms,
    factorVersion: Number(row.factor_version) || 1,
    activeSessionCount: Number(row.active_session_count) || 0,
    invitedBySubject: row.invited_by_subject,
    lastActiveAtMs: row.last_active_at_ms,
    createdAtMs: Number(row.created_at_ms),
    updatedAtMs: Number(row.updated_at_ms),
  };
}

function isLastSuperAdminError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return msg.includes('LAST_SUPER_ADMIN_PROTECTED');
}

function isRootCollisionError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return msg.includes('duplicate founding root superadmin');
}

function isOtpStepUniqueError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return msg.includes('idx_platform_staff_sessions_staff_otp_step') || msg.includes('UNIQUE constraint failed');
}

async function recordAndCheckLoginAttempt(
  db: D1DatabaseLike,
  {
    bindingHash,
    staffId,
    surface,
    nowMs,
  }: {
    readonly bindingHash: string;
    readonly staffId: string | null;
    readonly surface: 'ENROLL' | 'LOGIN' | 'STEP_UP';
    readonly nowMs: number;
  },
): Promise<boolean> {
  const windowStart = nowMs - ATTEMPT_WINDOW_MS;
  const countRow = staffId
    ? await db
        .prepare(`
          SELECT COUNT(*) AS cnt
          FROM platform_staff_login_attempts
          WHERE attempted_at_ms > ?
            AND (binding_hash = ? OR staff_id = ?)
        `)
        .bind(windowStart, bindingHash, staffId)
        .first<{ readonly cnt: number }>()
    : await db
        .prepare(`
          SELECT COUNT(*) AS cnt
          FROM platform_staff_login_attempts
          WHERE attempted_at_ms > ? AND binding_hash = ?
        `)
        .bind(windowStart, bindingHash)
        .first<{ readonly cnt: number }>();

  if (Number(countRow?.cnt || 0) >= MAX_ATTEMPTS) return false;

  await db
    .prepare(`
      INSERT INTO platform_staff_login_attempts(attempt_id, staff_id, binding_hash, surface, attempted_at_ms)
      VALUES (?, ?, ?, ?, ?)
    `)
    .bind(crypto.randomUUID(), staffId, bindingHash, surface, nowMs)
    .run();
  return true;
}

async function verifyCallerSuperAdminTotp(
  db: D1DatabaseLike,
  env: TeamTotpEnvView,
  principal: PlatformAdminPrincipal,
  totpCode: unknown,
  nowMs: number,
): Promise<
  | { readonly ok: true; readonly matchedStep: number }
  | { readonly ok: false; readonly rateLimited?: boolean; readonly code: string; readonly message: string }
> {
  if (!principal.isRootSuperAdmin && principal.role !== 'SUPER_ADMIN') {
    return {
      ok: false,
      code: 'INSUFFICIENT_ROLE_PERMISSION',
      message: 'Only Super Admin may perform team security mutations.',
    };
  }
  const allowed = await recordAndCheckLoginAttempt(db, {
    bindingHash: principal.sessionHash,
    staffId: principal.isRootSuperAdmin ? null : principal.principalId,
    surface: 'STEP_UP',
    nowMs,
  });
  if (!allowed) {
    return {
      ok: false,
      rateLimited: true,
      code: 'TOTP_RATE_LIMITED',
      message: 'Too many TOTP verification attempts. Try again in 60 seconds.',
    };
  }
  if (typeof totpCode !== 'string' || !/^[0-9]{6}$/.test(totpCode.trim())) {
    return {
      ok: false,
      code: 'TOTP_CODE_INVALID',
      message: 'A live 6-digit Super Admin TOTP code is required.',
    };
  }
  const code = totpCode.trim();
  const currentStep = Math.floor(nowMs / STEP_MS);

  let secretHex: string | null = null;
  if (principal.isRootSuperAdmin) {
    try {
      const browserFactor = await readBrowserAdminFactorRecord({
        CONTROL_DB: db,
        PLATFORM_FACTOR_ENCRYPTION_KEY:
          typeof env.PLATFORM_FACTOR_ENCRYPTION_KEY === 'string'
            ? env.PLATFORM_FACTOR_ENCRYPTION_KEY
            : undefined,
      });
      if (browserFactor?.secret && /^[0-9a-f]{40}$/i.test(browserFactor.secret)) {
        secretHex = browserFactor.secret.toLowerCase();
      }
    } catch {
      // Fall back to PLATFORM_TOTP_SECRET when browser factor table is not enrolled.
    }
    if (!secretHex) {
      const rawRootSecret = typeof env.PLATFORM_TOTP_SECRET === 'string' ? env.PLATFORM_TOTP_SECRET.trim() : '';
      if (!/^[0-9a-f]{40}$/i.test(rawRootSecret)) {
        return {
          ok: false,
          code: 'TOTP_NOT_CONFIGURED',
          message: 'Root Super Admin TOTP secret is not configured.',
        };
      }
      secretHex = rawRootSecret.toLowerCase();
    }
  } else {
    const kek = parseStaffKekConfig(env);
    if (!kek) {
      return {
        ok: false,
        code: 'STAFF_KEK_NOT_CONFIGURED',
        message: 'PLATFORM_STAFF_TOTP_KEK is not configured.',
      };
    }
    const row = await db
      .prepare(`
        SELECT staff_id, totp_ciphertext, totp_iv, totp_kek_version, factor_version
        FROM platform_staff
        WHERE staff_id = ? AND status = 'ACTIVE'
        LIMIT 1
      `)
      .bind(principal.principalId)
      .first<RawStaffCryptoRow>();
    if (!row?.totp_ciphertext || !row.totp_iv || !row.totp_kek_version) {
      return {
        ok: false,
        code: 'TOTP_NOT_CONFIGURED',
        message: 'Caller TOTP factor is unavailable.',
      };
    }
    secretHex = await decryptStaffTotpSecret({
      ciphertext: row.totp_ciphertext,
      iv: row.totp_iv,
      staffId: row.staff_id,
      factorVersion: row.factor_version,
      kekVersion: row.totp_kek_version,
      kekHex: kek.kekHex,
      currentKekVersion: kek.kekVersion,
      prevKekHex: kek.prevKekHex,
    });
  }

  if (!secretHex) {
    return {
      ok: false,
      code: 'TOTP_VERIFICATION_FAILED',
      message: 'Unable to verify caller TOTP factor.',
    };
  }
  const matchedStep = await matchingStep(secretHex, code, currentStep);
  if (matchedStep === null) {
    return {
      ok: false,
      code: 'TOTP_CODE_INVALID',
      message: 'Invalid or expired 6-digit Super Admin TOTP code.',
    };
  }
  return { ok: true, matchedStep };
}

function buildStepUpAuditStatement(
  db: D1DatabaseLike,
  {
    auditId,
    principal,
    action,
    targetId,
    detailsJson,
    matchedStep,
    nowMs,
  }: {
    readonly auditId: string;
    readonly principal: PlatformAdminPrincipal;
    readonly action: string;
    readonly targetId: string;
    readonly detailsJson: string;
    readonly matchedStep: number;
    readonly nowMs: number;
  },
) {
  if (principal.isRootSuperAdmin) {
    // Root Super Admin: guard against replay across login otp_step, saas_support_sessions override steps,
    // and prior SUPPORT_CONFIG_EDIT / TEAM_* step-up audit entries.
    return db
      .prepare(`
        INSERT INTO saas_audit_log(
          id, actor_type, actor_id, owner_account_id, shop_id, action, target_type, target_id, details_json, created_at_ms
        )
        SELECT ?, 'ADMIN', ?, NULL, NULL, ?, 'PLATFORM_STAFF', ?, ?, ?
        WHERE NOT EXISTS(
          SELECT 1 FROM platform_admin_sessions s WHERE s.otp_step >= ?
        )
          AND NOT EXISTS(
            SELECT 1 FROM saas_support_sessions ss WHERE ss.totp_otp_step IS NOT NULL AND ss.totp_otp_step >= ?
          )
          AND NOT EXISTS(
            SELECT 1 FROM saas_audit_log a
            WHERE a.actor_type = 'ADMIN'
              AND a.actor_id = ?
              AND a.action IN (${TEAM_TOTP_ACTIONS_SQL})
              AND CAST(json_extract(a.details_json, '$.totpOtpStep') AS INTEGER) >= ?
          )
        RETURNING id
      `)
      .bind(
        auditId,
        principal.subject,
        action,
        targetId,
        detailsJson,
        nowMs,
        matchedStep,
        matchedStep,
        principal.subject,
        matchedStep,
      );
  }

  return db
    .prepare(`
      INSERT INTO saas_audit_log(
        id, actor_type, actor_id, owner_account_id, shop_id, action, target_type, target_id, details_json, created_at_ms
      )
      SELECT ?, 'ADMIN', ?, NULL, NULL, ?, 'PLATFORM_STAFF', ?, ?, ?
      WHERE NOT EXISTS(
        SELECT 1 FROM platform_staff_sessions ps WHERE ps.staff_id = ? AND ps.otp_step >= ?
      )
        AND NOT EXISTS(
          SELECT 1 FROM saas_support_sessions ss
          WHERE ss.actor_subject = ? AND ss.totp_otp_step IS NOT NULL AND ss.totp_otp_step >= ?
        )
        AND NOT EXISTS(
          SELECT 1 FROM saas_audit_log a
          WHERE a.actor_type = 'ADMIN'
            AND a.actor_id = ?
            AND a.action IN (${TEAM_TOTP_ACTIONS_SQL})
            AND CAST(json_extract(a.details_json, '$.totpOtpStep') AS INTEGER) >= ?
        )
      RETURNING id
    `)
    .bind(
      auditId,
      principal.subject,
      action,
      targetId,
      detailsJson,
      nowMs,
      principal.principalId,
      matchedStep,
      principal.subject,
      matchedStep,
      principal.subject,
      matchedStep,
    );
}

async function fetchStaffMemberById(
  db: D1DatabaseLike,
  staffId: string,
): Promise<PlatformStaffMemberDto | null> {
  const row = await db
    .prepare(`
      SELECT
        st.staff_id,
        st.email,
        st.display_name,
        COALESCE(a.role_code, 'READ_ONLY_AUDITOR') AS role_code,
        st.status,
        st.totp_enrolled_at_ms,
        st.factor_version,
        (
          SELECT COUNT(*)
          FROM platform_staff_sessions ps
          WHERE ps.staff_id = st.staff_id
            AND ps.factor_version = st.factor_version
            AND ps.revoked_at_ms IS NULL
            AND ps.expires_at_ms > ${NOW_SQL}
        ) AS active_session_count,
        st.invited_by_subject,
        st.last_active_at_ms,
        st.created_at_ms,
        st.updated_at_ms
      FROM platform_staff st
      LEFT JOIN platform_staff_assignments a
        ON a.staff_id = st.staff_id AND a.status = 'ACTIVE'
      WHERE st.staff_id = ?
      LIMIT 1
    `)
    .bind(staffId)
    .first<RawStaffRow>();
  return row ? mapStaffRow(row) : null;
}

export async function listPlatformTeam(
  db: D1DatabaseLike,
  filters: {
    readonly status?: unknown;
    readonly roleCode?: unknown;
    readonly search?: unknown;
    readonly limit?: unknown;
  } = {},
): Promise<{
  readonly status: 'ok';
  readonly staff: readonly PlatformStaffMemberDto[];
  readonly rootSuperAdminEnabled: boolean;
  readonly activeSuperAdminCount: number;
}> {
  const clauses: string[] = [];
  const binds: unknown[] = [];

  if (typeof filters.status === 'string' && VALID_STATUS_SET.has(filters.status.toUpperCase())) {
    clauses.push('st.status = ?');
    binds.push(filters.status.toUpperCase());
  }
  if (isValidRoleCode(filters.roleCode)) {
    clauses.push('a.role_code = ?');
    binds.push(filters.roleCode);
  }
  if (typeof filters.search === 'string' && filters.search.trim()) {
    const escaped = filters.search.trim().toLowerCase().replace(/[\\%_]/g, '\\$&');
    clauses.push("(lower(st.email) LIKE ? ESCAPE '\\' OR lower(st.display_name) LIKE ? ESCAPE '\\')");
    binds.push(`%${escaped}%`, `%${escaped}%`);
  }

  const rawLimit = typeof filters.limit === 'number' && Number.isFinite(filters.limit)
    ? Math.trunc(filters.limit)
    : 100;
  const limit = Math.min(Math.max(rawLimit, 1), 200);
  const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';

  const rowsRes = await db
    .prepare(`
      SELECT
        st.staff_id,
        st.email,
        st.display_name,
        COALESCE(a.role_code, 'READ_ONLY_AUDITOR') AS role_code,
        st.status,
        st.totp_enrolled_at_ms,
        st.factor_version,
        (
          SELECT COUNT(*)
          FROM platform_staff_sessions ps
          WHERE ps.staff_id = st.staff_id
            AND ps.factor_version = st.factor_version
            AND ps.revoked_at_ms IS NULL
            AND ps.expires_at_ms > ${NOW_SQL}
        ) AS active_session_count,
        st.invited_by_subject,
        st.last_active_at_ms,
        st.created_at_ms,
        st.updated_at_ms
      FROM platform_staff st
      LEFT JOIN platform_staff_assignments a
        ON a.staff_id = st.staff_id AND a.status = 'ACTIVE'
      ${whereSql}
      ORDER BY st.created_at_ms DESC
      LIMIT ?
    `)
    .bind(...binds, limit)
    .all<RawStaffRow>();

  const rootRow = await db
    .prepare('SELECT enabled FROM platform_admin_auth WHERE singleton = 1 LIMIT 1')
    .first<{ readonly enabled: number }>();
  const staffSuperRow = await db
    .prepare(`
      SELECT COUNT(DISTINCT s.staff_id) AS cnt
      FROM platform_staff s
      JOIN platform_staff_assignments a ON a.staff_id = s.staff_id
      WHERE s.status = 'ACTIVE'
        AND s.totp_enrolled_at_ms IS NOT NULL
        AND a.role_code = 'SUPER_ADMIN'
        AND a.status = 'ACTIVE'
    `)
    .first<{ readonly cnt: number }>();

  const rootSuperAdminEnabled = Number(rootRow?.enabled || 0) === 1;
  const activeSuperAdminCount =
    (rootSuperAdminEnabled ? 1 : 0) + Number(staffSuperRow?.cnt || 0);

  return {
    status: 'ok',
    staff: (rowsRes.results || []).map(mapStaffRow),
    rootSuperAdminEnabled,
    activeSuperAdminCount,
  };
}

export async function invitePlatformStaff(
  db: D1DatabaseLike,
  {
    principal,
    env,
    email,
    displayName,
    roleCode,
    totpCode,
  }: {
    readonly principal: PlatformAdminPrincipal;
    readonly env: TeamTotpEnvView;
    readonly email: unknown;
    readonly displayName: unknown;
    readonly roleCode: unknown;
    readonly totpCode: unknown;
  },
) {
  const cleanEmail = normalizeStaffEmail(email);
  const cleanName = cleanText(displayName, 2, 120);
  if (!cleanEmail || !cleanName || !isValidRoleCode(roleCode)) {
    return {
      status: 'invalid' as const,
      code: 'INVALID_INVITE_INPUT',
      message: 'Valid email, displayName (2–120 chars), and roleCode are required.',
    };
  }

  const nowMs = Date.now();
  const totpCheck = await verifyCallerSuperAdminTotp(db, env, principal, totpCode, nowMs);
  if (!totpCheck.ok) {
    return {
      status: (totpCheck.rateLimited ? 'rate-limited' : 'totp-denied') as 'rate-limited' | 'totp-denied',
      code: totpCheck.code,
      message: totpCheck.message,
    };
  }

  const staffId = crypto.randomUUID();
  const assignmentId = crypto.randomUUID();
  const inviteToken = createOpaqueStaffInviteToken();
  const inviteHash = await hashOpaqueSessionToken(inviteToken);
  if (!inviteHash) {
    return { status: 'invalid' as const, code: 'INVITE_TOKEN_ERROR', message: 'Could not generate invite token.' };
  }
  const expiresAtMs = nowMs + STAFF_INVITE_TTL_MS;
  const auditId = await deriveAdminTotpStepAuditUuid(principal.subject, totpCheck.matchedStep);
  const detailsJson = JSON.stringify({
    email: cleanEmail,
    roleCode,
    totpOtpStep: totpCheck.matchedStep,
    invitedBy: principal.subject,
  });

  if (typeof db.batch !== 'function') {
    return { status: 'unavailable' as const, code: 'CONTROL_DB_UNAVAILABLE', message: 'Control database unavailable.' };
  }
  let batchRes: readonly D1QueryResultLike[];
  try {
    batchRes = await db.batch<D1QueryResultLike>([
      buildStepUpAuditStatement(db, {
        auditId,
        principal,
        action: 'TEAM_STAFF_INVITE',
        targetId: staffId,
        detailsJson,
        matchedStep: totpCheck.matchedStep,
        nowMs,
      }),
      db
        .prepare(`
          INSERT INTO platform_staff(
            staff_id, email, display_name, google_issuer, google_subject, status,
            totp_ciphertext, totp_iv, totp_kek_version, totp_enrolled_at_ms,
            factor_version, invited_by_subject, last_active_at_ms, created_at_ms, updated_at_ms
          )
          SELECT ?, ?, ?, NULL, NULL, 'INVITED', NULL, NULL, NULL, NULL, 1, ?, NULL, ?, ?
          WHERE EXISTS(
            SELECT 1 FROM saas_audit_log WHERE id = ? AND action = 'TEAM_STAFF_INVITE' AND target_id = ?
          )
        `)
        .bind(staffId, cleanEmail, cleanName, principal.subject, nowMs, nowMs, auditId, staffId),
      db
        .prepare(`
          INSERT INTO platform_staff_assignments(
            assignment_id, staff_id, role_code, scope_type, status, assigned_by_subject,
            created_at_ms, revoked_at_ms, updated_at_ms
          )
          SELECT ?, ?, ?, 'ALL', 'ACTIVE', ?, ?, NULL, ?
          WHERE EXISTS(
            SELECT 1 FROM saas_audit_log WHERE id = ? AND action = 'TEAM_STAFF_INVITE' AND target_id = ?
          )
        `)
        .bind(assignmentId, staffId, roleCode, principal.subject, nowMs, nowMs, auditId, staffId),
      db
        .prepare(`
          INSERT INTO platform_staff_invitations(
            invite_hash, staff_id, purpose,
            pending_google_issuer, pending_google_subject,
            pending_totp_ciphertext, pending_totp_iv, pending_totp_kek_version,
            created_by_subject, created_at_ms, expires_at_ms, consumed_at_ms, revoked_at_ms
          )
          SELECT ?, ?, 'INITIAL_ENROLL', NULL, NULL, NULL, NULL, NULL, ?, ?, ?, NULL, NULL
          WHERE EXISTS(
            SELECT 1 FROM saas_audit_log WHERE id = ? AND action = 'TEAM_STAFF_INVITE' AND target_id = ?
          )
        `)
        .bind(inviteHash, staffId, principal.subject, nowMs, expiresAtMs, auditId, staffId),
    ]);
  } catch (err) {
    if (isUniqueConstraintError(err)) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes('platform_staff.email')) {
        return {
          status: 'conflict' as const,
          code: 'STAFF_EMAIL_EXISTS',
          message: 'An operator with this email already exists.',
        };
      }
      return {
        status: 'totp-denied' as const,
        code: 'TOTP_CODE_REPLAYED',
        message: 'This TOTP code was already used on another security surface.',
      };
    }
    throw err;
  }

  const insertedAudit = Array.isArray(batchRes[0]?.results) && batchRes[0].results.length > 0;
  if (!insertedAudit) {
    return {
      status: 'totp-denied' as const,
      code: 'TOTP_CODE_REPLAYED',
      message: 'This TOTP code step was already used.',
    };
  }

  const staff = await fetchStaffMemberById(db, staffId);
  if (!staff) {
    return { status: 'conflict' as const, code: 'INVITE_COMMIT_FAILED', message: 'Failed to create operator record.' };
  }

  return {
    status: 'created' as const,
    staff,
    inviteToken,
    expiresAtMs,
  };
}

export async function startStaffEnrollment(
  db: D1DatabaseLike,
  {
    env,
    browserToken,
    inviteToken,
    credential,
  }: {
    readonly env: TeamTotpEnvView;
    readonly browserToken: unknown;
    readonly inviteToken: unknown;
    readonly credential: unknown;
  },
) {
  const kek = parseStaffKekConfig(env);
  if (!kek) {
    return { status: 'unavailable' as const, code: 'STAFF_KEK_NOT_CONFIGURED', message: 'Staff TOTP encryption key is not configured.' };
  }
  const bindingHash = await hashOpaqueSessionToken(browserToken);
  const inviteHash = await hashOpaqueSessionToken(inviteToken);
  if (!bindingHash || !inviteHash) {
    return { status: 'invalid' as const, code: 'INVALID_CHALLENGE_OR_INVITE', message: 'Valid browser challenge and invite token are required.' };
  }

  const nowMs = Date.now();
  const challenge = await db
    .prepare(`
      SELECT c.nonce
      FROM platform_login_challenges c
      WHERE c.binding_hash = ?
        AND c.expires_at_ms > ${NOW_SQL}
        AND NOT EXISTS(SELECT 1 FROM platform_login_cancellations x WHERE x.binding_hash = c.binding_hash)
      LIMIT 1
    `)
    .bind(bindingHash)
    .first<RawChallengeRow>();
  if (!challenge) {
    return { status: 'unauthorized' as const, code: 'CHALLENGE_EXPIRED', message: 'Login challenge is missing or expired.' };
  }

  const allowed = await recordAndCheckLoginAttempt(db, {
    bindingHash,
    staffId: null,
    surface: 'ENROLL',
    nowMs,
  });
  if (!allowed) {
    return { status: 'rate-limited' as const, code: 'RATE_LIMITED', message: 'Too many enrollment attempts. Wait 60 seconds.' };
  }

  const invite = await db
    .prepare(`
      SELECT
        i.invite_hash, i.staff_id, i.purpose,
        i.pending_binding_hash, i.pending_google_issuer, i.pending_google_subject,
        i.pending_totp_ciphertext, i.pending_totp_iv, i.pending_totp_kek_version,
        s.email, s.display_name, s.google_issuer, s.google_subject, s.status, s.factor_version
      FROM platform_staff_invitations i
      JOIN platform_staff s ON s.staff_id = i.staff_id
      WHERE i.invite_hash = ?
        AND i.consumed_at_ms IS NULL
        AND i.revoked_at_ms IS NULL
        AND i.expires_at_ms > ${NOW_SQL}
      LIMIT 1
    `)
    .bind(inviteHash)
    .first<RawInviteJoinRow>();
  if (!invite) {
    return { status: 'forbidden' as const, code: 'INVITE_INVALID_OR_EXPIRED', message: 'Invite token is invalid, consumed, or expired.' };
  }
  if (invite.status === 'SUSPENDED' || invite.status === 'REVOKED') {
    return { status: 'forbidden' as const, code: 'STAFF_DISABLED', message: 'This operator account is disabled.' };
  }

  const identity = await verifyStaffGoogleIdToken({
    token: credential,
    clientId: env.PLATFORM_CLIENT_ID,
    expectedNonce: challenge.nonce,
  });
  if (!identity) {
    return { status: 'unauthorized' as const, code: 'GOOGLE_TOKEN_INVALID', message: 'Google sign-in verification failed.' };
  }
  if (identity.email !== invite.email) {
    return { status: 'forbidden' as const, code: 'INVITE_EMAIL_MISMATCH', message: 'Signed-in Google email does not match the invited operator email.' };
  }

  const rootCollision = await db
    .prepare('SELECT 1 AS hit FROM platform_first_superadmin WHERE issuer = ? AND subject = ? LIMIT 1')
    .bind(identity.issuer, identity.subject)
    .first<{ readonly hit: number }>();
  if (rootCollision) {
    return { status: 'forbidden' as const, code: 'ROOT_IDENTITY_COLLISION', message: 'Founding root Super Admin cannot enroll as a staff account.' };
  }

  if (invite.purpose === 'TOTP_RESET' && invite.google_subject) {
    if (invite.google_issuer !== identity.issuer || invite.google_subject !== identity.subject) {
      return { status: 'forbidden' as const, code: 'GOOGLE_SUBJECT_MISMATCH', message: 'Google account does not match the existing operator identity.' };
    }
  }

  const secretHex = generateStaffTotpSecretHex();
  const encrypted = await encryptStaffTotpSecret({
    secretHex,
    staffId: invite.staff_id,
    factorVersion: invite.factor_version,
    kekHex: kek.kekHex,
    kekVersion: kek.kekVersion,
  });

  await db
    .prepare(`
      UPDATE platform_staff_invitations
      SET pending_binding_hash = ?,
          pending_google_issuer = ?,
          pending_google_subject = ?,
          pending_totp_ciphertext = ?,
          pending_totp_iv = ?,
          pending_totp_kek_version = ?
      WHERE invite_hash = ?
        AND consumed_at_ms IS NULL
        AND revoked_at_ms IS NULL
    `)
    .bind(
      bindingHash,
      identity.issuer,
      identity.subject,
      encrypted.ciphertext,
      encrypted.iv,
      encrypted.kekVersion,
      inviteHash,
    )
    .run();

  return {
    status: 'ok' as const,
    otpauthUri: buildTotpOtpauthUri({ secretHex, email: invite.email }),
    email: invite.email,
    displayName: invite.display_name,
  };
}

export async function completeStaffEnrollment(
  db: D1DatabaseLike,
  {
    env,
    browserToken,
    inviteToken,
    totpCode,
  }: {
    readonly env: TeamTotpEnvView;
    readonly browserToken: unknown;
    readonly inviteToken: unknown;
    readonly totpCode: unknown;
  },
) {
  const kek = parseStaffKekConfig(env);
  if (!kek) {
    return { status: 'unavailable' as const, code: 'STAFF_KEK_NOT_CONFIGURED', message: 'Staff TOTP encryption key is not configured.' };
  }
  const bindingHash = await hashOpaqueSessionToken(browserToken);
  const inviteHash = await hashOpaqueSessionToken(inviteToken);
  if (!bindingHash || !inviteHash || typeof totpCode !== 'string' || !/^[0-9]{6}$/.test(totpCode.trim())) {
    return { status: 'invalid' as const, code: 'INVALID_ENROLL_COMPLETE', message: 'Valid challenge, invite token, and 6-digit TOTP code are required.' };
  }

  const nowMs = Date.now();
  const challenge = await db
    .prepare(`
      SELECT c.nonce
      FROM platform_login_challenges c
      WHERE c.binding_hash = ?
        AND c.expires_at_ms > ${NOW_SQL}
        AND NOT EXISTS(SELECT 1 FROM platform_login_cancellations x WHERE x.binding_hash = c.binding_hash)
      LIMIT 1
    `)
    .bind(bindingHash)
    .first<RawChallengeRow>();
  if (!challenge) {
    return { status: 'unauthorized' as const, code: 'CHALLENGE_EXPIRED', message: 'Login challenge is missing or expired.' };
  }

  const allowed = await recordAndCheckLoginAttempt(db, {
    bindingHash,
    staffId: null,
    surface: 'ENROLL',
    nowMs,
  });
  if (!allowed) {
    return { status: 'rate-limited' as const, code: 'RATE_LIMITED', message: 'Too many enrollment attempts. Wait 60 seconds.' };
  }

  const invite = await db
    .prepare(`
      SELECT
        i.invite_hash, i.staff_id, i.purpose,
        i.pending_binding_hash, i.pending_google_issuer, i.pending_google_subject,
        i.pending_totp_ciphertext, i.pending_totp_iv, i.pending_totp_kek_version,
        s.email, s.display_name, s.google_issuer, s.google_subject, s.status, s.factor_version
      FROM platform_staff_invitations i
      JOIN platform_staff s ON s.staff_id = i.staff_id
      WHERE i.invite_hash = ?
        AND i.consumed_at_ms IS NULL
        AND i.revoked_at_ms IS NULL
        AND i.expires_at_ms > ${NOW_SQL}
      LIMIT 1
    `)
    .bind(inviteHash)
    .first<RawInviteJoinRow>();
  if (
    !invite ||
    !invite.pending_google_issuer ||
    !invite.pending_google_subject ||
    !invite.pending_totp_ciphertext ||
    !invite.pending_totp_iv ||
    !invite.pending_totp_kek_version
  ) {
    return { status: 'forbidden' as const, code: 'ENROLLMENT_NOT_STARTED', message: 'Enrollment has not been started or invite expired.' };
  }
  if (invite.pending_binding_hash !== bindingHash) {
    return { status: 'forbidden' as const, code: 'CHALLENGE_BINDING_MISMATCH', message: 'Enrollment completion must use the same browser challenge session.' };
  }

  const secretHex = await decryptStaffTotpSecret({
    ciphertext: invite.pending_totp_ciphertext,
    iv: invite.pending_totp_iv,
    staffId: invite.staff_id,
    factorVersion: invite.factor_version,
    kekVersion: invite.pending_totp_kek_version,
    kekHex: kek.kekHex,
    currentKekVersion: kek.kekVersion,
    prevKekHex: kek.prevKekHex,
  });
  if (!secretHex) {
    return { status: 'forbidden' as const, code: 'TOTP_DECRYPT_FAILED', message: 'Could not verify pending TOTP secret.' };
  }

  const matched = await matchingStep(secretHex, totpCode.trim(), Math.floor(nowMs / STEP_MS));
  if (matched === null) {
    return { status: 'forbidden' as const, code: 'TOTP_CODE_INVALID', message: 'Invalid or expired 6-digit TOTP code.' };
  }

  const auditId = crypto.randomUUID();
  const detailsJson = JSON.stringify({
    purpose: invite.purpose,
    factorVersion: invite.factor_version,
    email: invite.email,
    totpOtpStep: matched,
  });

  if (typeof db.batch !== 'function') {
    return { status: 'unavailable' as const, code: 'CONTROL_DB_UNAVAILABLE', message: 'Control database unavailable.' };
  }
  try {
    const batchRes = await db.batch<D1QueryResultLike>([
      db
        .prepare(`
          UPDATE platform_staff_invitations
          SET consumed_at_ms = ?,
              pending_binding_hash = NULL,
              pending_google_issuer = NULL,
              pending_google_subject = NULL,
              pending_totp_ciphertext = NULL,
              pending_totp_iv = NULL,
              pending_totp_kek_version = NULL
          WHERE invite_hash = ?
            AND consumed_at_ms IS NULL
            AND revoked_at_ms IS NULL
            AND expires_at_ms > ?
          RETURNING invite_hash
        `)
        .bind(nowMs, inviteHash, nowMs),
      db
        .prepare(`
          UPDATE platform_staff
          SET google_issuer = ?,
              google_subject = ?,
              totp_ciphertext = ?,
              totp_iv = ?,
              totp_kek_version = ?,
              totp_enrolled_at_ms = ?,
              status = 'ACTIVE',
              updated_at_ms = ?
          WHERE staff_id = ?
            AND EXISTS(
              SELECT 1 FROM platform_staff_invitations
              WHERE invite_hash = ? AND consumed_at_ms = ?
            )
        `)
        .bind(
          invite.pending_google_issuer,
          invite.pending_google_subject,
          invite.pending_totp_ciphertext,
          invite.pending_totp_iv,
          invite.pending_totp_kek_version,
          nowMs,
          nowMs,
          invite.staff_id,
          inviteHash,
          nowMs,
        ),
      db
        .prepare(`
          INSERT INTO saas_audit_log(
            id, actor_type, actor_id, owner_account_id, shop_id, action, target_type, target_id, details_json, created_at_ms
          )
          SELECT ?, 'ADMIN', ?, NULL, NULL, 'TEAM_STAFF_ENROLL', 'PLATFORM_STAFF', ?, ?, ?
          WHERE EXISTS(
            SELECT 1 FROM platform_staff_invitations
            WHERE invite_hash = ? AND consumed_at_ms = ?
          )
        `)
        .bind(auditId, invite.pending_google_subject, invite.staff_id, detailsJson, nowMs, inviteHash, nowMs),
    ]);

    const consumed = Array.isArray(batchRes[0]?.results) && batchRes[0].results.length > 0;
    if (!consumed) {
      return { status: 'conflict' as const, code: 'INVITE_ALREADY_CONSUMED', message: 'Invite token was already used.' };
    }
  } catch (err) {
    if (isRootCollisionError(err)) {
      return { status: 'forbidden' as const, code: 'ROOT_IDENTITY_COLLISION', message: 'Founding root Super Admin cannot enroll as a staff account.' };
    }
    throw err;
  }

  const staff = await fetchStaffMemberById(db, invite.staff_id);
  return { status: 'ok' as const, enrolled: true, staff };
}

export async function issuePlatformStaffSession(
  db: D1DatabaseLike,
  {
    env,
    browserToken,
    credential,
    totpCode,
  }: {
    readonly env: TeamTotpEnvView;
    readonly browserToken: unknown;
    readonly credential: unknown;
    readonly totpCode: unknown;
  },
) {
  const kek = parseStaffKekConfig(env);
  if (!kek) {
    return { status: 'unavailable' as const, code: 'STAFF_KEK_NOT_CONFIGURED', message: 'Staff TOTP encryption key is not configured.' };
  }
  const bindingHash = await hashOpaqueSessionToken(browserToken);
  if (!bindingHash || typeof totpCode !== 'string' || !/^[0-9]{6}$/.test(totpCode.trim())) {
    return { status: 'invalid' as const, code: 'INVALID_STAFF_LOGIN', message: 'Valid browser challenge, Google credential, and 6-digit TOTP code are required.' };
  }

  const nowMs = Date.now();
  const challenge = await db
    .prepare(`
      SELECT c.nonce
      FROM platform_login_challenges c
      WHERE c.binding_hash = ?
        AND c.expires_at_ms > ${NOW_SQL}
        AND NOT EXISTS(SELECT 1 FROM platform_login_cancellations x WHERE x.binding_hash = c.binding_hash)
      LIMIT 1
    `)
    .bind(bindingHash)
    .first<RawChallengeRow>();
  if (!challenge) {
    return { status: 'unauthorized' as const, code: 'CHALLENGE_EXPIRED', message: 'Login challenge is missing or expired.' };
  }

  const preAllowed = await recordAndCheckLoginAttempt(db, {
    bindingHash,
    staffId: null,
    surface: 'LOGIN',
    nowMs,
  });
  if (!preAllowed) {
    return { status: 'rate-limited' as const, code: 'RATE_LIMITED', message: 'Too many login attempts. Wait 60 seconds.' };
  }

  const identity = await verifyStaffGoogleIdToken({
    token: credential,
    clientId: env.PLATFORM_CLIENT_ID,
    expectedNonce: challenge.nonce,
  });
  if (!identity) {
    return { status: 'unauthorized' as const, code: 'GOOGLE_TOKEN_INVALID', message: 'Google sign-in verification failed.' };
  }

  const staffRow = await db
    .prepare(`
      SELECT
        st.staff_id, st.email, st.display_name, st.google_issuer, st.google_subject,
        st.status, st.totp_ciphertext, st.totp_iv, st.totp_kek_version, st.totp_enrolled_at_ms,
        st.factor_version, a.role_code
      FROM platform_staff st
      JOIN platform_staff_assignments a
        ON a.staff_id = st.staff_id AND a.status = 'ACTIVE'
      WHERE st.google_issuer = ? AND st.google_subject = ? AND st.status = 'ACTIVE'
      LIMIT 1
    `)
    .bind(identity.issuer, identity.subject)
    .first<RawStaffCryptoRow>();

  if (!staffRow || !staffRow.totp_ciphertext || !staffRow.totp_iv || !staffRow.totp_kek_version || !staffRow.role_code) {
    return { status: 'unauthorized' as const, code: 'STAFF_NOT_ACTIVE', message: 'Operator account is not active or enrolled.' };
  }

  const secretHex = await decryptStaffTotpSecret({
    ciphertext: staffRow.totp_ciphertext,
    iv: staffRow.totp_iv,
    staffId: staffRow.staff_id,
    factorVersion: staffRow.factor_version,
    kekVersion: staffRow.totp_kek_version,
    kekHex: kek.kekHex,
    currentKekVersion: kek.kekVersion,
    prevKekHex: kek.prevKekHex,
  });
  if (!secretHex) {
    return { status: 'unauthorized' as const, code: 'TOTP_DECRYPT_FAILED', message: 'Unable to verify operator TOTP secret.' };
  }

  const matchedStep = await matchingStep(secretHex, totpCode.trim(), Math.floor(nowMs / STEP_MS));
  if (matchedStep === null) {
    return { status: 'unauthorized' as const, code: 'TOTP_CODE_INVALID', message: 'Invalid or expired 6-digit TOTP code.' };
  }

  const sessionToken = createOpaqueSessionToken();
  const tokenHash = await hashOpaqueSessionToken(sessionToken);
  if (!tokenHash) {
    return { status: 'unavailable' as const, code: 'SESSION_CREATE_FAILED', message: 'Failed to create session.' };
  }
  const expiresAtMs = nowMs + STAFF_SESSION_MS;

  if (typeof db.batch !== 'function') {
    return { status: 'unavailable' as const, code: 'CONTROL_DB_UNAVAILABLE', message: 'Control database unavailable.' };
  }
  let batchRes: readonly D1QueryResultLike[];
  try {
    batchRes = await db.batch<D1QueryResultLike>([
      db
        .prepare(`
          INSERT INTO platform_staff_sessions(
            token_hash, staff_id, binding_hash, factor_version, otp_step, issued_at_ms, expires_at_ms, revoked_at_ms
          )
          SELECT ?, ?, ?, ?, ?, ?, ?, NULL
          WHERE NOT EXISTS(
            SELECT 1 FROM platform_staff_sessions ps WHERE ps.staff_id = ? AND ps.otp_step >= ?
          )
            AND NOT EXISTS(
              SELECT 1 FROM saas_support_sessions ss
              WHERE ss.actor_subject = ? AND ss.totp_otp_step IS NOT NULL AND ss.totp_otp_step >= ?
            )
            AND NOT EXISTS(
              SELECT 1 FROM saas_audit_log a
              WHERE a.actor_type = 'ADMIN'
                AND a.actor_id = ?
                AND a.action IN (${TEAM_TOTP_ACTIONS_SQL})
                AND CAST(json_extract(a.details_json, '$.totpOtpStep') AS INTEGER) >= ?
            )
          RETURNING token_hash
        `)
        .bind(
          tokenHash,
          staffRow.staff_id,
          bindingHash,
          staffRow.factor_version,
          matchedStep,
          nowMs,
          expiresAtMs,
          staffRow.staff_id,
          matchedStep,
          staffRow.google_subject || staffRow.staff_id,
          matchedStep,
          staffRow.google_subject || staffRow.staff_id,
          matchedStep,
        ),
      db
        .prepare(`
          UPDATE platform_staff
          SET last_active_at_ms = ?, updated_at_ms = ?
          WHERE staff_id = ?
            AND EXISTS(SELECT 1 FROM platform_staff_sessions WHERE token_hash = ?)
        `)
        .bind(nowMs, nowMs, staffRow.staff_id, tokenHash),
      db
        .prepare(`
          INSERT INTO platform_login_cancellations(binding_hash, cancelled_at_ms)
          SELECT ?, ?
          WHERE EXISTS(SELECT 1 FROM platform_staff_sessions WHERE token_hash = ?)
          ON CONFLICT(binding_hash) DO NOTHING
        `)
        .bind(bindingHash, nowMs, tokenHash),
    ]);
  } catch (err) {
    if (isOtpStepUniqueError(err)) {
      return {
        status: 'totp-denied' as const,
        code: 'TOTP_CODE_REPLAYED',
        message: 'This 6-digit TOTP code was already used.',
      };
    }
    throw err;
  }

  const inserted = Array.isArray(batchRes[0]?.results) && batchRes[0].results.length > 0;
  if (!inserted) {
    return {
      status: 'totp-denied' as const,
      code: 'TOTP_CODE_REPLAYED',
      message: 'This 6-digit TOTP code was already used.',
    };
  }

  const staff = await fetchStaffMemberById(db, staffRow.staff_id);
  return {
    status: 'ok' as const,
    token: sessionToken,
    expiresAtMs,
    staff,
  };
}

export async function updatePlatformStaffRole(
  db: D1DatabaseLike,
  {
    principal,
    env,
    staffId,
    roleCode,
    totpCode,
    reason,
  }: {
    readonly principal: PlatformAdminPrincipal;
    readonly env: TeamTotpEnvView;
    readonly staffId: unknown;
    readonly roleCode: unknown;
    readonly totpCode: unknown;
    readonly reason: unknown;
  },
) {
  const cleanReason = cleanText(reason, 8, 250);
  if (!isUuid(staffId) || !isValidRoleCode(roleCode) || !cleanReason) {
    return {
      status: 'invalid' as const,
      code: 'INVALID_ROLE_UPDATE',
      message: 'Valid staffId, roleCode, and audit reason (8–250 chars) are required.',
    };
  }
  if (!principal.isRootSuperAdmin && principal.principalId === staffId) {
    return {
      status: 'forbidden' as const,
      code: 'SELF_ROLE_CHANGE_FORBIDDEN',
      message: 'Operators cannot modify their own role assignment.',
    };
  }

  const nowMs = Date.now();
  const totpCheck = await verifyCallerSuperAdminTotp(db, env, principal, totpCode, nowMs);
  if (!totpCheck.ok) {
    return { status: (totpCheck.rateLimited ? 'rate-limited' : 'totp-denied') as 'rate-limited' | 'totp-denied', code: totpCheck.code, message: totpCheck.message };
  }

  const existing = await fetchStaffMemberById(db, staffId);
  if (!existing) {
    return { status: 'not-found' as const, code: 'STAFF_NOT_FOUND', message: 'Operator not found.' };
  }
  if (existing.roleCode === roleCode) {
    return { status: 'ok' as const, staff: existing };
  }

  const auditId = await deriveAdminTotpStepAuditUuid(principal.subject, totpCheck.matchedStep);
  const newAssignmentId = crypto.randomUUID();
  const detailsJson = JSON.stringify({
    previousRole: existing.roleCode,
    newRole: roleCode,
    reason: cleanReason,
    totpOtpStep: totpCheck.matchedStep,
  });

  if (typeof db.batch !== 'function') {
    return { status: 'unavailable' as const, code: 'CONTROL_DB_UNAVAILABLE', message: 'Control database unavailable.' };
  }
  try {
    const batchRes = await db.batch<D1QueryResultLike>([
      buildStepUpAuditStatement(db, {
        auditId,
        principal,
        action: 'TEAM_ROLE_UPDATE',
        targetId: staffId,
        detailsJson,
        matchedStep: totpCheck.matchedStep,
        nowMs,
      }),
      db
        .prepare(`
          UPDATE platform_staff_assignments
          SET status = 'REVOKED', revoked_at_ms = ?, updated_at_ms = ?
          WHERE staff_id = ?
            AND status = 'ACTIVE'
            AND EXISTS(
              SELECT 1 FROM saas_audit_log WHERE id = ? AND action = 'TEAM_ROLE_UPDATE' AND target_id = ?
            )
        `)
        .bind(nowMs, nowMs, staffId, auditId, staffId),
      db
        .prepare(`
          INSERT INTO platform_staff_assignments(
            assignment_id, staff_id, role_code, scope_type, status, assigned_by_subject,
            created_at_ms, revoked_at_ms, updated_at_ms
          )
          SELECT ?, ?, ?, 'ALL', 'ACTIVE', ?, ?, NULL, ?
          WHERE EXISTS(
            SELECT 1 FROM saas_audit_log WHERE id = ? AND action = 'TEAM_ROLE_UPDATE' AND target_id = ?
          )
        `)
        .bind(newAssignmentId, staffId, roleCode, principal.subject, nowMs, nowMs, auditId, staffId),
      db
        .prepare(`
          UPDATE platform_staff
          SET updated_at_ms = ?
          WHERE staff_id = ?
            AND EXISTS(
              SELECT 1 FROM saas_audit_log WHERE id = ? AND action = 'TEAM_ROLE_UPDATE' AND target_id = ?
            )
        `)
        .bind(nowMs, staffId, auditId, staffId),
    ]);

    const insertedAudit = Array.isArray(batchRes[0]?.results) && batchRes[0].results.length > 0;
    if (!insertedAudit) {
      return { status: 'totp-denied' as const, code: 'TOTP_CODE_REPLAYED', message: 'This TOTP code step was already used.' };
    }
  } catch (err) {
    if (isLastSuperAdminError(err)) {
      return {
        status: 'conflict' as const,
        code: 'LAST_SUPER_ADMIN_PROTECTED',
        message: 'Cannot demote the last active Super Admin.',
      };
    }
    if (isUniqueConstraintError(err)) {
      return { status: 'totp-denied' as const, code: 'TOTP_CODE_REPLAYED', message: 'This TOTP code step was already used.' };
    }
    throw err;
  }

  return { status: 'ok' as const, staff: await fetchStaffMemberById(db, staffId) };
}

export async function updatePlatformStaffStatus(
  db: D1DatabaseLike,
  {
    principal,
    env,
    staffId,
    status,
    totpCode,
    reason,
  }: {
    readonly principal: PlatformAdminPrincipal;
    readonly env: TeamTotpEnvView;
    readonly staffId: unknown;
    readonly status: unknown;
    readonly totpCode: unknown;
    readonly reason: unknown;
  },
) {
  const cleanReason = cleanText(reason, 8, 250);
  const nextStatus = typeof status === 'string' ? status.trim().toUpperCase() : '';
  if (!isUuid(staffId) || !VALID_MUTATION_STATUS_SET.has(nextStatus) || !cleanReason) {
    return {
      status: 'invalid' as const,
      code: 'INVALID_STATUS_UPDATE',
      message: 'Valid staffId, status (ACTIVE|SUSPENDED|REVOKED), and audit reason (8–250 chars) are required.',
    };
  }

  const nowMs = Date.now();
  const totpCheck = await verifyCallerSuperAdminTotp(db, env, principal, totpCode, nowMs);
  if (!totpCheck.ok) {
    return { status: (totpCheck.rateLimited ? 'rate-limited' : 'totp-denied') as 'rate-limited' | 'totp-denied', code: totpCheck.code, message: totpCheck.message };
  }

  const existing = await fetchStaffMemberById(db, staffId);
  if (!existing) {
    return { status: 'not-found' as const, code: 'STAFF_NOT_FOUND', message: 'Operator not found.' };
  }

  const auditId = await deriveAdminTotpStepAuditUuid(principal.subject, totpCheck.matchedStep);
  const detailsJson = JSON.stringify({
    previousStatus: existing.status,
    newStatus: nextStatus,
    reason: cleanReason,
    totpOtpStep: totpCheck.matchedStep,
  });

  if (typeof db.batch !== 'function') {
    return { status: 'unavailable' as const, code: 'CONTROL_DB_UNAVAILABLE', message: 'Control database unavailable.' };
  }
  try {
    const batchRes = await db.batch<D1QueryResultLike>([
      buildStepUpAuditStatement(db, {
        auditId,
        principal,
        action: 'TEAM_STATUS_UPDATE',
        targetId: staffId,
        detailsJson,
        matchedStep: totpCheck.matchedStep,
        nowMs,
      }),
      db
        .prepare(`
          UPDATE platform_staff
          SET status = ?, updated_at_ms = ?
          WHERE staff_id = ?
            AND EXISTS(
              SELECT 1 FROM saas_audit_log WHERE id = ? AND action = 'TEAM_STATUS_UPDATE' AND target_id = ?
            )
        `)
        .bind(nextStatus, nowMs, staffId, auditId, staffId),
      db
        .prepare(`
          UPDATE platform_staff_sessions
          SET revoked_at_ms = ?
          WHERE staff_id = ?
            AND ? <> 'ACTIVE'
            AND revoked_at_ms IS NULL
            AND EXISTS(
              SELECT 1 FROM saas_audit_log WHERE id = ? AND action = 'TEAM_STATUS_UPDATE' AND target_id = ?
            )
        `)
        .bind(nowMs, staffId, nextStatus, auditId, staffId),
      db
        .prepare(`
          UPDATE saas_support_sessions
          SET ended_at_ms = ?
          WHERE ended_at_ms IS NULL
            AND ? <> 'ACTIVE'
            AND (
              admin_session_hash IN (SELECT token_hash FROM platform_staff_sessions WHERE staff_id = ?)
              OR actor_subject IN (SELECT COALESCE(google_subject, staff_id) FROM platform_staff WHERE staff_id = ?)
            )
            AND EXISTS(
              SELECT 1 FROM saas_audit_log WHERE id = ? AND action = 'TEAM_STATUS_UPDATE' AND target_id = ?
            )
        `)
        .bind(nowMs, nextStatus, staffId, staffId, auditId, staffId),
    ]);

    const insertedAudit = Array.isArray(batchRes[0]?.results) && batchRes[0].results.length > 0;
    if (!insertedAudit) {
      return { status: 'totp-denied' as const, code: 'TOTP_CODE_REPLAYED', message: 'This TOTP code step was already used.' };
    }
    const revokedSessions = nextStatus === 'ACTIVE' ? 0 : Number(batchRes[2]?.meta?.changes || 0);
    return {
      status: 'ok' as const,
      staff: await fetchStaffMemberById(db, staffId),
      revokedSessions,
    };
  } catch (err) {
    if (isLastSuperAdminError(err)) {
      return {
        status: 'conflict' as const,
        code: 'LAST_SUPER_ADMIN_PROTECTED',
        message: 'Cannot suspend or revoke the last active Super Admin.',
      };
    }
    if (isUniqueConstraintError(err)) {
      return { status: 'totp-denied' as const, code: 'TOTP_CODE_REPLAYED', message: 'This TOTP code step was already used.' };
    }
    throw err;
  }
}

export async function resetPlatformStaffTotp(
  db: D1DatabaseLike,
  {
    principal,
    env,
    staffId,
    totpCode,
    reason,
  }: {
    readonly principal: PlatformAdminPrincipal;
    readonly env: TeamTotpEnvView;
    readonly staffId: unknown;
    readonly totpCode: unknown;
    readonly reason: unknown;
  },
) {
  const cleanReason = cleanText(reason, 8, 250);
  if (!isUuid(staffId) || !cleanReason) {
    return {
      status: 'invalid' as const,
      code: 'INVALID_TOTP_RESET',
      message: 'Valid staffId and audit reason (8–250 chars) are required.',
    };
  }

  const nowMs = Date.now();
  const totpCheck = await verifyCallerSuperAdminTotp(db, env, principal, totpCode, nowMs);
  if (!totpCheck.ok) {
    return { status: (totpCheck.rateLimited ? 'rate-limited' : 'totp-denied') as 'rate-limited' | 'totp-denied', code: totpCheck.code, message: totpCheck.message };
  }

  const existing = await fetchStaffMemberById(db, staffId);
  if (!existing) {
    return { status: 'not-found' as const, code: 'STAFF_NOT_FOUND', message: 'Operator not found.' };
  }

  const inviteToken = createOpaqueStaffInviteToken();
  const inviteHash = await hashOpaqueSessionToken(inviteToken);
  if (!inviteHash) {
    return { status: 'unavailable' as const, code: 'INVITE_TOKEN_ERROR', message: 'Could not create reset token.' };
  }
  const expiresAtMs = nowMs + STAFF_INVITE_TTL_MS;
  const auditId = await deriveAdminTotpStepAuditUuid(principal.subject, totpCheck.matchedStep);
  const detailsJson = JSON.stringify({
    previousFactorVersion: existing.factorVersion,
    newFactorVersion: existing.factorVersion + 1,
    reason: cleanReason,
    totpOtpStep: totpCheck.matchedStep,
  });

  if (typeof db.batch !== 'function') {
    return { status: 'unavailable' as const, code: 'CONTROL_DB_UNAVAILABLE', message: 'Control database unavailable.' };
  }
  let batchRes: readonly D1QueryResultLike[];
  try {
    batchRes = await db.batch<D1QueryResultLike>([
      buildStepUpAuditStatement(db, {
        auditId,
        principal,
        action: 'TEAM_TOTP_RESET',
        targetId: staffId,
        detailsJson,
        matchedStep: totpCheck.matchedStep,
        nowMs,
      }),
      db
        .prepare(`
          UPDATE platform_staff
          SET factor_version = factor_version + 1,
              updated_at_ms = ?
          WHERE staff_id = ?
            AND EXISTS(
              SELECT 1 FROM saas_audit_log WHERE id = ? AND action = 'TEAM_TOTP_RESET' AND target_id = ?
            )
        `)
        .bind(nowMs, staffId, auditId, staffId),
      db
        .prepare(`
          UPDATE platform_staff_sessions
          SET revoked_at_ms = ?
          WHERE staff_id = ?
            AND revoked_at_ms IS NULL
            AND EXISTS(
              SELECT 1 FROM saas_audit_log WHERE id = ? AND action = 'TEAM_TOTP_RESET' AND target_id = ?
            )
        `)
        .bind(nowMs, staffId, auditId, staffId),
      db
        .prepare(`
          UPDATE saas_support_sessions
          SET ended_at_ms = ?
          WHERE ended_at_ms IS NULL
            AND (
              admin_session_hash IN (SELECT token_hash FROM platform_staff_sessions WHERE staff_id = ?)
              OR actor_subject IN (SELECT COALESCE(google_subject, staff_id) FROM platform_staff WHERE staff_id = ?)
            )
            AND EXISTS(
              SELECT 1 FROM saas_audit_log WHERE id = ? AND action = 'TEAM_TOTP_RESET' AND target_id = ?
            )
        `)
        .bind(nowMs, staffId, staffId, auditId, staffId),
      db
        .prepare(`
          UPDATE platform_staff_invitations
          SET revoked_at_ms = ?
          WHERE staff_id = ?
            AND consumed_at_ms IS NULL
            AND revoked_at_ms IS NULL
            AND EXISTS(
              SELECT 1 FROM saas_audit_log WHERE id = ? AND action = 'TEAM_TOTP_RESET' AND target_id = ?
            )
        `)
        .bind(nowMs, staffId, auditId, staffId),
      db
        .prepare(`
          INSERT INTO platform_staff_invitations(
            invite_hash, staff_id, purpose,
            pending_google_issuer, pending_google_subject,
            pending_totp_ciphertext, pending_totp_iv, pending_totp_kek_version,
            created_by_subject, created_at_ms, expires_at_ms, consumed_at_ms, revoked_at_ms
          )
          SELECT ?, ?, 'TOTP_RESET', NULL, NULL, NULL, NULL, NULL, ?, ?, ?, NULL, NULL
          WHERE EXISTS(
            SELECT 1 FROM saas_audit_log WHERE id = ? AND action = 'TEAM_TOTP_RESET' AND target_id = ?
          )
        `)
        .bind(inviteHash, staffId, principal.subject, nowMs, expiresAtMs, auditId, staffId),
    ]);
  } catch (err) {
    if (isLastSuperAdminError(err)) {
      return {
        status: 'conflict' as const,
        code: 'LAST_SUPER_ADMIN_PROTECTED',
        message: 'Cannot reset TOTP for the last active Super Admin.',
      };
    }
    if (isUniqueConstraintError(err)) {
      return { status: 'totp-denied' as const, code: 'TOTP_CODE_REPLAYED', message: 'This TOTP code step was already used.' };
    }
    throw err;
  }

  const insertedAudit = Array.isArray(batchRes[0]?.results) && batchRes[0].results.length > 0;
  if (!insertedAudit) {
    return { status: 'totp-denied' as const, code: 'TOTP_CODE_REPLAYED', message: 'This TOTP code step was already used.' };
  }

  return {
    status: 'ok' as const,
    staff: await fetchStaffMemberById(db, staffId),
    inviteToken,
    expiresAtMs,
    revokedSessions: Number(batchRes[2]?.meta?.changes || 0),
  };
}

export async function revokePlatformStaffSessions(
  db: D1DatabaseLike,
  {
    principal,
    staffId,
    reason,
  }: {
    readonly principal: PlatformAdminPrincipal;
    readonly staffId: unknown;
    readonly reason?: unknown;
  },
) {
  if (!isUuid(staffId)) {
    return { status: 'invalid' as const, code: 'INVALID_STAFF_ID', message: 'Valid staffId UUID is required.' };
  }
  const existing = await fetchStaffMemberById(db, staffId);
  if (!existing) {
    return { status: 'not-found' as const, code: 'STAFF_NOT_FOUND', message: 'Operator not found.' };
  }
  const cleanReason = cleanText(reason, 0, 250) ?? 'Manual session revocation by Super Admin';
  const nowMs = Date.now();
  const auditId = crypto.randomUUID();
  const detailsJson = JSON.stringify({
    reason: cleanReason,
    revokedBy: principal.subject,
  });

  if (typeof db.batch !== 'function') {
    return { status: 'unavailable' as const, code: 'CONTROL_DB_UNAVAILABLE', message: 'Control database unavailable.' };
  }
  const batchRes = await db.batch<D1QueryResultLike>([
    db
      .prepare(`
        UPDATE platform_staff_sessions
        SET revoked_at_ms = ?
        WHERE staff_id = ? AND revoked_at_ms IS NULL
      `)
      .bind(nowMs, staffId),
    db
      .prepare(`
        UPDATE saas_support_sessions
        SET ended_at_ms = ?
        WHERE ended_at_ms IS NULL
          AND (
            admin_session_hash IN (SELECT token_hash FROM platform_staff_sessions WHERE staff_id = ?)
            OR actor_subject IN (SELECT COALESCE(google_subject, staff_id) FROM platform_staff WHERE staff_id = ?)
          )
      `)
      .bind(nowMs, staffId, staffId),
    db
      .prepare(`
        INSERT INTO saas_audit_log(
          id, actor_type, actor_id, owner_account_id, shop_id, action, target_type, target_id, details_json, created_at_ms
        )
        VALUES (?, 'ADMIN', ?, NULL, NULL, 'TEAM_SESSIONS_REVOKE', 'PLATFORM_STAFF', ?, ?, ?)
      `)
      .bind(auditId, principal.subject, staffId, detailsJson, nowMs),
  ]);

  return {
    status: 'ok' as const,
    staffId,
    revokedSessions: Number(batchRes[0]?.meta?.changes || 0),
  };
}
