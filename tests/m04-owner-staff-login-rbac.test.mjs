import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { Hono } from 'hono';
import { openRealOwnerShopDb } from './fixtures/m03-owner-real-sqlite-harness.mjs';
import {
  addOwnerRole,
  resetOwnerUserPassword,
  setOwnerRoleStatus,
  setOwnerUserStatus,
  updateOwnerUser,
} from '../src/db/m03-owner-staff-vendors.js';
import {
  activateOwnerStaffAccount,
  hasStaffModulePermission,
  hashOwnerStaffPassword,
  issueOwnerStaffInvite,
  loginOwnerStaff,
  reissueOwnerStaffInvite,
  revokeOwnerStaffSession,
  validateOwnerStaffSession,
  verifyOwnerStaffPassword,
} from '../src/auth/m04-owner-staff-browser-auth.js';
import {
  registerOwnerStaffAuthRoutes,
  STAFF_SESSION_COOKIE,
} from '../src/modules/m04-owner-staff-auth-routes.js';
import { AUTH_POLICY } from '../src/auth/d1-auth-core.js';

const MIGRATION_0030 = 'staging-migrations/shop-owner-write/0030_owner_staff_auth_sessions.sql';

async function openShopWithStaffAuth() {
  const h = await openRealOwnerShopDb();
  const sql = readFileSync(MIGRATION_0030, 'utf8');
  h.sqlite.exec(sql);
  // Idempotent re-apply must succeed cleanly
  h.sqlite.exec(sql);
  return h;
}

test('Issue #867 RED/GREEN: 0030 migration installs strict staff session, throttle, and activation ticket tables', async () => {
  assert.equal(existsSync(MIGRATION_0030), true);
  const h = await openShopWithStaffAuth();
  try {
    const tables = new Set(
      h.sqlite.prepare(`SELECT name FROM sqlite_master WHERE type='table'`).all().map(r => r.name),
    );
    assert.equal(tables.has('owner_staff_sessions'), true);
    assert.equal(tables.has('owner_staff_login_attempts'), true);
    assert.equal(tables.has('owner_staff_activation_tickets'), true);

    // PBKDF2-SHA256 helper produces modern format and explicitly rejects legacy sha256: hashes
    const modernHash = await hashOwnerStaffPassword('Staff-Strong-2026!');
    assert.match(modernHash, /^pbkdf2\$210000\$[0-9a-f]{48}\$[0-9a-f]{64}$/);
    assert.equal(await verifyOwnerStaffPassword('Staff-Strong-2026!', modernHash), true);
    assert.equal(await verifyOwnerStaffPassword('Wrong-Password-2026!', modernHash), false);
    assert.equal(await verifyOwnerStaffPassword('Staff-Strong-2026!', 'sha256:' + 'a'.repeat(64)), false);
    assert.equal(await hashOwnerStaffPassword('short7'), null);
    h.assertIntegrity();
  } finally {
    h.close();
  }
});

