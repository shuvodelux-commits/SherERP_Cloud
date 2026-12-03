import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { createRealD1Adapter } from './fixtures/m03-owner-real-sqlite-harness.mjs';
import multiShopOwnerWorker from '../src/m03-owner-multi-shop-worker.js';
import ownerRedemptionWorker from '../src/m03-owner-redemption-worker.js';
import controlCenterWorker from '../src/m03-platform-control-center-worker.js';
import platformAuthWorker from '../src/m03-private-platform-auth-worker.js';
import {
  quickLoginOwnerWithPinAndDevice,
  registerOwnerQuickPinAndDevice,
} from '../src/auth/m04-owner-trusted-device-pin.js';
import {
  buildPortableOwnerConfig,
  PORTABLE_CONFIG_VERSION,
} from '../scripts/portable-account-config.mjs';

const OWNER_ORIGIN = 'https://owner.example.test';
const ADMIN_ORIGIN = 'https://admin.example.test';
const GOOGLE_ISSUER = 'https://' + ['accounts', 'google', 'com'].join('.');
const CLIENT_ID = ['fixture-sec-993', 'apps', 'googleusercontent', 'com'].join('.');

function openControlDb({ seedAccess = true } = {}) {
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
    'staging-migrations/platform-onboarding/0006_owner_login_challenges.sql',
    'staging-migrations/platform-onboarding/0007_owner_gmail_approvals.sql',
    'staging-migrations/platform-onboarding/0008_owner_gmail_challenges.sql',
    'staging-migrations/platform-onboarding/0011_control_center_provisioning.sql',
    'staging-migrations/platform-onboarding/0013_platform_signup_requests.sql',
    'staging-migrations/platform-onboarding/0014_owner_trusted_device_pin_and_recovery.sql',
  ]) {
    sqlite.exec(readFileSync(file, 'utf8'));
  }

  const now = Date.now();
  const shopId = crypto.randomUUID();
  const dbId = crypto.randomUUID();
  const marker = crypto.randomUUID();
  const inviteHash = 'a'.repeat(64);

  sqlite.prepare('INSERT INTO platform_shop_reservations VALUES (?,?,?,?,?)')
    .run(shopId, crypto.randomUUID(), 'Sec Shop', 'super-admin-1', now - 5000);
  sqlite.prepare('INSERT INTO platform_shop_bindings VALUES (?,?,?,?,?)')
    .run(shopId, dbId, marker, 'super-admin-1', now - 4500);
  sqlite.prepare('INSERT INTO platform_owner_invitations VALUES (?,?,?,?,?,?,?)')
    .run(inviteHash, shopId, GOOGLE_ISSUER, 'google-sub-sec-1', 'super-admin-1', now - 4000, now + 60_000);
  if (seedAccess) {
    sqlite.prepare('INSERT INTO platform_first_shop_owners VALUES (?,?,?,?,?)')
      .run(shopId, inviteHash, GOOGLE_ISSUER, 'google-sub-sec-1', now - 3500);
  }
  sqlite.prepare(`
    INSERT INTO platform_owner_identities(identity_id, shop_id, identity_type, identity_key, mobile_key, status, security_epoch, created_at_ms)
    VALUES (?, ?, 'google_gmail', 'sec.owner@gmail.com', '01712345678', 'Active', 1, ?)
  `).run(crypto.randomUUID(), shopId, now - 3000);

  return { sqlite, controlDb: createRealD1Adapter(sqlite), shopId, dbId, marker, now, close: () => sqlite.close() };
}

