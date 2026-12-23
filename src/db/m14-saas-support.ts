/**
 * M14-W1: Support Access Consent Requests & Time-Bound Support Sessions
 * (Owner-approved 30m consent -> 10m default extendable +10/+15 up to 60m cap,
 * plus Super Admin live 6-digit TOTP emergency override hidden from Owner audit).
 *
 * Security & D1 invariants:
 * - Every call requires a live Super Admin session (`CURRENT_PLATFORM_ADMIN_FROM`)
 *   verified inside Control D1.
 * - Normal Support mode requires an active Owner-approved request (`status='APPROVED'`,
 *   not revoked, not expired) and refuses security-frozen shops.
 * - Super Admin TOTP override verifies a live 6-digit TOTP code against the stored
 *   encrypted browser factor (`readBrowserAdminFactorRecord`) or `PLATFORM_TOTP_SECRET`,
 *   works on frozen shops too, sets `owner_visible = 0`, and logs exclusively in
 *   `saas_audit_log` (never exposed to Owner audit views).
 */
import type {
  D1DatabaseLike,
  D1QueryResultLike,
  OwnerWorkerEnv,
} from '../types/worker-env.js';
import {
  matchingStep,
} from '../auth/platform-superadmin-session.ts';
import { readBrowserAdminFactorRecord } from '../auth/browser-first-admin-setup.ts';
import { requirePlatformSaasAdmin } from './m14-saas-commerce.ts';
import {
  ALLOWED_SUPPORT_EXTEND_MINUTES,
  HEX_TOTP_SECRET_RE,
  SUPPORT_REQUEST_STATUSES,
  SUPPORT_REQUEST_TTL_MS,
  SUPPORT_SESSION_DEFAULT_MS,
  SUPPORT_SESSION_MAX_MS,
  TOTP_CODE_RE,
  cleanText,
  isUniqueConstraintError,
  isUuid,
  parseIntInRange,
  parseSafeLimit,
  parseTimestampMs,
  safeJsonParse,
} from './m14-saas-validation.ts';

interface SupportRequestRow {
  readonly request_id: string;
  readonly shop_id: string;
  readonly display_name?: string | null;
  readonly owner_account_id: string | null;
  readonly requested_by_subject: string;
  readonly reason: string;
  readonly status: string;
  readonly requested_at_ms: number;
  readonly request_expires_at_ms: number;
  readonly decided_at_ms: number | null;
  readonly approved_until_ms: number | null;
  readonly revoked_at_ms: number | null;
}

interface SupportSessionRow {
  readonly session_id: string;
  readonly shop_id: string;
  readonly display_name?: string | null;
  readonly request_id: string | null;
  readonly access_mode: string;
  readonly owner_visible: number;
  readonly actor_subject: string;
  readonly admin_session_hash: string;
  readonly reason: string;
  readonly totp_otp_step: number | null;
  readonly started_at_ms: number;
  readonly expires_at_ms: number;
  readonly max_expires_at_ms: number;
  readonly extensions_count: number;
  readonly ended_at_ms: number | null;
}

interface SupportEventRow {
  readonly event_id: string;
  readonly session_id: string;
  readonly shop_id: string;
  readonly event_type: string;
  readonly owner_visible: number;
  readonly actor_subject: string;
  readonly details_json: string;
  readonly created_at_ms: number;
}

function mapRequestRow(row: SupportRequestRow, nowMs: number): Record<string, unknown> {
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
    ownerAccountId: row.owner_account_id,
    requestedBySubject: row.requested_by_subject,
    reason: row.reason,
    status: row.status,
    effectiveStatus,
    requestedAtMs: Number(row.requested_at_ms),
    requestExpiresAtMs: Number(row.request_expires_at_ms),
    decidedAtMs: row.decided_at_ms != null ? Number(row.decided_at_ms) : null,
    approvedUntilMs: row.approved_until_ms != null ? Number(row.approved_until_ms) : null,
    revokedAtMs: row.revoked_at_ms != null ? Number(row.revoked_at_ms) : null,
  };
}

function mapSessionRow(row: SupportSessionRow, nowMs: number): Record<string, unknown> {
  const active = row.ended_at_ms === null && Number(row.expires_at_ms) > nowMs;
  return {
    sessionId: row.session_id,
    shopId: row.shop_id,
    businessName: row.display_name || '',
    requestId: row.request_id,
    accessMode: row.access_mode,
    ownerVisible: Number(row.owner_visible) === 1,
    actorSubject: row.actor_subject,
    reason: row.reason,
    startedAtMs: Number(row.started_at_ms),
    expiresAtMs: Number(row.expires_at_ms),
    maxExpiresAtMs: Number(row.max_expires_at_ms),
    extensionsCount: Number(row.extensions_count),
    endedAtMs: row.ended_at_ms != null ? Number(row.ended_at_ms) : null,
    active,
  };
}

export async function deriveAdminTotpStepAuditUuid(
  actorSubject: string,
  totpStep: number,
): Promise<string> {
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(`m14-admin-totp-step-v1:${actorSubject}:${totpStep}`),
  );
  const hex = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