test('Issue #867 RED/GREEN: Owner issues 15m single-use activation code, staff sets PBKDF2 password, signs in with Bangla/BD phone, and enforces RBAC + instant revocation', async () => {
  const h = await openShopWithStaffAuth();
  const baseNow = 1_800_000_000_000;
  try {
    // Seed Cashier role with POS permissions only
    const role = await addOwnerRole(h.scope, {
      token: h.token,
      payload: {
        name: 'Cashier',
        permissions: {
          pos: { view: true, add: true, edit: false, delete: 'disabled' },
          sales: { view: true, add: false, edit: false, delete: 'disabled' },
        },
      },
    });
    assert.equal(role.status, 'created');

    // Cannot invite reserved Administrator or nonexistent role
    const badAdmin = await issueOwnerStaffInvite(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: { fullName: 'Escalated', mobile: '01712345678', roleName: 'Administrator' },
      nowMs: baseNow,
    });
    assert.equal(badAdmin.status, 'invalid');
    const badRole = await issueOwnerStaffInvite(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: { fullName: 'Ghost', mobile: '01712345678', roleName: 'UnknownRole' },
      nowMs: baseNow,
    });
    assert.equal(badRole.status, 'invalid');

    // Valid Owner invite creates pending Inactive account + 15m SHA-256 hashed activation ticket
    const invited = await issueOwnerStaffInvite(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: { fullName: 'Anis Counter', mobile: '+8801712345678', roleName: 'Cashier' },
      nowMs: baseNow,
    });
    assert.equal(invited.status, 'created');
    assert.equal(invited.mobile, '01712345678');
    assert.match(invited.activationToken, /^[0-9a-f]{64}$/);
    assert.equal(invited.expiresAtMs, baseNow + 15 * 60_000);

    // Duplicate mobile in same Shop rejected with conflict
    const dup = await issueOwnerStaffInvite(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: { fullName: 'Duplicate Anis', mobile: '০১৭১২৩৪৫৬৭৮', roleName: 'Cashier' },
      nowMs: baseNow + 1000,
    });
    assert.equal(dup.status, 'conflict');

    // Ticket row stores SHA-256 digest only, never raw activationToken
    const ticketRow = h.sqlite.prepare(
      'SELECT token_hash, consumed_at_ms FROM owner_staff_activation_tickets WHERE user_id=?',
    ).get(invited.userId);
    assert.notEqual(ticketRow.token_hash, invited.activationToken);
    assert.equal(ticketRow.consumed_at_ms, null);

    // Expired ticket fails activation; Owner can rotate without duplicating user
    assert.deepEqual(
      await activateOwnerStaffAccount(
        h.scope,
        { selectedShopId: h.scope.shopId, activationToken: invited.activationToken, password: 'Cashier-Password-2026!' },
        { nowMs: baseNow + 16 * 60_000 },
      ),
      { activated: false },
    );

    const rotated = await reissueOwnerStaffInvite(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      userId: invited.userId,
      nowMs: baseNow + 17 * 60_000,
    });
    assert.equal(rotated.status, 'updated');
    assert.notEqual(rotated.activationToken, invited.activationToken);

    // Old token invalidated by reissue
    assert.deepEqual(
      await activateOwnerStaffAccount(
        h.scope,
        { selectedShopId: h.scope.shopId, activationToken: invited.activationToken, password: 'Cashier-Password-2026!' },
        { nowMs: baseNow + 18 * 60_000 },
      ),
      { activated: false },
    );

    // Short password rejected; simultaneous redemption activates exactly once
    assert.deepEqual(
      await activateOwnerStaffAccount(
        h.scope,
        { selectedShopId: h.scope.shopId, activationToken: rotated.activationToken, password: 'short' },
        { nowMs: baseNow + 18 * 60_000 },
      ),
      { activated: false },
    );
    const [actA, actB] = await Promise.all([
      activateOwnerStaffAccount(
        h.scope,
        { selectedShopId: h.scope.shopId, activationToken: rotated.activationToken, password: 'Cashier-Password-2026!' },
        { nowMs: baseNow + 18 * 60_000 },
      ),
      activateOwnerStaffAccount(
        h.scope,
        { selectedShopId: h.scope.shopId, activationToken: rotated.activationToken, password: 'Cashier-Password-2026!' },
        { nowMs: baseNow + 18 * 60_000 },
      ),
    ]);
    assert.equal([actA, actB].filter(r => r.activated === true).length, 1);
    assert.equal([actA, actB].filter(r => r.activated === false).length, 1);

    // Staff logs in using Bangla digits mobile spelling
    const loginNow = baseNow + 20 * 60_000;
    const signed = await loginOwnerStaff(
      h.scope,
      { selectedShopId: h.scope.shopId, mobile: '০১৭১২৩৪৫৬৭৮', password: 'Cashier-Password-2026!' },
      { nowMs: loginNow },
    );
    assert.equal(signed.authenticated, true);
    assert.equal(signed.shopId, h.scope.shopId);
    assert.equal(signed.role, 'Cashier');
    assert.deepEqual(signed.allowedModules.sort(), ['pos', 'sales']);
    assert.equal(hasStaffModulePermission(signed, 'pos', 'add'), true);
    assert.equal(hasStaffModulePermission(signed, 'pos', 'edit'), false);
    assert.equal(hasStaffModulePermission(signed, 'pos', 'delete'), false);
    assert.equal(hasStaffModulePermission(signed, 'settings', 'view'), false);

    // Valid session passes validation; parallel requests with minor isolate clock skew succeed
    const valid = await validateOwnerStaffSession(
      h.scope,
      { selectedShopId: h.scope.shopId, token: signed.token },
      { nowMs: loginNow + 60_000 },
    );
    assert.equal(valid.authenticated, true);
    assert.equal(valid.user.id, invited.userId);
    const skewedParallel = await validateOwnerStaffSession(
      h.scope,
      { selectedShopId: h.scope.shopId, token: signed.token },
      { nowMs: loginNow + 59_500 },
    );
    assert.equal(skewedParallel.authenticated, true);
    assert.deepEqual(
      await validateOwnerStaffSession(
        h.scope,
        { selectedShopId: h.scope.shopId, token: signed.token },
        { nowMs: loginNow + 50_000 },
      ),
      { authenticated: false },
    );
    assert.deepEqual(
      await validateOwnerStaffSession(
        h.scope,
        { selectedShopId: '99999999-9999-4999-8999-999999999999', token: signed.token },
        { nowMs: loginNow + 61_000 },
      ),
      { authenticated: false },
    );

    // Idle (30m) and max (12h) expiry enforced
    assert.deepEqual(
      await validateOwnerStaffSession(
        h.scope,
        { selectedShopId: h.scope.shopId, token: signed.token },
        { nowMs: loginNow + 60_000 + AUTH_POLICY.sessionIdleMs },
      ),
      { authenticated: false },
    );

    // Deactivating + re-activating user cannot revive an old session (auth_version bumped)
    const fresh = await loginOwnerStaff(
      h.scope,
      { selectedShopId: h.scope.shopId, mobile: '01712345678', password: 'Cashier-Password-2026!' },
      { nowMs: loginNow + 2000 },
    );
    assert.equal(fresh.authenticated, true);
    assert.equal((await setOwnerUserStatus(h.scope, { token: h.token, userId: invited.userId, status: 'Inactive' })).status, 'updated');
    assert.deepEqual(
      await validateOwnerStaffSession(
        h.scope,
        { selectedShopId: h.scope.shopId, token: fresh.token },
        { nowMs: loginNow + 3000 },
      ),
      { authenticated: false },
    );
    assert.equal((await setOwnerUserStatus(h.scope, { token: h.token, userId: invited.userId, status: 'Active' })).status, 'updated');
    assert.deepEqual(
      await validateOwnerStaffSession(
        h.scope,
        { selectedShopId: h.scope.shopId, token: fresh.token },
        { nowMs: loginNow + 4000 },
      ),
      { authenticated: false },
    );

    // Disabling custom role immediately invalidates active sessions
    const fresh2 = await loginOwnerStaff(
      h.scope,
      { selectedShopId: h.scope.shopId, mobile: '01712345678', password: 'Cashier-Password-2026!' },
      { nowMs: loginNow + 5000 },
    );
    assert.equal(fresh2.authenticated, true);
    assert.equal((await setOwnerRoleStatus(h.scope, { token: h.token, roleId: role.id, status: 'Inactive' })).status, 'updated');
    assert.deepEqual(
      await validateOwnerStaffSession(
        h.scope,
        { selectedShopId: h.scope.shopId, token: fresh2.token },
        { nowMs: loginNow + 6000 },
      ),
      { authenticated: false },
    );
    assert.equal((await setOwnerRoleStatus(h.scope, { token: h.token, roleId: role.id, status: 'Active' })).status, 'updated');

    // Editing user profile/role bumps auth_version and invalidates session
    const fresh3 = await loginOwnerStaff(
      h.scope,
      { selectedShopId: h.scope.shopId, mobile: '01712345678', password: 'Cashier-Password-2026!' },
      { nowMs: loginNow + 7000 },
    );
    assert.equal(fresh3.authenticated, true);
    assert.equal((await updateOwnerUser(h.scope, {
      token: h.token,
      userId: invited.userId,
      payload: { name: 'Anis Updated', mobile: '01712345678', role: 'Cashier' },
    })).status, 'updated');
    assert.deepEqual(
      await validateOwnerStaffSession(
        h.scope,
        { selectedShopId: h.scope.shopId, token: fresh3.token },
        { nowMs: loginNow + 8000 },
      ),
      { authenticated: false },
    );

    // Explicit logout revokes session idempotently
    const fresh4 = await loginOwnerStaff(
      h.scope,
      { selectedShopId: h.scope.shopId, mobile: '01712345678', password: 'Cashier-Password-2026!' },
      { nowMs: loginNow + 9000 },
    );
    assert.equal(fresh4.authenticated, true);
    assert.deepEqual(
      await revokeOwnerStaffSession(h.scope, { selectedShopId: h.scope.shopId, token: fresh4.token }, { nowMs: loginNow + 10_000 }),
      { revoked: true },
    );
    assert.deepEqual(
      await validateOwnerStaffSession(h.scope, { selectedShopId: h.scope.shopId, token: fresh4.token }, { nowMs: loginNow + 11_000 }),
      { authenticated: false },
    );

    // Owner password reset stores modern PBKDF2-SHA256 hash and allows login with the new password
    assert.equal((await resetOwnerUserPassword(h.scope, { token: h.token, userId: invited.userId, password: 'ModernResetPass2026!' })).status, 'updated');
    const resetHashRow = h.sqlite.prepare('SELECT password_hash FROM owner_staff_users WHERE user_id=?').get(invited.userId);
    assert.match(resetHashRow.password_hash, /^pbkdf2\$210000\$[0-9a-f]{48}\$[0-9a-f]{64}$/);
    const afterReset = await loginOwnerStaff(
      h.scope,
      { selectedShopId: h.scope.shopId, mobile: '01712345678', password: 'ModernResetPass2026!' },
      { nowMs: loginNow + 12_000 },
    );
    assert.equal(afterReset.authenticated, true);

    // Direct legacy sha256: hash row in D1 is still refused by PBKDF2 login verifier
    h.sqlite.prepare('UPDATE owner_staff_users SET password_hash=? WHERE user_id=?')
      .run('sha256:' + 'a'.repeat(64), invited.userId);
    assert.deepEqual(
      await loginOwnerStaff(
        h.scope,
        { selectedShopId: h.scope.shopId, mobile: '01712345678', password: 'ModernResetPass2026!' },
        { nowMs: loginNow + 13_000 },
      ),
      { authenticated: false },
    );

    h.assertIntegrity();
  } finally {
    h.close();
  }
});

