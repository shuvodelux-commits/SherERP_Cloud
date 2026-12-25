/**
 * M03 Phase 5 & 7: Composed Multi-Shop Owner Worker Entrypoint.
 *
 * Wraps the existing `src/m03-owner-redemption-worker.js` without modifying a
 * single line of legacy ERP code so multiple isolated shops (`PLATFORM_PILOT_DB`
 * plus pre-warmed `SHOP_POOL_01..09`) can all sign in with Google, use Quick PIN,
 * complete post-recovery Gmail subject rotation, and operate concurrently on their
 * own verified D1 database:
 *
 * - `POST /api/owner/auth/challenge`: issues a shop-agnostic Google login
 *   challenge stored in Control D1 `platform_otp_challenges` (no pilot DB probe
 *   before the user selects their Google account).
 * - `POST /api/owner/auth/login`: verifies the Google ID token + nonce, enforces
 *   `platform_owner_recovery_overrides` (ejecting superseded Google `sub`s and
 *   atomically binding replacement Gmails on first post-recovery login), resolves
 *   the verified Owner's exact shop (returning `platform_first_shop_owners` OR
 *   first-time `platform_owner_gmail_approvals`), validates `shop_identity` on
 *   that exact D1 binding (`SHOP_POOL_01..09` or `PLATFORM_PILOT_DB`), enrolls
 *   if first-time, mints the Control D1 session, and publishes the Shop D1
 *   write grant (`finishOwnerLogin`).
 * - Every authenticated request with `__Host-shererp-owner-session`: resolves
 *   the session's exact `(shop_id, database_id, database_marker, binding_key)`
 *   from `CONTROL_DB` and delegates to `ownerRedemptionWorker.fetch` with a
 *   request-scoped `env` bound exclusively to that shop's D1 database.
 */
import ownerRedemptionWorker from './m03-owner-redemption-worker.js';
import { verifyGoogleLoginIdToken } from './auth/google-id-token.ts';
import { createOpaqueSessionToken, hashOpaqueSessionToken } from './auth/session-token.ts';
import { pilotShopConfiguration, pilotShopIdentityMatches } from './auth/platform-shop-binding.ts';
import { issueOwnerSession, revokeOwnerSession, validateOwnerSession } from './auth/platform-owner-sessions.ts';
import { finishOwnerLogin } from './auth/platform-owner-write-session.ts';
import { OWNER_SESSION_MAX_AGE_SECONDS } from './auth/platform-owner-session-deadline.ts';
import { runScheduledDailyR2Backups } from './backup/r2-scheduled-backup.ts';
import {
  listEligibleShopsForGoogleIdentity,
  listOwnerAuthenticatedShops,
} from './db/m14-owner-multishop.ts';

const LOGIN_COOKIE = '__Host-shererp-owner-login';
const SESSION_COOKIE = '__Host-shererp-owner-session';
const STAFF_SESSION_COOKIE = '__Host-shererp-staff-session';
const STAFF_SHOP_COOKIE = '__Host-shererp-staff-shop';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const GOOGLE_CLIENT_RE = /^[a-zA-Z0-9-]{1,218}\.apps\.googleusercontent\.com$/;
const POOL_BINDING_RE = /^SHOP_POOL_0[1-9]$/;
const CHALLENGE_PREFIX = 'google-owner:';
const CHALLENGE_TTL_MS = 120_000;
const MAX_LOGIN_BODY_BYTES = 10_240;

const CLIENT_IP_RE = /^[0-9a-fA-F:.]{3,45}$/;
const SECURITY_HEADERS = Object.freeze({
  'Cache-Control': 'no-store',
  'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'; base-uri 'none'",
  'Referrer-Policy': 'no-referrer',
  'Strict-Transport-Security': 'max-age=31536000; includeSubDomains',
  'X-Content-Type-Options': 'nosniff',
});

function readClientIpKey(request) {
  const raw = request.headers.get('CF-Connecting-IP') ?? '';
  return CLIENT_IP_RE.test(raw) ? raw.toLowerCase() : 'unidentified';
}

async function hasControlTable(controlDb, tableName) {
  if (typeof controlDb?.prepare !== 'function') return false;
  try {
    const row = await controlDb.prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = ? LIMIT 1",
    ).bind(tableName).first();
    return row?.name === tableName;
  } catch {
    return false;
  }
}

async function readBoundedJson(request, maxBytes) {
  const declaredLen = Number(request.headers.get('Content-Length') || '0');
  if (Number.isFinite(declaredLen) && declaredLen > maxBytes) {
    return { status: 'too-large', body: null, rawBytes: null };
  }
  if (!request.body || typeof request.body.getReader !== 'function') {
    const text = await request.text();
    const rawBytes = new TextEncoder().encode(text);
    if (rawBytes.byteLength > maxBytes) {
      return { status: 'too-large', body: null, rawBytes: null };
    }
    try {
      return { status: 'ok', body: JSON.parse(text), rawBytes };
    } catch {
      return { status: 'invalid', body: null, rawBytes };
    }
  }
  const reader = request.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel().catch(() => {});
          return { status: 'too-large', body: null, rawBytes: null };
        }
        chunks.push(value);
      }
    }
  } catch {
    return { status: 'invalid', body: null, rawBytes: null };
  }
  const combined = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try {
    return { status: 'ok', body: JSON.parse(new TextDecoder().decode(combined)), rawBytes: combined };
  } catch {
    return { status: 'invalid', body: null, rawBytes: combined };
  }
}

