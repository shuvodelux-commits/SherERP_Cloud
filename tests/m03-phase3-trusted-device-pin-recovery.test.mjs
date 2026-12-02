import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { createRealD1Adapter } from './fixtures/m03-owner-real-sqlite-harness.mjs';
import { hashOpaqueSessionToken } from '../src/auth/session-token.js';
import {
  hashOwnerQuickPin,
  isAcceptableQuickPin,
  listOwnerTrustedDevices,
  QUICK_PIN_LOCK_MS,
  QUICK_PIN_PBKDF2_ITERATIONS,
  quickLoginOwnerWithPinAndDevice,
  registerOwnerQuickPinAndDevice,
  revokeOwnerTrustedDevice,
  verifyOwnerQuickPin,
} from '../src/auth/m04-owner-trusted-device-pin.js';
import {
  freezeOwnerShop,
  listOwnerRecoveryEvents,
  recoverOwnerAccountGmail,
  unfreezeOwnerShop,
} from '../src/auth/platform-owner-recovery.js';
import {
  OWNER_SESSION_COOKIE,
  registerOwnerQuickPinRoutes,
  TRUSTED_DEVICE_COOKIE,
} from '../src/modules/m04-owner-quick-pin-routes.js';
import {
  PLATFORM_SESSION_COOKIE,
  registerPlatformSignupAdminRoutes,
} from '../src/modules/m03-platform-signup-admin-routes.js';

async function openFullControlDbWithShop() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec('PRAGMA foreign_keys = ON;');
  for (const file of [
    'staging-migrations/platform-auth/0001_platform_bootstrap.sql',
    'staging-migrations/platform-auth/0002_platform_sessions.sql',
    'staging-migrations/platform-onboarding/0001_shop_reservations.sql',
    'staging-migrations/platform-onboarding/0002_shop_bindings.sql',
    'staging-migrations/platform-onboarding/0003_owner_invitations.sql',
    'staging-migrations/platform-onboarding/0004_first_shop_owner.sql',
    'staging-migrations/platform-onboarding/0005_owner_sessions.sql',
    'staging-migrations/platform-onboarding/0007_owner_gmail_approvals.sql',
    'staging-migrations/platform-onboarding/0011_control_center_provisioning.sql',
    'staging-migrations/platform-onboarding/0013_platform_signup_requests.sql',
    'staging-migrations/platform-onboarding/0014_owner_trusted_device_pin_and_recovery.sql',
  ]) {
    sqlite.exec(readFileSync(file, 'utf8'));
  }
  // Idempotent re-apply of 0014 must succeed cleanly
  sqlite.exec(readFileSync('staging-migrations/platform-onboarding/0014_owner_trusted_device_pin_and_recovery.sql', 'utf8'));

  const now = Date.now();
  const adminToken = 'c'.repeat(64);
  const setupHash = '5'.repeat(64);
  const bindingHash = '6'.repeat(64);
  sqlite.prepare('INSERT INTO platform_setup_tickets VALUES (?,?,?,?,?,?,NULL)')
    .run(setupHash, 'n'.repeat(43), 'https://accounts.google.com', 'super-admin-p3', now - 10_000, now + 60_000);
  sqlite.prepare('INSERT INTO platform_first_superadmin VALUES (1,?,?,?,?)')
    .run('https://accounts.google.com', 'super-admin-p3', setupHash, now - 5000);
  sqlite.prepare('INSERT INTO platform_admin_auth VALUES (1,1,1)').run();
  sqlite.prepare('INSERT INTO platform_login_challenges VALUES (?,?,?)')
    .run(bindingHash, 'c'.repeat(43), now + 60_000);
  sqlite.prepare('INSERT INTO platform_login_attempts VALUES (?,?)').run(bindingHash, now - 500);
  sqlite.prepare(`
    INSERT INTO platform_admin_sessions(token_hash, binding_hash, singleton, factor_version, otp_step, issued_at_ms, expires_at_ms)
    VALUES (?, ?, 1, 1, 1, ?, ?)
  `).run(await hashOpaqueSessionToken(adminToken), bindingHash, now - 200, now + 3_600_000);

  const shopId = crypto.randomUUID();
  const dbId = crypto.randomUUID();
  const marker = crypto.randomUUID();
  const inviteHash = '7'.repeat(64);
  sqlite.prepare('INSERT INTO platform_shop_reservations VALUES (?,?,?,?,?)')
    .run(shopId, crypto.randomUUID(), 'Jamuna Hardware', 'super-admin-p3', now - 5000);
  sqlite.prepare('INSERT INTO platform_shop_bindings VALUES (?,?,?,?,?)')
    .run(shopId, dbId, marker, 'super-admin-p3', now - 4500);
  sqlite.prepare('INSERT INTO platform_owner_gmail_approvals VALUES (?,?,?,?)')
    .run(shopId, 'old.owner@gmail.com', 'super-admin-p3', now - 4000);
  sqlite.prepare('INSERT INTO platform_owner_invitations VALUES (?,?,?,?,?,?,?)')
    .run(inviteHash, shopId, 'https://accounts.google.com', 'google-sub-owner-1', 'super-admin-p3', now - 3500, now + 60_000);
  // 0005 trigger platform_shop_owner_access_on_acceptance automatically inserts platform_shop_owner_access(shop_id, 1)
  sqlite.prepare('INSERT INTO platform_first_shop_owners VALUES (?,?,?,?,?)')
    .run(shopId, inviteHash, 'https://accounts.google.com', 'google-sub-owner-1', now - 3000);
  sqlite.prepare('INSERT INTO platform_shop_owner_sessions(shop_id, token_hash, issued_at_ms) VALUES (?, ?, ?)')
    .run(shopId, '8'.repeat(64), now - 2000);
  sqlite.prepare(`
    INSERT INTO platform_owner_identities(identity_id, shop_id, identity_type, identity_key, mobile_key, status, security_epoch, created_at_ms)
    VALUES (?, ?, 'google_gmail', 'old.owner@gmail.com', '01712345678', 'Active', 1, ?)
  `).run(crypto.randomUUID(), shopId, now - 2500);

  return { sqlite, controlDb: createRealD1Adapter(sqlite), adminToken, shopId, now, close: () => sqlite.close() };
}

