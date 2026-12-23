// M14-W5 RED/GREEN Acceptance & Security Suite (Issue #1180)
// Support Assisted Non-Financial Config Edit — TOTP-Protected Settings & Table Column View Only;
// Zero Financial Writes, Zero Delete Permission (even for Super Admin with valid TOTP).
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import controlCenterWorker from '../src/m03-platform-control-center-worker.js';
import multiShopOwnerWorker from '../src/m03-owner-multi-shop-worker.js';
import { loadShopBootstrapSql } from '../scripts/build-admin-control-deploy.mjs';
import { createRealD1Adapter } from './fixtures/m03-owner-real-sqlite-harness.mjs';
import { hashOpaqueSessionToken } from '../src/auth/session-token.ts';
import { PLATFORM_SESSION_COOKIE } from '../src/modules/m03-platform-signup-admin-routes.ts';
import { setPlatformShopFeatureGrant } from '../src/auth/platform-shop-entitlements.ts';
import { freezeOwnerShop } from '../src/auth/platform-owner-recovery.ts';
import {
  createSaasSupportRequest,
  startSaasSupportSession,
  endSaasSupportSession,
  listSaasSupportSessions,
} from '../src/db/m14-saas-support.ts';
import {
  TABLE_PREFERENCES_V1_KEY,
  SUPPORT_CONFIG_ALLOWED_KEYS,
  readSupportSafeConfig,
  updateSupportSafeConfig,
} from '../src/db/m14-support-config-edit.ts';
import {
  PLATFORM_SUPPORT_CONFIG_ROUTES,
} from '../src/modules/m14-platform-support-config-routes.ts';
import {
  BUSINESS_PROFILE_V1_KEY,
  DASHBOARD_LAYOUT_V1_KEY,
  INVOICE_DESIGN_V2_KEY,
} from '../src/db/m03-owner-settings.ts';
import { INVOICE_PROFILE_KEY } from '../src/modules/m09-owner-invoice-profile.ts';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const ADMIN_ORIGIN = 'https://admin.example.test';
const OWNER_ORIGIN = 'https://owner.example.test';
const TEST_TOTP_SECRET = '1234567890abcdef1234567890abcdef12345678';
const GOOGLE_ISSUER = ['https://', 'accounts', '.google.', 'com'].join('');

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

async function openSupportConfigFixture({ twoShops = false } = {}) {
  const sqlBundle = await loadShopBootstrapSql();
  const controlSqlite = new DatabaseSync(':memory:');
  controlSqlite.exec('PRAGMA foreign_keys = ON;');
  for (const rel of CONTROL_MIGRATIONS) {
    controlSqlite.exec(readFileSync(join(ROOT, rel), 'utf8'));
  }

  const now = Date.now();
  const adminToken = 'f'.repeat(64);
  const setupHash = '1'.repeat(64);
  const bindingHash = '2'.repeat(64);

  controlSqlite
    .prepare('INSERT INTO platform_setup_tickets VALUES (?,?,?,?,?,?,NULL)')
    .run(setupHash, 'n'.repeat(43), GOOGLE_ISSUER, 'super-admin-w5', now - 10_000, now + 60_000);
  controlSqlite
    .prepare('INSERT INTO platform_first_superadmin VALUES (1,?,?,?,?)')
    .run(GOOGLE_ISSUER, 'super-admin-w5', setupHash, now - 5_000);
  controlSqlite.prepare('INSERT INTO platform_admin_auth VALUES (1,1,1)').run();
  controlSqlite
    .prepare('INSERT INTO platform_login_challenges VALUES (?,?,?)')
    .run(bindingHash, 'c'.repeat(43), now + 60_000);
  controlSqlite.prepare('INSERT INTO platform_login_attempts VALUES (?,?)').run(bindingHash, now - 500);
  controlSqlite
    .prepare(`
      INSERT INTO platform_admin_sessions(token_hash, binding_hash, singleton, factor_version, otp_step, issued_at_ms, expires_at_ms)
      VALUES (?, ?, 1, 1, 1, ?, ?)
    `)
    .run(await hashOpaqueSessionToken(adminToken), bindingHash, now - 200, now + 3_600_000);

  const pool01Sqlite = new DatabaseSync(':memory:');
  pool01Sqlite.exec('PRAGMA foreign_keys = ON;');
  const pool01Db = createRealD1Adapter(pool01Sqlite);
  const pool01Id = crypto.randomUUID();

  const pool02Sqlite = twoShops ? new DatabaseSync(':memory:') : null;
  if (pool02Sqlite) pool02Sqlite.exec('PRAGMA foreign_keys = ON;');
  const pool02Db = pool02Sqlite ? createRealD1Adapter(pool02Sqlite) : null;
  const pool02Id = twoShops ? crypto.randomUUID() : null;

  const controlDb = createRealD1Adapter(controlSqlite);
  const inventory = [
    { binding: 'SHOP_POOL_01', databaseId: pool01Id },
    ...(twoShops ? [{ binding: 'SHOP_POOL_02', databaseId: pool02Id }] : []),
  ];

  const baseEnv = {
    CONTROL_DB: controlDb,
    SHOP_POOL_01: pool01Db,
    ...(twoShops ? { SHOP_POOL_02: pool02Db } : {}),
    SHOP_POOL_INVENTORY: JSON.stringify(inventory),
    SHOP_BOOTSTRAP_MIGRATION_SQL: sqlBundle,
    PLATFORM_AUTH_ORIGIN: ADMIN_ORIGIN,
    PLATFORM_AUTH_SCOPE: 'private-platform-auth',
    PLATFORM_CLIENT_ID: '123456-admin.apps.googleusercontent.com',
    PLATFORM_TOTP_SECRET: TEST_TOTP_SECRET,
    PLATFORM_FACTOR_VERSION: '1',
    PLATFORM_INGRESS: { limit: async () => ({ success: true }) },
    PLATFORM_SIGNUP_APPROVALS_ENABLED: 'true',
    PLATFORM_OWNER_RECOVERY_ENABLED: 'true',
    PLATFORM_SAAS_CONTROL_ENABLED: 'true',
    PLATFORM_HOSTED_SUPPORT_ENABLED: 'true',
    PLATFORM_HOSTED_SUPPORT_POOL_ENABLED: 'true',
    OWNER_AUTH_ORIGIN: OWNER_ORIGIN,
    D1_PROVISION_MODE: 'pool',
    EMAIL_PROVIDER: 'disabled',
  };

  const ownerSignupEnv = {
    CONTROL_DB: controlDb,
    OWNER_AUTH_ORIGIN: OWNER_ORIGIN,
    PLATFORM_AUTH_ORIGIN: ADMIN_ORIGIN,
    PLATFORM_OWNER_CLIENT_ID: '9876543210-w5.apps.googleusercontent.com',
    OWNER_INGRESS: { limit: async () => ({ success: true }) },
    OWNER_LOGIN_ENABLED: 'true',
    OWNER_PUBLIC_SIGNUP_ENABLED: 'true',
  };

  const adminCookie = `${PLATFORM_SESSION_COOKIE}=${adminToken}`;

  async function createApprovedShop(name, gmail, mobile) {
    const signupRes = await multiShopOwnerWorker.fetch(
      new Request(`${OWNER_ORIGIN}/api/owner/signup`, {
        method: 'POST',
        headers: { Origin: OWNER_ORIGIN, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          businessName: name,
          businessCategory: 'Tiles & Ceramics',
          gmail,
          mobile,
        }),
      }),
      ownerSignupEnv,
    );
    assert.equal(signupRes.status, 201);
    const { data: created } = await signupRes.json();

    const approveRes = await controlCenterWorker.fetch(
      new Request(`${ADMIN_ORIGIN}/api/platform/signups/approve`, {
        method: 'POST',
        headers: { Cookie: adminCookie, Origin: ADMIN_ORIGIN, 'Content-Type': 'application/json' },
        body: JSON.stringify({ signupId: created.signupId }),
      }),
      baseEnv,
    );
    assert.equal(approveRes.status, 200);
    return approveRes.json();
  }

  const shopA = await createApprovedShop('W5 Ceramic Studio', 'w5.owner.a@gmail.com', '01777000001');
  const shopB = twoShops
    ? await createApprovedShop('W5 Sanitary Mart', 'w5.owner.b@gmail.com', '01777000002')
    : null;

  // Complete first-owner activation for Shop A (trigger auto-creates platform_shop_owner_access enabled=1)
  const inviteHashA = 'a'.repeat(64);
  controlSqlite
    .prepare('INSERT INTO platform_owner_invitations VALUES (?,?,?,?,?,?,?)')
    .run(inviteHashA, shopA.shopId, GOOGLE_ISSUER, 'sub-w5-owner-a', 'super-admin-w5', now - 10_000, now + 60_000);
  controlSqlite
    .prepare('INSERT INTO platform_first_shop_owners VALUES (?,?,?,?,?)')
    .run(shopA.shopId, inviteHashA, GOOGLE_ISSUER, 'sub-w5-owner-a', now - 9_000);

  // Seed sensitive/financial settings rows inside Shop A D1 to verify they are NEVER leaked or modified
  pool01Sqlite
    .prepare('INSERT OR REPLACE INTO settings(key, value) VALUES (?, ?)')
    .run('Require Cash Session', 'true');
  pool01Sqlite
    .prepare('INSERT OR REPLACE INTO settings(key, value) VALUES (?, ?)')
    .run('Starting Cash', '50000');
  pool01Sqlite
    .prepare('INSERT OR REPLACE INTO settings(key, value) VALUES (?, ?)')
    .run('Tax Percent', '15');
  pool01Sqlite
    .prepare('INSERT OR REPLACE INTO settings(key, value) VALUES (?, ?)')
    .run('Shop Name', 'W5 Ceramic Studio');

  // Helper to create an Owner-approved support session for a shop
  async function createOwnerApprovedSession(shopId, ts = Date.now()) {
    const reqRes = await createSaasSupportRequest(controlDb, adminToken, {
      shopId,
      reason: 'Owner asked support to configure table column layout',
      nowMs: ts,
    });
    assert.equal(reqRes.status, 'created');
    const requestId = reqRes.request.requestId;
    // Simulate Owner approving request in /app/support
    controlSqlite
      .prepare(`
        UPDATE saas_support_access_requests
        SET status = 'APPROVED', decided_at_ms = ?, approved_until_ms = ?
        WHERE request_id = ?
      `)
      .run(ts + 500, ts + 30 * 60 * 1000, requestId);

    const startRes = await startSaasSupportSession(controlDb, adminToken, {
      shopId,
      requestId,
      overrideMode: false,
      reason: 'Owner approved assisted config setup',
      nowMs: ts + 1000,
    });
    assert.equal(startRes.status, 'started');
    return { requestId, sessionId: startRes.session.sessionId };
  }

  return {
    controlSqlite,
    controlDb,
    pool01Sqlite,
    pool01Db,
    pool02Sqlite,
    pool02Db,
    adminToken,
    baseEnv,
    shopA,
    shopB,
    createOwnerApprovedSession,
    close: () => {
      controlSqlite.close();
      pool01Sqlite.close();
      if (pool02Sqlite) pool02Sqlite.close();
    },
  };
}