test('Security #1 & #7: Owner & Admin Workers scope rate-limit keys by CF-Connecting-IP (ignoring X-Forwarded-For) and emit HSTS', async () => {
  const { controlDb, close } = openControlDb();
  try {
    const ownerKeys = [];
    const ownerEnv = {
      CONTROL_DB: controlDb,
      OWNER_LOGIN_ENABLED: 'true',
      OWNER_AUTH_ORIGIN: OWNER_ORIGIN,
      PLATFORM_AUTH_ORIGIN: ADMIN_ORIGIN,
      PLATFORM_OWNER_CLIENT_ID: CLIENT_ID,
      OWNER_INGRESS: {
        async limit({ key }) {
          ownerKeys.push(key);
          return { success: true };
        },
      },
    };

    for (const ip of ['203.0.113.10', '198.51.100.22']) {
      const res = await multiShopOwnerWorker.fetch(
        new Request(`${OWNER_ORIGIN}/api/owner/auth/challenge`, {
          method: 'POST',
          headers: {
            Origin: OWNER_ORIGIN,
            'CF-Connecting-IP': ip,
            'X-Forwarded-For': 'spoofed-xff-1.2.3.4',
          },
        }),
        ownerEnv,
      );
      assert.equal(res.status, 200);
      assert.equal(res.headers.get('Strict-Transport-Security'), 'max-age=31536000; includeSubDomains');
    }
    assert.equal(ownerKeys.length, 2);
    assert.notEqual(ownerKeys[0], ownerKeys[1]);
    assert.ok(ownerKeys.every(k => !k.includes('spoofed-xff')));
    assert.equal(ownerKeys[0], 'ip:203.0.113.10:/api/owner/auth/challenge');
    assert.equal(ownerKeys[1], 'ip:198.51.100.22:/api/owner/auth/challenge');

    // Direct ownerRedemptionWorker route also emits HSTS and isolates per-IP buckets
    const redKeys = [];
    for (const ip of ['203.0.113.50', '198.51.100.60']) {
      const res = await ownerRedemptionWorker.fetch(
        new Request(`${OWNER_ORIGIN}/api/owner/auth/session`, {
          method: 'GET',
          headers: { 'CF-Connecting-IP': ip, 'X-Forwarded-For': 'evil-xff' },
        }),
        {
          ...ownerEnv,
          OWNER_INGRESS: {
            async limit({ key }) {
              redKeys.push(key);
              return { success: true };
            },
          },
        },
      );
      assert.equal(res.status, 401);
      assert.equal(res.headers.get('Strict-Transport-Security'), 'max-age=31536000; includeSubDomains');
    }
    assert.equal(redKeys[0], 'ip:203.0.113.50:/api/owner/auth/session');
    assert.equal(redKeys[1], 'ip:198.51.100.60:/api/owner/auth/session');

    // Control Center Worker isolates PLATFORM_INGRESS by CF-Connecting-IP and emits HSTS
    const adminKeys = [];
    const adminEnv = {
      CONTROL_DB: controlDb,
      PLATFORM_AUTH_ORIGIN: ADMIN_ORIGIN,
      PLATFORM_AUTH_SCOPE: 'private-platform-auth',
      PLATFORM_CLIENT_ID: CLIENT_ID,
      PLATFORM_SIGNUP_APPROVALS_ENABLED: 'true',
      PLATFORM_INGRESS: {
        async limit({ key }) {
          adminKeys.push(key);
          return { success: true };
        },
      },
    };
    for (const ip of ['203.0.113.71', '198.51.100.82']) {
      const res = await controlCenterWorker.fetch(
        new Request(`${ADMIN_ORIGIN}/api/platform/signups/list`, {
          method: 'POST',
          headers: {
            Origin: ADMIN_ORIGIN,
            'Content-Type': 'application/json',
            'CF-Connecting-IP': ip,
            'X-Forwarded-For': 'spoof-admin-xff',
          },
          body: JSON.stringify({}),
        }),
        adminEnv,
      );
      assert.equal(res.status, 401);
      assert.equal(res.headers.get('Strict-Transport-Security'), 'max-age=31536000; includeSubDomains');
    }
    assert.equal(adminKeys[0], 'ip:203.0.113.71:/api/platform/signups/list');
    assert.equal(adminKeys[1], 'ip:198.51.100.82:/api/platform/signups/list');

    // Platform Auth Worker isolates PLATFORM_INGRESS by CF-Connecting-IP and emits HSTS
    const authKeys = [];
    const authRes = await platformAuthWorker.fetch(
      new Request(`${ADMIN_ORIGIN}/api/platform/auth/challenge`, {
        method: 'POST',
        headers: { Origin: ADMIN_ORIGIN, 'CF-Connecting-IP': '203.0.113.99' },
      }),
      {
        ...adminEnv,
        PLATFORM_INGRESS: {
          async limit({ key }) {
            authKeys.push(key);
            return { success: true };
          },
        },
      },
    );
    assert.equal(authRes.headers.get('Strict-Transport-Security'), 'max-age=31536000; includeSubDomains');
    assert.equal(authKeys[0], 'platform-browser-auth:203.0.113.99');
  } finally {
    close();
  }
});

