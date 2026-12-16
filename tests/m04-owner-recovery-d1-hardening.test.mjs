import test from 'node:test';
import assert from 'node:assert/strict';
import { createSign, generateKeyPairSync } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import multiShopOwnerWorker from '../src/m03-owner-multi-shop-worker.js';
import { createRealD1Adapter } from './fixtures/m03-owner-real-sqlite-harness.mjs';
import { createOpaqueSessionToken, hashOpaqueSessionToken } from '../src/auth/session-token.js';
import {
  freezeOwnerShop,
  recoverOwnerAccountGmail,
  unfreezeOwnerShop,
} from '../src/auth/platform-owner-recovery.js';
import { validateOwnerSession } from '../src/auth/platform-owner-sessions.js';
import { CONTROL_D1_MIGRATIONS } from '../scripts/portable-account-config.mjs';

const OWNER_ORIGIN = 'https://owner.example.test';
const ADMIN_ORIGIN = 'https://admin.example.test';
const CLIENT_ID = '9988776655-recovery.apps.googleusercontent.com';

const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const KID = 'recovery-test-kid-1';
const JWK = { ...publicKey.export({ format: 'jwk' }), kid: KID, alg: 'RS256', use: 'sig' };

function b64url(input) {
  return Buffer.from(input)
    .toString('base64')
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/, '');
}

function signGoogleJwt({ sub, email, nonce, aud = CLIENT_ID }) {
  const nowSec = Math.floor(Date.now() / 1000);
  const header = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid: KID }));
  const payload = b64url(JSON.stringify({
    iss: 'https://accounts.google.com',
    aud,
    sub,
    email,
    email_verified: true,
    nonce,
    iat: nowSec - 10,
    exp: nowSec + 300,
  }));
  const signingInput = `${header}.${payload}`;
  const sig = createSign('RSA-SHA256').update(signingInput).end().sign(privateKey);
  return `${signingInput}.${b64url(sig)}`;
}

function applySqlFile(sqlite, relPath) {
  const raw = readFileSync(new URL(`../${relPath}`, import.meta.url), 'utf8');
  for (const chunk of raw.split(/--\s*next statement/i)) {
    const stmt = chunk.trim();
    if (stmt) sqlite.exec(stmt);
  }
}

function extractCookie(response, cookieName) {
  const list = typeof response.headers.getSetCookie === 'function'
    ? response.headers.getSetCookie()
    : [response.headers.get('set-cookie') || ''];
  for (const raw of list) {
    const match = new RegExp(`(?:^|,\\s*)${cookieName}=([^;,\\s]+)`).exec(raw);
    if (match) return `${cookieName}=${match[1]}`;
  }
  return '';
}