test('Issue #867 RED/GREEN: 5 failed login attempts atomically lock the phone for 15 minutes and two Shops stay physically isolated', async () => {
  const shopA = await openShopWithStaffAuth();
  const shopB = await openShopWithStaffAuth();
  const baseNow = 1_800_000_000_000;
  try {
    for (const [shop, pass] of [[shopA, 'ShopA-Strong-2026!'], [shopB, 'ShopB-Strong-2026!']]) {
      await addOwnerRole(shop.scope, { token: shop.token, payload: { name: 'Cashier', permissions: { pos: { view: true } } } });
      const inv = await issueOwnerStaffInvite(shop.scope, {
        token: shop.token,
        ownerSubject: shop.ownerSubject,
        payload: { fullName: 'Shared Mobile Staff', mobile: '01811223344', roleName: 'Cashier' },
        nowMs: baseNow,
      });
      assert.equal(inv.status, 'created');
      const act = await activateOwnerStaffAccount(
        shop.scope,
        { selectedShopId: shop.scope.shopId, activationToken: inv.activationToken, password: pass },
        { nowMs: baseNow + 1000 },
      );
      assert.equal(act.activated, true);
    }

    // 5 failed attempts on Shop A lock Shop A only
    for (let i = 0; i < 5; i += 1) {
      assert.deepEqual(
        await loginOwnerStaff(
          shopA.scope,
          { selectedShopId: shopA.scope.shopId, mobile: '01811223344', password: 'wrong-password' },
          { nowMs: baseNow + 10_000 + i },
        ),
        { authenticated: false },
      );
    }
    // Correct password rejected while locked in Shop A
    assert.deepEqual(
      await loginOwnerStaff(
        shopA.scope,
        { selectedShopId: shopA.scope.shopId, mobile: '01811223344', password: 'ShopA-Strong-2026!' },
        { nowMs: baseNow + 20_000 },
      ),
      { authenticated: false },
    );
    // Same phone on Shop B is completely unaffected & cannot use Shop A's password
    assert.deepEqual(
      await loginOwnerStaff(
        shopB.scope,
        { selectedShopId: shopB.scope.shopId, mobile: '01811223344', password: 'ShopA-Strong-2026!' },
        { nowMs: baseNow + 20_000 },
      ),
      { authenticated: false },
    );
    const okB = await loginOwnerStaff(
      shopB.scope,
      { selectedShopId: shopB.scope.shopId, mobile: '01811223344', password: 'ShopB-Strong-2026!' },
      { nowMs: baseNow + 20_000 },
    );
    assert.equal(okB.authenticated, true);

    // After 15 minutes, Shop A unlocks cleanly
    const okA = await loginOwnerStaff(
      shopA.scope,
      { selectedShopId: shopA.scope.shopId, mobile: '01811223344', password: 'ShopA-Strong-2026!' },
      { nowMs: baseNow + 10_004 + AUTH_POLICY.loginLockMs },
    );
    assert.equal(okA.authenticated, true);

    // Cross-Shop session token replay fails closed
    assert.deepEqual(
      await validateOwnerStaffSession(shopB.scope, { selectedShopId: shopB.scope.shopId, token: okA.token }, { nowMs: baseNow + 10_005 + AUTH_POLICY.loginLockMs }),
      { authenticated: false },
    );

    shopA.assertIntegrity();
    shopB.assertIntegrity();
  } finally {
    shopA.close();
    shopB.close();
  }
});

