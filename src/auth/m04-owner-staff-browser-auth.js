/**
 * M04/M03 Issue #867: Business-scoped Shop Staff Activation, PBKDF2-SHA256
 * Sign-In, Revocable Sessions & Server-Enforced RBAC adapter.
 *
 * Security invariants:
 * - Reuses M04 AUTH_POLICY, PBKDF2-SHA256 (WebCrypto + @noble/hashes fallback),
 *   canonical BD phone normalization, opaque 256-bit SHA-256-hashed tokens,
 *   and immutable `shop_identity` attestation.
 * - Never accepts browser-supplied Shop D1 bindings, client role claims, or
 *   legacy SHA-256 password hashes (`sha256:...`).
 * - Enforces SQL-time `shop_owner_write_grant` on Owner invite issuance/reissue,
 *   15-minute single-use activation tickets with per-attempt `consumed_nonce`,
 *   5-attempt / 15-minute atomic D1 login throttle, 30-min idle / 12-hour max
 *   sessions, and instant revocation on user status/password/role or role-status change.
 */
import { pbkdf2 } from '@noble/hashes/pbkdf2.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { AUTH_POLICY, createOfflinePasswordCredential } from './d1-auth-core.js';
import { createOpaqueSessionToken, hashOpaqueSessionToken } from './session-token.js';
import {
  canonicalStaffLoginPhone,
  requestValues,
  trustedShop,
} from './m04-shop-staff-session-scope.js';
import { nextOwnerRecordId } from '../db/m03-owner-record-id.js';

const TOKEN_RE = /^[0-9a-f]{64}$/;
const USER_ID_RE = /^USR-[A-Za-z0-9_-]{3,28}$/;
const NAME_RE = /^[^\u0000-\u001f\u007f]{1,120}$/u;
const ROLE_RE = /^[^\u0000-\u001f\u007f]{1,80}$/u;
const PBKDF2_STORED_RE = /^pbkdf2\$(\d{6,7})\$([0-9a-f]{48})\$([0-9a-f]{64})$/;
const INVITATION_LIFETIME_MS = 15 * 60_000;
const DB_NOW = "CAST(unixepoch('subsec') * 1000 AS INTEGER)";

const OWNER_AUTH = `EXISTS(SELECT 1 FROM shop_identity i
  JOIN shop_owner_write_grant g ON g.singleton=i.singleton
  WHERE i.singleton=1 AND i.shop_id=? AND i.database_id=? AND i.database_marker=?
    AND g.enabled=1 AND g.token_hash=?
    AND g.expires_at_ms > ${DB_NOW})`;

const hex = bytes => Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');

function hexToBytes(value) {
  const result = new Uint8Array(value.length / 2);
  for (let i = 0; i < result.length; i += 1) {
    result[i] = parseInt(value.slice(2 * i, 2 * i + 2), 16);
  }
  return result;
}