test('Phase 3: 100k WebCrypto PBKDF2 Quick-PIN rejects weak PINs, binds to Trusted Device, and enforces 5-attempt 15m lockout', async () => {
  assert.equal(QUICK_PIN_PBKDF2_ITERATIONS, 100_000);
  for (const weak of ['000000', '111111', '123456', '654321', '12345', 'abcdef']) {
    assert.equal(isAcceptableQuickPin(weak), false);
    assert.equal(await hashOwnerQuickPin(weak), null);
  }
  const hashed = await hashOwnerQuickPin('492817');
  assert.match(hashed, /^pbkdf2\$100000\$[0-9a-f]{48}\$[0-9a-f]{64}$/);
  assert.equal(await verifyOwnerQuickPin('492817', hashed), true);
  assert.equal(await verifyOwnerQuickPin('492818', hashed), false);

  const { controlDb, shopId, now, close } = await openFullControlDbWithShop();
  const baseNow = now + 10_000;
  try {
    const reg = await registerOwnerQuickPinAndDevice(controlDb, {
      shopId,
      ownerSubject: 'google-sub-owner-1',
      mobile: '০১৭১২৩৪৫৬৭৮',
      pin: '492817',
      deviceLabel: 'Redmi Counter Phone',
      nowMs: baseNow,
    });
    assert.equal(reg.status, 'registered');
    assert.equal(reg.mobileKey, '01712345678');

    // Quick login succeeds with Trusted Device + Bangla/BD mobile + correct 6-digit PIN
    const ok = await quickLoginOwnerWithPinAndDevice(controlDb, {
      mobile: '+8801712345678',
      pin: '492817',
      deviceToken: reg.deviceToken,
      nowMs: baseNow + 1000,
    });
    assert.equal(ok.authenticated, true);
    assert.equal(ok.shopId, shopId);
    assert.match(ok.sessionToken, /^[0-9a-f]{64}$/);

    // Stolen PIN on an unregistered device fails closed
    const badDevice = await quickLoginOwnerWithPinAndDevice(controlDb, {
      mobile: '01712345678',
      pin: '492817',
      deviceToken: 'f'.repeat(64),
      nowMs: baseNow + 2000,
    });
    assert.equal(badDevice.authenticated, false);

    // 5 failed PIN attempts lock for 15 minutes
    for (let i = 0; i < 4; i += 1) {
      const fail = await quickLoginOwnerWithPinAndDevice(controlDb, {
        mobile: '01712345678',
        pin: '908172',
        deviceToken: reg.deviceToken,
        nowMs: baseNow + 3000 + i,
      });
      assert.equal(fail.authenticated, false);
      assert.equal(fail.locked, undefined);
    }
    const fifth = await quickLoginOwnerWithPinAndDevice(controlDb, {
      mobile: '01712345678',
      pin: '908172',
      deviceToken: reg.deviceToken,
      nowMs: baseNow + 3010,
    });
    assert.equal(fifth.authenticated, false);
    assert.equal(fifth.locked, true);

    // Even correct PIN is rejected while locked
    const duringLock = await quickLoginOwnerWithPinAndDevice(controlDb, {
      mobile: '01712345678',
      pin: '492817',
      deviceToken: reg.deviceToken,
      nowMs: baseNow + 10_000,
    });
    assert.equal(duringLock.authenticated, false);
    assert.equal(duringLock.locked, true);

    // After 15 minutes, correct PIN succeeds again
    const afterLock = await quickLoginOwnerWithPinAndDevice(controlDb, {
      mobile: '01712345678',
      pin: '492817',
      deviceToken: reg.deviceToken,
      nowMs: baseNow + 3010 + QUICK_PIN_LOCK_MS,
    });
    assert.equal(afterLock.authenticated, true);

    // Owner revokes trusted device -> device immediately denied
    const listed = await listOwnerTrustedDevices(controlDb, { shopId });
    assert.equal(listed.devices.length, 1);
    const rev = await revokeOwnerTrustedDevice(controlDb, {
      shopId,
      deviceId: reg.deviceId,
      nowMs: baseNow + 3011 + QUICK_PIN_LOCK_MS,
    });
    assert.equal(rev.status, 'revoked');
    const afterRev = await quickLoginOwnerWithPinAndDevice(controlDb, {
      mobile: '01712345678',
      pin: '492817',
      deviceToken: reg.deviceToken,
      nowMs: baseNow + 3012 + QUICK_PIN_LOCK_MS,
    });
    assert.equal(afterRev.authenticated, false);
  } finally {
    close();
  }
});