async function resolveAdminTotpSecret(
  db: D1DatabaseLike,
  env: Partial<OwnerWorkerEnv> | Record<string, unknown> | null | undefined,
): Promise<string | null> {
  try {
    const record = await readBrowserAdminFactorRecord({
      CONTROL_DB: db,
      PLATFORM_FACTOR_ENCRYPTION_KEY:
        typeof env?.PLATFORM_FACTOR_ENCRYPTION_KEY === 'string'
          ? env.PLATFORM_FACTOR_ENCRYPTION_KEY
          : undefined,
    });
    if (record?.secret && HEX_TOTP_SECRET_RE.test(record.secret)) {
      return record.secret.toLowerCase();
    }
  } catch {
    // Fall back to PLATFORM_TOTP_SECRET when browser factor table is not enrolled.
  }
  const envSecret = env?.PLATFORM_TOTP_SECRET;
  if (typeof envSecret === 'string' && HEX_TOTP_SECRET_RE.test(envSecret.trim())) {
    return envSecret.trim().toLowerCase();
  }
  return null;
}

/** 1. List Support Access Requests (Super Admin only). */
export async function listSaasSupportRequests(
  db: D1DatabaseLike | null | undefined,
  sessionToken: unknown,
  { shopId = null, status = 'ALL', limit = 50, nowMs = Date.now() }: Record<string, unknown> = {},
): Promise<Record<string, unknown>> {
  if (typeof db?.prepare !== 'function') return { status: 'unavailable' };
  const admin = await requirePlatformSaasAdmin(db, sessionToken);
  if (!admin) return { status: 'denied' };

  const ts = parseTimestampMs(nowMs) ?? Date.now();
  const safeLimit = parseSafeLimit(limit, 50, 200);
  const filterStatus = typeof status === 'string' && SUPPORT_REQUEST_STATUSES.has(status.trim().toUpperCase())
    ? status.trim().toUpperCase()
    : null;
  const clauses: string[] = [];
  const binds: unknown[] = [];
  if (isUuid(shopId)) {
    clauses.push('req.shop_id = ?');
    binds.push(shopId);
  }
  if (filterStatus) {
    clauses.push('req.status = ?');
    binds.push(filterStatus);
  }
  const whereSql = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
  const res = await db
    .prepare(`
      SELECT req.*, r.display_name
      FROM saas_support_access_requests req
      LEFT JOIN platform_shop_reservations r ON r.shop_id = req.shop_id
      ${whereSql}
      ORDER BY req.requested_at_ms DESC
      LIMIT ?
    `)
    .bind(...binds, safeLimit)
    .all<SupportRequestRow>();

  return {
    status: 'ok',
    requests: (res?.results || []).map((row) => mapRequestRow(row, ts)),
  };
}

/** 2. Create a Support Access Consent Request (30-min Owner approval window). */
export async function createSaasSupportRequest(
  db: D1DatabaseLike | null | undefined,
  sessionToken: unknown,
  { shopId, reason, nowMs = Date.now() }: Record<string, unknown> = {},
): Promise<Record<string, unknown>> {
  if (typeof db?.prepare !== 'function' || typeof db?.batch !== 'function') {
    return { status: 'unavailable' };
  }
  const admin = await requirePlatformSaasAdmin(db, sessionToken);
  if (!admin) return { status: 'denied' };

  const ts = parseTimestampMs(nowMs) ?? Date.now();
  const cleanReason = cleanText(reason, 8, 250);
  if (!isUuid(shopId) || !cleanReason) {
    return { status: 'invalid', message: 'Valid shopId and reason (8–250 chars) are required.' };
  }

  const shop = await db
    .prepare('SELECT shop_id, display_name FROM platform_shop_reservations WHERE shop_id = ? LIMIT 1')
    .bind(shopId)
    .first<{ readonly shop_id?: string; readonly display_name?: string }>();
  if (!shop?.shop_id) return { status: 'not-found', message: 'Shop not found.' };

  const billing = await db
    .prepare('SELECT owner_account_id FROM saas_shop_billing_state WHERE shop_id = ? LIMIT 1')
    .bind(shopId)
    .first<{ readonly owner_account_id?: string }>();
  const ownerAccountId = billing?.owner_account_id ?? null;

  const requestId = crypto.randomUUID();
  const requestExpiresAtMs = ts + SUPPORT_REQUEST_TTL_MS;
  const auditId = crypto.randomUUID();
  const h = admin.sessionHash;

  const results = await db.batch<D1QueryResultLike>([
    db
      .prepare(`
        INSERT INTO saas_support_access_requests(
          request_id, shop_id, owner_account_id, requested_by_subject, reason,
          status, requested_at_ms, request_expires_at_ms
        )
        SELECT ?, ?, ?, f.subject, ?, 'PENDING', ?, ? ${admin.fromSql}
        RETURNING request_id
      `)
      .bind(requestId, shopId, ownerAccountId, cleanReason, ts, requestExpiresAtMs, h),
    db
      .prepare(`
        INSERT INTO saas_audit_log(
          id, actor_type, actor_id, owner_account_id, shop_id, action, target_type, target_id, details_json, created_at_ms
        )
        SELECT ?, 'ADMIN', f.subject, ?, ?, 'SUPPORT_REQUEST_CREATED', 'SUPPORT_REQUEST', ?, ?, ? ${admin.fromSql}
          AND EXISTS(SELECT 1 FROM saas_support_access_requests WHERE request_id = ?)
      `)
      .bind(auditId, ownerAccountId, shopId, requestId, JSON.stringify({ reason: cleanReason, requestExpiresAtMs }), ts, h, requestId),
  ]);

  if (results[0]?.results?.length !== 1) return { status: 'denied' };

  return {
    status: 'created',
    request: {
      requestId,
      shopId,
      businessName: shop.display_name || '',
      ownerAccountId,
      requestedBySubject: admin.subject,
      reason: cleanReason,
      status: 'PENDING',
      effectiveStatus: 'PENDING',
      requestedAtMs: ts,
      requestExpiresAtMs,
    },
  };
}