function jsonReply(body, status, extraHeaders = {}) {
  const headers = new Headers(SECURITY_HEADERS);
  headers.set('Content-Type', 'application/json; charset=utf-8');
  for (const [k, v] of Object.entries(extraHeaders)) {
    if (Array.isArray(v)) {
      for (const item of v) headers.append(k, item);
    } else {
      headers.set(k, v);
    }
  }
  return new Response(JSON.stringify(body), { status, headers });
}

function buildCookie(name, value, maxAgeSeconds) {
  return `${name}=${value}; Max-Age=${maxAgeSeconds}; Path=/; HttpOnly; Secure; SameSite=Strict`;
}

function readCookieValue(request, cookieName) {
  const raw = request.headers.get('Cookie');
  if (!raw || raw.length > 16384) return null;
  for (const part of raw.split(';')) {
    const idx = part.indexOf('=');
    if (idx < 0) continue;
    if (part.slice(0, idx).trim() === cookieName) {
      return part.slice(idx + 1).trim() || null;
    }
  }
  return null;
}

function extractSetCookieValue(response, cookieName) {
  const raw = response.headers.get('Set-Cookie');
  if (!raw) return null;
  const re = new RegExp(`(?:^|,\\s*)${cookieName}=([0-9a-f]{64})(?:;|$)`);
  const match = re.exec(raw);
  return match ? match[1] : null;
}

function isHttpsOrigin(value) {
  if (typeof value !== 'string' || !value) return false;
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'https:' && parsed.origin === value && !parsed.username && !parsed.password;
  } catch {
    return false;
  }
}

async function sha256Hex(text) {
  const bytes = new TextEncoder().encode(String(text));
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
}

function randomNonce() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...bytes))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/, '');
}

export function resolveBoundShopDb(env, row) {
  if (!env || !row || typeof row.shop_id !== 'string' || typeof row.database_id !== 'string') {
    return null;
  }
  const bindingKey = typeof row.binding_key === 'string' ? row.binding_key.trim() : '';
  if (POOL_BINDING_RE.test(bindingKey) && Object.hasOwn(env, bindingKey)) {
    const poolDb = env[bindingKey];
    if (typeof poolDb?.prepare === 'function') return poolDb;
  }
  if (
    row.shop_id === env.PLATFORM_PILOT_SHOP_ID &&
    row.database_id === env.PLATFORM_PILOT_D1_ID &&
    typeof env.PLATFORM_PILOT_DB?.prepare === 'function'
  ) {
    return env.PLATFORM_PILOT_DB;
  }
  return null;
}

function withScopedShop(env, row, shopDb) {
  return {
    ...env,
    PLATFORM_PILOT_DB: shopDb,
    PLATFORM_PILOT_SHOP_ID: row.shop_id,
    PLATFORM_PILOT_D1_ID: row.database_id,
    PLATFORM_PILOT_MARKER: row.database_marker,
  };
}

async function resolveSessionScopedEnv(env, sessionToken) {
  if (!sessionToken || typeof env?.CONTROL_DB?.prepare !== 'function') return null;
  const tokenHash = await hashOpaqueSessionToken(sessionToken);
  if (!tokenHash) return null;
  const hasLifecycle = await hasControlTable(env.CONTROL_DB, 'saas_shop_lifecycle');
  const hasControls = await hasControlTable(env.CONTROL_DB, 'saas_shop_account_controls');
  const row = await env.CONTROL_DB.prepare(`
    SELECT s.shop_id, b.database_id, b.database_marker, p.binding_key
    FROM platform_shop_owner_sessions s
    JOIN platform_shop_bindings b ON b.shop_id = s.shop_id
    LEFT JOIN platform_shop_provisioning p ON p.shop_id = s.shop_id
    WHERE s.token_hash = ?
      ${hasLifecycle ? "AND NOT EXISTS(SELECT 1 FROM saas_shop_lifecycle lc WHERE lc.shop_id = s.shop_id AND lc.state IN ('SOFT_DELETED', 'PURGED'))" : ''}
      ${hasControls ? 'AND NOT EXISTS(SELECT 1 FROM saas_shop_account_controls ac WHERE ac.shop_id = s.shop_id AND (ac.signin_blocked = 1 OR (ac.sessions_revoked_before_ms > 0 AND s.issued_at_ms < ac.sessions_revoked_before_ms)))' : ''}
    LIMIT 1
  `).bind(tokenHash).first().catch(() => null);
  if (!row) return null;
  const shopDb = resolveBoundShopDb(env, row);
  if (!shopDb) return null;
  return withScopedShop(env, row, shopDb);
}