test('Phase 3: Super Admin Freeze/Unfreeze and Owner Gmail Recovery kill all sessions/PINs/devices, bump security_epoch, log immutable audit, and send email', async () => {
  const { sqlite, controlDb, adminToken, shopId, now, close } = await openFullControlDbWithShop();
  const baseNow = now + 10_000;
  try {
    const reg = await registerOwnerQuickPinAndDevice(controlDb, {
      shopId,
      ownerSubject: 'google-sub-owner-1',
      mobile: '01712345678',
      pin: '492817',
      deviceLabel: 'Shop Counter PC',
      nowMs: baseNow,
    });
    assert.equal(reg.status, 'registered');

    // Unauthenticated freeze denied
    assert.equal((await freezeOwnerShop(controlDb, '0'.repeat(64), { shopId })).status, 'denied');

    // Freeze immediately kills Owner Google session, trusted device, and quick PIN
    const frozen = await freezeOwnerShop(controlDb, adminToken, {
      shopId,
      reason: 'Lost phone reported',
      nowMs: baseNow + 5000,
    });
    assert.equal(frozen.status, 'frozen');
    assert.equal(frozen.securityEpoch, 2);
    assert.equal(sqlite.prepare('SELECT enabled FROM platform_shop_owner_access WHERE shop_id=?').get(shopId).enabled, 0);
    assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM platform_shop_owner_sessions WHERE shop_id=?').get(shopId).n, 0);

    const tryFrozen = await quickLoginOwnerWithPinAndDevice(controlDb, {
      mobile: '01712345678',
      pin: '492817',
      deviceToken: reg.deviceToken,
      nowMs: baseNow + 6000,
    });
    assert.equal(tryFrozen.authenticated, false);

    // Unfreeze restores shop access WITHOUT reviving previously revoked device
    const unfrozen = await unfreezeOwnerShop(controlDb, adminToken, { shopId, nowMs: baseNow + 7000 });
    assert.equal(unfrozen.status, 'unfrozen');
    assert.equal(sqlite.prepare('SELECT enabled FROM platform_shop_owner_access WHERE shop_id=?').get(shopId).enabled, 1);
    const stillRevoked = await quickLoginOwnerWithPinAndDevice(controlDb, {
      mobile: '01712345678',
      pin: '492817',
      deviceToken: reg.deviceToken,
      nowMs: baseNow + 8000,
    });
    assert.equal(stillRevoked.authenticated, false);

    // Recover Owner to a new Gmail -> bumps security_epoch, updates approved Gmail, sends Brevo email
    const sent = [];
    const recovered = await recoverOwnerAccountGmail(
      {
        CONTROL_DB: controlDb,
        EMAIL_PROVIDER: 'brevo',
        BREVO_API_KEY: 'xkeysib-test',
        EMAIL_FROM: 'noreply@hisabiq.test',
        OWNER_AUTH_ORIGIN: 'https://app.hisabiq.com',
      },
      adminToken,
      {
        shopId,
        newGmail: 'Recovered.Owner@Gmail.com',
        reason: 'Owner lost original Google account',
        nowMs: baseNow + 9000,
        fetchImpl: async (url, init) => {
          sent.push({ url, body: JSON.parse(init.body) });
          return new Response(JSON.stringify({ messageId: 'rec-1' }), { status: 201 });
        },
      },
    );
    assert.equal(recovered.status, 'recovered');
    assert.equal(recovered.newGmail, 'recovered.owner@gmail.com');
    assert.equal(recovered.securityEpoch, 3);
    assert.equal(recovered.email.sent, true);
    assert.equal(sent[0].body.to[0].email, 'recovered.owner@gmail.com');
    assert.equal(
      sqlite.prepare('SELECT email FROM platform_owner_gmail_approvals WHERE shop_id=?').get(shopId).email,
      'recovered.owner@gmail.com',
    );

    // Recovery audit trail is complete and strictly immutable
    const events = await listOwnerRecoveryEvents(controlDb, adminToken, { shopId });
    assert.equal(events.status, 'ok');
    assert.equal(events.events.length, 3);
    assert.throws(() => sqlite.prepare('DELETE FROM platform_owner_recovery_events').run(), /immutable/);
    assert.throws(() => sqlite.prepare("UPDATE platform_owner_recovery_events SET reason='tampered'").run(), /immutable/);
  } finally {
    close();
  }
});

