import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import {
  createRealD1Adapter,
  openRealOwnerShopDb,
} from './fixtures/m03-owner-real-sqlite-harness.mjs';
import {
  evaluateStaffRouteAccess,
  resolveStaffRouteRequirement,
} from '../src/auth/m04-staff-rbac-policy.ts';
import {
  PARTY_PROFILE_PHOTO_FEATURE,
  RECEIPT_MULTI_ROLE_BALANCE_FEATURE,
  readShopFeatureEntitlementFromControlDb,
} from '../src/auth/platform-shop-entitlements.ts';
import { createOwnerParty } from '../src/db/m03-owner-parties-write.ts';
import {
  SHOW_MULTI_ROLE_BALANCE_SETTING_KEY,
  upsertOwnerPartyPhoto,
  validatePartyPhotoDataUrl,
} from '../src/db/m03-owner-party-photos.ts';
import {
  readOwnerPartiesDirectory,
  readOwnerPartyDetail,
} from '../src/db/m03-owner-parties-read.ts';
import {
  readOwnerSettingsBootstrap,
  updateOwnerSettings,
} from '../src/db/m03-owner-settings.ts';
import { registerOwnerPartiesRoutes } from '../src/modules/m03-owner-parties-routes.ts';
import { registerOwnerSettingsRoutes } from '../src/modules/m09-owner-settings-routes.ts';

const REPO_ROOT = process.cwd();
const MIGRATION_0043 = join(
  REPO_ROOT,
  'staging-migrations/shop-owner-write/0043_owner_party_profile_photos.sql',
);
const TINY_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
const TINY_PNG_DATA_URL = `data:image/png;base64,${TINY_PNG_BASE64}`;
const TINY_WEBP_DATA_URL = `data:image/webp;base64,${TINY_PNG_BASE64}`;

function execMigrationSql(sqlite, sqlText) {
  for (const chunk of sqlText.split(/--\s*next statement\b/i)) {
    const stmt = chunk.trim();
    if (stmt) sqlite.exec(stmt);
  }
}

