/**
 * M03/M09 Phase 6: SaaS Control Center Per-Shop Feature Entitlements &
 * Premium Invoice Unlock Permission Grants (`invoices.premium`).
 *
 * Security invariants:
 * - Every write/list admin call requires a live, TOTP-verified Super Admin
 *   session cookie (`CURRENT_PLATFORM_ADMIN_FROM`) fenced at SQL write time inside Control D1.
 * - Grant/Revoke writes both `platform_shop_feature_grants` and an immutable
 *   `platform_shop_feature_grant_events` audit row in one atomic `batch`.
 * - Read helper for Owner Worker fails closed (`premiumInvoiceUnlocked: false`)
 *   when no active unexpired grant exists, while gracefully returning
 *   `tableReady: false` on older databases before migration 0015 is applied.
 */
import { CURRENT_PLATFORM_ADMIN_FROM } from './platform-superadmin-session.js';
import { hashOpaqueSessionToken } from './session-token.js';

export const PREMIUM_INVOICE_FEATURE = 'invoices.premium';
const ALLOWED_FEATURES = new Set([PREMIUM_INVOICE_FEATURE]);
const ALLOWED_GRANT_TYPES = new Set(['GRANT', 'TRIAL', 'PLAN']);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const REASON_RE = /^[^\u0000-\u001f\u007f]{0,250}$/u;
const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_DAYS = 3650;
const ADMIN_EXISTS_SQL = `EXISTS(SELECT 1 ${CURRENT_PLATFORM_ADMIN_FROM})`;

async function requireSuperAdmin(controlDb, sessionToken) {
  if (typeof controlDb?.prepare !== 'function') return null;
  const hash = await hashOpaqueSessionToken(sessionToken);
  if (!hash) return null;
  const row = await controlDb.prepare(`SELECT f.subject ${CURRENT_PLATFORM_ADMIN_FROM}`).bind(hash).first();
  return row?.subject ? { subject: row.subject, sessionHash: hash } : null;
}

async function hasGrantTable(controlDb) {
  if (typeof controlDb?.prepare !== 'function') return false;
  try {
    const row = await controlDb.prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'platform_shop_feature_grants' LIMIT 1",
    ).first();
    return Boolean(row?.name);
  } catch {
    return false;
  }
}

/**
 * Super Admin only: Grant or revoke a feature permission (e.g. `invoices.premium`)
 * for a specific Shop in Control D1 with immutable audit logging.
 */