async function callAdminApi(
  env,
  adminToken,
  path,
  { method = 'POST', body = undefined, origin = ADMIN_ORIGIN, cookie = true } = {},
) {
  const headers = {};
  if (cookie && adminToken) {
    headers.Cookie = `${PLATFORM_SESSION_COOKIE}=${adminToken}`;
  }
  if (origin !== null) {
    headers.Origin = origin;
  }
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }
  const req = new Request(`${ADMIN_ORIGIN}${path}`, {
    method,
    headers,
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  return controlCenterWorker.fetch(req, env, {});
}

test('M14-W5 RED/GREEN #1: static safety invariants — zero DELETE SQL in m14-support-config-edit.ts, tsconfig registered, route manifest exported', () => {
  const dbFile = join(ROOT, 'src/db/m14-support-config-edit.ts');
  const routeFile = join(ROOT, 'src/modules/m14-platform-support-config-routes.ts');
  assert.equal(existsSync(dbFile), true, 'src/db/m14-support-config-edit.ts must exist');
  assert.equal(existsSync(routeFile), true, 'src/modules/m14-platform-support-config-routes.ts must exist');

  const dbSource = readFileSync(dbFile, 'utf8');
  assert.doesNotMatch(dbSource, /\bDELETE\s+FROM\b/i, 'm14-support-config-edit.ts must contain ZERO SQL DELETE statements');
  assert.doesNotMatch(dbSource, /\bDROP\s+TABLE\b/i, 'm14-support-config-edit.ts must contain ZERO SQL DROP statements');
  assert.doesNotMatch(dbSource, /\bTRUNCATE\s+TABLE\b/i, 'm14-support-config-edit.ts must contain ZERO SQL TRUNCATE statements');

  const tsconfig = JSON.parse(readFileSync(join(ROOT, 'tsconfig.json'), 'utf8'));
  assert.equal(tsconfig.include.includes('src/db/m14-support-config-edit.ts'), true);
  assert.equal(tsconfig.include.includes('src/modules/m14-platform-support-config-routes.ts'), true);

  assert.equal(TABLE_PREFERENCES_V1_KEY, 'HisabIQ Table Preferences v1');
  assert.ok(SUPPORT_CONFIG_ALLOWED_KEYS.includes(BUSINESS_PROFILE_V1_KEY));
  assert.ok(SUPPORT_CONFIG_ALLOWED_KEYS.includes(INVOICE_PROFILE_KEY));
  assert.ok(SUPPORT_CONFIG_ALLOWED_KEYS.includes(INVOICE_DESIGN_V2_KEY));
  assert.ok(SUPPORT_CONFIG_ALLOWED_KEYS.includes(DASHBOARD_LAYOUT_V1_KEY));
  assert.ok(SUPPORT_CONFIG_ALLOWED_KEYS.includes(TABLE_PREFERENCES_V1_KEY));
  for (const scalar of ['Shop Name', 'Shop Address', 'Shop Phone', 'Receipt Footer', 'Invoice Footer', 'Language', 'Theme']) {
    assert.ok(SUPPORT_CONFIG_ALLOWED_KEYS.includes(scalar), `Missing allowed display scalar: ${scalar}`);
  }
  assert.ok(PLATFORM_SUPPORT_CONFIG_ROUTES.includes('/api/platform/saas/support/config/read'));
  assert.ok(PLATFORM_SUPPORT_CONFIG_ROUTES.includes('/api/platform/saas/support/config/update'));
  assert.ok(PLATFORM_SUPPORT_CONFIG_ROUTES.includes('/api/platform/saas/support/config/delete'));
});

test('M14-W5 RED/GREEN #2: OWNER_APPROVED read/update allowlisted non-financial configs, premium entitlement gating, audit log & financial row preservation', async () => {
  const fx = await openSupportConfigFixture();
  try {
    const baseMs = Math.floor(Date.now() / 30_000) * 30_000 + 4_000;
    const { sessionId } = await fx.createOwnerApprovedSession(fx.shopA.shopId, baseMs - 60_000);

    // 1. HTTP /read returns ONLY allowlisted keys — NEVER leaks financial settings rows
    const readRes = await callAdminApi(fx.baseEnv, fx.adminToken, '/api/platform/saas/support/config/read', {
      body: { shopId: fx.shopA.shopId, sessionId },
    });
    assert.equal(readRes.status, 200);
    assert.equal(readRes.headers.get('Cache-Control'), 'no-store');
    assert.match(readRes.headers.get('Content-Security-Policy') || '', /default-src 'none'/);
    const readJson = await readRes.json();
    assert.equal(readJson.status, 'ok');
    assert.equal(readJson.accessMode, 'OWNER_APPROVED');
    assert.equal(readJson.ownerVisible, true);
    assert.equal(readJson.configs['Shop Name'], 'W5 Ceramic Studio');
    assert.equal(Object.hasOwn(readJson.configs, 'Require Cash Session'), false, 'Must NEVER expose financial settings');
    assert.equal(Object.hasOwn(readJson.configs, 'Starting Cash'), false, 'Must NEVER expose financial settings');
    assert.equal(Object.hasOwn(readJson.configs, 'Tax Percent'), false, 'Must NEVER expose financial settings');
    assert.ok(Array.isArray(readJson.allowedKeys) && readJson.allowedKeys.includes(TABLE_PREFERENCES_V1_KEY));

    // 2. HTTP /update saves HisabIQ Table Preferences v1 with live 6-digit TOTP + reason
    const liveTotp = await generateTotpCode(TEST_TOTP_SECRET, Date.now());
    const tablePrefsPayload = {
      version: 1,
      tables: {
        sales: {
          visibleColumns: { invoice: true, customer: true, profit: false, due: true },
          columnOrder: ['invoice', 'customer', 'total', 'paid', 'due'],
          density: 'compact',
          compactMode: true,
        },
        products: {
          visibleColumns: { product: true, stock: true, purchase: false, selling: true },
          density: 'comfortable',
          compactMode: false,
        },
      },
    };
    const updateHttp = await callAdminApi(fx.baseEnv, fx.adminToken, '/api/platform/saas/support/config/update', {
      body: {
        shopId: fx.shopA.shopId,
        sessionId,
        configKey: TABLE_PREFERENCES_V1_KEY,
        value: tablePrefsPayload,
        reason: 'Configured compact sales & products column visibility per owner call',
        totpCode: liveTotp,
        operationId: crypto.randomUUID(),
      },
    });
    assert.equal(updateHttp.status, 200);
    const updateJson = await updateHttp.json();
    assert.equal(updateJson.status, 'updated');
    assert.equal(updateJson.configKey, TABLE_PREFERENCES_V1_KEY);
    assert.ok(typeof updateJson.auditId === 'string' && updateJson.auditId.length === 36);

    // Verify persisted inside Shop A D1 settings table
    const storedPrefs = fx.pool01Sqlite
      .prepare('SELECT value FROM settings WHERE key = ?')
      .get(TABLE_PREFERENCES_V1_KEY);
    assert.ok(storedPrefs && typeof storedPrefs.value === 'string');
    const parsedPrefs = JSON.parse(storedPrefs.value);
    assert.equal(parsedPrefs.version, 1);
    assert.equal(parsedPrefs.tables.sales.compactMode, true);
    assert.equal(parsedPrefs.tables.sales.visibleColumns.profit, false);

    // Verify immutable saas_audit_log entry recorded in Control D1
    const auditRow = fx.controlSqlite
      .prepare("SELECT * FROM saas_audit_log WHERE id = ? AND action = 'SUPPORT_CONFIG_EDIT'")
      .get(updateJson.auditId);
    assert.ok(auditRow, 'Immutable SUPPORT_CONFIG_EDIT audit row must exist');
    assert.equal(auditRow.shop_id, fx.shopA.shopId);
    assert.equal(auditRow.actor_id, 'super-admin-w5');
    const auditDetails = JSON.parse(auditRow.details_json);
    assert.equal(auditDetails.configKey, TABLE_PREFERENCES_V1_KEY);
    assert.equal(auditDetails.sessionId, sessionId);
    assert.equal(auditDetails.accessMode, 'OWNER_APPROVED');
    assert.equal(auditDetails.ownerVisible, true);
    assert.equal(typeof auditDetails.beforeHash, 'string');
    assert.equal(typeof auditDetails.afterSummary, 'string');
    assert.equal(Number.isSafeInteger(auditDetails.totpOtpStep), true);

    // 3. Sequential TOTP-step updates for Dashboard Layout, Business Profile, Receipt Footer, Invoice Studio, Invoice Design v2
    const stepBase = Math.floor(Date.now() / 30_000) * 30_000 + 35_000;
    const dashRes = await updateSupportSafeConfig(fx.baseEnv, fx.adminToken, {
      shopId: fx.shopA.shopId,
      sessionId,
      configKey: DASHBOARD_LAYOUT_V1_KEY,
      value: [
        { id: 'today-sales', visible: true },
        { id: 'receivable', visible: true },
        { id: 'low-stock', visible: false },
      ],
      reason: 'Hidden low-stock card on owner dashboard per request',
      totpCode: await generateTotpCode(TEST_TOTP_SECRET, stepBase),
      nowMs: stepBase,
    });
    assert.equal(dashRes.status, 'updated');

    const profileRes = await updateSupportSafeConfig(fx.baseEnv, fx.adminToken, {
      shopId: fx.shopA.shopId,
      sessionId,
      configKey: BUSINESS_PROFILE_V1_KEY,
      value: {
        businessCategory: 'Hardware & Sanitary',
        products: { defaultUnit: 'Pcs', allocation: 'FIFO', serial: 'Off' },
      },
      reason: 'Adjusted business display profile category for shop',
      totpCode: await generateTotpCode(TEST_TOTP_SECRET, stepBase + 30_000),
      nowMs: stepBase + 30_000,
    });
    assert.equal(profileRes.status, 'updated');
    assert.equal(JSON.parse(fx.pool01Sqlite.prepare('SELECT value FROM settings WHERE key = ?').get(BUSINESS_PROFILE_V1_KEY).value).businessCategory, 'Hardware & Sanitary');

    const footerRes = await updateSupportSafeConfig(fx.baseEnv, fx.adminToken, {
      shopId: fx.shopA.shopId,
      sessionId,
      configKey: 'Receipt Footer',
      value: 'Thank you for shopping at W5 Ceramic Studio!',
      reason: 'Updated receipt footer greeting message for owner',
      totpCode: await generateTotpCode(TEST_TOTP_SECRET, stepBase + 60_000),
      nowMs: stepBase + 60_000,
    });
    assert.equal(footerRes.status, 'updated');
    assert.equal(fx.pool01Sqlite.prepare('SELECT value FROM settings WHERE key = ?').get('Receipt Footer').value, 'Thank you for shopping at W5 Ceramic Studio!');

    // Standard Invoice Studio succeeds without premium grant
    const studioStdRes = await updateSupportSafeConfig(fx.baseEnv, fx.adminToken, {
      shopId: fx.shopA.shopId,
      sessionId,
      configKey: INVOICE_PROFILE_KEY,
      value: {
        template: 'Standard',
        paper: '80 mm',
        language: 'English + বাংলা',
        checks: {
          business: true, customer: true, sku: true, discount: true,
          payments: true, due: true, words: false, signature: true, warranty: false,
        },
      },
      reason: 'Switched thermal printer paper width to 80mm',
      totpCode: await generateTotpCode(TEST_TOTP_SECRET, stepBase + 90_000),
      nowMs: stepBase + 90_000,
    });
    assert.equal(studioStdRes.status, 'updated');

    // Premium Invoice Design v2 MUST be denied (403) when invoices.premium is NOT granted!
    const premiumDesignPayload = {
      design: 'modern',
      paper: 'pad',
      lang: 'mixed',
      accent: '#1d4ed8',
      padOffset: 35,
      footer: 'Premium pad footer',
      content: {
        logo: true, businessInfo: true, customer: true, phone: true, address: true,
        sku: true, discount: true, payments: true, due: true, amountWords: true,
        signatures: true, serial: false, warranty: false, servedBy: true, terms: true,
      },
    };
    const premiumDenied = await updateSupportSafeConfig(fx.baseEnv, fx.adminToken, {
      shopId: fx.shopA.shopId,
      sessionId,
      configKey: INVOICE_DESIGN_V2_KEY,
      value: premiumDesignPayload,
      reason: 'Attempting premium invoice design without grant',
      totpCode: await generateTotpCode(TEST_TOTP_SECRET, stepBase + 120_000),
      nowMs: stepBase + 120_000,
    });
    assert.equal(premiumDenied.status, 'forbidden');
    assert.equal(premiumDenied.code, 'PREMIUM_INVOICE_ENTITLEMENT_REQUIRED');

    // Grant invoices.premium -> now Invoice Design v2 premium edit succeeds!
    const grantRes = await setPlatformShopFeatureGrant(fx.controlDb, fx.adminToken, {
      shopId: fx.shopA.shopId,
      featureKey: 'invoices.premium',
      enabled: true,
      grantType: 'GRANT',
      reason: 'Granted premium invoices for W5 test',
    });
    assert.equal(grantRes.status, 'granted');

    const premiumAllowed = await updateSupportSafeConfig(fx.baseEnv, fx.adminToken, {
      shopId: fx.shopA.shopId,
      sessionId,
      configKey: INVOICE_DESIGN_V2_KEY,
      value: premiumDesignPayload,
      reason: 'Applied granted modern Business Pad invoice design',
      totpCode: await generateTotpCode(TEST_TOTP_SECRET, stepBase + 150_000),
      nowMs: stepBase + 150_000,
    });
    assert.equal(premiumAllowed.status, 'updated');

    // Verify financial settings inside Shop A D1 were NEVER touched
    assert.equal(fx.pool01Sqlite.prepare('SELECT value FROM settings WHERE key = ?').get('Require Cash Session').value, 'true');
    assert.equal(fx.pool01Sqlite.prepare('SELECT value FROM settings WHERE key = ?').get('Starting Cash').value, '50000');
    assert.equal(fx.pool01Sqlite.prepare('SELECT value FROM settings WHERE key = ?').get('Tax Percent').value, '15');
  } finally {
    fx.close();
  }
});

test('M14-W5 RED/GREEN #3: SUPER_ADMIN_TOTP_OVERRIDE works on security-frozen shop, rejects reusing override TOTP step, hides from ownerVisible', async () => {
  const fx = await openSupportConfigFixture();
  try {
    const t0 = Math.floor(Date.now() / 30_000) * 30_000 + 2_000;
    const { sessionId: ownerSessionId } = await fx.createOwnerApprovedSession(fx.shopA.shopId, t0 - 60_000);

    // Freeze Shop A
    const freezeRes = await freezeOwnerShop(fx.controlDb, fx.adminToken, {
      shopId: fx.shopA.shopId,
      reason: 'Security freeze during investigation',
    });
    assert.equal(freezeRes.status, 'frozen');

    // Owner-approved support session MUST be blocked on security-frozen shop
    const blockedRead = await readSupportSafeConfig(fx.baseEnv, fx.adminToken, {
      shopId: fx.shopA.shopId,
      sessionId: ownerSessionId,
      nowMs: t0,
    });
    assert.equal(blockedRead.status, 'conflict');
    assert.equal(blockedRead.code, 'SHOP_SECURITY_FROZEN');

    // Start SUPER_ADMIN_TOTP_OVERRIDE session at step S0
    const overrideCode = await generateTotpCode(TEST_TOTP_SECRET, t0);
    const overrideStart = await startSaasSupportSession(fx.controlDb, fx.adminToken, {
      shopId: fx.shopA.shopId,
      overrideMode: true,
      totpCode: overrideCode,
      reason: 'Emergency frozen shop display banner adjustment',
      env: fx.baseEnv,
      nowMs: t0,
    });
    assert.equal(overrideStart.status, 'started');
    const overrideSessionId = overrideStart.session.sessionId;

    // Read works on frozen shop with TOTP override session
    const readFrozen = await readSupportSafeConfig(fx.baseEnv, fx.adminToken, {
      shopId: fx.shopA.shopId,
      sessionId: overrideSessionId,
      nowMs: t0 + 1_000,
    });
    assert.equal(readFrozen.status, 'ok');
    assert.equal(readFrozen.accessMode, 'SUPER_ADMIN_TOTP_OVERRIDE');
    assert.equal(readFrozen.ownerVisible, false);

    // Reusing the SAME TOTP step S0 that started the override session MUST fail with TOTP_CODE_REPLAYED!
    const replayStartStep = await updateSupportSafeConfig(fx.baseEnv, fx.adminToken, {
      shopId: fx.shopA.shopId,
      sessionId: overrideSessionId,
      configKey: 'Receipt Footer',
      value: 'Should not commit on replayed override step',
      reason: 'Attempt to reuse override start TOTP code',
      totpCode: overrideCode,
      nowMs: t0 + 2_000,
    });
    assert.equal(replayStartStep.status, 'totp-denied');
    assert.equal(replayStartStep.code, 'TOTP_CODE_REPLAYED');

    // Next 30s step S0 + 1 SUCCEEDS even on the security-frozen shop, with ownerVisible = false in saas_audit_log
    const t1 = t0 + 30_000;
    const nextCode = await generateTotpCode(TEST_TOTP_SECRET, t1);
    const frozenUpdate = await updateSupportSafeConfig(fx.baseEnv, fx.adminToken, {
      shopId: fx.shopA.shopId,
      sessionId: overrideSessionId,
      configKey: 'Theme',
      value: 'dark',
      reason: 'Emergency safe display theme update on frozen shop',
      totpCode: nextCode,
      nowMs: t1,
    });
    assert.equal(frozenUpdate.status, 'updated');
    assert.equal(fx.pool01Sqlite.prepare('SELECT value FROM settings WHERE key = ?').get('Theme').value, 'dark');

    const auditRow = fx.controlSqlite
      .prepare('SELECT details_json FROM saas_audit_log WHERE id = ?')
      .get(frozenUpdate.auditId);
    const details = JSON.parse(auditRow.details_json);
    assert.equal(details.accessMode, 'SUPER_ADMIN_TOTP_OVERRIDE');
    assert.equal(details.ownerVisible, false);
  } finally {
    fx.close();
  }
});

test('M14-W5 RED/GREEN #4: HARD 403 SUPPORT_FINANCIAL_OR_DELETE_FORBIDDEN wall — even for Super Admin with valid cookie + active session + live TOTP', async () => {
  const fx = await openSupportConfigFixture();
  try {
    const { sessionId } = await fx.createOwnerApprovedSession(fx.shopA.shopId, Date.now() - 5_000);
    const liveTotp = await generateTotpCode(TEST_TOTP_SECRET, Date.now());

    const forbiddenKeys = [
      'Require Cash Session',
      'Starting Cash',
      'Staff Delete Window',
      'Freedom Mode',
      'Tax Rate',
      'Opening Balance',
      'sales',
      'purchases',
      'finance',
      'delete',
      'returns',
      'cash',
      'bank',
      'ledger',
      'stock',
      'parties',
      'payments',
      'expenses',
      'users',
      'roles',
    ];

    for (const forbiddenKey of forbiddenKeys) {
      const res = await callAdminApi(fx.baseEnv, fx.adminToken, '/api/platform/saas/support/config/update', {
        body: {
          shopId: fx.shopA.shopId,
          sessionId,
          configKey: forbiddenKey,
          value: 'false',
          reason: `Testing hard block on forbidden key ${forbiddenKey}`,
          totpCode: liveTotp,
        },
      });
      assert.equal(res.status, 403, `Expected 403 for forbidden key "${forbiddenKey}", got ${res.status}`);
      const json = await res.json();
      assert.equal(
        json.code,
        'SUPPORT_FINANCIAL_OR_DELETE_FORBIDDEN',
        `Expected SUPPORT_FINANCIAL_OR_DELETE_FORBIDDEN for "${forbiddenKey}", got ${json.code}`,
      );
    }

    // Passing action: 'delete' even alongside an allowlisted configKey MUST return 403 SUPPORT_FINANCIAL_OR_DELETE_FORBIDDEN
    for (const badAction of ['delete', 'remove', 'void', 'purge', 'reset']) {
      const actionRes = await callAdminApi(fx.baseEnv, fx.adminToken, '/api/platform/saas/support/config/update', {
        body: {
          shopId: fx.shopA.shopId,
          sessionId,
          action: badAction,
          configKey: 'Receipt Footer',
          value: 'Attempted destructive action',
          reason: `Testing destructive action=${badAction}`,
          totpCode: liveTotp,
        },
      });
      assert.equal(actionRes.status, 403, `Expected 403 for action=${badAction}`);
      assert.equal((await actionRes.json()).code, 'SUPPORT_FINANCIAL_OR_DELETE_FORBIDDEN');
    }

    // Unknown non-financial non-allowlisted key returns 403 SUPPORT_NON_FINANCIAL_ONLY
    const unknownKeyRes = await callAdminApi(fx.baseEnv, fx.adminToken, '/api/platform/saas/support/config/update', {
      body: {
        shopId: fx.shopA.shopId,
        sessionId,
        configKey: 'Arbitrary Unlisted Preference',
        value: 'abc',
        reason: 'Testing unlisted key denial',
        totpCode: liveTotp,
      },
    });
    assert.equal(unknownKeyRes.status, 403);
    assert.equal((await unknownKeyRes.json()).code, 'SUPPORT_NON_FINANCIAL_ONLY');

    // Hard fail-closed endpoints: /config/delete, DELETE /config/update, /config/financial, POST/DELETE /api/platform/support/erp/*
    const deleteEndpoint = await callAdminApi(fx.baseEnv, fx.adminToken, '/api/platform/saas/support/config/delete', {
      method: 'POST',
      body: { shopId: fx.shopA.shopId, sessionId, configKey: 'Receipt Footer', totpCode: liveTotp },
    });
    assert.equal(deleteEndpoint.status, 403);
    assert.equal((await deleteEndpoint.json()).code, 'SUPPORT_FINANCIAL_OR_DELETE_FORBIDDEN');

    const httpDeleteUpdate = await callAdminApi(fx.baseEnv, fx.adminToken, '/api/platform/saas/support/config/update', {
      method: 'DELETE',
    });
    assert.equal(httpDeleteUpdate.status, 403);
    assert.equal((await httpDeleteUpdate.json()).code, 'SUPPORT_FINANCIAL_OR_DELETE_FORBIDDEN');

    const httpDeleteAny = await callAdminApi(fx.baseEnv, fx.adminToken, '/api/platform/saas/support/config/settings', {
      method: 'DELETE',
    });
    assert.equal(httpDeleteAny.status, 403);
    assert.equal((await httpDeleteAny.json()).code, 'SUPPORT_FINANCIAL_OR_DELETE_FORBIDDEN');

    const financialEndpoint = await callAdminApi(fx.baseEnv, fx.adminToken, '/api/platform/saas/support/config/financial', {
      method: 'POST',
      body: { shopId: fx.shopA.shopId, sessionId, totpCode: liveTotp },
    });
    assert.equal(financialEndpoint.status, 403);
    assert.equal((await financialEndpoint.json()).code, 'SUPPORT_FINANCIAL_OR_DELETE_FORBIDDEN');

    const erpSalesPost = await callAdminApi(fx.baseEnv, fx.adminToken, '/api/platform/support/erp/sales', {
      method: 'POST',
      body: { shopId: fx.shopA.shopId, amount: 100 },
    });
    assert.equal(erpSalesPost.status, 403);
    assert.equal((await erpSalesPost.json()).code, 'SUPPORT_FINANCIAL_OR_DELETE_FORBIDDEN');

    const erpSalesDelete = await callAdminApi(fx.baseEnv, fx.adminToken, '/api/platform/support/erp/sales', {
      method: 'DELETE',
    });
    assert.equal(erpSalesDelete.status, 403);
    assert.equal((await erpSalesDelete.json()).code, 'SUPPORT_FINANCIAL_OR_DELETE_FORBIDDEN');

    // Confirm ZERO Shop A D1 financial rows were modified or deleted
    assert.equal(fx.pool01Sqlite.prepare('SELECT value FROM settings WHERE key = ?').get('Require Cash Session').value, 'true');
    assert.equal(fx.pool01Sqlite.prepare('SELECT value FROM settings WHERE key = ?').get('Starting Cash').value, '50000');
  } finally {
    fx.close();
  }
});

test('M14-W5 RED/GREEN #5: TOTP wrong code, same-step replay (403) and >5 attempts/60s rate limit (429)', async () => {
  const fx = await openSupportConfigFixture();
  try {
    const { sessionId } = await fx.createOwnerApprovedSession(fx.shopA.shopId, Date.now() - 5_000);

    // 1. Missing / wrong TOTP -> 403
    const missingTotp = await callAdminApi(fx.baseEnv, fx.adminToken, '/api/platform/saas/support/config/update', {
      body: {
        shopId: fx.shopA.shopId,
        sessionId,
        configKey: 'Language',
        value: 'bn',
        reason: 'Switching language without TOTP code',
      },
    });
    assert.equal(missingTotp.status, 403);

    const wrongTotp = await callAdminApi(fx.baseEnv, fx.adminToken, '/api/platform/saas/support/config/update', {
      body: {
        shopId: fx.shopA.shopId,
        sessionId,
        configKey: 'Language',
        value: 'bn',
        reason: 'Switching language with wrong TOTP code',
        totpCode: '000000',
      },
    });
    assert.equal(wrongTotp.status, 403);

    // 2. Valid TOTP succeeds once, immediate replay with exact same 30s step fails with 403 TOTP_CODE_REPLAYED
    const liveTotp = await generateTotpCode(TEST_TOTP_SECRET, Date.now());
    const first = await callAdminApi(fx.baseEnv, fx.adminToken, '/api/platform/saas/support/config/update', {
      body: {
        shopId: fx.shopA.shopId,
        sessionId,
        configKey: 'Language',
        value: 'bn',
        reason: 'Switching language to Bangla for owner',
        totpCode: liveTotp,
      },
    });
    assert.equal(first.status, 200);

    const replay = await callAdminApi(fx.baseEnv, fx.adminToken, '/api/platform/saas/support/config/update', {
      body: {
        shopId: fx.shopA.shopId,
        sessionId,
        configKey: 'Language',
        value: 'en',
        reason: 'Replaying the exact same TOTP code immediately',
        totpCode: liveTotp,
      },
    });
    assert.equal(replay.status, 403);
    assert.equal((await replay.json()).code, 'TOTP_CODE_REPLAYED');

    // 3. >5 attempts within 60s -> HTTP 429 TOTP_RATE_LIMITED (we already made 4 attempts above: missing/wrong/first/replay)
    // Make enough attempts to exceed 5 in the 60s window
    let got429 = false;
    for (let i = 0; i < 4; i++) {
      const res = await callAdminApi(fx.baseEnv, fx.adminToken, '/api/platform/saas/support/config/update', {
        body: {
          shopId: fx.shopA.shopId,
          sessionId,
          configKey: 'Theme',
          value: 'light',
          reason: `Throttling attempt number ${i + 1}`,
          totpCode: '999999',
        },
      });
      if (res.status === 429) {
        got429 = true;
        break;
      }
      assert.equal(res.status, 403);
    }
    assert.equal(got429, true, 'Must enforce 429 rate limit after 5 TOTP attempts within 60s');
  } finally {
    fx.close();
  }
});

test('M14-W5 RED/GREEN #6: expired/ended/revoked session, cross-shop sessionId mismatch, swapped shop_identity, forged nowMs & transport guards', async () => {
  const fx = await openSupportConfigFixture({ twoShops: true });
  try {
    const now = Date.now();
    const { requestId, sessionId } = await fx.createOwnerApprovedSession(fx.shopA.shopId, now - 5_000);
    const liveTotp = await generateTotpCode(TEST_TOTP_SECRET, Date.now());

    // 1. Cross-shop sessionId mismatch (Shop A session used against Shop B) -> 403
    const crossShopRead = await callAdminApi(fx.baseEnv, fx.adminToken, '/api/platform/saas/support/config/read', {
      body: { shopId: fx.shopB.shopId, sessionId },
    });
    assert.equal(crossShopRead.status, 403);
    assert.equal((await crossShopRead.json()).code, 'SUPPORT_SESSION_SHOP_MISMATCH');

    const crossShopWrite = await callAdminApi(fx.baseEnv, fx.adminToken, '/api/platform/saas/support/config/update', {
      body: {
        shopId: fx.shopB.shopId,
        sessionId,
        configKey: 'Theme',
        value: 'dark',
        reason: 'Cross-shop sessionId attack attempt',
        totpCode: liveTotp,
      },
    });
    assert.equal(crossShopWrite.status, 403);
    assert.equal((await crossShopWrite.json()).code, 'SUPPORT_SESSION_SHOP_MISMATCH');

    // 2. Transport guards: flag off (404), query string (400), bad origin (403), unauthenticated (401)
    const flagOff = await callAdminApi(
      { ...fx.baseEnv, PLATFORM_SAAS_CONTROL_ENABLED: 'false' },
      fx.adminToken,
      '/api/platform/saas/support/config/read',
      { body: { shopId: fx.shopA.shopId, sessionId } },
    );
    assert.equal(flagOff.status, 404);

    const queryErr = await callAdminApi(
      fx.baseEnv,
      fx.adminToken,
      `/api/platform/saas/support/config/read?shopId=${fx.shopA.shopId}`,
      { body: { shopId: fx.shopA.shopId, sessionId } },
    );
    assert.equal(queryErr.status, 400);

    const badOrigin = await callAdminApi(fx.baseEnv, fx.adminToken, '/api/platform/saas/support/config/read', {
      body: { shopId: fx.shopA.shopId, sessionId },
      origin: 'https://evil.example.test',
    });
    assert.equal(badOrigin.status, 403);

    const unauth = await callAdminApi(fx.baseEnv, fx.adminToken, '/api/platform/saas/support/config/read', {
      body: { shopId: fx.shopA.shopId, sessionId },
      cookie: false,
    });
    assert.equal(unauth.status, 401);

    // 3. Invalid Table Preferences payload (oversized >8KB, unknown table, non-boolean column, prototype key) -> 400
    const badTable = await callAdminApi(fx.baseEnv, fx.adminToken, '/api/platform/saas/support/config/update', {
      body: {
        shopId: fx.shopA.shopId,
        sessionId,
        configKey: TABLE_PREFERENCES_V1_KEY,
        value: { version: 1, tables: { secret_admin_table: { compactMode: true } } },
        reason: 'Testing unknown table ID rejection',
        totpCode: liveTotp,
      },
    });
    assert.equal(badTable.status, 400);

    const badColType = await callAdminApi(fx.baseEnv, fx.adminToken, '/api/platform/saas/support/config/update', {
      body: {
        shopId: fx.shopA.shopId,
        sessionId,
        configKey: TABLE_PREFERENCES_V1_KEY,
        value: { version: 1, tables: { sales: { visibleColumns: { invoice: 'yes' } } } },
        reason: 'Testing non-boolean visibleColumns rejection',
        totpCode: liveTotp,
      },
    });
    assert.equal(badColType.status, 400);

    // Oversized >8KB Table Preferences payload -> 400
    const bigTables = {};
    for (const tid of ['sales', 'products', 'purchases', 'parties', 'customers', 'suppliers', 'vendors', 'returns', 'expenses', 'daybook']) {
      const cols = {};
      const order = [];
      for (let i = 0; i < 40; i++) {
        const colName = `col_${tid}_${String(i).padStart(2, '0')}_padding_name`;
        cols[colName] = true;
        order.push(colName);
      }
      bigTables[tid] = { visibleColumns: cols, columnOrder: order, density: 'comfortable', compactMode: false };
    }
    const oversizedPrefs = await callAdminApi(fx.baseEnv, fx.adminToken, '/api/platform/saas/support/config/update', {
      body: {
        shopId: fx.shopA.shopId,
        sessionId,
        configKey: TABLE_PREFERENCES_V1_KEY,
        value: { version: 1, tables: bigTables },
        reason: 'Testing >8KB table preferences rejection',
        totpCode: liveTotp,
      },
    });
    assert.ok(oversizedPrefs.status === 400 || oversizedPrefs.status === 413, `Expected 400/413 for oversized table prefs, got ${oversizedPrefs.status}`);

    // Short audit reason (<8 chars) -> 400
    const shortReason = await callAdminApi(fx.baseEnv, fx.adminToken, '/api/platform/saas/support/config/update', {
      body: {
        shopId: fx.shopA.shopId,
        sessionId,
        configKey: 'Theme',
        value: 'dark',
        reason: 'short',
        totpCode: liveTotp,
      },
    });
    assert.equal(shortReason.status, 400);

    // Invoice Studio v1 premium template without invoices.premium grant -> 403 PREMIUM_INVOICE_ENTITLEMENT_REQUIRED
    const premiumStudioDenied = await callAdminApi(fx.baseEnv, fx.adminToken, '/api/platform/saas/support/config/update', {
      body: {
        shopId: fx.shopA.shopId,
        sessionId,
        configKey: INVOICE_PROFILE_KEY,
        value: {
          template: 'Classic',
          paper: 'Business Pad',
          language: 'English + বাংলা',
          checks: {
            business: true, customer: true, sku: true, discount: true,
            payments: true, due: true, words: true, signature: true, warranty: true,
          },
        },
        reason: 'Attempting premium Invoice Studio Classic without grant',
        totpCode: liveTotp,
      },
    });
    assert.equal(premiumStudioDenied.status, 403);
    assert.equal((await premiumStudioDenied.json()).code, 'PREMIUM_INVOICE_ENTITLEMENT_REQUIRED');

    // Non-existent sessionId -> 403 SUPPORT_SESSION_REQUIRED
    const missingSess = await callAdminApi(fx.baseEnv, fx.adminToken, '/api/platform/saas/support/config/read', {
      body: { shopId: fx.shopA.shopId, sessionId: crypto.randomUUID() },
    });
    assert.equal(missingSess.status, 403);
    assert.equal((await missingSess.json()).code, 'SUPPORT_SESSION_REQUIRED');

    // 4. Swapped physical shop_identity inside Shop A D1 -> fails closed 403, ZERO writes!
    const origId = fx.pool01Sqlite
      .prepare('SELECT shop_id, database_id, database_marker FROM shop_identity WHERE singleton = 1')
      .get();
    fx.pool01Sqlite.exec('PRAGMA ignore_check_constraints = ON;');
    // Drop immutability triggers temporarily in test DB only to simulate a misbound/swapped physical DB
    const triggers = fx.pool01Sqlite
      .prepare("SELECT name FROM sqlite_master WHERE type = 'trigger' AND tbl_name = 'shop_identity'")
      .all();
    for (const tr of triggers) {
      fx.pool01Sqlite.exec(`DROP TRIGGER IF EXISTS "${tr.name}"`);
    }
    fx.pool01Sqlite
      .prepare('UPDATE shop_identity SET shop_id = ? WHERE singleton = 1')
      .run(fx.shopB.shopId);

    const swappedRead = await callAdminApi(fx.baseEnv, fx.adminToken, '/api/platform/saas/support/config/read', {
      body: { shopId: fx.shopA.shopId, sessionId },
    });
    assert.equal(swappedRead.status, 403);
    assert.equal((await swappedRead.json()).code, 'SHOP_SCOPE_VERIFICATION_FAILED');

    const swappedWrite = await callAdminApi(fx.baseEnv, fx.adminToken, '/api/platform/saas/support/config/update', {
      body: {
        shopId: fx.shopA.shopId,
        sessionId,
        configKey: 'Receipt Footer',
        value: 'Must NEVER write to swapped D1',
        reason: 'Testing physical shop_identity guard',
        totpCode: liveTotp,
      },
    });
    assert.equal(swappedWrite.status, 403);
    assert.equal((await swappedWrite.json()).code, 'SHOP_SCOPE_VERIFICATION_FAILED');
    assert.equal(
      fx.pool01Sqlite.prepare('SELECT value FROM settings WHERE key = ?').get('Receipt Footer'),
      undefined,
      'Swapped shop_identity must NEVER mutate Shop D1',
    );

    // Restore original shop_identity
    fx.pool01Sqlite
      .prepare('UPDATE shop_identity SET shop_id = ? WHERE singleton = 1')
      .run(origId.shop_id);

    // 5. Revoked owner-approved request -> 409 SUPPORT_REQUEST_REVOKED
    fx.controlSqlite
      .prepare("UPDATE saas_support_access_requests SET status = 'REVOKED', revoked_at_ms = ? WHERE request_id = ?")
      .run(Date.now(), requestId);
    const revokedRes = await callAdminApi(fx.baseEnv, fx.adminToken, '/api/platform/saas/support/config/read', {
      body: { shopId: fx.shopA.shopId, sessionId },
    });
    assert.equal(revokedRes.status, 409);
    assert.equal((await revokedRes.json()).code, 'SUPPORT_REQUEST_REVOKED');

    // Restore request so we can test expiry & forged client nowMs
    fx.controlSqlite
      .prepare("UPDATE saas_support_access_requests SET status = 'CONSUMED', revoked_at_ms = NULL WHERE request_id = ?")
      .run(requestId);

    // 6. Expired support session + forged client body.nowMs MUST still fail (server Date.now() authoritative)
    const pastStart = Date.now() - 2_000_000;
    fx.controlSqlite
      .prepare('UPDATE saas_support_sessions SET started_at_ms = ?, expires_at_ms = ?, max_expires_at_ms = ? WHERE session_id = ?')
      .run(pastStart, pastStart + 600_000, pastStart + 3_600_000, sessionId);

    const forgedNowMsRes = await callAdminApi(fx.baseEnv, fx.adminToken, '/api/platform/saas/support/config/read', {
      body: {
        shopId: fx.shopA.shopId,
        sessionId,
        nowMs: pastStart + 10_000, // forged clock attempting to resurrect expired session
      },
    });
    assert.equal(forgedNowMsRes.status, 409, 'Client-supplied body.nowMs must be ignored');
    assert.equal((await forgedNowMsRes.json()).code, 'SUPPORT_SESSION_INACTIVE');

    // 7. Ended support session -> 409 SUPPORT_SESSION_INACTIVE
    const { sessionId: session2 } = await fx.createOwnerApprovedSession(fx.shopA.shopId, Date.now() - 2_000);
    const ended = await endSaasSupportSession(fx.controlDb, fx.adminToken, {
      sessionId: session2,
      reason: 'Closing support session',
    });
    assert.equal(ended.status, 'ended');
    const afterEndRes = await callAdminApi(fx.baseEnv, fx.adminToken, '/api/platform/saas/support/config/read', {
      body: { shopId: fx.shopA.shopId, sessionId: session2 },
    });
    assert.equal(afterEndRes.status, 409);
    assert.equal((await afterEndRes.json()).code, 'SUPPORT_SESSION_INACTIVE');
  } finally {
    fx.close();
  }
});

test('M14-W5 RED/GREEN #7: Admin UI API client exports readSupportSafeConfig & updateSupportSafeConfig with zero query strings', async () => {
  const apiClient = await import('../frontend/hisabiq-ui/src/admin-control/adminApi.ts');
  assert.equal(typeof apiClient.readSupportSafeConfig, 'function');
  assert.equal(typeof apiClient.updateSupportSafeConfig, 'function');

  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({
      url: String(url),
      method: init?.method || 'GET',
      credentials: init?.credentials,
      cache: init?.cache,
      body: init?.body ? JSON.parse(String(init.body)) : null,
    });
    return new Response(JSON.stringify({ status: 'ok', configs: {}, allowedKeys: [] }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  };

  await apiClient.readSupportSafeConfig(
    '11111111-1111-4111-8111-111111111111',
    '22222222-2222-4222-8222-222222222222',
    { fetchImpl },
  );
  await apiClient.updateSupportSafeConfig(
    {
      shopId: '11111111-1111-4111-8111-111111111111',
      sessionId: '22222222-2222-4222-8222-222222222222',
      configKey: 'Receipt Footer',
      value: 'Thank you!',
      reason: 'Owner requested footer update',
      totpCode: '123456',
    },
    { fetchImpl },
  );

  assert.equal(calls.length, 2);
  for (const call of calls) {
    assert.equal(call.url.includes('?'), false);
    assert.equal(call.method, 'POST');
    assert.equal(call.credentials, 'same-origin');
    assert.equal(call.cache, 'no-store');
  }
  assert.equal(calls[0].url, '/api/platform/saas/support/config/read');
  assert.equal(calls[1].url, '/api/platform/saas/support/config/update');
  assert.equal(calls[1].body.configKey, 'Receipt Footer');
  assert.equal(calls[1].body.totpCode, '123456');
});

test('M14-W5 Rebuild-1 Blocking #1: Cross-surface TOTP anti-replay across config/update, override start, concurrent race, and login otp_step', async () => {
  const fx = await openSupportConfigFixture();
  try {
    const baseMs = Math.floor(Date.now() / 30_000) * 30_000 + 5_000;
    const { sessionId } = await fx.createOwnerApprovedSession(fx.shopA.shopId, baseMs - 60_000);

    // (a) config/update with step S succeeds -> immediately calling startSaasSupportSession(overrideMode: true) with SAME step S MUST FAIL!
    const step1Ms = baseMs;
    const code1 = await generateTotpCode(TEST_TOTP_SECRET, step1Ms);
    const upd1 = await updateSupportSafeConfig(fx.baseEnv, fx.adminToken, {
      shopId: fx.shopA.shopId,
      sessionId,
      configKey: 'Theme',
      value: 'dark',
      reason: 'Cross-surface TOTP step S config edit',
      totpCode: code1,
      nowMs: step1Ms,
    });
    assert.equal(upd1.status, 'updated');

    const crossSurfaceOverride = await startSaasSupportSession(fx.controlDb, fx.adminToken, {
      shopId: fx.shopA.shopId,
      overrideMode: true,
      totpCode: code1,
      reason: 'Attempting to replay config-edit TOTP step S on override start',
      env: fx.baseEnv,
      nowMs: step1Ms + 1_000,
    });
    assert.equal(crossSurfaceOverride.status, 'totp-denied', 'Replaying config/update TOTP step on override start must fail');
    assert.equal(crossSurfaceOverride.code, 'TOTP_CODE_REPLAYED');

    // CRITICAL rebuild-2 invariant: denied replay MUST leave ZERO phantom override sessions or events in Control D1!
    const phantomSessionsAfterA = fx.controlSqlite
      .prepare("SELECT session_id FROM saas_support_sessions WHERE access_mode = 'SUPER_ADMIN_TOTP_OVERRIDE'")
      .all();
    assert.equal(
      phantomSessionsAfterA.length,
      0,
      `Denied override replay must commit 0 SUPER_ADMIN_TOTP_OVERRIDE rows, found ${phantomSessionsAfterA.length}`,
    );
    const phantomEventsAfterA = fx.controlSqlite
      .prepare('SELECT event_id FROM saas_support_session_events WHERE owner_visible = 0')
      .all();
    assert.equal(
      phantomEventsAfterA.length,
      0,
      `Denied override replay must commit 0 hidden support session events, found ${phantomEventsAfterA.length}`,
    );
    const listedAfterA = await listSaasSupportSessions(fx.controlDb, fx.adminToken, {
      shopId: fx.shopA.shopId,
      activeOnly: true,
      nowMs: step1Ms + 1_000,
    });
    assert.equal(listedAfterA.status, 'ok');
    assert.equal(
      listedAfterA.sessions.filter((s) => s.accessMode === 'SUPER_ADMIN_TOTP_OVERRIDE').length,
      0,
      'listSaasSupportSessions must NOT return any phantom SUPER_ADMIN_TOTP_OVERRIDE session',
    );

    // (b) Concurrent cross-surface race on next step S+1 allows AT MOST ONE winner AND zero phantom rows for the loser
    const step2Ms = baseMs + 30_000;
    const code2 = await generateTotpCode(TEST_TOTP_SECRET, step2Ms);
    const [raceUpd, raceOverride] = await Promise.all([
      updateSupportSafeConfig(fx.baseEnv, fx.adminToken, {
        shopId: fx.shopA.shopId,
        sessionId,
        configKey: 'Language',
        value: 'bn',
        reason: 'Concurrent cross-surface race config edit',
        totpCode: code2,
        nowMs: step2Ms,
      }),
      startSaasSupportSession(fx.controlDb, fx.adminToken, {
        shopId: fx.shopA.shopId,
        overrideMode: true,
        totpCode: code2,
        reason: 'Concurrent cross-surface race override start',
        env: fx.baseEnv,
        nowMs: step2Ms,
      }),
    ]);
    const winners = [raceUpd.status === 'updated', raceOverride.status === 'started'].filter(Boolean);
    const losers = [raceUpd, raceOverride].filter((r) => r.status !== 'updated' && r.status !== 'started');
    assert.equal(winners.length, 1, `Concurrent cross-surface race must have exactly 1 winner, got ${JSON.stringify({ raceUpd, raceOverride })}`);
    assert.equal(losers.length, 1);
    assert.equal(losers[0].status, 'totp-denied');
    assert.equal(losers[0].code, 'TOTP_CODE_REPLAYED');

    const expectedOverridesAfterB = raceOverride.status === 'started' ? 1 : 0;
    const overrideRowsAfterB = fx.controlSqlite
      .prepare("SELECT session_id FROM saas_support_sessions WHERE access_mode = 'SUPER_ADMIN_TOTP_OVERRIDE'")
      .all();
    assert.equal(
      overrideRowsAfterB.length,
      expectedOverridesAfterB,
      `Concurrent race loser must not commit a phantom override session (expected ${expectedOverridesAfterB}, got ${overrideRowsAfterB.length})`,
    );
    const hiddenEventsAfterB = fx.controlSqlite
      .prepare('SELECT event_id FROM saas_support_session_events WHERE owner_visible = 0')
      .all();
    assert.equal(
      hiddenEventsAfterB.length,
      expectedOverridesAfterB,
      `Concurrent race loser must not commit a phantom hidden session event (expected ${expectedOverridesAfterB}, got ${hiddenEventsAfterB.length})`,
    );
    if (raceUpd.status !== 'updated') {
      assert.equal(
        fx.pool01Sqlite.prepare('SELECT value FROM settings WHERE key = ?').get('Language'),
        undefined,
        'Concurrent race losing config/update must not write Shop D1',
      );
    }

    // (c) Reverse direction: override start succeeds at step S+2 -> replaying SAME step S+2 on config/update MUST fail with ZERO Shop D1 write and ZERO SUPPORT_CONFIG_EDIT audit row
    const stepReverseMs = baseMs + 60_000;
    const codeReverse = await generateTotpCode(TEST_TOTP_SECRET, stepReverseMs);
    const revOverride = await startSaasSupportSession(fx.controlDb, fx.adminToken, {
      shopId: fx.shopA.shopId,
      overrideMode: true,
      totpCode: codeReverse,
      reason: 'Reverse-direction override start at step S+2',
      env: fx.baseEnv,
      nowMs: stepReverseMs,
    });
    assert.equal(revOverride.status, 'started');

    const configEditsBeforeRev = fx.controlSqlite
      .prepare("SELECT COUNT(*) AS n FROM saas_audit_log WHERE action = 'SUPPORT_CONFIG_EDIT'")
      .get().n;
    const revConfigReplay = await updateSupportSafeConfig(fx.baseEnv, fx.adminToken, {
      shopId: fx.shopA.shopId,
      sessionId: revOverride.session.sessionId,
      configKey: 'Shop Phone',
      value: '01700000000',
      reason: 'Attempting reverse replay of override step S+2 on config/update',
      totpCode: codeReverse,
      nowMs: stepReverseMs + 1_000,
    });
    assert.equal(revConfigReplay.status, 'totp-denied');
    assert.equal(revConfigReplay.code, 'TOTP_CODE_REPLAYED');
    assert.equal(
      fx.pool01Sqlite.prepare('SELECT value FROM settings WHERE key = ?').get('Shop Phone'),
      undefined,
      'Denied reverse replay must NOT mutate Shop D1 settings',
    );
    assert.equal(
      fx.controlSqlite.prepare("SELECT COUNT(*) AS n FROM saas_audit_log WHERE action = 'SUPPORT_CONFIG_EDIT'").get().n,
      configEditsBeforeRev,
      'Denied reverse replay must NOT commit a SUPPORT_CONFIG_EDIT audit row',
    );

    // (d) Replaying the login session's platform_admin_sessions.otp_step MUST fail on BOTH config/update and override start with ZERO phantom rows!
    const step3Ms = baseMs + 90_000;
    const step3 = Math.floor(step3Ms / 30_000);
    const code3 = await generateTotpCode(TEST_TOTP_SECRET, step3Ms);
    fx.controlSqlite
      .prepare('UPDATE platform_admin_sessions SET otp_step = ? WHERE singleton = 1')
      .run(step3);

    const overrideCountBeforeD = fx.controlSqlite
      .prepare("SELECT COUNT(*) AS n FROM saas_support_sessions WHERE access_mode = 'SUPER_ADMIN_TOTP_OVERRIDE'")
      .get().n;

    const loginReplayUpd = await updateSupportSafeConfig(fx.baseEnv, fx.adminToken, {
      shopId: fx.shopA.shopId,
      sessionId,
      configKey: 'Receipt Footer',
      value: 'Should fail on login otp_step replay',
      reason: 'Replaying admin login otp_step on config edit',
      totpCode: code3,
      nowMs: step3Ms,
    });
    assert.equal(loginReplayUpd.status, 'totp-denied', 'Replaying login otp_step on config/update must fail');
    assert.equal(loginReplayUpd.code, 'TOTP_CODE_REPLAYED');

    const loginReplayOverride = await startSaasSupportSession(fx.controlDb, fx.adminToken, {
      shopId: fx.shopA.shopId,
      overrideMode: true,
      totpCode: code3,
      reason: 'Replaying admin login otp_step on override start',
      env: fx.baseEnv,
      nowMs: step3Ms + 1_000,
    });
    assert.equal(loginReplayOverride.status, 'totp-denied', 'Replaying login otp_step on override start must fail');
    assert.equal(loginReplayOverride.code, 'TOTP_CODE_REPLAYED');
    assert.equal(
      fx.controlSqlite
        .prepare("SELECT COUNT(*) AS n FROM saas_support_sessions WHERE access_mode = 'SUPER_ADMIN_TOTP_OVERRIDE'")
        .get().n,
      overrideCountBeforeD,
      'Denied login otp_step replay on override start must commit 0 phantom sessions',
    );
  } finally {
    fx.close();
  }
});

test('M14-W5 Rebuild-1 Blocking #2: invoices.premium entitlement fails CLOSED (403) on transient sqlite_master / D1 error', async () => {
  const fx = await openSupportConfigFixture();
  try {
    const baseMs = Math.floor(Date.now() / 30_000) * 30_000 + 5_000;
    const { sessionId } = await fx.createOwnerApprovedSession(fx.shopA.shopId, baseMs - 60_000);

    // Wrap CONTROL_DB to fail on sqlite_master lookup (forces readShopEntitlementsFromControlDb -> { tableReady: false, premiumInvoiceUnlocked: false })
    const flakyControlDb = {
      prepare(sql) {
        if (/sqlite_master/i.test(sql)) {
          return {
            bind() { return this; },
            async first() { throw new Error('Simulated transient D1 sqlite_master timeout'); },
            async all() { throw new Error('Simulated transient D1 sqlite_master timeout'); },
            async run() { throw new Error('Simulated transient D1 sqlite_master timeout'); },
          };
        }
        return fx.controlDb.prepare(sql);
      },
      batch: (stmts) => fx.controlDb.batch(stmts),
    };
    const flakyEnv = { ...fx.baseEnv, CONTROL_DB: flakyControlDb };

    const code = await generateTotpCode(TEST_TOTP_SECRET, baseMs);
    const resDesign = await updateSupportSafeConfig(flakyEnv, fx.adminToken, {
      shopId: fx.shopA.shopId,
      sessionId,
      configKey: INVOICE_DESIGN_V2_KEY,
      value: {
        design: 'modern',
        paper: 'pad',
        lang: 'mixed',
        accent: '#ff0000',
        padOffset: 30,
        footer: 'Should fail closed',
        content: {
          logo: true, businessInfo: true, customer: true, phone: true, address: true,
          sku: true, discount: true, payments: true, due: true, amountWords: true,
          signatures: true, serial: false, warranty: false, servedBy: true, terms: true,
        },
      },
      reason: 'Testing fail-closed premium invoice check on D1 error',
      totpCode: code,
      nowMs: baseMs,
    });
    assert.equal(resDesign.status, 'forbidden', 'Premium Invoice Design v2 must fail CLOSED when tableReady=false');
    assert.equal(resDesign.code, 'PREMIUM_INVOICE_ENTITLEMENT_REQUIRED');
    assert.equal(
      fx.pool01Sqlite.prepare('SELECT value FROM settings WHERE key = ?').get(INVOICE_DESIGN_V2_KEY),
      undefined,
      'Zero Shop D1 writes allowed when premium check fails closed',
    );
  } finally {
    fx.close();
  }
});

test('M14-W5 Rebuild-1 Blocking #3: Shop D1 write error returns clean 503 and writes compensating SUPPORT_CONFIG_EDIT_FAILED audit row', async () => {
  const fx = await openSupportConfigFixture();
  try {
    const { sessionId } = await fx.createOwnerApprovedSession(fx.shopA.shopId, Date.now() - 10_000);
    const liveTotp = await generateTotpCode(TEST_TOTP_SECRET, Date.now());

    // Wrap SHOP_POOL_01 so physical shop_identity read succeeds, but INSERT INTO settings throws
    const failingShopDb = {
      prepare(sql) {
        if (/INSERT\s+INTO\s+settings/i.test(sql)) {
          return {
            bind() { return this; },
            async first() { throw new Error('Simulated Shop D1 write outage'); },
            async all() { throw new Error('Simulated Shop D1 write outage'); },
            async run() { throw new Error('Simulated Shop D1 write outage'); },
          };
        }
        return fx.pool01Db.prepare(sql);
      },
      batch: (stmts) => fx.pool01Db.batch(stmts),
    };
    const failingEnv = { ...fx.baseEnv, SHOP_POOL_01: failingShopDb };

    const res = await callAdminApi(failingEnv, fx.adminToken, '/api/platform/saas/support/config/update', {
      body: {
        shopId: fx.shopA.shopId,
        sessionId,
        configKey: 'Receipt Footer',
        value: 'Should record compensating failure audit',
        reason: 'Testing Shop D1 write outage compensation audit',
        totpCode: liveTotp,
      },
    });
    assert.equal(res.status, 503);
    const json = await res.json();
    assert.equal(json.code, 'SHOP_CONFIG_WRITE_FAILED');

    const origAudit = fx.controlSqlite
      .prepare("SELECT id FROM saas_audit_log WHERE shop_id = ? AND action = 'SUPPORT_CONFIG_EDIT' ORDER BY created_at_ms DESC LIMIT 1")
      .get(fx.shopA.shopId);
    assert.ok(origAudit?.id, 'Original SUPPORT_CONFIG_EDIT audit row exists');

    const compAudit = fx.controlSqlite
      .prepare("SELECT * FROM saas_audit_log WHERE shop_id = ? AND action = 'SUPPORT_CONFIG_EDIT_FAILED' ORDER BY created_at_ms DESC LIMIT 1")
      .get(fx.shopA.shopId);
    assert.ok(compAudit, 'Compensating SUPPORT_CONFIG_EDIT_FAILED audit row MUST be written on Shop D1 failure');
    const details = JSON.parse(compAudit.details_json);
    assert.equal(details.originalAuditId, origAudit.id);
    assert.equal(details.configKey, 'Receipt Footer');
    assert.equal(details.failureReason, 'SHOP_D1_WRITE_ERROR');
  } finally {
    fx.close();
  }
});

test('M14-W5 Rebuild-1 Blocking #4: Admin UI safe-config hydration & merge helpers preserve non-preset tables, columnOrder, warranty/expiry, and custom dashboard order', async () => {
  const apiClient = await import('../frontend/hisabiq-ui/src/admin-control/adminApi.ts');
  assert.equal(typeof apiClient.hydrateTablePreferencesForEditor, 'function');
  assert.equal(typeof apiClient.hydrateDashboardLayoutForEditor, 'function');
  assert.equal(typeof apiClient.hydrateBusinessProfileForEditor, 'function');

  // 1. Table preferences: preserve custom columnOrder AND non-preset tables (customers, daybook, reports)
  const loadedTablePrefs = {
    version: 1,
    tables: {
      sales: {
        visibleColumns: { invoice: true, customer: true, profit: false },
        columnOrder: ['invoice', 'due', 'paid', 'total', 'customer'],
        density: 'compact',
        compactMode: true,
      },
      customers: {
        visibleColumns: { name: true, phone: true, due: false },
        columnOrder: ['name', 'phone', 'due'],
        density: 'spacious',
        compactMode: false,
      },
      daybook: {
        density: 'compact',
        compactMode: true,
      },
    },
  };
  const hydratedTables = apiClient.hydrateTablePreferencesForEditor(loadedTablePrefs);
  assert.deepEqual(hydratedTables.sales.columnOrder, ['invoice', 'due', 'paid', 'total', 'customer']);
  assert.deepEqual(hydratedTables.customers.columnOrder, ['name', 'phone', 'due']);
  assert.equal(hydratedTables.customers.density, 'spacious');
  assert.equal(hydratedTables.customers.visibleColumns.due, false);
  assert.equal(hydratedTables.daybook.compactMode, true);

  // 2. Dashboard layout: preserve exact custom widget ordering ['dues', 'today-sales', 'cash'] at front
  const loadedDash = [
    { id: 'dues', visible: true },
    { id: 'today-sales', visible: true },
    { id: 'cash', visible: false },
  ];
  const hydratedDash = apiClient.hydrateDashboardLayoutForEditor(loadedDash);
  assert.deepEqual(hydratedDash.slice(0, 3).map((w) => w.id), ['dues', 'today-sales', 'cash']);
  assert.equal(hydratedDash[2].visible, false);

  // 3. Business profile: preserve warranty, warrantyMonths, expiry, expiryDays
  const loadedProf = {
    version: 1,
    businessCategory: 'Electronics & Mobile',
    products: {
      defaultUnit: 'Pcs',
      allocation: 'FIFO',
      serial: 'Required',
      warranty: true,
      warrantyMonths: 24,
      expiry: true,
      expiryDays: 45,
      tileByDefault: false,
    },
  };
  const hydratedProf = apiClient.hydrateBusinessProfileForEditor(loadedProf);
  assert.equal(hydratedProf.warranty, true);
  assert.equal(hydratedProf.warrantyMonths, 24);
  assert.equal(hydratedProf.expiry, true);
  assert.equal(hydratedProf.expiryDays, 45);
});

test('M14-W5 Rebuild-1 Hygiene #5: snake_case & kebab-case financial/delete keys and actions return 403 SUPPORT_FINANCIAL_OR_DELETE_FORBIDDEN', async () => {
  const fx = await openSupportConfigFixture();
  try {
    const { sessionId } = await fx.createOwnerApprovedSession(fx.shopA.shopId, Date.now() - 5_000);
    const liveTotp = await generateTotpCode(TEST_TOTP_SECRET, Date.now());

    for (const snakeKey of [
      'cash_session',
      'tax_rate',
      'delete_sale',
      'opening_balance',
      'vat_percent',
      'gst_rate',
      'inventory_adjust',
      'invoice_journal',
      'account_balance',
      'staff-delete-window',
    ]) {
      const res = await callAdminApi(fx.baseEnv, fx.adminToken, '/api/platform/saas/support/config/update', {
        body: {
          shopId: fx.shopA.shopId,
          sessionId,
          configKey: snakeKey,
          value: '0',
          reason: `Testing snake_case financial/delete key ${snakeKey}`,
          totpCode: liveTotp,
        },
      });
      assert.equal(res.status, 403, `Expected 403 for ${snakeKey}`);
      const json = await res.json();
      assert.equal(
        json.code,
        'SUPPORT_FINANCIAL_OR_DELETE_FORBIDDEN',
        `Expected SUPPORT_FINANCIAL_OR_DELETE_FORBIDDEN for "${snakeKey}", got ${json.code}`,
      );
    }

    // Snake-case destructive action alongside allowlisted key MUST return 403 SUPPORT_FINANCIAL_OR_DELETE_FORBIDDEN
    const snakeActionRes = await callAdminApi(fx.baseEnv, fx.adminToken, '/api/platform/saas/support/config/update', {
      body: {
        shopId: fx.shopA.shopId,
        sessionId,
        configKey: 'Theme',
        value: 'dark',
        action: 'delete_sale',
        reason: 'Testing snake_case destructive action probe',
        totpCode: liveTotp,
      },
    });
    assert.equal(snakeActionRes.status, 403);
    assert.equal((await snakeActionRes.json()).code, 'SUPPORT_FINANCIAL_OR_DELETE_FORBIDDEN');
  } finally {
    fx.close();
  }
});