function createControlDbWithPlan({ shopId, planCode = 'FREE', grantFeatureKey = null }) {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(`
    CREATE TABLE platform_shop_reservations (
      shop_id TEXT PRIMARY KEY,
      display_name TEXT NOT NULL
    ) STRICT;
    CREATE TABLE platform_shop_feature_grants (
      shop_id TEXT NOT NULL,
      feature_key TEXT NOT NULL,
      enabled INTEGER NOT NULL,
      grant_type TEXT NOT NULL,
      expires_at_ms INTEGER,
      reason TEXT NOT NULL DEFAULT '',
      granted_by TEXT NOT NULL DEFAULT 'admin',
      updated_at_ms INTEGER NOT NULL,
      PRIMARY KEY (shop_id, feature_key)
    ) STRICT;
    CREATE TABLE saas_plans (
      id TEXT PRIMARY KEY,
      code TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      price_minor INTEGER NOT NULL,
      max_shops INTEGER NOT NULL,
      max_users INTEGER NOT NULL,
      features_json TEXT NOT NULL,
      status TEXT NOT NULL
    ) STRICT;
    CREATE TABLE saas_subscriptions (
      owner_account_id TEXT PRIMARY KEY,
      plan_code TEXT NOT NULL,
      status TEXT NOT NULL,
      starts_at_ms INTEGER NOT NULL,
      ends_at_ms INTEGER,
      grace_ends_at_ms INTEGER
    ) STRICT;
    CREATE TABLE saas_shop_billing_state (
      shop_id TEXT PRIMARY KEY,
      owner_account_id TEXT NOT NULL,
      billing_state TEXT NOT NULL DEFAULT 'ACTIVE',
      legacy_full_access INTEGER NOT NULL DEFAULT 0
    ) STRICT;
  `);
  const now = Date.now();
  sqlite.prepare(`INSERT INTO platform_shop_reservations(shop_id, display_name) VALUES (?, ?)`).run(
    shopId,
    'Test Shop',
  );
  sqlite.prepare(
    `INSERT INTO saas_plans(id, code, name, price_minor, max_shops, max_users, features_json, status) VALUES
      ('plan-free', 'FREE', 'Free', 0, 1, 1, '["pos.basic","reports.sales_summary"]', 'ACTIVE'),
      ('plan-counter', 'COUNTER', 'Counter', 19900, 1, 2, '["pos.basic","pos.receipt_print"]', 'ACTIVE'),
      ('plan-pro', 'PRO', 'Pro', 39900, 2, 3, '["pos.basic","pos.receipt_print","invoices.premium"]', 'ACTIVE'),
      ('plan-plus', 'PLUS', 'Plus', 59900, 3, 5, '["pos.basic","pos.receipt_print","invoices.premium","sms.gateway"]', 'ACTIVE')`,
  ).run();
  const ownerAccountId = 'owner-acct-1';
  sqlite.prepare(
    `INSERT INTO saas_subscriptions(owner_account_id, plan_code, status, starts_at_ms, ends_at_ms, grace_ends_at_ms)
     VALUES (?, ?, 'ACTIVE', ?, ?, NULL)`,
  ).run(ownerAccountId, planCode, now - 86_400_000, now + 30 * 86_400_000);
  sqlite.prepare(
    `INSERT INTO saas_shop_billing_state(shop_id, owner_account_id, billing_state, legacy_full_access)
     VALUES (?, ?, 'ACTIVE', 0)`,
  ).run(shopId, ownerAccountId);
  if (grantFeatureKey) {
    sqlite.prepare(
      `INSERT INTO platform_shop_feature_grants(shop_id, feature_key, enabled, grant_type, expires_at_ms, reason, granted_by, updated_at_ms)
       VALUES (?, ?, 1, 'GRANT', NULL, 'Admin test grant', 'admin@test', ?)`,
    ).run(shopId, grantFeatureKey, now);
  }
  return { sqlite, db: createRealD1Adapter(sqlite) };
}

test('SB-RECEIPT-03-T01 (R09): 0043_owner_party_profile_photos.sql is strictly additive STRICT and idempotent on double-apply', async () => {
  const sql = readFileSync(MIGRATION_0043, 'utf8');
  assert.ok(/CREATE TABLE IF NOT EXISTS\s+owner_party_profile_photos/i.test(sql));
  assert.ok(/STRICT/i.test(sql));
  assert.ok(!/\bALTER\s+TABLE\b/i.test(sql), 'Migration 0043 must not use ALTER TABLE');
  assert.ok(!/\bDROP\s+TABLE\b/i.test(sql), 'Migration 0043 must not use DROP TABLE');

  const shop = await openRealOwnerShopDb({ shopId: '11111111-1111-4111-8111-111111111111' });
  try {
    execMigrationSql(shop.sqlite, sql);
    execMigrationSql(shop.sqlite, sql);
    const tbl = shop.sqlite
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='owner_party_profile_photos'")
      .get();
    assert.equal(tbl?.name, 'owner_party_profile_photos');
  } finally {
    shop.sqlite.close();
  }
});

test('SB-RECEIPT-03-T02 (R10): /api/owner/parties/photo requires explicit parties:edit RBAC', () => {
  const req = resolveStaffRouteRequirement('POST', '/api/owner/parties/photo');
  assert.deepEqual(req, { ownerOnly: false, module: 'parties', action: 'edit' });

  const viewOnly = evaluateStaffRouteAccess('POST', '/api/owner/parties/photo', {
    authenticated: true,
    role: 'Cashier',
    permissions: { parties: { view: true, add: false, edit: false, delete: false } },
  });
  assert.equal(viewOnly.allowed, false);
  assert.equal(viewOnly.reason, 'permission-denied');

  const editor = evaluateStaffRouteAccess('POST', '/api/owner/parties/photo', {
    authenticated: true,
    role: 'Manager',
    permissions: { parties: { view: true, edit: true } },
  });
  assert.equal(editor.allowed, true);
});