/**
 * 3. Start a Support Session (default 10 min, max cap 60 min):
 * - Normal mode: requires Owner `APPROVED` request (unrevoked, unexpired) & non-security-frozen shop.
 * - Override mode (`overrideMode: true`): requires live 6-digit Super Admin TOTP + reason,
 *   works even on security-frozen shops, `owner_visible = 0`, logged exclusively in `saas_audit_log`.
 */
export async function startSaasSupportSession(
  db: D1DatabaseLike | null | undefined,
  sessionToken: unknown,
  {
    shopId,
    requestId = null,
    overrideMode = false,
    totpCode = '',
    reason = '',
    env = null,
    nowMs = Date.now(),
  }: Record<string, unknown> = {},
): Promise<Record<string, unknown>> {
  if (typeof db?.prepare !== 'function' || typeof db?.batch !== 'function') {
    return { status: 'unavailable' };
  }
  const admin = await requirePlatformSaasAdmin(db, sessionToken);
  if (!admin) return { status: 'denied' };

  const ts = parseTimestampMs(nowMs) ?? Date.now();
  if (!isUuid(shopId)) return { status: 'invalid', message: 'Valid shopId is required.' };

  const shop = await db
    .prepare('SELECT shop_id, display_name FROM platform_shop_reservations WHERE shop_id = ? LIMIT 1')
    .bind(shopId)
    .first<{ readonly shop_id?: string; readonly display_name?: string }>();
  if (!shop?.shop_id) return { status: 'not-found', message: 'Shop not found.' };

  const billing = await db
    .prepare('SELECT owner_account_id FROM saas_shop_billing_state WHERE shop_id = ? LIMIT 1')
    .bind(shopId)
    .first<{ readonly owner_account_id?: string }>();
  const ownerAccountId = billing?.owner_account_id ?? null;

  const sessionId = crypto.randomUUID();
  const eventId = crypto.randomUUID();
  const auditId = crypto.randomUUID();
  const expiresAtMs = ts + SUPPORT_SESSION_DEFAULT_MS;
  const maxExpiresAtMs = ts + SUPPORT_SESSION_MAX_MS;
  const h = admin.sessionHash;

  if (overrideMode === true) {
    const cleanReason = cleanText(reason, 8, 250);
    if (!cleanReason) {
      return { status: 'invalid', message: 'Emergency override reason (8–250 chars) is required.' };
    }

    // Record attempt atomically bounded to max 5 attempts per 60s window for this admin session
    const attemptId = crypto.randomUUID();
    const attemptRow = await db
      .prepare(`
        INSERT INTO saas_support_totp_attempts(attempt_id, admin_session_hash, attempted_at_ms)
        SELECT ?, ?, ? ${admin.fromSql}
          AND (
            SELECT COUNT(*) FROM saas_support_totp_attempts
            WHERE admin_session_hash = ? AND attempted_at_ms > ? - 60000
          ) < 5
        RETURNING attempt_id
      `)
      .bind(attemptId, h, ts, h, h, ts)
      .first<{ readonly attempt_id?: string }>();
    if (!attemptRow?.attempt_id) {
      const stillAdmin = await requirePlatformSaasAdmin(db, sessionToken);
      if (!stillAdmin) return { status: 'denied' };
      return {
        status: 'rate-limited',
        code: 'TOTP_RATE_LIMITED',
        message: 'Too many TOTP override attempts. Try again in a minute.',
      };
    }

    if (typeof totpCode !== 'string' || !TOTP_CODE_RE.test(totpCode.trim())) {
      return { status: 'totp-denied', message: 'Valid 6-digit Super Admin TOTP code is required.' };
    }
    const secret = await resolveAdminTotpSecret(
      db,
      env && typeof env === 'object' ? (env as Record<string, unknown>) : null,
    );
    if (!secret) {
      return { status: 'totp-denied', message: 'Super Admin TOTP factor is unavailable.' };
    }
    const currentStep = Math.floor(ts / 30_000);
    const matchedStep = await matchingStep(secret, totpCode.trim(), currentStep);
    if (matchedStep === null) {
      return { status: 'totp-denied', message: 'Invalid Super Admin TOTP verification code.' };
    }

    const overrideAuditId = await deriveAdminTotpStepAuditUuid(admin.subject, matchedStep);
    let results: readonly D1QueryResultLike[];
    try {
      results = await db.batch<D1QueryResultLike>([
        // Statement 0: atomic sentinel enforcing monotonic cross-surface TOTP step anti-replay in [currentStep-1, currentStep]
        db
          .prepare(`
            INSERT INTO saas_audit_log(
              id, actor_type, actor_id, owner_account_id, shop_id, action, target_type, target_id, details_json, created_at_ms
            )
            SELECT ?, 'ADMIN', f.subject, ?, ?, 'SUPPORT_OVERRIDE_START', 'SUPPORT_SESSION', ?, ?, ? ${admin.fromSql}
              AND ? BETWEEN ? AND ?
              AND NOT EXISTS(
                SELECT 1 FROM platform_admin_sessions p_sess
                WHERE p_sess.singleton = 1 AND p_sess.otp_step >= ?
              )
              AND NOT EXISTS(
                SELECT 1 FROM saas_support_sessions ss
                WHERE ss.actor_subject = f.subject AND ss.totp_otp_step >= ?
              )
              AND NOT EXISTS(
                SELECT 1 FROM saas_audit_log al
                WHERE al.actor_type = 'ADMIN'
                  AND al.actor_id = f.subject
                  AND al.action IN (
                    'SUPPORT_CONFIG_EDIT',
                    'TEAM_STAFF_INVITE',
                    'TEAM_ROLE_UPDATE',
                    'TEAM_STATUS_UPDATE',
                    'TEAM_TOTP_RESET',
                    'TEAM_STAFF_ENROLL'
                  )
                  AND CAST(json_extract(al.details_json, '$.totpOtpStep') AS INTEGER) >= ?
              )
            RETURNING id
          `)
          .bind(
            overrideAuditId,
            ownerAccountId,
            shopId,
            sessionId,
            JSON.stringify({
              reason: cleanReason,
              expiresAtMs,
              maxExpiresAtMs,
              totpVerified: true,
              totpOtpStep: matchedStep,
            }),
            ts,
            h,
            matchedStep,
            currentStep - 1,
            currentStep,
            matchedStep,
            matchedStep,
            matchedStep,
          ),
        db
          .prepare(`
            INSERT INTO saas_support_sessions(
              session_id, shop_id, request_id, access_mode, owner_visible,
              actor_subject, admin_session_hash, reason, totp_otp_step,
              started_at_ms, expires_at_ms, max_expires_at_ms, extensions_count, ended_at_ms
            )
            SELECT ?, ?, NULL, 'SUPER_ADMIN_TOTP_OVERRIDE', 0, f.subject, ?, ?, ?, ?, ?, ?, 0, NULL
            ${admin.fromSql}
              AND EXISTS(
                SELECT 1 FROM saas_audit_log
                WHERE id = ? AND action = 'SUPPORT_OVERRIDE_START' AND target_id = ?
              )
            RETURNING session_id
          `)
          .bind(
            sessionId,
            shopId,
            h,
            cleanReason,
            matchedStep,
            ts,
            expiresAtMs,
            maxExpiresAtMs,
            h,
            overrideAuditId,
            sessionId,
          ),
        db
          .prepare(`
            INSERT INTO saas_support_session_events(
              event_id, session_id, shop_id, event_type, owner_visible, actor_subject, details_json, created_at_ms
            )
            SELECT ?, ?, ?, 'START', 0, f.subject, ?, ? ${admin.fromSql}
              AND EXISTS(
                SELECT 1 FROM saas_audit_log
                WHERE id = ? AND action = 'SUPPORT_OVERRIDE_START' AND target_id = ?
              )
              AND EXISTS(
                SELECT 1 FROM saas_support_sessions WHERE session_id = ?
              )
          `)
          .bind(
            eventId,
            sessionId,
            shopId,
            JSON.stringify({ accessMode: 'SUPER_ADMIN_TOTP_OVERRIDE', expiresAtMs }),
            ts,
            h,
            overrideAuditId,
            sessionId,
            sessionId,
          ),
      ]);
    } catch (err: unknown) {
      if (isUniqueConstraintError(err)) {
        return {
          status: 'totp-denied',
          code: 'TOTP_CODE_REPLAYED',
          message: 'This TOTP code has already been used. Wait for the next 30-second code.',
        };
      }
      throw err;
    }

    if (results[0]?.results?.length !== 1 || results[1]?.results?.length !== 1) {
      const stillAdmin = await requirePlatformSaasAdmin(db, sessionToken);
      if (!stillAdmin) return { status: 'denied' };
      return {
        status: 'totp-denied',
        code: 'TOTP_CODE_REPLAYED',
        message: 'This TOTP code has already been used. Wait for the next 30-second code.',
      };
    }
    return {
      status: 'started',
      session: {
        sessionId,
        shopId,
        businessName: shop.display_name || '',
        requestId: null,
        accessMode: 'SUPER_ADMIN_TOTP_OVERRIDE',
        ownerVisible: false,
        actorSubject: admin.subject,
        reason: cleanReason,
        startedAtMs: ts,
        expiresAtMs,
        maxExpiresAtMs,
        extensionsCount: 0,
        endedAtMs: null,
        active: true,
      },
      auditId: overrideAuditId,
    };
  }

  // Normal Owner-Approved mode
  if (!isUuid(requestId)) {
    return { status: 'invalid', message: 'Valid approved requestId is required for standard support access.' };
  }

  // Preflight check for security-frozen shop (re-enforced atomically inside SQL Statement 0 below)
  const accessRow = await db
    .prepare('SELECT enabled FROM platform_shop_owner_access WHERE shop_id = ? LIMIT 1')
    .bind(shopId)
    .first<{ readonly enabled?: number }>();
  if (accessRow && Number(accessRow.enabled) === 0) {
    return {
      status: 'conflict',
      code: 'SHOP_SECURITY_FROZEN',
      message: 'Shop is security-frozen; Super Admin TOTP override is required.',
    };
  }

  const reqRow = await db
    .prepare('SELECT * FROM saas_support_access_requests WHERE request_id = ? AND shop_id = ? LIMIT 1')
    .bind(requestId, shopId)
    .first<SupportRequestRow>();
  if (!reqRow) return { status: 'not-found', message: 'Support access request not found.' };
  if (
    reqRow.status !== 'APPROVED' ||
    reqRow.revoked_at_ms !== null ||
    reqRow.approved_until_ms === null ||
    Number(reqRow.approved_until_ms) <= ts
  ) {
    return {
      status: 'conflict',
      code: 'REQUEST_NOT_APPROVED',
      message: 'Owner approval is required and must be active before starting support access.',
    };
  }

  const sessionReason = cleanText(reason, 8, 250) ?? reqRow.reason;
  const results = await db.batch<D1QueryResultLike>([
    db
      .prepare(`
        INSERT INTO saas_audit_log(
          id, actor_type, actor_id, owner_account_id, shop_id, action, target_type, target_id, details_json, created_at_ms
        )
        SELECT ?, 'ADMIN', f.subject, ?, ?, 'SUPPORT_SESSION_START', 'SUPPORT_SESSION', ?, ?, ? ${admin.fromSql}
          AND NOT EXISTS(
            SELECT 1 FROM platform_shop_owner_access oa
            WHERE oa.shop_id = ? AND oa.enabled = 0
          )
          AND EXISTS(
            SELECT 1 FROM saas_support_access_requests
            WHERE request_id = ? AND shop_id = ? AND status = 'APPROVED'
              AND revoked_at_ms IS NULL AND approved_until_ms > ?
          )
        RETURNING id
      `)
      .bind(
        auditId,
        ownerAccountId,
        shopId,
        sessionId,
        JSON.stringify({ requestId, reason: sessionReason, expiresAtMs, maxExpiresAtMs }),
        ts,
        h,
        shopId,
        requestId,
        shopId,
        ts,
      ),
    db
      .prepare(`
        UPDATE saas_support_access_requests
        SET status = 'CONSUMED'
        WHERE request_id = ? AND shop_id = ? AND status = 'APPROVED'
          AND revoked_at_ms IS NULL AND approved_until_ms > ?
          AND EXISTS(SELECT 1 FROM saas_audit_log WHERE id = ?)
        RETURNING request_id
      `)
      .bind(requestId, shopId, ts, auditId),
    db
      .prepare(`
        INSERT INTO saas_support_sessions(
          session_id, shop_id, request_id, access_mode, owner_visible,
          actor_subject, admin_session_hash, reason, totp_otp_step,
          started_at_ms, expires_at_ms, max_expires_at_ms, extensions_count, ended_at_ms
        )
        SELECT ?, ?, ?, 'OWNER_APPROVED', 1, f.subject, ?, ?, NULL, ?, ?, ?, 0, NULL
        ${admin.fromSql}
          AND EXISTS(SELECT 1 FROM saas_audit_log WHERE id = ?)
        RETURNING session_id
      `)
      .bind(sessionId, shopId, requestId, h, sessionReason, ts, expiresAtMs, maxExpiresAtMs, h, auditId),
    db
      .prepare(`
        INSERT INTO saas_support_session_events(
          event_id, session_id, shop_id, event_type, owner_visible, actor_subject, details_json, created_at_ms
        )
        SELECT ?, ?, ?, 'START', 1, f.subject, ?, ? ${admin.fromSql}
          AND EXISTS(SELECT 1 FROM saas_audit_log WHERE id = ?)
      `)
      .bind(
        eventId,
        sessionId,
        shopId,
        JSON.stringify({ accessMode: 'OWNER_APPROVED', requestId, expiresAtMs }),
        ts,
        h,
        auditId,
      ),
  ]);

  if (results[0]?.results?.length !== 1 || results[1]?.results?.length !== 1 || results[2]?.results?.length !== 1) {
    const latestAccess = await db
      .prepare('SELECT enabled FROM platform_shop_owner_access WHERE shop_id = ? LIMIT 1')
      .bind(shopId)
      .first<{ readonly enabled?: number }>();
    if (latestAccess && Number(latestAccess.enabled) === 0) {
      return {
        status: 'conflict',
        code: 'SHOP_SECURITY_FROZEN',
        message: 'Shop is security-frozen; Super Admin TOTP override is required.',
      };
    }
    return { status: 'conflict', code: 'REQUEST_NOT_APPROVED', message: 'Approved support request could not be consumed.' };
  }

  return {
    status: 'started',
    session: {
      sessionId,
      shopId,
      businessName: shop.display_name || '',
      requestId,
      accessMode: 'OWNER_APPROVED',
      ownerVisible: true,
      actorSubject: admin.subject,
      reason: sessionReason,
      startedAtMs: ts,
      expiresAtMs,
      maxExpiresAtMs,
      extensionsCount: 0,
      endedAtMs: null,
      active: true,
    },
    auditId,
  };
}

