import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

import multiShopOwnerWorker from '../src/m03-owner-multi-shop-worker.js';
import ownerRedemptionWorker from '../src/m03-owner-redemption-worker.js';
import { createRealD1Adapter } from './fixtures/m03-owner-real-sqlite-harness.mjs';
import { loadShopBootstrapSql } from '../scripts/build-admin-control-deploy.mjs';
import { bootstrapPoolShopDatabase } from '../src/provisioning/shop-pool-bootstrap.ts';
import { hashOpaqueSessionToken } from '../src/auth/session-token.ts';
import { publishOwnerWriteGrant } from '../src/db/shop-owner-write-grant.ts';
import { setPlatformShopFeatureGrant } from '../src/auth/platform-shop-entitlements.ts';
import { adjustSaasSmsCredits } from '../src/db/m14-saas-commerce.ts';
import { createSaasSupportRequest, startSaasSupportSession } from '../src/db/m14-saas-support.ts';
import { resolveStaffRouteRequirement } from '../src/auth/m04-staff-rbac-policy.ts';
import {
  PORTABLE_OWNER_DISABLED_FLAGS,
  PORTABLE_OWNER_ENABLED_FLAGS,
} from '../scripts/portable-account-config.mjs';
import { consumeShopFeatureQuota } from '../src/db/m14-tenant-portal.ts';
import { swapOwnerFrozenShop } from '../src/db/m14-owner-multishop.ts';

const OWNER_ORIGIN = 'https://owner.example.test';
const ADMIN_ORIGIN = 'https://admin.example.test';
const OWNER_CLIENT_ID = '9876543210-m14w2.apps.googleusercontent.com';
const ISSUER = 'https://accounts.google.com';
const KID = 'm14w2-google-kid';
const TEST_TOTP_SECRET = '1234567890abcdef1234567890abcdef12345678';

const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: 'jwk' }), kid: KID, alg: 'RS256', use: 'sig' };
const b64url = obj => Buffer.from(JSON.stringify(obj)).toString('base64url');

function makeGoogleIdToken({ nonce, sub, email }) {
  const now = Math.floor(Date.now() / 1000);
  const header = b64url({ alg: 'RS256', kid: KID, typ: 'JWT' });
  const payload = b64url({
    iss: ISSUER,
    sub,
    email,
    email_verified: true,
    aud: OWNER_CLIENT_ID,
    nonce,
    iat: now - 5,
    exp: now + 300,
  });
  const sig = sign('RSA-SHA256', Buffer.from(`${header}.${payload}`), privateKey).toString('base64url');
  return `${header}.${payload}.${sig}`;
}

async function generateTotpCode(hexSecret, nowMs = Date.now()) {
  const step = Math.floor(nowMs / 30_000);
  const pairs = hexSecret.match(/../g);
  const raw = Uint8Array.from(pairs, byte => Number.parseInt(byte, 16));
  const key = await crypto.subtle.importKey('raw', raw, { name: 'HMAC', hash: 'SHA-1' }, false, ['sign']);
  const counter = new DataView(new ArrayBuffer(8));
  counter.setBigUint64(0, BigInt(step));
  const sig = new DataView(await crypto.subtle.sign('HMAC', key, counter));
  const offset = sig.getUint8(sig.byteLength - 1) & 15;
  const num = (sig.getUint32(offset) & 0x7fffffff) % 1_000_000;
  return String(num).padStart(6, '0');
}

function extractCookiePair(response, name) {
  const raw = response.headers.get('Set-Cookie') || '';
  const re = new RegExp(`(?:^|,\\s*)(${name}=[^;,\\s]+)`);
  const match = re.exec(raw);
  return match ? match[1] : null;
}

function extractCookieVal(response, name) {
  const pair = extractCookiePair(response, name);
  return pair ? pair.slice(name.length + 1) : null;
}

const CONTROL_MIGRATIONS = [
  'staging-migrations/platform-auth/0001_platform_bootstrap.sql',
  'staging-migrations/platform-auth/0002_platform_sessions.sql',
  'staging-migrations/platform-auth/0003_platform_first_mfa_activation.sql',
  'staging-migrations/platform-auth/0004_platform_browser_first_factor.sql',
  'staging-migrations/platform-auth/0005_platform_admin_recovery.sql',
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
  'staging-migrations/platform-onboarding/0012_hosted_shop_provisioning_journal.sql',
  'staging-migrations/platform-onboarding/0013_platform_signup_requests.sql',
  'staging-migrations/platform-onboarding/0014_owner_trusted_device_pin_and_recovery.sql',
  'staging-migrations/platform-onboarding/0015_platform_shop_feature_grants.sql',
  'staging-migrations/platform-onboarding/0016_platform_support_grants_and_events.sql',
  'staging-migrations/platform-onboarding/0017_owner_recovery_subject_rotation.sql',
  'staging-migrations/platform-onboarding/0018_platform_signup_funnel_metadata.sql',
  'staging-migrations/platform-onboarding/0019_control_saas_core.sql',
];

let cachedSqlBundle = null;
async function getSqlBundle() {
  if (!cachedSqlBundle) {
    cachedSqlBundle = await loadShopBootstrapSql();
  }
  return cachedSqlBundle;
}

