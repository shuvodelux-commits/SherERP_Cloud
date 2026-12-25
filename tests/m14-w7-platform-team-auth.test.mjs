/**
 * M14-W7 Multi-Staff Admin Auth (Team & Roles) — RED -> GREEN TDD Suite (Issue #1182).
 *
 * Verifies the approved Security ADR (`docs/architecture/ADR-M14-W7-platform-admin-team.md`)
 * and Control D1 migration `0021_platform_admin_team.sql`:
 * 1. Migration 0021 registration in CONTROL_D1_MIGRATIONS, STRICT tables, idempotency,
 *    zero SQL DELETE triggers, root Google collision guard, monotonic factor_version, and
 *    SQLite last-Super-Admin protection triggers across root + staff.
 * 2. AES-256-GCM per-staff TOTP encryption with row-bound AAD & KEK rotation (`KEK_PREV`).
 * 3. Invite -> individual Google + TOTP enrollment -> login, 4-surface TOTP anti-replay,
 *    and immediate session invalidation on TOTP reset (`factor_version` increment).
 * 4. KISS 5-role RBAC matrix enforcement across Admin Control Center endpoints.
 * 5. Security & transport boundaries: `PLATFORM_STAFF_AUTH_ENABLED=false` fail-closed 404/401
 *    with root break-glass continuity, query-string 400, bad-Origin 403, unauth 401 & UI wiring.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import platformControlCenterWorker from '../src/m03-platform-control-center-worker.js';
import { createRealD1Adapter } from './fixtures/m03-owner-real-sqlite-harness.mjs';
import { hashOpaqueSessionToken } from '../src/auth/session-token.ts';
import { CONTROL_D1_MIGRATIONS } from '../scripts/portable-account-config.mjs';
import { splitSqlStatements } from '../src/provisioning/shop-pool-bootstrap.ts';
import { PLATFORM_SESSION_COOKIE } from '../src/modules/m03-platform-signup-admin-routes.ts';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const ADR_PATH = 'docs/architecture/ADR-M14-W7-platform-admin-team.md';
const MIGRATION_0021_PATH = 'staging-migrations/platform-onboarding/0021_platform_admin_team.sql';
const ADMIN_ORIGIN = 'https://admin.example.test';
const GOOGLE_ISSUER = 'https://accounts.google.com';
const CLIENT_DOMAIN = ['apps', 'googleusercontent', 'com'].join('.');
const ADMIN_CLIENT_ID = `123456-admin.${CLIENT_DOMAIN}`;
const ROOT_SUBJECT = 'super-admin-root-w7';
const ROOT_TOTP_SECRET = '1234567890abcdef1234567890abcdef12345678';
const STAFF_KEK_V2 = 'a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90';
const STAFF_KEK_V1 = '09182736455463728190a1b2c3d4e5f609182736455463728190a1b2c3d4e5f6';
const CHALLENGE_COOKIE = '__Host-shererp-platform-challenge';

const IDX_0021 = CONTROL_D1_MIGRATIONS.findIndex((m) => m.path === MIGRATION_0021_PATH);
const PRE_0021_CONTROL_FILES = CONTROL_D1_MIGRATIONS
  .slice(0, IDX_0021 >= 0 ? IDX_0021 : CONTROL_D1_MIGRATIONS.length)
  .map((m) => m.path);

function applySqlFile(sqlite, relPath) {
  const sql = readFileSync(join(ROOT, relPath), 'utf8');
  for (const stmt of splitSqlStatements(sql)) {
    sqlite.exec(stmt);
  }
}

async function generateTotpCode(secretHex, step = Math.floor(Date.now() / 30_000)) {
  const pairs = secretHex.match(/../g);
  assert.ok(pairs && pairs.length === 20, 'Expected 40-char hex TOTP secret');
  const raw = Uint8Array.from(pairs, (byte) => Number.parseInt(byte, 16));
  const key = await crypto.subtle.importKey('raw', raw, { name: 'HMAC', hash: 'SHA-1' }, false, ['sign']);
  const counter = new DataView(new ArrayBuffer(8));
  counter.setBigUint64(0, BigInt(step));
  const sig = new DataView(await crypto.subtle.sign('HMAC', key, counter));
  const offset = sig.getUint8(sig.byteLength - 1) & 15;
  const code = (sig.getUint32(offset) & 0x7fffffff) % 1_000_000;
  return String(code).padStart(6, '0');
}

function base32ToHex(base32) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const cleaned = String(base32).toUpperCase().replace(/[^A-Z2-7]/g, '');
  let bits = '';
  for (const ch of cleaned) {
    bits += alphabet.indexOf(ch).toString(2).padStart(5, '0');
  }
  const bytes = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) {
    bytes.push(Number.parseInt(bits.slice(i, i + 8), 2));
  }
  return Buffer.from(bytes).toString('hex');
}

function createGoogleJwtStub(t) {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'w7-test-kid', alg: 'RS256', use: 'sig' };
  t.mock.method(globalThis, 'fetch', async (url) => {
    if (String(url) === 'https://www.googleapis.com/oauth2/v3/certs') {
      return Response.json({ keys: [jwk] });
    }
    throw new Error(`Unexpected outbound fetch in test: ${url}`);
  });
  return function signIdToken({ sub, email, nonce, aud = ADMIN_CLIENT_ID, iss = GOOGLE_ISSUER, nbf = undefined }) {
    const nowSec = Math.floor(Date.now() / 1000);
    const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid: jwk.kid })).toString('base64url');
    const payloadObj = {
      iss,
      aud,
      sub,
      email,
      email_verified: true,
      nonce,
      iat: nowSec - 10,
      exp: nowSec + 300,
    };
    if (nbf !== undefined) payloadObj.nbf = nbf;
    const payload = Buffer.from(JSON.stringify(payloadObj)).toString('base64url');
    const signingInput = `${header}.${payload}`;
    const sig = crypto.sign('RSA-SHA256', Buffer.from(signingInput), privateKey).toString('base64url');
    return `${signingInput}.${sig}`;
  };
}

function createControlDbWith0021() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec('PRAGMA foreign_keys = ON');
  for (const rel of PRE_0021_CONTROL_FILES) {
    applySqlFile(sqlite, rel);
  }
  applySqlFile(sqlite, MIGRATION_0021_PATH);
  return sqlite;
}

async function openW7Fixture() {
  const controlSqlite = createControlDbWith0021();
  const controlDb = createRealD1Adapter(controlSqlite);
  const now = Date.now();

  const rootToken = 'a'.repeat(64);
  const rootBindingToken = '1'.repeat(64);
  const setupHash = await hashOpaqueSessionToken('f'.repeat(64));
  const rootBindingHash = await hashOpaqueSessionToken(rootBindingToken);

  controlSqlite
    .prepare('INSERT INTO platform_setup_tickets VALUES (?,?,?,?,?,?,NULL)')
    .run(setupHash, 'n'.repeat(43), GOOGLE_ISSUER, ROOT_SUBJECT, now - 60_000, now + 60_000);
  controlSqlite
    .prepare('INSERT INTO platform_first_superadmin VALUES (1,?,?,?,?)')
    .run(GOOGLE_ISSUER, ROOT_SUBJECT, setupHash, now - 55_000);
  controlSqlite.prepare('INSERT INTO platform_admin_auth VALUES (1,1,1)').run();
  controlSqlite
    .prepare('INSERT INTO platform_login_challenges VALUES (?,?,?)')
    .run(rootBindingHash, 'c'.repeat(43), now + 60_000);
  controlSqlite
    .prepare('INSERT INTO platform_login_attempts VALUES (?,?)')
    .run(rootBindingHash, now - 500);
  controlSqlite
    .prepare(`
      INSERT INTO platform_admin_sessions(token_hash, binding_hash, singleton, factor_version, otp_step, issued_at_ms, expires_at_ms)
      VALUES (?, ?, 1, 1, 1, ?, ?)
    `)
    .run(await hashOpaqueSessionToken(rootToken), rootBindingHash, now - 200, now + 3_600_000);

  const baseEnv = {
    CONTROL_DB: controlDb,
    PLATFORM_AUTH_ORIGIN: ADMIN_ORIGIN,
    PLATFORM_AUTH_SCOPE: 'private-platform-auth',
    PLATFORM_CLIENT_ID: ADMIN_CLIENT_ID,
    PLATFORM_TOTP_SECRET: ROOT_TOTP_SECRET,
    PLATFORM_FACTOR_VERSION: '1',
    PLATFORM_INGRESS: { limit: async () => ({ success: true }) },
    PLATFORM_SAAS_CONTROL_ENABLED: 'true',
    PLATFORM_STAFF_AUTH_ENABLED: 'true',
    PLATFORM_STAFF_TOTP_KEK: STAFF_KEK_V2,
    PLATFORM_STAFF_TOTP_KEK_VERSION: '2',
    PLATFORM_STAFF_TOTP_KEK_PREV: STAFF_KEK_V1,
  };

  async function callAdmin(path, { method = 'POST', body = {}, token = rootToken, extraCookie = '', origin = ADMIN_ORIGIN, env = baseEnv } = {}) {
    const headers = {};
    const cookies = [];
    if (token) cookies.push(`${PLATFORM_SESSION_COOKIE}=${token}`);
    if (extraCookie) cookies.push(extraCookie);
    if (cookies.length > 0) headers.Cookie = cookies.join('; ');
    if (origin !== null) headers.Origin = origin;
    if (method !== 'GET' && method !== 'HEAD') {
      headers['Content-Type'] = 'application/json';
    }
    const res = await platformControlCenterWorker.fetch(
      new Request(`${ADMIN_ORIGIN}${path}`, {
        method,
        headers,
        body: method === 'GET' || method === 'HEAD' ? undefined : JSON.stringify(body),
      }),
      env,
    );
    const text = await res.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = { raw: text };
    }
    return { status: res.status, headers: res.headers, json };
  }

  return { controlSqlite, controlDb, rootToken, baseEnv, callAdmin };
}

async function seedStaffWithSession(controlSqlite, {
  email,
  displayName,
  roleCode,
  googleSubject,
  totpCiphertext = 'ciphertext_placeholder_123456',
  totpIv = 'iv_placeholder_1234',
  totpKekVersion = 2,
  factorVersion = 1,
  otpStep = 10,
  status = 'ACTIVE',
  sessionToken = crypto.randomBytes(32).toString('hex'),
}) {
  const now = Date.now();
  const staffId = crypto.randomUUID();
  const assignmentId = crypto.randomUUID();
  const bindingHash = await hashOpaqueSessionToken(crypto.randomBytes(32).toString('hex'));
  const tokenHash = await hashOpaqueSessionToken(sessionToken);

  controlSqlite.prepare(`
    INSERT INTO platform_staff(
      staff_id, email, display_name, google_issuer, google_subject, status,
      totp_ciphertext, totp_iv, totp_kek_version, totp_enrolled_at_ms,
      factor_version, invited_by_subject, last_active_at_ms, created_at_ms, updated_at_ms
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    staffId,
    email,
    displayName,
    GOOGLE_ISSUER,
    googleSubject,
    status,
    totpCiphertext,
    totpIv,
    totpKekVersion,
    now - 10_000,
    factorVersion,
    ROOT_SUBJECT,
    now - 1000,
    now - 20_000,
    now - 1000,
  );

  controlSqlite.prepare(`
    INSERT INTO platform_staff_assignments(
      assignment_id, staff_id, role_code, scope_type, status, assigned_by_subject,
      created_at_ms, revoked_at_ms, updated_at_ms
    ) VALUES (?, ?, ?, 'ALL', 'ACTIVE', ?, ?, NULL, ?)
  `).run(assignmentId, staffId, roleCode, ROOT_SUBJECT, now - 20_000, now - 20_000);

  controlSqlite.prepare(`
    INSERT INTO platform_staff_sessions(
      token_hash, staff_id, binding_hash, factor_version, otp_step,
      issued_at_ms, expires_at_ms, revoked_at_ms
    ) VALUES (?, ?, ?, ?, ?, ?, ?, NULL)
  `).run(tokenHash, staffId, bindingHash, factorVersion, otpStep, now - 500, now + 3_600_000);

  return { staffId, assignmentId, sessionToken };
}

test('M14-W7 RED/GREEN #1: 0021_platform_admin_team.sql registered in CONTROL_D1_MIGRATIONS, STRICT tables, idempotency, zero DELETE & SQL last-Super-Admin triggers', async () => {
  assert.equal(existsSync(join(ROOT, ADR_PATH)), true, 'Missing ADR-M14-W7-platform-admin-team.md');
  assert.equal(existsSync(join(ROOT, MIGRATION_0021_PATH)), true, 'Missing 0021_platform_admin_team.sql');

  const registered = CONTROL_D1_MIGRATIONS.find((m) => m.path === MIGRATION_0021_PATH);
  assert.ok(registered, '0021_platform_admin_team.sql must be registered in CONTROL_D1_MIGRATIONS');
  assert.equal(registered.table, 'platform_staff_login_attempts');

  const fx = await openW7Fixture();
  try {
    // Idempotent re-apply
    applySqlFile(fx.controlSqlite, MIGRATION_0021_PATH);

    const tables = fx.controlSqlite
      .prepare("SELECT name, sql FROM sqlite_master WHERE type = 'table' AND name LIKE 'platform_staff%'")
      .all();
    assert.equal(tables.length, 5, 'Expected exactly 5 platform_staff* tables');
    for (const tbl of tables) {
      assert.match(tbl.sql, /\bSTRICT\b/i, `${tbl.name} must be STRICT`);
    }

    // Root Google identity collision blocked on INSERT
    assert.throws(() => {
      fx.controlSqlite.prepare(`
        INSERT INTO platform_staff(
          staff_id, email, display_name, google_issuer, google_subject, status,
          totp_ciphertext, totp_iv, totp_kek_version, totp_enrolled_at_ms,
          factor_version, invited_by_subject, created_at_ms, updated_at_ms
        ) VALUES (?, 'rootdup@hisabiq.com', 'Dup Root', ?, ?, 'ACTIVE', ?, ?, 1, 1000, 1, ?, 1000, 1000)
      `).run(crypto.randomUUID(), GOOGLE_ISSUER, ROOT_SUBJECT, 'c'.repeat(24), 'i'.repeat(16), ROOT_SUBJECT);
    }, /duplicate founding root superadmin/i);

    // Last-Super-Admin protection: disabling root while zero staff SUPER_ADMIN exist fails closed
    assert.throws(() => {
      fx.controlSqlite.prepare('UPDATE platform_admin_auth SET enabled = 0, factor_version = 2 WHERE singleton = 1').run();
    }, /LAST_SUPER_ADMIN_PROTECTED/);

    // Enroll one active SUPER_ADMIN staff -> root disable now allowed, then demoting or suspending that last staff SUPER_ADMIN fails closed
    const superStaff = await seedStaffWithSession(fx.controlSqlite, {
      email: 'co-admin@hisabiq.com',
      displayName: 'Co Super Admin',
      roleCode: 'SUPER_ADMIN',
      googleSubject: 'google-sub-co-super',
    });

    // Monotonic factor_version guard
    fx.controlSqlite.prepare('UPDATE platform_staff SET factor_version = 2 WHERE staff_id = ?').run(superStaff.staffId);
    assert.throws(() => {
      fx.controlSqlite.prepare('UPDATE platform_staff SET factor_version = 1 WHERE staff_id = ?').run(superStaff.staffId);
    }, /monotonic/i);

    // Zero SQL DELETE trigger on platform_staff & platform_staff_assignments & platform_staff_sessions
    assert.throws(() => {
      fx.controlSqlite.prepare('DELETE FROM platform_staff WHERE staff_id = ?').run(superStaff.staffId);
    }, /cannot be deleted/i);
    assert.throws(() => {
      fx.controlSqlite.prepare('DELETE FROM platform_staff_assignments WHERE assignment_id = ?').run(superStaff.assignmentId);
    }, /cannot be deleted/i);
    assert.throws(() => {
      fx.controlSqlite.prepare('DELETE FROM platform_staff_sessions WHERE staff_id = ?').run(superStaff.staffId);
    }, /cannot be deleted/i);

    // Disable root now that a second active SUPER_ADMIN exists
    fx.controlSqlite.prepare('UPDATE platform_admin_auth SET enabled = 0, factor_version = 2 WHERE singleton = 1').run();

    // Suspending the last remaining SUPER_ADMIN fails closed
    assert.throws(() => {
      fx.controlSqlite.prepare("UPDATE platform_staff SET status = 'SUSPENDED' WHERE staff_id = ?").run(superStaff.staffId);
    }, /LAST_SUPER_ADMIN_PROTECTED/);

    // Demoting the last remaining SUPER_ADMIN assignment fails closed
    assert.throws(() => {
      fx.controlSqlite
        .prepare("UPDATE platform_staff_assignments SET role_code = 'OPS_ADMIN' WHERE assignment_id = ?")
        .run(superStaff.assignmentId);
    }, /LAST_SUPER_ADMIN_PROTECTED/);
  } finally {
    fx.controlSqlite.close();
  }
});

test('M14-W7 RED/GREEN #2: AES-256-GCM per-staff TOTP encryption with row-bound AAD & zero-downtime KEK rotation', async () => {
  const staffAuth = await import('../src/auth/platform-staff-auth.ts');
  assert.equal(typeof staffAuth.encryptStaffTotpSecret, 'function');
  assert.equal(typeof staffAuth.decryptStaffTotpSecret, 'function');

  const staffId = crypto.randomUUID();
  const secretHex = 'abcdef0123456789abcdef0123456789abcdef01';

  const encV1 = await staffAuth.encryptStaffTotpSecret({
    secretHex,
    staffId,
    factorVersion: 1,
    kekHex: STAFF_KEK_V1,
    kekVersion: 1,
  });
  assert.ok(encV1.ciphertext && encV1.iv, 'Expected ciphertext and iv');
  assert.equal(encV1.ciphertext.includes(secretHex), false, 'Plaintext TOTP must never appear in ciphertext');

  // Decrypt using rotated key set (current V2 + prev V1)
  const decrypted = await staffAuth.decryptStaffTotpSecret({
    ciphertext: encV1.ciphertext,
    iv: encV1.iv,
    staffId,
    factorVersion: 1,
    kekVersion: 1,
    kekHex: STAFF_KEK_V2,
    currentKekVersion: 2,
    prevKekHex: STAFF_KEK_V1,
  });
  assert.equal(decrypted, secretHex);

  // Tampered AAD (transplanted to different staffId or factorVersion) must fail closed
  const wrongStaff = await staffAuth.decryptStaffTotpSecret({
    ciphertext: encV1.ciphertext,
    iv: encV1.iv,
    staffId: crypto.randomUUID(),
    factorVersion: 1,
    kekVersion: 1,
    kekHex: STAFF_KEK_V2,
    currentKekVersion: 2,
    prevKekHex: STAFF_KEK_V1,
  });
  assert.equal(wrongStaff, null);

  const wrongFactor = await staffAuth.decryptStaffTotpSecret({
    ciphertext: encV1.ciphertext,
    iv: encV1.iv,
    staffId,
    factorVersion: 2,
    kekVersion: 1,
    kekHex: STAFF_KEK_V2,
    currentKekVersion: 2,
    prevKekHex: STAFF_KEK_V1,
  });
  assert.equal(wrongFactor, null);
});

function pinTestClockMidWindow(t) {
  const realNow = Date.now();
  const pinnedNowMs = Math.floor(realNow / 30_000) * 30_000 - 15_000;
  t.mock.method(Date, 'now', () => pinnedNowMs);
  return pinnedNowMs;
}

test('M14-W7 RED/GREEN #3: Invite -> individual Google + TOTP enrollment -> login, TOTP anti-replay & TOTP reset session revocation', async (t) => {
  pinTestClockMidWindow(t);
  const signIdToken = createGoogleJwtStub(t);
  const fx = await openW7Fixture();
  try {
    const stepNow = Math.floor(Date.now() / 30_000);
    const rootOtp1 = await generateTotpCode(ROOT_TOTP_SECRET, stepNow - 1);

    // 1. Root Super Admin invites new OPS_ADMIN staff member
    const inviteRes = await fx.callAdmin('/api/platform/saas/team/invite', {
      body: {
        email: 'ops.lead@hisabiq.com',
        displayName: 'Nadia Ops',
        roleCode: 'OPS_ADMIN',
        totpCode: rootOtp1,
      },
    });
    assert.equal(inviteRes.status, 201, `Expected 201 on invite, got ${inviteRes.status}: ${JSON.stringify(inviteRes.json)}`);
    assert.ok(inviteRes.json?.inviteToken, 'Expected one-time raw inviteToken');
    assert.ok(inviteRes.json?.staff?.staffId, 'Expected created staffId');
    const { inviteToken, staff } = inviteRes.json;

    // Seed browser challenge for enrollment/login
    const staffBindToken = '2'.repeat(64);
    const staffBindHash = await hashOpaqueSessionToken(staffBindToken);
    const nonce1 = 'e'.repeat(43);
    fx.controlSqlite
      .prepare('INSERT INTO platform_login_challenges VALUES (?,?,?)')
      .run(staffBindHash, nonce1, Date.now() + 120_000);

    // 2. Wrong email rejected on enroll/start
    const wrongEmailRes = await fx.callAdmin('/api/platform/auth/staff/enroll/start', {
      token: null,
      extraCookie: `${CHALLENGE_COOKIE}=${staffBindToken}`,
      body: {
        inviteToken,
        credential: signIdToken({ sub: 'sub-wrong', email: 'intruder@gmail.com', nonce: nonce1 }),
      },
    });
    assert.equal(wrongEmailRes.status, 403);

    // 3. Correct invited email succeeds on enroll/start -> returns one-time otpauthUri
    const startRes = await fx.callAdmin('/api/platform/auth/staff/enroll/start', {
      token: null,
      extraCookie: `${CHALLENGE_COOKIE}=${staffBindToken}`,
      body: {
        inviteToken,
        credential: signIdToken({ sub: 'sub-ops-nadia', email: 'ops.lead@hisabiq.com', nonce: nonce1 }),
      },
    });
    assert.equal(startRes.status, 200, `Expected 200 on enroll/start, got ${startRes.status}: ${JSON.stringify(startRes.json)}`);
    assert.match(String(startRes.json?.otpauthUri || ''), /^otpauth:\/\/totp\//);

    const secretParam = new URL(startRes.json.otpauthUri).searchParams.get('secret');
    assert.ok(secretParam, 'Expected base32 secret in otpauthUri');
    const staffSecretHex = base32ToHex(secretParam);

    // Confirm plaintext secret is NOT stored in Control D1
    const rawInvRow = fx.controlSqlite
      .prepare('SELECT pending_totp_ciphertext FROM platform_staff_invitations WHERE staff_id = ?')
      .get(staff.staffId);
    assert.ok(rawInvRow?.pending_totp_ciphertext);
    assert.equal(rawInvRow.pending_totp_ciphertext.includes(staffSecretHex), false);
    assert.equal(rawInvRow.pending_totp_ciphertext.includes(secretParam), false);

    // 4. Complete enrollment with live 6-digit TOTP
    const staffOtp1 = await generateTotpCode(staffSecretHex, stepNow - 1);
    const completeRes = await fx.callAdmin('/api/platform/auth/staff/enroll/complete', {
      token: null,
      extraCookie: `${CHALLENGE_COOKIE}=${staffBindToken}`,
      body: {
        inviteToken,
        totpCode: staffOtp1,
      },
    });
    assert.equal(completeRes.status, 200, `Expected 200 on enroll/complete, got ${completeRes.status}: ${JSON.stringify(completeRes.json)}`);

    // 5. Login with individual Google + TOTP (fresh stepNow)
    const loginBindToken = '3'.repeat(64);
    const loginBindHash = await hashOpaqueSessionToken(loginBindToken);
    const nonce2 = 'f'.repeat(43);
    fx.controlSqlite
      .prepare('INSERT INTO platform_login_challenges VALUES (?,?,?)')
      .run(loginBindHash, nonce2, Date.now() + 120_000);

    const staffOtp2 = await generateTotpCode(staffSecretHex, stepNow);
    const loginRes = await fx.callAdmin('/api/platform/auth/staff/login', {
      token: null,
      extraCookie: `${CHALLENGE_COOKIE}=${loginBindToken}`,
      body: {
        credential: signIdToken({ sub: 'sub-ops-nadia', email: 'ops.lead@hisabiq.com', nonce: nonce2 }),
        totpCode: staffOtp2,
      },
    });
    assert.equal(loginRes.status, 200, `Expected 200 on staff login, got ${loginRes.status}: ${JSON.stringify(loginRes.json)}`);
    const setCookie = loginRes.headers.get('set-cookie') || '';
    const match = setCookie.match(new RegExp(`${PLATFORM_SESSION_COOKIE}=([0-9a-f]{64})`));
    assert.ok(match, 'Expected HttpOnly __Host-shererp-platform-session cookie on staff login');
    const staffSessionToken = match[1];

    // Replaying exact same TOTP step fails closed
    const replayBindToken = '4'.repeat(64);
    const replayBindHash = await hashOpaqueSessionToken(replayBindToken);
    const nonce3 = 'g'.repeat(43);
    fx.controlSqlite
      .prepare('INSERT INTO platform_login_challenges VALUES (?,?,?)')
      .run(replayBindHash, nonce3, Date.now() + 120_000);
    const replayLoginRes = await fx.callAdmin('/api/platform/auth/staff/login', {
      token: null,
      extraCookie: `${CHALLENGE_COOKIE}=${replayBindToken}`,
      body: {
        credential: signIdToken({ sub: 'sub-ops-nadia', email: 'ops.lead@hisabiq.com', nonce: nonce3 }),
        totpCode: staffOtp2,
      },
    });
    assert.ok(replayLoginRes.status === 401 || replayLoginRes.status === 403, 'Expected TOTP replay rejection');

    // Session endpoint exposes role, permissions & isRootSuperAdmin=false
    const sessRes = await fx.callAdmin('/api/platform/auth/session', { method: 'GET', token: staffSessionToken, origin: null });
    assert.equal(sessRes.status, 200);
    assert.equal(sessRes.json?.authenticated, true);
    assert.equal(sessRes.json?.role, 'OPS_ADMIN');
    assert.equal(sessRes.json?.isRootSuperAdmin, false);
    assert.ok(Array.isArray(sessRes.json?.permissions) && sessRes.json.permissions.length > 0);

    // 6. TOTP reset increments factor_version and immediately invalidates active staff session
    const resetRes = await fx.callAdmin('/api/platform/saas/team/totp/reset', {
      body: {
        staffId: staff.staffId,
        totpCode: await generateTotpCode(ROOT_TOTP_SECRET, stepNow),
        reason: 'Lost authenticator device',
      },
    });
    // Allow either fresh step or test helper step; check status 200 when valid step is accepted
    assert.equal(resetRes.status, 200, `Expected 200 on TOTP reset, got ${resetRes.status}: ${JSON.stringify(resetRes.json)}`);
    const revokedSessRes = await fx.callAdmin('/api/platform/auth/session', { method: 'GET', token: staffSessionToken, origin: null });
    assert.equal(revokedSessRes.status, 401, 'Old staff session must fail closed after factor_version bump');
  } finally {
    fx.controlSqlite.close();
  }
});

test('M14-W7 RED/GREEN #4: KISS 5-role RBAC enforcement across Admin Control Center endpoints', async () => {
  const fx = await openW7Fixture();
  try {
    const ops = await seedStaffWithSession(fx.controlSqlite, {
      email: 'ops@hisabiq.com',
      displayName: 'Ops User',
      roleCode: 'OPS_ADMIN',
      googleSubject: 'sub-rbac-ops',
    });
    const billing = await seedStaffWithSession(fx.controlSqlite, {
      email: 'billing@hisabiq.com',
      displayName: 'Billing User',
      roleCode: 'BILLING_ADMIN',
      googleSubject: 'sub-rbac-billing',
    });
    const support = await seedStaffWithSession(fx.controlSqlite, {
      email: 'support@hisabiq.com',
      displayName: 'Support Agent',
      roleCode: 'SUPPORT_AGENT',
      googleSubject: 'sub-rbac-support',
    });
    const auditor = await seedStaffWithSession(fx.controlSqlite, {
      email: 'auditor@hisabiq.com',
      displayName: 'Read Auditor',
      roleCode: 'READ_ONLY_AUDITOR',
      googleSubject: 'sub-rbac-auditor',
    });

    // READ_ONLY_AUDITOR: reads OK, mutations 403
    assert.equal((await fx.callAdmin('/api/platform/saas/inbox', { token: auditor.sessionToken })).status, 200);
    assert.equal((await fx.callAdmin('/api/platform/saas/audit/list', { token: auditor.sessionToken })).status, 200);
    const auditorMut = await fx.callAdmin('/api/platform/saas/ops/announcements/upsert', {
      token: auditor.sessionToken,
      body: { title: 'Blocked', body: 'Should fail', audience: 'ALL', severity: 'INFO', status: 'DRAFT' },
    });
    assert.equal(auditorMut.status, 403);
    assert.equal(auditorMut.json?.code, 'INSUFFICIENT_ROLE_PERMISSION');

    // SUPPORT_AGENT: tickets read OK; team invite & refunds 403
    assert.equal((await fx.callAdmin('/api/platform/saas/ops/tickets/list', { token: support.sessionToken })).status, 200);
    assert.equal(
      (await fx.callAdmin('/api/platform/saas/team/invite', {
        token: support.sessionToken,
        body: { email: 'x@hisabiq.com', displayName: 'No Perm', roleCode: 'SUPPORT_AGENT', totpCode: '000000' },
      })).status,
      403,
    );
    assert.equal(
      (await fx.callAdmin('/api/platform/saas/refunds/process', {
        token: support.sessionToken,
        body: { refundId: crypto.randomUUID(), decision: 'COMPLETED' },
      })).status,
      403,
    );

    // BILLING_ADMIN: catalog list OK; team list 403
    assert.equal((await fx.callAdmin('/api/platform/saas/catalog/list', { token: billing.sessionToken })).status, 200);
    assert.equal(
      (await fx.callAdmin('/api/platform/saas/team/list', { token: billing.sessionToken })).status,
      403,
    );

    // OPS_ADMIN: announcements upsert OK; team invite 403
    assert.equal(
      (await fx.callAdmin('/api/platform/saas/ops/announcements/upsert', {
        token: ops.sessionToken,
        body: { title: 'Maintenance Notice', body: 'R2 backup at 3 AM', audience: 'ALL', severity: 'INFO', status: 'DRAFT' },
      })).status,
      200,
    );
    assert.equal(
      (await fx.callAdmin('/api/platform/saas/team/invite', {
        token: ops.sessionToken,
        body: { email: 'y@hisabiq.com', displayName: 'Blocked', roleCode: 'OPS_ADMIN', totpCode: '000000' },
      })).status,
      403,
    );
  } finally {
    fx.controlSqlite.close();
  }
});

test('M14-W7 RED/GREEN #5: Security & transport boundaries — flag-off 404/401, root break-glass continuity, query-string 400, bad origin 403 & live TeamRolesPage wiring', async () => {
  const fx = await openW7Fixture();
  try {
    const ops = await seedStaffWithSession(fx.controlSqlite, {
      email: 'ops.flag@hisabiq.com',
      displayName: 'Flag Ops',
      roleCode: 'OPS_ADMIN',
      googleSubject: 'sub-flag-ops',
    });

    // 1. Flag off -> team/staff routes return 404, staff session fails closed 401, root Super Admin continues 200
    const offEnv = { ...fx.baseEnv, PLATFORM_STAFF_AUTH_ENABLED: 'false' };
    assert.equal((await fx.callAdmin('/api/platform/saas/team/list', { env: offEnv })).status, 404);
    assert.equal((await fx.callAdmin('/api/platform/auth/staff/login', { token: null, env: offEnv })).status, 404);
    assert.equal((await fx.callAdmin('/api/platform/auth/session', { method: 'GET', token: ops.sessionToken, origin: null, env: offEnv })).status, 401);
    assert.equal((await fx.callAdmin('/api/platform/saas/inbox', { token: ops.sessionToken, env: offEnv })).status, 401);
    assert.equal((await fx.callAdmin('/api/platform/auth/session', { method: 'GET', token: fx.rootToken, origin: null, env: offEnv })).status, 200);
    assert.equal((await fx.callAdmin('/api/platform/saas/inbox', { token: fx.rootToken, env: offEnv })).status, 200);

    // 2. Query string 400, bad origin 403, unauthenticated 401
    assert.equal((await fx.callAdmin('/api/platform/saas/team/list?limit=10')).status, 400);
    assert.equal((await fx.callAdmin('/api/platform/saas/team/list', { origin: 'https://evil.example' })).status, 403);
    assert.equal((await fx.callAdmin('/api/platform/saas/team/list', { token: null })).status, 401);

    // 3. Live UI wiring checks (replaces final ComingSoonPage stub for M14-W7)
    assert.equal(existsSync(join(ROOT, 'frontend/hisabiq-ui/src/admin-control/teamApi.ts')), true, 'Missing admin-control/teamApi.ts');
    assert.equal(existsSync(join(ROOT, 'frontend/hisabiq-ui/src/admin-control/pages/TeamRolesPage.tsx')), true, 'Missing TeamRolesPage.tsx');
    const appSrc = readFileSync(join(ROOT, 'frontend/hisabiq-ui/src/admin-control/AdminControlApp.tsx'), 'utf8');
    assert.match(appSrc, /TeamRolesPage/, 'AdminControlApp.tsx must mount TeamRolesPage');
    assert.doesNotMatch(appSrc, /wave="M14-W7"/, 'AdminControlApp.tsx must replace the M14-W7 ComingSoonPage stub');
  } finally {
    fx.controlSqlite.close();
  }
});


test('M14-W7 Rebuild-1 RED/GREEN #6: Symmetric cross-surface TOTP anti-replay (TEAM_* -> Override/Config, ENROLL -> Login), challenge nonce consumption & step-up throttling', async (t) => {
  pinTestClockMidWindow(t);
  const signIdToken = createGoogleJwtStub(t);
  const fx = await openW7Fixture();
  try {
    const now = Date.now();
    const stepNow = Math.floor(now / 30_000);
    const shopId = crypto.randomUUID();

    // Seed a shop reservation so startSaasSupportSession reaches TOTP anti-replay check
    fx.controlSqlite.prepare(`
      INSERT INTO platform_shop_reservations(shop_id, operation_id, display_name, created_by_subject, created_at_ms)
      VALUES (?, ?, 'Replay Target Shop', ?, ?)
    `).run(shopId, crypto.randomUUID(), ROOT_SUBJECT, now - 50_000);

    // 1. Root uses stepNow on TEAM_STAFF_INVITE -> succeeds (201)
    const rootOtpNow = await generateTotpCode(ROOT_TOTP_SECRET, stepNow);
    const rootOtpPrev = await generateTotpCode(ROOT_TOTP_SECRET, stepNow - 1);
    const inviteRes = await fx.callAdmin('/api/platform/saas/team/invite', {
      body: {
        email: 'replay.check@hisabiq.com',
        displayName: 'Replay Check',
        roleCode: 'OPS_ADMIN',
        totpCode: rootOtpNow,
      },
    });
    assert.equal(inviteRes.status, 201);
    const { inviteToken } = inviteRes.json;

    // 2. Replaying stepNow OR older stepNow-1 (still in [step-1, step]) on support override MUST fail closed (403) with 0 sessions minted
    for (const replayOtp of [rootOtpNow, rootOtpPrev]) {
      const ovRes = await fx.callAdmin('/api/platform/saas/support/sessions/start', {
        body: {
          shopId,
          overrideMode: true,
          totpCode: replayOtp,
          reason: 'Attempting cross-surface TOTP replay after TEAM_STAFF_INVITE',
        },
      });
      assert.equal(ovRes.status, 403, `Expected 403 replay rejection on override start, got ${ovRes.status}: ${JSON.stringify(ovRes.json)}`);
    }
    const mintedOverrides = fx.controlSqlite
      .prepare('SELECT COUNT(*) AS cnt FROM saas_support_sessions WHERE shop_id = ?')
      .get(shopId);
    assert.equal(Number(mintedOverrides.cnt), 0, 'Zero override sessions may be minted on replayed TEAM_* TOTP step');

    // 3. Staff enrolls using stepNow - 1 -> immediate login with exact same enrollment TOTP code MUST fail closed
    const enrollBind = '5'.repeat(64);
    const enrollBindHash = await hashOpaqueSessionToken(enrollBind);
    const enrollNonce = 'h'.repeat(43);
    fx.controlSqlite
      .prepare('INSERT INTO platform_login_challenges VALUES (?,?,?)')
      .run(enrollBindHash, enrollNonce, Date.now() + 120_000);

    const startRes = await fx.callAdmin('/api/platform/auth/staff/enroll/start', {
      token: null,
      extraCookie: `${CHALLENGE_COOKIE}=${enrollBind}`,
      body: {
        inviteToken,
        credential: signIdToken({ sub: 'sub-replay-staff', email: 'replay.check@hisabiq.com', nonce: enrollNonce }),
      },
    });
    assert.equal(startRes.status, 200);
    const staffSecretHex = base32ToHex(new URL(startRes.json.otpauthUri).searchParams.get('secret'));
    const enrollOtp = await generateTotpCode(staffSecretHex, stepNow - 1);

    // Wrong challenge cookie on enroll/complete MUST fail closed (binding_hash match)
    const wrongBind = '6'.repeat(64);
    const wrongBindHash = await hashOpaqueSessionToken(wrongBind);
    fx.controlSqlite
      .prepare('INSERT INTO platform_login_challenges VALUES (?,?,?)')
      .run(wrongBindHash, 'i'.repeat(43), Date.now() + 120_000);
    const wrongBindComplete = await fx.callAdmin('/api/platform/auth/staff/enroll/complete', {
      token: null,
      extraCookie: `${CHALLENGE_COOKIE}=${wrongBind}`,
      body: { inviteToken, totpCode: enrollOtp },
    });
    assert.equal(wrongBindComplete.status, 403, 'enroll/complete must bind to the exact challenge cookie from enroll/start');

    const okComplete = await fx.callAdmin('/api/platform/auth/staff/enroll/complete', {
      token: null,
      extraCookie: `${CHALLENGE_COOKIE}=${enrollBind}`,
      body: { inviteToken, totpCode: enrollOtp },
    });
    assert.equal(okComplete.status, 200);

    // Pending encrypted TOTP fields MUST be cleared after consumption
    const invAfter = fx.controlSqlite
      .prepare('SELECT pending_totp_ciphertext, pending_totp_iv, pending_totp_kek_version FROM platform_staff_invitations WHERE staff_id = ?')
      .get(inviteRes.json.staff.staffId);
    assert.equal(invAfter.pending_totp_ciphertext, null, 'pending_totp_ciphertext must be cleared after enrollment');
    assert.equal(invAfter.pending_totp_iv, null, 'pending_totp_iv must be cleared after enrollment');
    assert.equal(invAfter.pending_totp_kek_version, null, 'pending_totp_kek_version must be cleared after enrollment');

    // Attempt to replay the exact enrollOtp on /api/platform/auth/staff/login -> MUST fail closed (403)
    const loginBind1 = '7'.repeat(64);
    const loginBind1Hash = await hashOpaqueSessionToken(loginBind1);
    const loginNonce1 = 'j'.repeat(43);
    fx.controlSqlite
      .prepare('INSERT INTO platform_login_challenges VALUES (?,?,?)')
      .run(loginBind1Hash, loginNonce1, Date.now() + 120_000);
    const replayEnrollLogin = await fx.callAdmin('/api/platform/auth/staff/login', {
      token: null,
      extraCookie: `${CHALLENGE_COOKIE}=${loginBind1}`,
      body: {
        credential: signIdToken({ sub: 'sub-replay-staff', email: 'replay.check@hisabiq.com', nonce: loginNonce1 }),
        totpCode: enrollOtp,
      },
    });
    assert.equal(replayEnrollLogin.status, 403, `Expected 403 when replaying enrollment TOTP on login, got ${replayEnrollLogin.status}`);

    // 4. Fresh stepNow login succeeds AND consumes challenge nonce in platform_login_cancellations + clears challenge cookie
    const loginOtpNow = await generateTotpCode(staffSecretHex, stepNow);
    const goodLogin = await fx.callAdmin('/api/platform/auth/staff/login', {
      token: null,
      extraCookie: `${CHALLENGE_COOKIE}=${loginBind1}`,
      body: {
        credential: signIdToken({ sub: 'sub-replay-staff', email: 'replay.check@hisabiq.com', nonce: loginNonce1 }),
        totpCode: loginOtpNow,
      },
    });
    assert.equal(goodLogin.status, 200);
    const setCookies = typeof goodLogin.headers.getSetCookie === 'function'
      ? goodLogin.headers.getSetCookie()
      : [goodLogin.headers.get('set-cookie') || ''];
    assert.ok(
      setCookies.some((sc) => sc.includes(`${CHALLENGE_COOKIE}=`) && /Max-Age=0/i.test(sc)),
      `Expected ${CHALLENGE_COOKIE} cleared with Max-Age=0, got: ${JSON.stringify(setCookies)}`,
    );
    const cancelled = fx.controlSqlite
      .prepare('SELECT 1 AS hit FROM platform_login_cancellations WHERE binding_hash = ?')
      .get(loginBind1Hash);
    assert.ok(cancelled?.hit, 'Successful staff login must cancel binding_hash in platform_login_cancellations');

    // Reusing the same consumed challenge cookie fails with 401 CHALLENGE_EXPIRED
    const reuseChallenge = await fx.callAdmin('/api/platform/auth/staff/login', {
      token: null,
      extraCookie: `${CHALLENGE_COOKIE}=${loginBind1}`,
      body: {
        credential: signIdToken({ sub: 'sub-replay-staff', email: 'replay.check@hisabiq.com', nonce: loginNonce1 }),
        totpCode: loginOtpNow,
      },
    });
    assert.equal(reuseChallenge.status, 401);

    // 5. Step-up D1 throttling: 6 rapid bad TOTP attempts on /team/invite trigger 429
    let got429 = false;
    for (let i = 0; i < 6; i++) {
      const r = await fx.callAdmin('/api/platform/saas/team/invite', {
        body: {
          email: `throttle${i}@hisabiq.com`,
          displayName: `Throttle ${i}`,
          roleCode: 'READ_ONLY_AUDITOR',
          totpCode: '000000',
        },
      });
      if (r.status === 429) {
        got429 = true;
        break;
      }
    }
    assert.equal(got429, true, 'Expected 429 rate-limit on rapid failed /team/* TOTP attempts');
  } finally {
    fx.controlSqlite.close();
  }
});

test('M14-W7 Rebuild-1 RED/GREEN #7: Last-Super-Admin TOTP reset lockout guard, trigger hardening & saas_support_sessions revocation on suspend/reset/revoke', async (t) => {
  pinTestClockMidWindow(t);
  const fx = await openW7Fixture();
  try {
    const now = Date.now();
    const stepNow = Math.floor(now / 30_000);
    const staffAuth = await import('../src/auth/platform-staff-auth.ts');

    // Create a real encrypted TOTP secret for a staff SUPER_ADMIN
    const superSecretHex = 'fedcba9876543210fedcba9876543210fedcba98';
    const superStaffId = crypto.randomUUID();
    const encSuper = await staffAuth.encryptStaffTotpSecret({
      secretHex: superSecretHex,
      staffId: superStaffId,
      factorVersion: 1,
      kekHex: STAFF_KEK_V2,
      kekVersion: 2,
    });
    const superSessionToken = crypto.randomBytes(32).toString('hex');
    const superAssignId = crypto.randomUUID();

    fx.controlSqlite.prepare(`
      INSERT INTO platform_staff(
        staff_id, email, display_name, google_issuer, google_subject, status,
        totp_ciphertext, totp_iv, totp_kek_version, totp_enrolled_at_ms,
        factor_version, invited_by_subject, last_active_at_ms, created_at_ms, updated_at_ms
      ) VALUES (?, 'sole.super@hisabiq.com', 'Sole Super', ?, 'sub-sole-super', 'ACTIVE', ?, ?, 2, ?, 1, ?, ?, ?, ?)
    `).run(superStaffId, GOOGLE_ISSUER, encSuper.ciphertext, encSuper.iv, now - 10_000, ROOT_SUBJECT, now - 1000, now - 20_000, now - 1000);
    fx.controlSqlite.prepare(`
      INSERT INTO platform_staff_assignments(
        assignment_id, staff_id, role_code, scope_type, status, assigned_by_subject, created_at_ms, revoked_at_ms, updated_at_ms
      ) VALUES (?, ?, 'SUPER_ADMIN', 'ALL', 'ACTIVE', ?, ?, NULL, ?)
    `).run(superAssignId, superStaffId, ROOT_SUBJECT, now - 20_000, now - 20_000);
    fx.controlSqlite.prepare(`
      INSERT INTO platform_staff_sessions(
        token_hash, staff_id, binding_hash, factor_version, otp_step, issued_at_ms, expires_at_ms, revoked_at_ms
      ) VALUES (?, ?, ?, 1, 10, ?, ?, NULL)
    `).run(
      await hashOpaqueSessionToken(superSessionToken),
      superStaffId,
      await hashOpaqueSessionToken(crypto.randomBytes(32).toString('hex')),
      now - 500,
      now + 3_600_000,
    );

    const ops = await seedStaffWithSession(fx.controlSqlite, {
      email: 'ops.revoke@hisabiq.com',
      displayName: 'Ops Revoke',
      roleCode: 'OPS_ADMIN',
      googleSubject: 'sub-ops-revoke',
    });

    // Seed an active saas_support_sessions row owned by ops
    const shopId = crypto.randomUUID();
    const requestId = crypto.randomUUID();
    const supportSessionId = crypto.randomUUID();
    fx.controlSqlite.prepare(`
      INSERT INTO platform_shop_reservations(shop_id, operation_id, display_name, created_by_subject, created_at_ms)
      VALUES (?, ?, 'Support Revoke Shop', ?, ?)
    `).run(shopId, crypto.randomUUID(), ROOT_SUBJECT, now - 50_000);
    fx.controlSqlite.prepare(`
      INSERT INTO saas_support_access_requests(
        request_id, shop_id, owner_account_id, requested_by_subject, reason,
        status, requested_at_ms, request_expires_at_ms, decided_at_ms, approved_until_ms, revoked_at_ms
      ) VALUES (?, ?, NULL, 'sub-ops-revoke', 'Need read-only diagnostics', 'APPROVED', ?, ?, ?, ?, NULL)
    `).run(requestId, shopId, now - 20_000, now + 1_800_000, now - 10_000, now + 1_800_000);
    fx.controlSqlite.prepare(`
      INSERT INTO saas_support_sessions(
        session_id, shop_id, request_id, access_mode, owner_visible,
        actor_subject, admin_session_hash, reason, totp_otp_step,
        started_at_ms, expires_at_ms, max_expires_at_ms, extensions_count, ended_at_ms
      ) VALUES (?, ?, ?, 'OWNER_APPROVED', 1, 'sub-ops-revoke', ?, 'Active diagnostic session', NULL, ?, ?, ?, 0, NULL)
    `).run(supportSessionId, shopId, requestId, await hashOpaqueSessionToken(ops.sessionToken), now - 5000, now + 600_000, now - 5000 + 3_600_000);

    // 1. Revoking ops's sessions ends their active saas_support_sessions row too
    const revRes = await fx.callAdmin('/api/platform/saas/team/sessions/revoke', {
      body: { staffId: ops.staffId, reason: 'Offboarding active support session' },
    });
    assert.equal(revRes.status, 200);
    const supportAfterRevoke = fx.controlSqlite
      .prepare('SELECT ended_at_ms FROM saas_support_sessions WHERE session_id = ?')
      .get(supportSessionId);
    assert.ok(supportAfterRevoke?.ended_at_ms != null, 'Revoking staff sessions must end active saas_support_sessions');

    // 2. Un-revoking a revoked platform_staff_sessions row is blocked by SQLite trigger
    assert.throws(() => {
      fx.controlSqlite
        .prepare('UPDATE platform_staff_sessions SET revoked_at_ms = NULL WHERE staff_id = ?')
        .run(ops.staffId);
    }, /cannot be un-revoked/i);

    // 3. Disable root so sole.super is now the LAST active SUPER_ADMIN
    fx.controlSqlite.prepare('UPDATE platform_admin_auth SET enabled = 0, factor_version = 2 WHERE singleton = 1').run();

    // Reassigning sole SUPER_ADMIN assignment to another staff_id is blocked by trigger
    assert.throws(() => {
      fx.controlSqlite
        .prepare('UPDATE platform_staff_assignments SET staff_id = ? WHERE assignment_id = ?')
        .run(ops.staffId, superAssignId);
    }, /LAST_SUPER_ADMIN_PROTECTED/);

    // Resetting TOTP on the sole remaining active SUPER_ADMIN MUST fail closed with 409 LAST_SUPER_ADMIN_PROTECTED
    const superOtp = await generateTotpCode(superSecretHex, stepNow);
    const selfReset = await fx.callAdmin('/api/platform/saas/team/totp/reset', {
      token: superSessionToken,
      body: {
        staffId: superStaffId,
        totpCode: superOtp,
        reason: 'Must not lock out sole remaining super admin',
      },
    });
    assert.equal(selfReset.status, 409, `Expected 409 LAST_SUPER_ADMIN_PROTECTED, got ${selfReset.status}: ${JSON.stringify(selfReset.json)}`);
    assert.equal(selfReset.json?.code, 'LAST_SUPER_ADMIN_PROTECTED');
    const soleAfter = fx.controlSqlite
      .prepare('SELECT factor_version, status FROM platform_staff WHERE staff_id = ?')
      .get(superStaffId);
    assert.equal(soleAfter.factor_version, 1, 'factor_version must remain unchanged on blocked last-Super-Admin reset');
  } finally {
    fx.controlSqlite.close();
  }
});

test('M14-W7 Rebuild-1 RED/GREEN #8: Strict domain-scoped RBAC (no saas.read cross-role leakage), support config 403 wall, signup/freeze RBAC & Google JWT nbf guard', async (t) => {
  const signIdToken = createGoogleJwtStub(t);
  const fx = await openW7Fixture();
  try {
    const ops = await seedStaffWithSession(fx.controlSqlite, {
      email: 'ops.strict@hisabiq.com',
      displayName: 'Ops Strict',
      roleCode: 'OPS_ADMIN',
      googleSubject: 'sub-strict-ops',
    });
    const billing = await seedStaffWithSession(fx.controlSqlite, {
      email: 'billing.strict@hisabiq.com',
      displayName: 'Billing Strict',
      roleCode: 'BILLING_ADMIN',
      googleSubject: 'sub-strict-billing',
    });
    const support = await seedStaffWithSession(fx.controlSqlite, {
      email: 'support.strict@hisabiq.com',
      displayName: 'Support Strict',
      roleCode: 'SUPPORT_AGENT',
      googleSubject: 'sub-strict-support',
    });

    // 1. SUPPORT_AGENT MUST be denied (403) on billing/catalog/SMS ledger reads
    for (const path of [
      '/api/platform/saas/catalog/list',
      '/api/platform/saas/invoices/list',
      '/api/platform/saas/payments/list',
      '/api/platform/saas/refunds/list',
      '/api/platform/saas/sms/ledger',
    ]) {
      const r = await fx.callAdmin(path, { token: support.sessionToken });
      assert.equal(r.status, 403, `SUPPORT_AGENT must get 403 on ${path}, got ${r.status}`);
      assert.equal(r.json?.code, 'INSUFFICIENT_ROLE_PERMISSION');
    }

    // 2. BILLING_ADMIN MUST be denied (403) on support reads/writes
    for (const path of [
      '/api/platform/saas/support/requests/list',
      '/api/platform/saas/support/sessions/list',
      '/api/platform/saas/support/requests/create',
    ]) {
      const r = await fx.callAdmin(path, { token: billing.sessionToken });
      assert.equal(r.status, 403, `BILLING_ADMIN must get 403 on ${path}, got ${r.status}`);
      assert.equal(r.json?.code, 'INSUFFICIENT_ROLE_PERMISSION');
    }

    // 3. Non-super staff hitting W5 financial/delete walls MUST get 403 SUPPORT_FINANCIAL_OR_DELETE_FORBIDDEN (not 401)
    const delConfig = await fx.callAdmin('/api/platform/saas/support/config/delete', {
      token: ops.sessionToken,
      body: { shopId: crypto.randomUUID() },
    });
    assert.equal(delConfig.status, 403);
    assert.equal(delConfig.json?.code, 'SUPPORT_FINANCIAL_OR_DELETE_FORBIDDEN');

    const erpPost = await fx.callAdmin('/api/platform/support/erp/shell', {
      token: support.sessionToken,
      body: {},
    });
    assert.equal(erpPost.status, 403);
    assert.equal(erpPost.json?.code, 'SUPPORT_FINANCIAL_OR_DELETE_FORBIDDEN');

    // 4. Non-super staff hitting security freeze MUST get 403 INSUFFICIENT_ROLE_PERMISSION (not 401)
    const recEnv = { ...fx.baseEnv, PLATFORM_OWNER_RECOVERY_ENABLED: 'true', PLATFORM_SIGNUP_APPROVALS_ENABLED: 'true' };
    const freezeByOps = await fx.callAdmin('/api/platform/shops/freeze', {
      token: ops.sessionToken,
      env: recEnv,
      body: { shopId: crypto.randomUUID(), reason: 'Blocked for OPS_ADMIN' },
    });
    assert.equal(freezeByOps.status, 403);
    assert.equal(freezeByOps.json?.code, 'INSUFFICIENT_ROLE_PERMISSION');

    const approveByBilling = await fx.callAdmin('/api/platform/signups/approve', {
      token: billing.sessionToken,
      env: recEnv,
      body: { signupId: crypto.randomUUID() },
    });
    assert.equal(approveByBilling.status, 403);
    assert.equal(approveByBilling.json?.code, 'INSUFFICIENT_ROLE_PERMISSION');

    // 5. verifyStaffGoogleIdToken rejects future nbf claim
    const staffAuth = await import('../src/auth/platform-staff-auth.ts');
    const futureNbfToken = signIdToken({
      sub: 'sub-nbf',
      email: 'nbf@hisabiq.com',
      nonce: 'k'.repeat(43),
      nbf: Math.floor(Date.now() / 1000) + 300,
    });
    const verified = await staffAuth.verifyStaffGoogleIdToken({
      token: futureNbfToken,
      clientId: ADMIN_CLIENT_ID,
      expectedNonce: 'k'.repeat(43),
    });
    assert.equal(verified, null, 'verifyStaffGoogleIdToken must reject JWT with future nbf');
  } finally {
    fx.controlSqlite.close();
  }
});
