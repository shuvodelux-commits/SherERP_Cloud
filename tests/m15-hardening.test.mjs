/**
 * M15-W1.5: Pre-W3 Hardening Regression Suite (Cloudflare D1 Atomic Batch Wipe,
 * Identity-Verified Pool Release Ordering & Owner Login / Multi-Shop Lifecycle Guards).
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
import {
  softDeleteSaasShop,
  purgeAndReleaseSaasShop,
} from '../src/db/m15-shop-lifecycle.ts';
import {
  listEligibleShopsForGoogleIdentity,
  listOwnerAuthenticatedShops,
  downgradeFreezeOwnerShops,
  swapOwnerFrozenShop,
  createOwnerSelfServiceShop,
} from '../src/db/m14-owner-multishop.ts';
import { beginFirstOwnerGmailLogin } from '../src/auth/platform-owner-gmail-login.ts';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const ROOT_SUBJECT = 'super-admin-root-m15-hardening';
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

/**
 * Cloudflare-D1-accurate adapter that:
 * 1. Ignores `PRAGMA foreign_keys = OFF` (matching real Cloudflare D1 runtime behavior).
 * 2. Counts every single `.first()`, `.all()`, `.run()`, and `.batch()` call so we prove
 *    `wipePoolShopDatabase` stays far below Cloudflare Workers Free's 50-subrequest limit.
 * 3. Optional `failDrop` flag simulates a mid-wipe D1 failure.
 */
