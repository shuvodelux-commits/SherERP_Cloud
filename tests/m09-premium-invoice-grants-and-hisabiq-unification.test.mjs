import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { createRealD1Adapter, openRealOwnerShopDb } from './fixtures/m03-owner-real-sqlite-harness.mjs';
import { hashOpaqueSessionToken } from '../src/auth/session-token.ts';
import {
  listPlatformShopFeatureGrants,
  PREMIUM_INVOICE_FEATURE,
  readShopEntitlementsFromControlDb,
  setPlatformShopFeatureGrant,
} from '../src/auth/platform-shop-entitlements.ts';
import {
  PLATFORM_SESSION_COOKIE,
  registerPlatformSignupAdminRoutes,
} from '../src/modules/m03-platform-signup-admin-routes.ts';
import { registerOwnerSettingsRoutes } from '../src/modules/m09-owner-settings-routes.ts';
import { registerOwnerInvoiceProfileRoutes } from '../src/modules/m09-owner-invoice-profile-routes.ts';
import { defaultInvoiceProfile } from '../src/modules/m09-owner-invoice-profile.ts';
import { INVOICE_DESIGN_V2_KEY } from '../src/db/m03-owner-settings.ts';
import { CONTROL_D1_MIGRATIONS } from '../scripts/portable-account-config.mjs';

const BASE_V2_CONTENT = {
  logo: true,
  businessInfo: true,
  customer: true,
  phone: true,
  address: false,
  sku: false,
  discount: true,
  payments: true,
  due: true,
  amountWords: true,
  signatures: true,
  serial: false,
  warranty: true,
  servedBy: true,
  terms: true,
};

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
    const initial = await readShopEntitlementsFromControlDb(h.controlDb, h.shopId, { nowMs: now });
    assert.equal(initial.tableReady, true);
    assert.equal(initial.premiumInvoiceUnlocked, false);

    const denied = await setPlatformShopFeatureGrant(h.controlDb, 'bad-token', {
      shopId: h.shopId,
      enabled: true,
    });
    assert.equal(denied.status, 'denied');

    const granted = await setPlatformShopFeatureGrant(h.controlDb, h.adminToken, {
      shopId: h.shopId,
      featureKey: PREMIUM_INVOICE_FEATURE,
      enabled: true,
      grantType: 'TRIAL',
      days: 30,
      reason: 'Customer requested Modern & Bold invoice trial',
      nowMs: now,
    });
    assert.equal(granted.status, 'granted');
    assert.equal(granted.enabled, true);
    assert.equal(granted.businessName, 'Kathmahal Tiles');
    assert.ok(granted.expiresAtMs > now);

    const active = await readShopEntitlementsFromControlDb(h.controlDb, h.shopId, { nowMs: now + 1000 });
    assert.equal(active.premiumInvoiceUnlocked, true);
    assert.equal(active.grantType, 'TRIAL');

    const expired = await readShopEntitlementsFromControlDb(h.controlDb, h.shopId, { nowMs: granted.expiresAtMs + 1 });
    assert.equal(expired.premiumInvoiceUnlocked, false);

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

    const revoked = await setPlatformShopFeatureGrant(h.controlDb, h.adminToken, {
      shopId: h.shopId,
      enabled: false,
      reason: 'Downgraded to Free',
      nowMs: now + 3000,
    });
    assert.equal(revoked.status, 'revoked');
    assert.equal((await readShopEntitlementsFromControlDb(h.controlDb, h.shopId, { nowMs: now + 4000 })).premiumInvoiceUnlocked, false);

    const listed = await listPlatformShopFeatureGrants(h.controlDb, h.adminToken, { shopId: h.shopId });
    assert.equal(listed.status, 'ok');
    assert.equal(listed.grants.length, 1);
    assert.equal(listed.grants[0].active, false);
    assert.equal(listed.events.length, 3);

    assert.throws(() => h.sqlite.exec("UPDATE platform_shop_feature_grant_events SET reason='tampered'"), /immutable/i);
    assert.throws(() => h.sqlite.exec('DELETE FROM platform_shop_feature_grant_events'), /immutable/i);
  } finally {
    h.close();
  }
});

