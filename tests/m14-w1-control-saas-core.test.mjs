import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import controlCenterWorker from '../src/m03-platform-control-center-worker.js';
import { createRealD1Adapter } from './fixtures/m03-owner-real-sqlite-harness.mjs';
import { hashOpaqueSessionToken } from '../src/auth/session-token.ts';
import { CONTROL_D1_MIGRATIONS } from '../scripts/portable-account-config.mjs';
import { splitSqlStatements } from '../src/provisioning/shop-pool-bootstrap.ts';
import {
  listPlatformShopFeatureGrants,
  setPlatformShopFeatureGrant,
} from '../src/auth/platform-shop-entitlements.ts';
import {
  approveBusinessSignup,
  submitBusinessSignup,
} from '../src/auth/platform-signup-requests.ts';
import {
  freezeOwnerShop,
  recoverOwnerAccountGmail,
} from '../src/auth/platform-owner-recovery.ts';
import {
  PLATFORM_SESSION_COOKIE,
} from '../src/modules/m03-platform-signup-admin-routes.ts';
import {
  createSaasInvoice,
  submitSaasPaymentProof,
  verifySaasPayment,
  createSaasRefund,
  processSaasRefund,
  adjustSaasSmsCredits,
  listSaasSmsLedger,
  listSaasShops,
  upsertSaasCatalogItem,
} from '../src/db/m14-saas-commerce.ts';
import {
  createSaasSupportRequest,
  startSaasSupportSession,
  extendSaasSupportSession,
  endSaasSupportSession,
} from '../src/db/m14-saas-support.ts';
import { publishOwnerWriteGrant } from '../src/db/shop-owner-write-grant.ts';

const ADMIN_ORIGIN = 'https://admin.example.test';
const OWNER_ORIGIN = 'https://owner.example.test';
const TEST_TOTP_SECRET = '1234567890abcdef1234567890abcdef12345678';
const MIGRATION_0019_PATH = 'staging-migrations/platform-onboarding/0019_control_saas_core.sql';
const MASTER_SPEC_PATH = 'docs/superpowers/plans/2026-12-22-m14-unified-saas-control-center.md';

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

const PRE_0019_CONTROL_FILES = [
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
];

async function openControlDb({ apply0019 = true, seedLegacyShops = true, useSplitRunner = false } = {}) {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec('PRAGMA foreign_keys = ON;');
  for (const file of PRE_0019_CONTROL_FILES) {
    sqlite.exec(readFileSync(file, 'utf8'));
  }

  const now = Date.now();
  const adminToken = 'e'.repeat(64);
  const setupHash = '1'.repeat(64);
  const bindingHash = '2'.repeat(64);
  sqlite.prepare('INSERT INTO platform_setup_tickets VALUES (?,?,?,?,?,?,NULL)')
    .run(setupHash, 'n'.repeat(43), 'https://accounts.google.com', 'super-admin-m14', now - 10_000, now + 60_000);
  sqlite.prepare('INSERT INTO platform_first_superadmin VALUES (1,?,?,?,?)')
    .run('https://accounts.google.com', 'super-admin-m14', setupHash, now - 5_000);
  sqlite.prepare('INSERT INTO platform_admin_auth VALUES (1,1,1)').run();
  sqlite.prepare('INSERT INTO platform_login_challenges VALUES (?,?,?)')
    .run(bindingHash, 'c'.repeat(43), now + 60_000);
  sqlite.prepare('INSERT INTO platform_login_attempts VALUES (?,?)').run(bindingHash, now - 500);
  sqlite.prepare(`
    INSERT INTO platform_admin_sessions(token_hash, binding_hash, singleton, factor_version, otp_step, issued_at_ms, expires_at_ms)
    VALUES (?, ?, 1, 1, 1, ?, ?)
  `).run(await hashOpaqueSessionToken(adminToken), bindingHash, now - 200, now + 3_600_000);

  let shopA = null;
  let shopB = null;
  let shopFallback = null;
  if (seedLegacyShops) {
    shopA = crypto.randomUUID();
    shopB = crypto.randomUUID();
    shopFallback = crypto.randomUUID();
    const dbA = crypto.randomUUID();
    const markerA = crypto.randomUUID();
    const dbB = crypto.randomUUID();
    const markerB = crypto.randomUUID();
    const inviteHashA = 'a'.repeat(64);
    const inviteHashB = 'b'.repeat(64);

    // Shop A & Shop B share the same approved owner email
    sqlite.prepare('INSERT INTO platform_shop_reservations VALUES (?,?,?,?,?)')
      .run(shopA, crypto.randomUUID(), 'Kathmahal Tiles', 'super-admin-m14', now - 20_000);
    sqlite.prepare('INSERT INTO platform_shop_bindings VALUES (?,?,?,?,?)')
      .run(shopA, dbA, markerA, 'super-admin-m14', now - 19_000);
    sqlite.prepare('INSERT INTO platform_owner_gmail_approvals VALUES (?,?,?,?)')
      .run(shopA, 'legacy.owner@gmail.com', 'super-admin-m14', now - 18_000);
    sqlite.prepare('INSERT INTO platform_owner_invitations VALUES (?,?,?,?,?,?,?)')
      .run(inviteHashA, shopA, 'https://accounts.google.com', 'sub-legacy-1', 'super-admin-m14', now - 17_000, now + 60_000);
    sqlite.prepare('INSERT INTO platform_first_shop_owners VALUES (?,?,?,?,?)')
      .run(shopA, inviteHashA, 'https://accounts.google.com', 'sub-legacy-1', now - 16_000);
    sqlite.prepare(`
      INSERT INTO platform_owner_identities(identity_id, shop_id, identity_type, identity_key, mobile_key, status, security_epoch, created_at_ms)
      VALUES (?, ?, 'google_gmail', 'legacy.owner@gmail.com', '01712345678', 'Active', 1, ?)
    `).run(crypto.randomUUID(), shopA, now - 15_000);

    // Existing 0015 feature grant + audit event row to verify 100% preservation during 0019 rebuild
    sqlite.prepare(`
      INSERT INTO platform_shop_feature_grants(shop_id, feature_key, enabled, grant_type, expires_at_ms, reason, granted_by, updated_at_ms)
      VALUES (?, 'invoices.premium', 1, 'GRANT', NULL, 'Pre-0019 premium grant', 'super-admin-m14', ?)
    `).run(shopA, now - 12_000);
    sqlite.prepare(`
      INSERT INTO platform_shop_feature_grant_events(event_id, shop_id, feature_key, action, grant_type, expires_at_ms, actor_subject, reason, created_at_ms)
      VALUES (?, ?, 'invoices.premium', 'GRANT', 'GRANT', NULL, 'super-admin-m14', 'Pre-0019 premium grant', ?)
    `).run(crypto.randomUUID(), shopA, now - 12_000);

    // Shop B belongs to the same owner email
    sqlite.prepare('INSERT INTO platform_shop_reservations VALUES (?,?,?,?,?)')
      .run(shopB, crypto.randomUUID(), 'Kathmahal Sanitary', 'super-admin-m14', now - 14_000);
    sqlite.prepare('INSERT INTO platform_shop_bindings VALUES (?,?,?,?,?)')
      .run(shopB, dbB, markerB, 'super-admin-m14', now - 13_500);
    sqlite.prepare('INSERT INTO platform_owner_gmail_approvals VALUES (?,?,?,?)')
      .run(shopB, 'legacy.owner@gmail.com', 'super-admin-m14', now - 13_000);
    sqlite.prepare('INSERT INTO platform_owner_invitations VALUES (?,?,?,?,?,?,?)')
      .run(inviteHashB, shopB, 'https://accounts.google.com', 'sub-legacy-1', 'super-admin-m14', now - 12_500, now + 60_000);
    sqlite.prepare('INSERT INTO platform_first_shop_owners VALUES (?,?,?,?,?)')
      .run(shopB, inviteHashB, 'https://accounts.google.com', 'sub-legacy-1', now - 12_000);
    sqlite.prepare(`
      INSERT INTO platform_owner_identities(identity_id, shop_id, identity_type, identity_key, mobile_key, status, security_epoch, created_at_ms)
      VALUES (?, ?, 'google_gmail', 'legacy.owner@gmail.com', '01712345678', 'Active', 1, ?)
    `).run(crypto.randomUUID(), shopB, now - 11_500);

    // Shop with no email in approvals/provisioning/identities -> fallback legacy-<shop_id>@gmail.com
    sqlite.prepare('INSERT INTO platform_shop_reservations VALUES (?,?,?,?,?)')
      .run(shopFallback, crypto.randomUUID(), 'Orphan Legacy Shop', 'super-admin-m14', now - 10_000);
  }

  if (apply0019) {
    const sql0019 = readFileSync(MIGRATION_0019_PATH, 'utf8');
    if (useSplitRunner) {
      for (const stmt of splitSqlStatements(sql0019)) {
        sqlite.exec(stmt.endsWith(';') ? stmt : `${stmt};`);
      }
    } else {
      sqlite.exec(sql0019);
    }
  }

  return {
    sqlite,
    controlDb: createRealD1Adapter(sqlite),
    adminToken,
    shopA,
    shopB,
    shopFallback,
    now,
    close: () => sqlite.close(),
  };
}

function adminWorkerEnv(controlDb, overrides = {}) {
  return {
    PLATFORM_AUTH_SCOPE: 'private-platform-auth',
    PLATFORM_AUTH_ORIGIN: ADMIN_ORIGIN,
    OWNER_AUTH_ORIGIN: OWNER_ORIGIN,
    PLATFORM_CLIENT_ID: '1234567890-abcdefg.apps.googleusercontent.com',
    PLATFORM_TOTP_SECRET: TEST_TOTP_SECRET,
    PLATFORM_FACTOR_VERSION: '1',
    PLATFORM_SIGNUP_APPROVALS_ENABLED: 'true',
    PLATFORM_OWNER_RECOVERY_ENABLED: 'true',
    PLATFORM_SAAS_CONTROL_ENABLED: 'true',
    PLATFORM_INGRESS: { limit: async () => ({ success: true }) },
    CONTROL_DB: controlDb,
    ...overrides,
  };
}