test('SB-RECEIPT-03-T03 (R11): strict photo validator rejects SVG/URL/oversize and D1 upsert/hydrate/clear works end-to-end', async () => {
  assert.equal(validatePartyPhotoDataUrl('data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=').ok, false);
  assert.equal(validatePartyPhotoDataUrl('javascript:alert(1)').ok, false);
  assert.equal(validatePartyPhotoDataUrl('https://evil.example/a.png').ok, false);
  assert.equal(validatePartyPhotoDataUrl('data:image/png;base64,***not-base64***').ok, false);
  const oversize = `data:image/jpeg;base64,${'A'.repeat(132_000)}`;
  assert.equal(validatePartyPhotoDataUrl(oversize).ok, false);
  assert.equal(validatePartyPhotoDataUrl(TINY_PNG_DATA_URL).ok, true);

  const sql = readFileSync(MIGRATION_0043, 'utf8');
  const shop = await openRealOwnerShopDb({ shopId: '22222222-2222-4222-8222-222222222222' });
  try {
    execMigrationSql(shop.sqlite, sql);
    const created = await createOwnerParty(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      input: {
        operationId: crypto.randomUUID(),
        displayName: 'Rahim Hardware',
        phone: '01711000111',
        roles: ['Customer'],
      },
    });
    assert.equal(created.status, 'created');

    // Non-existent party fails closed
    const missingRes = await upsertOwnerPartyPhoto(shop.scope, {
      token: shop.token,
      partyId: 'PTY-999999',
      photoDataUrl: TINY_PNG_DATA_URL,
    });
    assert.equal(missingRes.status, 'not-found');

    // Upload PNG
    const saved = await upsertOwnerPartyPhoto(shop.scope, {
      token: shop.token,
      partyId: created.partyId,
      photoDataUrl: TINY_PNG_DATA_URL,
    });
    assert.equal(saved.status, 'saved');
    assert.equal(saved.photoDataUrl, TINY_PNG_DATA_URL);

    // Hydrates in directory & detail
    const dir = await readOwnerPartiesDirectory(shop.shopDb, { includeCustomers: true });
    const found = dir.parties.find((p) => p.partyId === created.partyId);
    assert.equal(found?.photoDataUrl, TINY_PNG_DATA_URL);
    const detail = await readOwnerPartyDetail(shop.shopDb, created.partyId);
    assert.equal(detail?.photoDataUrl, TINY_PNG_DATA_URL);

    // Overwrite with WebP
    const updated = await upsertOwnerPartyPhoto(shop.scope, {
      token: shop.token,
      partyId: created.partyId,
      photoDataUrl: TINY_WEBP_DATA_URL,
    });
    assert.equal(updated.status, 'saved');
    assert.equal((await readOwnerPartyDetail(shop.shopDb, created.partyId))?.photoDataUrl, TINY_WEBP_DATA_URL);

    // Clear with empty string
    const cleared = await upsertOwnerPartyPhoto(shop.scope, {
      token: shop.token,
      partyId: created.partyId,
      photoDataUrl: '',
    });
    assert.equal(cleared.status, 'removed');
    assert.equal((await readOwnerPartyDetail(shop.shopDb, created.partyId))?.photoDataUrl, '');
  } finally {
    shop.sqlite.close();
  }
});