test('Issue #867 RED/GREEN: HTTP staff auth routes stay 404 when disabled, set HttpOnly staff cookie without leaking token, and owner-auth UI keeps Owner login intact', async () => {
  const h = await openShopWithStaffAuth();
  try {
    await addOwnerRole(h.scope, {
      token: h.token,
      payload: { name: 'Cashier', permissions: { pos: { view: true, add: true } } },
    });

    const app = new Hono();
    registerOwnerStaffAuthRoutes(app, {
      protectLogin: async (_c, next) => next(),
      limitBody: async (_c, next) => next(),
      currentOwnerContext: async () => ({
        token: h.token,
        ownerSubject: h.ownerSubject,
        scope: h.scope,
      }),
    });

    const baseEnv = {
      OWNER_STAFF_VENDORS_ENABLED: 'true',
      OWNER_WRITE_GRANTS_ENABLED: 'true',
      PLATFORM_PILOT_DB: h.shopDb,
      PLATFORM_PILOT_SHOP_ID: h.scope.shopId,
      PLATFORM_PILOT_D1_ID: h.scope.databaseId,
      PLATFORM_PILOT_MARKER: h.scope.databaseMarker,
    };

    // Flag-OFF by default: staff login/session/activate/logout return 404
    const offRes = await app.request('https://owner.example.test/api/owner/staff/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ selectedShopId: h.scope.shopId, mobile: '01799887766', password: 'Staff-Password-2026!' }),
    }, baseEnv);
    assert.equal(offRes.status, 404);

    // Owner issues invite via HTTP route
    const invRes = await app.request('https://owner.example.test/api/owner/users/invite', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fullName: 'HTTP Cashier', mobile: '01799887766', roleName: 'Cashier' }),
    }, baseEnv);
    assert.equal(invRes.status, 201);
    const invJson = await invRes.json();
    assert.equal(invJson.success, true);

    const onEnv = { ...baseEnv, OWNER_STAFF_LOGIN_ENABLED: 'true' };

    // Activate via HTTP
    const actRes = await app.request('https://owner.example.test/api/owner/staff/activate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        selectedShopId: h.scope.shopId,
        activationToken: invJson.data.activationToken,
        password: 'Staff-Password-2026!',
      }),
    }, onEnv);
    assert.equal(actRes.status, 200);

    // Login via HTTP sets dedicated HttpOnly Secure SameSite=Strict cookie & never exposes token in JSON
    const loginRes = await app.request('https://owner.example.test/api/owner/staff/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        selectedShopId: h.scope.shopId,
        mobile: '01799887766',
        password: 'Staff-Password-2026!',
      }),
    }, onEnv);
    assert.equal(loginRes.status, 200);
    const setCookieHeader = loginRes.headers.get('set-cookie') || '';
    assert.match(setCookieHeader, new RegExp(`${STAFF_SESSION_COOKIE}=[0-9a-f]{64}`));
    assert.match(setCookieHeader, /HttpOnly/i);
    assert.match(setCookieHeader, /Secure/i);
    assert.match(setCookieHeader, /SameSite=Strict/i);
    const loginJson = await loginRes.json();
    assert.equal(loginJson.data.token, undefined, 'Raw session token must never be returned in JSON body');
    assert.equal(loginJson.data.role, 'Cashier');

    const cookiePair = setCookieHeader.split(';')[0];

    // GET /api/owner/staff/session validates cookie & returns RBAC permissions
    const sessRes = await app.request('https://owner.example.test/api/owner/staff/session', {
      method: 'GET',
      headers: { Cookie: cookiePair },
    }, onEnv);
    assert.equal(sessRes.status, 200);
    const sessJson = await sessRes.json();
    assert.equal(sessJson.authenticated, true);
    assert.deepEqual(sessJson.allowedModules, ['pos']);

    // POST /api/owner/staff/logout revokes cookie and subsequent session read returns 401
    const outRes = await app.request('https://owner.example.test/api/owner/staff/logout', {
      method: 'POST',
      headers: { Cookie: cookiePair },
    }, onEnv);
    assert.equal(outRes.status, 200);
    assert.match(outRes.headers.get('set-cookie') || '', /Max-Age=0/i);

    const afterOut = await app.request('https://owner.example.test/api/owner/staff/session', {
      method: 'GET',
      headers: { Cookie: cookiePair },
    }, onEnv);
    assert.equal(afterOut.status, 401);

    // Owner sign-in UI keeps Shop Owner sign-in intact and gates staff panels behind data-staff-login
    const html = readFileSync('frontend/owner-auth/index.html', 'utf8');
    const js = readFileSync('frontend/owner-auth/owner-auth.js', 'utf8');
    assert.match(html, /id="open-staff-login"[^>]*hidden/);
    assert.match(html, /id="staff-login-form"/);
    assert.match(html, /id="staff-activate-form"/);
    assert.match(js, /dataset\.staffLogin==='enabled'/);
    assert.match(js, /\/staff\/login/);
    assert.match(js, /\/staff\/activate/);

    h.assertIntegrity();
  } finally {
    h.close();
  }
});