async function callAdminApi(env, adminToken, path, { method = 'POST', body = undefined, origin = ADMIN_ORIGIN, cookie = true } = {}) {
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

test('M14-W1: Master spec doc & 0019 migration registration, rebuild preservation, backfill, triggers & constraints', async () => {
  assert.equal(existsSync(MASTER_SPEC_PATH), true, 'Locked M14 master spec doc must exist');
  const specText = readFileSync(MASTER_SPEC_PATH, 'utf8');
  assert.match(specText, /#1176/);
  assert.match(specText, /#1182/);
  assert.match(specText, /PLAN_FROZEN/);
  assert.match(specText, /402 SUBSCRIPTION_EXPIRED/);

  assert.ok(
    CONTROL_D1_MIGRATIONS.some(
      m => m.path === MIGRATION_0019_PATH && m.table === 'saas_shop_feature_quota_events',
    ),
    'CONTROL_D1_MIGRATIONS must register 0019_control_saas_core.sql with final-chunk sentinel saas_shop_feature_quota_events',
  );

  // Run via splitSqlStatements (same path as setup-cloudflare-account.mjs)
  const h = await openControlDb({ apply0019: true, seedLegacyShops: true, useSplitRunner: true });
  try {
    // 1. SQLite integrity & foreign key checks
    assert.equal(h.sqlite.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
    assert.deepEqual(h.sqlite.prepare('PRAGMA foreign_key_check').all(), []);

    // 2. Seeded plans, addons, settings
    const plans = h.sqlite.prepare('SELECT code, price_minor, max_shops, max_users FROM saas_plans ORDER BY price_minor ASC').all();
    assert.deepEqual(plans.map(p => p.code), ['FREE', 'COUNTER', 'PRO', 'PLUS']);
    assert.equal(plans.find(p => p.code === 'PLUS').max_shops, 3);
    assert.equal(plans.find(p => p.code === 'PLUS').max_users, 5);

    const addons = h.sqlite.prepare('SELECT code FROM saas_addons ORDER BY code ASC').all().map(a => a.code);
    for (const code of ['RECEIPT_PRINT_100', 'REPORTS_PLUS', 'SMS_2000', 'SMS_500']) {
      assert.ok(addons.includes(code), `Missing seeded addon ${code}`);
    }

    const trialSetting = h.sqlite.prepare("SELECT value_json FROM saas_platform_settings WHERE key = 'default_trial_days'").get();
    assert.equal(JSON.parse(trialSetting.value_json), 14);

    // 3. Existing 0015 feature grant & event rows preserved during 0019 rebuild + triggers intact
    const preservedGrant = h.sqlite.prepare(
      'SELECT shop_id, feature_key, enabled FROM platform_shop_feature_grants WHERE shop_id = ?',
    ).get(h.shopA);
    assert.equal(preservedGrant.feature_key, 'invoices.premium');
    assert.equal(preservedGrant.enabled, 1);
    const listedPreserved = await listPlatformShopFeatureGrants(h.controlDb, h.adminToken, { shopId: h.shopA });
    assert.equal(listedPreserved.status, 'ok');
    assert.equal(listedPreserved.grants[0].usageLimit, null);
    assert.equal(listedPreserved.grants[0].usageUsed, 0);
    assert.equal(listedPreserved.grants[0].usagePeriod, 'NONE');

    const preservedEvents = h.sqlite.prepare('SELECT COUNT(*) AS n FROM platform_shop_feature_grant_events WHERE shop_id = ?').get(h.shopA);
    assert.equal(preservedEvents.n, 1);
    assert.throws(() => h.sqlite.exec("UPDATE platform_shop_feature_grant_events SET reason='tampered'"), /immutable/i);
    assert.throws(() => h.sqlite.exec('DELETE FROM platform_shop_feature_grant_events'), /immutable/i);

    // 4. Existing shops backfilled to ACTIVE (no expiry, legacy_full_access=1); shared email shares one owner_account_id
    const bsA = h.sqlite.prepare('SELECT * FROM saas_shop_billing_state WHERE shop_id = ?').get(h.shopA);
    const bsB = h.sqlite.prepare('SELECT * FROM saas_shop_billing_state WHERE shop_id = ?').get(h.shopB);
    const bsFallback = h.sqlite.prepare('SELECT * FROM saas_shop_billing_state WHERE shop_id = ?').get(h.shopFallback);
    assert.equal(bsA.billing_state, 'ACTIVE');
    assert.equal(bsA.legacy_full_access, 1);
    assert.equal(bsA.owner_account_id, bsB.owner_account_id, 'Two legacy shops with same Gmail must share one saas_owner_accounts row');
    assert.equal(bsFallback.legacy_full_access, 1);

    const subA = h.sqlite.prepare('SELECT plan_code, status, ends_at_ms FROM saas_subscriptions WHERE owner_account_id = ?').get(bsA.owner_account_id);
    assert.equal(subA.plan_code, 'PLUS');
    assert.equal(subA.status, 'ACTIVE');
    assert.equal(subA.ends_at_ms, null);

    const oaFallback = h.sqlite.prepare('SELECT primary_email FROM saas_owner_accounts WHERE owner_account_id = ?').get(bsFallback.owner_account_id);
    assert.equal(oaFallback.primary_email, `legacy-${h.shopFallback}@gmail.com`);

    // 5. saas_shop_freeze_swaps enforces max 1 swap per owner per Asia/Dhaka YYYY-MM + immutability
    h.sqlite.prepare(`
      INSERT INTO saas_shop_freeze_swaps(swap_id, owner_account_id, dhaka_year_month, frozen_shop_id, unfrozen_shop_id, created_at_ms)
      VALUES (?, ?, '2026-12', ?, ?, ?)
    `).run(crypto.randomUUID(), bsA.owner_account_id, h.shopA, h.shopB, h.now);
    assert.throws(() => {
      h.sqlite.prepare(`
        INSERT INTO saas_shop_freeze_swaps(swap_id, owner_account_id, dhaka_year_month, frozen_shop_id, unfrozen_shop_id, created_at_ms)
        VALUES (?, ?, '2026-12', ?, ?, ?)
      `).run(crypto.randomUUID(), bsA.owner_account_id, h.shopB, h.shopA, h.now + 1000);
    }, /UNIQUE/i);
    assert.throws(() => {
      h.sqlite.prepare(`
        INSERT INTO saas_shop_freeze_swaps(swap_id, owner_account_id, dhaka_year_month, frozen_shop_id, unfrozen_shop_id, created_at_ms)
        VALUES (?, ?, '2027-01', ?, ?, ?)
      `).run(crypto.randomUUID(), bsA.owner_account_id, h.shopA, h.shopA, h.now + 2000);
    }, /CHECK/i);
    assert.throws(() => h.sqlite.exec("UPDATE saas_shop_freeze_swaps SET dhaka_year_month = '2027-02'"), /immutable/i);
    assert.throws(() => h.sqlite.exec('DELETE FROM saas_shop_freeze_swaps'), /immutable/i);

    // 6. saas_feature_usage_receipts enforces 1 unique invoice = 1 print credit + immutability
    h.sqlite.prepare(`
      INSERT INTO saas_feature_usage_receipts(id, shop_id, feature_key, reference_id, period_key, created_at_ms)
      VALUES (?, ?, 'pos.receipt_print', 'INV-0001', 'LIFETIME', ?)
    `).run(crypto.randomUUID(), h.shopA, h.now);
    assert.throws(() => {
      h.sqlite.prepare(`
        INSERT INTO saas_feature_usage_receipts(id, shop_id, feature_key, reference_id, period_key, created_at_ms)
        VALUES (?, ?, 'pos.receipt_print', 'INV-0001', 'LIFETIME', ?)
      `).run(crypto.randomUUID(), h.shopA, h.now + 10);
    }, /UNIQUE/i);
    assert.throws(() => h.sqlite.exec("UPDATE saas_feature_usage_receipts SET reference_id = 'INV-0002'"), /immutable/i);
    assert.throws(() => h.sqlite.exec('DELETE FROM saas_feature_usage_receipts'), /immutable/i);
  } finally {
    h.close();
  }
});

test('M14-W1: New signup approval auto-starts 14-day TRIAL, granular quota feature grants work, and multi-shop owner recovery rotates all shops', async () => {
  const h = await openControlDb({ apply0019: true, seedLegacyShops: true });
  try {
    // 1. New signup approval auto-starts 14-day TRIAL (legacy_full_access=0)
    const created = await submitBusinessSignup(h.controlDb, {
      gmail: 'new.trial.merchant@gmail.com',
      mobile: '01812345678',
      businessName: 'Padma Ceramic House',
      businessCategory: 'Tiles & Ceramics',
    }, { nowMs: h.now });
    assert.equal(created.status, 'created');

    const approved = await approveBusinessSignup(
      { CONTROL_DB: h.controlDb, D1_PROVISION_MODE: 'dynamic' },
      h.adminToken,
      { signupId: created.signupId, nowMs: h.now + 1000 },
    );
    assert.equal(approved.status, 'approved');
    assert.ok(approved.shopId);

    const oa = h.sqlite.prepare("SELECT owner_account_id FROM saas_owner_accounts WHERE primary_email = 'new.trial.merchant@gmail.com'").get();
    assert.ok(oa?.owner_account_id);
    const sub = h.sqlite.prepare('SELECT status, starts_at_ms, ends_at_ms FROM saas_subscriptions WHERE owner_account_id = ?').get(oa.owner_account_id);
    assert.equal(sub.status, 'TRIAL');
    assert.equal(sub.ends_at_ms - sub.starts_at_ms, 14 * 24 * 60 * 60 * 1000);
    const bs = h.sqlite.prepare('SELECT billing_state, legacy_full_access FROM saas_shop_billing_state WHERE shop_id = ?').get(approved.shopId);
    assert.equal(bs.billing_state, 'ACTIVE');
    assert.equal(bs.legacy_full_access, 0);

    // 2. Granular feature + usage quota grants (pos.receipt_print + reports.profit)
    const printGrant = await setPlatformShopFeatureGrant(h.controlDb, h.adminToken, {
      shopId: approved.shopId,
      featureKey: 'pos.receipt_print',
      enabled: true,
      grantType: 'GRANT',
      usageLimit: 50,
      usagePeriod: 'LIFETIME',
      reason: '50 free trial receipt prints',
      nowMs: h.now + 2000,
    });
    assert.equal(printGrant.status, 'granted');
    assert.equal(printGrant.featureKey, 'pos.receipt_print');
    assert.equal(printGrant.usageLimit, 50);
    assert.equal(printGrant.usagePeriod, 'LIFETIME');

    const profitGrant = await setPlatformShopFeatureGrant(h.controlDb, h.adminToken, {
      shopId: approved.shopId,
      featureKey: 'reports.profit',
      enabled: true,
      grantType: 'PLAN',
      days: 30,
      reason: 'Profit report unlocked',
      nowMs: h.now + 2100,
    });
    assert.equal(profitGrant.status, 'granted');

    const badKey = await setPlatformShopFeatureGrant(h.controlDb, h.adminToken, {
      shopId: approved.shopId,
      featureKey: 'INVALID.KEY',
      enabled: true,
    });
    assert.equal(badKey.status, 'invalid');

    const listed = await listPlatformShopFeatureGrants(h.controlDb, h.adminToken, { shopId: approved.shopId });
    assert.equal(listed.status, 'ok');
    assert.equal(listed.grants.length, 2);
    const listedPrint = listed.grants.find(g => g.featureKey === 'pos.receipt_print');
    assert.equal(listedPrint.usageLimit, 50);
    assert.equal(listedPrint.usageUsed, 0);
    assert.equal(listedPrint.usagePeriod, 'LIFETIME');

    // 3. Multi-shop owner Gmail recovery (`applyToAllOwnerShops: true`) rotates both Shop A and Shop B + saas_owner_accounts
    const rec = await recoverOwnerAccountGmail(
      { CONTROL_DB: h.controlDb },
      h.adminToken,
      {
        shopId: h.shopA,
        newGmail: 'recovered.multi@gmail.com',
        reason: 'Owner lost phone across both branches',
        applyToAllOwnerShops: true,
        nowMs: h.now + 3000,
      },
    );
    assert.equal(rec.status, 'recovered');
    assert.equal(rec.newGmail, 'recovered.multi@gmail.com');
    assert.ok(Array.isArray(rec.recoveredShopIds) && rec.recoveredShopIds.includes(h.shopA) && rec.recoveredShopIds.includes(h.shopB));

    const emailA = h.sqlite.prepare('SELECT email FROM platform_owner_gmail_approvals WHERE shop_id = ?').get(h.shopA).email;
    const emailB = h.sqlite.prepare('SELECT email FROM platform_owner_gmail_approvals WHERE shop_id = ?').get(h.shopB).email;
    assert.equal(emailA, 'recovered.multi@gmail.com');
    assert.equal(emailB, 'recovered.multi@gmail.com');
    const updatedOa = h.sqlite.prepare("SELECT primary_email FROM saas_owner_accounts WHERE primary_email = 'recovered.multi@gmail.com'").get();
    assert.ok(updatedOa);
  } finally {
    h.close();
  }
});

test('M14-W1: Atomic CAS payment verify, duplicate TrxID 409, reject->UNPAID re-submit, early renewal stacking, cumulative refund cap & SMS non-negative ledger', async () => {
  const h = await openControlDb({ apply0019: true, seedLegacyShops: true });
  try {
    const env = adminWorkerEnv(h.controlDb);
    const ownerAccountId = h.sqlite.prepare('SELECT owner_account_id FROM saas_shop_billing_state WHERE shop_id = ?').get(h.shopA).owner_account_id;

    // Set existing subscription to expire 10 days from now so we can prove early renewal stacking
    const futureEndsAt = h.now + 10 * 24 * 60 * 60 * 1000;
    const subUpd = await callAdminApi(env, h.adminToken, '/api/platform/saas/subscriptions/update', {
      body: {
        ownerAccountId,
        planCode: 'PRO',
        status: 'ACTIVE',
        endsAtMs: futureEndsAt,
        reason: 'Set 10-day baseline for renewal stacking proof',
      },
    });
    assert.equal(subUpd.status, 200);

    // Create an active offer (10% off) via catalog/upsert
    const offerRes = await callAdminApi(env, h.adminToken, '/api/platform/saas/catalog/upsert', {
      body: {
        entity: 'offer',
        code: 'EID10',
        name: 'Eid 10% Discount',
        discountType: 'PERCENT',
        discountValue: 10,
        maxRedemptions: 5,
        status: 'ACTIVE',
      },
    });
    assert.equal(offerRes.status, 200);

    // Create a 2-month PRO renewal invoice with EID10 offer -> 39900 * 2 = 79800 -> 10% off = 71820
    const invOp = 'op-inv-renewal-001';
    const invRes = await callAdminApi(env, h.adminToken, '/api/platform/saas/invoices/create', {
      body: {
        ownerAccountId,
        shopId: h.shopA,
        kind: 'PLAN_RENEWAL',
        planCode: 'PRO',
        offerCode: 'EID10',
        months: 2,
        operationId: invOp,
        description: '2-month Pro renewal',
      },
    });
    assert.equal(invRes.status, 200);
    const invJson = await invRes.json();
    assert.equal(invJson.invoice.amountMinor, 71820);
    assert.equal(invJson.invoice.status, 'UNPAID');

    // Idempotent replay with same operationId returns exact same invoice
    const invReplay = await callAdminApi(env, h.adminToken, '/api/platform/saas/invoices/create', {
      body: {
        ownerAccountId,
        shopId: h.shopA,
        kind: 'PLAN_RENEWAL',
        planCode: 'PRO',
        offerCode: 'EID10',
        months: 2,
        operationId: invOp,
        description: '2-month Pro renewal',
      },
    });
    assert.equal(invReplay.status, 200);
    assert.equal((await invReplay.json()).invoice.id, invJson.invoice.id);

    // Submit payment proof 1
    const pay1 = await submitSaasPaymentProof(h.controlDb, {
      invoiceId: invJson.invoice.id,
      ownerAccountId,
      shopId: h.shopA,
      method: 'BKASH',
      senderNumber: '01712345678',
      trxId: 'TRX-TYPO-001',
      amountMinor: 71820,
      operationId: 'op-pay-submit-001',
      actorType: 'OWNER',
      actorId: ownerAccountId,
      nowMs: h.now + 1000,
    });
    assert.equal(pay1.status, 'created');

    // Duplicate active TrxID on another invoice MUST fail with conflict (409)
    const inv2Res = await callAdminApi(env, h.adminToken, '/api/platform/saas/invoices/create', {
      body: {
        ownerAccountId,
        shopId: h.shopA,
        kind: 'SMS_PACK',
        addonCode: 'SMS_500',
        description: 'SMS 500 pack',
      },
    });
    assert.equal(inv2Res.status, 200);
    const inv2Id = (await inv2Res.json()).invoice.id;

    const dupTrx = await submitSaasPaymentProof(h.controlDb, {
      invoiceId: inv2Id,
      ownerAccountId,
      shopId: h.shopA,
      method: 'BKASH',
      senderNumber: '01712345678',
      trxId: 'TRX-TYPO-001',
      amountMinor: 25000,
      operationId: 'op-pay-dup-001',
      actorType: 'OWNER',
      actorId: ownerAccountId,
      nowMs: h.now + 1100,
    });
    assert.equal(dupTrx.status, 'conflict');

    // Reject pay1 -> invoice flips VERIFICATION_PENDING -> UNPAID, allowing clean re-submission
    const rejectRes = await callAdminApi(env, h.adminToken, '/api/platform/saas/payments/verify', {
      body: {
        paymentId: pay1.payment.id,
        decision: 'REJECT',
        rejectionReason: 'TrxID typo in sender receipt',
      },
    });
    assert.equal(rejectRes.status, 200);
    assert.equal(h.sqlite.prepare('SELECT status FROM saas_invoices WHERE id = ?').get(invJson.invoice.id).status, 'UNPAID');

    // Re-submit corrected TrxID (also proves rejected TrxID does not poison invoice!)
    const pay2 = await submitSaasPaymentProof(h.controlDb, {
      invoiceId: invJson.invoice.id,
      ownerAccountId,
      shopId: h.shopA,
      method: 'BKASH',
      senderNumber: '01712345678',
      trxId: 'TRX-REAL-999',
      amountMinor: 71820,
      operationId: 'op-pay-submit-002',
      actorType: 'OWNER',
      actorId: ownerAccountId,
      nowMs: h.now + 2000,
    });
    assert.equal(pay2.status, 'created');

    // Concurrent double-verify race: ONLY ONE succeeds, second returns conflict, early renewal stacks ONCE!
    const verifyTs = h.now + 3000;
    const [v1, v2] = await Promise.all([
      verifySaasPayment(h.controlDb, h.adminToken, { paymentId: pay2.payment.id, decision: 'APPROVE', nowMs: verifyTs }),
      verifySaasPayment(h.controlDb, h.adminToken, { paymentId: pay2.payment.id, decision: 'APPROVE', nowMs: verifyTs }),
    ]);
    const statuses = [v1.status, v2.status].sort();
    assert.deepEqual(statuses, ['approved', 'conflict']);

    // Subscription stacked +60 days on top of futureEndsAt (10d -> 70d)
    const stackedSub = h.sqlite.prepare('SELECT status, ends_at_ms FROM saas_subscriptions WHERE owner_account_id = ?').get(ownerAccountId);
    assert.equal(stackedSub.status, 'ACTIVE');
    assert.equal(stackedSub.ends_at_ms, futureEndsAt + 60 * 24 * 60 * 60 * 1000);

    // Offer redemption incremented exactly once
    assert.equal(h.sqlite.prepare("SELECT redemptions_count FROM saas_offers WHERE code = 'EID10'").get().redemptions_count, 1);

    // Approve SMS_500 pack -> credits +500 to saas_sms_ledger atomically
    const paySms = await submitSaasPaymentProof(h.controlDb, {
      invoiceId: inv2Id,
      ownerAccountId,
      shopId: h.shopA,
      method: 'NAGAD',
      senderNumber: '01812345678',
      trxId: 'NGD-SMS-500',
      amountMinor: 25000,
      operationId: 'op-pay-sms-001',
      actorType: 'OWNER',
      actorId: ownerAccountId,
      nowMs: h.now + 4000,
    });
    assert.equal(paySms.status, 'created');
    const smsApprove = await callAdminApi(env, h.adminToken, '/api/platform/saas/payments/verify', {
      body: { paymentId: paySms.payment.id, decision: 'APPROVE' },
    });
    assert.equal(smsApprove.status, 200);

    // Cumulative refund cap on pay2 (71820 minor): 40000 + 31820 OK, +1 MUST fail with 409!
    const r1 = await createSaasRefund(h.controlDb, h.adminToken, {
      paymentId: pay2.payment.id,
      amountMinor: 40000,
      method: 'BKASH',
      reason: 'Partial refund part 1',
      operationId: 'op-rfd-001',
      nowMs: h.now + 5000,
    });
    assert.equal(r1.status, 'created');

    const r2 = await createSaasRefund(h.controlDb, h.adminToken, {
      paymentId: pay2.payment.id,
      amountMinor: 31820,
      method: 'BKASH',
      reason: 'Partial refund part 2',
      operationId: 'op-rfd-002',
      nowMs: h.now + 5100,
    });
    assert.equal(r2.status, 'created');

    const r3Exceed = await createSaasRefund(h.controlDb, h.adminToken, {
      paymentId: pay2.payment.id,
      amountMinor: 1,
      method: 'BKASH',
      reason: 'Over-cap refund must fail',
      operationId: 'op-rfd-003',
      nowMs: h.now + 5200,
    });
    assert.equal(r3Exceed.status, 'conflict');

    // Process both refunds to COMPLETED -> invoice becomes REFUNDED
    const proc1 = await callAdminApi(env, h.adminToken, '/api/platform/saas/refunds/process', {
      body: { refundId: r1.refund.id, decision: 'COMPLETE' },
    });
    assert.equal(proc1.status, 200);
    const proc2 = await callAdminApi(env, h.adminToken, '/api/platform/saas/refunds/process', {
      body: { refundId: r2.refund.id, decision: 'COMPLETE' },
    });
    assert.equal(proc2.status, 200);
    assert.equal(h.sqlite.prepare('SELECT status FROM saas_invoices WHERE id = ?').get(invJson.invoice.id).status, 'REFUNDED');

    // SMS ledger: balance is 500; debit -200 -> 300; debit -301 -> conflict (non-negative guard); triggers immutable
    const debitOk = await adjustSaasSmsCredits(h.controlDb, h.adminToken, {
      ownerAccountId,
      shopId: h.shopA,
      deltaCredits: -200,
      kind: 'USAGE',
      referenceId: 'sms-batch-1',
      note: 'Usage debit test',
      operationId: 'op-sms-debit-001',
      nowMs: h.now + 6000,
    });
    assert.equal(debitOk.status, 'ok');
    assert.equal(debitOk.balanceAfter, 300);

    const debitOver = await adjustSaasSmsCredits(h.controlDb, h.adminToken, {
      ownerAccountId,
      shopId: h.shopA,
      deltaCredits: -301,
      kind: 'USAGE',
      referenceId: 'sms-batch-2',
      note: 'Negative guard test',
      operationId: 'op-sms-debit-002',
      nowMs: h.now + 6100,
    });
    assert.equal(debitOver.status, 'conflict');
    assert.throws(() => h.sqlite.exec('UPDATE saas_sms_ledger SET delta_credits = 999'), /immutable/i);
    assert.throws(() => h.sqlite.exec('DELETE FROM saas_sms_ledger'), /immutable/i);
    assert.throws(() => h.sqlite.exec("UPDATE saas_audit_log SET action = 'TAMPERED'"), /immutable/i);
    assert.throws(() => h.sqlite.exec('DELETE FROM saas_audit_log'), /immutable/i);
  } finally {
    h.close();
  }
});

test('M14-W1: Support access consent flow (10m default, +10/+15 extend up to 60m cap) & Super Admin live TOTP emergency override on frozen shop', async () => {
  const h = await openControlDb({ apply0019: true, seedLegacyShops: true });
  try {
    const baseMs = Date.now();
    // 1. Create support access request -> PENDING (30-min window)
    const req = await createSaasSupportRequest(h.controlDb, h.adminToken, {
      shopId: h.shopA,
      reason: 'Investigating invoice printer formatting issue',
      nowMs: baseMs,
    });
    assert.equal(req.status, 'created');
    assert.equal(req.request.requestExpiresAtMs - req.request.requestedAtMs, 30 * 60 * 1000);

    // Cannot start normal session while PENDING
    const pendingStart = await startSaasSupportSession(h.controlDb, h.adminToken, {
      shopId: h.shopA,
      requestId: req.request.requestId,
      nowMs: baseMs + 1000,
    });
    assert.equal(pendingStart.status, 'conflict');

    // Simulate Owner approval in /app/support
    h.sqlite.prepare(`
      UPDATE saas_support_access_requests
      SET status = 'APPROVED', decided_at_ms = ?, approved_until_ms = ?
      WHERE request_id = ?
    `).run(baseMs + 2000, baseMs + 2000 + 30 * 60 * 1000, req.request.requestId);

    // Start normal support session -> 10m default, owner_visible = 1
    const started = await startSaasSupportSession(h.controlDb, h.adminToken, {
      shopId: h.shopA,
      requestId: req.request.requestId,
      nowMs: baseMs + 3000,
    });
    assert.equal(started.status, 'started');
    assert.equal(started.session.accessMode, 'OWNER_APPROVED');
    assert.equal(started.session.ownerVisible, true);
    assert.equal(started.session.expiresAtMs - started.session.startedAtMs, 10 * 60 * 1000);
    assert.equal(started.session.maxExpiresAtMs - started.session.startedAtMs, 60 * 60 * 1000);

    // Extend +15m, +15m, +15m, +10m (caps cleanly at 60m), then next extend rejected with conflict!
    const ext1 = await extendSaasSupportSession(h.controlDb, h.adminToken, { sessionId: started.session.sessionId, addMinutes: 15, nowMs: baseMs + 4000 });
    assert.equal(ext1.status, 'extended');
    assert.equal(ext1.session.expiresAtMs - started.session.startedAtMs, 25 * 60 * 1000);

    const ext2 = await extendSaasSupportSession(h.controlDb, h.adminToken, { sessionId: started.session.sessionId, addMinutes: 15, nowMs: baseMs + 5000 });
    assert.equal(ext2.status, 'extended');
    const ext3 = await extendSaasSupportSession(h.controlDb, h.adminToken, { sessionId: started.session.sessionId, addMinutes: 15, nowMs: baseMs + 6000 });
    assert.equal(ext3.status, 'extended');
    const ext4 = await extendSaasSupportSession(h.controlDb, h.adminToken, { sessionId: started.session.sessionId, addMinutes: 10, nowMs: baseMs + 7000 });
    assert.equal(ext4.status, 'extended');
    assert.equal(ext4.session.expiresAtMs, started.session.maxExpiresAtMs, 'Must cap strictly at 60 min from started_at_ms');

    const extOverCap = await extendSaasSupportSession(h.controlDb, h.adminToken, { sessionId: started.session.sessionId, addMinutes: 10, nowMs: baseMs + 8000 });
    assert.equal(extOverCap.status, 'conflict');

    const ended = await endSaasSupportSession(h.controlDb, h.adminToken, { sessionId: started.session.sessionId, nowMs: baseMs + 9000 });
    assert.equal(ended.status, 'ended');

    // 2. Freeze Shop A (Security Freeze: platform_shop_owner_access.enabled = 0)
    const frozen = await freezeOwnerShop({ CONTROL_DB: h.controlDb }, h.adminToken, {
      shopId: h.shopA,
      reason: 'Suspected account compromise',
      nowMs: baseMs + 10_000,
    });
    assert.equal(frozen.status, 'frozen');

    // Wrong 6-digit TOTP MUST be denied
    const badTotp = await startSaasSupportSession(h.controlDb, h.adminToken, {
      shopId: h.shopA,
      overrideMode: true,
      totpCode: '000000',
      reason: 'Emergency fraud forensics on frozen shop',
      env: { PLATFORM_TOTP_SECRET: TEST_TOTP_SECRET },
      nowMs: baseMs + 11_000,
    });
    assert.equal(badTotp.status, 'totp-denied');

    // Valid live 6-digit TOTP SUCCEEDS even on frozen shop, hidden from Owner audit (owner_visible = 0), logged in saas_audit_log!
    const validCode = await generateTotpCode(TEST_TOTP_SECRET, baseMs + 12_000);
    const override = await startSaasSupportSession(h.controlDb, h.adminToken, {
      shopId: h.shopA,
      overrideMode: true,
      totpCode: validCode,
      reason: 'Emergency fraud forensics on frozen shop',
      env: { PLATFORM_TOTP_SECRET: TEST_TOTP_SECRET },
      nowMs: baseMs + 12_000,
    });
    assert.equal(override.status, 'started');
    assert.equal(override.session.accessMode, 'SUPER_ADMIN_TOTP_OVERRIDE');
    assert.equal(override.session.ownerVisible, false);

    // Owner-visible events contain ZERO override events
    const ownerVisibleOverrides = h.sqlite.prepare(`
      SELECT COUNT(*) AS n FROM saas_support_session_events
      WHERE session_id = ? AND owner_visible = 1
    `).get(override.session.sessionId);
    assert.equal(ownerVisibleOverrides.n, 0);

    // saas_audit_log records SUPPORT_OVERRIDE_START exclusively
    const auditOverride = h.sqlite.prepare(`
      SELECT action FROM saas_audit_log
      WHERE target_id = ? AND action = 'SUPPORT_OVERRIDE_START'
    `).get(override.session.sessionId);
    assert.equal(auditOverride.action, 'SUPPORT_OVERRIDE_START');
  } finally {
    h.close();
  }
});

test('M14-W1: HTTP routes enforce flag-off 404, query-string 400, bad-origin 403, missing-auth 401, and full Control D1-only endpoints', async () => {
  const h = await openControlDb({ apply0019: true, seedLegacyShops: true });
  try {
    // 1. Flag OFF -> 404
    const offEnv = adminWorkerEnv(h.controlDb, { PLATFORM_SAAS_CONTROL_ENABLED: 'false' });
    const offRes = await callAdminApi(offEnv, h.adminToken, '/api/platform/saas/inbox', { body: {} });
    assert.equal(offRes.status, 404);

    const onEnv = adminWorkerEnv(h.controlDb);

    // 2. Query string -> 400
    const qsRes = await callAdminApi(onEnv, h.adminToken, '/api/platform/saas/settings?foo=bar', { method: 'GET', origin: null });
    assert.equal(qsRes.status, 400);

    // 3. Wrong Origin -> 403
    const badOrigin = await callAdminApi(onEnv, h.adminToken, '/api/platform/saas/inbox', { body: {}, origin: 'https://evil.example' });
    assert.equal(badOrigin.status, 403);

    // 4. Missing Admin cookie -> 401
    const noAuth = await callAdminApi(onEnv, null, '/api/platform/saas/inbox', { body: {}, cookie: false });
    assert.equal(noAuth.status, 401);

    // 5. All major Control D1-only endpoints return 200 + no-store + API_CSP without any Shop D1 binding
    const inboxRes = await callAdminApi(onEnv, h.adminToken, '/api/platform/saas/inbox', { body: {} });
    assert.equal(inboxRes.status, 200);
    assert.equal(inboxRes.headers.get('Cache-Control'), 'no-store');
    assert.match(inboxRes.headers.get('Content-Security-Policy') || '', /default-src 'none'/);

    const listRes = await callAdminApi(onEnv, h.adminToken, '/api/platform/saas/shops/list', { body: {} });
    assert.equal(listRes.status, 200);
    const listJson = await listRes.json();
    assert.ok(listJson.shops.length >= 3);

    const detailRes = await callAdminApi(onEnv, h.adminToken, '/api/platform/saas/shops/detail', { body: { shopId: h.shopA } });
    assert.equal(detailRes.status, 200);
    const detailJson = await detailRes.json();
    assert.equal(detailJson.shop.shopId, h.shopA);
    assert.equal(detailJson.subscription.planCode, 'PLUS');

    const catalogRes = await callAdminApi(onEnv, h.adminToken, '/api/platform/saas/catalog/list', { body: {} });
    assert.equal(catalogRes.status, 200);
    assert.equal((await catalogRes.json()).plans.length, 4);

    const summaryRes = await callAdminApi(onEnv, h.adminToken, '/api/platform/saas/reports/summary', { method: 'GET', origin: null });
    assert.equal(summaryRes.status, 200);
    assert.ok((await summaryRes.json()).summary.shopsTotal >= 3);

    const settingsGet = await callAdminApi(onEnv, h.adminToken, '/api/platform/saas/settings', { method: 'GET', origin: null });
    assert.equal(settingsGet.status, 200);
    assert.equal((await settingsGet.json()).settings.default_trial_days, 14);

    const settingsUpd = await callAdminApi(onEnv, h.adminToken, '/api/platform/saas/settings/update', {
      body: { settings: { default_trial_days: 21 } },
    });
    assert.equal(settingsUpd.status, 200);

    const auditRes = await callAdminApi(onEnv, h.adminToken, '/api/platform/saas/audit/list', { body: {} });
    assert.equal(auditRes.status, 200);
    assert.ok((await auditRes.json()).events.length >= 1);

    // Wrong TOTP over HTTP returns 403
    const badTotpHttp = await callAdminApi(onEnv, h.adminToken, '/api/platform/saas/support/sessions/start', {
      body: { shopId: h.shopA, overrideMode: true, totpCode: '111111', reason: 'HTTP wrong TOTP check' },
    });
    assert.equal(badTotpHttp.status, 403);

    // Valid TOTP over HTTP returns 200
    const liveCode = await generateTotpCode(TEST_TOTP_SECRET);
    const okTotpHttp = await callAdminApi(onEnv, h.adminToken, '/api/platform/saas/support/sessions/start', {
      body: { shopId: h.shopA, overrideMode: true, totpCode: liveCode, reason: 'HTTP valid TOTP emergency support check' },
    });
    assert.equal(okTotpHttp.status, 200);
    const sessionsList = await callAdminApi(onEnv, h.adminToken, '/api/platform/saas/support/sessions/list', {
      body: { shopId: h.shopA },
    });
    assert.equal(sessionsList.status, 200);
    const sessionsData = await sessionsList.json();
    assert.equal(sessionsData.sessions.length, 1);

    // Extend & end over HTTP
    const sid = sessionsData.sessions[0].sessionId;
    const extHttp = await callAdminApi(onEnv, h.adminToken, '/api/platform/saas/support/sessions/extend', {
      body: { sessionId: sid, addMinutes: 10 },
    });
    assert.equal(extHttp.status, 200);
    const endHttp = await callAdminApi(onEnv, h.adminToken, '/api/platform/saas/support/sessions/end', {
      body: { sessionId: sid, reason: 'Completed forensics' },
    });
    assert.equal(endHttp.status, 200);

    // Remaining HTTP routes: invoices/list, payments/list, refunds/list, sms/ledger, sms/adjust, support/requests/create+list, catalog/upsert (plan+addon)
    const planUpsert = await callAdminApi(onEnv, h.adminToken, '/api/platform/saas/catalog/upsert', {
      body: { entity: 'plan', code: 'ENTERPRISE', name: 'Enterprise', priceMinor: 149900, maxShops: 10, maxUsers: 25, features: ['pos.basic', 'reports.profit'] },
    });
    assert.equal(planUpsert.status, 200);
    const addonUpsert = await callAdminApi(onEnv, h.adminToken, '/api/platform/saas/catalog/upsert', {
      body: { entity: 'addon', code: 'SMS_5000', name: 'SMS Pack 5000', kind: 'SMS_PACK', priceMinor: 199000, payload: { credits: 5000 } },
    });
    assert.equal(addonUpsert.status, 200);

    const invList = await callAdminApi(onEnv, h.adminToken, '/api/platform/saas/invoices/list', { body: {} });
    assert.equal(invList.status, 200);
    const payList = await callAdminApi(onEnv, h.adminToken, '/api/platform/saas/payments/list', { body: {} });
    assert.equal(payList.status, 200);
    const rfdList = await callAdminApi(onEnv, h.adminToken, '/api/platform/saas/refunds/list', { body: {} });
    assert.equal(rfdList.status, 200);
    const smsAdj = await callAdminApi(onEnv, h.adminToken, '/api/platform/saas/sms/adjust', {
      body: { shopId: h.shopA, deltaCredits: 100, kind: 'GRANT', note: 'Welcome grant' },
    });
    assert.equal(smsAdj.status, 200);
    const smsLed = await callAdminApi(onEnv, h.adminToken, '/api/platform/saas/sms/ledger', {
      body: { shopId: h.shopA },
    });
    assert.equal(smsLed.status, 200);
    assert.equal((await smsLed.json()).balance, 100);

    const supReqCreate = await callAdminApi(onEnv, h.adminToken, '/api/platform/saas/support/requests/create', {
      body: { shopId: h.shopA, reason: 'Checking stock ledger sync report' },
    });
    assert.equal(supReqCreate.status, 200);
    const supReqList = await callAdminApi(onEnv, h.adminToken, '/api/platform/saas/support/requests/list', {
      body: { shopId: h.shopA },
    });
    assert.equal(supReqList.status, 200);
    assert.equal((await supReqList.json()).requests.length, 1);

    // Feature grant HTTP endpoint with quota fields
    const fgSet = await callAdminApi(onEnv, h.adminToken, '/api/platform/shops/feature-grants/set', {
      body: { shopId: h.shopA, featureKey: 'pos.receipt_print', enabled: true, usageLimit: 75, usagePeriod: 'MONTHLY', reason: 'Monthly print quota' },
    });
    assert.equal(fgSet.status, 200);
    const fgJson = await fgSet.json();
    assert.equal(fgJson.usageLimit, 75);
    assert.equal(fgJson.usagePeriod, 'MONTHLY');
  } finally {
    h.close();
  }
});

test('M14-W1: Feature addon approval grants quota, rejected refund frees cap, concurrent support start CAS wins once, encrypted browser TOTP override works & 0019 re-apply is idempotent', async () => {
  const h = await openControlDb({ apply0019: true, seedLegacyShops: true });
  try {
    // 1. Direct re-apply of 0019 succeeds cleanly with 0 integrity/FK errors
    h.sqlite.exec(readFileSync(MIGRATION_0019_PATH, 'utf8'));
    assert.equal(h.sqlite.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
    assert.deepEqual(h.sqlite.prepare('PRAGMA foreign_key_check').all(), []);

    const env = adminWorkerEnv(h.controlDb);
    const ownerAccountId = h.sqlite.prepare('SELECT owner_account_id FROM saas_shop_billing_state WHERE shop_id = ?').get(h.shopA).owner_account_id;

    // 2. Approving RECEIPT_PRINT_100 addon invoice atomically grants pos.receipt_print (usageLimit=100, LIFETIME)
    const invRes = await callAdminApi(env, h.adminToken, '/api/platform/saas/invoices/create', {
      body: { ownerAccountId, shopId: h.shopA, kind: 'ADDON', addonCode: 'RECEIPT_PRINT_100', description: 'Receipt print 100 pack' },
    });
    assert.equal(invRes.status, 200);
    const invId = (await invRes.json()).invoice.id;

    const pay = await submitSaasPaymentProof(h.controlDb, {
      invoiceId: invId,
      ownerAccountId,
      shopId: h.shopA,
      method: 'ROCKET',
      trxId: 'RKT-PRINT-100',
      amountMinor: 10000,
      nowMs: h.now + 100,
    });
    assert.equal(pay.status, 'created');

    const approved = await verifySaasPayment(h.controlDb, h.adminToken, {
      paymentId: pay.payment.id,
      decision: 'APPROVE',
      nowMs: h.now + 200,
    });
    assert.equal(approved.status, 'approved');

    const grant = h.sqlite.prepare(`
      SELECT g.enabled, q.usage_limit, q.usage_period
      FROM platform_shop_feature_grants g
      JOIN saas_shop_feature_quotas q ON q.shop_id = g.shop_id AND q.feature_key = g.feature_key
      WHERE g.shop_id = ? AND g.feature_key = 'pos.receipt_print'
    `).get(h.shopA);
    assert.equal(grant.enabled, 1);
    assert.equal(grant.usage_limit, 100);
    assert.equal(grant.usage_period, 'LIFETIME');

    // 3. Rejected refund frees cumulative refund cap capacity
    const rFull = await createSaasRefund(h.controlDb, h.adminToken, {
      paymentId: pay.payment.id,
      amountMinor: 10000,
      method: 'ROCKET',
      reason: 'Full refund request 1',
      nowMs: h.now + 300,
    });
    assert.equal(rFull.status, 'created');
    const rBlocked = await createSaasRefund(h.controlDb, h.adminToken, {
      paymentId: pay.payment.id,
      amountMinor: 1,
      method: 'ROCKET',
      reason: 'Blocked while full refund pending',
      nowMs: h.now + 310,
    });
    assert.equal(rBlocked.status, 'conflict');

    const rReject = await callAdminApi(env, h.adminToken, '/api/platform/saas/refunds/process', {
      body: { refundId: rFull.refund.id, decision: 'REJECT', note: 'Duplicate request' },
    });
    assert.equal(rReject.status, 200);
    const rAfterReject = await createSaasRefund(h.controlDb, h.adminToken, {
      paymentId: pay.payment.id,
      amountMinor: 10000,
      method: 'ROCKET',
      reason: 'Re-requested after rejection',
      nowMs: h.now + 320,
    });
    assert.equal(rAfterReject.status, 'created');

    // 4. Concurrent double-start on same approved support request wins ONCE
    const baseMs = Date.now();
    const sReq = await createSaasSupportRequest(h.controlDb, h.adminToken, {
      shopId: h.shopB,
      reason: 'Concurrent double-start guard test',
      nowMs: baseMs,
    });
    assert.equal(sReq.status, 'created');
    h.sqlite.prepare(`
      UPDATE saas_support_access_requests
      SET status = 'APPROVED', decided_at_ms = ?, approved_until_ms = ?
      WHERE request_id = ?
    `).run(baseMs + 100, baseMs + 1_800_000, sReq.request.requestId);

    const [st1, st2] = await Promise.all([
      startSaasSupportSession(h.controlDb, h.adminToken, { shopId: h.shopB, requestId: sReq.request.requestId, nowMs: baseMs + 200 }),
      startSaasSupportSession(h.controlDb, h.adminToken, { shopId: h.shopB, requestId: sReq.request.requestId, nowMs: baseMs + 200 }),
    ]);
    assert.deepEqual([st1.status, st2.status].sort(), ['conflict', 'started']);
    assert.equal(
      h.sqlite.prepare('SELECT COUNT(*) AS n FROM saas_support_sessions WHERE request_id = ?').get(sReq.request.requestId).n,
      1,
    );

    // 5. Encrypted browser-first-factor (AES-GCM) TOTP emergency override works without PLATFORM_TOTP_SECRET
    const encKeyHex = 'a'.repeat(64);
    const secretBytes = Uint8Array.from(TEST_TOTP_SECRET.match(/../g), b => Number.parseInt(b, 16));
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const aesKey = await crypto.subtle.importKey(
      'raw',
      Uint8Array.from(encKeyHex.match(/../g), b => Number.parseInt(b, 16)),
      'AES-GCM',
      false,
      ['encrypt'],
    );
    const enc = new Uint8Array(await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv, additionalData: new TextEncoder().encode('shererp:platform:first-factor:v1') },
      aesKey,
      secretBytes,
    ));
    const ciphertext = `${btoa(String.fromCharCode(...iv))}.${btoa(String.fromCharCode(...enc))}`;
    h.sqlite.prepare('INSERT INTO platform_browser_first_factor(singleton, encrypted_secret) VALUES (1, ?)')
      .run(ciphertext);

    const liveCode = await generateTotpCode(TEST_TOTP_SECRET, baseMs + 500);
    const encOverride = await startSaasSupportSession(h.controlDb, h.adminToken, {
      shopId: h.shopB,
      overrideMode: true,
      totpCode: liveCode,
      reason: 'Encrypted browser factor TOTP override proof',
      env: { PLATFORM_FACTOR_ENCRYPTION_KEY: encKeyHex },
      nowMs: baseMs + 500,
    });
    assert.equal(encOverride.status, 'started');
    assert.equal(encOverride.session.ownerVisible, false);
  } finally {
    h.close();
  }
});

test('M14-W1 Rebuild-1 Finding #1: 0019 re-apply is 100% lossless for feature usage quotas and quota event metadata', async () => {
  const h = await openControlDb({ apply0019: true, seedLegacyShops: true });
  try {
    const granted = await setPlatformShopFeatureGrant(h.controlDb, h.adminToken, {
      shopId: h.shopA,
      featureKey: 'pos.receipt_print',
      enabled: true,
      grantType: 'GRANT',
      usageLimit: 50,
      usagePeriod: 'MONTHLY',
      reason: 'Monthly receipt print quota before re-apply',
      nowMs: h.now + 1000,
    });
    assert.equal(granted.status, 'granted');

    // Simulate consumed quota state in DB (usage_used=17, usage_period_key='2026-12')
    const hasQuotaTable = h.sqlite.prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'saas_shop_feature_quotas'",
    ).get();
    if (hasQuotaTable) {
      h.sqlite.prepare(
        "UPDATE saas_shop_feature_quotas SET usage_used = 17, usage_period_key = '2026-12' WHERE shop_id = ? AND feature_key = 'pos.receipt_print'",
      ).run(h.shopA);
    } else {
      h.sqlite.prepare(
        "UPDATE platform_shop_feature_grants SET usage_used = 17, usage_period_key = '2026-12' WHERE shop_id = ? AND feature_key = 'pos.receipt_print'",
      ).run(h.shopA);
    }

    // Re-apply 0019 directly -> MUST NOT lose usage_limit, usage_used, usage_period, usage_period_key, or event metadata!
    h.sqlite.exec(readFileSync(MIGRATION_0019_PATH, 'utf8'));
    assert.equal(h.sqlite.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
    assert.deepEqual(h.sqlite.prepare('PRAGMA foreign_key_check').all(), []);

    const listed = await listPlatformShopFeatureGrants(h.controlDb, h.adminToken, { shopId: h.shopA });
    assert.equal(listed.status, 'ok');
    const grant = listed.grants.find(g => g.featureKey === 'pos.receipt_print');
    assert.ok(grant, 'pos.receipt_print grant must survive 0019 re-apply');
    assert.equal(grant.usageLimit, 50);
    assert.equal(grant.usageUsed, 17);
    assert.equal(grant.usagePeriod, 'MONTHLY');
    assert.equal(grant.usagePeriodKey, '2026-12');

    const ev = listed.events.find(e => e.featureKey === 'pos.receipt_print');
    assert.ok(ev, 'pos.receipt_print grant event must survive 0019 re-apply');
    assert.equal(ev.usageLimit, 50);
    assert.equal(ev.usagePeriod, 'MONTHLY');
  } finally {
    h.close();
  }
});

test('M14-W1 Rebuild-1 Finding #2: HTTP routes strictly allowlist body fields and never trust client-supplied nowMs', async () => {
  const h = await openControlDb({ apply0019: true, seedLegacyShops: true });
  try {
    const env = adminWorkerEnv(h.controlDb);
    const ownerAccountId = h.sqlite.prepare('SELECT owner_account_id FROM saas_shop_billing_state WHERE shop_id = ?').get(h.shopA).owner_account_id;
    const realNow = Date.now();

    // 1. Expired offer MUST NOT be bypassed by backdating body.nowMs
    const pastFrom = realNow - 10 * 24 * 60 * 60 * 1000;
    const pastTo = realNow - 2 * 24 * 60 * 60 * 1000;
    const offerRes = await callAdminApi(env, h.adminToken, '/api/platform/saas/catalog/upsert', {
      body: {
        entity: 'offer',
        code: 'EXPIRED90',
        name: 'Expired 90% Off',
        discountType: 'PERCENT',
        discountValue: 90,
        validFromMs: pastFrom,
        validToMs: pastTo,
        status: 'ACTIVE',
      },
    });
    assert.equal(offerRes.status, 200);

    const forgedOfferInv = await callAdminApi(env, h.adminToken, '/api/platform/saas/invoices/create', {
      body: {
        ownerAccountId,
        shopId: h.shopA,
        kind: 'PLAN_RENEWAL',
        planCode: 'PLUS',
        offerCode: 'EXPIRED90',
        months: 1,
        nowMs: pastTo - 60_000,
      },
    });
    assert.equal(forgedOfferInv.status, 400, 'Client nowMs must NOT revive an expired offer');

    // 2. Expired Owner support approval MUST NOT be bypassed by backdating body.nowMs
    const expiredReqId = crypto.randomUUID();
    h.sqlite.prepare(`
      INSERT INTO saas_support_access_requests(
        request_id, shop_id, owner_account_id, requested_by_subject, reason,
        status, requested_at_ms, request_expires_at_ms, decided_at_ms, approved_until_ms
      ) VALUES (?, ?, ?, 'super-admin-m14', 'Old expired consent request', 'APPROVED', ?, ?, ?, ?)
    `).run(expiredReqId, h.shopA, ownerAccountId, realNow - 7_200_000, realNow - 5_400_000, realNow - 7_000_000, realNow - 5_200_000);

    const forgedStart = await callAdminApi(env, h.adminToken, '/api/platform/saas/support/sessions/start', {
      body: {
        shopId: h.shopA,
        requestId: expiredReqId,
        nowMs: realNow - 6_000_000,
      },
    });
    assert.equal(forgedStart.status, 409, 'Client nowMs must NOT start a session from an expired approval');

    // 3. Expired support session MUST NOT be resurrected via backdated body.nowMs on extend
    const adminHash = await hashOpaqueSessionToken(h.adminToken);
    const expiredSid = crypto.randomUUID();
    h.sqlite.prepare(`
      INSERT INTO saas_support_sessions(
        session_id, shop_id, request_id, access_mode, owner_visible,
        actor_subject, admin_session_hash, reason, totp_otp_step,
        started_at_ms, expires_at_ms, max_expires_at_ms, extensions_count, ended_at_ms
      ) VALUES (?, ?, ?, 'OWNER_APPROVED', 1, 'super-admin-m14', ?, 'Expired session test', NULL, ?, ?, ?, 0, NULL)
    `).run(expiredSid, h.shopA, expiredReqId, adminHash, realNow - 4_200_000, realNow - 3_600_000, realNow - 600_000);

    const forgedExtend = await callAdminApi(env, h.adminToken, '/api/platform/saas/support/sessions/extend', {
      body: {
        sessionId: expiredSid,
        addMinutes: 10,
        nowMs: realNow - 4_000_000,
      },
    });
    assert.equal(forgedExtend.status, 409, 'Client nowMs must NOT resurrect an expired support session');

    // 4. Forged year-2099 nowMs on TOTP override MUST be ignored (session uses server clock)
    const year2099 = Date.UTC(2099, 0, 1);
    const liveCode = await generateTotpCode(TEST_TOTP_SECRET, Date.now());
    const overrideRes = await callAdminApi(env, h.adminToken, '/api/platform/saas/support/sessions/start', {
      body: {
        shopId: h.shopA,
        overrideMode: true,
        totpCode: liveCode,
        reason: 'Verify server clock enforced over forged nowMs',
        nowMs: year2099,
      },
    });
    assert.equal(overrideRes.status, 200);
    const overrideJson = await overrideRes.json();
    assert.ok(Math.abs(overrideJson.session.startedAtMs - Date.now()) < 10_000, 'startedAtMs must use real server clock');
  } finally {
    h.close();
  }
});

test('M14-W1 Rebuild-1 Finding #3: TOTP emergency override prevents same-step replay across shops and throttles >5 failed attempts/60s', async () => {
  const h = await openControlDb({ apply0019: true, seedLegacyShops: true });
  try {
    const env = adminWorkerEnv(h.controlDb);
    const baseMs = Math.floor(Date.now() / 30_000) * 30_000 + 5_000;
    const code1 = await generateTotpCode(TEST_TOTP_SECRET, baseMs);

    // 1. First use succeeds
    const first = await startSaasSupportSession(h.controlDb, h.adminToken, {
      shopId: h.shopA,
      overrideMode: true,
      totpCode: code1,
      reason: 'Legitimate emergency override #1',
      env: { PLATFORM_TOTP_SECRET: TEST_TOTP_SECRET },
      nowMs: baseMs,
    });
    assert.equal(first.status, 'started');

    // 2. Replaying exact same TOTP code on shopA OR shopB MUST be rejected!
    const replaySameShop = await startSaasSupportSession(h.controlDb, h.adminToken, {
      shopId: h.shopA,
      overrideMode: true,
      totpCode: code1,
      reason: 'Replay attempt on same shop',
      env: { PLATFORM_TOTP_SECRET: TEST_TOTP_SECRET },
      nowMs: baseMs + 1_000,
    });
    assert.equal(replaySameShop.status, 'totp-denied');

    const replayOtherShop = await startSaasSupportSession(h.controlDb, h.adminToken, {
      shopId: h.shopB,
      overrideMode: true,
      totpCode: code1,
      reason: 'Replay attempt across shops',
      env: { PLATFORM_TOTP_SECRET: TEST_TOTP_SECRET },
      nowMs: baseMs + 2_000,
    });
    assert.equal(replayOtherShop.status, 'totp-denied');

    // 3. Next 30-second TOTP step succeeds cleanly
    const nextStepMs = baseMs + 30_000;
    const code2 = await generateTotpCode(TEST_TOTP_SECRET, nextStepMs);
    const second = await startSaasSupportSession(h.controlDb, h.adminToken, {
      shopId: h.shopB,
      overrideMode: true,
      totpCode: code2,
      reason: 'Next TOTP step emergency override',
      env: { PLATFORM_TOTP_SECRET: TEST_TOTP_SECRET },
      nowMs: nextStepMs,
    });
    assert.equal(second.status, 'started');

    // 4. Failed-attempt throttling: >5 attempts within 60s returns rate-limited (HTTP 429)
    const throttleBase = nextStepMs + 65_000;
    for (let i = 0; i < 5; i += 1) {
      const fail = await startSaasSupportSession(h.controlDb, h.adminToken, {
        shopId: h.shopA,
        overrideMode: true,
        totpCode: '000000',
        reason: `Brute force attempt ${i + 1}`,
        env: { PLATFORM_TOTP_SECRET: TEST_TOTP_SECRET },
        nowMs: throttleBase + i * 100,
      });
      assert.equal(fail.status, 'totp-denied');
    }
    const sixth = await startSaasSupportSession(h.controlDb, h.adminToken, {
      shopId: h.shopA,
      overrideMode: true,
      totpCode: await generateTotpCode(TEST_TOTP_SECRET, throttleBase + 600),
      reason: 'Sixth attempt within 60s must be rate-limited',
      env: { PLATFORM_TOTP_SECRET: TEST_TOTP_SECRET },
      nowMs: throttleBase + 600,
    });
    assert.equal(sixth.status, 'rate-limited');

    // HTTP route maps rate-limited -> 429
    const httpThrottleDb = await openControlDb({ apply0019: true, seedLegacyShops: true });
    try {
      const httpEnv = adminWorkerEnv(httpThrottleDb.controlDb);
      for (let i = 0; i < 5; i += 1) {
        const res = await callAdminApi(httpEnv, httpThrottleDb.adminToken, '/api/platform/saas/support/sessions/start', {
          body: { shopId: httpThrottleDb.shopA, overrideMode: true, totpCode: '000000', reason: `HTTP brute ${i + 1}` },
        });
        assert.equal(res.status, 403);
      }
      const res6 = await callAdminApi(httpEnv, httpThrottleDb.adminToken, '/api/platform/saas/support/sessions/start', {
        body: { shopId: httpThrottleDb.shopA, overrideMode: true, totpCode: '000000', reason: 'HTTP 6th brute attempt' },
      });
      assert.equal(res6.status, 429);
    } finally {
      httpThrottleDb.close();
    }
    void env;
  } finally {
    h.close();
  }
});

test('M14-W1 Rebuild-1 Finding #4: SMS ledger running balance uses monotonic SUM(delta_credits) immune to clock skew', async () => {
  const h = await openControlDb({ apply0019: true, seedLegacyShops: true });
  try {
    const ownerAccountId = h.sqlite.prepare('SELECT owner_account_id FROM saas_shop_billing_state WHERE shop_id = ?').get(h.shopA).owner_account_id;

    // Grant +500 at t+10ms
    const grant = await adjustSaasSmsCredits(h.controlDb, h.adminToken, {
      ownerAccountId,
      shopId: h.shopA,
      deltaCredits: 500,
      kind: 'GRANT',
      note: 'Initial +500 at t+10',
      nowMs: h.now + 10,
    });
    assert.equal(grant.status, 'ok');
    assert.equal(grant.balanceAfter, 500);

    // Debit -500 with skewed earlier timestamp t+5ms
    const debit1 = await adjustSaasSmsCredits(h.controlDb, h.adminToken, {
      ownerAccountId,
      shopId: h.shopA,
      deltaCredits: -500,
      kind: 'USAGE',
      note: 'Skewed debit -500 at t+5',
      nowMs: h.now + 5,
    });
    assert.equal(debit1.status, 'ok');
    assert.equal(debit1.balanceAfter, 0);

    // Second debit -500 at t+15ms MUST BE REJECTED (cannot double-spend to -500!)
    const debit2 = await adjustSaasSmsCredits(h.controlDb, h.adminToken, {
      ownerAccountId,
      shopId: h.shopA,
      deltaCredits: -500,
      kind: 'USAGE',
      note: 'Clock-skew double spend attempt at t+15',
      nowMs: h.now + 15,
    });
    assert.equal(debit2.status, 'conflict');
    assert.equal(debit2.code, 'INSUFFICIENT_SMS_BALANCE');

    const sumRow = h.sqlite.prepare('SELECT SUM(delta_credits) AS total FROM saas_sms_ledger WHERE owner_account_id = ?').get(ownerAccountId);
    assert.equal(sumRow.total, 0);

    const ledger = await listSaasSmsLedger(h.controlDb, h.adminToken, { ownerAccountId });
    assert.equal(ledger.balance, 0);
  } finally {
    h.close();
  }
});

test('M14-W1 Rebuild-1 Finding #5: Offer max_redemptions cap and ACTIVE status are enforced atomically on verifySaasPayment', async () => {
  const h = await openControlDb({ apply0019: true, seedLegacyShops: true });
  try {
    const env = adminWorkerEnv(h.controlDb);
    const ownerAccountId = h.sqlite.prepare('SELECT owner_account_id FROM saas_shop_billing_state WHERE shop_id = ?').get(h.shopA).owner_account_id;

    // Create ONCE50 offer with maxRedemptions = 1
    const offerRes = await callAdminApi(env, h.adminToken, '/api/platform/saas/catalog/upsert', {
      body: {
        entity: 'offer',
        code: 'ONCE50',
        name: 'Single-use 50% off',
        discountType: 'PERCENT',
        discountValue: 50,
        maxRedemptions: 1,
        status: 'ACTIVE',
      },
    });
    assert.equal(offerRes.status, 200);

    // Create 2 pending invoices with ONCE50 before paying either
    const inv1 = await createSaasInvoice(h.controlDb, h.adminToken, {
      ownerAccountId,
      shopId: h.shopA,
      kind: 'PLAN_RENEWAL',
      planCode: 'PRO',
      offerCode: 'ONCE50',
      months: 1,
      description: 'Renewal 1 with ONCE50',
      nowMs: h.now + 100,
    });
    const inv2 = await createSaasInvoice(h.controlDb, h.adminToken, {
      ownerAccountId,
      shopId: h.shopA,
      kind: 'PLAN_RENEWAL',
      planCode: 'PRO',
      offerCode: 'ONCE50',
      months: 1,
      description: 'Renewal 2 with ONCE50',
      nowMs: h.now + 101,
    });
    assert.equal(inv1.status, 'ok');
    assert.equal(inv2.status, 'ok');
    assert.equal(inv1.invoice.amountMinor, 19950);
    assert.equal(inv2.invoice.amountMinor, 19950);

    const p1 = await submitSaasPaymentProof(h.controlDb, {
      invoiceId: inv1.invoice.id,
      ownerAccountId,
      shopId: h.shopA,
      method: 'BKASH',
      trxId: 'TRX-ONCE-001',
      amountMinor: 19950,
      nowMs: h.now + 200,
    });
    const p2 = await submitSaasPaymentProof(h.controlDb, {
      invoiceId: inv2.invoice.id,
      ownerAccountId,
      shopId: h.shopA,
      method: 'BKASH',
      trxId: 'TRX-ONCE-002',
      amountMinor: 19950,
      nowMs: h.now + 201,
    });
    assert.equal(p1.status, 'created');
    assert.equal(p2.status, 'created');

    // Approve 1st -> succeeds; approve 2nd -> MUST fail atomically with conflict!
    const v1 = await verifySaasPayment(h.controlDb, h.adminToken, { paymentId: p1.payment.id, decision: 'APPROVE', nowMs: h.now + 300 });
    assert.equal(v1.status, 'approved');
    const v2 = await verifySaasPayment(h.controlDb, h.adminToken, { paymentId: p2.payment.id, decision: 'APPROVE', nowMs: h.now + 301 });
    assert.equal(v2.status, 'conflict');
    assert.equal(v2.code, 'OFFER_EXHAUSTED_OR_INACTIVE');

    assert.equal(h.sqlite.prepare("SELECT redemptions_count FROM saas_offers WHERE code = 'ONCE50'").get().redemptions_count, 1);
    assert.equal(h.sqlite.prepare('SELECT status FROM saas_payments WHERE id = ?').get(p2.payment.id).status, 'VERIFICATION_PENDING');
    assert.equal(h.sqlite.prepare('SELECT status FROM saas_invoices WHERE id = ?').get(inv2.invoice.id).status, 'VERIFICATION_PENDING');

    // SQL CHECK on saas_offers enforces redemptions_count <= max_redemptions directly
    assert.throws(() => {
      h.sqlite.prepare("UPDATE saas_offers SET redemptions_count = 2 WHERE code = 'ONCE50'").run();
    }, /CHECK/i);
  } finally {
    h.close();
  }
});

test('M14-W1 Rebuild-1 Finding #6 & #8: Cross-owner shopId spoofing, amount mismatch, case-insensitive TrxID, and operationId replay separation', async () => {
  const h = await openControlDb({ apply0019: true, seedLegacyShops: true });
  try {
    const ownerA = h.sqlite.prepare('SELECT owner_account_id FROM saas_shop_billing_state WHERE shop_id = ?').get(h.shopA).owner_account_id;
    const ownerOther = h.sqlite.prepare('SELECT owner_account_id FROM saas_shop_billing_state WHERE shop_id = ?').get(h.shopFallback).owner_account_id;
    assert.notEqual(ownerA, ownerOther);

    // 1. Cross-owner shopId on createSaasInvoice & adjustSaasSmsCredits MUST be rejected
    const crossInv = await createSaasInvoice(h.controlDb, h.adminToken, {
      ownerAccountId: ownerA,
      shopId: h.shopFallback,
      kind: 'ADDON',
      addonCode: 'RECEIPT_PRINT_100',
      description: 'Cross-owner spoof invoice',
      nowMs: h.now + 100,
    });
    assert.equal(crossInv.status, 'invalid');

    const crossSms = await adjustSaasSmsCredits(h.controlDb, h.adminToken, {
      ownerAccountId: ownerA,
      shopId: h.shopFallback,
      deltaCredits: 100,
      kind: 'GRANT',
      nowMs: h.now + 110,
    });
    assert.equal(crossSms.status, 'invalid');

    // 2. Owner A legitimate invoice -> submitting payment with Owner B's shopId MUST fail
    const invA = await createSaasInvoice(h.controlDb, h.adminToken, {
      ownerAccountId: ownerA,
      shopId: h.shopA,
      kind: 'ADDON',
      addonCode: 'RECEIPT_PRINT_100',
      description: 'Owner A print pack',
      nowMs: h.now + 120,
    });
    assert.equal(invA.status, 'ok');

    const spoofPay = await submitSaasPaymentProof(h.controlDb, {
      invoiceId: invA.invoice.id,
      ownerAccountId: ownerA,
      shopId: h.shopFallback,
      method: 'BKASH',
      trxId: 'TRX-SPOOF-01',
      amountMinor: 10000,
      nowMs: h.now + 130,
    });
    assert.equal(spoofPay.status, 'invalid');

    // 3. Payment amount mismatch (1 vs 10000) MUST fail on submit
    const shortPay = await submitSaasPaymentProof(h.controlDb, {
      invoiceId: invA.invoice.id,
      ownerAccountId: ownerA,
      shopId: h.shopA,
      method: 'BKASH',
      trxId: 'TRX-SHORT-01',
      amountMinor: 1,
      nowMs: h.now + 140,
    });
    assert.equal(shortPay.status, 'invalid');

    // 4. Case-insensitive TrxID: submit mixed-case 'trx-Case-777' -> stored uppercase 'TRX-CASE-777', duplicate 'TrX-cAsE-777' fails 409
    const okPay = await submitSaasPaymentProof(h.controlDb, {
      invoiceId: invA.invoice.id,
      ownerAccountId: ownerA,
      shopId: h.shopA,
      method: 'BKASH',
      trxId: '  trx-Case-777  ',
      amountMinor: 10000,
      operationId: 'op-pay-case-777',
      nowMs: h.now + 150,
    });
    assert.equal(okPay.status, 'created');
    assert.equal(okPay.payment.trxId, 'TRX-CASE-777');

    // Replay same operationId returns idempotentReplay: true (NOT DUPLICATE_TRX_ID!)
    const opReplay = await submitSaasPaymentProof(h.controlDb, {
      invoiceId: invA.invoice.id,
      ownerAccountId: ownerA,
      shopId: h.shopA,
      method: 'BKASH',
      trxId: 'trx-Case-777',
      amountMinor: 10000,
      operationId: 'op-pay-case-777',
      nowMs: h.now + 155,
    });
    assert.equal(opReplay.status, 'created');
    assert.equal(opReplay.idempotentReplay, true);
    assert.equal(opReplay.payment.id, okPay.payment.id);

    // Different invoice + different case of same TrxID MUST collide with DUPLICATE_TRX_ID
    const invA2 = await createSaasInvoice(h.controlDb, h.adminToken, {
      ownerAccountId: ownerA,
      shopId: h.shopA,
      kind: 'ADDON',
      addonCode: 'RECEIPT_PRINT_100',
      description: 'Second print pack',
      nowMs: h.now + 160,
    });
    const dupCasePay = await submitSaasPaymentProof(h.controlDb, {
      invoiceId: invA2.invoice.id,
      ownerAccountId: ownerA,
      shopId: h.shopA,
      method: 'BKASH',
      trxId: 'TrX-cAsE-777',
      amountMinor: 10000,
      nowMs: h.now + 165,
    });
    assert.equal(dupCasePay.status, 'conflict');
    assert.equal(dupCasePay.code, 'DUPLICATE_TRX_ID');

    // SQL CHECK rejects lowercase trx_id inserted directly
    assert.throws(() => {
      h.sqlite.prepare(`
        INSERT INTO saas_payments(
          id, payment_number, operation_id, invoice_id, owner_account_id, shop_id,
          method, sender_number, trx_id, amount_minor, reference_note, status, created_at_ms
        ) VALUES (?, 'PAY-LOWER-1', NULL, ?, ?, ?, 'BKASH', '', 'lower-trx-1', 10000, '', 'VERIFICATION_PENDING', ?)
      `).run(crypto.randomUUID(), invA2.invoice.id, ownerA, h.shopA, h.now + 170);
    }, /CHECK/i);

    // 5. Verify direct-DB mismatched amount payment fails verifySaasPayment with AMOUNT_MISMATCH
    const tamperedPayId = crypto.randomUUID();
    h.sqlite.prepare("UPDATE saas_invoices SET status = 'VERIFICATION_PENDING' WHERE id = ?").run(invA2.invoice.id);
    h.sqlite.prepare(`
      INSERT INTO saas_payments(
        id, payment_number, operation_id, invoice_id, owner_account_id, shop_id,
        method, sender_number, trx_id, amount_minor, reference_note, status, created_at_ms
      ) VALUES (?, 'PAY-TAMPER-1', NULL, ?, ?, ?, 'BKASH', '', 'TRX-TAMPER-1', 1, '', 'VERIFICATION_PENDING', ?)
    `).run(tamperedPayId, invA2.invoice.id, ownerA, h.shopA, h.now + 175);
    const tamperedVerify = await verifySaasPayment(h.controlDb, h.adminToken, {
      paymentId: tamperedPayId,
      decision: 'APPROVE',
      nowMs: h.now + 180,
    });
    assert.equal(tamperedVerify.status, 'conflict');
    assert.equal(tamperedVerify.code, 'AMOUNT_MISMATCH');

    // Victim shopFallback NEVER received any feature grant
    const victimGrant = h.sqlite.prepare("SELECT * FROM platform_shop_feature_grants WHERE shop_id = ?").get(h.shopFallback);
    assert.equal(victimGrant, undefined);
  } finally {
    h.close();
  }
});

test('M14-W1 Rebuild-1 Finding #7: extendSaasSupportSession (OWNER_APPROVED) is blocked in SQL if shop is security-frozen or consent revoked', async () => {
  const h = await openControlDb({ apply0019: true, seedLegacyShops: true });
  try {
    const baseMs = Date.now();
    // Session 1 on shopA -> freeze shopA -> extend MUST be blocked!
    const reqA = await createSaasSupportRequest(h.controlDb, h.adminToken, {
      shopId: h.shopA,
      reason: 'Check freeze during active support session',
      nowMs: baseMs,
    });
    h.sqlite.prepare("UPDATE saas_support_access_requests SET status = 'APPROVED', decided_at_ms = ?, approved_until_ms = ? WHERE request_id = ?")
      .run(baseMs + 50, baseMs + 1_800_000, reqA.request.requestId);
    const sessA = await startSaasSupportSession(h.controlDb, h.adminToken, {
      shopId: h.shopA,
      requestId: reqA.request.requestId,
      nowMs: baseMs + 100,
    });
    assert.equal(sessA.status, 'started');

    const frozen = await freezeOwnerShop({ CONTROL_DB: h.controlDb }, h.adminToken, {
      shopId: h.shopA,
      reason: 'Freeze mid-session',
      nowMs: baseMs + 200,
    });
    assert.equal(frozen.status, 'frozen');

    const extFrozen = await extendSaasSupportSession(h.controlDb, h.adminToken, {
      sessionId: sessA.session.sessionId,
      addMinutes: 10,
      nowMs: baseMs + 300,
    });
    assert.equal(extFrozen.status, 'conflict');

    // Session 2 on shopB -> Owner revokes request -> extend MUST be blocked!
    const reqB = await createSaasSupportRequest(h.controlDb, h.adminToken, {
      shopId: h.shopB,
      reason: 'Check owner revocation during active support session',
      nowMs: baseMs + 400,
    });
    h.sqlite.prepare("UPDATE saas_support_access_requests SET status = 'APPROVED', decided_at_ms = ?, approved_until_ms = ? WHERE request_id = ?")
      .run(baseMs + 450, baseMs + 1_800_000, reqB.request.requestId);
    const sessB = await startSaasSupportSession(h.controlDb, h.adminToken, {
      shopId: h.shopB,
      requestId: reqB.request.requestId,
      nowMs: baseMs + 500,
    });
    assert.equal(sessB.status, 'started');

    h.sqlite.prepare("UPDATE saas_support_access_requests SET status = 'REVOKED', revoked_at_ms = ? WHERE request_id = ?")
      .run(baseMs + 600, reqB.request.requestId);

    const extRevoked = await extendSaasSupportSession(h.controlDb, h.adminToken, {
      sessionId: sessB.session.sessionId,
      addMinutes: 10,
      nowMs: baseMs + 700,
    });
    assert.equal(extRevoked.status, 'conflict');
  } finally {
    h.close();
  }
});

test('M14-W1 Rebuild-1 Finding #9: Multi-shop recoverOwnerAccountGmail fences real sibling Shop D1 write grants fail-closed and leaves other owners untouched', async () => {
  const h = await openControlDb({ apply0019: true, seedLegacyShops: true });
  const shopSqlA = new DatabaseSync(':memory:');
  const shopSqlB = new DatabaseSync(':memory:');
  try {
    const idSql = readFileSync('staging-migrations/shop-identity/0001_shop_identity.sql', 'utf8');
    const grantSql = readFileSync('staging-migrations/shop-owner-write/0002_shop_owner_write_grant.sql', 'utf8');
    const leaseSql = readFileSync('staging-migrations/shop-owner-write/0004_owner_write_lease.sql', 'utf8');

    const bindA = h.sqlite.prepare('SELECT database_id, database_marker FROM platform_shop_bindings WHERE shop_id = ?').get(h.shopA);
    const bindB = h.sqlite.prepare('SELECT database_id, database_marker FROM platform_shop_bindings WHERE shop_id = ?').get(h.shopB);

    // Wire provisioning pool bindings & real Shop D1s for both sibling shops
    h.sqlite.prepare(`
      INSERT INTO platform_shop_provisioning(shop_id, owner_email, database_marker, stage, database_id, binding_key, allocation_evidence)
      VALUES (?, 'legacy.owner@gmail.com', ?, 'allocated', ?, 'SHOP_POOL_01', 'test-pool-1')
    `).run(h.shopA, bindA.database_marker, bindA.database_id);
    h.sqlite.prepare(`
      INSERT INTO platform_shop_provisioning(shop_id, owner_email, database_marker, stage, database_id, binding_key, allocation_evidence)
      VALUES (?, 'legacy.owner@gmail.com', ?, 'allocated', ?, 'SHOP_POOL_02', 'test-pool-2')
    `).run(h.shopB, bindB.database_marker, bindB.database_id);

    const initShopDb = (sq, shopId, bind) => {
      sq.exec(idSql);
      sq.prepare('INSERT INTO shop_identity(singleton, shop_id, database_id, database_marker) VALUES (1, ?, ?, ?)')
        .run(shopId, bind.database_id, bind.database_marker);
      sq.exec(grantSql);
      sq.exec(leaseSql);
      return createRealD1Adapter(sq);
    };

    const shopDbA = initShopDb(shopSqlA, h.shopA, bindA);
    const shopDbB = initShopDb(shopSqlB, h.shopB, bindB);

    const tokA = '1'.repeat(64);
    const tokB = '2'.repeat(64);
    const hashA = await hashOpaqueSessionToken(tokA);
    const hashB = await hashOpaqueSessionToken(tokB);
    const exp = Date.now() + 600_000;

    assert.equal(await publishOwnerWriteGrant(shopDbA, { shopId: h.shopA, databaseId: bindA.database_id, databaseMarker: bindA.database_marker }, tokA, 1, exp), true);
    assert.equal(await publishOwnerWriteGrant(shopDbB, { shopId: h.shopB, databaseId: bindB.database_id, databaseMarker: bindB.database_marker }, tokB, 1, exp), true);

    h.sqlite.prepare('INSERT INTO platform_shop_owner_sessions(shop_id, token_hash, issued_at_ms) VALUES (?, ?, ?)').run(h.shopA, hashA, h.now);
    h.sqlite.prepare('INSERT INTO platform_shop_owner_sessions(shop_id, token_hash, issued_at_ms) VALUES (?, ?, ?)').run(h.shopB, hashB, h.now);
    h.sqlite.prepare('INSERT INTO platform_owner_grant_claim(shop_id, token_hash, generation) VALUES (?, ?, 1)').run(h.shopA, hashA);
    h.sqlite.prepare('INSERT INTO platform_owner_grant_claim(shop_id, token_hash, generation) VALUES (?, ?, 1)').run(h.shopB, hashB);

    // Record unrelated Owner 2 email before recovery
    const otherOwnerBefore = h.sqlite.prepare(
      'SELECT oa.primary_email FROM saas_shop_billing_state bs JOIN saas_owner_accounts oa ON oa.owner_account_id = bs.owner_account_id WHERE bs.shop_id = ?',
    ).get(h.shopFallback).primary_email;

    // 1. Fail-closed partial fencing: missing SHOP_POOL_02 MUST abort without mutating Control D1 approvals!
    const partialFail = await recoverOwnerAccountGmail(
      { CONTROL_DB: h.controlDb, SHOP_POOL_01: shopDbA },
      h.adminToken,
      {
        shopId: h.shopA,
        newGmail: 'rotated.both@gmail.com',
        reason: 'Partial fence fail-closed check',
        applyToAllOwnerShops: true,
        nowMs: h.now + 1000,
      },
    );
    assert.equal(partialFail.status, 'unavailable');
    assert.equal(h.sqlite.prepare('SELECT email FROM platform_owner_gmail_approvals WHERE shop_id = ?').get(h.shopA).email, 'legacy.owner@gmail.com');
    assert.equal(h.sqlite.prepare('SELECT email FROM platform_owner_gmail_approvals WHERE shop_id = ?').get(h.shopB).email, 'legacy.owner@gmail.com');

    // 2. Full recovery with both SHOP_POOL_01 and SHOP_POOL_02 fences BOTH Shop D1 write grants & rotates both shops
    const ok = await recoverOwnerAccountGmail(
      { CONTROL_DB: h.controlDb, SHOP_POOL_01: shopDbA, SHOP_POOL_02: shopDbB },
      h.adminToken,
      {
        shopId: h.shopA,
        newGmail: 'rotated.both@gmail.com',
        reason: 'Full multi-shop recovery with write grant fencing',
        applyToAllOwnerShops: true,
        nowMs: h.now + 2000,
      },
    );
    assert.equal(ok.status, 'recovered');
    assert.equal(ok.writeGrantFenced, true);
    assert.deepEqual([...ok.recoveredShopIds].sort(), [h.shopA, h.shopB].sort());

    assert.equal(shopSqlA.prepare('SELECT enabled FROM shop_owner_write_grant WHERE singleton = 1').get().enabled, 0);
    assert.equal(shopSqlB.prepare('SELECT enabled FROM shop_owner_write_grant WHERE singleton = 1').get().enabled, 0);
    assert.equal(h.sqlite.prepare('SELECT COUNT(*) AS n FROM platform_owner_grant_claim WHERE shop_id IN (?, ?)').get(h.shopA, h.shopB).n, 0);
    assert.equal(h.sqlite.prepare('SELECT email FROM platform_owner_gmail_approvals WHERE shop_id = ?').get(h.shopA).email, 'rotated.both@gmail.com');
    assert.equal(h.sqlite.prepare('SELECT email FROM platform_owner_gmail_approvals WHERE shop_id = ?').get(h.shopB).email, 'rotated.both@gmail.com');

    // Unrelated owner's shopFallback MUST remain untouched
    const otherOwnerAfter = h.sqlite.prepare(
      'SELECT oa.primary_email FROM saas_shop_billing_state bs JOIN saas_owner_accounts oa ON oa.owner_account_id = bs.owner_account_id WHERE bs.shop_id = ?',
    ).get(h.shopFallback).primary_email;
    assert.equal(otherOwnerAfter, otherOwnerBefore);
  } finally {
    shopSqlA.close();
    shopSqlB.close();
    h.close();
  }
});

test('M14-W1 Rebuild-1 Finding #8: Concurrent operation_id UNIQUE race returns idempotentReplay: true instead of DUPLICATE_TRX_ID or throw', async () => {
  const h = await openControlDb({ apply0019: true, seedLegacyShops: true });
  try {
    const ownerA = h.sqlite.prepare('SELECT owner_account_id FROM saas_shop_billing_state WHERE shop_id = ?').get(h.shopA).owner_account_id;

    // Simulate a true concurrent race where pre-check SELECT returns null once, forcing the SQLite UNIQUE(operation_id) constraint inside db.batch()
    function makeRacyDb(tableName) {
      let skippedPrecheck = false;
      return {
        prepare(sql) {
          const base = h.controlDb.prepare(sql);
          const isOpPrecheck = new RegExp(`SELECT \\* FROM ${tableName} WHERE operation_id = \\?`, 'i').test(sql);
          return {
            bind(...args) {
              const bound = base.bind(...args);
              return {
                async first() {
                  if (isOpPrecheck && !skippedPrecheck) {
                    skippedPrecheck = true;
                    return null;
                  }
                  return bound.first();
                },
                all: () => bound.all(),
                run: () => bound.run(),
                _exec: () => bound._exec(),
              };
            },
            first: () => base.first(),
            all: () => base.all(),
            run: () => base.run(),
            _exec: () => base._exec(),
          };
        },
        batch: stmts => h.controlDb.batch(stmts),
      };
    }

    // 1. createSaasInvoice concurrent operation_id race
    const inv1 = await createSaasInvoice(h.controlDb, h.adminToken, {
      ownerAccountId: ownerA,
      shopId: h.shopA,
      kind: 'ADDON',
      addonCode: 'SMS_500',
      operationId: 'op-race-inv-001',
      nowMs: h.now + 100,
    });
    assert.equal(inv1.status, 'ok');
    const invRace = await createSaasInvoice(makeRacyDb('saas_invoices'), h.adminToken, {
      ownerAccountId: ownerA,
      shopId: h.shopA,
      kind: 'ADDON',
      addonCode: 'SMS_500',
      operationId: 'op-race-inv-001',
      nowMs: h.now + 100,
    });
    assert.equal(invRace.status, 'ok');
    assert.equal(invRace.idempotentReplay, true);
    assert.equal(invRace.invoice.id, inv1.invoice.id);

    // 2. submitSaasPaymentProof concurrent operation_id race (on a different UNPAID invoice so Statement 0 fires and hits UNIQUE on operation_id!)
    const inv2 = await createSaasInvoice(h.controlDb, h.adminToken, {
      ownerAccountId: ownerA,
      shopId: h.shopA,
      kind: 'ADDON',
      addonCode: 'SMS_500',
      operationId: 'op-race-inv-002',
      nowMs: h.now + 110,
    });
    const pay1 = await submitSaasPaymentProof(h.controlDb, {
      invoiceId: inv1.invoice.id,
      ownerAccountId: ownerA,
      shopId: h.shopA,
      method: 'BKASH',
      trxId: 'TRX-RACE-OP-1',
      amountMinor: 25000,
      operationId: 'op-race-pay-001',
      nowMs: h.now + 120,
    });
    assert.equal(pay1.status, 'created');
    const payRace = await submitSaasPaymentProof(makeRacyDb('saas_payments'), {
      invoiceId: inv2.invoice.id,
      ownerAccountId: ownerA,
      shopId: h.shopA,
      method: 'BKASH',
      trxId: 'TRX-RACE-OP-2',
      amountMinor: 25000,
      operationId: 'op-race-pay-001',
      nowMs: h.now + 120,
    });
    assert.equal(payRace.status, 'created');
    assert.equal(payRace.idempotentReplay, true);
    assert.equal(payRace.payment.id, pay1.payment.id);

    // 3. createSaasRefund concurrent operation_id race
    const vPay1 = await verifySaasPayment(h.controlDb, h.adminToken, { paymentId: pay1.payment.id, decision: 'APPROVE', nowMs: h.now + 130 });
    assert.equal(vPay1.status, 'approved');
    const rfd1 = await createSaasRefund(h.controlDb, h.adminToken, {
      paymentId: pay1.payment.id,
      amountMinor: 5000,
      method: 'BKASH',
      reason: 'Race refund test',
      operationId: 'op-race-rfd-001',
      nowMs: h.now + 140,
    });
    assert.equal(rfd1.status, 'created');
    const rfdRace = await createSaasRefund(makeRacyDb('saas_refunds'), h.adminToken, {
      paymentId: pay1.payment.id,
      amountMinor: 5000,
      method: 'BKASH',
      reason: 'Race refund test',
      operationId: 'op-race-rfd-001',
      nowMs: h.now + 140,
    });
    assert.equal(rfdRace.status, 'created');
    assert.equal(rfdRace.idempotentReplay, true);
    assert.equal(rfdRace.refund.id, rfd1.refund.id);

    // 4. adjustSaasSmsCredits concurrent operation_id race
    const sms1 = await adjustSaasSmsCredits(h.controlDb, h.adminToken, {
      ownerAccountId: ownerA,
      shopId: h.shopA,
      deltaCredits: 50,
      kind: 'GRANT',
      operationId: 'op-race-sms-001',
      nowMs: h.now + 150,
    });
    assert.equal(sms1.status, 'ok');
    const smsRace = await adjustSaasSmsCredits(makeRacyDb('saas_sms_ledger'), h.adminToken, {
      ownerAccountId: ownerA,
      shopId: h.shopA,
      deltaCredits: 50,
      kind: 'GRANT',
      operationId: 'op-race-sms-001',
      nowMs: h.now + 150,
    });
    assert.equal(smsRace.status, 'ok');
    assert.equal(smsRace.idempotentReplay, true);
    assert.equal(smsRace.entry.id, sms1.entryId);
  } finally {
    h.close();
  }
});

test('M14-W1 Rebuild-2 Blocking #1: 0019 backfill honors 0017 recovery overrides (ACTIVE & PENDING_REENROLL) and email resolution priority', async () => {
  const h = await openControlDb({ apply0019: false, seedLegacyShops: false });
  try {
    const now = h.now;
    // Shop 1: 0017 ACTIVE recovered shop (must use ro.approved_email + ro.subject, NEVER old compromised sub or old provisioning email)
    const shopActive = crypto.randomUUID();
    const dbActive = crypto.randomUUID();
    const markerActive = crypto.randomUUID();
    const inviteActive = '1'.repeat(63) + 'a';
    const recEventActive = crypto.randomUUID();

    h.sqlite.prepare('INSERT INTO platform_shop_reservations VALUES (?,?,?,?,?)')
      .run(shopActive, crypto.randomUUID(), 'Recovered Active Shop', 'super-admin-m14', now - 50_000);
    h.sqlite.prepare('INSERT INTO platform_shop_bindings VALUES (?,?,?,?,?)')
      .run(shopActive, dbActive, markerActive, 'super-admin-m14', now - 49_000);
    h.sqlite.prepare('INSERT INTO platform_shop_provisioning(shop_id, owner_email, database_marker, stage, database_id, binding_key, allocation_evidence) VALUES (?,?,?,?,?,?,?)')
      .run(shopActive, 'old.prov.active@gmail.com', markerActive, 'allocated', dbActive, 'SHOP_POOL_01', 'ev-1');
    h.sqlite.prepare('INSERT INTO platform_owner_gmail_approvals VALUES (?,?,?,?)')
      .run(shopActive, 'stale.approval.active@gmail.com', 'super-admin-m14', now - 48_000);
    h.sqlite.prepare('INSERT INTO platform_owner_invitations VALUES (?,?,?,?,?,?,?)')
      .run(inviteActive, shopActive, 'https://accounts.google.com', 'sub-compromised-active', 'super-admin-m14', now - 47_000, now + 60_000);
    h.sqlite.prepare('INSERT INTO platform_first_shop_owners VALUES (?,?,?,?,?)')
      .run(shopActive, inviteActive, 'https://accounts.google.com', 'sub-compromised-active', now - 46_000);
    h.sqlite.prepare(`
      INSERT INTO platform_owner_identities(identity_id, shop_id, identity_type, identity_key, mobile_key, status, security_epoch, created_at_ms)
      VALUES (?, ?, 'google_gmail', 'stale.identity.active@gmail.com', '01711111111', 'Active', 2, ?)
    `).run(crypto.randomUUID(), shopActive, now - 45_000);
    h.sqlite.prepare(`
      INSERT INTO platform_owner_recovery_events(event_id, shop_id, action, actor_subject, previous_gmail, new_gmail, new_security_epoch, reason, created_at_ms)
      VALUES (?, ?, 'RECOVER_OWNER_GMAIL', 'super-admin-m14', 'old.prov.active@gmail.com', 'recovered.active@gmail.com', 2, 'Active recovery', ?)
    `).run(recEventActive, shopActive, now - 44_000);
    h.sqlite.prepare(`
      INSERT INTO platform_owner_recovery_overrides(shop_id, recovery_event_id, approved_email, issuer, subject, security_epoch, status, updated_at_ms)
      VALUES (?, ?, 'recovered.active@gmail.com', 'https://accounts.google.com', 'sub-rotated-active-new', 2, 'ACTIVE', ?)
    `).run(shopActive, recEventActive, now - 43_000);

    // Shop 2: 0017 PENDING_REENROLL recovered shop (must use ro.approved_email + google_subject IS NULL, NEVER old compromised sub!)
    const shopPending = crypto.randomUUID();
    const dbPending = crypto.randomUUID();
    const markerPending = crypto.randomUUID();
    const invitePending = '2'.repeat(63) + 'b';
    const recEventPending = crypto.randomUUID();

    h.sqlite.prepare('INSERT INTO platform_shop_reservations VALUES (?,?,?,?,?)')
      .run(shopPending, crypto.randomUUID(), 'Recovered Pending Shop', 'super-admin-m14', now - 40_000);
    h.sqlite.prepare('INSERT INTO platform_shop_bindings VALUES (?,?,?,?,?)')
      .run(shopPending, dbPending, markerPending, 'super-admin-m14', now - 39_000);
    h.sqlite.prepare('INSERT INTO platform_shop_provisioning(shop_id, owner_email, database_marker, stage, database_id, binding_key, allocation_evidence) VALUES (?,?,?,?,?,?,?)')
      .run(shopPending, 'old.prov.pending@gmail.com', markerPending, 'allocated', dbPending, 'SHOP_POOL_02', 'ev-2');
    h.sqlite.prepare('INSERT INTO platform_owner_gmail_approvals VALUES (?,?,?,?)')
      .run(shopPending, 'old.approval.pending@gmail.com', 'super-admin-m14', now - 38_000);
    h.sqlite.prepare('INSERT INTO platform_owner_invitations VALUES (?,?,?,?,?,?,?)')
      .run(invitePending, shopPending, 'https://accounts.google.com', 'sub-compromised-pending', 'super-admin-m14', now - 37_000, now + 60_000);
    h.sqlite.prepare('INSERT INTO platform_first_shop_owners VALUES (?,?,?,?,?)')
      .run(shopPending, invitePending, 'https://accounts.google.com', 'sub-compromised-pending', now - 36_000);
    h.sqlite.prepare(`
      INSERT INTO platform_owner_recovery_events(event_id, shop_id, action, actor_subject, previous_gmail, new_gmail, new_security_epoch, reason, created_at_ms)
      VALUES (?, ?, 'RECOVER_OWNER_GMAIL', 'super-admin-m14', 'old.prov.pending@gmail.com', 'recovered.pending@gmail.com', 2, 'Pending reenroll recovery', ?)
    `).run(recEventPending, shopPending, now - 35_000);
    h.sqlite.prepare(`
      INSERT INTO platform_owner_recovery_overrides(shop_id, recovery_event_id, approved_email, issuer, subject, security_epoch, status, updated_at_ms)
      VALUES (?, ?, 'recovered.pending@gmail.com', NULL, NULL, 2, 'PENDING_REENROLL', ?)
    `).run(shopPending, recEventPending, now - 34_000);

    // Shop 3: Unrecovered shop with Active identity AND older provisioning email (Active identity MUST beat provisioning email; keeps first_shop_owners.subject)
    const shopIdentity = crypto.randomUUID();
    const dbIdentity = crypto.randomUUID();
    const markerIdentity = crypto.randomUUID();
    const inviteIdentity = '3'.repeat(63) + 'c';

    h.sqlite.prepare('INSERT INTO platform_shop_reservations VALUES (?,?,?,?,?)')
      .run(shopIdentity, crypto.randomUUID(), 'Active Identity Shop', 'super-admin-m14', now - 30_000);
    h.sqlite.prepare('INSERT INTO platform_shop_bindings VALUES (?,?,?,?,?)')
      .run(shopIdentity, dbIdentity, markerIdentity, 'super-admin-m14', now - 29_000);
    h.sqlite.prepare('INSERT INTO platform_shop_provisioning(shop_id, owner_email, database_marker, stage, database_id, binding_key, allocation_evidence) VALUES (?,?,?,?,?,?,?)')
      .run(shopIdentity, 'old.prov.only@gmail.com', markerIdentity, 'allocated', dbIdentity, 'SHOP_POOL_03', 'ev-3');
    h.sqlite.prepare('INSERT INTO platform_owner_invitations VALUES (?,?,?,?,?,?,?)')
      .run(inviteIdentity, shopIdentity, 'https://accounts.google.com', 'sub-normal-unrecovered', 'super-admin-m14', now - 28_000, now + 60_000);
    h.sqlite.prepare('INSERT INTO platform_first_shop_owners VALUES (?,?,?,?,?)')
      .run(shopIdentity, inviteIdentity, 'https://accounts.google.com', 'sub-normal-unrecovered', now - 27_000);
    h.sqlite.prepare(`
      INSERT INTO platform_owner_identities(identity_id, shop_id, identity_type, identity_key, mobile_key, status, security_epoch, created_at_ms)
      VALUES (?, ?, 'google_gmail', 'active.identity.older@gmail.com', '01722222222', 'Active', 1, ?)
    `).run(crypto.randomUUID(), shopIdentity, now - 26_000);
    h.sqlite.prepare(`
      INSERT INTO platform_owner_identities(identity_id, shop_id, identity_type, identity_key, mobile_key, status, security_epoch, created_at_ms)
      VALUES (?, ?, 'google_gmail', 'active.identity.newer@gmail.com', '01722222222', 'Active', 1, ?)
    `).run(crypto.randomUUID(), shopIdentity, now - 25_000);

    // Apply 0019 via splitSqlStatements
    const sql0019 = readFileSync(MIGRATION_0019_PATH, 'utf8');
    for (const stmt of splitSqlStatements(sql0019)) {
      h.sqlite.exec(stmt.endsWith(';') ? stmt : `${stmt};`);
    }
    assert.equal(h.sqlite.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
    assert.deepEqual(h.sqlite.prepare('PRAGMA foreign_key_check').all(), []);

    const rowActive = h.sqlite.prepare(`
      SELECT oa.primary_email, oa.google_subject, bs.billing_state, bs.legacy_full_access
      FROM saas_shop_billing_state bs
      JOIN saas_owner_accounts oa ON oa.owner_account_id = bs.owner_account_id
      WHERE bs.shop_id = ?
    `).get(shopActive);
    assert.equal(rowActive.primary_email, 'recovered.active@gmail.com');
    assert.equal(rowActive.google_subject, 'sub-rotated-active-new');
    assert.equal(rowActive.billing_state, 'ACTIVE');
    assert.equal(rowActive.legacy_full_access, 1);

    const rowPending = h.sqlite.prepare(`
      SELECT oa.primary_email, oa.google_subject, bs.billing_state, bs.legacy_full_access
      FROM saas_shop_billing_state bs
      JOIN saas_owner_accounts oa ON oa.owner_account_id = bs.owner_account_id
      WHERE bs.shop_id = ?
    `).get(shopPending);
    assert.equal(rowPending.primary_email, 'recovered.pending@gmail.com');
    assert.equal(rowPending.google_subject, null, 'PENDING_REENROLL recovered shop MUST NOT inherit superseded platform_first_shop_owners.subject');
    assert.equal(rowPending.billing_state, 'ACTIVE');
    assert.equal(rowPending.legacy_full_access, 1);

    const rowIdentity = h.sqlite.prepare(`
      SELECT oa.primary_email, oa.google_subject
      FROM saas_shop_billing_state bs
      JOIN saas_owner_accounts oa ON oa.owner_account_id = bs.owner_account_id
      WHERE bs.shop_id = ?
    `).get(shopIdentity);
    assert.equal(rowIdentity.primary_email, 'active.identity.newer@gmail.com', 'Active identity must take precedence over provisioning email');
    assert.equal(rowIdentity.google_subject, 'sub-normal-unrecovered');
  } finally {
    h.close();
  }
});

test('M14-W1 Rebuild-2 Blocking #2: 0019 chunked migration sentinel saas_shop_feature_quota_events is created in the final 15-statement chunk after all earlier tables & rebuilds', () => {
  const entry = CONTROL_D1_MIGRATIONS.find(m => m.path === MIGRATION_0019_PATH);
  assert.ok(entry, '0019 migration must be registered in CONTROL_D1_MIGRATIONS');
  assert.equal(entry.table, 'saas_shop_feature_quota_events');

  const stmts = splitSqlStatements(readFileSync(MIGRATION_0019_PATH, 'utf8'));
  const chunkSize = 15;
  const totalChunks = Math.ceil(stmts.length / chunkSize);
  const sentinelIdx = stmts.findIndex(s => /CREATE TABLE IF NOT EXISTS saas_shop_feature_quota_events\b/i.test(s));
  assert.ok(sentinelIdx >= 0, '0019 must create saas_shop_feature_quota_events');
  assert.equal(Math.floor(sentinelIdx / chunkSize) + 1, totalChunks, 'Sentinel table MUST be created in the final 15-statement chunk');

  const grantsRenameIdx = stmts.findIndex(s => /ALTER TABLE platform_shop_feature_grants_v19 RENAME TO platform_shop_feature_grants\b/i.test(s));
  const eventsRenameIdx = stmts.findIndex(s => /ALTER TABLE platform_shop_feature_grant_events_v19 RENAME TO platform_shop_feature_grant_events\b/i.test(s));
  assert.ok(grantsRenameIdx >= 0 && eventsRenameIdx >= 0);
  assert.ok(sentinelIdx > grantsRenameIdx && sentinelIdx > eventsRenameIdx, 'Sentinel table MUST come after both 0015 rebuild renames');
});

test('M14-W1 Rebuild-2 Blocking #3: listSaasSmsLedger never leaks cross-tenant entries for unknown shopId or ownerAccountId', async () => {
  const h = await openControlDb({ apply0019: true, seedLegacyShops: true });
  try {
    const ownerA = h.sqlite.prepare('SELECT owner_account_id FROM saas_shop_billing_state WHERE shop_id = ?').get(h.shopA).owner_account_id;
    const grant = await adjustSaasSmsCredits(h.controlDb, h.adminToken, {
      ownerAccountId: ownerA,
      shopId: h.shopA,
      deltaCredits: 500,
      kind: 'GRANT',
      note: 'Tenant A SMS credits',
      nowMs: h.now + 100,
    });
    assert.equal(grant.status, 'ok');

    const unknownShopRes = await listSaasSmsLedger(h.controlDb, h.adminToken, {
      shopId: crypto.randomUUID(),
    });
    assert.equal(unknownShopRes.status, 'ok');
    assert.equal(unknownShopRes.ownerAccountId, null);
    assert.equal(unknownShopRes.balance, 0);
    assert.deepEqual(unknownShopRes.entries, []);

    const unknownOwnerRes = await listSaasSmsLedger(h.controlDb, h.adminToken, {
      ownerAccountId: crypto.randomUUID(),
    });
    assert.equal(unknownOwnerRes.status, 'ok');
    assert.equal(unknownOwnerRes.ownerAccountId, null);
    assert.equal(unknownOwnerRes.balance, 0);
    assert.deepEqual(unknownOwnerRes.entries, []);

    const badFilterRes = await listSaasSmsLedger(h.controlDb, h.adminToken, {
      shopId: 'not-a-valid-uuid',
    });
    assert.equal(badFilterRes.status, 'ok');
    assert.equal(badFilterRes.ownerAccountId, null);
    assert.equal(badFilterRes.balance, 0);
    assert.deepEqual(badFilterRes.entries, []);

    // Unfiltered call still lists tenant A's entries for Super Admin global view
    const allRes = await listSaasSmsLedger(h.controlDb, h.adminToken, {});
    assert.equal(allRes.status, 'ok');
    assert.equal(allRes.entries.length, 1);
  } finally {
    h.close();
  }
});

test('M14-W1 Rebuild-2 Blocking #4: recoverOwnerAccountGmail syncs saas_owner_accounts for single-shop default recovery and detaches only recovered shop on multi-shop recovery', async () => {
  const h = await openControlDb({ apply0019: true, seedLegacyShops: true });
  try {
    // (a) Single-shop owner default recovery (applyToAllOwnerShops omitted/false) updates primary_email and clears google_subject = NULL
    const singleOwnerId = h.sqlite.prepare('SELECT owner_account_id FROM saas_shop_billing_state WHERE shop_id = ?').get(h.shopFallback).owner_account_id;
    h.sqlite.prepare("UPDATE saas_owner_accounts SET google_subject = 'sub-compromised-single' WHERE owner_account_id = ?")
      .run(singleOwnerId);
    h.sqlite.prepare('INSERT INTO platform_shop_bindings VALUES (?,?,?,?,?)')
      .run(h.shopFallback, crypto.randomUUID(), crypto.randomUUID(), 'super-admin-m14', h.now - 9_000);
    h.sqlite.prepare('INSERT INTO platform_owner_gmail_approvals VALUES (?,?,?,?)')
      .run(h.shopFallback, `legacy-${h.shopFallback}@gmail.com`, 'super-admin-m14', h.now - 8_500);

    const singleRec = await recoverOwnerAccountGmail(
      { CONTROL_DB: h.controlDb },
      h.adminToken,
      {
        shopId: h.shopFallback,
        newGmail: 'recovered.single.owner@gmail.com',
        reason: 'Single shop default recovery sync check',
        nowMs: h.now + 1000,
      },
    );
    assert.equal(singleRec.status, 'recovered');

    const singleOaAfter = h.sqlite.prepare('SELECT owner_account_id, primary_email, google_subject FROM saas_owner_accounts WHERE owner_account_id = ?').get(singleOwnerId);
    assert.equal(singleOaAfter.primary_email, 'recovered.single.owner@gmail.com');
    assert.equal(singleOaAfter.google_subject, null, 'Single-shop default recovery MUST clear compromised google_subject');
    assert.equal(
      h.sqlite.prepare('SELECT owner_account_id FROM saas_shop_billing_state WHERE shop_id = ?').get(h.shopFallback).owner_account_id,
      singleOwnerId,
    );

    // (b) Multi-shop owner (shopA + shopB) recovery with applyToAllOwnerShops: false detaches ONLY shopA to newGmail's owner account without touching shopB
    const multiOwnerId = h.sqlite.prepare('SELECT owner_account_id FROM saas_shop_billing_state WHERE shop_id = ?').get(h.shopA).owner_account_id;
    assert.equal(
      h.sqlite.prepare('SELECT owner_account_id FROM saas_shop_billing_state WHERE shop_id = ?').get(h.shopB).owner_account_id,
      multiOwnerId,
    );

    const detachRec = await recoverOwnerAccountGmail(
      { CONTROL_DB: h.controlDb },
      h.adminToken,
      {
        shopId: h.shopA,
        newGmail: 'detached.branch.a@gmail.com',
        reason: 'Detach only branch A on multi-shop owner',
        applyToAllOwnerShops: false,
        nowMs: h.now + 2000,
      },
    );
    assert.equal(detachRec.status, 'recovered');

    const bsAAfter = h.sqlite.prepare('SELECT owner_account_id FROM saas_shop_billing_state WHERE shop_id = ?').get(h.shopA);
    const bsBAfter = h.sqlite.prepare('SELECT owner_account_id FROM saas_shop_billing_state WHERE shop_id = ?').get(h.shopB);
    assert.notEqual(bsAAfter.owner_account_id, multiOwnerId, 'Recovered shopA MUST be detached from compromised multi-shop owner_account_id');
    assert.equal(bsBAfter.owner_account_id, multiOwnerId, 'Sibling shopB MUST stay on original multi-shop owner_account_id');

    const newOaA = h.sqlite.prepare('SELECT primary_email, google_subject FROM saas_owner_accounts WHERE owner_account_id = ?').get(bsAAfter.owner_account_id);
    assert.equal(newOaA.primary_email, 'detached.branch.a@gmail.com');
    assert.equal(newOaA.google_subject, null);

    const newSubA = h.sqlite.prepare('SELECT plan_code, status FROM saas_subscriptions WHERE owner_account_id = ?').get(bsAAfter.owner_account_id);
    assert.equal(newSubA.plan_code, 'PLUS');
    assert.equal(newSubA.status, 'ACTIVE');

    const oldOaAfter = h.sqlite.prepare('SELECT primary_email, google_subject FROM saas_owner_accounts WHERE owner_account_id = ?').get(multiOwnerId);
    assert.equal(oldOaAfter.primary_email, 'legacy.owner@gmail.com');
    assert.equal(oldOaAfter.google_subject, 'sub-legacy-1');
    assert.equal(h.sqlite.prepare('SELECT email FROM platform_owner_gmail_approvals WHERE shop_id = ?').get(h.shopB).email, 'legacy.owner@gmail.com');
    assert.equal(h.sqlite.prepare('SELECT email FROM platform_owner_gmail_approvals WHERE shop_id = ?').get(h.shopA).email, 'detached.branch.a@gmail.com');

    // (c) Multi-shop detach onto an ALREADY EXISTING saas_owner_accounts row attaches cleanly without touching remaining sibling
    const shopC = crypto.randomUUID();
    h.sqlite.prepare('INSERT INTO platform_shop_reservations VALUES (?,?,?,?,?)')
      .run(shopC, crypto.randomUUID(), 'Kathmahal Hardware', 'super-admin-m14', h.now - 7_000);
    h.sqlite.prepare('INSERT INTO platform_shop_bindings VALUES (?,?,?,?,?)')
      .run(shopC, crypto.randomUUID(), crypto.randomUUID(), 'super-admin-m14', h.now - 6_500);
    h.sqlite.prepare('INSERT INTO platform_owner_gmail_approvals VALUES (?,?,?,?)')
      .run(shopC, 'legacy.owner@gmail.com', 'super-admin-m14', h.now - 6_000);
    h.sqlite.prepare("INSERT INTO saas_shop_billing_state(shop_id, owner_account_id, billing_state, legacy_full_access, frozen_reason, updated_at_ms) VALUES (?, ?, 'ACTIVE', 1, '', ?)")
      .run(shopC, multiOwnerId, h.now - 6_000);

    const detachToExisting = await recoverOwnerAccountGmail(
      { CONTROL_DB: h.controlDb },
      h.adminToken,
      {
        shopId: shopC,
        newGmail: 'detached.branch.a@gmail.com',
        reason: 'Attach branch C to already-created replacement owner account',
        applyToAllOwnerShops: false,
        nowMs: h.now + 3000,
      },
    );
    assert.equal(detachToExisting.status, 'recovered');
    assert.equal(
      h.sqlite.prepare('SELECT owner_account_id FROM saas_shop_billing_state WHERE shop_id = ?').get(shopC).owner_account_id,
      bsAAfter.owner_account_id,
      'Detached shopC must attach to existing saas_owner_accounts row for detached.branch.a@gmail.com',
    );
    assert.equal(
      h.sqlite.prepare('SELECT owner_account_id FROM saas_shop_billing_state WHERE shop_id = ?').get(h.shopB).owner_account_id,
      multiOwnerId,
      'Sibling shopB must remain untouched on original owner_account_id',
    );
  } finally {
    h.close();
  }
});

test('M14-W1 Rebuild-2 Hygiene #5: upsertSaasCatalogItem rejects maxRedemptions below existing redemptions_count with invalid / HTTP 400', async () => {
  const h = await openControlDb({ apply0019: true, seedLegacyShops: true });
  try {
    const env = adminWorkerEnv(h.controlDb);
    const created = await upsertSaasCatalogItem(h.controlDb, h.adminToken, {
      entity: 'offer',
      code: 'CAPCHECK',
      name: 'Cap Check Offer',
      discountType: 'PERCENT',
      discountValue: 15,
      maxRedemptions: 5,
      status: 'ACTIVE',
      nowMs: h.now + 100,
    });
    assert.equal(created.status, 'ok');

    h.sqlite.prepare("UPDATE saas_offers SET redemptions_count = 3 WHERE code = 'CAPCHECK'").run();

    const lowered = await upsertSaasCatalogItem(h.controlDb, h.adminToken, {
      entity: 'offer',
      code: 'CAPCHECK',
      name: 'Cap Check Offer Lowered',
      discountType: 'PERCENT',
      discountValue: 15,
      maxRedemptions: 2,
      status: 'ACTIVE',
      nowMs: h.now + 200,
    });
    assert.equal(lowered.status, 'invalid');
    assert.equal(lowered.message, 'maxRedemptions cannot be lower than existing redemptions_count.');

    const loweredHttp = await callAdminApi(env, h.adminToken, '/api/platform/saas/catalog/upsert', {
      body: {
        entity: 'offer',
        code: 'CAPCHECK',
        name: 'Cap Check Offer Lowered HTTP',
        discountType: 'PERCENT',
        discountValue: 15,
        maxRedemptions: 2,
        status: 'ACTIVE',
      },
    });
    assert.equal(loweredHttp.status, 400);

    // Setting maxRedemptions equal to redemptions_count (3) or unlimited (null) succeeds
    const equalOk = await upsertSaasCatalogItem(h.controlDb, h.adminToken, {
      entity: 'offer',
      code: 'CAPCHECK',
      name: 'Cap Check Equal',
      discountType: 'PERCENT',
      discountValue: 15,
      maxRedemptions: 3,
      status: 'ACTIVE',
      nowMs: h.now + 300,
    });
    assert.equal(equalOk.status, 'ok');
  } finally {
    h.close();
  }
});

test('M14-W1 Rebuild-2 Hygiene #6: listSaasShops filters search & statusFilter in SQL WHERE before LIMIT (>200 shops)', async () => {
  const h = await openControlDb({ apply0019: true, seedLegacyShops: false });
  try {
    const baseMs = h.now - 1_000_000;
    const targetShopId = crypto.randomUUID();
    const targetOwnerId = crypto.randomUUID();
    const targetInviteHash = '9'.repeat(64);

    // Insert target shop at the very oldest timestamp (beyond row #200 in created_at_ms DESC)
    h.sqlite.prepare('INSERT INTO platform_shop_reservations VALUES (?,?,?,?,?)')
      .run(targetShopId, crypto.randomUUID(), 'Needle_Deep_205 Mart', 'super-admin-m14', baseMs);
    h.sqlite.prepare('INSERT INTO saas_owner_accounts(owner_account_id, primary_email, google_subject, display_name, created_at_ms, updated_at_ms) VALUES (?,?,NULL,?,?,?)')
      .run(targetOwnerId, 'needle.deep205@gmail.com', 'Needle_Deep_205 Mart', baseMs, baseMs);
    h.sqlite.prepare("INSERT INTO saas_subscriptions(owner_account_id, plan_code, status, starts_at_ms, ends_at_ms, grace_ends_at_ms, expiry_note, updated_at_ms) VALUES (?, 'PRO', 'PAST_DUE', ?, NULL, NULL, '', ?)")
      .run(targetOwnerId, baseMs, baseMs);
    h.sqlite.prepare("INSERT INTO saas_shop_billing_state(shop_id, owner_account_id, billing_state, legacy_full_access, frozen_reason, updated_at_ms) VALUES (?, ?, 'PLAN_FROZEN', 0, 'Downgrade', ?)")
      .run(targetShopId, targetOwnerId, baseMs);
    h.sqlite.prepare('INSERT INTO platform_shop_bindings VALUES (?,?,?,?,?)')
      .run(targetShopId, crypto.randomUUID(), crypto.randomUUID(), 'super-admin-m14', baseMs);
    h.sqlite.prepare('INSERT INTO platform_owner_invitations VALUES (?,?,?,?,?,?,?)')
      .run(targetInviteHash, targetShopId, 'https://accounts.google.com', 'sub-target-205', 'super-admin-m14', baseMs, baseMs + 60_000);
    h.sqlite.prepare('INSERT INTO platform_first_shop_owners VALUES (?,?,?,?,?)')
      .run(targetShopId, targetInviteHash, 'https://accounts.google.com', 'sub-target-205', baseMs);
    h.sqlite.prepare('UPDATE platform_shop_owner_access SET enabled = 0 WHERE shop_id = ?')
      .run(targetShopId);

    // Insert 205 newer shops (including one with NeedleXDeepX205 to verify LIKE escapes '_') so targetShopId is at row #206
    const insRes = h.sqlite.prepare('INSERT INTO platform_shop_reservations VALUES (?,?,?,?,?)');
    const insOa = h.sqlite.prepare('INSERT INTO saas_owner_accounts(owner_account_id, primary_email, google_subject, display_name, created_at_ms, updated_at_ms) VALUES (?,?,NULL,?,?,?)');
    const insSub = h.sqlite.prepare("INSERT INTO saas_subscriptions(owner_account_id, plan_code, status, starts_at_ms, ends_at_ms, grace_ends_at_ms, expiry_note, updated_at_ms) VALUES (?, 'FREE', 'ACTIVE', ?, NULL, NULL, '', ?)");
    const insBs = h.sqlite.prepare("INSERT INTO saas_shop_billing_state(shop_id, owner_account_id, billing_state, legacy_full_access, frozen_reason, updated_at_ms) VALUES (?, ?, 'ACTIVE', 0, '', ?)");
    for (let i = 1; i <= 205; i += 1) {
      const sid = crypto.randomUUID();
      const oid = crypto.randomUUID();
      const ts = baseMs + i * 1000;
      const name = i === 1 ? 'NeedleXDeepX205 Decoy' : `Bulk Shop ${i}`;
      insRes.run(sid, crypto.randomUUID(), name, 'super-admin-m14', ts);
      insOa.run(oid, `bulk.shop.${i}@gmail.com`, name, ts, ts);
      insSub.run(oid, ts, ts);
      insBs.run(sid, oid, ts);
    }

    const byName = await listSaasShops(h.controlDb, h.adminToken, { search: 'needle_deep_205' });
    assert.equal(byName.status, 'ok');
    assert.equal(byName.shops.length, 1);
    assert.equal(byName.shops[0].shopId, targetShopId);

    const byEmail = await listSaasShops(h.controlDb, h.adminToken, { search: 'needle.deep205@gmail.com' });
    assert.equal(byEmail.status, 'ok');
    assert.equal(byEmail.shops.length, 1);
    assert.equal(byEmail.shops[0].shopId, targetShopId);

    const byShopId = await listSaasShops(h.controlDb, h.adminToken, { search: targetShopId });
    assert.equal(byShopId.status, 'ok');
    assert.equal(byShopId.shops.length, 1);
    assert.equal(byShopId.shops[0].shopId, targetShopId);

    const byPlanFrozen = await listSaasShops(h.controlDb, h.adminToken, { statusFilter: 'PLAN_FROZEN' });
    assert.equal(byPlanFrozen.status, 'ok');
    assert.equal(byPlanFrozen.shops.length, 1);
    assert.equal(byPlanFrozen.shops[0].shopId, targetShopId);

    const bySecFrozen = await listSaasShops(h.controlDb, h.adminToken, { statusFilter: 'SECURITY_FROZEN' });
    assert.equal(bySecFrozen.status, 'ok');
    assert.equal(bySecFrozen.shops.length, 1);
    assert.equal(bySecFrozen.shops[0].shopId, targetShopId);

    const bySubStatus = await listSaasShops(h.controlDb, h.adminToken, { statusFilter: 'PAST_DUE' });
    assert.equal(bySubStatus.status, 'ok');
    assert.equal(bySubStatus.shops.length, 1);
    assert.equal(bySubStatus.shops[0].shopId, targetShopId);
  } finally {
    h.close();
  }
});

test('M14-W1 Rebuild-2 Hygiene #7: processSaasRefund re-asserts cumulative COMPLETED refund cap <= payment.amount_minor in SQL on COMPLETE', async () => {
  const h = await openControlDb({ apply0019: true, seedLegacyShops: true });
  try {
    const ownerA = h.sqlite.prepare('SELECT owner_account_id FROM saas_shop_billing_state WHERE shop_id = ?').get(h.shopA).owner_account_id;
    const inv = await createSaasInvoice(h.controlDb, h.adminToken, {
      ownerAccountId: ownerA,
      shopId: h.shopA,
      kind: 'ADDON',
      addonCode: 'RECEIPT_PRINT_100',
      description: 'Refund completion cap proof',
      nowMs: h.now + 100,
    });
    assert.equal(inv.status, 'ok');
    assert.equal(inv.invoice.amountMinor, 10000);

    const pay = await submitSaasPaymentProof(h.controlDb, {
      invoiceId: inv.invoice.id,
      ownerAccountId: ownerA,
      shopId: h.shopA,
      method: 'BKASH',
      trxId: 'TRX-RFDCAP-001',
      amountMinor: 10000,
      nowMs: h.now + 200,
    });
    assert.equal(pay.status, 'created');
    const ver = await verifySaasPayment(h.controlDb, h.adminToken, {
      paymentId: pay.payment.id,
      decision: 'APPROVE',
      nowMs: h.now + 300,
    });
    assert.equal(ver.status, 'approved');

    // First refund of 7000 completes cleanly
    const r1 = await createSaasRefund(h.controlDb, h.adminToken, {
      paymentId: pay.payment.id,
      amountMinor: 7000,
      method: 'BKASH',
      reason: 'First partial refund 7000',
      nowMs: h.now + 400,
    });
    assert.equal(r1.status, 'created');
    const c1 = await processSaasRefund(h.controlDb, h.adminToken, {
      refundId: r1.refund.id,
      decision: 'COMPLETE',
      nowMs: h.now + 500,
    });
    assert.equal(c1.status, 'ok');

    // Simulate a direct-DB / out-of-band REQUESTED refund of 4000 (7000 + 4000 = 11000 > 10000!)
    const overCapRefundId = crypto.randomUUID();
    h.sqlite.prepare(`
      INSERT INTO saas_refunds(
        id, refund_number, operation_id, payment_id, invoice_id, owner_account_id, shop_id,
        amount_minor, method, reason, status, created_at_ms
      ) VALUES (?, 'RFD-OVERCAP-1', NULL, ?, ?, ?, ?, 4000, 'BKASH', 'Tampered over-cap request', 'REQUESTED', ?)
    `).run(overCapRefundId, pay.payment.id, inv.invoice.id, ownerA, h.shopA, h.now + 600);

    const cOver = await processSaasRefund(h.controlDb, h.adminToken, {
      refundId: overCapRefundId,
      decision: 'COMPLETE',
      nowMs: h.now + 700,
    });
    assert.equal(cOver.status, 'conflict');
    assert.equal(cOver.code, 'REFUND_CAP_EXCEEDED');

    // Refund remains REQUESTED and ZERO REFUND_COMPLETED audit rows were written for it
    assert.equal(h.sqlite.prepare('SELECT status FROM saas_refunds WHERE id = ?').get(overCapRefundId).status, 'REQUESTED');
    assert.equal(
      h.sqlite.prepare("SELECT COUNT(*) AS n FROM saas_audit_log WHERE target_id = ? AND action = 'REFUND_COMPLETED'").get(overCapRefundId).n,
      0,
    );

    // Admin can still REJECT the over-cap request cleanly
    const rejOver = await processSaasRefund(h.controlDb, h.adminToken, {
      refundId: overCapRefundId,
      decision: 'REJECT',
      note: 'Rejecting over-cap refund',
      nowMs: h.now + 800,
    });
    assert.equal(rejOver.status, 'ok');
    assert.equal(rejOver.refundStatus, 'REJECTED');
  } finally {
    h.close();
  }
});


test('M14 Catalog CRUD: Create, Edit, and Safe Delete for Plans, Add-ons, and Offers via /api/platform/saas/catalog/delete', async () => {
  const h = await openControlDb({ apply0019: true, seedLegacyShops: true });
  try {
    const env = adminWorkerEnv(h.controlDb);
    const callJson = async (targetEnv, token, path, body) => {
      const res = await callAdminApi(targetEnv, token, path, { body });
      const text = await res.text();
      let data = null;
      try { data = text ? JSON.parse(text) : null; } catch { data = null; }
      return { status: res.status, data };
    };
    const ownerA = h.sqlite
      .prepare('SELECT owner_account_id FROM saas_shop_billing_state WHERE shop_id = ?')
      .get(h.shopA).owner_account_id;

    // 1. Create a custom plan, edit it, and verify persistence
    const createPlan = await callJson(env, h.adminToken, '/api/platform/saas/catalog/upsert', {
      entity: 'plan',
      code: 'STARTER_X',
      name: 'Starter X',
      priceMinor: 29900,
      maxShops: 2,
      maxUsers: 4,
      features: ['pos.basic', 'reports.sales_summary'],
      status: 'ACTIVE',
    });
    assert.equal(createPlan.status, 200);
    assert.equal(createPlan.data.item.code, 'STARTER_X');

    const editPlan = await callJson(env, h.adminToken, '/api/platform/saas/catalog/upsert', {
      entity: 'plan',
      code: 'STARTER_X',
      name: 'Starter X Plus',
      priceMinor: 34900,
      maxShops: 3,
      maxUsers: 6,
      features: ['pos.basic', 'reports.sales_summary', 'invoices.premium'],
      status: 'ACTIVE',
    });
    assert.equal(editPlan.status, 200);
    assert.equal(editPlan.data.item.name, 'Starter X Plus');
    assert.equal(editPlan.data.item.priceMinor, 34900);

    // 2. System plans FREE & PRO cannot be permanently deleted (409 SYSTEM_PLAN_PROTECTED)
    for (const sysCode of ['FREE', 'PRO']) {
      const delSys = await callJson(env, h.adminToken, '/api/platform/saas/catalog/delete', {
        entity: 'plan',
        code: sysCode,
      });
      assert.equal(delSys.status, 409, `Expected 409 for system plan ${sysCode}, got ${delSys.status}`);
      assert.equal(delSys.data?.code, 'SYSTEM_PLAN_PROTECTED');
    }

    // 3. Plan with an open UNPAID invoice cannot be deleted (409 CATALOG_ITEM_HAS_PENDING_INVOICES)
    const invPlan = await createSaasInvoice(h.controlDb, h.adminToken, {
      ownerAccountId: ownerA,
      shopId: h.shopA,
      kind: 'PLAN_UPGRADE',
      planCode: 'STARTER_X',
      months: 1,
      description: 'Pending Starter X upgrade',
      nowMs: h.now + 100,
    });
    assert.equal(invPlan.status, 'ok');

    const delPendingPlan = await callJson(env, h.adminToken, '/api/platform/saas/catalog/delete', {
      entity: 'plan',
      code: 'STARTER_X',
    });
    assert.equal(delPendingPlan.status, 409);
    assert.equal(delPendingPlan.data?.code, 'CATALOG_ITEM_HAS_PENDING_INVOICES');

    // Void the invoice, attach a subscription to STARTER_X -> blocked with 409 PLAN_IN_USE
    h.sqlite.prepare("UPDATE saas_invoices SET status = 'VOID' WHERE id = ?").run(invPlan.invoice.id);
    h.sqlite.prepare("UPDATE saas_subscriptions SET plan_code = 'STARTER_X' WHERE owner_account_id = ?").run(ownerA);

    const delInUsePlan = await callJson(env, h.adminToken, '/api/platform/saas/catalog/delete', {
      entity: 'plan',
      code: 'STARTER_X',
    });
    assert.equal(delInUsePlan.status, 409);
    assert.equal(delInUsePlan.data?.code, 'PLAN_IN_USE');

    // Move subscription back to FREE -> unused STARTER_X deletes cleanly + writes immutable audit row
    h.sqlite.prepare("UPDATE saas_subscriptions SET plan_code = 'FREE' WHERE owner_account_id = ?").run(ownerA);
    const delPlanOk = await callJson(env, h.adminToken, '/api/platform/saas/catalog/delete', {
      entity: 'plan',
      code: 'STARTER_X',
    });
    assert.equal(delPlanOk.status, 200);
    assert.equal(delPlanOk.data?.deleted, true);
    assert.equal(delPlanOk.data?.code, 'STARTER_X');
    assert.equal(
      h.sqlite.prepare("SELECT COUNT(*) AS n FROM saas_plans WHERE code = 'STARTER_X'").get().n,
      0,
    );
    assert.equal(
      h.sqlite.prepare("SELECT COUNT(*) AS n FROM saas_audit_log WHERE action = 'CATALOG_PLAN_DELETE' AND target_id = 'STARTER_X'").get().n,
      1,
    );

    // Deleting again returns 404
    const delPlanAgain = await callJson(env, h.adminToken, '/api/platform/saas/catalog/delete', {
      entity: 'plan',
      code: 'STARTER_X',
    });
    assert.equal(delPlanAgain.status, 404);

    // 4. Create, edit, pending-invoice guard, and delete an Add-on
    const createAddon = await callJson(env, h.adminToken, '/api/platform/saas/catalog/upsert', {
      entity: 'addon',
      code: 'SMS_1000',
      name: 'SMS Pack 1000',
      kind: 'SMS_PACK',
      priceMinor: 45000,
      payload: { credits: 1000 },
      status: 'ACTIVE',
    });
    assert.equal(createAddon.status, 200);

    const editAddon = await callJson(env, h.adminToken, '/api/platform/saas/catalog/upsert', {
      entity: 'addon',
      code: 'SMS_1000',
      name: 'SMS Pack 1000 Promo',
      kind: 'SMS_PACK',
      priceMinor: 42000,
      payload: { credits: 1000 },
      status: 'ACTIVE',
    });
    assert.equal(editAddon.status, 200);
    assert.equal(editAddon.data.item.priceMinor, 42000);

    const invAddon = await createSaasInvoice(h.controlDb, h.adminToken, {
      ownerAccountId: ownerA,
      shopId: h.shopA,
      kind: 'SMS_PACK',
      addonCode: 'SMS_1000',
      description: 'Pending SMS 1000',
      nowMs: h.now + 200,
    });
    assert.equal(invAddon.status, 'ok');

    const delAddonBlocked = await callJson(env, h.adminToken, '/api/platform/saas/catalog/delete', {
      entity: 'addon',
      code: 'SMS_1000',
    });
    assert.equal(delAddonBlocked.status, 409);
    assert.equal(delAddonBlocked.data?.code, 'CATALOG_ITEM_HAS_PENDING_INVOICES');

    // Mark invoice PAID (historical) -> addon can now be deleted cleanly
    h.sqlite.prepare("UPDATE saas_invoices SET status = 'PAID', paid_at_ms = ? WHERE id = ?").run(h.now + 250, invAddon.invoice.id);
    const delAddonOk = await callJson(env, h.adminToken, '/api/platform/saas/catalog/delete', {
      entity: 'addon',
      code: 'SMS_1000',
    });
    assert.equal(delAddonOk.status, 200);
    assert.equal(delAddonOk.data?.deleted, true);
    assert.equal(
      h.sqlite.prepare("SELECT COUNT(*) AS n FROM saas_addons WHERE code = 'SMS_1000'").get().n,
      0,
    );
    assert.equal(
      h.sqlite.prepare("SELECT COUNT(*) AS n FROM saas_audit_log WHERE action = 'CATALOG_ADDON_DELETE' AND target_id = 'SMS_1000'").get().n,
      1,
    );

    // 5. Offer delete guard (redeemed -> 409 OFFER_IN_USE; unredeemed -> 200)
    const createOffer = await callJson(env, h.adminToken, '/api/platform/saas/catalog/upsert', {
      entity: 'offer',
      code: 'WINTER25',
      name: 'Winter 25%',
      discountType: 'PERCENT',
      discountValue: 25,
      status: 'ACTIVE',
    });
    assert.equal(createOffer.status, 200);
    h.sqlite.prepare("UPDATE saas_offers SET redemptions_count = 1 WHERE code = 'WINTER25'").run();
    const delOfferBlocked = await callJson(env, h.adminToken, '/api/platform/saas/catalog/delete', {
      entity: 'offer',
      code: 'WINTER25',
    });
    assert.equal(delOfferBlocked.status, 409);
    assert.equal(delOfferBlocked.data?.code, 'OFFER_IN_USE');

    const createOffer2 = await callJson(env, h.adminToken, '/api/platform/saas/catalog/upsert', {
      entity: 'offer',
      code: 'UNUSED10',
      name: 'Unused 10%',
      discountType: 'PERCENT',
      discountValue: 10,
      status: 'DRAFT',
    });
    assert.equal(createOffer2.status, 200);
    const delOfferOk = await callJson(env, h.adminToken, '/api/platform/saas/catalog/delete', {
      entity: 'offer',
      code: 'UNUSED10',
    });
    assert.equal(delOfferOk.status, 200);
    assert.equal(
      h.sqlite.prepare("SELECT COUNT(*) AS n FROM saas_audit_log WHERE action = 'CATALOG_OFFER_DELETE' AND target_id = 'UNUSED10'").get().n,
      1,
    );

    // 6. Transport & auth boundaries: unauth 401, query string 400, flag off 404
    const unauth = await callJson(env, '', '/api/platform/saas/catalog/delete', {
      entity: 'plan',
      code: 'COUNTER',
    });
    assert.equal(unauth.status, 401);

    const qs = await callJson(env, h.adminToken, '/api/platform/saas/catalog/delete?entity=plan', {
      entity: 'plan',
      code: 'COUNTER',
    });
    assert.equal(qs.status, 400);

    const offEnv = { ...env, PLATFORM_SAAS_CONTROL_ENABLED: 'false' };
    const offRes = await callJson(offEnv, h.adminToken, '/api/platform/saas/catalog/delete', {
      entity: 'plan',
      code: 'COUNTER',
    });
    assert.equal(offRes.status, 404);
  } finally {
    h.close();
  }
});


test('M14 Catalog Enhancements: 0024_control_catalog_descriptions.sql, Plan/Add-on descriptions (with pre-0024 fallback) & Offer validity windows', async () => {
  const MIGRATION_0024_PATH = 'staging-migrations/platform-onboarding/0024_control_catalog_descriptions.sql';

  // 1. 0024 registered in CONTROL_D1_MIGRATIONS with sentinel saas_catalog_descriptions
  assert.equal(existsSync(MIGRATION_0024_PATH), true, '0024_control_catalog_descriptions.sql must exist');
  assert.ok(
    CONTROL_D1_MIGRATIONS.some(
      (m) => m.path === MIGRATION_0024_PATH && m.table === 'saas_catalog_descriptions',
    ),
    'CONTROL_D1_MIGRATIONS must register 0024_control_catalog_descriptions.sql (saas_catalog_descriptions)',
  );

  const h = await openControlDb({ apply0019: true, seedLegacyShops: true });
  try {
    const env = adminWorkerEnv(h.controlDb);
    const callJson = async (path, body) => {
      const res = await callAdminApi(env, h.adminToken, path, { body });
      const text = await res.text();
      let data = null;
      try { data = text ? JSON.parse(text) : null; } catch { data = null; }
      return { status: res.status, data };
    };

    // 2. Pre-0024 graceful fallback: list & upsert succeed with description = ''
    const preList = await callJson('/api/platform/saas/catalog/list', { includeArchived: true });
    assert.equal(preList.status, 200);
    assert.equal(preList.data.plans[0].description, '');
    assert.equal(preList.data.addons[0].description, '');

    const preUpsert = await callJson('/api/platform/saas/catalog/upsert', {
      entity: 'plan',
      code: 'PRE24',
      name: 'Pre 0024 Plan',
      description: 'Ignored safely until 0024 applied',
      priceMinor: 15000,
      maxShops: 1,
      maxUsers: 2,
      features: ['pos.basic'],
      status: 'ACTIVE',
    });
    assert.equal(preUpsert.status, 200);

    // 3. Apply 0024 twice via splitSqlStatements -> idempotent & integrity ok
    const sql0024 = readFileSync(MIGRATION_0024_PATH, 'utf8');
    for (let pass = 0; pass < 2; pass += 1) {
      for (const stmt of splitSqlStatements(sql0024)) {
        h.sqlite.exec(stmt);
      }
    }
    assert.equal(h.sqlite.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
    assert.deepEqual(h.sqlite.prepare('PRAGMA foreign_key_check').all(), []);

    // 4. Plan & Add-on description create, edit, 240-char limit & delete cleanup
    const tooLong = await callJson('/api/platform/saas/catalog/upsert', {
      entity: 'plan',
      code: 'DESC_PLAN',
      name: 'Desc Plan',
      description: 'x'.repeat(241),
      priceMinor: 25000,
      maxShops: 1,
      maxUsers: 2,
      features: ['pos.basic'],
      status: 'ACTIVE',
    });
    assert.equal(tooLong.status, 400);

    const createPlan = await callJson('/api/platform/saas/catalog/upsert', {
      entity: 'plan',
      code: 'DESC_PLAN',
      name: 'Desc Plan',
      description: 'Best for growing hardware & sanitary shops',
      priceMinor: 25000,
      maxShops: 2,
      maxUsers: 5,
      features: ['pos.basic', 'invoices.premium'],
      status: 'ACTIVE',
    });
    assert.equal(createPlan.status, 200);
    assert.equal(createPlan.data.item.description, 'Best for growing hardware & sanitary shops');

    const createAddon = await callJson('/api/platform/saas/catalog/upsert', {
      entity: 'addon',
      code: 'DESC_SMS',
      name: 'Desc SMS Pack',
      description: 'Instant 750 Bangla/English SMS credits',
      kind: 'SMS_PACK',
      priceMinor: 32000,
      payload: { credits: 750 },
      status: 'ACTIVE',
    });
    assert.equal(createAddon.status, 200);
    assert.equal(createAddon.data.item.description, 'Instant 750 Bangla/English SMS credits');

    const listed = await callJson('/api/platform/saas/catalog/list', { includeArchived: true });
    assert.equal(listed.status, 200);
    const listedPlan = listed.data.plans.find((p) => p.code === 'DESC_PLAN');
    const listedAddon = listed.data.addons.find((a) => a.code === 'DESC_SMS');
    assert.equal(listedPlan?.description, 'Best for growing hardware & sanitary shops');
    assert.equal(listedAddon?.description, 'Instant 750 Bangla/English SMS credits');

    // Delete plan & addon -> descriptions cleaned up from saas_catalog_descriptions
    assert.equal((await callJson('/api/platform/saas/catalog/delete', { entity: 'plan', code: 'DESC_PLAN' })).status, 200);
    assert.equal((await callJson('/api/platform/saas/catalog/delete', { entity: 'addon', code: 'DESC_SMS' })).status, 200);
    assert.equal(
      h.sqlite.prepare("SELECT COUNT(*) AS n FROM saas_catalog_descriptions WHERE code IN ('DESC_PLAN', 'DESC_SMS')").get().n,
      0,
    );

    // 5. Offer validity start/end date persistence, validation & clearing
    const fromMs = Date.parse('2026-12-26T00:00:00.000+06:00');
    const toMs = Date.parse('2026-12-31T23:59:59.999+06:00');

    const badWindow = await callJson('/api/platform/saas/catalog/upsert', {
      entity: 'offer',
      code: 'EID_WIN',
      name: 'Eid Window',
      discountType: 'PERCENT',
      discountValue: 20,
      validFromMs: toMs,
      validToMs: fromMs,
      status: 'ACTIVE',
    });
    assert.equal(badWindow.status, 400);

    const createOffer = await callJson('/api/platform/saas/catalog/upsert', {
      entity: 'offer',
      code: 'EID_WIN',
      name: 'Eid Window',
      discountType: 'PERCENT',
      discountValue: 20,
      validFromMs: fromMs,
      validToMs: toMs,
      status: 'ACTIVE',
    });
    assert.equal(createOffer.status, 200);
    assert.equal(createOffer.data.item.validFromMs, fromMs);
    assert.equal(createOffer.data.item.validToMs, toMs);

    // Clear dates back to null
    const clearedOffer = await callJson('/api/platform/saas/catalog/upsert', {
      entity: 'offer',
      code: 'EID_WIN',
      name: 'Eid Window Always',
      discountType: 'PERCENT',
      discountValue: 20,
      validFromMs: null,
      validToMs: null,
      status: 'ACTIVE',
    });
    assert.equal(clearedOffer.status, 200);
    assert.equal(clearedOffer.data.item.validFromMs, null);
    assert.equal(clearedOffer.data.item.validToMs, null);
  } finally {
    h.close();
  }
});