/** 4. Extend an active support session by +10 or +15 minutes, capped strictly at 60 min from started_at_ms. */
export async function extendSaasSupportSession(
  db: D1DatabaseLike | null | undefined,
  sessionToken: unknown,
  { sessionId, addMinutes = 10, nowMs = Date.now() }: Record<string, unknown> = {},
): Promise<Record<string, unknown>> {
  if (typeof db?.prepare !== 'function' || typeof db?.batch !== 'function') {
    return { status: 'unavailable' };
  }
  const admin = await requirePlatformSaasAdmin(db, sessionToken);
  if (!admin) return { status: 'denied' };

  const ts = parseTimestampMs(nowMs) ?? Date.now();
  const parsedMin = parseIntInRange(addMinutes, 10, 15);
  if (!isUuid(sessionId) || parsedMin === null || !ALLOWED_SUPPORT_EXTEND_MINUTES.has(parsedMin)) {
    return { status: 'invalid', message: 'Valid sessionId and addMinutes (10 or 15) are required.' };
  }

  const session = await db
    .prepare('SELECT * FROM saas_support_sessions WHERE session_id = ? LIMIT 1')
    .bind(sessionId)
    .first<SupportSessionRow>();
  if (!session) return { status: 'not-found', message: 'Support session not found.' };
  if (session.admin_session_hash !== admin.sessionHash) {
    return { status: 'denied' };
  }
  if (session.ended_at_ms !== null || Number(session.expires_at_ms) <= ts) {
    return { status: 'conflict', code: 'SESSION_INACTIVE', message: 'Support session is already ended or expired.' };
  }
  if (Number(session.expires_at_ms) >= Number(session.max_expires_at_ms)) {
    return { status: 'conflict', code: 'SUPPORT_SESSION_MAX_CAP', message: 'Support session has reached the maximum 60-minute cap.' };
  }

  const isOwnerApproved = session.access_mode === 'OWNER_APPROVED';
  if (isOwnerApproved) {
    const accessRow = await db
      .prepare('SELECT enabled FROM platform_shop_owner_access WHERE shop_id = ? LIMIT 1')
      .bind(session.shop_id)
      .first<{ readonly enabled?: number }>();
    if (accessRow && Number(accessRow.enabled) === 0) {
      return {
        status: 'conflict',
        code: 'SHOP_SECURITY_FROZEN',
        message: 'Shop is security-frozen; owner-approved support session cannot be extended.',
      };
    }
    if (!session.request_id) {
      return {
        status: 'conflict',
        code: 'REQUEST_REVOKED',
        message: 'Linked support request is missing or revoked.',
      };
    }
    const reqRow = await db
      .prepare('SELECT status, revoked_at_ms FROM saas_support_access_requests WHERE request_id = ? AND shop_id = ? LIMIT 1')
      .bind(session.request_id, session.shop_id)
      .first<{ readonly status?: string; readonly revoked_at_ms?: number | null }>();
    if (!reqRow || reqRow.status === 'REVOKED' || reqRow.revoked_at_ms != null) {
      return {
        status: 'conflict',
        code: 'REQUEST_REVOKED',
        message: 'Owner revoked support access; session cannot be extended.',
      };
    }
  }

  const addMs = parsedMin * 60 * 1000;
  const currentExtCount = Number(session.extensions_count);
  const expectedNewExpiry = Math.min(Number(session.expires_at_ms) + addMs, Number(session.max_expires_at_ms));
  const eventId = crypto.randomUUID();
  const auditId = crypto.randomUUID();
  const h = admin.sessionHash;
  const ownerVisible = Number(session.owner_visible) === 1 ? 1 : 0;

  const billing = await db
    .prepare('SELECT owner_account_id FROM saas_shop_billing_state WHERE shop_id = ? LIMIT 1')
    .bind(session.shop_id)
    .first<{ readonly owner_account_id?: string }>();
  const ownerAccountId = billing?.owner_account_id ?? null;

  const ownerApprovedSqlGuards = isOwnerApproved
    ? `AND NOT EXISTS(
         SELECT 1 FROM platform_shop_owner_access oa
         WHERE oa.shop_id = ? AND oa.enabled = 0
       )
       AND EXISTS(
         SELECT 1 FROM saas_support_access_requests r
         WHERE r.request_id = ? AND r.shop_id = ?
           AND r.status <> 'REVOKED' AND r.revoked_at_ms IS NULL
       )`
    : '';
  const extendSentinelBinds: unknown[] = [
    auditId,
    ownerAccountId,
    session.shop_id,
    ownerVisible === 1 ? 'SUPPORT_SESSION_EXTEND' : 'SUPPORT_OVERRIDE_EXTEND',
    sessionId,
    JSON.stringify({ addMinutes: parsedMin, newExpiresAtMs: expectedNewExpiry }),
    ts,
    h,
    sessionId,
    ts,
    h,
    currentExtCount,
  ];
  if (isOwnerApproved) {
    extendSentinelBinds.push(session.shop_id, session.request_id, session.shop_id);
  }

  const results = await db.batch<D1QueryResultLike>([
    db
      .prepare(`
        INSERT INTO saas_audit_log(
          id, actor_type, actor_id, owner_account_id, shop_id, action, target_type, target_id, details_json, created_at_ms
        )
        SELECT ?, 'ADMIN', f.subject, ?, ?, ?, 'SUPPORT_SESSION', ?, ?, ? ${admin.fromSql}
          AND EXISTS(
            SELECT 1 FROM saas_support_sessions
            WHERE session_id = ? AND ended_at_ms IS NULL AND expires_at_ms > ?
              AND expires_at_ms < max_expires_at_ms AND admin_session_hash = ?
              AND extensions_count = ?
          )
          ${ownerApprovedSqlGuards}
        RETURNING id
      `)
      .bind(...extendSentinelBinds),
    db
      .prepare(`
        UPDATE saas_support_sessions
        SET expires_at_ms = MIN(expires_at_ms + ?, max_expires_at_ms),
            extensions_count = extensions_count + 1
        WHERE session_id = ? AND ended_at_ms IS NULL AND expires_at_ms > ?
          AND expires_at_ms < max_expires_at_ms AND admin_session_hash = ?
          AND extensions_count = ?
          AND EXISTS(SELECT 1 FROM saas_audit_log WHERE id = ?)
        RETURNING session_id, expires_at_ms, extensions_count
      `)
      .bind(addMs, sessionId, ts, h, currentExtCount, auditId),
    db
      .prepare(`
        INSERT INTO saas_support_session_events(
          event_id, session_id, shop_id, event_type, owner_visible, actor_subject, details_json, created_at_ms
        )
        SELECT ?, ?, ?, 'EXTEND', ?, f.subject, ?, ? ${admin.fromSql}
          AND EXISTS(SELECT 1 FROM saas_audit_log WHERE id = ?)
      `)
      .bind(
        eventId,
        sessionId,
        session.shop_id,
        ownerVisible,
        JSON.stringify({ addMinutes: parsedMin, newExpiresAtMs: expectedNewExpiry }),
        ts,
        h,
        auditId,
      ),
  ]);

  const updated = results[1]?.results?.[0] as
    | { readonly session_id?: string; readonly expires_at_ms?: number; readonly extensions_count?: number }
    | undefined;
  if (results[0]?.results?.length !== 1 || !updated?.session_id) {
    return { status: 'conflict', code: 'SUPPORT_SESSION_MAX_CAP', message: 'Support session could not be extended.' };
  }

  return {
    status: 'extended',
    session: {
      sessionId,
      shopId: session.shop_id,
      accessMode: session.access_mode,
      ownerVisible: ownerVisible === 1,
      startedAtMs: Number(session.started_at_ms),
      expiresAtMs: Number(updated.expires_at_ms),
      maxExpiresAtMs: Number(session.max_expires_at_ms),
      extensionsCount: Number(updated.extensions_count),
      endedAtMs: null,
      active: true,
    },
    auditId,
  };
}