async function resolveStaffShopScopedEnv(env, shopId) {
  if (typeof shopId !== 'string' || !UUID_RE.test(shopId) || typeof env?.CONTROL_DB?.prepare !== 'function') {
    return null;
  }
  const hasLifecycle = await hasControlTable(env.CONTROL_DB, 'saas_shop_lifecycle');
  const hasControls = await hasControlTable(env.CONTROL_DB, 'saas_shop_account_controls');
  const row = await env.CONTROL_DB.prepare(`
    SELECT b.shop_id, b.database_id, b.database_marker, p.binding_key
    FROM platform_shop_bindings b
    LEFT JOIN platform_shop_provisioning p ON p.shop_id = b.shop_id
    LEFT JOIN platform_shop_owner_access a ON a.shop_id = b.shop_id
    WHERE b.shop_id = ? AND (a.enabled IS NULL OR a.enabled = 1)
      ${hasLifecycle ? "AND NOT EXISTS(SELECT 1 FROM saas_shop_lifecycle lc WHERE lc.shop_id = b.shop_id AND lc.state IN ('SOFT_DELETED', 'PURGED'))" : ''}
      ${hasControls ? 'AND NOT EXISTS(SELECT 1 FROM saas_shop_account_controls ac WHERE ac.shop_id = b.shop_id AND ac.signin_blocked = 1)' : ''}
    LIMIT 1
  `).bind(shopId).first().catch(() => null);
  if (!row) return null;
  const shopDb = resolveBoundShopDb(env, row);
  if (!shopDb) return null;
  return withScopedShop(env, row, shopDb);
}

async function enforceLoginBoundary(request, env, pathname) {
  if (env?.OWNER_LOGIN_ENABLED !== 'true') {
    return jsonReply({ error: 'Not found' }, 404);
  }
  const {
    OWNER_AUTH_ORIGIN: ownerOrigin,
    PLATFORM_AUTH_ORIGIN: adminOrigin,
    PLATFORM_OWNER_CLIENT_ID: clientId,
    OWNER_INGRESS: limiter,
    CONTROL_DB: db,
  } = env;
  if (
    !isHttpsOrigin(ownerOrigin) || !isHttpsOrigin(adminOrigin) || ownerOrigin === adminOrigin ||
    typeof clientId !== 'string' || !GOOGLE_CLIENT_RE.test(clientId) ||
    typeof limiter?.limit !== 'function' ||
    typeof db?.prepare !== 'function' || typeof db?.batch !== 'function'
  ) {
    return jsonReply({ error: 'Owner authentication unavailable' }, 503);
  }
  const url = new URL(request.url);
  const reqOrigin = request.headers.get('Origin');
  if (url.origin !== ownerOrigin || ((request.method === 'POST' || reqOrigin !== null) && reqOrigin !== ownerOrigin)) {
    return jsonReply({ error: 'Origin forbidden' }, 403);
  }
  if (url.search) {
    return jsonReply({ error: 'Query parameters are unsupported' }, 400);
  }
  const verdict = await limiter.limit({ key: `ip:${readClientIpKey(request)}:${pathname}` }).catch(() => ({ success: false }));
  if (verdict?.success !== true) {
    return jsonReply({ error: 'Try again later' }, 429);
  }
  return null;
}

async function handleMultiShopChallenge(request, env) {
  const blocked = await enforceLoginBoundary(request, env, '/api/owner/auth/challenge');
  if (blocked) return blocked;

  const db = env.CONTROL_DB;
  const browserToken = createOpaqueSessionToken();
  const challengeHash = await hashOpaqueSessionToken(browserToken);
  const nonce = randomNonce();
  const destinationKey = CHALLENGE_PREFIX + nonce;
  const codeHash = await sha256Hex(destinationKey);
  const nowMs = Date.now();
  const expiresAtMs = nowMs + CHALLENGE_TTL_MS;

  try {
    const [, insertRes] = await db.batch([
      db.prepare(`
        DELETE FROM platform_otp_challenges
        WHERE channel = 'email' AND destination_key LIKE 'google-owner:%'
          AND (expires_at_ms <= ? OR consumed_at_ms IS NOT NULL)
      `).bind(nowMs),
      db.prepare(`
        INSERT INTO platform_otp_challenges(
          challenge_hash, channel, destination_key, code_hash, attempts, issued_at_ms, expires_at_ms, consumed_at_ms
        )
        VALUES (?, 'email', ?, ?, 0, ?, ?, NULL)
      `).bind(challengeHash, destinationKey, codeHash, nowMs, expiresAtMs),
    ]);
    if (!insertRes?.success) {
      return jsonReply({ error: 'Owner authentication unavailable' }, 503);
    }
  } catch {
    return jsonReply({ error: 'Owner authentication unavailable' }, 503);
  }

  return jsonReply(
    { clientId: env.PLATFORM_OWNER_CLIENT_ID, nonce },
    200,
    { 'Set-Cookie': buildCookie(LOGIN_COOKIE, browserToken, 120) },
  );
}