async function createMultiShopRecoveryFixture() {
  const controlSql = new DatabaseSync(':memory:');
  controlSql.exec('PRAGMA foreign_keys = ON;');
  for (const m of [
    'staging-migrations/platform-auth/0001_platform_bootstrap.sql',
    'staging-migrations/platform-auth/0002_platform_sessions.sql',
    'staging-migrations/platform-onboarding/0001_shop_reservations.sql',
    'staging-migrations/platform-onboarding/0002_shop_bindings.sql',
    'staging-migrations/platform-onboarding/0003_owner_invitations.sql',
    'staging-migrations/platform-onboarding/0004_first_shop_owner.sql',
    'staging-migrations/platform-onboarding/0005_owner_sessions.sql',
    'staging-migrations/platform-onboarding/0006_owner_login_challenges.sql',
    'staging-migrations/platform-onboarding/0007_owner_gmail_approvals.sql',
    'staging-migrations/platform-onboarding/0008_owner_gmail_challenges.sql',
    'staging-migrations/platform-owner-write/0009_owner_session_generation.sql',
    'staging-migrations/platform-owner-write/0010_owner_grant_claim.sql',
    'staging-migrations/platform-onboarding/0011_control_center_provisioning.sql',
    'staging-migrations/platform-onboarding/0013_platform_signup_requests.sql',
    'staging-migrations/platform-onboarding/0014_owner_trusted_device_pin_and_recovery.sql',
    'staging-migrations/platform-onboarding/0017_owner_recovery_subject_rotation.sql',
  ]) {
    applySqlFile(controlSql, m);
  }
  // Verify 0017 is idempotent on re-apply
  applySqlFile(controlSql, 'staging-migrations/platform-onboarding/0017_owner_recovery_subject_rotation.sql');

  const now = Date.now();
  const adminToken = createOpaqueSessionToken();
  const adminHash = await hashOpaqueSessionToken(adminToken);
  const setupHash = '1'.repeat(64);
  const bindingHash = '2'.repeat(64);
  controlSql.prepare('INSERT INTO platform_setup_tickets VALUES (?,?,?,?,?,?,NULL)')
    .run(setupHash, 'n'.repeat(43), 'https://accounts.google.com', 'super-admin-1', now - 10_000, now + 60_000);
  controlSql.prepare('INSERT INTO platform_first_superadmin VALUES (1,?,?,?,?)')
    .run('https://accounts.google.com', 'super-admin-1', setupHash, now - 5_000);
  controlSql.prepare('INSERT INTO platform_admin_auth VALUES (1,1,1)').run();
  controlSql.prepare('INSERT INTO platform_login_challenges VALUES (?,?,?)')
    .run(bindingHash, 'c'.repeat(43), now + 60_000);
  controlSql.prepare('INSERT INTO platform_login_attempts VALUES (?,?)').run(bindingHash, now - 500);
  controlSql.prepare(`
    INSERT INTO platform_admin_sessions(token_hash, binding_hash, singleton, factor_version, otp_step, issued_at_ms, expires_at_ms)
    VALUES (?, ?, 1, 1, 1, ?, ?)
  `).run(adminHash, bindingHash, now - 200, now + 3_600_000);

  const shopId = crypto.randomUUID();
  const databaseId = crypto.randomUUID();
  const databaseMarker = crypto.randomUUID();

  // Seed shop_identity BEFORE applying 0002_shop_owner_write_grant (FK + singleton row seed) and 0004_owner_write_lease
  const shopSql = new DatabaseSync(':memory:');
  shopSql.exec('PRAGMA foreign_keys = ON;');
  applySqlFile(shopSql, 'staging-migrations/shop-identity/0001_shop_identity.sql');
  shopSql.prepare('INSERT INTO shop_identity VALUES (1,?,?,?)').run(shopId, databaseId, databaseMarker);
  applySqlFile(shopSql, 'staging-migrations/shop-owner-write/0002_shop_owner_write_grant.sql');
  applySqlFile(shopSql, 'staging-migrations/shop-owner-write/0004_owner_write_lease.sql');

  controlSql.prepare('INSERT INTO platform_shop_reservations VALUES (?,?,?,?,?)')
    .run(shopId, crypto.randomUUID(), 'Recovered Hardware Shop', 'super-admin-1', now - 5_000);
  controlSql.prepare('INSERT INTO platform_shop_bindings VALUES (?,?,?,?,?)')
    .run(shopId, databaseId, databaseMarker, 'super-admin-1', now - 4_000);
  controlSql.prepare('INSERT INTO platform_owner_gmail_approvals VALUES (?,?,?,?)')
    .run(shopId, 'original.owner@gmail.com', 'super-admin-1', now - 3_500);
  controlSql.prepare(`
    INSERT INTO platform_shop_provisioning(shop_id, owner_email, database_marker, stage, database_id, binding_key, allocation_evidence)
    VALUES (?, ?, ?, 'ready', ?, 'SHOP_POOL_01', 'prewarmed-pool-claim')
  `).run(shopId, 'original.owner@gmail.com', databaseMarker, databaseId);
  controlSql.prepare(`
    INSERT INTO platform_owner_identities(identity_id, shop_id, identity_type, identity_key, mobile_key, status, security_epoch, created_at_ms)
    VALUES (?, ?, 'google_gmail', 'original.owner@gmail.com', '01712345678', 'Active', 1, ?)
  `).run(crypto.randomUUID(), shopId, now - 3_000);

  const controlDb = createRealD1Adapter(controlSql);
  const shopDb = createRealD1Adapter(shopSql);
  const env = {
    OWNER_AUTH_ORIGIN: OWNER_ORIGIN,
    PLATFORM_AUTH_ORIGIN: ADMIN_ORIGIN,
    PLATFORM_OWNER_CLIENT_ID: CLIENT_ID,
    OWNER_LOGIN_ENABLED: 'true',
    OWNER_GMAIL_SIGNUP_ENABLED: 'true',
    OWNER_WRITE_GRANTS_ENABLED: 'true',
    OWNER_INGRESS: { limit: async () => ({ success: true }) },
    CONTROL_DB: controlDb,
    SHOP_POOL_01: shopDb,
  };

  async function googleLogin({ sub, email }) {
    const chRes = await multiShopOwnerWorker.fetch(
      new Request(`${OWNER_ORIGIN}/api/owner/auth/challenge`, {
        method: 'POST',
        headers: { Origin: OWNER_ORIGIN },
      }),
      env,
    );
    assert.equal(chRes.status, 200);
    const { nonce } = await chRes.json();
    const loginCookie = extractCookie(chRes, '__Host-shererp-owner-login');
    const credential = signGoogleJwt({ sub, email, nonce });
    return multiShopOwnerWorker.fetch(
      new Request(`${OWNER_ORIGIN}/api/owner/auth/login`, {
        method: 'POST',
        headers: {
          Origin: OWNER_ORIGIN,
          'Content-Type': 'application/json',
          Cookie: loginCookie,
        },
        body: JSON.stringify({ credential }),
      }),
      env,
    );
  }

  return {
    controlSql,
    shopSql,
    controlDb,
    shopDb,
    adminToken,
    shopId,
    databaseId,
    databaseMarker,
    env,
    googleLogin,
    close() {
      shopSql.close();
      controlSql.close();
    },
  };
}

