/**
 * M15-W1: Control D1 Migration 0022, Two-Stage Safe Shop Delete, Restore,
 * Pool D1 Wipe + Recycle + Re-Bootstrap, Pilot Hard-Block & Re-Signup Unblock
 * Real SQLite/D1 Integration Test Suite (Issue #1195).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { createRealD1Adapter } from './fixtures/m03-owner-real-sqlite-harness.mjs';
import { CONTROL_D1_MIGRATIONS } from '../scripts/portable-account-config.mjs';
import { loadShopBootstrapSql } from '../scripts/build-admin-control-deploy.mjs';
import { splitSqlStatements, bootstrapPoolShopDatabase } from '../src/provisioning/shop-pool-bootstrap.ts';
import { listAvailablePoolSlots } from '../src/provisioning/shop-provisioning-router.ts';
import { hashOpaqueSessionToken } from '../src/auth/session-token.ts';
import { submitBusinessSignup, approveBusinessSignup } from '../src/auth/platform-signup-requests.ts';
import {
  softDeleteSaasShop,
  restoreSaasShop,
  purgeAndReleaseSaasShop,
} from '../src/db/m15-shop-lifecycle.ts';
import { listSaasShops, getSaasShopDetail } from '../src/db/m14-saas-commerce.ts';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const MIGRATION_0022_PATH = 'staging-migrations/platform-onboarding/0022_control_shop_delete_and_crm.sql';
const ROOT_SUBJECT = 'super-admin-root-m15';
const ROOT_TOTP_SECRET = '1234567890abcdef1234567890abcdef12345678';
const GOOGLE_ISSUER = 'https://accounts.google.com';

function applySqlFile(sqlite, relPath) {
  const sql = readFileSync(join(ROOT, relPath), 'utf8');
  for (const stmt of splitSqlStatements(sql)) {
    sqlite.exec(stmt);
  }
}

async function generateTotpCode(secretHex, step) {
  const pairs = secretHex.match(/../g);
  const raw = Uint8Array.from(pairs, (b) => Number.parseInt(b, 16));
  const key = await crypto.subtle.importKey('raw', raw, { name: 'HMAC', hash: 'SHA-1' }, false, ['sign']);
  const counter = new DataView(new ArrayBuffer(8));
  counter.setBigUint64(0, BigInt(step));
  const sig = new DataView(await crypto.subtle.sign('HMAC', key, counter));
  const offset = sig.getUint8(sig.byteLength - 1) & 15;
  return String((sig.getUint32(offset) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}

function createControlDb() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec('PRAGMA foreign_keys = ON');
  for (const entry of CONTROL_D1_MIGRATIONS) {
    applySqlFile(sqlite, entry.path);
  }
  return sqlite;
}

async function seedRootAdmin(controlSqlite, { otpStep = 10 } = {}) {
  const now = Date.now();
  const rootToken = crypto.randomBytes(32).toString('hex');
  const bindingToken = crypto.randomBytes(32).toString('hex');
  const setupHash = await hashOpaqueSessionToken(crypto.randomBytes(32).toString('hex'));
  const bindingHash = await hashOpaqueSessionToken(bindingToken);
  const tokenHash = await hashOpaqueSessionToken(rootToken);

  controlSqlite
    .prepare('INSERT INTO platform_setup_tickets VALUES (?,?,?,?,?,?,NULL)')
    .run(setupHash, 'n'.repeat(43), GOOGLE_ISSUER, ROOT_SUBJECT, now - 60_000, now + 60_000);
  controlSqlite
    .prepare('INSERT INTO platform_first_superadmin VALUES (1,?,?,?,?)')
    .run(GOOGLE_ISSUER, ROOT_SUBJECT, setupHash, now - 55_000);
  controlSqlite.prepare('INSERT INTO platform_admin_auth VALUES (1,1,1)').run();
  controlSqlite
    .prepare('INSERT INTO platform_login_challenges VALUES (?,?,?)')
    .run(bindingHash, 'c'.repeat(43), now + 60_000);
  controlSqlite
    .prepare('INSERT INTO platform_login_attempts VALUES (?,?)')
    .run(bindingHash, now - 500);
  controlSqlite
    .prepare(`
      INSERT INTO platform_admin_sessions(token_hash, binding_hash, singleton, factor_version, otp_step, issued_at_ms, expires_at_ms)
      VALUES (?, ?, 1, 1, ?, ?, ?)
    `)
    .run(tokenHash, bindingHash, otpStep, now - 200, now + 3_600_000);

  return { rootToken, tokenHash };
}

async function seedShop(
  controlSqlite,
  {
    shopId = crypto.randomUUID(),
    displayName = 'Dhaka Hardware',
    ownerEmail = 'owner1@gmail.com',
    mobileKey = '01711000001',
    databaseId = crypto.randomUUID(),
    databaseMarker = crypto.randomUUID(),
    bindingKey = 'SHOP_POOL_01',
    ownerAccountId = crypto.randomUUID(),
    planCode = 'PRO',
    subStatus = 'ACTIVE',
    subEndsAtMs = Date.now() + 30 * 86_400_000,
    withOwnerAccess = true,
    withPendingPayment = false,
    withSignupRequest = true,
  } = {},
) {
  const now = Date.now();
  controlSqlite
    .prepare('INSERT INTO platform_shop_reservations VALUES (?,?,?,?,?)')
    .run(shopId, crypto.randomUUID(), displayName, ROOT_SUBJECT, now - 10_000);
  if (bindingKey) {
    controlSqlite
      .prepare(`
        INSERT INTO platform_shop_provisioning(
          shop_id, owner_email, database_marker, stage, database_id, binding_key, allocation_evidence
        ) VALUES (?, ?, ?, 'allocated', ?, ?, 'prewarmed-pool-claim')
      `)
      .run(shopId, ownerEmail, databaseMarker, databaseId, bindingKey);
    controlSqlite
      .prepare("UPDATE platform_shop_provisioning SET stage = 'ready' WHERE shop_id = ?")
      .run(shopId);
  } else {
    // Prebound Pilot shop directly in platform_shop_bindings + platform_owner_gmail_approvals
    controlSqlite
      .prepare('INSERT INTO platform_shop_bindings(shop_id, database_id, database_marker, verified_by_subject, verified_at_ms) VALUES (?,?,?,?,?)')
      .run(shopId, databaseId, databaseMarker, ROOT_SUBJECT, now - 10_000);
    controlSqlite
      .prepare('INSERT INTO platform_owner_gmail_approvals(shop_id, email, approved_by_subject, approved_at_ms) VALUES (?,?,?,?)')
      .run(shopId, ownerEmail, ROOT_SUBJECT, now - 10_000);
  }

  if (withSignupRequest) {
    controlSqlite
      .prepare(`
        INSERT INTO platform_signup_requests(
          signup_id, gmail, mobile_key, business_name, business_category, status, shop_id,
          rejection_reason, reviewed_by_subject, created_at_ms, reviewed_at_ms
        ) VALUES (?, ?, ?, ?, 'Hardware & Sanitary', 'APPROVED', ?, '', ?, ?, ?)
      `)
      .run(crypto.randomUUID(), ownerEmail, mobileKey, displayName, shopId, ROOT_SUBJECT, now - 12_000, now - 10_000);
  }

  controlSqlite
    .prepare(`
      INSERT INTO platform_owner_identities(
        identity_id, shop_id, identity_type, identity_key, mobile_key, status, security_epoch, created_at_ms
      ) VALUES (?, ?, 'google_gmail', ?, ?, 'Active', 1, ?)
    `)
    .run(crypto.randomUUID(), shopId, ownerEmail, mobileKey, now - 9_000);

  if (withOwnerAccess) {
    const inviteHash = await hashOpaqueSessionToken(crypto.randomBytes(32).toString('hex'));
    controlSqlite
      .prepare('INSERT INTO platform_owner_invitations VALUES (?,?,?,?,?,?,?)')
      .run(inviteHash, shopId, GOOGLE_ISSUER, `owner-sub-${shopId.slice(0, 8)}`, ROOT_SUBJECT, now - 8_000, now - 7_000);
    controlSqlite
      .prepare('INSERT INTO platform_first_shop_owners VALUES (?,?,?,?,?)')
      .run(shopId, inviteHash, GOOGLE_ISSUER, `owner-sub-${shopId.slice(0, 8)}`, now - 7_000);
    // Trigger platform_shop_owner_access_on_acceptance creates enabled=1 row automatically
    const sessHash = await hashOpaqueSessionToken(crypto.randomBytes(32).toString('hex'));
    controlSqlite
      .prepare('INSERT INTO platform_shop_owner_sessions(shop_id, token_hash, issued_at_ms) VALUES (?,?,?)')
      .run(shopId, sessHash, now - 1_000);
  }

  controlSqlite
    .prepare(`
      INSERT OR IGNORE INTO saas_owner_accounts(
        owner_account_id, primary_email, google_subject, display_name, created_at_ms, updated_at_ms
      ) VALUES (?, ?, NULL, ?, ?, ?)
    `)
    .run(ownerAccountId, ownerEmail, displayName, now - 9_000, now - 9_000);

  const resolvedOwner = controlSqlite
    .prepare('SELECT owner_account_id FROM saas_owner_accounts WHERE primary_email = ?')
    .get(ownerEmail);
  const actualOwnerId = resolvedOwner.owner_account_id;

  controlSqlite
    .prepare(`
      INSERT OR IGNORE INTO saas_subscriptions(
        owner_account_id, plan_code, status, starts_at_ms, ends_at_ms, grace_ends_at_ms, expiry_note, updated_at_ms
      ) VALUES (?, ?, ?, ?, ?, NULL, '', ?)
    `)
    .run(actualOwnerId, planCode, subStatus, now - 9_000, subEndsAtMs, now - 9_000);

  controlSqlite
    .prepare(`
      INSERT INTO saas_shop_billing_state(
        shop_id, owner_account_id, billing_state, legacy_full_access, frozen_reason, updated_at_ms
      ) VALUES (?, ?, 'ACTIVE', 0, '', ?)
    `)
    .run(shopId, actualOwnerId, now - 9_000);

  if (withPendingPayment) {
    const invId = crypto.randomUUID();
    controlSqlite
      .prepare(`
        INSERT INTO saas_invoices(
          id, invoice_number, operation_id, owner_account_id, shop_id, kind, plan_code, addon_code, offer_code,
          months, description, amount_minor, currency, status, due_date_ms, paid_at_ms, meta_json, created_at_ms, updated_at_ms
        ) VALUES (?, ?, NULL, ?, ?, 'PLAN_RENEWAL', ?, NULL, NULL, 1, 'Monthly renewal', 39900, 'BDT', 'VERIFICATION_PENDING', ?, NULL, '{}', ?, ?)
      `)
      .run(invId, `INV-M15-${shopId.slice(0, 6)}`, actualOwnerId, shopId, planCode, now + 86_400_000, now - 500, now - 500);
    controlSqlite
      .prepare(`
        INSERT INTO saas_payments(
          id, payment_number, operation_id, invoice_id, owner_account_id, shop_id, method, sender_number, trx_id,
          amount_minor, reference_note, status, verified_by_subject, verified_at_ms, rejection_reason, created_at_ms
        ) VALUES (?, ?, NULL, ?, ?, ?, 'BKASH', '01711000001', ?, 39900, '', 'VERIFICATION_PENDING', NULL, NULL, '', ?)
      `)
      .run(crypto.randomUUID(), `PAY-M15-${shopId.slice(0, 6)}`, invId, actualOwnerId, shopId, `TRX${shopId.slice(0, 6).toUpperCase()}`, now - 400);
  }

  return { shopId, displayName, ownerEmail, mobileKey, databaseId, databaseMarker, bindingKey, ownerAccountId: actualOwnerId };
}

test('M15-W1 #1: Migration 0022 registers in CONTROL_D1_MIGRATIONS, preserves existing bindings/FKs, and blocks hard deletes', async () => {
  const registered = CONTROL_D1_MIGRATIONS.find((m) => m.path === MIGRATION_0022_PATH);
  assert.ok(registered, '0022_control_shop_delete_and_crm.sql must be registered in CONTROL_D1_MIGRATIONS');
  assert.equal(registered.table, 'saas_admin_notification_reads');

  // Build pre-0022 Control DB with an existing shop + child FKs, then apply 0022
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec('PRAGMA foreign_keys = ON');
  for (const entry of CONTROL_D1_MIGRATIONS) {
    if (entry.path === MIGRATION_0022_PATH) break;
    applySqlFile(sqlite, entry.path);
  }
  await seedRootAdmin(sqlite);
  const existingShop = await seedShop(sqlite, { displayName: 'Legacy Hardware' });

  applySqlFile(sqlite, MIGRATION_0022_PATH);

  const fkErrors = sqlite.prepare('PRAGMA foreign_key_check').all();
  assert.deepEqual(fkErrors, [], 'Zero foreign key violations after 0022 table rebuild');

  const binding = sqlite
    .prepare('SELECT shop_id, database_id, released_at_ms FROM platform_shop_bindings WHERE shop_id = ?')
    .get(existingShop.shopId);
  assert.equal(binding.shop_id, existingShop.shopId);
  assert.equal(binding.released_at_ms, null);

  // Trigger must still forbid updating platform_shop_bindings before shop is PURGED
  assert.throws(
    () => sqlite.prepare('UPDATE platform_shop_bindings SET released_at_ms = 12345 WHERE shop_id = ?').run(existingShop.shopId),
    /shop binding verification is immutable/,
  );

  // Seeded outreach templates must exist in saas_platform_settings
  const tplRow = sqlite.prepare("SELECT value_json FROM saas_platform_settings WHERE key = 'crm_outreach_templates'").get();
  assert.ok(tplRow, 'Default crm_outreach_templates must be seeded');
  const tpls = JSON.parse(tplRow.value_json);
  assert.ok(Array.isArray(tpls) && tpls.length >= 3);
});

test('M15-W1 #2: Stage-1 Soft Delete requires billing warning ack for active paid/pending payments, revokes sessions, preserves sibling shops, and supports Restore', async () => {
  const controlSqlite = createControlDb();
  const controlDb = createRealD1Adapter(controlSqlite);
  const { rootToken } = await seedRootAdmin(controlSqlite);

  // Multi-shop owner with Shop A (active paid + pending payment) and Shop B (sibling)
  const ownerAccountId = crypto.randomUUID();
  const shopA = await seedShop(controlSqlite, {
    displayName: 'Multi Shop A',
    ownerEmail: 'multi@gmail.com',
    mobileKey: '01711000010',
    bindingKey: 'SHOP_POOL_01',
    ownerAccountId,
    planCode: 'PRO',
    subStatus: 'ACTIVE',
    withPendingPayment: true,
  });
  const shopB = await seedShop(controlSqlite, {
    displayName: 'Multi Shop B',
    ownerEmail: 'multi@gmail.com',
    mobileKey: '01711000010',
    bindingKey: 'SHOP_POOL_02',
    ownerAccountId,
    planCode: 'PRO',
    subStatus: 'ACTIVE',
    withSignupRequest: false,
  });

  // Without acknowledgeBillingWarning -> 409 BILLING_WARNING_ACK_REQUIRED
  const blocked = await softDeleteSaasShop(controlDb, rootToken, {
    shopId: shopA.shopId,
    reason: 'Duplicate test shop cleanup',
    acknowledgeBillingWarning: false,
    env: { CONTROL_DB: controlDb },
  });
  assert.equal(blocked.status, 'conflict');
  assert.equal(blocked.code, 'BILLING_WARNING_ACK_REQUIRED');
  assert.equal(blocked.warnings.hasActivePaidSubscription, true);
  assert.equal(blocked.warnings.hasPendingPayments, true);
  assert.equal(blocked.warnings.isMultiShopOwner, true);
  assert.equal(blocked.warnings.remainingActiveSiblingShops, 1);

  // With acknowledgeBillingWarning: true -> soft deletes Shop A, preserves Shop B & owner subscription
  const deletedA = await softDeleteSaasShop(controlDb, rootToken, {
    shopId: shopA.shopId,
    reason: 'Duplicate test shop cleanup',
    acknowledgeBillingWarning: true,
    env: { CONTROL_DB: controlDb },
  });
  assert.equal(deletedA.status, 'ok');
  assert.equal(deletedA.lifecycleState, 'SOFT_DELETED');
  assert.equal(deletedA.accountSubscriptionCancelled, false);
  assert.equal(deletedA.remainingActiveSiblingShops, 1);

  // Shop A access disabled & session deleted, while Shop B remains enabled & active
  const accessA = controlSqlite.prepare('SELECT enabled FROM platform_shop_owner_access WHERE shop_id = ?').get(shopA.shopId);
  const accessB = controlSqlite.prepare('SELECT enabled FROM platform_shop_owner_access WHERE shop_id = ?').get(shopB.shopId);
  assert.equal(accessA.enabled, 0);
  assert.equal(accessB.enabled, 1);
  const sessA = controlSqlite.prepare('SELECT 1 FROM platform_shop_owner_sessions WHERE shop_id = ?').get(shopA.shopId);
  assert.equal(sessA, undefined);
  const subAfterA = controlSqlite.prepare('SELECT status FROM saas_subscriptions WHERE owner_account_id = ?').get(ownerAccountId);
  assert.equal(subAfterA.status, 'ACTIVE');

  // Restore Shop A while SOFT_DELETED -> ACTIVE
  const restored = await restoreSaasShop(controlDb, rootToken, {
    shopId: shopA.shopId,
    reason: 'Owner requested reactivation',
  });
  assert.equal(restored.status, 'ok');
  assert.equal(restored.lifecycleState, 'ACTIVE');
  assert.equal(restored.restoredAsPlanFrozen, false);
  const accessARestored = controlSqlite.prepare('SELECT enabled FROM platform_shop_owner_access WHERE shop_id = ?').get(shopA.shopId);
  assert.equal(accessARestored.enabled, 1);

  // Single-shop owner soft delete cancels saas_subscriptions because 0 active sibling shops remain
  const singleShop = await seedShop(controlSqlite, {
    displayName: 'Solo Store',
    ownerEmail: 'solo@gmail.com',
    mobileKey: '01711000011',
    bindingKey: 'SHOP_POOL_03',
    planCode: 'FREE',
    subStatus: 'TRIAL',
  });
  const delSolo = await softDeleteSaasShop(controlDb, rootToken, {
    shopId: singleShop.shopId,
    reason: 'Closing solo test shop',
    env: { CONTROL_DB: controlDb },
  });
  assert.equal(delSolo.status, 'ok');
  assert.equal(delSolo.accountSubscriptionCancelled, true);
  assert.equal(delSolo.remainingActiveSiblingShops, 0);
  const soloSub = controlSqlite.prepare('SELECT status FROM saas_subscriptions WHERE owner_account_id = ?').get(singleShop.ownerAccountId);
  assert.equal(soloSub.status, 'CANCELLED');
});

test('M15-W1 #3: Stage-2 Purge enforces Pilot 403 hard-block, exact confirmShopName, cross-surface TOTP replay fencing (zero phantom writes), Shop D1 wipe + pool recycle + re-bootstrap + re-signup unblock', async () => {
  const controlSqlite = createControlDb();
  const controlDb = createRealD1Adapter(controlSqlite);
  const pool1Sqlite = new DatabaseSync(':memory:');
  const pool1Db = createRealD1Adapter(pool1Sqlite);
  const pilotSqlite = new DatabaseSync(':memory:');
  const pilotDb = createRealD1Adapter(pilotSqlite);

  const fixedNowMs = 1_766_550_015_000; // mid-30s TOTP window
  const currentStep = Math.floor(fixedNowMs / 30_000);
  const { rootToken } = await seedRootAdmin(controlSqlite, { otpStep: currentStep - 5 });

  const pilotShopId = crypto.randomUUID();
  const pilotDbId = crypto.randomUUID();
  const pool1DbId = crypto.randomUUID();
  const pool1Marker = crypto.randomUUID();

  // Seed Pilot shop & Pool 01 shop
  await seedShop(controlSqlite, {
    shopId: pilotShopId,
    displayName: 'Sher Mohammad Sanitary',
    ownerEmail: 'pilot@gmail.com',
    mobileKey: '01711000020',
    databaseId: pilotDbId,
    bindingKey: null,
    subStatus: 'TRIAL',
    planCode: 'FREE',
  });
  const poolShop = await seedShop(controlSqlite, {
    displayName: 'Recycle Test Shop',
    ownerEmail: 'recycle@gmail.com',
    mobileKey: '01711000021',
    databaseId: pool1DbId,
    databaseMarker: pool1Marker,
    bindingKey: 'SHOP_POOL_01',
    subStatus: 'TRIAL',
    planCode: 'FREE',
  });

  // Bootstrap real Shop D1 schema inside SHOP_POOL_01 so wipe drops real tables & triggers
  const bootstrapSql = await loadShopBootstrapSql(ROOT);
  const firstBoot = await bootstrapPoolShopDatabase({
    shopDb: pool1Db,
    shopId: poolShop.shopId,
    databaseId: pool1DbId,
    databaseMarker: pool1Marker,
    identitySql: bootstrapSql.identitySql,
    schemaSql: bootstrapSql.schemaSql,
    upgradeSql: bootstrapSql.upgradeSql,
    businessName: poolShop.displayName,
    businessCategory: 'Hardware & Sanitary',
  });
  assert.equal(firstBoot.status, 'bootstrapped');

  const env = {
    CONTROL_DB: controlDb,
    PLATFORM_PILOT_DB: pilotDb,
    PLATFORM_PILOT_SHOP_ID: pilotShopId,
    PLATFORM_PILOT_D1_ID: pilotDbId,
    SHOP_POOL_01: pool1Db,
    SHOP_POOL_INVENTORY: JSON.stringify([{ binding: 'SHOP_POOL_01', databaseId: pool1DbId }]),
    SHOP_BOOTSTRAP_MIGRATION_SQL: bootstrapSql,
    PLATFORM_TOTP_SECRET: ROOT_TOTP_SECRET,
    D1_PROVISION_MODE: 'pool',
  };

  // Pool slot 01 is currently occupied
  assert.deepEqual(await listAvailablePoolSlots(env, controlDb), []);

  // Re-signup with recycle@gmail.com / 01711000021 is blocked while ACTIVE
  const blockedSignup = await submitBusinessSignup(controlDb, {
    gmail: 'recycle@gmail.com',
    mobile: '01711000021',
    businessName: 'Recycle Reborn',
    businessCategory: 'Hardware & Sanitary',
  });
  assert.equal(blockedSignup.status, 'conflict');

  // Soft delete Pilot shop, then verify Purge is HARD-BLOCKED with 403 PILOT_SHOP_PURGE_FORBIDDEN
  await softDeleteSaasShop(controlDb, rootToken, { shopId: pilotShopId, reason: 'Attempt pilot test', env });
  const totpPilot = await generateTotpCode(ROOT_TOTP_SECRET, currentStep);
  const pilotPurge = await purgeAndReleaseSaasShop(controlDb, rootToken, {
    shopId: pilotShopId,
    confirmShopName: 'Sher Mohammad Sanitary',
    totpCode: totpPilot,
    reason: 'Pilot must never purge',
    env,
    nowMs: fixedNowMs,
  });
  assert.equal(pilotPurge.status, 'forbidden');
  assert.equal(pilotPurge.code, 'PILOT_SHOP_PURGE_FORBIDDEN');

  // Purge on ACTIVE pool shop fails with 409 SOFT_DELETE_REQUIRED
  const activePurge = await purgeAndReleaseSaasShop(controlDb, rootToken, {
    shopId: poolShop.shopId,
    confirmShopName: poolShop.displayName,
    totpCode: totpPilot,
    reason: 'Skip stage 1 attempt',
    env,
    nowMs: fixedNowMs,
  });
  assert.equal(activePurge.status, 'conflict');
  assert.equal(activePurge.code, 'SOFT_DELETE_REQUIRED');

  // Stage-1 Soft Delete pool shop
  const softDel = await softDeleteSaasShop(controlDb, rootToken, {
    shopId: poolShop.shopId,
    reason: 'Decommission test tenant',
    env,
  });
  assert.equal(softDel.status, 'ok');

  // Re-signup is ALREADY unblocked once previous shop is SOFT_DELETED!
  const shopsListDeleted = await listSaasShops(controlDb, rootToken, { lifecycleFilter: 'DELETED', pilotShopId, pilotD1Id: pilotDbId });
  assert.equal(shopsListDeleted.status, 'ok');
  assert.ok(shopsListDeleted.shops.some((s) => s.shopId === poolShop.shopId && s.lifecycleState === 'SOFT_DELETED'));

  // Wrong confirmShopName -> 400 CONFIRM_SHOP_NAME_MISMATCH
  const mismatch = await purgeAndReleaseSaasShop(controlDb, rootToken, {
    shopId: poolShop.shopId,
    confirmShopName: 'Wrong Name',
    totpCode: totpPilot,
    reason: 'Exact name check',
    env,
    nowMs: fixedNowMs,
  });
  assert.equal(mismatch.status, 'invalid');
  assert.equal(mismatch.code, 'CONFIRM_SHOP_NAME_MISMATCH');

  // Stage-2 Purge with valid TOTP -> wipes SHOP_POOL_01 & releases slot
  const purged = await purgeAndReleaseSaasShop(controlDb, rootToken, {
    shopId: poolShop.shopId,
    confirmShopName: poolShop.displayName,
    totpCode: totpPilot,
    reason: 'Purge and recycle slot',
    env,
    nowMs: fixedNowMs,
  });
  assert.equal(purged.status, 'ok');
  assert.equal(purged.lifecycleState, 'PURGED');
  assert.equal(purged.releasedBindingKey, 'SHOP_POOL_01');
  assert.equal(purged.releasedDatabaseId, pool1DbId);
  assert.ok(purged.droppedTablesCount >= 10, `Expected >=10 dropped tables, got ${purged.droppedTablesCount}`);

  // Verify SHOP_POOL_01 has zero user tables/triggers left
  const remainingPoolObjects = pool1Sqlite
    .prepare("SELECT name FROM sqlite_master WHERE type IN ('table', 'trigger') AND name NOT LIKE 'sqlite_%'")
    .all();
  assert.deepEqual(remainingPoolObjects, [], 'Recycled pool D1 must be completely empty');

  // Verify platform_shop_reservations and saas_audit_log remain immutable
  const resStillExists = controlSqlite.prepare('SELECT display_name FROM platform_shop_reservations WHERE shop_id = ?').get(poolShop.shopId);
  assert.equal(resStillExists.display_name, poolShop.displayName);

  // Replaying the SAME TOTP step on another soft-deleted shop must be denied with ZERO phantom writes
  const shop2 = await seedShop(controlSqlite, {
    displayName: 'Replay Target Shop',
    ownerEmail: 'replaytarget@gmail.com',
    mobileKey: '01711000022',
    bindingKey: 'SHOP_POOL_02',
    subStatus: 'TRIAL',
    planCode: 'FREE',
  });
  await softDeleteSaasShop(controlDb, rootToken, { shopId: shop2.shopId, reason: 'Soft delete for replay test', env });
  const replayRes = await purgeAndReleaseSaasShop(controlDb, rootToken, {
    shopId: shop2.shopId,
    confirmShopName: shop2.displayName,
    totpCode: totpPilot,
    reason: 'Replay attempt on same step',
    env,
    nowMs: fixedNowMs,
  });
  assert.equal(replayRes.status, 'totp-denied');
  assert.equal(replayRes.code, 'TOTP_REPLAYED');
  // Verify ZERO phantom lifecycle mutation on shop2
  const shop2Lc = controlSqlite.prepare('SELECT state FROM saas_shop_lifecycle WHERE shop_id = ?').get(shop2.shopId);
  assert.equal(shop2Lc.state, 'SOFT_DELETED', 'Denied TOTP replay must cause ZERO phantom writes');

  // SHOP_POOL_01 is now available again!
  const freeSlots = await listAvailablePoolSlots(env, controlDb);
  assert.equal(freeSlots.length, 1);
  assert.equal(freeSlots[0].binding, 'SHOP_POOL_01');
  assert.equal(freeSlots[0].databaseId, pool1DbId);

  // Same Gmail + BD mobile can re-register and get approved right onto recycled SHOP_POOL_01!
  const resignup = await submitBusinessSignup(controlDb, {
    gmail: 'recycle@gmail.com',
    mobile: '01711000021',
    businessName: 'Recycle Reborn',
    businessCategory: 'Hardware & Sanitary',
  });
  assert.equal(resignup.status, 'created');

  const approvedNew = await approveBusinessSignup(env, rootToken, { signupId: resignup.signupId });
  assert.equal(approvedNew.status, 'approved');
  assert.equal(approvedNew.poolBinding, 'SHOP_POOL_01');
  assert.equal(approvedNew.provisioningStage, 'ready');
  assert.equal(approvedNew.bootstrap?.status, 'bootstrapped');

  // Detail on purged shop shows lifecycle + canPurge=false + canRestore=false
  const detail = await getSaasShopDetail(controlDb, rootToken, {
    shopId: poolShop.shopId,
    pilotShopId,
    pilotD1Id: pilotDbId,
  });
  assert.equal(detail.status, 'ok');
  assert.equal(detail.lifecycle.state, 'PURGED');
  assert.equal(detail.lifecycle.canRestore, false);
  assert.equal(detail.lifecycle.canPurge, false);
});