async function enrollAndMintFirstGmailOwner(
  scopedEnv,
  approvedRow,
  identity,
  nowMs,
  { recoveryEventId = null } = {},
) {
  const db = scopedEnv.CONTROL_DB;
  const hasLifecycle = await hasControlTable(db, 'saas_shop_lifecycle');
  const token = createOpaqueSessionToken();
  const tokenHash = await hashOpaqueSessionToken(token);
  const auditId = createOpaqueSessionToken();

  const stmts = [
    db.prepare(`
      INSERT INTO platform_owner_invitations(
        token_hash, shop_id, recipient_issuer, recipient_subject, issued_by_subject, issued_at_ms, expires_at_ms
      )
      SELECT ?, a.shop_id, ?, ?, a.approved_by_subject, ?, ?
      FROM platform_owner_gmail_approvals a
      JOIN platform_shop_bindings b ON b.shop_id = a.shop_id
      WHERE a.shop_id = ? AND b.database_id = ? AND b.database_marker = ?
        AND a.email = ?
        AND NOT EXISTS(SELECT 1 FROM platform_first_shop_owners o WHERE o.shop_id = a.shop_id)
        ${hasLifecycle ? "AND NOT EXISTS(SELECT 1 FROM saas_shop_lifecycle lc WHERE lc.shop_id = a.shop_id AND lc.state IN ('SOFT_DELETED', 'PURGED'))" : ''}
    `).bind(
      auditId,
      identity.issuer,
      identity.subject,
      nowMs,
      nowMs + CHALLENGE_TTL_MS,
      approvedRow.shop_id,
      approvedRow.database_id,
      approvedRow.database_marker,
      identity.email,
    ),
    db.prepare(`
      INSERT INTO platform_first_shop_owners(shop_id, invite_hash, issuer, subject, accepted_at_ms)
      SELECT shop_id, token_hash, recipient_issuer, recipient_subject, ?
      FROM platform_owner_invitations
      WHERE token_hash = ? AND shop_id = ?
    `).bind(nowMs, auditId, approvedRow.shop_id),
    db.prepare(`
      INSERT INTO platform_shop_owner_sessions(shop_id, token_hash, issued_at_ms, challenge_hash)
      SELECT o.shop_id, ?, ?, NULL
      FROM platform_first_shop_owners o
      JOIN platform_shop_owner_access a ON a.shop_id = o.shop_id AND a.enabled = 1
      WHERE o.shop_id = ? AND o.invite_hash = ?
    `).bind(tokenHash, nowMs, approvedRow.shop_id, auditId),
  ];

  if (recoveryEventId) {
    stmts.push(
      db.prepare(`
        UPDATE platform_owner_recovery_overrides
        SET issuer = ?, subject = ?, status = 'ACTIVE', updated_at_ms = ?
        WHERE shop_id = ? AND recovery_event_id = ? AND status = 'PENDING_REENROLL' AND approved_email = ?
          AND EXISTS(SELECT 1 FROM platform_first_shop_owners o WHERE o.shop_id = ? AND o.invite_hash = ?)
      `).bind(
        identity.issuer,
        identity.subject,
        nowMs,
        approvedRow.shop_id,
        recoveryEventId,
        identity.email,
        approvedRow.shop_id,
        auditId,
      ),
    );
  }

  stmts.push(
    db.prepare(
      'SELECT 1 AS ok FROM platform_shop_owner_sessions WHERE shop_id = ? AND token_hash = ?',
    ).bind(approvedRow.shop_id, tokenHash),
  );

  let results;
  try {
    results = await db.batch(stmts);
  } catch {
    return null;
  }

  if (!results.every(r => r?.success === true) || results.at(-1)?.results?.length !== 1) {
    return null;
  }
  return finishOwnerLogin(scopedEnv, token);
}

/**
 * Atomically binds a verified replacement Gmail's `(issuer, subject)` to an
 * already-enrolled shop's `PENDING_REENROLL` recovery override, mints a fresh
 * Control D1 session, and publishes a higher-generation Shop D1 write grant.
 */
async function completeRecoveredOwnerReenrollment(scopedEnv, pendingRow, identity, nowMs) {
  const db = scopedEnv.CONTROL_DB;
  const hasLifecycle = await hasControlTable(db, 'saas_shop_lifecycle');
  const token = createOpaqueSessionToken();
  const tokenHash = await hashOpaqueSessionToken(token);

  let results;
  try {
    results = await db.batch([
      db.prepare(`
        UPDATE platform_owner_recovery_overrides
        SET issuer = ?, subject = ?, status = 'ACTIVE', updated_at_ms = ?
        WHERE shop_id = ? AND recovery_event_id = ? AND status = 'PENDING_REENROLL' AND approved_email = ?
          AND EXISTS(SELECT 1 FROM platform_shop_owner_access a WHERE a.shop_id = ? AND a.enabled = 1)
          ${hasLifecycle ? "AND NOT EXISTS(SELECT 1 FROM saas_shop_lifecycle lc WHERE lc.shop_id = platform_owner_recovery_overrides.shop_id AND lc.state IN ('SOFT_DELETED', 'PURGED'))" : ''}
          AND NOT EXISTS(
            SELECT 1 FROM platform_first_shop_owners o2
            WHERE o2.issuer = ? AND o2.subject = ? AND o2.shop_id <> ?
              AND NOT EXISTS(SELECT 1 FROM platform_owner_recovery_overrides r2 WHERE r2.shop_id = o2.shop_id)
          )
        RETURNING shop_id
      `).bind(
        identity.issuer,
        identity.subject,
        nowMs,
        pendingRow.shop_id,
        pendingRow.recovery_event_id,
        identity.email,
        pendingRow.shop_id,
        identity.issuer,
        identity.subject,
        pendingRow.shop_id,
      ),
      db.prepare(`
        INSERT INTO platform_shop_owner_sessions(shop_id, token_hash, issued_at_ms, challenge_hash)
        SELECT r.shop_id, ?, ?, NULL
        FROM platform_owner_recovery_overrides r
        JOIN platform_shop_owner_access a ON a.shop_id = r.shop_id AND a.enabled = 1
        JOIN platform_shop_bindings b ON b.shop_id = r.shop_id
        WHERE r.shop_id = ? AND r.recovery_event_id = ? AND r.status = 'ACTIVE'
          AND r.issuer = ? AND r.subject = ?
          AND b.database_id = ? AND b.database_marker = ?
        ON CONFLICT(shop_id) DO UPDATE SET
          token_hash = excluded.token_hash,
          issued_at_ms = excluded.issued_at_ms,
          challenge_hash = NULL
        RETURNING shop_id
      `).bind(
        tokenHash,
        nowMs,
        pendingRow.shop_id,
        pendingRow.recovery_event_id,
        identity.issuer,
        identity.subject,
        pendingRow.database_id,
        pendingRow.database_marker,
      ),
    ]);
  } catch {
    return null;
  }

  if (
    !results.every(r => r?.success === true) ||
    results[0]?.results?.length !== 1 ||
    results[1]?.results?.length !== 1
  ) {
    return null;
  }
  return finishOwnerLogin(scopedEnv, token);
}