test('Security #3 & #5: Multi-shop wrapper enforces Origin + 10KB pre-parse bound on Staff login/activate and fails closed on missing STAFF_SHOP_COOKIE', async () => {
  const { controlDb, close } = openControlDb();
  try {
    const env = {
      CONTROL_DB: controlDb,
      OWNER_LOGIN_ENABLED: 'true',
      OWNER_STAFF_LOGIN_ENABLED: 'true',
      OWNER_STAFF_RBAC_ENABLED: 'true',
      OWNER_AUTH_ORIGIN: OWNER_ORIGIN,
      PLATFORM_AUTH_ORIGIN: ADMIN_ORIGIN,
      PLATFORM_OWNER_CLIENT_ID: CLIENT_ID,
      OWNER_INGRESS: { limit: async () => ({ success: true }) },
    };

    // Cross-origin POST to /api/owner/staff/login blocked at outer wrapper (403)
    const badOrigin = await multiShopOwnerWorker.fetch(
      new Request(`${OWNER_ORIGIN}/api/owner/staff/login`, {
        method: 'POST',
        headers: { Origin: 'https://evil.example', 'Content-Type': 'application/json' },
        body: JSON.stringify({ mobile: '01712345678', password: 'x' }),
      }),
      env,
    );
    assert.equal(badOrigin.status, 403);

    // Oversize (>10KB) POST to /api/owner/staff/login rejected with 413 before JSON.parse
    const hugeBody = JSON.stringify({ pad: 'A'.repeat(20_000) });
    const tooLarge = await multiShopOwnerWorker.fetch(
      new Request(`${OWNER_ORIGIN}/api/owner/staff/login`, {
        method: 'POST',
        headers: { Origin: OWNER_ORIGIN, 'Content-Type': 'application/json' },
        body: hugeBody,
      }),
      env,
    );
    assert.equal(tooLarge.status, 413);

    // Non-JSON Content-Type rejected with 400
    const badCt = await multiShopOwnerWorker.fetch(
      new Request(`${OWNER_ORIGIN}/api/owner/staff/activate`, {
        method: 'POST',
        headers: { Origin: OWNER_ORIGIN, 'Content-Type': 'text/plain' },
        body: 'not-json',
      }),
      env,
    );
    assert.equal(badCt.status, 400);

    // Missing STAFF_SHOP_COOKIE when STAFF_SESSION_COOKIE is present fails closed with 401 and clears both cookies
    const missingShopCookie = await multiShopOwnerWorker.fetch(
      new Request(`${OWNER_ORIGIN}/api/owner/dashboard`, {
        method: 'GET',
        headers: {
          Cookie: `__Host-shererp-staff-session=${'b'.repeat(64)}`,
        },
      }),
      env,
    );
    assert.equal(missingShopCookie.status, 401);
    const setCookies = missingShopCookie.headers.getSetCookie
      ? missingShopCookie.headers.getSetCookie().join('; ')
      : (missingShopCookie.headers.get('Set-Cookie') || '');
    assert.match(setCookies, /__Host-shererp-staff-session=; Max-Age=0/);
    assert.match(setCookies, /__Host-shererp-staff-shop=; Max-Age=0/);
  } finally {
    close();
  }
});

