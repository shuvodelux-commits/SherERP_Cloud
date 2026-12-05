import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { createRealD1Adapter, openRealOwnerShopDb } from './fixtures/m03-owner-real-sqlite-harness.mjs';
import { hashOpaqueSessionToken } from '../src/auth/session-token.js';
import {
  listPlatformShopFeatureGrants,
  PREMIUM_INVOICE_FEATURE,
  readShopEntitlementsFromControlDb,
  setPlatformShopFeatureGrant,
} from '../src/auth/platform-shop-entitlements.js';
import {
  PLATFORM_SESSION_COOKIE,
  registerPlatformSignupAdminRoutes,
} from '../src/modules/m03-platform-signup-admin-routes.js';
import { registerOwnerSettingsRoutes } from '../src/modules/m09-owner-settings-routes.js';
import { registerOwnerInvoiceProfileRoutes } from '../src/modules/m09-owner-invoice-profile-routes.js';
import { defaultInvoiceProfile } from '../src/modules/m09-owner-invoice-profile.js';
import { CONTROL_D1_MIGRATIONS } from '../scripts/portable-account-config.mjs';

async function openControlDbWithShop() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec('PRAGMA foreign_keys = ON;');
  const files = [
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
    'staging-migrations/platform-onboarding/0015_platform_shop_feature_grants.sql',
  ];
  for (const file of files) {
    sqlite.exec(readFileSync(file, 'utf8'));
  }
  // Idempotent re-apply of 0015
  sqlite.exec(readFileSync('staging-migrations/platform-onboarding/0015_platform_shop_feature_grants.sql', 'utf8'));

  const now = Date.now();
  const adminToken = 'd'.repeat(64);
  const setupHash = '5'.repeat(64);
  const bindingHash = '6'.repeat(64);
  sqlite.prepare('INSERT INTO platform_setup_tickets VALUES (?,?,?,?,?,?,NULL)')
    .run(setupHash, 'n'.repeat(43), 'https://accounts.google.com', 'super-admin-p6', now - 10_000, now + 60_000);
  sqlite.prepare('INSERT INTO platform_first_superadmin VALUES (1,?,?,?,?)')
    .run('https://accounts.google.com', 'super-admin-p6', setupHash, now - 5000);
  sqlite.prepare('INSERT INTO platform_admin_auth VALUES (1,1,1)').run();
  sqlite.prepare('INSERT INTO platform_login_challenges VALUES (?,?,?)')
    .run(bindingHash, 'c'.repeat(43), now + 60_000);
  sqlite.prepare('INSERT INTO platform_login_attempts VALUES (?,?)').run(bindingHash, now - 500);
  sqlite.prepare(`
    INSERT INTO platform_admin_sessions(token_hash, binding_hash, singleton, factor_version, otp_step, issued_at_ms, expires_at_ms)
    VALUES (?, ?, 1, 1, 1, ?, ?)
  `).run(await hashOpaqueSessionToken(adminToken), bindingHash, now - 200, now + 3_600_000);

  const shopId = crypto.randomUUID();
  sqlite.prepare('INSERT INTO platform_shop_reservations VALUES (?,?,?,?,?)')
    .run(shopId, crypto.randomUUID(), 'Kathmahal Tiles', 'super-admin-p6', now - 5000);

  const controlDb = createRealD1Adapter(sqlite);
  return { sqlite, controlDb, adminToken, shopId, close: () => sqlite.close() };
}