async function handleMultiShopLogin(request, env, ctx) {
  const blocked = await enforceLoginBoundary(request, env, '/api/owner/auth/login');
  if (blocked) return blocked;

  const browserToken = readCookieValue(request, LOGIN_COOKIE);
  const challengeHash = await hashOpaqueSessionToken(browserToken);
  if (!challengeHash) {
    return jsonReply({ error: 'Owner setup denied' }, 401);
  }

  const nowMs = Date.now();
  const db = env.CONTROL_DB;
  const challenge = await db.prepare(`
    SELECT destination_key
    FROM platform_otp_challenges
    WHERE challenge_hash = ? AND channel = 'email'
      AND destination_key LIKE 'google-owner:%'
      AND consumed_at_ms IS NULL AND expires_at_ms > ?
    LIMIT 1
  `).bind(challengeHash, nowMs).first().catch(() => null);

  if (!challenge) {
    // Fallback for any legacy single-shop login challenge created directly on ownerRedemptionWorker
    return ownerRedemptionWorker.fetch(request, env, ctx);
  }

  const contentType = request.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase();
  if (contentType !== 'application/json') {
    return jsonReply({ error: 'Invalid request' }, 400);
  }
  const rawBody = await request.text();
  if (rawBody.length > MAX_LOGIN_BODY_BYTES) {
    return jsonReply({ error: 'Request too large' }, 413);
  }
  let parsed;
  try {
    parsed = JSON.parse(rawBody);
  } catch {
    return jsonReply({ error: 'Invalid request' }, 400);
  }
  const parsedKeys = parsed && typeof parsed === 'object' && !Array.isArray(parsed)
    ? Object.keys(parsed)
    : null;
  const validLoginKeys = Boolean(
    parsedKeys &&
    parsedKeys.length >= 1 &&
    parsedKeys.length <= 2 &&
    parsedKeys.every(k => k === 'credential' || k === 'selectedShopId'),
  );
  const credential = validLoginKeys && typeof parsed.credential === 'string' && parsed.credential.trim()
    ? parsed.credential.trim()
    : null;
  const hasSelectedShop = validLoginKeys && Object.hasOwn(parsed, 'selectedShopId');
  const selectedShopId = hasSelectedShop
    ? (typeof parsed.selectedShopId === 'string' && UUID_RE.test(parsed.selectedShopId.trim())
        ? parsed.selectedShopId.trim()
        : false)
    : null;
  if (!credential || selectedShopId === false) {
    return jsonReply({ error: 'Invalid request' }, 400);
  }

  const nonce = challenge.destination_key.slice(CHALLENGE_PREFIX.length);
  const identity = await verifyGoogleLoginIdToken({
    token: credential,
    clientId: env.PLATFORM_OWNER_CLIENT_ID,
    expectedNonce: nonce,
    requireGmail: true,
  });
  if (!identity) {
    return jsonReply({ error: 'Owner setup denied' }, 401);
  }

  // Atomically consume challenge once (prevents parallel replay)
  const consumed = await db.prepare(`
    UPDATE platform_otp_challenges
    SET consumed_at_ms = ?
    WHERE challenge_hash = ? AND consumed_at_ms IS NULL AND expires_at_ms > ?
    RETURNING challenge_hash
  `).bind(nowMs, challengeHash, nowMs).first();
  if (!consumed?.challenge_hash) {
    return jsonReply({ error: 'Owner setup denied' }, 401);
  }

  const hasRecoveryOverrides = await hasControlTable(db, 'platform_owner_recovery_overrides');
  const hasLifecycle = await hasControlTable(db, 'saas_shop_lifecycle');
  let pendingFirstEnrollEventId = null;

  // 0. Pending post-recovery Gmail re-enrollment (atomic subject rotation)
  if (hasRecoveryOverrides && identity.email) {
    const pendingRecovery = await db.prepare(`
      SELECT r.shop_id, r.recovery_event_id, r.security_epoch, a.enabled AS access_enabled,
             b.database_id, b.database_marker, p.binding_key
      FROM platform_owner_recovery_overrides r
      LEFT JOIN platform_shop_owner_access a ON a.shop_id = r.shop_id
      JOIN platform_shop_bindings b ON b.shop_id = r.shop_id
      LEFT JOIN platform_shop_provisioning p ON p.shop_id = r.shop_id
      WHERE r.status = 'PENDING_REENROLL' AND r.approved_email = ?
        ${hasLifecycle ? "AND NOT EXISTS(SELECT 1 FROM saas_shop_lifecycle lc WHERE lc.shop_id = r.shop_id AND lc.state IN ('SOFT_DELETED', 'PURGED'))" : ''}
      LIMIT 1
    `).bind(identity.email).first();

    if (pendingRecovery) {
      if (pendingRecovery.access_enabled === 0) {
        return jsonReply({ error: 'Owner setup denied' }, 401);
      }
      if (pendingRecovery.access_enabled === 1) {
        const shopDb = resolveBoundShopDb(env, pendingRecovery);
        if (!shopDb) return jsonReply({ error: 'Owner setup denied' }, 401);
        const scopedEnv = withScopedShop(env, pendingRecovery, shopDb);
        const scope = pilotShopConfiguration(scopedEnv);
        if (!scope || !await pilotShopIdentityMatches(scope)) {
          return jsonReply({ error: 'Owner setup denied' }, 401);
        }
        const token = await completeRecoveredOwnerReenrollment(
          scopedEnv,
          pendingRecovery,
          identity,
          nowMs,
        ).catch(() => null);
        if (!token) return jsonReply({ error: 'Owner setup denied' }, 401);
        const postRecoveryShops = await listEligibleShopsForGoogleIdentity(db, identity, {
          allowFirstTimeGmail: env.OWNER_GMAIL_SIGNUP_ENABLED === 'true',
        }).catch(() => []);
        const summaryShops = postRecoveryShops
          .filter(s => resolveBoundShopDb(env, s) !== null)
          .map(s => ({ shopId: s.shopId, displayName: s.displayName, billingState: s.billingState }));
        return jsonReply(
          {
            role: 'Owner',
            shopId: pendingRecovery.shop_id,
            shops: summaryShops.length > 0
              ? summaryShops
              : [{ shopId: pendingRecovery.shop_id, displayName: '', billingState: 'ACTIVE' }],
          },
          200,
          {
            'Set-Cookie': [
              buildCookie(LOGIN_COOKIE, '', 0),
              buildCookie(SESSION_COOKIE, token, OWNER_SESSION_MAX_AGE_SECONDS),
            ],
          },
        );
      }
      // Shop was recovered before its initial first-owner enrollment; complete below.
      pendingFirstEnrollEventId = pendingRecovery.recovery_event_id;
    }
  }

  // 1. Collect ALL eligible shops for this verified Google identity (recovered ACTIVE, enrolled, first-time Gmail)
  const rawEligible = await listEligibleShopsForGoogleIdentity(db, identity, {
    allowFirstTimeGmail: env.OWNER_GMAIL_SIGNUP_ENABLED === 'true',
  });
  const eligible = rawEligible.filter(row => resolveBoundShopDb(env, row) !== null);
  if (eligible.length === 0) {
    return jsonReply({ error: 'Owner setup denied' }, 401);
  }

  let target = eligible[0];
  if (selectedShopId) {
    const matched = eligible.find(s => s.shopId === selectedShopId);
    if (!matched) {
      return jsonReply(
        { success: false, code: 'SHOP_ACCESS_DENIED', error: 'Selected shop is not accessible for this account' },
        403,
      );
    }
    target = matched;
  }

  const shopDb = resolveBoundShopDb(env, target);
  if (!shopDb) return jsonReply({ error: 'Owner setup denied' }, 401);
  const scopedEnv = withScopedShop(env, target, shopDb);

  let token = null;
  if (target.source === 'first-time-gmail') {
    const scope = pilotShopConfiguration(scopedEnv);
    if (!scope || !await pilotShopIdentityMatches(scope)) {
      return jsonReply({ error: 'Owner setup denied' }, 401);
    }
    token = await enrollAndMintFirstGmailOwner(
      scopedEnv,
      target,
      identity,
      nowMs,
      { recoveryEventId: pendingFirstEnrollEventId },
    ).catch(() => null);
  } else {
    token = await issueOwnerSession(scopedEnv, identity).catch(() => null);
  }

  if (!token) return jsonReply({ error: 'Owner setup denied' }, 401);

  return jsonReply(
    {
      role: 'Owner',
      shopId: target.shopId,
      shops: eligible.map(s => ({
        shopId: s.shopId,
        displayName: s.displayName,
        billingState: s.billingState,
      })),
    },
    200,
    {
      'Set-Cookie': [
        buildCookie(LOGIN_COOKIE, '', 0),
        buildCookie(SESSION_COOKIE, token, OWNER_SESSION_MAX_AGE_SECONDS),
      ],
    },
  );
}