async function createMultiShopSaaSFixture({
  apply0019 = true,
  ownerPlan = 'PRO',
  ownerSubStatus = 'ACTIVE',
  ownerEndsAtMs = null,
  ownerGraceEndsAtMs = null,
  legacyFullAccess = 0,
  includeSecondShop = true,
  includePoolSlot02 = true,
  includeSecondOwner = true,
} = {}) {
  const sqlBundle = await getSqlBundle();
  const controlSqlite = new DatabaseSync(':memory:');
  controlSqlite.exec('PRAGMA foreign_keys = ON;');
  for (const file of CONTROL_MIGRATIONS) {
    if (!apply0019 && file.endsWith('0019_control_saas_core.sql')) continue;
    controlSqlite.exec(readFileSync(file, 'utf8'));
  }
  const controlDb = createRealD1Adapter(controlSqlite);
  const now = Date.now();

  // Super Admin session
  const adminToken = 'e'.repeat(64);
  const setupHash = '1'.repeat(64);
  const bindingHash = '2'.repeat(64);
  controlSqlite.prepare('INSERT INTO platform_setup_tickets VALUES (?,?,?,?,?,?,NULL)')
    .run(setupHash, 'n'.repeat(43), ISSUER, 'super-admin-w2', now - 10_000, now + 60_000);
  controlSqlite.prepare('INSERT INTO platform_first_superadmin VALUES (1,?,?,?,?)')
    .run(ISSUER, 'super-admin-w2', setupHash, now - 5_000);
  controlSqlite.prepare('INSERT INTO platform_admin_auth VALUES (1,1,1)').run();
  controlSqlite.prepare('INSERT INTO platform_login_challenges VALUES (?,?,?)')
    .run(bindingHash, 'c'.repeat(43), now + 60_000);
  controlSqlite.prepare('INSERT INTO platform_login_attempts VALUES (?,?)').run(bindingHash, now - 500);
  controlSqlite.prepare(`
    INSERT INTO platform_admin_sessions(token_hash, binding_hash, singleton, factor_version, otp_step, issued_at_ms, expires_at_ms)
    VALUES (?, ?, 1, 1, 1, ?, ?)
  `).run(await hashOpaqueSessionToken(adminToken), bindingHash, now - 200, now + 3_600_000);

  const openDbs = [controlSqlite];

  async function createShop({
    displayName,
    email,
    sub,
    bindingKey = null,
    mobileKey = '01712345678',
    enroll = true,
  }) {
    const shopId = crypto.randomUUID();
    const dbId = crypto.randomUUID();
    const marker = crypto.randomUUID();
    const sqlite = new DatabaseSync(':memory:');
    sqlite.exec('PRAGMA foreign_keys = ON;');
    openDbs.push(sqlite);
    const db = createRealD1Adapter(sqlite);
    await bootstrapPoolShopDatabase({
      shopDb: db,
      shopId,
      databaseId: dbId,
      databaseMarker: marker,
      ...sqlBundle,
      businessName: displayName,
      businessCategory: 'Tiles & Ceramics',
    });

    controlSqlite.prepare('INSERT INTO platform_shop_reservations VALUES (?,?,?,?,?)')
      .run(shopId, crypto.randomUUID(), displayName, 'super-admin-w2', now - 10_000);
    if (bindingKey) {
      controlSqlite.prepare(`
        INSERT INTO platform_shop_provisioning(shop_id, owner_email, database_marker, stage, database_id, binding_key, allocation_evidence, failed_stage)
        VALUES (?, ?, ?, 'allocated', ?, ?, ?, NULL)
      `).run(shopId, email, marker, dbId, bindingKey, `test-pool:${bindingKey}`);
      controlSqlite.prepare("UPDATE platform_shop_provisioning SET stage = 'ready' WHERE shop_id = ?").run(shopId);
    } else {
      controlSqlite.prepare('INSERT INTO platform_shop_bindings VALUES (?,?,?,?,?)')
        .run(shopId, dbId, marker, 'super-admin-w2', now - 9_500);
      controlSqlite.prepare('INSERT INTO platform_owner_gmail_approvals VALUES (?,?,?,?)')
        .run(shopId, email, 'super-admin-w2', now - 9_000);
    }
    controlSqlite.prepare(`
      INSERT OR IGNORE INTO platform_owner_identities(identity_id, shop_id, identity_type, identity_key, mobile_key, status, security_epoch, created_at_ms)
      VALUES (?, ?, 'google_gmail', ?, ?, 'Active', 1, ?)
    `).run(crypto.randomUUID(), shopId, email, mobileKey, now - 8_500);

    let sessionToken = null;
    if (enroll) {
      const inviteHash = crypto.randomUUID().replaceAll('-', '') + crypto.randomUUID().replaceAll('-', '');
      controlSqlite.prepare('INSERT INTO platform_owner_invitations VALUES (?,?,?,?,?,?,?)')
        .run(inviteHash, shopId, ISSUER, sub, 'super-admin-w2', now - 8_000, now + 60_000);
      controlSqlite.prepare('INSERT INTO platform_first_shop_owners VALUES (?,?,?,?,?)')
        .run(shopId, inviteHash, ISSUER, sub, now - 7_500);
      sessionToken = crypto.randomUUID().replaceAll('-', '') + crypto.randomUUID().replaceAll('-', '');
      controlSqlite.prepare('INSERT INTO platform_shop_owner_sessions(shop_id, token_hash, issued_at_ms) VALUES (?, ?, ?)')
        .run(shopId, await hashOpaqueSessionToken(sessionToken), now - 1_000);
      await publishOwnerWriteGrant(
        db,
        { shopId, databaseId: dbId, databaseMarker: marker, shopDb: db },
        sessionToken,
        1,
        now + 3_600_000,
      );
    }
    return { shopId, dbId, marker, db, sqlite, displayName, email, sub, bindingKey, sessionToken };
  }

  const owner1Email = 'owner1.m14@gmail.com';
  const owner1Sub = 'google-sub-owner-1';
  const shopA = await createShop({
    displayName: 'Alpha Tiles',
    email: owner1Email,
    sub: owner1Sub,
    bindingKey: null,
  });

  const shopB = includeSecondShop
    ? await createShop({
        displayName: 'Beta Sanitary',
        email: owner1Email,
        sub: owner1Sub,
        bindingKey: 'SHOP_POOL_01',
      })
    : null;

  const owner2Email = 'other.owner@gmail.com';
  const owner2Sub = 'google-sub-owner-2';
  const shopOther = includeSecondOwner
    ? await createShop({
        displayName: 'Other Hardware',
        email: owner2Email,
        sub: owner2Sub,
        bindingKey: 'SHOP_POOL_03',
      })
    : null;

  // Blank pre-warmed Pool Slot 02 (available for self-service create)
  const pool02Sqlite = new DatabaseSync(':memory:');
  pool02Sqlite.exec('PRAGMA foreign_keys = ON;');
  openDbs.push(pool02Sqlite);
  const pool02Db = createRealD1Adapter(pool02Sqlite);
  const pool02Id = crypto.randomUUID();

  let owner1AccountId = null;
  let owner2AccountId = null;
  if (apply0019) {
    owner1AccountId = crypto.randomUUID();
    controlSqlite.prepare(`
      INSERT INTO saas_owner_accounts(owner_account_id, primary_email, google_subject, display_name, created_at_ms, updated_at_ms)
      VALUES (?, ?, ?, 'Owner One', ?, ?)
    `).run(owner1AccountId, owner1Email, owner1Sub, now - 20_000, now - 20_000);
    controlSqlite.prepare(`
      INSERT INTO saas_subscriptions(owner_account_id, plan_code, status, starts_at_ms, ends_at_ms, grace_ends_at_ms, expiry_note, updated_at_ms)
      VALUES (?, ?, ?, ?, ?, ?, '', ?)
    `).run(owner1AccountId, ownerPlan, ownerSubStatus, now - 20_000, ownerEndsAtMs, ownerGraceEndsAtMs, now - 20_000);
    controlSqlite.prepare(`
      INSERT INTO saas_shop_billing_state(shop_id, owner_account_id, billing_state, legacy_full_access, frozen_reason, updated_at_ms)
      VALUES (?, ?, 'ACTIVE', ?, '', ?)
    `).run(shopA.shopId, owner1AccountId, legacyFullAccess, now - 20_000);
    if (shopB) {
      controlSqlite.prepare(`
        INSERT INTO saas_shop_billing_state(shop_id, owner_account_id, billing_state, legacy_full_access, frozen_reason, updated_at_ms)
        VALUES (?, ?, 'ACTIVE', ?, '', ?)
      `).run(shopB.shopId, owner1AccountId, legacyFullAccess, now - 20_000);
    }

    if (shopOther) {
      owner2AccountId = crypto.randomUUID();
      controlSqlite.prepare(`
        INSERT INTO saas_owner_accounts(owner_account_id, primary_email, google_subject, display_name, created_at_ms, updated_at_ms)
        VALUES (?, ?, ?, 'Owner Two', ?, ?)
      `).run(owner2AccountId, owner2Email, owner2Sub, now - 20_000, now - 20_000);
      controlSqlite.prepare(`
        INSERT INTO saas_subscriptions(owner_account_id, plan_code, status, starts_at_ms, ends_at_ms, grace_ends_at_ms, expiry_note, updated_at_ms)
        VALUES (?, 'PLUS', 'ACTIVE', ?, NULL, NULL, '', ?)
      `).run(owner2AccountId, now - 20_000, now - 20_000);
      controlSqlite.prepare(`
        INSERT INTO saas_shop_billing_state(shop_id, owner_account_id, billing_state, legacy_full_access, frozen_reason, updated_at_ms)
        VALUES (?, ?, 'ACTIVE', 0, '', ?)
      `).run(shopOther.shopId, owner2AccountId, now - 20_000);
    }
  }

  const poolInventory = [
    ...(shopB ? [{ binding: 'SHOP_POOL_01', databaseId: shopB.dbId }] : []),
    ...(includePoolSlot02 ? [{ binding: 'SHOP_POOL_02', databaseId: pool02Id }] : []),
    ...(shopOther ? [{ binding: 'SHOP_POOL_03', databaseId: shopOther.dbId }] : []),
  ];

  const baseEnv = {
    CONTROL_DB: controlDb,
    PLATFORM_PILOT_DB: shopA.db,
    PLATFORM_PILOT_SHOP_ID: shopA.shopId,
    PLATFORM_PILOT_D1_ID: shopA.dbId,
    PLATFORM_PILOT_MARKER: shopA.marker,
    ...(shopB ? { SHOP_POOL_01: shopB.db } : {}),
    ...(includePoolSlot02 ? { SHOP_POOL_02: pool02Db } : {}),
    ...(shopOther ? { SHOP_POOL_03: shopOther.db } : {}),
    SHOP_POOL_INVENTORY: JSON.stringify(poolInventory),
    SHOP_BOOTSTRAP_MIGRATION_SQL: sqlBundle,
    D1_PROVISION_MODE: 'pool',
    OWNER_AUTH_ORIGIN: OWNER_ORIGIN,
    PLATFORM_AUTH_ORIGIN: ADMIN_ORIGIN,
    PLATFORM_OWNER_CLIENT_ID: OWNER_CLIENT_ID,
    PLATFORM_TOTP_SECRET: TEST_TOTP_SECRET,
    OWNER_INGRESS: { limit: async () => ({ success: true }) },
    OWNER_OTP_LIMITER: { limit: async () => ({ success: true }) },
    OWNER_SMS_LIMITER: { limit: async () => ({ success: true }) },
    OWNER_LOGIN_ENABLED: 'true',
    OWNER_GMAIL_SIGNUP_ENABLED: 'true',
    OWNER_DASHBOARD_BOOTSTRAP_ENABLED: 'true',
    OWNER_CATALOG_ENABLED: 'true',
    OWNER_CLEAN_PRODUCTS_ENABLED: 'true',
    OWNER_WRITE_GRANTS_ENABLED: 'true',
    OWNER_MVP_PURCHASE_ENABLED: 'true',
    OWNER_MVP_POS_CASH_ENABLED: 'true',
    OWNER_MVP_CASH_RETURN_ENABLED: 'true',
    OWNER_CUSTOMERS_ENABLED: 'true',
    OWNER_PARTIES_ENABLED: 'true',
    OWNER_ANALYTICS_ENABLED: 'true',
    OWNER_SETTINGS_ENABLED: 'true',
    OWNER_BANK_ENABLED: 'true',
    OWNER_EXPENSE_FINANCE_ENABLED: 'true',
    OWNER_STAFF_VENDORS_ENABLED: 'true',
    OWNER_STAFF_LOGIN_ENABLED: 'true',
    OWNER_STAFF_RBAC_ENABLED: 'true',
    OWNER_DELTA_SYNC_ENABLED: 'true',
    OWNER_R2_BACKUP_ENABLED: 'true',
    OWNER_SUPPORT_AUDIT_ENABLED: 'true',
    OWNER_PORTAL_ENABLED: 'true',
  };

  async function callOwnerApi(
    path,
    {
      method = 'POST',
      token = shopA.sessionToken,
      cookieHeader = null,
      body = undefined,
      env = baseEnv,
      worker = multiShopOwnerWorker,
    } = {},
  ) {
    const headers = { Origin: OWNER_ORIGIN };
    if (cookieHeader !== null) {
      headers.Cookie = cookieHeader;
    } else if (token) {
      headers.Cookie = `__Host-shererp-owner-session=${token}`;
    }
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
    }
    const req = new Request(`${OWNER_ORIGIN}${path}`, {
      method,
      headers,
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    return worker.fetch(req, env, {});
  }

  async function createActivatedStaff(shop, { fullName = 'Cashier One', mobile = '01799887766', roleName = 'Cashier', permissions = null } = {}) {
    const rolePerms = permissions || {
      pos: { view: true, add: true },
      sales: { view: true, add: true },
      products: { view: true },
      dashboard: { view: true },
    };
    shop.sqlite.prepare(`
      INSERT OR IGNORE INTO owner_staff_roles(role_id, role_name, permissions_json, status, created_at_ms)
      VALUES (?, ?, ?, 'Active', ?)
    `).run(`ROL-${crypto.randomUUID().slice(0, 8)}`, roleName, JSON.stringify(rolePerms), now - 5_000);

    const invRes = await callOwnerApi('/api/owner/users/invite', {
      method: 'POST',
      token: shop.sessionToken,
      body: { fullName, mobile, roleName },
    });
    assert.equal(invRes.status, 201, `Expected staff invite 201, got ${invRes.status}`);
    const invBody = await invRes.json();
    const activationToken = invBody.data.activationToken;

    const actRes = await callOwnerApi('/api/owner/staff/activate', {
      method: 'POST',
      cookieHeader: '',
      body: {
        selectedShopId: shop.shopId,
        activationToken,
        password: 'StaffPassword#2026',
      },
    });
    assert.equal(actRes.status, 200, 'Staff activation should succeed');

    const loginRes = await callOwnerApi('/api/owner/staff/login', {
      method: 'POST',
      cookieHeader: '',
      body: {
        selectedShopId: shop.shopId,
        mobile,
        password: 'StaffPassword#2026',
      },
    });
    assert.equal(loginRes.status, 200, 'Staff login should succeed');
    const staffSessCookie = extractCookiePair(loginRes, '__Host-shererp-staff-session');
    const staffShopCookie = extractCookiePair(loginRes, '__Host-shererp-staff-shop');
    assert.ok(staffSessCookie && staffShopCookie);
    return {
      userId: invBody.data.userId,
      mobile,
      password: 'StaffPassword#2026',
      cookieHeader: `${staffSessCookie}; ${staffShopCookie}`,
    };
  }

  return {
    controlSqlite,
    controlDb,
    adminToken,
    owner1AccountId,
    owner2AccountId,
    owner1Email,
    owner1Sub,
    shopA,
    shopB,
    shopOther,
    pool02: { dbId: pool02Id, db: pool02Db, sqlite: pool02Sqlite },
    baseEnv,
    now,
    callOwnerApi,
    createActivatedStaff,
    close() {
      for (const db of openDbs.reverse()) {
        try { db.close(); } catch {}
      }
    },
  };
}

test('M14-W2 RBAC & Portable Config contracts: /api/owner/portal/* owner-only, /api/owner/usage/consume allows POS staff, portable flags clean', () => {
  for (const path of [
    '/api/owner/portal/subscription',
    '/api/owner/portal/invoices',
    '/api/owner/portal/payments',
    '/api/owner/portal/support/requests/list',
    '/api/owner/portal/support/requests/approve',
    '/api/owner/portal/support/requests/reject',
    '/api/owner/portal/support/requests/revoke',
    '/api/owner/portal/shops/create',
    '/api/owner/portal/shops/downgrade-freeze',
    '/api/owner/portal/shops/swap-freeze',
    '/api/owner/portal/usage/consume',
  ]) {
    assert.equal(
      resolveStaffRouteRequirement('POST', path).ownerOnly,
      true,
      `${path} must be ownerOnly in RBAC policy`,
    );
  }
  assert.deepEqual(
    resolveStaffRouteRequirement('POST', '/api/owner/usage/consume'),
    { ownerOnly: false, module: 'pos', action: 'view' },
  );
  assert.ok(
    PORTABLE_OWNER_ENABLED_FLAGS.includes('OWNER_SUPPORT_AUDIT_ENABLED'),
    'OWNER_SUPPORT_AUDIT_ENABLED should be in PORTABLE_OWNER_ENABLED_FLAGS',
  );
  assert.ok(
    PORTABLE_OWNER_DISABLED_FLAGS.includes('OWNER_PORTAL_ENABLED'),
    'OWNER_PORTAL_ENABLED should remain flag-off in PORTABLE_OWNER_DISABLED_FLAGS',
  );
});

test('M14-W2 Owner Portal: subscription read, server-priced invoices with offers, CAS payments, idempotency, Staff 403, flag-off 404, query-string 400 & nowMs ignored', async t => {
  const fx = await createMultiShopSaaSFixture({ ownerPlan: 'PRO', ownerSubStatus: 'ACTIVE' });
  t.after(() => fx.close());

  // 1. Flag-off returns 404
  const offEnv = { ...fx.baseEnv, OWNER_PORTAL_ENABLED: 'false' };
  const offRes = await fx.callOwnerApi('/api/owner/portal/subscription', { method: 'GET', env: offEnv });
  assert.equal(offRes.status, 404);

  // 2. Query string returns 400
  const qsRes = await fx.callOwnerApi('/api/owner/portal/subscription?shopId=evil', { method: 'GET' });
  assert.equal(qsRes.status, 400);

  // 3. Seed an ACTIVE 20% offer and SMS credits
  const offerExpiry = fx.now + 7 * 86_400_000;
  fx.controlSqlite.prepare(`
    INSERT INTO saas_offers(id, code, name, discount_type, discount_value, valid_from_ms, valid_to_ms, max_redemptions, redemptions_count, status, created_at_ms, updated_at_ms)
    VALUES ('offer-save20', 'SAVE20', 'Save 20%', 'PERCENT', 20, ?, ?, 5, 0, 'ACTIVE', ?, ?)
  `).run(fx.now - 10_000, offerExpiry, fx.now - 10_000, fx.now - 10_000);
  await adjustSaasSmsCredits(fx.controlDb, fx.adminToken, {
    ownerAccountId: fx.owner1AccountId,
    deltaCredits: 42,
    kind: 'GRANT',
    note: 'Welcome credits',
  });

  // 4. GET /api/owner/portal/subscription
  const subRes = await fx.callOwnerApi('/api/owner/portal/subscription', { method: 'GET' });
  assert.equal(subRes.status, 200);
  const subBody = await subRes.json();
  assert.equal(subBody.success, true);
  assert.equal(subBody.data.subscription.planCode, 'PRO');
  assert.equal(subBody.data.subscription.effectiveStatus, 'ACTIVE');
  assert.equal(subBody.data.subscription.maxShops, 2);
  assert.equal(subBody.data.subscription.maxUsers, 3);
  assert.equal(subBody.data.shop.shopId, fx.shopA.shopId);
  assert.equal(subBody.data.shop.billingState, 'ACTIVE');
  assert.equal(subBody.data.smsBalance, 42);
  assert.ok(Array.isArray(subBody.data.catalog.plans) && subBody.data.catalog.plans.length >= 4);
  assert.ok(Array.isArray(subBody.data.catalog.addons) && subBody.data.catalog.addons.length >= 4);
  assert.ok(subBody.data.settings.payment_channels);
  assert.equal(subBody.data.shopsSummary.activeShopCount, 2);
  assert.equal(subBody.data.shopsSummary.maxShops, 2);
  assert.equal(subBody.data.shopsSummary.monthlySwapUsed, false);

  // 5. Staff (even Administrator) is hard-denied 403 on ALL /api/owner/portal/*
  const staff = await fx.createActivatedStaff(fx.shopA, {
    fullName: 'Store Manager',
    mobile: '01755001122',
    roleName: 'Manager',
    permissions: { all: true },
  });
  for (const [m, p, b] of [
    ['GET', '/api/owner/portal/subscription', undefined],
    ['POST', '/api/owner/portal/invoices', { kind: 'PLAN_RENEWAL', planCode: 'PRO', months: 1 }],
    ['POST', '/api/owner/portal/payments', { invoiceId: crypto.randomUUID(), method: 'BKASH', trxId: 'TRX123', amountMinor: 100 }],
    ['POST', '/api/owner/portal/support/requests/list', {}],
    ['POST', '/api/owner/portal/shops/create', { businessName: 'X', businessCategory: 'Tiles & Ceramics' }],
    ['POST', '/api/owner/portal/usage/consume', { featureKey: 'pos.receipt_print', referenceId: 'INV-STAFF-PORTAL' }],
  ]) {
    const r = await fx.callOwnerApi(p, { method: m, cookieHeader: staff.cookieHeader, body: b });
    assert.equal(r.status, 403, `Staff must get 403 on ${m} ${p}, got ${r.status}`);
  }

  // 6. POST /api/owner/portal/invoices: server computes pricing, ignores client amountMinor & nowMs, blocks cross-owner shopId
  const crossShopInv = await fx.callOwnerApi('/api/owner/portal/invoices', {
    body: { kind: 'PLAN_RENEWAL', planCode: 'PRO', months: 1, shopId: fx.shopOther.shopId },
  });
  assert.ok(crossShopInv.status === 400 || crossShopInv.status === 403, 'Cross-owner shopId must be rejected');

  // Expired offer rejected even if client tries to spoof body.nowMs in the past!
  fx.controlSqlite.prepare(`
    INSERT INTO saas_offers(id, code, name, discount_type, discount_value, valid_from_ms, valid_to_ms, max_redemptions, redemptions_count, status, created_at_ms, updated_at_ms)
    VALUES ('offer-expired', 'OLD50', 'Old 50%', 'PERCENT', 50, ?, ?, 5, 0, 'ACTIVE', ?, ?)
  `).run(fx.now - 100_000, fx.now - 50_000, fx.now - 100_000, fx.now - 100_000);

  const spoofNowRes = await fx.callOwnerApi('/api/owner/portal/invoices', {
    body: {
      kind: 'PLAN_RENEWAL',
      planCode: 'PRO',
      months: 1,
      offerCode: 'OLD50',
      nowMs: fx.now - 75_000, // Client tries to backdate clock into offer window!
    },
  });
  assert.equal(spoofNowRes.status, 400, 'Client body.nowMs must be ignored so expired offer fails');

  const invOpId = `op-inv-${crypto.randomUUID().slice(0, 12)}`;
  const invRes = await fx.callOwnerApi('/api/owner/portal/invoices', {
    body: {
      kind: 'PLAN_UPGRADE',
      planCode: 'PLUS',
      months: 2,
      offerCode: 'SAVE20',
      amountMinor: 1, // Tampered client price MUST be ignored!
      operationId: invOpId,
    },
  });
  assert.equal(invRes.status, 201);
  const invData = await invRes.json();
  // PLUS = 59900 * 2 = 119800; 20% off = 95840
  assert.equal(invData.data.invoice.amountMinor, 95840);
  assert.equal(invData.data.invoice.status, 'UNPAID');
  const invoiceId = invData.data.invoice.id;

  // Idempotent invoice replay
  const invReplay = await fx.callOwnerApi('/api/owner/portal/invoices', {
    body: { kind: 'PLAN_UPGRADE', planCode: 'PLUS', months: 2, offerCode: 'SAVE20', operationId: invOpId },
  });
  assert.equal(invReplay.status, 200);
  const invReplayBody = await invReplay.json();
  assert.equal(invReplayBody.idempotentReplay, true);
  assert.equal(invReplayBody.data.invoice.id, invoiceId);

  // Cross-owner cannot replay Owner 1's operationId
  const crossOpRes = await fx.callOwnerApi('/api/owner/portal/invoices', {
    token: fx.shopOther.sessionToken,
    body: { kind: 'PLAN_RENEWAL', planCode: 'PLUS', months: 1, operationId: invOpId },
  });
  assert.equal(crossOpRes.status, 409);

  // 7. POST /api/owner/portal/payments
  // Cross-owner invoice submission rejected
  const crossPay = await fx.callOwnerApi('/api/owner/portal/payments', {
    token: fx.shopOther.sessionToken,
    body: { invoiceId, method: 'BKASH', trxId: 'CROSS12345', amountMinor: 95840 },
  });
  assert.ok(crossPay.status === 404 || crossPay.status === 403);

  // Amount mismatch rejected 400
  const badAmt = await fx.callOwnerApi('/api/owner/portal/payments', {
    body: { invoiceId, method: 'BKASH', trxId: 'BADAMT1234', amountMinor: 50000 },
  });
  assert.equal(badAmt.status, 400);
  assert.equal((await badAmt.json()).code, 'AMOUNT_MISMATCH');

  // Valid payment submission (lowercase trxId normalized uppercase)
  const payOpId = `op-pay-${crypto.randomUUID().slice(0, 12)}`;
  const payRes = await fx.callOwnerApi('/api/owner/portal/payments', {
    body: {
      invoiceId,
      method: 'bkash',
      senderNumber: '01712345678',
      trxId: '  bk9988abc  ',
      amountMinor: 95840,
      referenceNote: 'Paid via personal bKash',
      operationId: payOpId,
    },
  });
  assert.equal(payRes.status, 201);
  const payBody = await payRes.json();
  assert.equal(payBody.data.payment.trxId, 'BK9988ABC');
  assert.equal(payBody.data.payment.status, 'VERIFICATION_PENDING');

  // Replay with same operationId -> 200 idempotentReplay
  const payReplay = await fx.callOwnerApi('/api/owner/portal/payments', {
    body: { invoiceId, method: 'BKASH', trxId: 'BK9988ABC', amountMinor: 95840, operationId: payOpId },
  });
  assert.equal(payReplay.status, 200);
  assert.equal((await payReplay.json()).idempotentReplay, true);

  // Duplicate active TrxID on a second invoice -> 409 DUPLICATE_TRX_ID
  const inv2Res = await fx.callOwnerApi('/api/owner/portal/invoices', {
    body: { kind: 'SMS_PACK', addonCode: 'SMS_500' },
  });
  assert.equal(inv2Res.status, 201);
  const inv2 = (await inv2Res.json()).data.invoice;
  assert.equal(inv2.amountMinor, 25000);

  const dupTrx = await fx.callOwnerApi('/api/owner/portal/payments', {
    body: { invoiceId: inv2.id, method: 'BKASH', trxId: 'bk9988abc', amountMinor: 25000 },
  });
  assert.equal(dupTrx.status, 409);
  assert.equal((await dupTrx.json()).code, 'DUPLICATE_TRX_ID');
});

test('M14-W2 Owner Support Consent (list/approve/reject/revoke) & Support Audit: revoke kills OWNER_APPROVED session only and hides TOTP override', async t => {
  const fx = await createMultiShopSaaSFixture();
  t.after(() => fx.close());

  // 1. Admin creates two requests for Shop A and one for Shop Other
  const req1 = await createSaasSupportRequest(fx.controlDb, fx.adminToken, {
    shopId: fx.shopA.shopId,
    reason: 'Inspect invoice print totals for customer call',
  });
  assert.equal(req1.status, 'created');
  const req2 = await createSaasSupportRequest(fx.controlDb, fx.adminToken, {
    shopId: fx.shopA.shopId,
    reason: 'Verify cash session discrepancy with owner',
  });
  assert.equal(req2.status, 'created');
  const reqOther = await createSaasSupportRequest(fx.controlDb, fx.adminToken, {
    shopId: fx.shopOther.shopId,
    reason: 'Other tenant support diagnostic session',
  });
  assert.equal(reqOther.status, 'created');

  // 2. Owner lists requests — sees own only, NOT reqOther
  const listRes = await fx.callOwnerApi('/api/owner/portal/support/requests/list', { body: {} });
  assert.equal(listRes.status, 200);
  const listBody = await listRes.json();
  assert.equal(listBody.data.requests.length, 2);
  assert.ok(!listBody.data.requests.some(r => r.requestId === reqOther.request.requestId));

  // Cross-owner approve denied 404
  const crossApprove = await fx.callOwnerApi('/api/owner/portal/support/requests/approve', {
    body: { requestId: reqOther.request.requestId },
  });
  assert.equal(crossApprove.status, 404);

  // 3. Owner rejects req2
  const rejRes = await fx.callOwnerApi('/api/owner/portal/support/requests/reject', {
    body: { requestId: req2.request.requestId },
  });
  assert.equal(rejRes.status, 200);
  assert.equal((await rejRes.json()).data.request.status, 'REJECTED');

  // 4. Owner approves req1 -> Admin starts OWNER_APPROVED session
  const appRes = await fx.callOwnerApi('/api/owner/portal/support/requests/approve', {
    body: { requestId: req1.request.requestId },
  });
  assert.equal(appRes.status, 200);
  const appBody = await appRes.json();
  assert.equal(appBody.data.request.status, 'APPROVED');
  assert.ok(appBody.data.request.approvedUntilMs > Date.now());

  const ownerApprovedSess = await startSaasSupportSession(fx.controlDb, fx.adminToken, {
    shopId: fx.shopA.shopId,
    requestId: req1.request.requestId,
  });
  assert.equal(ownerApprovedSess.status, 'started');

  // 5. Super Admin ALSO starts a TOTP emergency override session on Shop A
  const totpCode = await generateTotpCode(TEST_TOTP_SECRET);
  const totpSess = await startSaasSupportSession(fx.controlDb, fx.adminToken, {
    shopId: fx.shopA.shopId,
    overrideMode: true,
    totpCode,
    reason: 'Emergency fraud investigation confidential audit',
    env: fx.baseEnv,
  });
  assert.equal(totpSess.status, 'started');

  // 6. Owner revokes req1 -> kills OWNER_APPROVED session, NEVER touches TOTP override!
  const revRes = await fx.callOwnerApi('/api/owner/portal/support/requests/revoke', {
    body: { requestId: req1.request.requestId },
  });
  assert.equal(revRes.status, 200);
  const revBody = await revRes.json();
  assert.equal(revBody.data.request.status, 'REVOKED');
  assert.equal(revBody.data.revokedSessionsCount, 1);

  const dbApproved = fx.controlSqlite
    .prepare('SELECT ended_at_ms FROM saas_support_sessions WHERE session_id = ?')
    .get(ownerApprovedSess.session.sessionId);
  assert.ok(dbApproved.ended_at_ms > 0, 'OWNER_APPROVED session must be ended atomically on revoke');

  const dbTotp = fx.controlSqlite
    .prepare('SELECT ended_at_ms FROM saas_support_sessions WHERE session_id = ?')
    .get(totpSess.session.sessionId);
  assert.equal(dbTotp.ended_at_ms, null, 'SUPER_ADMIN_TOTP_OVERRIDE session must NEVER be touched by Owner revoke');

  // 7. GET /api/owner/support/audit shows OWNER_APPROVED events (START, REVOKE) and NEVER exposes TOTP override or admin subject
  const auditRes = await fx.callOwnerApi('/api/owner/support/audit', { method: 'GET' });
  assert.equal(auditRes.status, 200);
  const auditBody = await auditRes.json();
  assert.ok(auditBody.events.length >= 2);
  const types = auditBody.events.map(e => e.eventType);
  assert.ok(types.includes('START'));
  assert.ok(types.includes('REVOKE'));
  const serialized = JSON.stringify(auditBody);
  assert.equal(serialized.includes('Emergency fraud investigation'), false, 'TOTP override reason must NEVER appear in Owner audit');
  assert.equal(serialized.includes(totpSess.session.sessionId), false, 'TOTP override sessionId must NEVER appear in Owner audit');
  assert.equal(serialized.includes('super-admin-w2'), false, 'Admin subject must NEVER leak');
});

test('M14-W2 Receipt-Print Quota Consume: idempotent per invoice ID, Staff POS allowed, 402 exceeded, monthly Asia/Dhaka reset', async t => {
  const fx = await createMultiShopSaaSFixture({ ownerPlan: 'FREE', ownerSubStatus: 'ACTIVE', legacyFullAccess: 0 });
  t.after(() => fx.close());

  // 1. FREE plan does NOT include pos.receipt_print -> 403 FEATURE_LOCKED
  const lockedRes = await fx.callOwnerApi('/api/owner/usage/consume', {
    body: { featureKey: 'pos.receipt_print', referenceId: 'INV-LOCKED-1' },
  });
  assert.equal(lockedRes.status, 403);
  assert.equal((await lockedRes.json()).code, 'FEATURE_LOCKED');

  // 2. Grant pos.receipt_print with MONTHLY usageLimit = 2
  const granted = await setPlatformShopFeatureGrant(fx.controlDb, fx.adminToken, {
    shopId: fx.shopA.shopId,
    featureKey: 'pos.receipt_print',
    enabled: true,
    grantType: 'GRANT',
    usageLimit: 2,
    usagePeriod: 'MONTHLY',
    reason: 'Test 2-receipt monthly quota',
  });
  assert.equal(granted.status, 'granted');

  // Upgrade max_users briefly to create a Staff cashier
  fx.controlSqlite.prepare("UPDATE saas_subscriptions SET plan_code = 'COUNTER' WHERE owner_account_id = ?").run(fx.owner1AccountId);
  const cashier = await fx.createActivatedStaff(fx.shopA, {
    fullName: 'POS Cashier',
    mobile: '01788001122',
    roleName: 'Cashier',
  });

  // 3. 1st invoice -> remaining 1
  const p1 = await fx.callOwnerApi('/api/owner/usage/consume', {
    body: { featureKey: 'pos.receipt_print', referenceId: 'INV-2026-0001' },
  });
  assert.equal(p1.status, 200);
  const b1 = await p1.json();
  assert.equal(b1.allowed, true);
  assert.equal(b1.usageUsed, 1);
  assert.equal(b1.usageLimit, 2);
  assert.equal(b1.remaining, 1);

  // 4. Re-printing SAME 1st invoice (paper jam) -> idempotentReplay, STILL remaining 1!
  const p1Replay = await fx.callOwnerApi('/api/owner/portal/usage/consume', {
    body: { featureKey: 'pos.receipt_print', referenceId: 'INV-2026-0001' },
  });
  assert.equal(p1Replay.status, 200);
  const b1Replay = await p1Replay.json();
  assert.equal(b1Replay.allowed, true);
  assert.equal(b1Replay.idempotentReplay, true);
  assert.equal(b1Replay.usageUsed, 1);
  assert.equal(b1Replay.remaining, 1);

  // 5. Staff cashier prints 2nd invoice on /api/owner/usage/consume -> remaining 0
  const p2 = await fx.callOwnerApi('/api/owner/usage/consume', {
    cookieHeader: cashier.cookieHeader,
    body: { featureKey: 'pos.receipt_print', referenceId: 'INV-2026-0002' },
  });
  assert.equal(p2.status, 200);
  const b2 = await p2.json();
  assert.equal(b2.allowed, true);
  assert.equal(b2.usageUsed, 2);
  assert.equal(b2.remaining, 0);

  // 6. 3rd distinct invoice -> 402 FEATURE_QUOTA_EXCEEDED
  const p3 = await fx.callOwnerApi('/api/owner/usage/consume', {
    body: { featureKey: 'pos.receipt_print', referenceId: 'INV-2026-0003' },
  });
  assert.equal(p3.status, 402);
  const b3 = await p3.json();
  assert.equal(b3.code, 'FEATURE_QUOTA_EXCEEDED');
  assert.equal(b3.remaining, 0);

  // 7. Monthly rollover resets usage_used cleanly (40 days into future = guaranteed next Dhaka month)
  const nextMonth = await consumeShopFeatureQuota(fx.controlDb, {
    shopId: fx.shopA.shopId,
    featureKey: 'pos.receipt_print',
    referenceId: 'INV-NEXT-MONTH-001',
    nowMs: Date.now() + 40 * 86_400_000,
  });
  assert.equal(nextMonth.status, 'ok');
  assert.equal(nextMonth.usageUsed, 1);
  assert.equal(nextMonth.remaining, 1);
});

test('M14-W2 Multi-Shop Login, Switcher, Self-Service Create (pool ready + cap 402 + pool-full 202) & Downgrade Freeze + 1/Month Swap', async t => {
  const fx = await createMultiShopSaaSFixture({ ownerPlan: 'PLUS', ownerSubStatus: 'ACTIVE', includeSecondShop: true, includePoolSlot02: true });
  t.after(() => fx.close());

  t.mock.method(globalThis, 'fetch', async url => {
    if (String(url).includes('googleapis.com/oauth2/v3/certs')) {
      return Response.json({ keys: [jwk] });
    }
    throw new Error('Unexpected fetch: ' + url);
  });

  // 1. Multi-shop Google Login returns shops[] and supports selectedShopId
  const ch1 = await multiShopOwnerWorker.fetch(
    new Request(`${OWNER_ORIGIN}/api/owner/auth/challenge`, { method: 'POST', headers: { Origin: OWNER_ORIGIN } }),
    fx.baseEnv,
  );
  const loginCookie1 = extractCookiePair(ch1, '__Host-shererp-owner-login');
  const { nonce: nonce1 } = await ch1.json();

  // Client extra field rejected 400
  const badExtra = await multiShopOwnerWorker.fetch(
    new Request(`${OWNER_ORIGIN}/api/owner/auth/login`, {
      method: 'POST',
      headers: { Origin: OWNER_ORIGIN, 'Content-Type': 'application/json', Cookie: loginCookie1 },
      body: JSON.stringify({
        credential: makeGoogleIdToken({ nonce: nonce1, sub: fx.owner1Sub, email: fx.owner1Email }),
        nowMs: 123456,
      }),
    }),
    fx.baseEnv,
  );
  assert.equal(badExtra.status, 400);

  // Valid login selecting Shop B explicitly
  const loginRes = await multiShopOwnerWorker.fetch(
    new Request(`${OWNER_ORIGIN}/api/owner/auth/login`, {
      method: 'POST',
      headers: { Origin: OWNER_ORIGIN, 'Content-Type': 'application/json', Cookie: loginCookie1 },
      body: JSON.stringify({
        credential: makeGoogleIdToken({ nonce: nonce1, sub: fx.owner1Sub, email: fx.owner1Email }),
        selectedShopId: fx.shopB.shopId,
      }),
    }),
    fx.baseEnv,
  );
  assert.equal(loginRes.status, 200);
  const loginBody = await loginRes.json();
  assert.equal(loginBody.role, 'Owner');
  assert.equal(loginBody.shopId, fx.shopB.shopId);
  assert.equal(loginBody.shops.length, 2);
  let activeToken = extractCookieVal(loginRes, '__Host-shererp-owner-session');
  assert.ok(activeToken);

  // 2. POST /api/owner/auth/shops lists both owned shops
  const shopsRes = await fx.callOwnerApi('/api/owner/auth/shops', { token: activeToken, body: {} });
  assert.equal(shopsRes.status, 200);
  const shopsBody = await shopsRes.json();
  assert.equal(shopsBody.currentShopId, fx.shopB.shopId);
  assert.equal(shopsBody.shops.length, 2);

  // 3. Switch-shop blocks cross-owner shop (403)
  const crossSwitch = await fx.callOwnerApi('/api/owner/auth/switch-shop', {
    token: activeToken,
    body: { shopId: fx.shopOther.shopId },
  });
  assert.equal(crossSwitch.status, 403);
  assert.equal((await crossSwitch.json()).code, 'SHOP_ACCESS_DENIED');

  // Switch-shop to Shop A rotates cookie + scopes Shop D1 cleanly
  const switchToA = await fx.callOwnerApi('/api/owner/auth/switch-shop', {
    token: activeToken,
    body: { shopId: fx.shopA.shopId },
  });
  assert.equal(switchToA.status, 200);
  const switchABody = await switchToA.json();
  assert.equal(switchABody.shopId, fx.shopA.shopId);
  const oldToken = activeToken;
  activeToken = extractCookieVal(switchToA, '__Host-shererp-owner-session');
  assert.ok(activeToken && activeToken !== oldToken);

  // Old revoked Shop B token is no longer accepted
  const staleRes = await fx.callOwnerApi('/api/owner/auth/session', { method: 'GET', token: oldToken });
  assert.equal(staleRes.status, 401);

  // Security-frozen shop CANNOT be switched into (403 SHOP_SECURITY_FROZEN)
  fx.controlSqlite.prepare('UPDATE platform_shop_owner_access SET enabled = 0 WHERE shop_id = ?').run(fx.shopB.shopId);
  const frozenSecSwitch = await fx.callOwnerApi('/api/owner/auth/switch-shop', {
    token: activeToken,
    body: { shopId: fx.shopB.shopId },
  });
  assert.equal(frozenSecSwitch.status, 403);
  assert.equal((await frozenSecSwitch.json()).code, 'SHOP_SECURITY_FROZEN');
  fx.controlSqlite.prepare('UPDATE platform_shop_owner_access SET enabled = 1 WHERE shop_id = ?').run(fx.shopB.shopId);

  // 4. Self-service create 3rd shop within PLUS (max_shops = 3) claims SHOP_POOL_02 & bootstraps ready!
  const create3Res = await fx.callOwnerApi('/api/owner/portal/shops/create', {
    token: activeToken,
    body: {
      businessName: 'Gamma Ceramics',
      businessCategory: 'Tiles & Ceramics',
      operationId: 'self-create-shop-3',
    },
  });
  assert.equal(create3Res.status, 201);
  const create3Body = await create3Res.json();
  assert.equal(create3Body.data.status, 'created');
  assert.equal(create3Body.data.provisioningStage, 'ready');
  assert.equal(create3Body.data.poolBinding, 'SHOP_POOL_02');
  const shopCId = create3Body.data.shopId;

  // Owner can immediately switch to newly created Shop C!
  const switchToC = await fx.callOwnerApi('/api/owner/auth/switch-shop', {
    token: activeToken,
    body: { shopId: shopCId },
  });
  assert.equal(switchToC.status, 200);
  activeToken = extractCookieVal(switchToC, '__Host-shererp-owner-session');
  const sessC = await fx.callOwnerApi('/api/owner/auth/session', { method: 'GET', token: activeToken });
  assert.equal(sessC.status, 200);
  assert.equal((await sessC.json()).shopId, shopCId);

  // 5. Creating a 4th shop hits PLUS max_shops=3 cap -> 402 PLAN_SHOP_LIMIT_REACHED
  const capRes = await fx.callOwnerApi('/api/owner/portal/shops/create', {
    token: activeToken,
    body: { businessName: 'Delta Overcap', businessCategory: 'Tiles & Ceramics' },
  });
  assert.equal(capRes.status, 402);
  assert.equal((await capRes.json()).code, 'PLAN_SHOP_LIMIT_REACHED');

  // 6. Raise max_shops to 5 while pool slots are exhausted -> 202 provisioning_pending queued in platform_signup_requests
  fx.controlSqlite.prepare("UPDATE saas_plans SET max_shops = 5 WHERE code = 'PLUS'").run();
  const queueRes = await fx.callOwnerApi('/api/owner/portal/shops/create', {
    token: activeToken,
    body: { businessName: 'Delta Queued Branch', businessCategory: 'Tiles & Ceramics' },
  });
  assert.equal(queueRes.status, 202);
  const queueBody = await queueRes.json();
  assert.equal(queueBody.data.status, 'provisioning_pending');
  assert.ok(queueBody.data.signupId);
  const queuedRow = fx.controlSqlite
    .prepare('SELECT status, business_name FROM platform_signup_requests WHERE signup_id = ?')
    .get(queueBody.data.signupId);
  assert.equal(queuedRow.status, 'PENDING');
  assert.equal(queuedRow.business_name, 'Delta Queued Branch');

  // 7. Downgrade freeze picker: downgrade PLUS -> COUNTER (max_shops = 1), keeping ONLY Shop A active
  const downRes = await fx.callOwnerApi('/api/owner/portal/shops/downgrade-freeze', {
    token: activeToken,
    body: {
      keepActiveShopIds: [fx.shopA.shopId],
      targetPlanCode: 'COUNTER',
      reason: 'Consolidating to 1 active counter',
    },
  });
  assert.equal(downRes.status, 200);
  const downBody = await downRes.json();
  assert.equal(downBody.data.planCode, 'COUNTER');
  assert.deepEqual(downBody.data.activeShopIds, [fx.shopA.shopId]);
  assert.equal(downBody.data.frozenShopIds.length, 2);

  // Cannot self-upgrade for free via downgrade-freeze (COUNTER -> PLUS rejected 400)
  const freeUpgrade = await fx.callOwnerApi('/api/owner/portal/shops/downgrade-freeze', {
    token: activeToken,
    body: { keepActiveShopIds: [fx.shopA.shopId], targetPlanCode: 'PLUS' },
  });
  assert.equal(freeUpgrade.status, 400);

  // 8. 1/Month Asia/Dhaka Freeze/Unfreeze Swap
  const swap1 = await fx.callOwnerApi('/api/owner/portal/shops/swap-freeze', {
    token: activeToken,
    body: { freezeShopId: fx.shopA.shopId, unfreezeShopId: fx.shopB.shopId },
  });
  assert.equal(swap1.status, 200);

  // Verify billing states flipped
  const stateA = fx.controlSqlite.prepare('SELECT billing_state FROM saas_shop_billing_state WHERE shop_id = ?').get(fx.shopA.shopId);
  const stateB = fx.controlSqlite.prepare('SELECT billing_state FROM saas_shop_billing_state WHERE shop_id = ?').get(fx.shopB.shopId);
  assert.equal(stateA.billing_state, 'PLAN_FROZEN');
  assert.equal(stateB.billing_state, 'ACTIVE');

  // 2nd swap in SAME Asia/Dhaka month -> 409 MONTHLY_SWAP_LIMIT_REACHED
  const swap2 = await fx.callOwnerApi('/api/owner/portal/shops/swap-freeze', {
    token: activeToken,
    body: { freezeShopId: fx.shopB.shopId, unfreezeShopId: fx.shopA.shopId },
  });
  assert.equal(swap2.status, 409);
  assert.equal((await swap2.json()).code, 'MONTHLY_SWAP_LIMIT_REACHED');

  // Next Asia/Dhaka calendar month -> swap succeeds!
  const swapNextMonth = await swapOwnerFrozenShop(fx.controlDb, {
    currentShopId: shopCId,
    actorId: fx.owner1Sub,
    freezeShopId: fx.shopB.shopId,
    unfreezeShopId: fx.shopA.shopId,
    nowMs: Date.now() + 40 * 86_400_000,
  });
  assert.equal(swapNextMonth.status, 'ok');
});

test('M14-W2 402 SUBSCRIPTION_EXPIRED & SHOP_PLAN_FROZEN guard: writes blocked 402, reads/portal/backup/cash-close allowed, Staff on PLAN_FROZEN blocked 403', async t => {
  const fx = await createMultiShopSaaSFixture({
    ownerPlan: 'PLUS',
    ownerSubStatus: 'ACTIVE',
    ownerEndsAtMs: Date.now() - 86_400_000, // Expired yesterday!
    ownerGraceEndsAtMs: Date.now() - 3_600_000, // Grace also ended!
    legacyFullAccess: 1,
  });
  t.after(() => fx.close());

  // 1. Expired subscription blocks write routes with 402 SUBSCRIPTION_EXPIRED
  const writeProduct = await fx.callOwnerApi('/api/owner/catalog', {
    body: { operationId: 'op-prod-expired-1', name: 'Blocked Tile', salePrice: 100 },
  });
  assert.equal(writeProduct.status, 402);
  assert.equal((await writeProduct.json()).code, 'SUBSCRIPTION_EXPIRED');

  const startCash = await fx.callOwnerApi('/api/owner/cash-session/start', {
    body: { operationId: 'op-cash-start-1', openingCash: 0, notes: '' },
  });
  assert.equal(startCash.status, 402);
  assert.equal((await startCash.json()).code, 'SUBSCRIPTION_EXPIRED');

  // 2. Safe GET reads, POST view routes, Portal routes, and cash-session/close MUST NOT return 402!
  for (const [m, p, b] of [
    ['GET', '/api/owner/catalog', undefined],
    ['GET', '/api/owner/portal/subscription', undefined],
    ['POST', '/api/owner/portal/invoices', { kind: 'PLAN_RENEWAL', planCode: 'PLUS', months: 1 }],
    ['POST', '/api/owner/sync/delta', { since: {} }],
    ['POST', '/api/owner/daybook/transactions', {}],
    ['POST', '/api/owner/bank/ledger', {}],
    ['POST', '/api/owner/expenses/ledger', {}],
    ['POST', '/api/owner/finance/ledger', {}],
    ['POST', '/api/owner/cash-reconciliation/rows', {}],
    ['POST', '/api/owner/cash-session/close', { operationId: 'op-close-exp-1', countedCash: 0, notes: '' }],
    ['POST', '/api/owner/backup/r2/verify', { key: 'x' }],
    ['POST', '/api/owner/backup/r2/download', { key: 'x' }],
  ]) {
    const r = await fx.callOwnerApi(p, { method: m, body: b });
    assert.notEqual(r.status, 402, `${m} ${p} must stay allowed under EXPIRED lock, got 402`);
  }

  // 3. Make subscription ACTIVE again, create Staff, then set Shop A -> PLAN_FROZEN
  fx.controlSqlite.prepare("UPDATE saas_subscriptions SET status = 'ACTIVE', ends_at_ms = NULL, grace_ends_at_ms = NULL WHERE owner_account_id = ?")
    .run(fx.owner1AccountId);
  const staff = await fx.createActivatedStaff(fx.shopA, {
    fullName: 'Frozen Shop Staff',
    mobile: '01744556677',
    roleName: 'Cashier',
  });

  fx.controlSqlite.prepare("UPDATE saas_shop_billing_state SET billing_state = 'PLAN_FROZEN' WHERE shop_id = ?")
    .run(fx.shopA.shopId);

  // Owner writes -> 402 SHOP_PLAN_FROZEN; Owner GET read -> 200
  const ownerFrozenWrite = await fx.callOwnerApi('/api/owner/catalog', {
    body: { operationId: 'op-prod-frozen-1', name: 'Blocked Tile', salePrice: 100 },
  });
  assert.equal(ownerFrozenWrite.status, 402);
  assert.equal((await ownerFrozenWrite.json()).code, 'SHOP_PLAN_FROZEN');

  const ownerFrozenRead = await fx.callOwnerApi('/api/owner/catalog', { method: 'GET' });
  assert.equal(ownerFrozenRead.status, 200);

  // Staff on PLAN_FROZEN shop -> 403 SHOP_PLAN_FROZEN even on reads and login!
  const staffFrozenRead = await fx.callOwnerApi('/api/owner/catalog', {
    method: 'GET',
    cookieHeader: staff.cookieHeader,
  });
  assert.equal(staffFrozenRead.status, 403);
  assert.equal((await staffFrozenRead.json()).code, 'SHOP_PLAN_FROZEN');

  const staffFrozenSession = await fx.callOwnerApi('/api/owner/staff/session', {
    method: 'GET',
    cookieHeader: staff.cookieHeader,
  });
  assert.equal(staffFrozenSession.status, 403);
  assert.equal((await staffFrozenSession.json()).code, 'SHOP_PLAN_FROZEN');

  const staffFrozenLogin = await fx.callOwnerApi('/api/owner/staff/login', {
    method: 'POST',
    cookieHeader: '',
    body: { selectedShopId: fx.shopA.shopId, mobile: staff.mobile, password: staff.password },
  });
  assert.equal(staffFrozenLogin.status, 403);
  assert.equal((await staffFrozenLogin.json()).code, 'SHOP_PLAN_FROZEN');

  // Staff logout stays allowed!
  const staffLogout = await fx.callOwnerApi('/api/owner/staff/logout', {
    method: 'POST',
    cookieHeader: staff.cookieHeader,
  });
  assert.equal(staffLogout.status, 200);
});

test('M14-W2 Per-Report Server Locks, max_users Staff Invite Cap & Synchronous SMS Gateway Debit + Auto-Refund', async t => {
  const fx = await createMultiShopSaaSFixture({
    ownerPlan: 'COUNTER', // max_users = 2 (Owner + 1 staff), has reports.stock, lacks reports.profit & reports.daybook
    ownerSubStatus: 'TRIAL',
    ownerEndsAtMs: Date.now() + 14 * 86_400_000,
    legacyFullAccess: 0,
  });
  t.after(() => fx.close());

  // 1. Per-Report locks: reports.stock allowed (200), reports.profit & daybook locked (403 FEATURE_LOCKED)
  const stockOk = await fx.callOwnerApi('/api/owner/reports/stock', { method: 'GET' });
  assert.equal(stockOk.status, 200);

  const profitLocked = await fx.callOwnerApi('/api/owner/reports/profit', { body: {} });
  assert.equal(profitLocked.status, 403);
  const profitLockedBody = await profitLocked.json();
  assert.equal(profitLockedBody.code, 'FEATURE_LOCKED');
  assert.equal(profitLockedBody.featureKey, 'reports.profit');

  const daybookLocked = await fx.callOwnerApi('/api/owner/daybook/bootstrap', { method: 'GET' });
  assert.equal(daybookLocked.status, 403);
  assert.equal((await daybookLocked.json()).featureKey, 'reports.daybook');

  // Super Admin grants reports.profit -> 200!
  await setPlatformShopFeatureGrant(fx.controlDb, fx.adminToken, {
    shopId: fx.shopA.shopId,
    featureKey: 'reports.profit',
    enabled: true,
    grantType: 'GRANT',
    reason: 'Unlock profit report',
  });
  const profitUnlocked = await fx.callOwnerApi('/api/owner/reports/profit', { body: {} });
  assert.equal(profitUnlocked.status, 200);

  // Explicit enabled=0 grant overrides plan default reports.stock -> 403!
  await setPlatformShopFeatureGrant(fx.controlDb, fx.adminToken, {
    shopId: fx.shopA.shopId,
    featureKey: 'reports.stock',
    enabled: false,
    grantType: 'GRANT',
    reason: 'Explicit override deny',
  });
  const stockDenied = await fx.callOwnerApi('/api/owner/reports/stock', { method: 'GET' });
  assert.equal(stockDenied.status, 403);
  assert.equal((await stockDenied.json()).code, 'FEATURE_LOCKED');

  // 2. max_users Staff Invite Cap (COUNTER max_users = 2 -> Owner + 1 staff)
  fx.shopA.sqlite.prepare(`
    INSERT OR IGNORE INTO owner_staff_roles(role_id, role_name, permissions_json, status, created_at_ms)
    VALUES ('ROL-CASH1', 'Cashier', '{"pos":{"view":true}}', 'Active', ?)
  `).run(fx.now - 5_000);

  const inv1 = await fx.callOwnerApi('/api/owner/users/invite', {
    body: { fullName: 'Staff One', mobile: '01711001100', roleName: 'Cashier' },
  });
  assert.equal(inv1.status, 201);

  const inv2 = await fx.callOwnerApi('/api/owner/users/invite', {
    body: { fullName: 'Staff Two Overcap', mobile: '01711002200', roleName: 'Cashier' },
  });
  assert.equal(inv2.status, 402);
  const inv2Body = await inv2.json();
  assert.equal(inv2Body.code, 'PLAN_USER_LIMIT_REACHED');
  assert.equal(inv2Body.maxUsers, 2);
  assert.equal(inv2Body.currentUsers, 2);

  // 3. Synchronous SMS Gateway Debit by Segments + Auto-Refund on Failure
  let gatewayFetchCalls = 0;
  let gatewayBehavior = 'ok';
  t.mock.method(globalThis, 'fetch', async () => {
    gatewayFetchCalls += 1;
    if (gatewayBehavior === 'throw') {
      throw new Error('Network timeout');
    }
    if (gatewayBehavior === 'fail') {
      return new Response(JSON.stringify({ status: 'FAILED', error: 'PROVIDER_DOWN' }), {
        status: 500,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return new Response(JSON.stringify({ status: 'SUCCESS', response_code: 202, message_id: 'gw-msg-1' }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  });

  const smsEnv = {
    ...fx.baseEnv,
    SMS_PROVIDER: 'bulksmsbd',
    SMS_API_KEY: 'test-key-secret-value',
    SMS_SENDER_ID: '8809617612345',
  };

  // Non-gateway modes (phone/copy/queue) succeed on 0 balance without touching gateway or ledger
  for (const mode of ['phone', 'copy', 'queue']) {
    const res = await fx.callOwnerApi('/api/owner/sms/send', {
      env: smsEnv,
      body: {
        mode,
        partyName: 'Karim Traders',
        phone: '01712345678',
        message: 'আপনার বকেয়া পরিশোধ করুন।',
      },
    });
    assert.equal(res.status, 201, `mode=${mode} must succeed with 0 SMS credits`);
  }
  assert.equal(gatewayFetchCalls, 0);

  // mode='gateway' on 0 credits -> 402 INSUFFICIENT_SMS_CREDITS, gateway NOT called!
  const banglaTwoSegments = 'প্রিয় সম্মানিত গ্রাহক রহমান ট্রেডার্স, আপনার মোট বকেয়া টাকা ১৫,৫০০। অনুগ্রহ করে আগামী শুক্রবারের মধ্যে পরিশোধ করুন। ধন্যবাদ।';
  const zeroRes = await fx.callOwnerApi('/api/owner/sms/send', {
    env: smsEnv,
    body: {
      mode: 'gateway',
      operationId: 'sms-op-zero-0001',
      partyName: 'Rahman Traders',
      phone: '01712345678',
      message: banglaTwoSegments,
    },
  });
  assert.equal(zeroRes.status, 402);
  const zeroBody = await zeroRes.json();
  assert.equal(zeroBody.code, 'INSUFFICIENT_SMS_CREDITS');
  assert.equal(zeroBody.required, 2);
  assert.equal(zeroBody.balance, 0);
  assert.equal(gatewayFetchCalls, 0, 'External SMS gateway must NOT be called when credits are insufficient');

  // Grant 5 SMS credits -> send 2-segment Bangla SMS -> balance drops 5 -> 3
  await adjustSaasSmsCredits(fx.controlDb, fx.adminToken, {
    ownerAccountId: fx.owner1AccountId,
    deltaCredits: 5,
    kind: 'PURCHASE',
    note: 'Test pack',
  });

  const okSms = await fx.callOwnerApi('/api/owner/sms/send', {
    env: smsEnv,
    body: {
      mode: 'gateway',
      operationId: 'sms-op-ok-00001',
      partyName: 'Rahman Traders',
      phone: '01712345678',
      message: banglaTwoSegments,
    },
  });
  assert.equal(okSms.status, 201);
  assert.equal(gatewayFetchCalls, 1);
  const balAfterOk = fx.controlSqlite
    .prepare('SELECT COALESCE(SUM(delta_credits), 0) AS bal FROM saas_sms_ledger WHERE owner_account_id = ?')
    .get(fx.owner1AccountId);
  assert.equal(balAfterOk.bal, 3);

  // Gateway HTTP 500 failure -> auto-refunds +2 credits (balance stays 3!)
  gatewayBehavior = 'fail';
  const failSms = await fx.callOwnerApi('/api/owner/sms/send', {
    env: smsEnv,
    body: {
      mode: 'gateway',
      operationId: 'sms-op-fail-001',
      partyName: 'Rahman Traders',
      phone: '01712345678',
      message: banglaTwoSegments,
    },
  });
  assert.equal(failSms.status, 502);
  assert.equal(gatewayFetchCalls, 2);
  const balAfterFail = fx.controlSqlite
    .prepare('SELECT COALESCE(SUM(delta_credits), 0) AS bal FROM saas_sms_ledger WHERE owner_account_id = ?')
    .get(fx.owner1AccountId);
  assert.equal(balAfterFail.bal, 3, 'Failed gateway SMS must auto-refund debited segments');

  // Gateway network exception -> auto-refunds +2 credits (balance STILL 3!)
  gatewayBehavior = 'throw';
  const throwSms = await fx.callOwnerApi('/api/owner/sms/send', {
    env: smsEnv,
    body: {
      mode: 'gateway',
      operationId: 'sms-op-throw-01',
      partyName: 'Rahman Traders',
      phone: '01712345678',
      message: banglaTwoSegments,
    },
  });
  assert.ok(throwSms.status === 502 || throwSms.status === 503);
  const balAfterThrow = fx.controlSqlite
    .prepare('SELECT COALESCE(SUM(delta_credits), 0) AS bal FROM saas_sms_ledger WHERE owner_account_id = ?')
    .get(fx.owner1AccountId);
  assert.equal(balAfterThrow.bal, 3, 'Thrown gateway error must auto-refund debited segments');
});

test('M14-W2 Pre-0019 backward compatibility: OWNER_PORTAL_ENABLED=true gracefully no-ops enforcement on pre-0019 Control D1', async t => {
  const fx = await createMultiShopSaaSFixture({ apply0019: false, includeSecondShop: false, includeSecondOwner: false });
  t.after(() => fx.close());

  // Existing ERP routes continue working seamlessly when 0019 tables do not exist yet
  const catRes = await fx.callOwnerApi('/api/owner/catalog', { method: 'GET', worker: ownerRedemptionWorker });
  assert.equal(catRes.status, 200);
  const reportRes = await fx.callOwnerApi('/api/owner/reports/profit', { body: {}, worker: ownerRedemptionWorker });
  assert.equal(reportRes.status, 200);
});

test('M14-W2 Adversarial security edges: no unauth 402 oracle, cash-reconciliation/explain blocked 402, security-frozen swap 403, cross-owner downgrade 403, exhausted offer 409, switcher Staff 403 & query-string 400', async t => {
  const fx = await createMultiShopSaaSFixture({
    ownerPlan: 'PLUS',
    ownerSubStatus: 'EXPIRED',
    ownerEndsAtMs: Date.now() - 86_400_000,
  });
  t.after(() => fx.close());

  // 1. Unauthenticated caller on EXPIRED shop gets 401 (never 402 billing oracle!)
  const unauthWrite = await fx.callOwnerApi('/api/owner/catalog', {
    cookieHeader: '',
    body: { operationId: 'op-unauth-1', name: 'Probe', salePrice: 10 },
  });
  assert.equal(unauthWrite.status, 401);

  // 2. Write route /api/owner/cash-reconciliation/explain IS blocked 402, while read routes stay allowed
  const explainRes = await fx.callOwnerApi('/api/owner/cash-reconciliation/explain', {
    body: { sessionId: 'CS-1', phase: 'Closing', entryIds: [] },
  });
  assert.equal(explainRes.status, 402);
  assert.equal((await explainRes.json()).code, 'SUBSCRIPTION_EXPIRED');

  const candRes = await fx.callOwnerApi('/api/owner/cash-reconciliation/candidates', {
    body: { sessionId: 'CS-1', phase: 'Closing' },
  });
  assert.notEqual(candRes.status, 402);

  // 3. Exhausted offer code returns 409 OFFER_LIMIT_REACHED
  fx.controlSqlite.prepare(`
    INSERT INTO saas_offers(id, code, name, discount_type, discount_value, valid_from_ms, valid_to_ms, max_redemptions, redemptions_count, status, created_at_ms, updated_at_ms)
    VALUES ('offer-maxed', 'MAXED1', 'Maxed Out', 'FIXED_MINOR', 5000, ?, ?, 1, 1, 'ACTIVE', ?, ?)
  `).run(fx.now - 10_000, fx.now + 86_400_000, fx.now - 10_000, fx.now - 10_000);
  const maxedRes = await fx.callOwnerApi('/api/owner/portal/invoices', {
    body: { kind: 'PLAN_RENEWAL', planCode: 'PRO', months: 1, offerCode: 'MAXED1' },
  });
  assert.equal(maxedRes.status, 409);
  assert.equal((await maxedRes.json()).code, 'OFFER_LIMIT_REACHED');

  // 4. Cross-owner shopId in downgrade-freeze rejected 403
  const crossDown = await fx.callOwnerApi('/api/owner/portal/shops/downgrade-freeze', {
    body: { keepActiveShopIds: [fx.shopOther.shopId] },
  });
  assert.equal(crossDown.status, 403);
  assert.equal((await crossDown.json()).code, 'SHOP_OWNER_MISMATCH');

  // 5. Security-frozen shop cannot be swapped via swap-freeze (403 SHOP_SECURITY_FROZEN)
  fx.controlSqlite.prepare("UPDATE saas_shop_billing_state SET billing_state = 'PLAN_FROZEN' WHERE shop_id = ?").run(fx.shopB.shopId);
  fx.controlSqlite.prepare('UPDATE platform_shop_owner_access SET enabled = 0 WHERE shop_id = ?').run(fx.shopB.shopId);
  const secSwap = await fx.callOwnerApi('/api/owner/portal/shops/swap-freeze', {
    body: { freezeShopId: fx.shopA.shopId, unfreezeShopId: fx.shopB.shopId },
  });
  assert.equal(secSwap.status, 403);
  assert.equal((await secSwap.json()).code, 'SHOP_SECURITY_FROZEN');

  // 6. Query strings on /api/owner/auth/shops & /switch-shop -> 400; Staff session -> 403
  const qsShops = await fx.callOwnerApi('/api/owner/auth/shops?foo=1', { body: {} });
  assert.equal(qsShops.status, 400);
  const qsSwitch = await fx.callOwnerApi('/api/owner/auth/switch-shop?foo=1', { body: { shopId: fx.shopA.shopId } });
  assert.equal(qsSwitch.status, 400);

  fx.controlSqlite.prepare("UPDATE saas_subscriptions SET status = 'ACTIVE', ends_at_ms = NULL WHERE owner_account_id = ?").run(fx.owner1AccountId);
  const staff = await fx.createActivatedStaff(fx.shopA, {
    fullName: 'Switch Probe Staff',
    mobile: '01733221100',
    roleName: 'Cashier',
  });
  const staffShops = await fx.callOwnerApi('/api/owner/auth/shops', { cookieHeader: staff.cookieHeader, body: {} });
  assert.equal(staffShops.status, 403);
  const staffSwitch = await fx.callOwnerApi('/api/owner/auth/switch-shop', {
    cookieHeader: staff.cookieHeader,
    body: { shopId: fx.shopA.shopId },
  });
  assert.equal(staffSwitch.status, 403);
});

test('M14-W2-Fix (#1187) RED/GREEN: downgrade-freeze cannot unfreeze PLAN_FROZEN or keep security-frozen shops, pool-full queue respects max_shops, and 0017 recovered shops are excluded from old subject switcher', async t => {
  const fx = await createMultiShopSaaSFixture({
    ownerPlan: 'COUNTER', // max_shops = 1
    ownerSubStatus: 'ACTIVE',
    includeSecondShop: true,
    includePoolSlot02: false,
  });
  t.after(() => fx.close());

  // Set Shop A ACTIVE, Shop B PLAN_FROZEN
  fx.controlSqlite
    .prepare("UPDATE saas_shop_billing_state SET billing_state = 'PLAN_FROZEN', frozen_reason = 'Downgrade lock' WHERE shop_id = ?")
    .run(fx.shopB.shopId);

  // 1. Loophole regression: Owner tries to unfreeze Shop B via downgrade-freeze -> MUST reject 409 CANNOT_UNFREEZE_VIA_DOWNGRADE!
  const bypassRes = await fx.callOwnerApi('/api/owner/portal/shops/downgrade-freeze', {
    body: { keepActiveShopIds: [fx.shopB.shopId], targetPlanCode: 'COUNTER' },
  });
  assert.equal(bypassRes.status, 409, 'downgrade-freeze must reject unfreezing a PLAN_FROZEN shop with 409');
  const bypassBody = await bypassRes.json();
  assert.equal(bypassBody.code, 'CANNOT_UNFREEZE_VIA_DOWNGRADE');

  // Verify billing states were NOT mutated
  const stateA = fx.controlSqlite.prepare('SELECT billing_state FROM saas_shop_billing_state WHERE shop_id = ?').get(fx.shopA.shopId);
  const stateB = fx.controlSqlite.prepare('SELECT billing_state FROM saas_shop_billing_state WHERE shop_id = ?').get(fx.shopB.shopId);
  assert.equal(stateA.billing_state, 'ACTIVE');
  assert.equal(stateB.billing_state, 'PLAN_FROZEN');

  // 2. Security-frozen shop in keepActiveShopIds -> MUST reject 403 SHOP_SECURITY_FROZEN!
  fx.controlSqlite.prepare("UPDATE saas_shop_billing_state SET billing_state = 'ACTIVE' WHERE shop_id = ?").run(fx.shopB.shopId);
  fx.controlSqlite.prepare('UPDATE platform_shop_owner_access SET enabled = 0 WHERE shop_id = ?').run(fx.shopB.shopId);
  const secFreezeDown = await fx.callOwnerApi('/api/owner/portal/shops/downgrade-freeze', {
    body: { keepActiveShopIds: [fx.shopB.shopId], targetPlanCode: 'COUNTER' },
  });
  assert.equal(secFreezeDown.status, 403, 'downgrade-freeze must reject keeping a security-frozen shop active');
  assert.equal((await secFreezeDown.json()).code, 'SHOP_SECURITY_FROZEN');
  fx.controlSqlite.prepare('UPDATE platform_shop_owner_access SET enabled = 1 WHERE shop_id = ?').run(fx.shopB.shopId);

  // 3. Pool-full queue (Case B) strictly enforces active + pending <= max_shops (no unlimited queue spam!)
  fx.controlSqlite.prepare("UPDATE saas_subscriptions SET plan_code = 'PRO' WHERE owner_account_id = ?").run(fx.owner1AccountId);
  fx.controlSqlite.prepare("UPDATE saas_shop_billing_state SET billing_state = 'PLAN_FROZEN' WHERE shop_id = ?").run(fx.shopB.shopId);
  // PRO has max_shops = 2; 1 ACTIVE shop (Shop A) -> only 1 queued signup allowed, 2nd must return 402!
  const q1 = await fx.callOwnerApi('/api/owner/portal/shops/create', {
    body: { businessName: 'Queued Branch 1', businessCategory: 'Tiles & Ceramics' },
  });
  assert.equal(q1.status, 202);
  const q2 = await fx.callOwnerApi('/api/owner/portal/shops/create', {
    body: { businessName: 'Queued Branch 2 Overcap', businessCategory: 'Tiles & Ceramics' },
  });
  assert.equal(q2.status, 402, 'Pool-full self-service queue must count existing PENDING requests against max_shops');
  assert.equal((await q2.json()).code, 'PLAN_SHOP_LIMIT_REACHED');

  // 4. 0017 recovered subject exclusion: when Shop B is recovered to a new Gmail/subject,
  //    old owner subject MUST NOT see Shop B in /api/owner/auth/shops or switch into it (403 SHOP_ACCESS_DENIED)
  const recEventId = '99999999-9999-4999-8999-999999999999';
  fx.controlSqlite.prepare(`
    INSERT INTO platform_owner_recovery_events(
      event_id, shop_id, action, actor_subject, previous_gmail, new_gmail, new_security_epoch, reason, created_at_ms
    )
    VALUES (?, ?, 'RECOVER_OWNER_GMAIL', 'super-admin-w2', ?, 'recovered-new@gmail.com', 2, 'Account recovery', ?)
  `).run(recEventId, fx.shopB.shopId, fx.owner1Email, fx.now);
  fx.controlSqlite.prepare(`
    INSERT INTO platform_owner_recovery_overrides(
      shop_id, recovery_event_id, approved_email, issuer, subject, security_epoch, status, updated_at_ms
    )
    VALUES (?, ?, 'recovered-new@gmail.com', 'https://accounts.google.com', 'google-sub-recovered-new', 2, 'ACTIVE', ?)
  `).run(fx.shopB.shopId, recEventId, fx.now);

  const shopsAfterRec = await fx.callOwnerApi('/api/owner/auth/shops', { body: {} });
  assert.equal(shopsAfterRec.status, 200);
  const shopsAfterRecBody = await shopsAfterRec.json();
  assert.equal(
    shopsAfterRecBody.shops.some(s => s.shopId === fx.shopB.shopId),
    false,
    'Old superseded owner subject must NOT see recovered Shop B in /api/owner/auth/shops',
  );

  const switchRecovered = await fx.callOwnerApi('/api/owner/auth/switch-shop', {
    body: { shopId: fx.shopB.shopId },
  });
  assert.equal(switchRecovered.status, 403);
  assert.equal((await switchRecovered.json()).code, 'SHOP_ACCESS_DENIED');

  // 5. Concurrent shops/create race when 1 queue slot remains -> strictly at most 1 succeeds (202), other hits 402
  fx.controlSqlite.prepare("UPDATE saas_plans SET max_shops = 3 WHERE code = 'PRO'").run();
  // Currently 1 ACTIVE shop (Shop A) + 1 PENDING request (q1) = 2 of 3 used -> only 1 slot left!
  const [race1, race2] = await Promise.all([
    fx.callOwnerApi('/api/owner/portal/shops/create', {
      body: { businessName: 'Concurrent Branch A', businessCategory: 'Tiles & Ceramics' },
    }),
    fx.callOwnerApi('/api/owner/portal/shops/create', {
      body: { businessName: 'Concurrent Branch B', businessCategory: 'Tiles & Ceramics' },
    }),
  ]);
  const raceStatuses = [race1.status, race2.status].sort((a, b) => a - b);
  assert.deepEqual(raceStatuses, [202, 402], 'Concurrent shops/create must never exceed max_shops');
});


test('M14 Catalog Enhancements: /api/owner/portal/subscription returns Plan & Add-on descriptions with pre-0024 fallback', async (t) => {
  const fx = await createMultiShopSaaSFixture();
  t.after(() => fx.close());

  // 1. Before 0024 is applied: returns description: '' cleanly
  const preRes = await fx.callOwnerApi('/api/owner/portal/subscription', { method: 'GET' });
  assert.equal(preRes.status, 200);
  const preBody = await preRes.json();
  const prePro = preBody.data.catalog.plans.find((p) => p.code === 'PRO');
  const preSms = preBody.data.catalog.addons.find((a) => a.code === 'SMS_500');
  assert.equal(prePro?.description, '');
  assert.equal(preSms?.description, '');

  // 2. Apply 0024 and insert custom descriptions -> owner portal returns them
  const sql0024 = readFileSync('staging-migrations/platform-onboarding/0024_control_catalog_descriptions.sql', 'utf8');
  fx.controlSqlite.exec(sql0024);
  fx.controlSqlite
    .prepare(`
      INSERT INTO saas_catalog_descriptions(entity, code, description, updated_at_ms)
      VALUES ('plan', 'PRO', 'Multi-shop POS + Profit & Day Book', ?),
             ('addon', 'SMS_500', '500 instant invoice & due reminder SMS', ?)
      ON CONFLICT(entity, code) DO UPDATE SET description = excluded.description, updated_at_ms = excluded.updated_at_ms
    `)
    .run(fx.now, fx.now);

  const postRes = await fx.callOwnerApi('/api/owner/portal/subscription', { method: 'GET' });
  assert.equal(postRes.status, 200);
  const postBody = await postRes.json();
  const postPro = postBody.data.catalog.plans.find((p) => p.code === 'PRO');
  const postSms = postBody.data.catalog.addons.find((a) => a.code === 'SMS_500');
  assert.equal(postPro?.description, 'Multi-shop POS + Profit & Day Book');
  assert.equal(postSms?.description, '500 instant invoice & due reminder SMS');
});