test('Control D1 0015: Super Admin grant/revoke invoices.premium, expiry enforcement, immutable audit triggers & portable config', async () => {
  assert.ok(
    CONTROL_D1_MIGRATIONS.some(m => m.path.endsWith('0015_platform_shop_feature_grants.sql')),
    '0015 migration must be registered in CONTROL_D1_MIGRATIONS',
  );

  const h = await openControlDbWithShop();
  try {
    const now = Date.now();

    // Default fail-closed: locked before grant
    const initial = await readShopEntitlementsFromControlDb(h.controlDb, h.shopId, { nowMs: now });
    assert.equal(initial.tableReady, true);
    assert.equal(initial.premiumInvoiceUnlocked, false);

    // Unauthorized token denied
    const denied = await setPlatformShopFeatureGrant(h.controlDb, 'bad-token', {
      shopId: h.shopId,
      enabled: true,
    });
    assert.equal(denied.status, 'denied');

    // Grant 30-day TRIAL
    const granted = await setPlatformShopFeatureGrant(h.controlDb, h.adminToken, {
      shopId: h.shopId,
      featureKey: PREMIUM_INVOICE_FEATURE,
      enabled: true,
      grantType: 'TRIAL',
      days: 30,
      reason: 'Customer requested Classic invoice trial',
      nowMs: now,
    });
    assert.equal(granted.status, 'granted');
    assert.equal(granted.enabled, true);
    assert.equal(granted.businessName, 'Kathmahal Tiles');
    assert.ok(granted.expiresAtMs > now);

    // Active before expiry
    const active = await readShopEntitlementsFromControlDb(h.controlDb, h.shopId, { nowMs: now + 1000 });
    assert.equal(active.premiumInvoiceUnlocked, true);
    assert.equal(active.grantType, 'TRIAL');

    // Automatically locked after expiry
    const expired = await readShopEntitlementsFromControlDb(h.controlDb, h.shopId, { nowMs: granted.expiresAtMs + 1 });
    assert.equal(expired.premiumInvoiceUnlocked, false);

    // Upgrade to lifetime GRANT
    const lifetime = await setPlatformShopFeatureGrant(h.controlDb, h.adminToken, {
      shopId: h.shopId,
      enabled: true,
      grantType: 'GRANT',
      days: null,
      reason: 'Lifetime premium unlock',
      nowMs: now + 2000,
    });
    assert.equal(lifetime.status, 'granted');
    assert.equal(lifetime.expiresAtMs, null);
    assert.equal((await readShopEntitlementsFromControlDb(h.controlDb, h.shopId, { nowMs: now + 999_999_999 })).premiumInvoiceUnlocked, true);

    // Revoke grant
    const revoked = await setPlatformShopFeatureGrant(h.controlDb, h.adminToken, {
      shopId: h.shopId,
      enabled: false,
      reason: 'Downgraded to Free',
      nowMs: now + 3000,
    });
    assert.equal(revoked.status, 'revoked');
    assert.equal((await readShopEntitlementsFromControlDb(h.controlDb, h.shopId, { nowMs: now + 4000 })).premiumInvoiceUnlocked, false);

    // List grants + audit trail (3 immutable events: GRANT, GRANT, REVOKE)
    const listed = await listPlatformShopFeatureGrants(h.controlDb, h.adminToken, { shopId: h.shopId });
    assert.equal(listed.status, 'ok');
    assert.equal(listed.grants.length, 1);
    assert.equal(listed.grants[0].active, false);
    assert.equal(listed.events.length, 3);

    // Audit log is immutable (triggers reject UPDATE and DELETE)
    assert.throws(() => h.sqlite.exec("UPDATE platform_shop_feature_grant_events SET reason='tampered'"), /immutable/i);
    assert.throws(() => h.sqlite.exec('DELETE FROM platform_shop_feature_grant_events'), /immutable/i);
  } finally {
    h.close();
  }
});