function createCloudflareAccurateD1Adapter(sqlite, { failDrop = false } = {}) {
  const base = createRealD1Adapter(sqlite);
  let callCount = 0;

  function wrapPrepared(sql) {
    const isIgnoredFkOff = /^\s*PRAGMA\s+foreign_keys\s*=\s*(?:OFF|0|FALSE)\s*;?\s*$/i.test(sql);
    const isDrop = /^\s*DROP\s+(?:TABLE|TRIGGER|VIEW)\b/i.test(sql);
    const inner = base.prepare(sql);

    function makeWrappedBound(bound, args) {
      return {
        async first() {
          callCount += 1;
          if (isIgnoredFkOff) return null;
          return bound.first();
        },
        async all() {
          callCount += 1;
          if (isIgnoredFkOff) return { success: true, results: [] };
          return bound.all();
        },
        async run() {
          callCount += 1;
          if (isIgnoredFkOff) return { success: true, meta: { changes: 0, last_row_id: 0 } };
          if (failDrop && isDrop) throw new Error('SIMULATED_POOL_WIPE_FAILURE');
          return bound.run();
        },
        _exec() {
          if (isIgnoredFkOff) return { success: true, results: [], meta: { changes: 0 } };
          if (failDrop && isDrop) throw new Error('SIMULATED_POOL_WIPE_FAILURE');
          return bound._exec();
        },
      };
    }

    return {
      bind(...args) {
        return makeWrappedBound(inner.bind(...args), args);
      },
      async first() {
        return makeWrappedBound(inner, []).first();
      },
      async all() {
        return makeWrappedBound(inner, []).all();
      },
      async run() {
        return makeWrappedBound(inner, []).run();
      },
      _exec() {
        return makeWrappedBound(inner, [])._exec();
      },
    };
  }

  return {
    getCallCount() {
      return callCount;
    },
    resetCallCount() {
      callCount = 0;
    },
    prepare(sql) {
      return wrapPrepared(sql);
    },
    async batch(statements) {
      callCount += 1;
      return base.batch(statements);
    },
  };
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

async function seedPoolShop(
  controlSqlite,
  {
    shopId = crypto.randomUUID(),
    displayName = 'Pool Hardening Shop',
    ownerEmail = 'hardening@gmail.com',
    ownerSubject = null,
    mobileKey = '01722000001',
    databaseId = crypto.randomUUID(),
    databaseMarker = crypto.randomUUID(),
    bindingKey = 'SHOP_POOL_01',
    ownerAccountId = crypto.randomUUID(),
    planCode = 'PRO',
    billingState = 'ACTIVE',
    enrolled = true,
  } = {},
) {
  const now = Date.now();
  controlSqlite
    .prepare('INSERT INTO platform_shop_reservations VALUES (?,?,?,?,?)')
    .run(shopId, crypto.randomUUID(), displayName, ROOT_SUBJECT, now - 10_000);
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

  if (enrolled) {
    const inviteHash = await hashOpaqueSessionToken(crypto.randomBytes(32).toString('hex'));
    controlSqlite
      .prepare('INSERT INTO platform_owner_invitations VALUES (?,?,?,?,?,?,?)')
      .run(inviteHash, shopId, GOOGLE_ISSUER, ownerSubject || `sub-${shopId}`, ROOT_SUBJECT, now - 9_000, now + 60_000);
    controlSqlite
      .prepare('INSERT INTO platform_first_shop_owners VALUES (?,?,?,?,?)')
      .run(shopId, inviteHash, GOOGLE_ISSUER, ownerSubject || `sub-${shopId}`, now - 8_000);
  }

  controlSqlite
    .prepare(`
      INSERT OR IGNORE INTO saas_owner_accounts(owner_account_id, primary_email, google_subject, display_name, created_at_ms, updated_at_ms)
      VALUES (?, ?, ?, ?, ?, ?)
    `)
    .run(ownerAccountId, ownerEmail, ownerSubject || `sub-${ownerAccountId}`, displayName, now - 7_000, now - 7_000);
  controlSqlite
    .prepare(`
      INSERT OR IGNORE INTO saas_subscriptions(
        owner_account_id, plan_code, status, starts_at_ms, ends_at_ms, grace_ends_at_ms, expiry_note, updated_at_ms
      ) VALUES (?, ?, 'ACTIVE', ?, ?, ?, '', ?)
    `)
    .run(ownerAccountId, planCode, now - 7_000, now + 30 * 86_400_000, now + 37 * 86_400_000, now - 7_000);
  controlSqlite
    .prepare(`
      INSERT INTO saas_shop_billing_state(shop_id, owner_account_id, billing_state, legacy_full_access, frozen_reason, updated_at_ms)
      VALUES (?, ?, ?, 0, '', ?)
    `)
    .run(shopId, ownerAccountId, billingState, now - 7_000);
  controlSqlite
    .prepare(`
      INSERT INTO platform_owner_identities(
        identity_id, shop_id, identity_type, identity_key, mobile_key, status, security_epoch, created_at_ms
      ) VALUES (?, ?, 'google_gmail', ?, ?, 'Active', 1, ?)
    `)
    .run(crypto.randomUUID(), shopId, ownerEmail, mobileKey, now - 7_000);

  return { shopId, displayName, ownerEmail, databaseId, databaseMarker, bindingKey, ownerAccountId };
}

test('M15-W1.5 #1: Cloudflare-D1-accurate purge wipes full 60+ table Shop D1 in <= 10 D1 calls via atomic batch defer_foreign_keys', async () => {
  const controlSqlite = createControlDb();
  const controlDb = createRealD1Adapter(controlSqlite);
  const { rootToken } = await seedRootAdmin(controlSqlite);

  const pool1Sqlite = new DatabaseSync(':memory:');
  pool1Sqlite.exec('PRAGMA foreign_keys = ON');
  const pool1Db = createCloudflareAccurateD1Adapter(pool1Sqlite);
  const pool1DbId = crypto.randomUUID();

  const shop = await seedPoolShop(controlSqlite, {
    displayName: 'Full Schema D1 Wipe Shop',
    ownerEmail: 'fullwipe@gmail.com',
    databaseId: pool1DbId,
    bindingKey: 'SHOP_POOL_01',
  });

  const bootstrapBundle = await loadShopBootstrapSql(ROOT);
  const boot = await bootstrapPoolShopDatabase({
    shopDb: pool1Db,
    shopId: shop.shopId,
    databaseId: pool1DbId,
    databaseMarker: shop.databaseMarker,
    identitySql: bootstrapBundle.identitySql,
    schemaSql: bootstrapBundle.schemaSql,
    upgradeSql: bootstrapBundle.upgradeSql,
    businessName: shop.displayName,
    businessCategory: 'Hardware & Sanitary',
  });
  assert.equal(boot.status, 'bootstrapped');

  // Seed relational rows with active foreign keys so naive DROP TABLE without defer_foreign_keys fails
  pool1Sqlite.prepare("INSERT OR IGNORE INTO settings(key, value) VALUES ('shop_name', 'Full Schema D1 Wipe Shop')").run();

  const env = {
    CONTROL_DB: controlDb,
    PLATFORM_TOTP_SECRET: ROOT_TOTP_SECRET,
    SHOP_POOL_01: pool1Db,
    SHOP_POOL_INVENTORY: JSON.stringify([{ binding: 'SHOP_POOL_01', databaseId: pool1DbId }]),
    SHOP_BOOTSTRAP_MIGRATION_SQL: bootstrapBundle,
  };

  await softDeleteSaasShop(controlDb, rootToken, {
    shopId: shop.shopId,
    reason: 'Cleanup full schema shop',
    acknowledgeBillingWarning: true,
    env,
  });

  pool1Db.resetCallCount();
  const fixedNowMs = 1_767_000_000_000;
  const totp = await generateTotpCode(ROOT_TOTP_SECRET, Math.floor(fixedNowMs / 30_000));
  const purged = await purgeAndReleaseSaasShop(controlDb, rootToken, {
    shopId: shop.shopId,
    confirmShopName: shop.displayName,
    totpCode: totp,
    reason: 'Atomic D1 batch wipe verification',
    env,
    nowMs: fixedNowMs,
  });

  assert.equal(purged.status, 'ok');
  assert.equal(purged.lifecycleState, 'PURGED');
  assert.ok(purged.droppedTablesCount >= 30, `Expected >=30 tables dropped, got ${purged.droppedTablesCount}`);
  assert.ok(
    pool1Db.getCallCount() <= 10,
    `Expected <= 10 Cloudflare D1 subrequest calls during full Shop D1 wipe, got ${pool1Db.getCallCount()}`,
  );

  const remaining = pool1Sqlite
    .prepare("SELECT name FROM sqlite_master WHERE type IN ('table', 'trigger', 'view') AND name NOT LIKE 'sqlite_%'")
    .all();
  assert.deepEqual(remaining, []);
});

test('M15-W1.5 #2: Stage-2 purge fails closed on shop_identity mismatch and NEVER releases pool slot if Shop D1 wipe fails', async () => {
  const controlSqlite = createControlDb();
  const controlDb = createRealD1Adapter(controlSqlite);
  const { rootToken } = await seedRootAdmin(controlSqlite);
  const bootstrapBundle = await loadShopBootstrapSql(ROOT);

  // Case A: Physical shop_identity belongs to a DIFFERENT shop -> must fail 409 BEFORE consuming TOTP or mutating Control D1
  const wrongPoolSqlite = new DatabaseSync(':memory:');
  wrongPoolSqlite.exec('PRAGMA foreign_keys = ON');
  const wrongPoolDb = createCloudflareAccurateD1Adapter(wrongPoolSqlite);
  const pool1DbId = crypto.randomUUID();
  const shopA = await seedPoolShop(controlSqlite, {
    displayName: 'Mismatch Guard Shop',
    ownerEmail: 'mismatch@gmail.com',
    databaseId: pool1DbId,
    bindingKey: 'SHOP_POOL_01',
  });
  await bootstrapPoolShopDatabase({
    shopDb: wrongPoolDb,
    shopId: crypto.randomUUID(),
    databaseId: crypto.randomUUID(),
    databaseMarker: crypto.randomUUID(),
    identitySql: bootstrapBundle.identitySql,
    schemaSql: bootstrapBundle.schemaSql,
    upgradeSql: bootstrapBundle.upgradeSql,
    businessName: 'Other Tenant Shop',
    businessCategory: 'Hardware & Sanitary',
  });
  await softDeleteSaasShop(controlDb, rootToken, {
    shopId: shopA.shopId,
    reason: 'Soft delete before mismatch check',
    acknowledgeBillingWarning: true,
  });

  const fixedNowMs = 1_767_000_090_000;
  const totp = await generateTotpCode(ROOT_TOTP_SECRET, Math.floor(fixedNowMs / 30_000));
  const mismatchEnv = {
    CONTROL_DB: controlDb,
    PLATFORM_TOTP_SECRET: ROOT_TOTP_SECRET,
    SHOP_POOL_01: wrongPoolDb,
    SHOP_POOL_INVENTORY: JSON.stringify([{ binding: 'SHOP_POOL_01', databaseId: pool1DbId }]),
  };
  const mismatchRes = await purgeAndReleaseSaasShop(controlDb, rootToken, {
    shopId: shopA.shopId,
    confirmShopName: shopA.displayName,
    totpCode: totp,
    reason: 'Must reject wrong shop_identity',
    env: mismatchEnv,
    nowMs: fixedNowMs,
  });
  assert.equal(mismatchRes.status, 'conflict');
  assert.equal(mismatchRes.code, 'POOL_SHOP_IDENTITY_MISMATCH');
  const lcAfterMismatch = controlSqlite.prepare('SELECT state FROM saas_shop_lifecycle WHERE shop_id = ?').get(shopA.shopId);
  assert.equal(lcAfterMismatch.state, 'SOFT_DELETED', 'Mismatch must NOT mutate Control D1 lifecycle');

  // Case B: Valid shop_identity, but Shop D1 wipe fails mid-flight -> pool slot must STAY LOCKED (released_at_ms IS NULL)
  const failingPoolSqlite = new DatabaseSync(':memory:');
  failingPoolSqlite.exec('PRAGMA foreign_keys = ON');
  const failingPoolDb = createCloudflareAccurateD1Adapter(failingPoolSqlite, { failDrop: true });
  const pool2DbId = crypto.randomUUID();
  const shopB = await seedPoolShop(controlSqlite, {
    displayName: 'Wipe Failure Guard Shop',
    ownerEmail: 'wipefail@gmail.com',
    databaseId: pool2DbId,
    bindingKey: 'SHOP_POOL_02',
  });
  await bootstrapPoolShopDatabase({
    shopDb: createRealD1Adapter(failingPoolSqlite),
    shopId: shopB.shopId,
    databaseId: pool2DbId,
    databaseMarker: shopB.databaseMarker,
    identitySql: bootstrapBundle.identitySql,
    schemaSql: bootstrapBundle.schemaSql,
    upgradeSql: bootstrapBundle.upgradeSql,
    businessName: shopB.displayName,
    businessCategory: 'Hardware & Sanitary',
  });
  await softDeleteSaasShop(controlDb, rootToken, {
    shopId: shopB.shopId,
    reason: 'Soft delete before wipe failure test',
    acknowledgeBillingWarning: true,
  });

  const failEnv = {
    CONTROL_DB: controlDb,
    PLATFORM_TOTP_SECRET: ROOT_TOTP_SECRET,
    SHOP_POOL_02: failingPoolDb,
    SHOP_POOL_INVENTORY: JSON.stringify([{ binding: 'SHOP_POOL_02', databaseId: pool2DbId }]),
  };
  await assert.rejects(
    () =>
      purgeAndReleaseSaasShop(controlDb, rootToken, {
        shopId: shopB.shopId,
        confirmShopName: shopB.displayName,
        totpCode: totp,
        reason: 'Simulated wipe error',
        env: failEnv,
        nowMs: fixedNowMs,
      }),
    /SIMULATED_POOL_WIPE_FAILURE/,
  );

  const bindingRow = controlSqlite
    .prepare('SELECT released_at_ms FROM platform_shop_bindings WHERE shop_id = ?')
    .get(shopB.shopId);
  const provRow = controlSqlite
    .prepare('SELECT released_at_ms FROM platform_shop_provisioning WHERE shop_id = ?')
    .get(shopB.shopId);
  assert.equal(bindingRow.released_at_ms, null, 'Failed wipe MUST NOT release platform_shop_bindings slot');
  assert.equal(provRow.released_at_ms, null, 'Failed wipe MUST NOT release platform_shop_provisioning slot');
  const freeSlots = await listAvailablePoolSlots(failEnv, controlDb);
  assert.equal(freeSlots.length, 0, 'Unwiped pool slot MUST NOT appear in listAvailablePoolSlots');
});

test('M15-W1.5 #3: Never-logged-in Soft-Deleted shop is blocked from first-time Gmail login (multi-shop & single-shop)', async () => {
  const controlSqlite = createControlDb();
  const controlDb = createRealD1Adapter(controlSqlite);
  const { rootToken } = await seedRootAdmin(controlSqlite);
  const bootstrapBundle = await loadShopBootstrapSql(ROOT);

  const shopSqlite = new DatabaseSync(':memory:');
  shopSqlite.exec('PRAGMA foreign_keys = ON');
  const shopDb = createRealD1Adapter(shopSqlite);
  const shopDbId = crypto.randomUUID();

  // Approved shop where Owner has NEVER logged in yet (no platform_first_shop_owners / platform_shop_owner_access row)
  const shop = await seedPoolShop(controlSqlite, {
    displayName: 'Never Logged In Shop',
    ownerEmail: 'neverlogged@gmail.com',
    databaseId: shopDbId,
    bindingKey: 'SHOP_POOL_01',
    enrolled: false,
  });
  await bootstrapPoolShopDatabase({
    shopDb,
    shopId: shop.shopId,
    databaseId: shopDbId,
    databaseMarker: shop.databaseMarker,
    identitySql: bootstrapBundle.identitySql,
    schemaSql: bootstrapBundle.schemaSql,
    upgradeSql: bootstrapBundle.upgradeSql,
    businessName: shop.displayName,
    businessCategory: 'Hardware & Sanitary',
  });

  // Before Soft Delete: eligible for first-time Gmail login
  const eligibleBefore = await listEligibleShopsForGoogleIdentity(
    controlDb,
    { issuer: GOOGLE_ISSUER, subject: 'brand-new-google-sub', email: 'neverlogged@gmail.com' },
    { allowFirstTimeGmail: true },
  );
  assert.equal(eligibleBefore.length, 1);

  // Soft Delete the shop before first owner login
  const del = await softDeleteSaasShop(controlDb, rootToken, {
    shopId: shop.shopId,
    reason: 'Delete before first owner login',
    acknowledgeBillingWarning: true,
  });
  assert.equal(del.status, 'ok');

  // After Soft Delete: MUST NOT appear in first-time Gmail eligible shops
  const eligibleAfter = await listEligibleShopsForGoogleIdentity(
    controlDb,
    { issuer: GOOGLE_ISSUER, subject: 'brand-new-google-sub', email: 'neverlogged@gmail.com' },
    { allowFirstTimeGmail: true },
  );
  assert.equal(eligibleAfter.length, 0, 'Soft-deleted never-logged-in shop must be excluded from first-time Gmail login');

  // Single-shop beginFirstOwnerGmailLogin must also reject it
  const challenge = await beginFirstOwnerGmailLogin({
    CONTROL_DB: controlDb,
    PLATFORM_PILOT_DB: shopDb,
    PLATFORM_PILOT_SHOP_ID: shop.shopId,
    PLATFORM_PILOT_D1_ID: shopDbId,
    PLATFORM_PILOT_MARKER: shop.databaseMarker,
  });
  assert.equal(challenge, null, 'beginFirstOwnerGmailLogin must refuse soft-deleted shop');
});

test('M15-W1.5 #4: Multi-shop switcher, downgrade-freeze, monthly swap & self-service limit exclude Soft-Deleted shops', async () => {
  const controlSqlite = createControlDb();
  const controlDb = createRealD1Adapter(controlSqlite);
  const { rootToken } = await seedRootAdmin(controlSqlite);

  const ownerAccountId = crypto.randomUUID();
  const ownerSubject = 'google-sub-multishop-hardening';
  const ownerEmail = 'multihardening@gmail.com';

  const shop1 = await seedPoolShop(controlSqlite, {
    displayName: 'Active Furniture Shop',
    ownerEmail,
    ownerSubject,
    bindingKey: 'SHOP_POOL_01',
    ownerAccountId,
    planCode: 'PRO',
    billingState: 'ACTIVE',
  });
  const shop2 = await seedPoolShop(controlSqlite, {
    displayName: 'Deleted CNC Shop',
    ownerEmail,
    ownerSubject,
    bindingKey: 'SHOP_POOL_02',
    ownerAccountId,
    planCode: 'PRO',
    billingState: 'ACTIVE',
  });

  // Soft Delete shop2
  const del2 = await softDeleteSaasShop(controlDb, rootToken, {
    shopId: shop2.shopId,
    reason: 'Close secondary branch',
    acknowledgeBillingWarning: true,
  });
  assert.equal(del2.status, 'ok');
  assert.equal(del2.accountSubscriptionCancelled, false);

  // 1. Multi-shop switcher MUST NOT list Soft-Deleted shop2
  const switcherShops = await listOwnerAuthenticatedShops(controlDb, {
    currentShopId: shop1.shopId,
    ownerSubject,
    issuer: GOOGLE_ISSUER,
  });
  assert.deepEqual(
    switcherShops.map((s) => s.shopId),
    [shop1.shopId],
    'Soft-deleted shop must not appear in Owner Shop Switcher',
  );

  // 2. Monthly swap MUST reject swapping with Soft-Deleted shop2
  const swapRes = await swapOwnerFrozenShop(controlDb, {
    currentShopId: shop1.shopId,
    actorId: ownerSubject,
    freezeShopId: shop1.shopId,
    unfreezeShopId: shop2.shopId,
    reason: 'Attempt swap into soft-deleted shop',
  });
  assert.equal(swapRes.status, 'forbidden');

  // 3. Downgrade freeze keeping shop1 must only consider active owned shops and not leak shop2 into frozenShopIds
  const downRes = await downgradeFreezeOwnerShops(controlDb, {
    currentShopId: shop1.shopId,
    actorId: ownerSubject,
    keepActiveShopIds: [shop1.shopId],
    targetPlanCode: 'COUNTER',
    reason: 'Downgrade to 1 shop',
  });
  assert.equal(downRes.status, 'ok');
  assert.deepEqual(downRes.frozenShopIds, [], 'Soft-deleted shop should not be treated as an active owned shop during downgrade');

  // 4. Re-upgrade to PRO (max_shops=3) and verify self-service create does NOT count soft-deleted shop2
  controlSqlite
    .prepare("UPDATE saas_subscriptions SET plan_code = 'PRO' WHERE owner_account_id = ?")
    .run(ownerAccountId);
  const createRes = await createOwnerSelfServiceShop(controlDb, {}, {
    currentShopId: shop1.shopId,
    ownerSubject,
    issuer: GOOGLE_ISSUER,
    businessName: 'New Replacement Branch',
    businessCategory: 'Hardware & Sanitary',
  });
  assert.notEqual(createRes.code, 'PLAN_SHOP_LIMIT_REACHED');
});