test('Security #4: Quick-PIN denies shops without enabled access row and multi-shop Quick-PIN fails closed (503) if Shop D1 write grant cannot be published', async () => {
  // 4a. Shop without platform_shop_owner_access row must NOT authenticate with null sessionToken
  const noAccess = openControlDb({ seedAccess: false });
  try {
    const reg = await registerOwnerQuickPinAndDevice(noAccess.controlDb, {
      shopId: noAccess.shopId,
      ownerSubject: 'google-sub-sec-1',
      mobile: '01712345678',
      pin: '492817',
      deviceLabel: 'Counter Phone',
      nowMs: noAccess.now + 5000,
    });
    assert.equal(reg.status, 'registered');

    const res = await quickLoginOwnerWithPinAndDevice(noAccess.controlDb, {
      mobile: '01712345678',
      pin: '492817',
      deviceToken: reg.deviceToken,
      nowMs: noAccess.now + 6000,
    });
    assert.equal(res.authenticated, false);
    assert.equal(res.sessionToken, undefined);
  } finally {
    noAccess.close();
  }

  // 4b. Multi-shop Quick-PIN fails closed (503 + clears session cookie) if write grant cannot be issued
  const withAccess = openControlDb({ seedAccess: true });
  try {
    const reg = await registerOwnerQuickPinAndDevice(withAccess.controlDb, {
      shopId: withAccess.shopId,
      ownerSubject: 'google-sub-sec-1',
      mobile: '01712345678',
      pin: '492817',
      deviceLabel: 'Counter Phone',
      nowMs: withAccess.now - 1000,
    });
    assert.equal(reg.status, 'registered');

    // Provide CONTROL_DB without a valid Shop D1 binding so finishOwnerLogin fails
    const env = {
      CONTROL_DB: withAccess.controlDb,
      OWNER_LOGIN_ENABLED: 'true',
      OWNER_QUICK_PIN_ENABLED: 'true',
      OWNER_WRITE_GRANTS_ENABLED: 'true',
      OWNER_AUTH_ORIGIN: OWNER_ORIGIN,
      PLATFORM_AUTH_ORIGIN: ADMIN_ORIGIN,
      PLATFORM_OWNER_CLIENT_ID: CLIENT_ID,
      OWNER_INGRESS: { limit: async () => ({ success: true }) },
    };
    const quickRes = await multiShopOwnerWorker.fetch(
      new Request(`${OWNER_ORIGIN}/api/owner/quick-login`, {
        method: 'POST',
        headers: {
          Origin: OWNER_ORIGIN,
          'Content-Type': 'application/json',
          Cookie: `__Host-shererp-trusted-device=${reg.deviceToken}`,
        },
        body: JSON.stringify({ mobile: '01712345678', pin: '492817' }),
      }),
      env,
    );
    assert.equal(quickRes.status, 503);
    assert.match(quickRes.headers.get('Set-Cookie') || '', /__Host-shererp-owner-session=; Max-Age=0/);
  } finally {
    withAccess.close();
  }
});

test('Portable multi-shop Owner Wrangler config provisions 120 req/60s OWNER_INGRESS bucket', () => {
  const wdev = (worker, sub) => ['https://', worker, '.', sub, '.workers', '.dev'].join('');
  const cfg = buildPortableOwnerConfig({
    formatVersion: PORTABLE_CONFIG_VERSION,
    accountId: 'a'.repeat(32),
    workersSubdomain: 'newtenant',
    origins: {
      admin: wdev('admin', 'newtenant'),
      owner: wdev('shererp', 'newtenant'),
    },
    googleClientId: CLIENT_ID,
    workers: { admin: 'admin', owner: 'shererp' },
    d1: {
      control: { name: 'hisabiq-control-db', id: crypto.randomUUID() },
      pilot: { name: 'hisabiq-shop-001', id: crypto.randomUUID(), shopId: crypto.randomUUID(), marker: crypto.randomUUID() },
      pool: [],
    },
    rateLimits: { adminNamespaceId: '658957', ownerNamespaceId: '658960' },
    email: { provider: 'disabled', from: '', fromName: 'HisabIQ' },
    provisioningMode: 'pool',
    smsProvider: 'disabled',
  });
  assert.equal(cfg.ratelimits[0].name, 'OWNER_INGRESS');
  assert.equal(cfg.ratelimits[0].simple.limit, 120);
  assert.equal(cfg.ratelimits[0].simple.period, 60);
});