test('Control Center HTTP routes & Owner invoice routes enforce Premium Invoice permission grant end-to-end', async () => {
  const control = await openControlDbWithShop();
  const shop = await openRealOwnerShopDb();
  try {
    // Re-point control shop reservation to match shop.scope.shopId
    control.sqlite.prepare('INSERT INTO platform_shop_reservations VALUES (?,?,?,?,?)')
      .run(shop.scope.shopId, crypto.randomUUID(), 'Kathmahal Shop', 'super-admin-p6', Date.now() - 1000);

    const adminApp = new Hono();
    registerPlatformSignupAdminRoutes(adminApp);
    const adminEnv = {
      CONTROL_DB: control.controlDb,
      PLATFORM_SIGNUP_APPROVALS_ENABLED: 'true',
      PLATFORM_OWNER_RECOVERY_ENABLED: 'true',
    };

    // 1. /control HTML includes Premium Invoice Unlock panel
    const htmlRes = await adminApp.request('https://admin.example.test/control', {
      headers: { Cookie: `${PLATFORM_SESSION_COOKIE}=${control.adminToken}` },
    }, adminEnv);
    assert.equal(htmlRes.status, 200);
    const html = await htmlRes.text();
    assert.match(html, /Premium Invoice Unlock \(Permission Grant\)/);
    assert.match(html, /grant-premium-invoice-btn/);
    assert.match(html, /revoke-premium-invoice-btn/);

    // 2. Owner routes before grant: GET invoice-design reports locked, POST Classic returns 403, POST Standard succeeds
    const ownerApp = new Hono();
    const ownerEnv = {
      CONTROL_DB: control.controlDb,
      OWNER_SETTINGS_ENABLED: 'true',
      OWNER_INVOICE_PROFILE_ENABLED: 'true',
      OWNER_WRITE_GRANTS_ENABLED: 'true',
    };
    const ownerCtx = async () => ({ scope: shop.scope, token: shop.token, ownerSubject: shop.ownerSubject });
    registerOwnerSettingsRoutes(ownerApp, {
      protectLogin: async (_c, next) => next(),
      limitBody: async (_c, next) => next(),
      limitLogoBody: async (_c, next) => next(),
      currentOwnerContext: ownerCtx,
    });
    registerOwnerInvoiceProfileRoutes(ownerApp, {
      protectLogin: async (_c, next) => next(),
      limitBody: async (_c, next) => next(),
      currentOwnerContext: ownerCtx,
    });

    const beforeDesign = await ownerApp.request('https://owner.example.test/api/owner/settings/invoice-design', {}, ownerEnv);
    assert.equal(beforeDesign.status, 200);
    const beforeBody = await beforeDesign.json();
    assert.equal(beforeBody.data.entitlements.premiumInvoiceUnlocked, false);

    const lockedSave = await ownerApp.request('https://owner.example.test/api/owner/invoice-profile', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        expectedRevision: null,
        profile: { ...defaultInvoiceProfile(), template: 'Classic' },
      }),
    }, ownerEnv);
    assert.equal(lockedSave.status, 403);

    const lockedPadSave = await ownerApp.request('https://owner.example.test/api/owner/invoice-profile', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        expectedRevision: null,
        profile: { ...defaultInvoiceProfile(), paper: 'Business Pad' },
      }),
    }, ownerEnv);
    assert.equal(lockedPadSave.status, 403);

    // 3. Super Admin unlocks invoices.premium via Control Center API
    const grantRes = await adminApp.request('https://admin.example.test/api/platform/shops/feature-grants/set', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: `${PLATFORM_SESSION_COOKIE}=${control.adminToken}`,
      },
      body: JSON.stringify({
        shopId: shop.scope.shopId,
        featureKey: 'invoices.premium',
        enabled: true,
        grantType: 'GRANT',
        reason: 'Approved by owner',
      }),
    }, adminEnv);
    assert.equal(grantRes.status, 200);

    // 4. Owner routes after grant: GET invoice-design reports unlocked, POST Classic + Business Pad succeeds (200)
    const afterDesign = await ownerApp.request('https://owner.example.test/api/owner/settings/invoice-design', {}, ownerEnv);
    assert.equal(afterDesign.status, 200);
    const afterBody = await afterDesign.json();
    assert.equal(afterBody.data.entitlements.premiumInvoiceUnlocked, true);

    const unlockedSave = await ownerApp.request('https://owner.example.test/api/owner/invoice-profile', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        expectedRevision: null,
        profile: { ...defaultInvoiceProfile(), template: 'Classic', paper: 'Business Pad' },
      }),
    }, ownerEnv);
    assert.equal(unlockedSave.status, 200);
    const unlockedBody = await unlockedSave.json();
    assert.equal(unlockedBody.data.profile.template, 'Classic');
    assert.equal(unlockedBody.data.profile.paper, 'Business Pad');
  } finally {
    control.close();
    shop.close();
  }
});

test('hisabiq_ui Invoice Unification: duplicate magic/invoice removed and Settings renders only hisabiq_ui DocumentDesignSettings', () => {
  assert.equal(
    existsSync(new URL('../frontend/hisabiq-ui/src/settings/magic/invoice', import.meta.url)),
    false,
    'Duplicate settings/magic/invoice directory must be removed',
  );

  const settingsPage = readFileSync(
    new URL('../frontend/hisabiq-ui/src/settings/TenantSettingsPage.tsx', import.meta.url),
    'utf8',
  );
  const connectedSettings = readFileSync(
    new URL('../frontend/hisabiq-ui/src/integration/ConnectedSettingsWorkspace.tsx', import.meta.url),
    'utf8',
  );
  const docDesign = readFileSync(
    new URL('../frontend/hisabiq-ui/src/settings/DocumentDesignSettings.tsx', import.meta.url),
    'utf8',
  );
  const saasSeeds = readFileSync(
    new URL('../frontend/hisabiq-ui/src/magic-saas/data/saasSeeds.ts', import.meta.url),
    'utf8',
  );

  assert.doesNotMatch(settingsPage, /magic\/invoice\/InvoiceStudio/);
  assert.doesNotMatch(connectedSettings, /magic\/invoice\/InvoiceStudio/);
  assert.match(settingsPage, /data-settings-hisabiq-invoices-page/);

  // Only HisabIQ's 3 real templates exist; no Modern/Elegant/Bold Magic Patterns stubs
  assert.match(docDesign, /template:\s*"Standard"/);
  assert.match(docDesign, /template:\s*"Classic"/);
  assert.match(docDesign, /template:\s*"Compact"/);
  assert.doesNotMatch(docDesign, /Magic Patterns design/);
  assert.match(docDesign, /uploadSherErpInvoiceLogo/);
  assert.match(docDesign, /removeSherErpInvoiceLogo/);
  assert.match(docDesign, /premiumInvoiceUnlocked/);

  // SaaS Control Center catalog includes invoices.premium
  assert.match(saasSeeds, /key:\s*'invoices\.premium'/);
});