function fixedEqual(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

async function sha256TextHex(text) {
  const bytes = new TextEncoder().encode(text);
  const digest = new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', bytes));
  return hex(digest);
}

async function derivePbkdf2Hex(password, saltHex, iterations) {
  const passwordBytes = new TextEncoder().encode(password);
  const saltBytes = hexToBytes(saltHex);
  const key = await globalThis.crypto.subtle.importKey(
    'raw',
    passwordBytes,
    'PBKDF2',
    false,
    ['deriveBits'],
  );
  try {
    const bits = await globalThis.crypto.subtle.deriveBits(
      { name: 'PBKDF2', hash: 'SHA-256', salt: saltBytes, iterations },
      key,
      256,
    );
    return hex(new Uint8Array(bits));
  } catch (err) {
    if (err?.name !== 'NotSupportedError') throw err;
    return hex(pbkdf2(sha256, passwordBytes, saltBytes, { c: iterations, dkLen: 32 }));
  }
}

/** Formats a modern PBKDF2-SHA256 credential for `owner_staff_users.password_hash`. */
export async function hashOwnerStaffPassword(password) {
  if (typeof password !== 'string' || password.length < 8 || password.length > 1024) {
    return null;
  }
  const cred = await createOfflinePasswordCredential(password);
  return `pbkdf2$${cred.iterations}$${cred.passwordSalt}$${cred.passwordHash}`;
}

/** Verifies ONLY modern PBKDF2-SHA256 credentials; refuses legacy `sha256:` hashes. */
export async function verifyOwnerStaffPassword(password, storedHash) {
  if (typeof password !== 'string' || password.length < 1 || password.length > 1024) {
    return false;
  }
  if (typeof storedHash !== 'string') return false;
  const match = PBKDF2_STORED_RE.exec(storedHash);
  if (!match) return false;
  const iterations = Number(match[1]);
  if (!Number.isSafeInteger(iterations) ||
      iterations < AUTH_POLICY.passwordIterations ||
      iterations > 1_000_000) {
    return false;
  }
  const actual = await derivePbkdf2Hex(password, match[2], iterations);
  return fixedEqual(actual, match[3]);
}

function parseRolePermissions(raw) {
  try {
    const parsed = JSON.parse(raw || '{}');
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

export function extractAllowedModules(permissions) {
  if (!permissions || typeof permissions !== 'object' || Array.isArray(permissions)) return [];
  return Object.keys(permissions).filter(key => {
    const p = permissions[key];
    if (p === true) return true;
    return Boolean(
      p &&
      typeof p === 'object' &&
      (p.view === true ||
        p.add === true ||
        p.edit === true ||
        (p.delete !== undefined && p.delete !== false && p.delete !== 'disabled')),
    );
  });
}

/** Server-side RBAC check against a validated staff session payload. */
export function hasStaffModulePermission(session, moduleKey, action = 'view') {
  if (!session || session.authenticated !== true) return false;
  if (session.role === 'Administrator') return true;
  if (typeof moduleKey !== 'string' || !moduleKey) return false;
  const mod = session.permissions?.[moduleKey];
  if (mod === true) return true;
  if (!mod || typeof mod !== 'object') return false;
  if (action === 'delete') {
    return mod.delete !== undefined && mod.delete !== false && mod.delete !== 'disabled';
  }
  return mod[action] === true;
}

function validClock(nowMs) {
  return (
    Number.isSafeInteger(nowMs) &&
    nowMs > 0 &&
    Number.isSafeInteger(nowMs + AUTH_POLICY.sessionMaxMs) &&
    Number.isSafeInteger(nowMs + AUTH_POLICY.throttleResetMs)
  );
}

/**
 * Owner-only: creates a pending (`Inactive`) business-scoped staff user with a
 * random inaccessible PBKDF2 placeholder and a 15-minute single-use activation code.
 */
export async function issueOwnerStaffInvite(scope, { token, ownerSubject, payload, nowMs = Date.now() } = {}) {
  const parsed = requestValues(payload, ['fullName', 'mobile', 'roleName']);
  if (!parsed || typeof ownerSubject !== 'string' || !ownerSubject.trim() || !validClock(nowMs)) {
    return { status: 'invalid', message: 'Valid fullName, mobile, and roleName are required.' };
  }
  const fullName = typeof parsed.fullName === 'string' ? parsed.fullName.trim() : '';
  const roleName = typeof parsed.roleName === 'string' ? parsed.roleName.trim() : '';
  const phoneKey = canonicalStaffLoginPhone(parsed.mobile);
  if (!NAME_RE.test(fullName) || !ROLE_RE.test(roleName) || roleName.toLowerCase() === 'administrator' || !phoneKey) {
    return { status: 'invalid', message: 'Valid staff name, Bangladesh mobile, and non-Administrator role are required.' };
  }
  if (typeof scope?.shopDb?.batch !== 'function') return { status: 'denied' };
  const ownerDigest = await hashOpaqueSessionToken(token);
  if (!ownerDigest) return { status: 'denied' };
  const checked = await trustedShop(scope, scope.shopId);
  if (!checked) return { status: 'denied' };

  const db = checked.shopDb;
  const authBindings = [checked.shopId, checked.databaseId, checked.databaseMarker, ownerDigest];

  const precheck = await db.prepare(`
    SELECT
      ${OWNER_AUTH} AS allowed,
      EXISTS(SELECT 1 FROM owner_staff_roles WHERE role_name=? AND status='Active') AS role_ok,
      EXISTS(SELECT 1 FROM owner_staff_users WHERE mobile=?) AS mobile_taken
  `).bind(...authBindings, roleName, phoneKey).first();
  if (precheck?.allowed !== 1) return { status: 'denied' };
  if (precheck?.role_ok !== 1) {
    return { status: 'invalid', message: 'Selected role must be an active non-Administrator role.' };
  }
  if (precheck?.mobile_taken === 1) {
    return { status: 'conflict', message: 'A staff account with this mobile already exists in this shop.' };
  }

  const userId = nextOwnerRecordId('USR-', nowMs);
  const activationToken = createOpaqueSessionToken();
  const tokenHash = await hashOpaqueSessionToken(activationToken);
  const placeholderHash = await hashOwnerStaffPassword(createOpaqueSessionToken());
  const expiresAtMs = nowMs + INVITATION_LIFETIME_MS;
  const issuer = 'google:' + ownerSubject.trim();

  try {
    const [insUser, insTicket, gate] = await db.batch([
      db.prepare(`
        INSERT INTO owner_staff_users(
          user_id, full_name, mobile, role_name, password_hash, status,
          auth_version, created_at_ms, updated_at_ms
        )
        SELECT ?, ?, ?, ?, ?, 'Inactive', 1, ?, ?
        WHERE ${OWNER_AUTH}
          AND EXISTS(SELECT 1 FROM owner_staff_roles WHERE role_name=? AND status='Active')
          AND NOT EXISTS(SELECT 1 FROM owner_staff_users WHERE mobile=?)
        RETURNING user_id
      `).bind(userId, fullName, phoneKey, roleName, placeholderHash, nowMs, nowMs, ...authBindings, roleName, phoneKey),
      db.prepare(`
        INSERT INTO owner_staff_activation_tickets(
          token_hash, shop_id, user_id, issuer_subject, target_auth_version,
          role_name, issued_at_ms, expires_at_ms
        )
        SELECT ?, ?, u.user_id, ?, u.auth_version, u.role_name, ?, ?
        FROM owner_staff_users u
        JOIN owner_staff_roles r ON r.role_name = u.role_name AND r.status = 'Active'
        WHERE u.user_id = ? AND u.status = 'Inactive' AND ${OWNER_AUTH}
        RETURNING token_hash
      `).bind(tokenHash, checked.shopId, issuer, nowMs, expiresAtMs, userId, ...authBindings),
      db.prepare(`SELECT ${OWNER_AUTH} AS allowed`).bind(...authBindings),
    ]);
    if (!insUser?.success || !insTicket?.success || !gate?.success) {
      return { status: 'conflict', message: 'Could not issue staff invitation.' };
    }
    if (gate.results?.[0]?.allowed !== 1) return { status: 'denied' };
    if (insUser.results?.length !== 1 || insTicket.results?.length !== 1) {
      return { status: 'conflict', message: 'Staff invitation could not be recorded.' };
    }
    return {
      status: 'created',
      shopId: checked.shopId,
      userId,
      mobile: phoneKey,
      roleName,
      activationToken,
      expiresAtMs,
    };
  } catch {
    return { status: 'conflict', message: 'A staff account with this mobile already exists in this shop.' };
  }
}

/**
 * Owner-only: rotates an unconsumed/expired activation code for a pending
 * (`Inactive`) staff account without duplicating the user.
 */
export async function reissueOwnerStaffInvite(scope, { token, ownerSubject, userId, nowMs = Date.now() } = {}) {
  if (typeof userId !== 'string' || !USER_ID_RE.test(userId) ||
      typeof ownerSubject !== 'string' || !ownerSubject.trim() || !validClock(nowMs)) {
    return { status: 'invalid', message: 'Valid userId is required.' };
  }
  if (typeof scope?.shopDb?.batch !== 'function') return { status: 'denied' };
  const ownerDigest = await hashOpaqueSessionToken(token);
  if (!ownerDigest) return { status: 'denied' };
  const checked = await trustedShop(scope, scope.shopId);
  if (!checked) return { status: 'denied' };

  const db = checked.shopDb;
  const authBindings = [checked.shopId, checked.databaseId, checked.databaseMarker, ownerDigest];
  const activationToken = createOpaqueSessionToken();
  const tokenHash = await hashOpaqueSessionToken(activationToken);
  const expiresAtMs = nowMs + INVITATION_LIFETIME_MS;
  const issuer = 'google:' + ownerSubject.trim();

  const [upd, gate] = await db.batch([
    db.prepare(`
      UPDATE owner_staff_activation_tickets AS t
      SET token_hash=?, issuer_subject=?, issued_at_ms=?, expires_at_ms=?
      WHERE t.user_id=? AND t.shop_id=? AND t.consumed_at_ms IS NULL
        AND ${OWNER_AUTH}
        AND EXISTS(
          SELECT 1 FROM owner_staff_users u
          JOIN owner_staff_roles r ON r.role_name = u.role_name AND r.status = 'Active'
          WHERE u.user_id = t.user_id
            AND u.status = 'Inactive'
            AND u.role_name = t.role_name
            AND lower(trim(u.role_name)) <> 'administrator'
            AND u.auth_version = t.target_auth_version
        )
      RETURNING t.user_id
    `).bind(tokenHash, issuer, nowMs, expiresAtMs, userId, checked.shopId, ...authBindings),
    db.prepare(`SELECT ${OWNER_AUTH} AS allowed`).bind(...authBindings),
  ]);
  if (!upd?.success || !gate?.success) return { status: 'conflict', message: 'Invitation rotation failed.' };
  if (gate.results?.[0]?.allowed !== 1) return { status: 'denied' };
  if (upd.results?.length !== 1) {
    return { status: 'not-found', message: 'Pending staff invitation not found or already activated.' };
  }
  return {
    status: 'updated',
    shopId: checked.shopId,
    userId,
    activationToken,
    expiresAtMs,
  };
}

/**
 * Staff self-activation: redeems an unexpired single-use ticket for the bound
 * Shop, sets the staff member's own PBKDF2-SHA256 password, and activates the account.
 */
export async function activateOwnerStaffAccount(scope, input, { nowMs = Date.now() } = {}) {
  const deny = () => ({ activated: false });
  const parsed = requestValues(input, ['selectedShopId', 'activationToken', 'password']);
  if (!parsed ||
      typeof parsed.activationToken !== 'string' || !TOKEN_RE.test(parsed.activationToken) ||
      typeof parsed.password !== 'string' || parsed.password.length < 8 || parsed.password.length > 1024 ||
      !validClock(nowMs)) {
    return deny();
  }
  const checked = await trustedShop(scope, parsed.selectedShopId);
  if (!checked || typeof checked.shopDb?.batch !== 'function') return deny();

  try {
    const db = checked.shopDb;
    const tokenHash = await hashOpaqueSessionToken(parsed.activationToken);
    if (!tokenHash) return deny();

    const preTicket = await db.prepare(`
      SELECT user_id FROM owner_staff_activation_tickets
      WHERE token_hash=? AND shop_id=? AND consumed_at_ms IS NULL AND expires_at_ms > ?
    `).bind(tokenHash, checked.shopId, nowMs).first();
    if (!preTicket?.user_id) return deny();

    const pwHash = await hashOwnerStaffPassword(parsed.password);
    if (!pwHash) return deny();
    const nonce = createOpaqueSessionToken();

    const results = await db.batch([
      db.prepare(`
        UPDATE owner_staff_activation_tickets AS t
        SET consumed_at_ms=?, consumed_nonce=?
        WHERE t.token_hash=? AND t.shop_id=?
          AND t.consumed_at_ms IS NULL
          AND t.expires_at_ms > ?
          AND EXISTS(
            SELECT 1 FROM owner_staff_users u
            JOIN owner_staff_roles r ON r.role_name = u.role_name AND r.status = 'Active'
            WHERE u.user_id = t.user_id
              AND u.status = 'Inactive'
              AND u.role_name = t.role_name
              AND lower(trim(u.role_name)) <> 'administrator'
              AND u.auth_version = t.target_auth_version
          )
        RETURNING t.token_hash
      `).bind(nowMs, nonce, tokenHash, checked.shopId, nowMs),
      db.prepare(`
        UPDATE owner_staff_users
        SET password_hash=?, auth_version=auth_version+1, status='Active', updated_at_ms=?
        WHERE user_id=? AND status='Inactive' AND lower(trim(role_name)) <> 'administrator'
          AND EXISTS(
            SELECT 1 FROM owner_staff_activation_tickets t
            JOIN owner_staff_roles r ON r.role_name = owner_staff_users.role_name AND r.status = 'Active'
            WHERE t.user_id = owner_staff_users.user_id
              AND t.token_hash = ?
              AND t.shop_id = ?
              AND t.consumed_at_ms = ?
              AND t.consumed_nonce = ?
              AND t.target_auth_version = owner_staff_users.auth_version
              AND t.role_name = owner_staff_users.role_name
          )
        RETURNING user_id
      `).bind(pwHash, nowMs, preTicket.user_id, tokenHash, checked.shopId, nowMs, nonce),
    ]);

    if (results[0]?.results?.length !== 1 || results[1]?.results?.length !== 1) {
      return deny();
    }
    return { activated: true, shopId: checked.shopId, userId: preTicket.user_id };
  } catch {
    return deny();
  }
}

async function isLoginLocked(db, loginHash, nowMs) {
  const row = await db.prepare(
    'SELECT locked_until_ms, reset_at_ms FROM owner_staff_login_attempts WHERE login_hash=?',
  ).bind(loginHash).first();
  return Boolean(row && row.reset_at_ms > nowMs && row.locked_until_ms > nowMs);
}

async function recordLoginFailure(db, loginHash, nowMs) {
  const lockUntil = nowMs + AUTH_POLICY.loginLockMs;
  const resetAt = nowMs + AUTH_POLICY.throttleResetMs;
  await db.prepare(`
    INSERT INTO owner_staff_login_attempts(login_hash, failure_count, locked_until_ms, reset_at_ms)
    VALUES (?, 1, 0, ?)
    ON CONFLICT(login_hash) DO UPDATE SET
      failure_count = CASE
        WHEN owner_staff_login_attempts.locked_until_ms > 0 OR owner_staff_login_attempts.reset_at_ms <= ?
        THEN 1 ELSE MIN(owner_staff_login_attempts.failure_count + 1, 5) END,
      locked_until_ms = CASE
        WHEN owner_staff_login_attempts.locked_until_ms > 0 OR owner_staff_login_attempts.reset_at_ms <= ?
        THEN 0
        WHEN owner_staff_login_attempts.failure_count + 1 >= 5 THEN ?
        ELSE 0 END,
      reset_at_ms = ?
    WHERE owner_staff_login_attempts.locked_until_ms <= ?
  `).bind(loginHash, resetAt, nowMs, nowMs, lockUntil, resetAt, nowMs).run();
}

/**
 * Authenticates an active Shop staff user against the verified physical Shop D1
 * using normalized BD mobile + PBKDF2-SHA256 password and persistent throttling.
 */
export async function loginOwnerStaff(scope, input, { nowMs = Date.now() } = {}) {
  const deny = () => ({ authenticated: false });
  const parsed = requestValues(input, ['selectedShopId', 'mobile', 'password']);
  if (!parsed || !validClock(nowMs)) return deny();
  const phoneKey = canonicalStaffLoginPhone(parsed.mobile);
  if (!phoneKey || typeof parsed.password !== 'string' ||
      parsed.password.length < 1 || parsed.password.length > 1024) {
    return deny();
  }
  const checked = await trustedShop(scope, parsed.selectedShopId);
  if (!checked) return deny();

  const db = checked.shopDb;
  const loginHash = await sha256TextHex(`${checked.shopId}:${phoneKey}`);
  if (await isLoginLocked(db, loginHash, nowMs)) return deny();

  const row = await db.prepare(`
    SELECT u.user_id, u.full_name, u.mobile, u.role_name, u.password_hash, u.auth_version,
           r.permissions_json AS role_permissions_json, r.status AS role_status
    FROM owner_staff_users u
    LEFT JOIN owner_staff_roles r ON r.role_name = u.role_name
    WHERE u.mobile = ? AND u.status = 'Active'
      AND (u.role_name = 'Administrator' OR r.status = 'Active')
    LIMIT 1
  `).bind(phoneKey).first();

  if (!row || !await verifyOwnerStaffPassword(parsed.password, row.password_hash)) {
    await recordLoginFailure(db, loginHash, nowMs);
    return deny();
  }

  const token = createOpaqueSessionToken();
  const tokenHash = await hashOpaqueSessionToken(token);
  const expiresAtMs = nowMs + AUTH_POLICY.sessionMaxMs;

  const inserted = await db.prepare(`
    INSERT INTO owner_staff_sessions(
      token_hash, shop_id, user_id, user_auth_version, role_name,
      created_at_ms, last_activity_at_ms, expires_at_ms
    )
    SELECT ?, ?, u.user_id, u.auth_version, u.role_name, ?, ?, ?
    FROM owner_staff_users u
    WHERE u.user_id = ? AND u.status = 'Active'
      AND u.role_name = ? AND u.password_hash = ? AND u.auth_version = ?
      AND (u.role_name = 'Administrator' OR EXISTS(
        SELECT 1 FROM owner_staff_roles r WHERE r.role_name = u.role_name AND r.status = 'Active'
      ))
      AND NOT EXISTS(
        SELECT 1 FROM owner_staff_login_attempts t
        WHERE t.login_hash = ? AND t.reset_at_ms > ? AND t.locked_until_ms > ?
      )
    RETURNING token_hash
  `).bind(
    tokenHash, checked.shopId, nowMs, nowMs, expiresAtMs,
    row.user_id, row.role_name, row.password_hash, row.auth_version,
    loginHash, nowMs, nowMs,
  ).first();

  if (!inserted?.token_hash) return deny();

  await db.prepare(`
    DELETE FROM owner_staff_login_attempts
    WHERE login_hash = ? AND (locked_until_ms = 0 OR reset_at_ms <= ?)
  `).bind(loginHash, nowMs).run();

  const permissions = row.role_name === 'Administrator'
    ? { all: true }
    : parseRolePermissions(row.role_permissions_json);
  const allowedModules = row.role_name === 'Administrator'
    ? ['*']
    : extractAllowedModules(permissions);

  return {
    authenticated: true,
    shopId: checked.shopId,
    token,
    role: row.role_name,
    user: {
      id: row.user_id,
      name: row.full_name,
      mobile: row.mobile,
      role: row.role_name,
    },
    permissions,
    allowedModules,
  };
}

/**
 * Validates a Shop staff session token against immutable `shop_identity`,
 * idle/max expiry, current `user_auth_version`, active user, and active role.
 */
export async function validateOwnerStaffSession(scope, input, { nowMs = Date.now() } = {}) {
  const deny = () => ({ authenticated: false });
  const parsed = requestValues(input, ['selectedShopId', 'token']);
  if (!parsed || typeof parsed.token !== 'string' || !TOKEN_RE.test(parsed.token) || !validClock(nowMs)) {
    return deny();
  }
  const checked = await trustedShop(scope, parsed.selectedShopId);
  if (!checked) return deny();

  const db = checked.shopDb;
  const tokenHash = await hashOpaqueSessionToken(parsed.token);
  if (!tokenHash) return deny();

  const idleCutoff = nowMs - AUTH_POLICY.sessionIdleMs;
  const updated = await db.prepare(`
    UPDATE owner_staff_sessions
    SET last_activity_at_ms = ?
    WHERE token_hash = ? AND shop_id = ? AND revoked_at_ms IS NULL
      AND created_at_ms <= ? AND expires_at_ms > ?
      AND last_activity_at_ms > ? AND last_activity_at_ms <= ?
      AND EXISTS(
        SELECT 1 FROM owner_staff_users u
        WHERE u.user_id = owner_staff_sessions.user_id
          AND u.status = 'Active'
          AND u.auth_version = owner_staff_sessions.user_auth_version
          AND u.role_name = owner_staff_sessions.role_name
          AND (u.role_name = 'Administrator' OR EXISTS(
            SELECT 1 FROM owner_staff_roles r WHERE r.role_name = u.role_name AND r.status = 'Active'
          ))
      )
    RETURNING token_hash
  `).bind(nowMs, tokenHash, checked.shopId, nowMs, nowMs, idleCutoff, nowMs).first();

  if (!updated?.token_hash) return deny();

  const row = await db.prepare(`
    SELECT u.user_id, u.full_name, u.mobile, u.role_name,
           r.permissions_json AS role_permissions_json
    FROM owner_staff_sessions s
    JOIN owner_staff_users u ON u.user_id = s.user_id
    LEFT JOIN owner_staff_roles r ON r.role_name = u.role_name
    WHERE s.token_hash = ? AND s.shop_id = ? AND s.revoked_at_ms IS NULL
      AND s.expires_at_ms > ? AND s.last_activity_at_ms > ?
      AND u.status = 'Active'
      AND u.auth_version = s.user_auth_version
      AND u.role_name = s.role_name
      AND (u.role_name = 'Administrator' OR r.status = 'Active')
    LIMIT 1
  `).bind(tokenHash, checked.shopId, nowMs, idleCutoff).first();

  if (!row) return deny();

  const permissions = row.role_name === 'Administrator'
    ? { all: true }
    : parseRolePermissions(row.role_permissions_json);
  const allowedModules = row.role_name === 'Administrator'
    ? ['*']
    : extractAllowedModules(permissions);

  return {
    authenticated: true,
    shopId: checked.shopId,
    role: row.role_name,
    user: {
      id: row.user_id,
      name: row.full_name,
      mobile: row.mobile,
      role: row.role_name,
    },
    permissions,
    allowedModules,
  };
}

/** Idempotently revokes a Shop staff session token in D1. */
export async function revokeOwnerStaffSession(scope, input, { nowMs = Date.now() } = {}) {
  const parsed = requestValues(input, ['selectedShopId', 'token']);
  if (!parsed || typeof parsed.token !== 'string' || !TOKEN_RE.test(parsed.token) || !validClock(nowMs)) {
    return { revoked: false };
  }
  const checked = await trustedShop(scope, parsed.selectedShopId);
  if (!checked) return { revoked: false };
  try {
    const tokenHash = await hashOpaqueSessionToken(parsed.token);
    if (!tokenHash) return { revoked: false };
    await checked.shopDb.prepare(`
      UPDATE owner_staff_sessions
      SET revoked_at_ms = ?
      WHERE token_hash = ? AND shop_id = ? AND revoked_at_ms IS NULL AND created_at_ms <= ?
    `).bind(nowMs, tokenHash, checked.shopId, nowMs).run();
    return { revoked: true };
  } catch {
    return { revoked: false };
  }
}
