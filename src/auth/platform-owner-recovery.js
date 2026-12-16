/**
 * M03/M04 Phase 3: Super Admin Owner Account Recovery & Shop Freeze Controls.
 *
 * Security invariants:
 * - Every mutation requires a live, TOTP-verified Super Admin session cookie
 *   (`CURRENT_PLATFORM_ADMIN_FROM`) fenced at SQL write time inside Control D1.
 * - Freezing a shop disables `platform_shop_owner_access` (automatically deleting
 *   active `platform_shop_owner_sessions` via 0005 trigger), revokes all trusted
 *   devices & quick PINs, bumps `security_epoch`, and writes an immutable audit row.
 * - Recovering an Owner Gmail bumps `security_epoch`, revokes all prior identities,
 *   sessions, trusted devices, and quick PINs, updates approved Gmail, writes an
 *   immutable `RECOVER_OWNER_GMAIL` audit row, and dispatches the recovery email
 *   via pluggable Brevo/Resend provider.
 */
import { normalizeGoogleGmail } from './google-id-token.js';
import { CURRENT_PLATFORM_ADMIN_FROM } from './platform-superadmin-session.js';
import { hashOpaqueSessionToken } from './session-token.js';
import { buildAccountRecoveryEmail, sendPlatformEmail } from '../notifications/email-provider.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const REASON_RE = /^[^\u0000-\u001f\u007f]{0,250}$/u;
const ADMIN_EXISTS_SQL = `EXISTS(SELECT 1 ${CURRENT_PLATFORM_ADMIN_FROM})`;

async function requireSuperAdmin(controlDb, sessionToken) {
  if (typeof controlDb?.prepare !== 'function') return null;
  const hash = await hashOpaqueSessionToken(sessionToken);
  if (!hash) return null;
  const row = await controlDb.prepare(`SELECT f.subject ${CURRENT_PLATFORM_ADMIN_FROM}`).bind(hash).first();
  return row?.subject ? { subject: row.subject, sessionHash: hash } : null;
}

async function readShopRecoverySnapshot(controlDb, shopId) {
  const shop = await controlDb.prepare(
    'SELECT shop_id, display_name FROM platform_shop_reservations WHERE shop_id = ? LIMIT 1',
  ).bind(shopId).first();
  if (!shop) return null;

  const ident = await controlDb.prepare(`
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
  `).bind(shopId, shopId, shopId).first().catch(() => null);

  const approval = await controlDb.prepare(
    'SELECT email FROM platform_owner_gmail_approvals WHERE shop_id = ? LIMIT 1',
  ).bind(shopId).first().catch(() => null);

  return {
    shopId: shop.shop_id,
    displayName: shop.display_name,
    currentEpoch: Math.max(1, Number(ident?.max_epoch ?? 1)),
    previousGmail: ident?.active_gmail || approval?.email || '',
    mobileKey: ident?.mobile_key || null,
    hasApprovalRow: Boolean(approval),
  };
}

/** Super Admin only: immediately freezes a shop and revokes all sessions, PINs, and trusted devices. */
export async function freezeOwnerShop(
  controlDb,
  sessionToken,
  { shopId, reason = 'Suspended by Super Admin', nowMs = Date.now() } = {},
) {
  if (typeof controlDb?.prepare !== 'function' || typeof controlDb?.batch !== 'function') {
    return { status: 'unavailable' };
  }
  if (typeof shopId !== 'string' || !UUID_RE.test(shopId) ||
      typeof reason !== 'string' || !REASON_RE.test(reason) ||
      !Number.isSafeInteger(nowMs) || nowMs <= 0) {
    return { status: 'invalid', message: 'Valid shopId and reason are required.' };
  }
  const admin = await requireSuperAdmin(controlDb, sessionToken);
  if (!admin) return { status: 'denied' };

  const snap = await readShopRecoverySnapshot(controlDb, shopId);
  if (!snap) return { status: 'not-found' };

  const nextEpoch = snap.currentEpoch + 1;
  const eventId = crypto.randomUUID();
  const h = admin.sessionHash;

  const results = await controlDb.batch([
    controlDb.prepare(`UPDATE platform_shop_owner_access SET enabled = 0 WHERE shop_id = ? AND ${ADMIN_EXISTS_SQL}`)
      .bind(shopId, h),
    controlDb.prepare(`DELETE FROM platform_shop_owner_sessions WHERE shop_id = ? AND ${ADMIN_EXISTS_SQL}`)
      .bind(shopId, h),
    controlDb.prepare(`
      UPDATE platform_shop_trusted_devices
      SET status = 'Revoked', revoked_at_ms = ?
      WHERE shop_id = ? AND status = 'Active' AND ${ADMIN_EXISTS_SQL}
    `).bind(nowMs, shopId, h),
    controlDb.prepare(`
      UPDATE platform_owner_quick_pins
      SET status = 'Revoked', updated_at_ms = ?
      WHERE shop_id = ? AND status = 'Active' AND ${ADMIN_EXISTS_SQL}
    `).bind(nowMs, shopId, h),
    controlDb.prepare(`
      UPDATE platform_owner_identities
      SET security_epoch = ?
      WHERE shop_id = ? AND status = 'Active' AND ${ADMIN_EXISTS_SQL}
    `).bind(nextEpoch, shopId, h),
    controlDb.prepare(`
      INSERT INTO platform_owner_recovery_events(
        event_id, shop_id, action, actor_subject, previous_gmail, new_gmail,
        new_security_epoch, reason, created_at_ms
      )
      SELECT ?, ?, 'FREEZE_SHOP', f.subject, ?, '', ?, ?, ? ${CURRENT_PLATFORM_ADMIN_FROM}
      RETURNING event_id
    `).bind(eventId, shopId, snap.previousGmail, nextEpoch, reason.trim(), nowMs, h),
  ]);

  if (results[5]?.results?.length !== 1) return { status: 'denied' };

  return {
    status: 'frozen',
    shopId,
    eventId,
    securityEpoch: nextEpoch,
  };
}

