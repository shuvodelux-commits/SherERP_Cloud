import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { createRealD1Adapter } from './fixtures/m03-owner-real-sqlite-harness.mjs';
import {
  disableOwnerQuickPin,
  listOwnerTrustedDevices,
  quickLoginOwnerWithPinAndDevice,
  readOwnerQuickPinStatus,
  registerOwnerQuickPinAndDevice,
} from '../src/auth/m04-owner-trusted-device-pin.js';
import { resolveStaffRouteRequirement } from '../src/auth/m04-staff-rbac-policy.js';
import {
  registerOwnerQuickPinRoutes,
  TRUSTED_DEVICE_COOKIE,
} from '../src/modules/m04-owner-quick-pin-routes.js';

function openControlDbWithShop() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec('PRAGMA foreign_keys = ON;');
  for (const file of [
    'staging-migrations/platform-auth/0001_platform_bootstrap.sql',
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

  const now = Date.now();
  const shopId = crypto.randomUUID();
  const inviteHash = '9'.repeat(64);
  sqlite.prepare('INSERT INTO platform_shop_reservations VALUES (?,?,?,?,?)')
    .run(shopId, crypto.randomUUID(), 'Shermohammad Sanitary', 'super-admin', now - 5000);
  sqlite.prepare('INSERT INTO platform_shop_bindings VALUES (?,?,?,?,?)')
    .run(shopId, crypto.randomUUID(), crypto.randomUUID(), 'super-admin', now - 4500);
  sqlite.prepare('INSERT INTO platform_owner_gmail_approvals VALUES (?,?,?,?)')
    .run(shopId, 'shop.owner@gmail.com', 'super-admin', now - 4000);
  sqlite.prepare('INSERT INTO platform_owner_invitations VALUES (?,?,?,?,?,?,?)')
    .run(inviteHash, shopId, 'https://accounts.google.com', 'google-sub-owner-1', 'super-admin', now - 3500, now + 60_000);
  sqlite.prepare('INSERT INTO platform_first_shop_owners VALUES (?,?,?,?,?)')
    .run(shopId, inviteHash, 'https://accounts.google.com', 'google-sub-owner-1', now - 3000);
  sqlite.prepare(`
    INSERT INTO platform_owner_identities(identity_id, shop_id, identity_type, identity_key, mobile_key, status, security_epoch, created_at_ms)
    VALUES (?, ?, 'google_gmail', 'shop.owner@gmail.com', '01712345678', 'Active', 1, ?)
  `).run(crypto.randomUUID(), shopId, now - 2500);

  return { sqlite, controlDb: createRealD1Adapter(sqlite), shopId, now, close: () => sqlite.close() };
}

test('readOwnerQuickPinStatus and disableOwnerQuickPin validate inputs, expose non-secret status, and atomically revoke all devices', async () => {
  const { controlDb, shopId, now, close } = openControlDbWithShop();
  const baseNow = now + 10_000;
  try {
    // Fail-closed invalid inputs
    const invalidStatus = await readOwnerQuickPinStatus(controlDb, { shopId: 'not-a-uuid' });
    assert.deepEqual(invalidStatus, {
      status: 'invalid',
      configured: false,
      mobileKey: null,
      updatedAtMs: null,
      lockedUntilMs: 0,
    });
    assert.equal((await readOwnerQuickPinStatus(null, { shopId })).status, 'invalid');
    assert.equal((await disableOwnerQuickPin(controlDb, { shopId: 'not-a-uuid', nowMs: baseNow })).status, 'invalid');
    assert.equal((await disableOwnerQuickPin(null, { shopId, nowMs: baseNow })).status, 'invalid');
    assert.equal((await disableOwnerQuickPin(controlDb, { shopId, nowMs: 0 })).status, 'invalid');

    // Unconfigured shop returns ok with configured=false
    const unconfigured = await readOwnerQuickPinStatus(controlDb, { shopId });
    assert.deepEqual(unconfigured, {
      status: 'ok',
      configured: false,
      mobileKey: null,
      updatedAtMs: null,
      lockedUntilMs: 0,
    });

    // Register two trusted devices under the same shop
    const reg1 = await registerOwnerQuickPinAndDevice(controlDb, {
      shopId,
      ownerSubject: 'google-sub-owner-1',
      mobile: '01712345678',
      pin: '492817',
      deviceLabel: 'Counter PC',
      nowMs: baseNow,
    });
    const reg2 = await registerOwnerQuickPinAndDevice(controlDb, {
      shopId,
      ownerSubject: 'google-sub-owner-1',
      mobile: '01712345678',
      pin: '492817',
      deviceLabel: 'Owner Phone',
      nowMs: baseNow + 1000,
    });
    assert.equal(reg1.status, 'registered');
    assert.equal(reg2.status, 'registered');

    // Active status exposes non-secret metadata only (never pin_hash)
    const activeStatus = await readOwnerQuickPinStatus(controlDb, { shopId });
    assert.deepEqual(activeStatus, {
      status: 'ok',
      configured: true,
      mobileKey: '01712345678',
      updatedAtMs: baseNow + 1000,
      lockedUntilMs: 0,
    });
    assert.equal('pin_hash' in activeStatus, false);
    assert.equal('pinHash' in activeStatus, false);

    // Disable Quick-PIN atomically disables PIN and revokes all active devices
    const disabled = await disableOwnerQuickPin(controlDb, { shopId, nowMs: baseNow + 5000 });
    assert.deepEqual(disabled, { status: 'disabled', shopId });

    const afterStatus = await readOwnerQuickPinStatus(controlDb, { shopId });
    assert.deepEqual(afterStatus, {
      status: 'ok',
      configured: false,
      mobileKey: null,
      updatedAtMs: null,
      lockedUntilMs: 0,
    });

    const listed = await listOwnerTrustedDevices(controlDb, { shopId });
    assert.equal(listed.devices.length, 2);
    assert.equal(listed.devices.every(d => d.status === 'Revoked' && d.revokedAtMs === baseNow + 5000), true);

    // Both previously trusted devices are immediately denied on quick-login
    for (const token of [reg1.deviceToken, reg2.deviceToken]) {
      const attempt = await quickLoginOwnerWithPinAndDevice(controlDb, {
        mobile: '01712345678',
        pin: '492817',
        deviceToken: token,
        nowMs: baseNow + 6000,
      });
      assert.equal(attempt.authenticated, false);
    }
  } finally {
    close();
  }
});

test('GET /api/owner/trusted-devices returns quickPin/hasTrustedDevice metadata and POST /api/owner/trusted-device/disable revokes devices and clears cookie', async () => {
  const { controlDb, shopId, close } = openControlDbWithShop();
  try {
    let activeOwner = { scope: { shopId }, ownerSubject: 'google-sub-owner-1' };
    const app = new Hono();
    registerOwnerQuickPinRoutes(app, {
      protectLogin: async (_c, next) => next(),
      limitBody: async (_c, next) => next(),
      currentOwnerContext: async () => activeOwner,
    });

    // Staff RBAC classifies both routes as owner-only
    assert.deepEqual(resolveStaffRouteRequirement('GET', '/api/owner/trusted-devices'), {
      ownerOnly: true,
      module: null,
      action: null,
    });
    assert.deepEqual(resolveStaffRouteRequirement('POST', '/api/owner/trusted-device/disable'), {
      ownerOnly: true,
      module: null,
      action: null,
    });

    // Flag-OFF stays 404
    const offDisable = await app.request('https://owner.example.test/api/owner/trusted-device/disable', {
      method: 'POST',
    }, { CONTROL_DB: controlDb });
    assert.equal(offDisable.status, 404);

    const env = { CONTROL_DB: controlDb, OWNER_QUICK_PIN_ENABLED: 'true' };

    // Missing owner session returns 401 on both endpoints
    activeOwner = null;
    assert.equal(
      (await app.request('https://owner.example.test/api/owner/trusted-devices', { method: 'GET' }, env)).status,
      401,
    );
    assert.equal(
      (await app.request('https://owner.example.test/api/owner/trusted-device/disable', { method: 'POST' }, env)).status,
      401,
    );

    activeOwner = { scope: { shopId }, ownerSubject: 'google-sub-owner-1' };

    // Before setup: unconfigured metadata and hasTrustedDevice=false
    const beforeRes = await app.request('https://owner.example.test/api/owner/trusted-devices', {
      method: 'GET',
    }, env);
    assert.equal(beforeRes.status, 200);
    assert.equal(beforeRes.headers.get('cache-control'), 'no-store');
    const beforeJson = await beforeRes.json();
    assert.deepEqual(beforeJson, {
      success: true,
      devices: [],
      hasTrustedDevice: false,
      quickPin: {
        configured: false,
        mobileKey: null,
        updatedAtMs: null,
        lockedUntilMs: 0,
      },
    });

    // Setup Quick-PIN & Trusted Device
    const setupRes = await app.request('https://owner.example.test/api/owner/trusted-device/setup', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mobile: '01712345678', pin: '492817', deviceLabel: 'Shop Laptop' }),
    }, env);
    assert.equal(setupRes.status, 201);
    const deviceCookie = (setupRes.headers.get('set-cookie') || '').split(';')[0];

    // GET /api/owner/trusted-devices reflects active quickPin metadata & cookie presence
    const activeRes = await app.request('https://owner.example.test/api/owner/trusted-devices', {
      method: 'GET',
      headers: { Cookie: deviceCookie },
    }, env);
    assert.equal(activeRes.status, 200);
    const activeJson = await activeRes.json();
    assert.equal(activeJson.success, true);
    assert.equal(activeJson.devices.length, 1);
    assert.equal(activeJson.hasTrustedDevice, true);
    assert.equal(activeJson.quickPin.configured, true);
    assert.equal(activeJson.quickPin.mobileKey, '01712345678');
    assert.equal(typeof activeJson.quickPin.updatedAtMs, 'number');
    assert.equal(activeJson.quickPin.lockedUntilMs, 0);
    assert.equal(activeJson.quickPin.pin_hash, undefined);

    // POST /api/owner/trusted-device/disable disables Quick-PIN, revokes devices, and clears cookie
    const disableRes = await app.request('https://owner.example.test/api/owner/trusted-device/disable', {
      method: 'POST',
      headers: { Cookie: deviceCookie },
    }, env);
    assert.equal(disableRes.status, 200);
    const disableJson = await disableRes.json();
    assert.deepEqual(disableJson, { success: true, disabled: true });
    const clearedCookie = disableRes.headers.get('set-cookie') || '';
    assert.match(clearedCookie, new RegExp(`${TRUSTED_DEVICE_COOKIE}=;`));
    assert.match(clearedCookie, /Max-Age=0/i);
    assert.match(clearedCookie, /HttpOnly/i);
    assert.match(clearedCookie, /Secure/i);
    assert.match(clearedCookie, /SameSite=Strict/i);

    // Subsequent GET shows quickPin.configured=false and Revoked device
    const afterRes = await app.request('https://owner.example.test/api/owner/trusted-devices', {
      method: 'GET',
    }, env);
    const afterJson = await afterRes.json();
    assert.equal(afterJson.quickPin.configured, false);
    assert.equal(afterJson.quickPin.mobileKey, null);
    assert.equal(afterJson.hasTrustedDevice, false);
    assert.equal(afterJson.devices[0].status, 'Revoked');

    // Old device cookie cannot quick-login anymore
    const postDisableLogin = await app.request('https://owner.example.test/api/owner/quick-login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: deviceCookie },
      body: JSON.stringify({ mobile: '01712345678', pin: '492817' }),
    }, env);
    assert.equal(postDisableLogin.status, 401);

    // Missing CONTROL_DB fails closed with 503 on disable
    const brokenRes = await app.request('https://owner.example.test/api/owner/trusted-device/disable', {
      method: 'POST',
    }, { OWNER_QUICK_PIN_ENABLED: 'true' });
    assert.equal(brokenRes.status, 503);
  } finally {
    close();
  }
});