test('Control Center HTTP routes & Owner 6-design invoice routes enforce Premium Invoice permission grant end-to-end', async () => {
  const control = await openControlDbWithShop();
  const shop = await openRealOwnerShopDb();
  try {
    control.sqlite.prepare('INSERT INTO platform_shop_reservations VALUES (?,?,?,?,?)')
      .run(shop.scope.shopId, crypto.randomUUID(), 'Kathmahal Shop', 'super-admin-p6', Date.now() - 1000);

    const adminApp = new Hono();
    registerPlatformSignupAdminRoutes(adminApp);
    const adminEnv = {
      CONTROL_DB: control.controlDb,
      PLATFORM_SIGNUP_APPROVALS_ENABLED: 'true',
      PLATFORM_OWNER_RECOVERY_ENABLED: 'true',
      ASSETS: {
        fetch: async (req) => new URL(req.url).pathname === '/control/index.html'
          ? new Response('<!doctype html><html><head><title>HisabIQ Control Center</title><script type="module" src="/control/assets/admin.js"></script></head><body><div id="root"></div></body></html>', { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' } })
          : new Response('Not Found', { status: 404 }),
      },
    };

    const htmlRes = await adminApp.request('https://admin.example.test/control', {
      headers: { Cookie: `${PLATFORM_SESSION_COOKIE}=${control.adminToken}` },
    }, adminEnv);
    assert.equal(htmlRes.status, 200);
    const html = await htmlRes.text();
    assert.match(html, /HisabIQ Control Center/);
    assert.match(html, /\/control\/assets\/admin\.js/);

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

    // Before grant: Standard + teal + 80mm succeeds (200), Modern / custom color / Business Pad return 403
    const freeSave = await ownerApp.request('https://owner.example.test/api/owner/settings/invoice-design', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        design: {
          design: 'standard',
          paper: '80mm',
          lang: 'bn',
          accent: '#0d7c74',
          padOffset: 30,
          footer: 'ধন্যবাদ',
          content: BASE_V2_CONTENT,
        },
      }),
    }, ownerEnv);
    assert.equal(freeSave.status, 200);

    const lockedModern = await ownerApp.request('https://owner.example.test/api/owner/settings/invoice-design', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        design: {
          design: 'modern',
          paper: 'a4',
          lang: 'mixed',
          accent: '#0d7c74',
          padOffset: 30,
          footer: '',
          content: BASE_V2_CONTENT,
        },
      }),
    }, ownerEnv);
    assert.equal(lockedModern.status, 403);

    const lockedColor = await ownerApp.request('https://owner.example.test/api/owner/settings/invoice-design', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        design: {
          design: 'standard',
          paper: 'a4',
          lang: 'mixed',
          accent: '#1d4ed8',
          padOffset: 30,
          footer: '',
          content: BASE_V2_CONTENT,
        },
      }),
    }, ownerEnv);
    assert.equal(lockedColor.status, 403);

    const lockedV1Classic = await ownerApp.request('https://owner.example.test/api/owner/invoice-profile', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        expectedRevision: null,
        profile: { ...defaultInvoiceProfile(), template: 'Classic' },
      }),
    }, ownerEnv);
    assert.equal(lockedV1Classic.status, 403);

    // Super Admin unlocks invoices.premium via Control Center API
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
        reason: 'Approved 6-design HisabIQ invoice unlock',
      }),
    }, adminEnv);
    assert.equal(grantRes.status, 200);

    // After grant: Bold + Royal Blue + Business Pad saves (200) and hydrates back via GET /api/owner/settings/invoice-design
    const unlockedSave = await ownerApp.request('https://owner.example.test/api/owner/settings/invoice-design', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        design: {
          design: 'bold',
          paper: 'pad',
          lang: 'mixed',
          accent: '#1d4ed8',
          padOffset: 45,
          footer: 'কাঠমহল — ধন্যবাদ',
          content: BASE_V2_CONTENT,
        },
      }),
    }, ownerEnv);
    assert.equal(unlockedSave.status, 200);

    const afterDesign = await ownerApp.request('https://owner.example.test/api/owner/settings/invoice-design', {}, ownerEnv);
    assert.equal(afterDesign.status, 200);
    const afterBody = await afterDesign.json();
    assert.equal(afterBody.data.entitlements.premiumInvoiceUnlocked, true);
    const storedV2 = JSON.parse(afterBody.data.settings[INVOICE_DESIGN_V2_KEY]);
    assert.equal(storedV2.design, 'bold');
    assert.equal(storedV2.paper, 'pad');
    assert.equal(storedV2.accent, '#1d4ed8');
    assert.equal(storedV2.padOffset, 45);
  } finally {
    control.close();
    shop.close();
  }
});

test('Unified 6-design hisabiq_ui Invoice System: plain legacy DocumentDesignSettings removed, all surfaces use 6-design InvoiceDocument', () => {
  assert.equal(
    existsSync(new URL('../frontend/hisabiq-ui/src/settings/DocumentDesignSettings.tsx', import.meta.url)),
    false,
    'Plain legacy DocumentDesignSettings.tsx must be removed',
  );
  assert.equal(
    existsSync(new URL('../frontend/hisabiq-ui/src/settings/magic/invoice/InvoiceStudio.tsx', import.meta.url)),
    true,
    '6-design hisabiq_ui InvoiceStudio must exist',
  );

  const settingsPage = readFileSync(
    new URL('../frontend/hisabiq-ui/src/settings/TenantSettingsPage.tsx', import.meta.url),
    'utf8',
  );
  const adapterDoc = readFileSync(
    new URL('../frontend/hisabiq-ui/src/documents/InvoiceDocument.tsx', import.meta.url),
    'utf8',
  );
  const sixDesignDoc = readFileSync(
    new URL('../frontend/hisabiq-ui/src/settings/magic/invoice/InvoiceDocument.tsx', import.meta.url),
    'utf8',
  );
  const studio = readFileSync(
    new URL('../frontend/hisabiq-ui/src/settings/magic/invoice/InvoiceStudio.tsx', import.meta.url),
    'utf8',
  );
  const designs = readFileSync(
    new URL('../frontend/hisabiq-ui/src/settings/magic/invoice/invoiceDesigns.ts', import.meta.url),
    'utf8',
  );

  assert.doesNotMatch(settingsPage, /DocumentDesignSettings/);
  assert.match(settingsPage, /HisabiqInvoiceStudio/);
  assert.match(adapterDoc, /settings\/magic\/invoice\/InvoiceDocument/);
  assert.match(sixDesignDoc, /data-invoice-tile-spec/);
  assert.match(sixDesignDoc, /data-invoice-tile-qty/);
  assert.match(sixDesignDoc, /sanitizePrintLogoUri/);
  assert.match(studio, /saveSherErpInvoiceDesignV2/);
  assert.match(studio, /premiumInvoiceUnlocked/);
  assert.match(studio, /printReceipt/);
  for (const id of ['standard', 'classic', 'compact', 'modern', 'elegant', 'bold']) {
    assert.ok(designs.includes(`id: '${id}'`), `Expected 6-design template '${id}'`);
  }
});