/** 5. End an active support session cleanly and append immutable END audit. */
export async function endSaasSupportSession(
  db: D1DatabaseLike | null | undefined,
  sessionToken: unknown,
  { sessionId, reason = 'Ended by Super Admin', nowMs = Date.now() }: Record<string, unknown> = {},
): Promise<Record<string, unknown>> {
  if (typeof db?.prepare !== 'function' || typeof db?.batch !== 'function') {
    return { status: 'unavailable' };
  }
  const admin = await requirePlatformSaasAdmin(db, sessionToken);
  if (!admin) return { status: 'denied' };

  const ts = parseTimestampMs(nowMs) ?? Date.now();
  const cleanReason = cleanText(reason, 0, 250);
  if (!isUuid(sessionId) || cleanReason === null) {
    return { status: 'invalid', message: 'Valid sessionId is required.' };
  }

  const session = await db
    .prepare('SELECT * FROM saas_support_sessions WHERE session_id = ? LIMIT 1')
    .bind(sessionId)
    .first<SupportSessionRow>();
  if (!session) return { status: 'not-found', message: 'Support session not found.' };
  if (session.ended_at_ms !== null) {
    return { status: 'conflict', code: 'SESSION_ALREADY_ENDED', message: 'Support session is already ended.' };
  }

  const billing = await db
    .prepare('SELECT owner_account_id FROM saas_shop_billing_state WHERE shop_id = ? LIMIT 1')
    .bind(session.shop_id)
    .first<{ readonly owner_account_id?: string }>();
  const ownerAccountId = billing?.owner_account_id ?? null;

  const eventId = crypto.randomUUID();
  const auditId = crypto.randomUUID();
  const h = admin.sessionHash;
  const ownerVisible = Number(session.owner_visible) === 1 ? 1 : 0;

  const results = await db.batch<D1QueryResultLike>([
    db
      .prepare(`
        INSERT INTO saas_audit_log(
          id, actor_type, actor_id, owner_account_id, shop_id, action, target_type, target_id, details_json, created_at_ms
        )
        SELECT ?, 'ADMIN', f.subject, ?, ?, ?, 'SUPPORT_SESSION', ?, ?, ? ${admin.fromSql}
          AND EXISTS(SELECT 1 FROM saas_support_sessions WHERE session_id = ? AND ended_at_ms IS NULL)
        RETURNING id
      `)
      .bind(
        auditId,
        ownerAccountId,
        session.shop_id,
        ownerVisible === 1 ? 'SUPPORT_SESSION_END' : 'SUPPORT_OVERRIDE_END',
        sessionId,
        JSON.stringify({ reason: cleanReason }),
        ts,
        h,
        sessionId,
      ),
    db
      .prepare(`
        UPDATE saas_support_sessions
        SET ended_at_ms = ?
        WHERE session_id = ? AND ended_at_ms IS NULL
          AND EXISTS(SELECT 1 FROM saas_audit_log WHERE id = ?)
        RETURNING session_id
      `)
      .bind(ts, sessionId, auditId),
    db
      .prepare(`
        INSERT INTO saas_support_session_events(
          event_id, session_id, shop_id, event_type, owner_visible, actor_subject, details_json, created_at_ms
        )
        SELECT ?, ?, ?, 'END', ?, f.subject, ?, ? ${admin.fromSql}
          AND EXISTS(SELECT 1 FROM saas_audit_log WHERE id = ?)
      `)
      .bind(eventId, sessionId, session.shop_id, ownerVisible, JSON.stringify({ reason: cleanReason }), ts, h, auditId),
  ]);

  if (results[0]?.results?.length !== 1 || results[1]?.results?.length !== 1) {
    return { status: 'conflict', code: 'SESSION_ALREADY_ENDED', message: 'Support session could not be ended.' };
  }
  return { status: 'ended', sessionId, endedAtMs: ts, auditId };
}