test('Phase 7: 0017_owner_recovery_subject_rotation.sql is registered in CONTROL_D1_MIGRATIONS', () => {
  assert.ok(
    CONTROL_D1_MIGRATIONS.some(
      m => m.path === 'staging-migrations/platform-onboarding/0017_owner_recovery_subject_rotation.sql' &&
        m.table === 'platform_owner_recovery_overrides',
    ),
    'CONTROL_D1_MIGRATIONS must include 0017_owner_recovery_subject_rotation.sql',
  );
});

test('Phase 7: Owner Gmail recovery fences active shop_owner_write_grant, ejects old Google sub, and rotates to replacement Gmail (including repeat recovery)', async t => {
  const fx = await createMultiShopRecoveryFixture();
  t.after(() => fx.close());

  t.mock.method(globalThis, 'fetch', async url => {
    if (String(url) === 'https://www.googleapis.com/oauth2/v3/certs') {
      return Response.json({ keys: [JWK] });
    }
    throw new Error(`Unexpected fetch: ${url}`);
  });

  // 1. Original Owner enrolls and receives an active Shop D1 write grant (generation 1)
  const loginA = await fx.googleLogin({ sub: 'google-sub-original', email: 'original.owner@gmail.com' });
  assert.equal(loginA.status, 200);
  const sessionCookieA = extractCookie(loginA, '__Host-shererp-owner-session');
  assert.ok(sessionCookieA);

  const claimBefore = fx.controlSql.prepare('SELECT generation, token_hash FROM platform_owner_grant_claim WHERE shop_id=?').get(fx.shopId);
  assert.equal(claimBefore.generation, 1);
  const grantBefore = fx.shopSql.prepare('SELECT generation, enabled, token_hash FROM shop_owner_write_grant WHERE singleton=1').get();
  assert.equal(grantBefore.generation, 1);
  assert.equal(grantBefore.enabled, 1);
  assert.equal(grantBefore.token_hash, claimBefore.token_hash);

  // 2. Fail-closed check: Recovery refuses to proceed if bound Shop D1 is unavailable to fence the active write grant
  const failClosedRec = await recoverOwnerAccountGmail(
    { CONTROL_DB: fx.controlDb },
    fx.adminToken,
    { shopId: fx.shopId, newGmail: 'replacement.owner@gmail.com', reason: 'Missing Shop D1 binding test' },
  );
  assert.equal(failClosedRec.status, 'unavailable');
  assert.equal(fx.controlSql.prepare('SELECT COUNT(*) AS n FROM platform_owner_grant_claim WHERE shop_id=?').get(fx.shopId).n, 1);
  assert.equal(fx.shopSql.prepare('SELECT enabled FROM shop_owner_write_grant WHERE singleton=1').get().enabled, 1);

  // 3. Super Admin recovers Owner Gmail with Shop D1 bound -> fences write grant, releases claim, kills session (gen 1->2), arms PENDING_REENROLL
  const recovered = await recoverOwnerAccountGmail(fx.env, fx.adminToken, {
    shopId: fx.shopId,
    newGmail: 'replacement.owner@gmail.com',
    reason: 'Original Gmail compromised',
  });
  assert.equal(recovered.status, 'recovered');
  assert.equal(recovered.writeGrantFenced, true);
  assert.equal(recovered.subjectRotationArmed, true);

  // Verify Shop D1 write grant is fenced (enabled=0), Control claim & session deleted, and platform_first_shop_owners remains immutable
  assert.equal(fx.shopSql.prepare('SELECT enabled, generation FROM shop_owner_write_grant WHERE singleton=1').get().enabled, 0);
  assert.equal(fx.controlSql.prepare('SELECT COUNT(*) AS n FROM platform_owner_grant_claim WHERE shop_id=?').get(fx.shopId).n, 0);
  assert.equal(fx.controlSql.prepare('SELECT COUNT(*) AS n FROM platform_shop_owner_sessions WHERE shop_id=?').get(fx.shopId).n, 0);
  assert.equal(
    fx.controlSql.prepare('SELECT subject FROM platform_first_shop_owners WHERE shop_id=?').get(fx.shopId).subject,
    'google-sub-original',
  );
  const overridePending = fx.controlSql.prepare('SELECT status, approved_email, subject FROM platform_owner_recovery_overrides WHERE shop_id=?').get(fx.shopId);
  assert.equal(overridePending.status, 'PENDING_REENROLL');
  assert.equal(overridePending.approved_email, 'replacement.owner@gmail.com');
  assert.equal(overridePending.subject, null);

  // 4. Old Owner session cookie AND fresh Google login with superseded sub are BOTH rejected (401)
  const oldSessionRes = await multiShopOwnerWorker.fetch(
    new Request(`${OWNER_ORIGIN}/api/owner/auth/session`, {
      method: 'GET',
      headers: { Cookie: sessionCookieA },
    }),
    fx.env,
  );
  assert.equal(oldSessionRes.status, 401);

  const oldSubLogin = await fx.googleLogin({ sub: 'google-sub-original', email: 'original.owner@gmail.com' });
  assert.equal(oldSubLogin.status, 401);

  const intruderLogin = await fx.googleLogin({ sub: 'google-sub-intruder', email: 'intruder.random@gmail.com' });
  assert.equal(intruderLogin.status, 401);

  // 5. Replacement Gmail signs in -> transitions override to ACTIVE, mints generation-3 session & Shop D1 write grant (delete bumped 1->2, insert bumps 2->3)
  const loginB = await fx.googleLogin({ sub: 'google-sub-replacement', email: 'replacement.owner@gmail.com' });
  assert.equal(loginB.status, 200);
  const sessionCookieB = extractCookie(loginB, '__Host-shererp-owner-session');
  assert.ok(sessionCookieB);
  const tokenB = sessionCookieB.split('=')[1];

  const overrideActive = fx.controlSql.prepare('SELECT status, subject FROM platform_owner_recovery_overrides WHERE shop_id=?').get(fx.shopId);
  assert.equal(overrideActive.status, 'ACTIVE');
  assert.equal(overrideActive.subject, 'google-sub-replacement');

  const grantAfterB = fx.shopSql.prepare('SELECT generation, enabled FROM shop_owner_write_grant WHERE singleton=1').get();
  assert.equal(grantAfterB.generation, 3);
  assert.equal(grantAfterB.enabled, 1);

  // validateOwnerSession reports the NEW recovered ownerSubject (not the ejected original sub)
  const scopedEnv = {
    ...fx.env,
    PLATFORM_PILOT_DB: fx.shopDb,
    PLATFORM_PILOT_SHOP_ID: fx.shopId,
    PLATFORM_PILOT_D1_ID: fx.databaseId,
    PLATFORM_PILOT_MARKER: fx.databaseMarker,
  };
  const validatedB = await validateOwnerSession(scopedEnv, tokenB, { includeOwnerSubject: true });
  assert.equal(validatedB.ownerSubject, 'google-sub-replacement');

  // Returning sign-in by Replacement Owner rotates to generation 4; original sub stays permanently ejected
  const loginB2 = await fx.googleLogin({ sub: 'google-sub-replacement', email: 'replacement.owner@gmail.com' });
  assert.equal(loginB2.status, 200);
  assert.equal(fx.shopSql.prepare('SELECT generation, enabled FROM shop_owner_write_grant WHERE singleton=1').get().generation, 4);
  assert.equal((await fx.googleLogin({ sub: 'google-sub-original', email: 'original.owner@gmail.com' })).status, 401);

  // 6. Super Admin Freeze while active grant claim exists -> fences Shop D1 grant cleanly without 0010 trigger abort
  const failClosedFreeze = await freezeOwnerShop({ CONTROL_DB: fx.controlDb }, fx.adminToken, {
    shopId: fx.shopId,
    reason: 'Missing Shop D1 binding freeze test',
  });
  assert.equal(failClosedFreeze.status, 'unavailable');

  const frozen = await freezeOwnerShop(fx.env, fx.adminToken, {
    shopId: fx.shopId,
    reason: 'Emergency shop freeze with active grant',
  });
  assert.equal(frozen.status, 'frozen');
  assert.equal(frozen.writeGrantFenced, true);
  assert.equal(fx.shopSql.prepare('SELECT enabled FROM shop_owner_write_grant WHERE singleton=1').get().enabled, 0);
  assert.equal(fx.controlSql.prepare('SELECT COUNT(*) AS n FROM platform_owner_grant_claim WHERE shop_id=?').get(fx.shopId).n, 0);
  assert.equal((await fx.googleLogin({ sub: 'google-sub-replacement', email: 'replacement.owner@gmail.com' })).status, 401);

  // Unfreeze & perform a SECOND recovery (Replacement B -> Replacement C) -> BOTH A and B are ejected
  assert.equal((await unfreezeOwnerShop(fx.controlDb, fx.adminToken, { shopId: fx.shopId })).status, 'unfrozen');
  const recovered2 = await recoverOwnerAccountGmail(fx.env, fx.adminToken, {
    shopId: fx.shopId,
    newGmail: 'third.owner@gmail.com',
    reason: 'Second account rotation',
  });
  assert.equal(recovered2.status, 'recovered');
  assert.equal((await fx.googleLogin({ sub: 'google-sub-original', email: 'original.owner@gmail.com' })).status, 401);
  assert.equal((await fx.googleLogin({ sub: 'google-sub-replacement', email: 'replacement.owner@gmail.com' })).status, 401);

  const loginC = await fx.googleLogin({ sub: 'google-sub-third', email: 'third.owner@gmail.com' });
  assert.equal(loginC.status, 200);
  assert.equal(
    fx.controlSql.prepare('SELECT subject FROM platform_owner_recovery_overrides WHERE shop_id=?').get(fx.shopId).subject,
    'google-sub-third',
  );
  const grantAfterC = fx.shopSql.prepare('SELECT generation, enabled FROM shop_owner_write_grant WHERE singleton=1').get();
  assert.equal(grantAfterC.generation, 6);
  assert.equal(grantAfterC.enabled, 1);
});