test('Phase 3: HTTP Quick-PIN & Admin Recovery routes stay 404 when disabled and set HttpOnly cookies without leaking tokens', async () => {
  const { controlDb, adminToken, shopId, close } = await openFullControlDbWithShop();
  try {
    const ownerApp = new Hono();
    registerOwnerQuickPinRoutes(ownerApp, {
      protectLogin: async (_c, next) => next(),
      limitBody: async (_c, next) => next(),
      currentOwnerContext: async () => ({
        scope: { shopId },
        ownerSubject: 'google-sub-owner-1',
      }),
    });

    // Flag-OFF returns 404
    const offRes = await ownerApp.request('https://owner.example.test/api/owner/trusted-device/setup', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mobile: '01712345678', pin: '492817' }),
    }, { CONTROL_DB: controlDb });
    assert.equal(offRes.status, 404);

    const onOwnerEnv = { CONTROL_DB: controlDb, OWNER_QUICK_PIN_ENABLED: 'true' };

    // Setup sets HttpOnly Secure SameSite=Strict __Host-shererp-trusted-device cookie & never leaks deviceToken
    const setupRes = await ownerApp.request('https://owner.example.test/api/owner/trusted-device/setup', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mobile: '01712345678', pin: '492817', deviceLabel: 'Desk Chrome' }),
    }, onOwnerEnv);
    assert.equal(setupRes.status, 201);
    const setCookie = setupRes.headers.get('set-cookie') || '';
    assert.match(setCookie, new RegExp(`${TRUSTED_DEVICE_COOKIE}=[0-9a-f]{64}`));
    assert.match(setCookie, /HttpOnly/i);
    assert.match(setCookie, /Secure/i);
    assert.match(setCookie, /SameSite=Strict/i);
    const setupJson = await setupRes.json();
    assert.equal(setupJson.data.deviceToken, undefined);

    const deviceCookie = setCookie.split(';')[0];

    // Quick login sets __Host-shererp-owner-session cookie & never leaks sessionToken
    const quickRes = await ownerApp.request('https://owner.example.test/api/owner/quick-login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: deviceCookie },
      body: JSON.stringify({ mobile: '01712345678', pin: '492817' }),
    }, onOwnerEnv);
    assert.equal(quickRes.status, 200);
    const ownerCookie = quickRes.headers.get('set-cookie') || '';
    assert.match(ownerCookie, new RegExp(`${OWNER_SESSION_COOKIE}=[0-9a-f]{64}`));
    const quickJson = await quickRes.json();
    assert.equal(quickJson.data.sessionToken, undefined);

    // Admin Recovery HTTP routes stay 404 when off, enforce TOTP cookie when on
    const adminApp = new Hono();
    registerPlatformSignupAdminRoutes(adminApp);
    assert.equal((await adminApp.request('https://admin.example.test/api/platform/shops/freeze', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ shopId }),
    }, { CONTROL_DB: controlDb })).status, 404);

    const onAdminEnv = { CONTROL_DB: controlDb, PLATFORM_OWNER_RECOVERY_ENABLED: 'true' };
    const adminCookie = `${PLATFORM_SESSION_COOKIE}=${adminToken}`;
    const freezeRes = await adminApp.request('https://admin.example.test/api/platform/shops/freeze', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({ shopId, reason: 'Emergency lock' }),
    }, onAdminEnv);
    assert.equal(freezeRes.status, 200);

    // After Admin freeze, quick login with existing device cookie immediately fails with 401
    const afterFreezeQuick = await ownerApp.request('https://owner.example.test/api/owner/quick-login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: deviceCookie },
      body: JSON.stringify({ mobile: '01712345678', pin: '492817' }),
    }, onOwnerEnv);
    assert.equal(afterFreezeQuick.status, 401);
  } finally {
    close();
  }
});