/** 6. List Support Sessions & Events (Super Admin only). */
export async function listSaasSupportSessions(
  db: D1DatabaseLike | null | undefined,
  sessionToken: unknown,
  { shopId = null, activeOnly = false, limit = 50, nowMs = Date.now() }: Record<string, unknown> = {},
): Promise<Record<string, unknown>> {
  if (typeof db?.prepare !== 'function') return { status: 'unavailable' };
  const admin = await requirePlatformSaasAdmin(db, sessionToken);
  if (!admin) return { status: 'denied' };

  const ts = parseTimestampMs(nowMs) ?? Date.now();
  const safeLimit = parseSafeLimit(limit, 50, 200);
  const clauses: string[] = [];
  const binds: unknown[] = [];
  if (isUuid(shopId)) {
    clauses.push('s.shop_id = ?');
    binds.push(shopId);
  }
  if (activeOnly === true) {
    clauses.push('s.ended_at_ms IS NULL AND s.expires_at_ms > ?');
    binds.push(ts);
  }
  const whereSql = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
  const sessionsRes = await db
    .prepare(`
      SELECT s.*, r.display_name
      FROM saas_support_sessions s
      LEFT JOIN platform_shop_reservations r ON r.shop_id = s.shop_id
      ${whereSql}
      ORDER BY s.started_at_ms DESC
      LIMIT ?
    `)
    .bind(...binds, safeLimit)
    .all<SupportSessionRow>();

  const eventsRes = isUuid(shopId)
    ? await db
        .prepare(`
          SELECT * FROM saas_support_session_events
          WHERE shop_id = ?
          ORDER BY created_at_ms DESC
          LIMIT ?
        `)
        .bind(shopId, safeLimit)
        .all<SupportEventRow>()
    : await db
        .prepare(`
          SELECT * FROM saas_support_session_events
          ORDER BY created_at_ms DESC
          LIMIT ?
        `)
        .bind(safeLimit)
        .all<SupportEventRow>();

  return {
    status: 'ok',
    sessions: (sessionsRes?.results || []).map((row) => mapSessionRow(row, ts)),
    events: (eventsRes?.results || []).map((ev) => ({
      eventId: ev.event_id,
      sessionId: ev.session_id,
      shopId: ev.shop_id,
      eventType: ev.event_type,
      ownerVisible: Number(ev.owner_visible) === 1,
      actorSubject: ev.actor_subject,
      details: safeJsonParse<Record<string, unknown>>(ev.details_json, {}),
      createdAtMs: Number(ev.created_at_ms),
    })),
  };
}