async function resolveAuthenticatedOwnerForSwitcher(request, env) {
  const sessionToken = readCookieValue(request, SESSION_COOKIE);
  if (!sessionToken) {
    if (readCookieValue(request, STAFF_SESSION_COOKIE)) {
      return {
        ok: false,
        response: jsonReply(
          { success: false, code: 'OWNER_SESSION_REQUIRED', message: 'Owner session required for this action.' },
          403,
        ),
      };
    }
    return { ok: false, response: jsonReply({ error: 'Owner setup denied' }, 401) };
  }
  const currentScopedEnv = await resolveSessionScopedEnv(env, sessionToken);
  if (!currentScopedEnv) {
    return { ok: false, response: jsonReply({ error: 'Owner setup denied' }, 401) };
  }
  const session = await validateOwnerSession(currentScopedEnv, sessionToken, {
    includeOwnerSubject: true,
  }).catch(() => null);
  if (!session?.shopId || !session.ownerSubject) {
    return { ok: false, response: jsonReply({ error: 'Owner setup denied' }, 401) };
  }
  return { ok: true, sessionToken, currentScopedEnv, session };
}

async function handleOwnerAuthShops(request, env) {
  const blocked = await enforceLoginBoundary(request, env, '/api/owner/auth/shops');
  if (blocked) return blocked;

  const auth = await resolveAuthenticatedOwnerForSwitcher(request, env);
  if (!auth.ok) return auth.response;

  const ct = request.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase();
  if (ct === 'application/json') {
    const parsed = await readBoundedJson(request, MAX_LOGIN_BODY_BYTES);
    if (parsed.status === 'too-large') return jsonReply({ error: 'Request too large' }, 413);
    if (
      parsed.status !== 'ok' ||
      !parsed.body ||
      typeof parsed.body !== 'object' ||
      Array.isArray(parsed.body) ||
      Object.keys(parsed.body).length > 0
    ) {
      return jsonReply({ error: 'Invalid request' }, 400);
    }
  }

  const shops = await listOwnerAuthenticatedShops(env.CONTROL_DB, {
    currentShopId: auth.session.shopId,
    ownerSubject: auth.session.ownerSubject,
  });
  const boundShops = shops
    .filter(s => resolveBoundShopDb(env, s) !== null)
    .map(s => ({
      shopId: s.shopId,
      displayName: s.displayName,
      billingState: s.billingState,
      accessEnabled: s.accessEnabled,
      isCurrent: s.isCurrent,
    }));

  return jsonReply(
    {
      success: true,
      currentShopId: auth.session.shopId,
      shops: boundShops,
    },
    200,
  );
}

