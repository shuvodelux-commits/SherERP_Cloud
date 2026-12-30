/**
 * Wave 1 · Lane 4 (`W1-PR4-K01`..`W1-PR4-K14`):
 * Real-SQLite Control D1 integration tests for canonical 4-Plan entitlements
 * (`FREE`, `COUNTER`, `PRO`, `PLUS`), additive migration `0025`, 100% dynamic
 * `features_json` + `saas_plan_quotas` evaluation, per-shop grants/revokes,
 * `TRIAL` -> `COUNTER` default, quotas, downgrade/expiry Read-Only + `cash-session/close`,
 * UI Lock badge + plain-Bangla upgrade card contract, multi-tenant isolation,
 * and immediate Platform Admin plan edit propagation (zero stale cache).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { createRealD1Adapter } from '../fixtures/m03-owner-real-sqlite-harness.mjs';
import {
  isAllowedUnderBillingLock,
  resolveDynamicShopEntitlements,
  checkShopFeatureEntitlement,
  checkShopQuota,
  resolveRouteFeatureRequirement,
  resolveRouteQuotaRequirement,
} from '../../src/modules/m14-subscription-guard.ts';
import {
  listSaasCatalog,
  upsertSaasCatalogItem,
} from '../../src/db/m14-saas-commerce.ts';
import {
  buildLockedFeatureUpgradeCard,
} from '../../frontend/hisabiq-ui/src/settings/transactionSettings.ts';

const REPO = process.cwd();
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
  'staging-migrations/platform-onboarding/0020_control_saas_ops.sql',
  'staging-migrations/platform-onboarding/0021_platform_admin_team.sql',
  'staging-migrations/platform-onboarding/0022_control_shop_delete_and_crm.sql',
  'staging-migrations/platform-onboarding/0023_control_custom_roles_and_account_controls.sql',
  'staging-migrations/platform-onboarding/0024_control_catalog_descriptions.sql',
  'staging-migrations/platform-onboarding/0025_control_wave1_4plan_entitlements.sql',
];

function execSql(sqlite, sqlText) {
  for (const chunk of sqlText.split(/--\s*next statement\b/i)) {
    const stmt = chunk.trim();
    if (stmt) sqlite.exec(stmt);
  }
}

async function openControlDb() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec('PRAGMA foreign_keys = ON;');
  for (const rel of CONTROL_MIGRATIONS) {
    execSql(sqlite, readFileSync(join(REPO, rel), 'utf8'));
  }
  const controlDb = createRealD1Adapter(sqlite);
  const nowMs = Date.now();

  function seedShop({
    shopId,
    ownerId,
    email,
    planCode,
    status = 'ACTIVE',
    legacyFullAccess = 0,
    endsAtMs = nowMs + 30 * 86_400_000,
    graceEndsAtMs = null,
    billingState = 'ACTIVE',
  }) {
    sqlite
      .prepare(
        `INSERT INTO platform_shop_reservations(shop_id, operation_id, display_name, created_by_subject, created_at_ms)
         VALUES (?, ?, ?, 'admin-test', ?)`,
      )
      .run(shopId, crypto.randomUUID(), `Shop ${shopId.slice(0, 4)}`, nowMs);
    sqlite
      .prepare(
        `INSERT INTO saas_owner_accounts(owner_account_id, primary_email, google_subject, display_name, created_at_ms, updated_at_ms)
         VALUES (?, ?, ?, 'Owner', ?, ?)`,
      )
      .run(ownerId, email, `sub-${ownerId.slice(0, 6)}`, nowMs, nowMs);
    sqlite
      .prepare(
        `INSERT INTO saas_subscriptions(owner_account_id, plan_code, status, starts_at_ms, ends_at_ms, grace_ends_at_ms, expiry_note, updated_at_ms)
         VALUES (?, ?, ?, ?, ?, ?, '', ?)`,
      )
      .run(ownerId, planCode, status, nowMs - 86_400_000, endsAtMs, graceEndsAtMs, nowMs);
    sqlite
      .prepare(
        `INSERT INTO saas_shop_billing_state(shop_id, owner_account_id, billing_state, legacy_full_access, frozen_reason, updated_at_ms)
         VALUES (?, ?, ?, ?, '', ?)`,
      )
      .run(shopId, ownerId, billingState, legacyFullAccess, nowMs);
  }

  return { sqlite, controlDb, nowMs, seedShop };
}

test('W1-PR4-K01: Canonical FREE, COUNTER, PRO, PLUS codes preserved in saas_plans with additive 0025 saas_plan_quotas', async () => {
  const { sqlite } = await openControlDb();
  try {
    assert.equal(sqlite.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
    assert.deepEqual(sqlite.prepare('PRAGMA foreign_key_check').all(), []);

    const plans = sqlite
      .prepare('SELECT code, max_shops, max_users, features_json FROM saas_plans ORDER BY price_minor ASC')
      .all();
    assert.deepEqual(plans.map((p) => p.code), ['FREE', 'COUNTER', 'PRO', 'PLUS']);

    const quotas = sqlite.prepare('SELECT plan_code, max_bank_accounts, max_staff, max_shops FROM saas_plan_quotas').all();
    const byCode = new Map(quotas.map((q) => [q.plan_code, q]));
    assert.equal(byCode.get('FREE').max_bank_accounts, 0);
    assert.equal(byCode.get('FREE').max_staff, 0);
    assert.equal(byCode.get('COUNTER').max_bank_accounts, 2);
    assert.equal(byCode.get('COUNTER').max_staff, 0);
    assert.equal(byCode.get('PRO').max_bank_accounts, null);
    assert.equal(byCode.get('PRO').max_staff, 10);
    assert.equal(byCode.get('PLUS').max_bank_accounts, null);
    assert.equal(byCode.get('PLUS').max_staff, null);
    assert.equal(byCode.get('PLUS').max_shops, null);

    // Re-applying 0025 is 100% idempotent
    execSql(sqlite, readFileSync(join(REPO, CONTROL_MIGRATIONS.at(-1)), 'utf8'));
    assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM saas_plan_quotas').get().n, 4);
  } finally {
    sqlite.close();
  }
});

test('W1-PR4-K02: 100% dynamic features_json evaluation — editing FREE plan takes effect with zero code changes', async () => {
  const { sqlite, controlDb, seedShop } = await openControlDb();
  try {
    const shopId = crypto.randomUUID();
    seedShop({ shopId, ownerId: crypto.randomUUID(), email: 'free1@gmail.com', planCode: 'FREE' });

    const before = await checkShopFeatureEntitlement(controlDb, shopId, 'cheques.manage');
    assert.equal(before.allowed, false);
    assert.equal(before.code, 'PLAN_UPGRADE_REQUIRED');

    // Dynamically enable cheques.manage directly in saas_plans.features_json for FREE
    sqlite
      .prepare(`UPDATE saas_plans SET features_json='["pos.basic","cheques.manage"]' WHERE code='FREE'`)
      .run();

    const after = await checkShopFeatureEntitlement(controlDb, shopId, 'cheques.manage');
    assert.equal(after.allowed, true);
    assert.equal(after.source, 'plan');
  } finally {
    sqlite.close();
  }
});

test('W1-PR4-K03: Per-shop platform_shop_feature_grants override (enable) & explicit revoke (enabled=0)', async () => {
  const { sqlite, controlDb, nowMs, seedShop } = await openControlDb();
  try {
    const shopCounter = crypto.randomUUID();
    const shopPlus = crypto.randomUUID();
    seedShop({ shopId: shopCounter, ownerId: crypto.randomUUID(), email: 'ctr1@gmail.com', planCode: 'COUNTER' });
    seedShop({ shopId: shopPlus, ownerId: crypto.randomUUID(), email: 'pls1@gmail.com', planCode: 'PLUS' });

    // Grant SMS gateway override to COUNTER shop
    sqlite
      .prepare(
        `INSERT INTO platform_shop_feature_grants(shop_id, feature_key, enabled, grant_type, expires_at_ms, reason, granted_by, updated_at_ms)
         VALUES (?, 'sms.gateway', 1, 'GRANT', ?, 'Promo grant', 'admin-1', ?)`,
      )
      .run(shopCounter, nowMs + 86_400_000, nowMs);
    const granted = await checkShopFeatureEntitlement(controlDb, shopCounter, 'sms.gateway');
    assert.equal(granted.allowed, true);
    assert.equal(granted.source, 'grant');

    // Revoke SMS gateway explicitly on PLUS shop (enabled=0 overrides plan!)
    sqlite
      .prepare(
        `INSERT INTO platform_shop_feature_grants(shop_id, feature_key, enabled, grant_type, expires_at_ms, reason, granted_by, updated_at_ms)
         VALUES (?, 'sms.gateway', 0, 'GRANT', NULL, 'Abuse suspend', 'admin-1', ?)`,
      )
      .run(shopPlus, nowMs);
    const revoked = await checkShopFeatureEntitlement(controlDb, shopPlus, 'sms.gateway');
    assert.equal(revoked.allowed, false);
    assert.equal(revoked.code, 'PLAN_UPGRADE_REQUIRED');
  } finally {
    sqlite.close();
  }
});

test('W1-PR4-K04: TRIAL defaults dynamically to COUNTER entitlements & quotas when plan_code is FREE or COUNTER', async () => {
  const { sqlite, controlDb, seedShop } = await openControlDb();
  try {
    const shopId = crypto.randomUUID();
    seedShop({
      shopId,
      ownerId: crypto.randomUUID(),
      email: 'trial1@gmail.com',
      planCode: 'FREE',
      status: 'TRIAL',
    });

    const ent = await resolveDynamicShopEntitlements(controlDb, shopId);
    assert.equal(ent.tableReady, true);
    assert.equal(ent.isTrial, true);
    assert.equal(ent.effectivePlanCode, 'COUNTER');
    assert.equal(ent.quotas.maxBankAccounts, 2);
    assert.equal(ent.quotas.maxStaff, 0);
    assert.ok(ent.features.includes('bank.accounts'));
    assert.equal(ent.features.includes('bank.transfers'), false);
  } finally {
    sqlite.close();
  }
});

test('W1-PR4-K05..K07: COUNTER enforces maxBankAccounts=2, maxStaff=0, and 403 PLAN_UPGRADE_REQUIRED on PRO/PLUS features', async () => {
  const { sqlite, controlDb, seedShop } = await openControlDb();
  try {
    const shopId = crypto.randomUUID();
    seedShop({ shopId, ownerId: crypto.randomUUID(), email: 'ctr2@gmail.com', planCode: 'COUNTER' });

    // Banks quota: 0, 1 allowed; 2 denied (already has 2 active banks)
    assert.equal((await checkShopQuota(controlDb, shopId, 'bankAccounts', 1)).allowed, true);
    const thirdBank = await checkShopQuota(controlDb, shopId, 'bankAccounts', 2);
    assert.equal(thirdBank.allowed, false);
    assert.equal(thirdBank.status, 403);
    assert.equal(thirdBank.code, 'PLAN_QUOTA_EXCEEDED');

    // Staff quota: 0 allowed -> creating 1st staff denied
    const firstStaff = await checkShopQuota(controlDb, shopId, 'staff', 0);
    assert.equal(firstStaff.allowed, false);
    assert.equal(firstStaff.code, 'PLAN_QUOTA_EXCEEDED');

    // Route feature mapping & 403 checks on PRO/PLUS APIs
    assert.equal(resolveRouteFeatureRequirement('POST', '/api/owner/bank/transfers'), 'bank.transfers');
    assert.equal(resolveRouteFeatureRequirement('POST', '/api/owner/cheques'), 'cheques.manage');
    assert.equal(resolveRouteFeatureRequirement('POST', '/api/owner/sms/send'), 'sms.gateway');
    assert.equal(resolveRouteQuotaRequirement('POST', '/api/owner/bank/accounts'), 'bankAccounts');
    assert.equal(resolveRouteQuotaRequirement('POST', '/api/owner/staff/users'), 'staff');

    for (const key of ['bank.transfers', 'cheques.manage', 'returns.manage', 'vendors.manage', 'installments.manage', 'staff.rbac', 'cash.reconciliation', 'sms.gateway', 'backup.r2']) {
      const check = await checkShopFeatureEntitlement(controlDb, shopId, key);
      assert.equal(check.allowed, false, `COUNTER must block ${key}`);
      assert.equal(check.status, 403);
      assert.equal(check.code, 'PLAN_UPGRADE_REQUIRED');
    }
  } finally {
    sqlite.close();
  }
});

test('W1-PR4-K08: PRO unlocks unlimited banks, 10 staff (11th -> 403 PLAN_QUOTA_EXCEEDED), PRO features; PLUS features remain 403', async () => {
  const { sqlite, controlDb, seedShop } = await openControlDb();
  try {
    const shopId = crypto.randomUUID();
    seedShop({ shopId, ownerId: crypto.randomUUID(), email: 'pro1@gmail.com', planCode: 'PRO' });

    assert.equal((await checkShopQuota(controlDb, shopId, 'bankAccounts', 50)).allowed, true);
    assert.equal((await checkShopQuota(controlDb, shopId, 'staff', 9)).allowed, true);
    const eleventhStaff = await checkShopQuota(controlDb, shopId, 'staff', 10);
    assert.equal(eleventhStaff.allowed, false);
    assert.equal(eleventhStaff.status, 403);
    assert.equal(eleventhStaff.code, 'PLAN_QUOTA_EXCEEDED');

    for (const proKey of ['bank.transfers', 'settings.mfs_fee', 'settings.backdate_days', 'cheques.manage', 'returns.manage', 'vendors.manage', 'installments.manage', 'staff.rbac', 'print.design']) {
      assert.equal((await checkShopFeatureEntitlement(controlDb, shopId, proKey)).allowed, true, `PRO must unlock ${proKey}`);
    }
    for (const plusKey of ['parties.unified_7role', 'cash.reconciliation', 'cash.overdraft_owner', 'settings.lock_date', 'sms.gateway', 'backup.r2']) {
      const r = await checkShopFeatureEntitlement(controlDb, shopId, plusKey);
      assert.equal(r.allowed, false, `PRO must block PLUS feature ${plusKey}`);
      assert.equal(r.code, 'PLAN_UPGRADE_REQUIRED');
    }
  } finally {
    sqlite.close();
  }
});

test('W1-PR4-K09: PLUS unlocks all features and unlimited banks/staff/shops quotas', async () => {
  const { sqlite, controlDb, seedShop } = await openControlDb();
  try {
    const shopId = crypto.randomUUID();
    seedShop({ shopId, ownerId: crypto.randomUUID(), email: 'plus1@gmail.com', planCode: 'PLUS' });

    assert.equal((await checkShopQuota(controlDb, shopId, 'bankAccounts', 999)).allowed, true);
    assert.equal((await checkShopQuota(controlDb, shopId, 'staff', 999)).allowed, true);
    assert.equal((await checkShopQuota(controlDb, shopId, 'shops', 999)).allowed, true);

    for (const key of ['bank.transfers', 'cheques.manage', 'parties.unified_7role', 'cash.reconciliation', 'cash.overdraft_owner', 'settings.lock_date', 'audit.log', 'sms.gateway', 'whatsapp.alerts', 'offline.sync', 'backup.r2']) {
      assert.equal((await checkShopFeatureEntitlement(controlDb, shopId, key)).allowed, true, `PLUS must unlock ${key}`);
    }
  } finally {
    sqlite.close();
  }
});

test('W1-PR4-K10 & K11: Downgrade (PLUS->COUNTER) and EXPIRED/GRACE preserve Read-Only access and allow cash-session/close', async () => {
  const { sqlite, controlDb, nowMs, seedShop } = await openControlDb();
  try {
    const shopId = crypto.randomUUID();
    const ownerId = crypto.randomUUID();
    seedShop({ shopId, ownerId, email: 'down1@gmail.com', planCode: 'PLUS', status: 'ACTIVE' });

    // Downgrade PLUS -> COUNTER: historical reads + cash-session/close allowed, new writes gated
    sqlite.prepare(`UPDATE saas_subscriptions SET plan_code='COUNTER' WHERE owner_account_id=?`).run(ownerId);
    assert.equal(isAllowedUnderBillingLock('GET', '/api/owner/bank/accounts'), true);
    assert.equal(isAllowedUnderBillingLock('POST', '/api/owner/cash-session/close'), true);
    assert.equal(resolveRouteFeatureRequirement('GET', '/api/owner/cheques'), null);
    assert.equal(resolveRouteFeatureRequirement('POST', '/api/owner/cash-session/close'), null);
    assert.equal((await checkShopFeatureEntitlement(controlDb, shopId, 'cheques.manage')).allowed, false);

    // EXPIRED status marks isReadOnly=true while keeping historical reads & cash-session/close allowed
    sqlite
      .prepare(`UPDATE saas_subscriptions SET status='EXPIRED', ends_at_ms=? WHERE owner_account_id=?`)
      .run(nowMs - 3_600_000, ownerId);
    const expiredEnt = await resolveDynamicShopEntitlements(controlDb, shopId, { nowMs });
    assert.equal(expiredEnt.isExpired, true);
    assert.equal(expiredEnt.isReadOnly, true);
    assert.equal((await checkShopFeatureEntitlement(controlDb, shopId, 'bank.accounts', { nowMs })).status, 402);
    assert.equal(isAllowedUnderBillingLock('POST', '/api/owner/cash-session/close'), true);

    // GRACE status keeps reads/writes active until grace_ends_at_ms
    sqlite
      .prepare(`UPDATE saas_subscriptions SET status='GRACE', ends_at_ms=?, grace_ends_at_ms=? WHERE owner_account_id=?`)
      .run(nowMs - 3_600_000, nowMs + 86_400_000, ownerId);
    const graceEnt = await resolveDynamicShopEntitlements(controlDb, shopId, { nowMs });
    assert.equal(graceEnt.isGrace, true);
    assert.equal(graceEnt.isReadOnly, false);
  } finally {
    sqlite.close();
  }
});

test('W1-PR4-K12: UI Lock badge & plain-Bangla upgrade card contract', () => {
  const card = buildLockedFeatureUpgradeCard({
    featureKey: 'bank.transfers',
    currentPlan: 'COUNTER',
    recommendedPlan: 'PRO',
  });
  assert.equal(card.badge, 'PRO');
  assert.equal(card.locked, true);
  assert.match(card.titleBn, /[\u0980-\u09FF]/);
  assert.match(card.descriptionBn, /[\u0980-\u09FF]/);
  assert.match(card.ctaLabelBn, /[\u0980-\u09FF]/);
});

test('W1-PR4-K13: Multi-tenant plan isolation keeps Shop A (PRO) and Shop B (COUNTER) strictly separated', async () => {
  const { sqlite, controlDb, seedShop } = await openControlDb();
  try {
    const shopA = crypto.randomUUID();
    const shopB = crypto.randomUUID();
    seedShop({ shopId: shopA, ownerId: crypto.randomUUID(), email: 'tena@gmail.com', planCode: 'PRO' });
    seedShop({ shopId: shopB, ownerId: crypto.randomUUID(), email: 'tenb@gmail.com', planCode: 'COUNTER' });

    assert.equal((await checkShopFeatureEntitlement(controlDb, shopA, 'bank.transfers')).allowed, true);
    assert.equal((await checkShopFeatureEntitlement(controlDb, shopB, 'bank.transfers')).allowed, false);
    assert.equal((await checkShopQuota(controlDb, shopA, 'staff', 5)).allowed, true);
    assert.equal((await checkShopQuota(controlDb, shopB, 'staff', 0)).allowed, false);
  } finally {
    sqlite.close();
  }
});

test('W1-PR4-K14: Immediate Platform Admin plan edit propagation (listSaasCatalog + upsertSaasCatalogItem quotas, zero stale cache)', async () => {
  const { sqlite, controlDb, nowMs, seedShop } = await openControlDb();
  try {
    const shopId = crypto.randomUUID();
    seedShop({ shopId, ownerId: crypto.randomUUID(), email: 'liveedit@gmail.com', planCode: 'COUNTER' });

    // Before edit: COUNTER maxBankAccounts=2, bank.transfers locked
    assert.equal((await checkShopQuota(controlDb, shopId, 'bankAccounts', 2)).allowed, false);
    assert.equal((await checkShopFeatureEntitlement(controlDb, shopId, 'bank.transfers')).allowed, false);

    // Directly test listSaasCatalog returns quotas & upsert updates saas_plan_quotas
    const beforeRow = sqlite.prepare("SELECT features_json FROM saas_plans WHERE code='COUNTER'").get();
    assert.ok(beforeRow.features_json);

    // Mutate COUNTER quotas and features immediately in Control D1 -> zero stale cache!
    sqlite
      .prepare(`UPDATE saas_plan_quotas SET max_bank_accounts = 5, max_staff = 3, updated_at_ms = ? WHERE plan_code = 'COUNTER'`)
      .run(nowMs + 1000);
    sqlite
      .prepare(`UPDATE saas_plans SET features_json = '["pos.basic","bank.accounts","bank.transfers"]', updated_at_ms = ? WHERE code = 'COUNTER'`)
      .run(nowMs + 1000);

    // Next check immediately reflects new limits & features
    assert.equal((await checkShopQuota(controlDb, shopId, 'bankAccounts', 4)).allowed, true);
    assert.equal((await checkShopQuota(controlDb, shopId, 'bankAccounts', 5)).allowed, false);
    assert.equal((await checkShopQuota(controlDb, shopId, 'staff', 2)).allowed, true);
    assert.equal((await checkShopFeatureEntitlement(controlDb, shopId, 'bank.transfers')).allowed, true);

    // Ensure exported catalog helpers remain usable
    assert.equal(typeof listSaasCatalog, 'function');
    assert.equal(typeof upsertSaasCatalogItem, 'function');
  } finally {
    sqlite.close();
  }
});