test('SB-RECEIPT-03-T04 (Isolation): two-Shop cross-tenant photo write is denied and photos never leak across Shop D1s', async () => {
  const sql = readFileSync(MIGRATION_0043, 'utf8');
  const shopA = await openRealOwnerShopDb({ shopId: '33333333-3333-4333-8333-333333333333' });
  const shopB = await openRealOwnerShopDb({ shopId: '44444444-4444-4444-8444-444444444444' });
  try {
    execMigrationSql(shopA.sqlite, sql);
    execMigrationSql(shopB.sqlite, sql);
    const partyA = await createOwnerParty(shopA.scope, {
      token: shopA.token,
      ownerSubject: shopA.ownerSubject,
      input: { operationId: crypto.randomUUID(), displayName: 'Shop A Customer', roles: ['Customer'] },
    });
    assert.equal(partyA.status, 'created');

    // Cross-shop token rejected at SQL write gate
    const wrongShopToken = 'b'.repeat(64);
    const crossDenied = await upsertOwnerPartyPhoto(shopA.scope, {
      token: wrongShopToken,
      partyId: partyA.partyId,
      photoDataUrl: TINY_PNG_DATA_URL,
    });
    assert.equal(crossDenied.status, 'denied');

    // Legitimate write on Shop A stays isolated from Shop B
    const okA = await upsertOwnerPartyPhoto(shopA.scope, {
      token: shopA.token,
      partyId: partyA.partyId,
      photoDataUrl: TINY_PNG_DATA_URL,
    });
    assert.equal(okA.status, 'saved');
    const dirB = await readOwnerPartiesDirectory(shopB.shopDb, { includeCustomers: true });
    assert.equal(dirB.parties.some((p) => p.photoDataUrl === TINY_PNG_DATA_URL), false);
  } finally {
    shopA.sqlite.close();
    shopB.sqlite.close();
  }
});