async function handleOwnerSwitchShop(request, env) {
  const blocked = await enforceLoginBoundary(request, env, '/api/owner/auth/switch-shop');
  if (blocked) return blocked;

  const auth = await resolveAuthenticatedOwnerForSwitcher(request, env);
  if (!auth.ok) return auth.response;

  const ct = request.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase();
  if (ct !== 'application/json') {
    return jsonReply({ success: false, message: 'Invalid JSON request.' }, 400);
  }
  const parsed = await readBoundedJson(request, MAX_LOGIN_BODY_BYTES);
  if (parsed.status === 'too-large') return jsonReply({ error: 'Request too large' }, 413);
  const body = parsed.status === 'ok' && parsed.body && typeof parsed.body === 'object' && !Array.isArray(parsed.body)
    ? parsed.body
    : null;
  const bodyKeys = body ? Object.keys(body) : null;
  const targetShopId =
    bodyKeys &&
    bodyKeys.length === 1 &&
    bodyKeys[0] === 'shopId' &&
    typeof body.shopId === 'string' &&
    UUID_RE.test(body.shopId.trim())
      ? body.shopId.trim()
      : null;
  if (!targetShopId) {
    return jsonReply({ success: false, message: 'Valid shopId is required.' }, 400);
  }

  const ownedShops = await listOwnerAuthenticatedShops(env.CONTROL_DB, {
    currentShopId: auth.session.shopId,
    ownerSubject: auth.session.ownerSubject,
  });
  const target = ownedShops.find(s => s.shopId === targetShopId);
  if (!target) {
    return jsonReply(
      { success: false, code: 'SHOP_ACCESS_DENIED', message: 'Shop does not belong to this owner.' },
      403,
    );
  }
  if (!target.accessEnabled) {
    return jsonReply(
      { success: false, code: 'SHOP_SECURITY_FROZEN', message: 'This shop is security-frozen and cannot be accessed.' },
      403,
    );
  }

  const targetShopDb = resolveBoundShopDb(env, target);
  if (!targetShopDb) {
    return jsonReply({ success: false, message: 'Target shop storage unavailable.' }, 503);
  }
  const targetScopedEnv = withScopedShop(env, target, targetShopDb);
  const targetScope = pilotShopConfiguration(targetScopedEnv);
  if (!targetScope || !await pilotShopIdentityMatches(targetScope)) {
    return jsonReply({ success: false, message: 'Target shop identity verification failed.' }, 503);
  }

  const newToken = await issueOwnerSession(targetScopedEnv, {
    issuer: 'https://accounts.google.com',
    subject: auth.session.ownerSubject,
  }).catch(() => null);
  if (!newToken) {
    return jsonReply({ success: false, message: 'Could not establish target shop session.' }, 503);
  }

  if (target.shopId !== auth.session.shopId) {
    await revokeOwnerSession(auth.currentScopedEnv, auth.sessionToken).catch(() => {});
  }

  return jsonReply(
    {
      success: true,
      role: 'Owner',
      shopId: target.shopId,
      displayName: target.displayName,
      billingState: target.billingState,
    },
    200,
    {
      'Set-Cookie': buildCookie(SESSION_COOKIE, newToken, OWNER_SESSION_MAX_AGE_SECONDS),
    },
  );
}