export async function setPlatformShopFeatureGrant(
  controlDb,
  sessionToken,
  {
    shopId,
    featureKey = PREMIUM_INVOICE_FEATURE,
    enabled,
    grantType = 'GRANT',
    days = null,
    reason = '',
    nowMs = Date.now(),
  } = {},
) {
  if (typeof controlDb?.prepare !== 'function' || typeof controlDb?.batch !== 'function') {
    return { status: 'unavailable' };
  }
  if (typeof shopId !== 'string' || !UUID_RE.test(shopId)) {
    return { status: 'invalid', message: 'Valid shopId (UUID v4) is required.' };
  }
  if (typeof featureKey !== 'string' || !ALLOWED_FEATURES.has(featureKey)) {
    return { status: 'invalid', message: 'Unsupported featureKey.' };
  }
  if (typeof enabled !== 'boolean') {
    return { status: 'invalid', message: 'Boolean enabled flag is required.' };
  }
  const normalizedGrantType = typeof grantType === 'string' && ALLOWED_GRANT_TYPES.has(grantType.trim().toUpperCase())
    ? grantType.trim().toUpperCase()
    : null;
  if (!normalizedGrantType) {
    return { status: 'invalid', message: 'grantType must be GRANT, TRIAL, or PLAN.' };
  }
  if (typeof reason !== 'string' || !REASON_RE.test(reason)) {
    return { status: 'invalid', message: 'Reason must be plain text up to 250 characters.' };
  }
  if (!Number.isSafeInteger(nowMs) || nowMs <= 0) {
    return { status: 'invalid', message: 'Invalid timestamp.' };
  }

  let expiresAtMs = null;
  if (enabled && days !== null && days !== undefined && days !== '' && days !== 0) {
    const parsedDays = Number(days);
    if (!Number.isSafeInteger(parsedDays) || parsedDays < 1 || parsedDays > MAX_DAYS) {
      return { status: 'invalid', message: `Duration days must be empty/0 (lifetime) or 1–${MAX_DAYS}.` };
    }
    expiresAtMs = nowMs + parsedDays * DAY_MS;
  }

  const admin = await requireSuperAdmin(controlDb, sessionToken);
  if (!admin) return { status: 'denied' };

  const shop = await controlDb.prepare(
    'SELECT shop_id, display_name FROM platform_shop_reservations WHERE shop_id = ? LIMIT 1',
  ).bind(shopId).first();
  if (!shop) return { status: 'not-found', message: 'Shop not found.' };

  const cleanReason = reason.trim() || (enabled ? 'Premium invoice unlocked by Super Admin' : 'Premium invoice revoked by Super Admin');
  const eventId = crypto.randomUUID();
  const action = enabled ? 'GRANT' : 'REVOKE';
  const h = admin.sessionHash;

  const stmts = [
    controlDb.prepare(`
      INSERT INTO platform_shop_feature_grants(
        shop_id, feature_key, enabled, grant_type, expires_at_ms, reason, granted_by, updated_at_ms
      )
      SELECT ?, ?, ?, ?, ?, ?, f.subject, ? ${CURRENT_PLATFORM_ADMIN_FROM}
      ON CONFLICT(shop_id, feature_key) DO UPDATE SET
        enabled = excluded.enabled,
        grant_type = excluded.grant_type,
        expires_at_ms = excluded.expires_at_ms,
        reason = excluded.reason,
        granted_by = excluded.granted_by,
        updated_at_ms = excluded.updated_at_ms
      WHERE ${ADMIN_EXISTS_SQL}
    `).bind(
      shopId,
      featureKey,
      enabled ? 1 : 0,
      normalizedGrantType,
      enabled ? expiresAtMs : null,
      cleanReason,
      nowMs,
      h,
      h,
    ),
    controlDb.prepare(`
      INSERT INTO platform_shop_feature_grant_events(
        event_id, shop_id, feature_key, action, grant_type, expires_at_ms, actor_subject, reason, created_at_ms
      )
      SELECT ?, ?, ?, ?, ?, ?, f.subject, ?, ? ${CURRENT_PLATFORM_ADMIN_FROM}
      RETURNING event_id
    `).bind(
      eventId,
      shopId,
      featureKey,
      action,
      normalizedGrantType,
      enabled ? expiresAtMs : null,
      cleanReason,
      nowMs,
      h,
    ),
  ];

  const results = await controlDb.batch(stmts);
  if (!Array.isArray(results) || results.some(r => r?.success !== true)) {
    return { status: 'unavailable' };
  }
  if (results[1]?.results?.length !== 1) {
    return { status: 'denied' };
  }

  return {
    status: enabled ? 'granted' : 'revoked',
    eventId,
    shopId,
    businessName: shop.display_name,
    featureKey,
    enabled,
    grantType: normalizedGrantType,
    expiresAtMs: enabled ? expiresAtMs : null,
    reason: cleanReason,
    grantedBy: admin.subject,
    updatedAtMs: nowMs,
  };
}