/** Super Admin only: unfreezes shop access (previously revoked devices & PINs stay revoked). */
export async function unfreezeOwnerShop(
  controlDb,
  sessionToken,
  { shopId, reason = 'Re-enabled by Super Admin', nowMs = Date.now() } = {},
) {
  if (typeof controlDb?.prepare !== 'function' || typeof controlDb?.batch !== 'function') {
    return { status: 'unavailable' };
  }
  if (typeof shopId !== 'string' || !UUID_RE.test(shopId) ||
      typeof reason !== 'string' || !REASON_RE.test(reason) ||
      !Number.isSafeInteger(nowMs) || nowMs <= 0) {
    return { status: 'invalid', message: 'Valid shopId and reason are required.' };
  }
  const admin = await requireSuperAdmin(controlDb, sessionToken);
  if (!admin) return { status: 'denied' };

  const snap = await readShopRecoverySnapshot(controlDb, shopId);
  if (!snap) return { status: 'not-found' };

  const eventId = crypto.randomUUID();
  const h = admin.sessionHash;
  const results = await controlDb.batch([
    controlDb.prepare(`UPDATE platform_shop_owner_access SET enabled = 1 WHERE shop_id = ? AND ${ADMIN_EXISTS_SQL}`)
      .bind(shopId, h),
    controlDb.prepare(`
      INSERT INTO platform_owner_recovery_events(
        event_id, shop_id, action, actor_subject, previous_gmail, new_gmail,
        new_security_epoch, reason, created_at_ms
      )
      SELECT ?, ?, 'UNFREEZE_SHOP', f.subject, ?, ?, ?, ?, ? ${CURRENT_PLATFORM_ADMIN_FROM}
      RETURNING event_id
    `).bind(eventId, shopId, snap.previousGmail, snap.previousGmail, snap.currentEpoch, reason.trim(), nowMs, h),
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
 * Bumps security_epoch, revokes all old sessions/devices/PINs/identities, updates
 * approved Gmail, logs an immutable recovery event, and dispatches recovery email.
 */
export async function recoverOwnerAccountGmail(
  env,
  sessionToken,
  { shopId, newGmail, reason = 'Owner account recovery', nowMs = Date.now(), fetchImpl = globalThis.fetch } = {},
) {
  const controlDb = env?.CONTROL_DB;
  if (typeof controlDb?.prepare !== 'function' || typeof controlDb?.batch !== 'function') {
    return { status: 'unavailable' };
  }
  const cleanGmail = typeof newGmail === 'string' ? normalizeGoogleGmail(newGmail.trim()) : null;
  if (typeof shopId !== 'string' || !UUID_RE.test(shopId) || !cleanGmail ||
      typeof reason !== 'string' || !REASON_RE.test(reason) ||
      !Number.isSafeInteger(nowMs) || nowMs <= 0) {
    return { status: 'invalid', message: 'Valid shopId, @gmail.com address, and reason are required.' };
  }
  const admin = await requireSuperAdmin(controlDb, sessionToken);
  if (!admin) return { status: 'denied' };

  const snap = await readShopRecoverySnapshot(controlDb, shopId);
  if (!snap) return { status: 'not-found' };

  const nextEpoch = snap.currentEpoch + 1;
  const newIdentityId = crypto.randomUUID();
  const eventId = crypto.randomUUID();
  const h = admin.sessionHash;

  const stmts = [
    controlDb.prepare(`DELETE FROM platform_shop_owner_sessions WHERE shop_id = ? AND ${ADMIN_EXISTS_SQL}`)
      .bind(shopId, h),
    controlDb.prepare(`
      UPDATE platform_shop_trusted_devices
      SET status = 'Revoked', revoked_at_ms = ?
      WHERE shop_id = ? AND status = 'Active' AND ${ADMIN_EXISTS_SQL}
    `).bind(nowMs, shopId, h),
    controlDb.prepare(`
      UPDATE platform_owner_quick_pins
      SET status = 'Revoked', updated_at_ms = ?
      WHERE shop_id = ? AND status = 'Active' AND ${ADMIN_EXISTS_SQL}
    `).bind(nowMs, shopId, h),
    controlDb.prepare(`
      UPDATE platform_owner_identities
      SET status = 'Revoked', revoked_at_ms = ?
      WHERE shop_id = ? AND status = 'Active' AND ${ADMIN_EXISTS_SQL}
    `).bind(nowMs, shopId, h),
    controlDb.prepare(`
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
    `).bind(newIdentityId, shopId, cleanGmail, snap.mobileKey, nextEpoch, nowMs, h, h),
    controlDb.prepare(`
      INSERT INTO platform_owner_recovery_events(
        event_id, shop_id, action, actor_subject, previous_gmail, new_gmail,
        new_security_epoch, reason, created_at_ms
      )
      SELECT ?, ?, 'RECOVER_OWNER_GMAIL', f.subject, ?, ?, ?, ?, ? ${CURRENT_PLATFORM_ADMIN_FROM}
      RETURNING event_id
    `).bind(eventId, shopId, snap.previousGmail, cleanGmail, nextEpoch, reason.trim(), nowMs, h),
  ];

  if (snap.hasApprovalRow) {
    stmts.push(
      controlDb.prepare(`
        UPDATE platform_owner_gmail_approvals
        SET email = ?, approved_by_subject = ?, approved_at_ms = ?
        WHERE shop_id = ? AND ${ADMIN_EXISTS_SQL}
      `).bind(cleanGmail, admin.subject, nowMs, shopId, h),
    );
  }

  const results = await controlDb.batch(stmts);
  if (results[5]?.results?.length !== 1) return { status: 'denied' };

  let emailResult = { sent: false, skipped: true, provider: 'disabled' };
  const loginOrigin = env?.OWNER_AUTH_ORIGIN || '';
  if (loginOrigin) {
    try {
      const template = buildAccountRecoveryEmail({
        businessName: snap.displayName,
        newGmail: cleanGmail,
        loginOrigin,
      });
      emailResult = await sendPlatformEmail(env, { to: cleanGmail, ...template }, { fetchImpl });
    } catch {
      emailResult = { sent: false, error: 'EMAIL_DISPATCH_ERROR' };
    }
  }

  return {
    status: 'recovered',
    shopId,
    eventId,
    previousGmail: snap.previousGmail,
    newGmail: cleanGmail,
    securityEpoch: nextEpoch,
    email: emailResult,
  };
}

/** Super Admin only: reads immutable owner recovery/freeze audit events. */
export async function listOwnerRecoveryEvents(controlDb, sessionToken, { shopId = null, limit = 50 } = {}) {
  if (typeof controlDb?.prepare !== 'function') return { status: 'unavailable' };
  const admin = await requireSuperAdmin(controlDb, sessionToken);
  if (!admin?.subject) return { status: 'denied' };

  const safeLimit = Number.isSafeInteger(limit) && limit >= 1 && limit <= 200 ? limit : 50;
  const query = typeof shopId === 'string' && UUID_RE.test(shopId)
    ? controlDb.prepare(`
        SELECT event_id AS eventId, shop_id AS shopId, action, actor_subject AS actorSubject,
               previous_gmail AS previousGmail, new_gmail AS newGmail,
               new_security_epoch AS newSecurityEpoch, reason, created_at_ms AS createdAtMs
        FROM platform_owner_recovery_events
        WHERE shop_id = ?
        ORDER BY created_at_ms DESC LIMIT ?
      `).bind(shopId, safeLimit)
    : controlDb.prepare(`
        SELECT event_id AS eventId, shop_id AS shopId, action, actor_subject AS actorSubject,
               previous_gmail AS previousGmail, new_gmail AS newGmail,
               new_security_epoch AS newSecurityEpoch, reason, created_at_ms AS createdAtMs
        FROM platform_owner_recovery_events
        ORDER BY created_at_ms DESC LIMIT ?
      `).bind(safeLimit);

  const res = await query.all();
  return { status: 'ok', events: res?.results || [] };
}