export default {
  async fetch(request, env, ctx) {
    let pathname = '';
    try {
      pathname = new URL(request.url).pathname;
    } catch {
      return new Response('Bad Request', { status: 400 });
    }

    if (request.method === 'POST' && pathname === '/api/owner/auth/challenge') {
      return handleMultiShopChallenge(request, env);
    }
    if (request.method === 'POST' && pathname === '/api/owner/auth/login') {
      return handleMultiShopLogin(request, env, ctx);
    }
    if (request.method === 'POST' && pathname === '/api/owner/auth/shops') {
      return handleOwnerAuthShops(request, env);
    }
    if (request.method === 'POST' && pathname === '/api/owner/auth/switch-shop') {
      return handleOwnerSwitchShop(request, env);
    }

    // Logout: also purge any pending multi-shop challenge in platform_otp_challenges
    if (request.method === 'POST' && pathname === '/api/owner/auth/logout') {
      const loginToken = readCookieValue(request, LOGIN_COOKIE);
      if (loginToken && typeof env?.CONTROL_DB?.prepare === 'function') {
        const challengeHash = await hashOpaqueSessionToken(loginToken);
        if (challengeHash) {
          await env.CONTROL_DB.prepare(
            "DELETE FROM platform_otp_challenges WHERE challenge_hash = ? AND channel = 'email'",
          ).bind(challengeHash).run().catch(() => {});
        }
      }
    }

    // Scope every Owner-authenticated request to the session's exact bound Shop D1
    const sessionToken = readCookieValue(request, SESSION_COOKIE);
    let scopedEnv = sessionToken ? await resolveSessionScopedEnv(env, sessionToken) : null;
    let forwardRequest = request;

    // Multi-shop Staff routing: bind Staff login/activate/session/API requests to their exact Shop D1
    if (!scopedEnv && env?.OWNER_STAFF_LOGIN_ENABLED === 'true') {
      if (
        request.method === 'POST' &&
        (pathname === '/api/owner/staff/login' || pathname === '/api/owner/staff/activate')
      ) {
        const ownerOrigin = env?.OWNER_AUTH_ORIGIN;
        const reqOrigin = request.headers.get('Origin');
        if (isHttpsOrigin(ownerOrigin) && reqOrigin !== ownerOrigin) {
          return jsonReply({ error: 'Origin forbidden' }, 403);
        }
        const ct = request.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase();
        if (ct !== 'application/json') {
          return jsonReply({ success: false, message: 'Invalid JSON.' }, 400);
        }
        const parsed = await readBoundedJson(request, MAX_LOGIN_BODY_BYTES);
        if (parsed.status === 'too-large') {
          return jsonReply({ error: 'Request too large' }, 413);
        }
        const body = parsed.status === 'ok' && parsed.body && typeof parsed.body === 'object' && !Array.isArray(parsed.body)
          ? parsed.body
          : null;
        const rawShopId = body?.selectedShopId ?? body?.shopId;
        const bodyShopId = typeof rawShopId === 'string' ? rawShopId.trim() : '';
        if (UUID_RE.test(bodyShopId)) {
          scopedEnv = await resolveStaffShopScopedEnv(env, bodyShopId);
          if (!scopedEnv) {
            return jsonReply({ success: false, message: 'Staff sign-in denied.' }, 401);
          }
        }
        forwardRequest = new Request(request.url, {
          method: request.method,
          headers: request.headers,
          body: parsed.rawBytes ?? new Uint8Array(0),
        });
      } else {
        const staffToken = readCookieValue(request, STAFF_SESSION_COOKIE);
        const staffShopId = readCookieValue(request, STAFF_SHOP_COOKIE);
        if (staffToken && pathname !== '/api/owner/staff/logout') {
          scopedEnv = staffShopId ? await resolveStaffShopScopedEnv(env, staffShopId) : null;
          if (!scopedEnv) {
            return jsonReply({ success: false, message: 'Staff session required.' }, 401, {
              'Set-Cookie': [
                buildCookie(STAFF_SESSION_COOKIE, '', 0),
                buildCookie(STAFF_SHOP_COOKIE, '', 0),
              ],
            });
          }
        } else if (staffToken && staffShopId && pathname === '/api/owner/staff/logout') {
          scopedEnv = await resolveStaffShopScopedEnv(env, staffShopId);
        }
      }
    }

    const response = await ownerRedemptionWorker.fetch(forwardRequest, scopedEnv || env, ctx);

    // Quick-PIN login: atomically publish Shop D1 write grant (fail closed if unavailable)
    if (
      request.method === 'POST' &&
      pathname === '/api/owner/quick-login' &&
      response.status === 200 &&
      env?.OWNER_WRITE_GRANTS_ENABLED === 'true'
    ) {
      const newSessionToken = extractSetCookieValue(response, SESSION_COOKIE);
      const quickScopedEnv = newSessionToken
        ? await resolveSessionScopedEnv(env, newSessionToken)
        : null;
      const grantIssued = quickScopedEnv
        ? await finishOwnerLogin(quickScopedEnv, newSessionToken).catch(() => null)
        : null;
      if (!grantIssued) {
        return jsonReply(
          { success: false, message: 'Quick login write grant unavailable. Sign in with Google.' },
          503,
          { 'Set-Cookie': buildCookie(SESSION_COOKIE, '', 0) },
        );
      }
    }

    return response;
  },

  async scheduled(controller, env, ctx) {
    const work = runScheduledDailyR2Backups(env, {
      nowMs: Number.isFinite(controller?.scheduledTime) ? controller.scheduledTime : Date.now(),
    });
    if (typeof ctx?.waitUntil === 'function') {
      ctx.waitUntil(work);
    }
    return work;
  },
};