/** Super Admin only: List per-shop feature grants and immutable audit events. */
export async function listPlatformShopFeatureGrants(
  controlDb,
  sessionToken,
  { shopId = null, limit = 50, nowMs = Date.now() } = {},
) {
  if (typeof controlDb?.prepare !== 'function') return { status: 'unavailable' };
  const admin = await requireSuperAdmin(controlDb, sessionToken);
  if (!admin?.subject) return { status: 'denied' };

  const safeLimit = Number.isSafeInteger(limit) ? Math.min(Math.max(limit, 1), 200) : 50;
  const filterShop = typeof shopId === 'string' && UUID_RE.test(shopId) ? shopId : null;

  const grantsRes = filterShop
    ? await controlDb.prepare(`
        SELECT g.shop_id, r.display_name, g.feature_key, g.enabled, g.grant_type,
               g.expires_at_ms, g.reason, g.granted_by, g.updated_at_ms
        FROM platform_shop_feature_grants g
        LEFT JOIN platform_shop_reservations r ON r.shop_id = g.shop_id
        WHERE g.shop_id = ?
        ORDER BY g.updated_at_ms DESC
        LIMIT ?
      `).bind(filterShop, safeLimit).all()
    : await controlDb.prepare(`
        SELECT g.shop_id, r.display_name, g.feature_key, g.enabled, g.grant_type,
               g.expires_at_ms, g.reason, g.granted_by, g.updated_at_ms
        FROM platform_shop_feature_grants g
        LEFT JOIN platform_shop_reservations r ON r.shop_id = g.shop_id
        ORDER BY g.updated_at_ms DESC
        LIMIT ?
      `).bind(safeLimit).all();

  const eventsRes = filterShop
    ? await controlDb.prepare(`
        SELECT event_id, shop_id, feature_key, action, grant_type, expires_at_ms,
               actor_subject, reason, created_at_ms
        FROM platform_shop_feature_grant_events
        WHERE shop_id = ?
        ORDER BY created_at_ms DESC
        LIMIT ?
      `).bind(filterShop, safeLimit).all()
    : await controlDb.prepare(`
        SELECT event_id, shop_id, feature_key, action, grant_type, expires_at_ms,
               actor_subject, reason, created_at_ms
        FROM platform_shop_feature_grant_events
        ORDER BY created_at_ms DESC
        LIMIT ?
      `).bind(safeLimit).all();

  const grants = (grantsRes?.results || []).map(row => {
    const exp = row.expires_at_ms !== null && row.expires_at_ms !== undefined ? Number(row.expires_at_ms) : null;
    const isActive = Number(row.enabled) === 1 && (exp === null || exp > nowMs);
    return {
      shopId: row.shop_id,
      businessName: row.display_name || '',
      featureKey: row.feature_key,
      enabled: Number(row.enabled) === 1,
      active: isActive,
      grantType: row.grant_type,
      expiresAtMs: exp,
      reason: row.reason || '',
      grantedBy: row.granted_by || '',
      updatedAtMs: Number(row.updated_at_ms || 0),
    };
  });

  const events = (eventsRes?.results || []).map(ev => ({
    eventId: ev.event_id,
    shopId: ev.shop_id,
    featureKey: ev.feature_key,
    action: ev.action,
    grantType: ev.grant_type,
    expiresAtMs: ev.expires_at_ms !== null && ev.expires_at_ms !== undefined ? Number(ev.expires_at_ms) : null,
    actorSubject: ev.actor_subject,
    reason: ev.reason || '',
    createdAtMs: Number(ev.created_at_ms || 0),
  }));

  return { status: 'ok', grants, events };
}

/**
 * Read-only shop entitlement check for Owner Worker (`GET /api/owner/settings/invoice-design`
 * and `POST /api/owner/invoice-profile`). Fails closed (`premiumInvoiceUnlocked: false`)
 * whenever `platform_shop_feature_grants` exists and no active grant is present.
 */
export async function readShopEntitlementsFromControlDb(controlDb, shopId, { nowMs = Date.now() } = {}) {
  if (typeof controlDb?.prepare !== 'function' || typeof shopId !== 'string' || !UUID_RE.test(shopId)) {
    return { tableReady: false, premiumInvoiceUnlocked: false, grantType: null, expiresAtMs: null };
  }
  const ready = await hasGrantTable(controlDb);
  if (!ready) {
    return { tableReady: false, premiumInvoiceUnlocked: false, grantType: null, expiresAtMs: null };
  }
  try {
    const row = await controlDb.prepare(`
      SELECT enabled, grant_type, expires_at_ms
      FROM platform_shop_feature_grants
      WHERE shop_id = ? AND feature_key = ?
      LIMIT 1
    `).bind(shopId, PREMIUM_INVOICE_FEATURE).first();
    if (!row || Number(row.enabled) !== 1) {
      return { tableReady: true, premiumInvoiceUnlocked: false, grantType: null, expiresAtMs: null };
    }
    const exp = row.expires_at_ms !== null && row.expires_at_ms !== undefined ? Number(row.expires_at_ms) : null;
    if (exp !== null && exp <= nowMs) {
      return { tableReady: true, premiumInvoiceUnlocked: false, grantType: row.grant_type || null, expiresAtMs: exp };
    }
    return {
      tableReady: true,
      premiumInvoiceUnlocked: true,
      grantType: row.grant_type || 'GRANT',
      expiresAtMs: exp,
    };
  } catch {
    return { tableReady: true, premiumInvoiceUnlocked: false, grantType: null, expiresAtMs: null };
  }
}