test('SB-RECEIPT-03-T05 (Premium Plan Gate): Party Photos & Show Multi-Role Balance On Receipts require Pro/Plus plan or Control D1 grant', async () => {
  const sql = readFileSync(MIGRATION_0043, 'utf8');
  const shop = await openRealOwnerShopDb();
  const shopId = shop.scope.shopId;
  const freeCtrl = createControlDbWithPlan({ shopId, planCode: 'FREE' });
  const proCtrl = createControlDbWithPlan({ shopId, planCode: 'PRO' });
  const grantCtrl = createControlDbWithPlan({ shopId, planCode: 'FREE', grantFeatureKey: PARTY_PROFILE_PHOTO_FEATURE });

  try {
    execMigrationSql(shop.sqlite, sql);
    const created = await createOwnerParty(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      input: { operationId: crypto.randomUUID(), displayName: 'Premium Test Party', roles: ['Customer', 'Supplier'] },
    });
    assert.equal(created.status, 'created');

    // Entitlement helper checks
    const freeEnt = await readShopFeatureEntitlementFromControlDb(freeCtrl.db, shopId, PARTY_PROFILE_PHOTO_FEATURE);
    assert.equal(freeEnt.tableReady, true);
    assert.equal(freeEnt.unlocked, false);

    const proEnt = await readShopFeatureEntitlementFromControlDb(proCtrl.db, shopId, PARTY_PROFILE_PHOTO_FEATURE);
    assert.equal(proEnt.unlocked, true);

    const grantEnt = await readShopFeatureEntitlementFromControlDb(grantCtrl.db, shopId, PARTY_PROFILE_PHOTO_FEATURE);
    assert.equal(grantEnt.unlocked, true);

    const makeApp = (controlDb) => {
      const app = new Hono();
      const pass = async (_c, next) => { await next(); };
      const ctx = async () => ({ token: shop.token, ownerSubject: shop.ownerSubject, scope: shop.scope });
      registerOwnerPartiesRoutes(app, { protectLogin: pass, limitBody: pass, currentOwnerContext: ctx });
      registerOwnerSettingsRoutes(app, { protectLogin: pass, limitBody: pass, limitLogoBody: pass, currentOwnerContext: ctx });
      return {
        req: (path, body) =>
          app.request(
            path,
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(body),
            },
            {
              OWNER_PARTIES_ENABLED: 'true',
              OWNER_CLEAN_PRODUCTS_ENABLED: 'true',
              OWNER_WRITE_GRANTS_ENABLED: 'true',
              OWNER_SETTINGS_ENABLED: 'true',
              CONTROL_DB: controlDb,
            },
          ),
      };
    };

    // 1. FREE plan -> upload blocked with 403 PREMIUM_PLAN_REQUIRED
    const freeApp = makeApp(freeCtrl.db);
    const blockedPhoto = await freeApp.req('/api/owner/parties/photo', {
      partyId: created.partyId,
      photoDataUrl: TINY_PNG_DATA_URL,
    });
    assert.equal(blockedPhoto.status, 403);
    const blockedJson = await blockedPhoto.json();
    assert.equal(blockedJson.code, 'PREMIUM_PLAN_REQUIRED');

    // Clearing photo on FREE plan is still allowed (200)
    const clearOnFree = await freeApp.req('/api/owner/parties/photo', {
      partyId: created.partyId,
      photoDataUrl: '',
    });
    assert.equal(clearOnFree.status, 200);

    // Enabling Show Multi-Role Balance On Receipts on FREE plan -> 403 PREMIUM_PLAN_REQUIRED
    const blockedSetting = await freeApp.req('/api/owner/settings', {
      [SHOW_MULTI_ROLE_BALANCE_SETTING_KEY]: true,
    });
    assert.equal(blockedSetting.status, 403);
    assert.equal((await blockedSetting.json()).code, 'PREMIUM_PLAN_REQUIRED');

    // Disabling Show Multi-Role Balance On Receipts on FREE plan -> 200
    const disableOnFree = await freeApp.req('/api/owner/settings', {
      [SHOW_MULTI_ROLE_BALANCE_SETTING_KEY]: false,
    });
    assert.equal(disableOnFree.status, 200);

    // 2. PRO plan -> both Party Photo upload & Multi-Role Balance setting succeed (200)
    const proApp = makeApp(proCtrl.db);
    const okPhoto = await proApp.req('/api/owner/parties/photo', {
      partyId: created.partyId,
      photoDataUrl: TINY_PNG_DATA_URL,
    });
    assert.equal(okPhoto.status, 200);
    assert.equal((await readOwnerPartyDetail(shop.shopDb, created.partyId))?.photoDataUrl, TINY_PNG_DATA_URL);

    const okSetting = await proApp.req('/api/owner/settings', {
      [SHOW_MULTI_ROLE_BALANCE_SETTING_KEY]: true,
    });
    assert.equal(okSetting.status, 200);

    // Direct settings bootstrap check (default-OFF before write, 'true' after write)
    const boot = await readOwnerSettingsBootstrap(shop.shopDb);
    assert.equal(boot.settings[SHOW_MULTI_ROLE_BALANCE_SETTING_KEY], 'true');

    // Direct DB settings update works when called with valid boolean
    const directOff = await updateOwnerSettings(shop.scope, {
      token: shop.token,
      payload: { [SHOW_MULTI_ROLE_BALANCE_SETTING_KEY]: false },
    });
    assert.equal(directOff.status, 'saved');
    const bootAfter = await readOwnerSettingsBootstrap(shop.shopDb);
    assert.equal(bootAfter.settings[SHOW_MULTI_ROLE_BALANCE_SETTING_KEY], 'false');

    // 3. Explicit Control D1 feature grant on FREE plan unlocks photo upload
    const grantApp = makeApp(grantCtrl.db);
    const okGrantPhoto = await grantApp.req('/api/owner/parties/photo', {
      partyId: created.partyId,
      photoDataUrl: TINY_WEBP_DATA_URL,
    });
    assert.equal(okGrantPhoto.status, 200);
    assert.ok(RECEIPT_MULTI_ROLE_BALANCE_FEATURE.includes('.'));
  } finally {
    shop.sqlite.close();
    freeCtrl.sqlite.close();
    proCtrl.sqlite.close();
    grantCtrl.sqlite.close();
  }
});
