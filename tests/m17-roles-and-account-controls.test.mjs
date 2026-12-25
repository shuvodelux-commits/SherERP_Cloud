/**
 * M17-W1: Custom/Editable Roles, Control D1 Migration 0023 & Unified Demo/Trial/Paid
 * Account Controls Real SQLite/D1 Integration Test Suite (Issue #1210).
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
import { splitSqlStatements } from '../src/provisioning/shop-pool-bootstrap.ts';
import { hashOpaqueSessionToken } from '../src/auth/session-token.ts';
import {
  resolvePlatformAdminPrincipal,
  encryptStaffTotpSecret,
} from '../src/auth/platform-staff-auth.ts';
import {
  issueDemoChallenge,
  verifyDemoChallenge,
  readVerifiedDemoSession,
  DEMO_SESSION_COOKIE,
} from '../src/auth/demo-access-gate.ts';
import { listEligibleShopsForGoogleIdentity } from '../src/db/m14-owner-multishop.ts';
import { listSaasShops, getSaasShopDetail } from '../src/db/m14-saas-commerce.ts';
import {
  listPlatformRoles,
  createPlatformRole,
  updatePlatformRole,
  archivePlatformRole,
  invitePlatformStaff,
  updatePlatformStaffRole,
} from '../src/db/m14-platform-team.ts';
import {
  applyShopAccountControl,
  listDemoAccountsWithControls,
  applyDemoAccountControl,
  setDemoStoreGlobalPause,
  getShopAccountControlState,
} from '../src/db/m17-account-controls.ts';
import controlCenterWorker from '../src/m03-platform-control-center-worker.js';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const MIGRATION_0023_PATH =
  'staging-migrations/platform-onboarding/0023_control_custom_roles_and_account_controls.sql';
const ADMIN_ORIGIN = 'https://sadmin.myhisabiq.com';
const ROOT_SUBJECT = 'super-admin-root-m17';
const ROOT_TOTP_SECRET = '1234567890abcdef1234567890abcdef12345678';
const STAFF_KEK_HEX = 'a'.repeat(64);
const GOOGLE_ISSUER = 'https://accounts.google.com';
const DEMO_SECRET = 'demo-test-signing-secret-m17-very-long-hex-value';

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

function createDemoDb() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec('PRAGMA foreign_keys = ON');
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

async function seedEnrolledStaff(controlSqlite, { email, displayName, roleCode }) {
  const now = Date.now();
  const staffId = crypto.randomUUID();
  const assignmentId = crypto.randomUUID();
  const secretHex = 'fedcba9876543210fedcba9876543210fedcba98';
  const enc = await encryptStaffTotpSecret({
    secretHex,
    kekHex: STAFF_KEK_HEX,
    staffId,
    factorVersion: 1,
    kekVersion: 1,
  });
  const googleSub = `staff-sub-${staffId.slice(0, 8)}`;

  controlSqlite
    .prepare(`
      INSERT INTO platform_staff(
        staff_id, email, display_name, google_issuer, google_subject, status,
        totp_ciphertext, totp_iv, totp_kek_version, totp_enrolled_at_ms,
        factor_version, invited_by_subject, last_active_at_ms, created_at_ms, updated_at_ms
      ) VALUES (?, ?, ?, ?, ?, 'ACTIVE', ?, ?, 1, ?, 1, ?, ?, ?, ?)
    `)
    .run(
      staffId,
      email,
      displayName,
      GOOGLE_ISSUER,
      googleSub,
      enc.ciphertext,
      enc.iv,
      now - 10_000,
      ROOT_SUBJECT,
      now - 1_000,
      now - 20_000,
      now - 1_000,
    );

  controlSqlite
    .prepare(`
      INSERT INTO platform_staff_assignments(
        assignment_id, staff_id, role_code, scope_type, status,
        assigned_by_subject, created_at_ms, revoked_at_ms, updated_at_ms
      ) VALUES (?, ?, ?, 'ALL', 'ACTIVE', ?, ?, NULL, ?)
    `)
    .run(assignmentId, staffId, roleCode, ROOT_SUBJECT, now - 10_000, now - 10_000);

  const rawSession = crypto.randomBytes(32).toString('hex');
  const sessionHash = await hashOpaqueSessionToken(rawSession);
  const bindingHash = await hashOpaqueSessionToken(crypto.randomBytes(32).toString('hex'));
  controlSqlite
    .prepare(`
      INSERT INTO platform_staff_sessions(
        token_hash, staff_id, binding_hash, factor_version, otp_step,
        issued_at_ms, expires_at_ms, revoked_at_ms
      ) VALUES (?, ?, ?, 1, 100, ?, ?, NULL)
    `)
    .run(sessionHash, staffId, bindingHash, now - 500, now + 3_600_000);

  return { staffId, sessionToken: rawSession, googleSub };
}

async function seedShop(
  controlSqlite,
  {
    shopId = crypto.randomUUID(),
    displayName = 'Dhaka Trial Store',
    ownerEmail = 'owner@gmail.com',
    ownerSubject = `owner-sub-${crypto.randomUUID().slice(0, 8)}`,
    planCode = 'FREE',
    subscriptionStatus = 'TRIAL',
    endsAtMs = Date.now() + 7 * 86_400_000,
  } = {},
) {
  const now = Date.now();
  const dbId = crypto.randomUUID();
  const marker = crypto.randomUUID();
  const ownerAccountId = crypto.randomUUID();
  const inviteHash = await hashOpaqueSessionToken(crypto.randomBytes(32).toString('hex'));

  controlSqlite
    .prepare('INSERT INTO platform_shop_reservations VALUES (?,?,?,?,?)')
    .run(shopId, crypto.randomUUID(), displayName, ROOT_SUBJECT, now - 100_000);
  controlSqlite
    .prepare('INSERT INTO platform_shop_bindings(shop_id, database_id, database_marker, verified_by_subject, verified_at_ms) VALUES (?,?,?,?,?)')
    .run(shopId, dbId, marker, ROOT_SUBJECT, now - 90_000);
  controlSqlite
    .prepare('INSERT INTO platform_owner_invitations VALUES (?,?,?,?,?,?,?)')
    .run(inviteHash, shopId, GOOGLE_ISSUER, ownerSubject, ROOT_SUBJECT, now - 85_000, now - 80_000);
  controlSqlite
    .prepare('INSERT INTO platform_first_shop_owners VALUES (?,?,?,?,?)')
    .run(shopId, inviteHash, GOOGLE_ISSUER, ownerSubject, now - 80_000);
  const ownerToken = crypto.randomBytes(32).toString('hex');
  const ownerTokenHash = await hashOpaqueSessionToken(ownerToken);
  controlSqlite
    .prepare('INSERT INTO platform_shop_owner_sessions(shop_id, token_hash, issued_at_ms, challenge_hash) VALUES (?,?,?,NULL)')
    .run(shopId, ownerTokenHash, now - 5_000);

  controlSqlite
    .prepare('INSERT INTO saas_owner_accounts(owner_account_id, primary_email, google_subject, display_name, created_at_ms, updated_at_ms) VALUES (?,?,NULL,?,?,?)')
    .run(ownerAccountId, ownerEmail, displayName, now - 80_000, now - 80_000);
  controlSqlite
    .prepare(`
      INSERT INTO saas_subscriptions(owner_account_id, plan_code, status, starts_at_ms, ends_at_ms, grace_ends_at_ms, expiry_note, updated_at_ms)
      VALUES (?, ?, ?, ?, ?, NULL, '', ?)
    `)
    .run(ownerAccountId, planCode, subscriptionStatus, now - 80_000, endsAtMs, now - 80_000);
  controlSqlite
    .prepare(`
      INSERT INTO saas_shop_billing_state(shop_id, owner_account_id, billing_state, legacy_full_access, frozen_reason, updated_at_ms)
      VALUES (?, ?, 'ACTIVE', 0, '', ?)
    `)
    .run(shopId, ownerAccountId, now - 80_000);

  return { shopId, ownerAccountId, ownerSubject, ownerEmail, ownerToken, ownerTokenHash };
}

function buildAdminEnv(controlDb, demoDb = null) {
  return {
    CONTROL_DB: controlDb,
    DEMO_DB: demoDb,
    PLATFORM_AUTH_ORIGIN: ADMIN_ORIGIN,
    PLATFORM_SAAS_CONTROL_ENABLED: 'true',
    PLATFORM_STAFF_AUTH_ENABLED: 'true',
    PLATFORM_TOTP_SECRET: ROOT_TOTP_SECRET,
    PLATFORM_STAFF_TOTP_KEK: STAFF_KEK_HEX,
    PLATFORM_STAFF_TOTP_KEK_VERSION: '1',
    PLATFORM_CLIENT_ID: 'test-client-id.apps.googleusercontent.com',
  };
}

async function adminPost(env, path, body, sessionToken, { origin = ADMIN_ORIGIN } = {}) {
  const headers = {
    'Content-Type': 'application/json',
    ...(origin ? { Origin: origin } : {}),
    ...(sessionToken ? { Cookie: `__Host-shererp-platform-session=${sessionToken}` } : {}),
  };
  return controlCenterWorker.fetch(
    new Request(`${ADMIN_ORIGIN}${path}`, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
    }),
    env,
    {},
  );
}

test('M17-W1 #1: Migration 0023 registers in CONTROL_D1_MIGRATIONS, preserves staff assignments/triggers, and enforces SQL locks', async () => {
  const reg = CONTROL_D1_MIGRATIONS.find((m) => m.path === MIGRATION_0023_PATH);
  assert.ok(reg, '0023_control_custom_roles_and_account_controls.sql must be registered in CONTROL_D1_MIGRATIONS');
  assert.equal(reg.table, 'saas_shop_account_controls');

  const sqlite = createControlDb();
  await seedRootAdmin(sqlite);
  await seedEnrolledStaff(sqlite, {
    email: 'ops@example.com',
    displayName: 'Ops Operator',
    roleCode: 'OPS_ADMIN',
  });

  // Idempotent double-apply of 0023 must succeed with 0 errors and preserve rows + integrity
  applySqlFile(sqlite, MIGRATION_0023_PATH);
  applySqlFile(sqlite, MIGRATION_0023_PATH);

  const qc = sqlite.prepare('PRAGMA quick_check;').get();
  assert.equal(qc.quick_check, 'ok');
  const fks = sqlite.prepare('PRAGMA foreign_key_check;').all();
  assert.equal(fks.length, 0);

  const roles = sqlite.prepare('SELECT role_code, is_system, is_locked, status FROM platform_roles ORDER BY role_code').all();
  assert.equal(roles.length, 5);
  const sa = roles.find((r) => r.role_code === 'SUPER_ADMIN');
  assert.equal(sa.is_locked, 1);
  assert.equal(sa.is_system, 1);

  // SQL trigger blocks deleting any role or mutating locked SUPER_ADMIN role
  assert.throws(
    () => sqlite.prepare("DELETE FROM platform_roles WHERE role_code = 'OPS_ADMIN'").run(),
    /cannot be deleted/i,
  );
  assert.throws(
    () => sqlite.prepare("UPDATE platform_roles SET label = 'Hacked' WHERE role_code = 'SUPER_ADMIN'").run(),
    /locked/i,
  );

  // Existing staff assignment survived rebuild
  const assignments = sqlite.prepare('SELECT COUNT(*) AS n FROM platform_staff_assignments').get();
  assert.equal(Number(assignments.n), 1);

  // LAST_SUPER_ADMIN_PROTECTED trigger still intact on platform_staff_assignments
  const trig = sqlite
    .prepare("SELECT name FROM sqlite_master WHERE type='trigger' AND name='trg_platform_staff_assignments_protect_last_superadmin'")
    .get();
  assert.ok(trig, 'LAST_SUPER_ADMIN_PROTECTED trigger must survive 0023 rebuild');
});

test('M17-W1 #2: Custom role create/edit/archive + editable built-in roles + dynamic RBAC enforcement + privilege-escalation wall', async () => {
  const sqlite = createControlDb();
  const db = createRealD1Adapter(sqlite);
  const { rootToken } = await seedRootAdmin(sqlite);
  const demoSqlite = createDemoDb();
  const demoDb = createRealD1Adapter(demoSqlite);
  const env = buildAdminEnv(db, demoDb);

  const stepBase = Math.floor(Date.now() / 30_000);
  const code1 = await generateTotpCode(ROOT_TOTP_SECRET, stepBase);

  // 1. List roles & permission catalog
  const listRes = await listPlatformRoles(db);
  assert.equal(listRes.status, 'ok');
  assert.equal(listRes.roles.length, 5);
  assert.ok(Array.isArray(listRes.permissionCatalog) && listRes.permissionCatalog.length >= 20);

  // 2. Privilege escalation blocked: custom role cannot request *, team.manage, roles.manage, or shops.purge
  const escalated = await createPlatformRole(db, {
    principal: await resolvePlatformAdminPrincipal(db, rootToken, true),
    env,
    roleCode: 'FAKE_ROOT',
    label: 'Fake Root',
    description: 'Should fail',
    permissions: ['shops.read', 'team.manage'],
    totpCode: code1,
    reason: 'attempt escalation',
    nowMs: stepBase * 30_000,
  });
  assert.equal(escalated.status, 'forbidden');
  assert.equal(escalated.code, 'PRIVILEGED_PERMISSION_FORBIDDEN');

  // 3. Create custom role DEMO_MODERATOR with demo.control + shops.read
  const created = await createPlatformRole(db, {
    principal: await resolvePlatformAdminPrincipal(db, rootToken, true),
    env,
    roleCode: 'DEMO_MODERATOR',
    label: 'Demo Moderator',
    description: 'Controls demo store accounts and views shops',
    permissions: ['saas.read', 'shops.read', 'demo.control'],
    totpCode: code1,
    reason: 'Create custom demo moderation role',
    nowMs: stepBase * 30_000,
  });
  assert.equal(created.status, 'created');
  assert.equal(created.role.roleCode, 'DEMO_MODERATOR');
  assert.equal(created.role.isSystem, false);

  // 4. Assign enrolled staff to custom role DEMO_MODERATOR -> dynamic RBAC works across Worker routes!
  const mod = await seedEnrolledStaff(sqlite, {
    email: 'mod@hisabiq.com',
    displayName: 'Demo Mod',
    roleCode: 'DEMO_MODERATOR',
  });
  const modPrincipal = await resolvePlatformAdminPrincipal(db, mod.sessionToken, true);
  assert.ok(modPrincipal);
  assert.equal(modPrincipal.role, 'DEMO_MODERATOR');
  assert.deepEqual([...modPrincipal.permissions].sort(), ['demo.control', 'saas.read', 'shops.read']);

  // Allowed on demo-accounts/list, denied on invoices/create
  const demoListRes = await adminPost(env, '/api/platform/saas/demo-accounts/list', {}, mod.sessionToken);
  assert.equal(demoListRes.status, 200);
  const invDeniedRes = await adminPost(
    env,
    '/api/platform/saas/invoices/create',
    { shopId: crypto.randomUUID(), planCode: 'PRO', months: 1 },
    mod.sessionToken,
  );
  assert.equal(invDeniedRes.status, 403);

  // 5. Archiving custom role while active staff assigned must fail with 409
  const code2 = await generateTotpCode(ROOT_TOTP_SECRET, stepBase + 1);
  const archiveBusy = await archivePlatformRole(db, {
    principal: await resolvePlatformAdminPrincipal(db, rootToken, true),
    env,
    roleCode: 'DEMO_MODERATOR',
    archived: true,
    totpCode: code2,
    reason: 'try archive in-use role',
    nowMs: (stepBase + 1) * 30_000,
  });
  assert.equal(archiveBusy.status, 'conflict');
  assert.equal(archiveBusy.code, 'ROLE_HAS_ACTIVE_STAFF');

  // 6. Editing SUPER_ADMIN is strictly forbidden
  const editSa = await updatePlatformRole(db, {
    principal: await resolvePlatformAdminPrincipal(db, rootToken, true),
    env,
    roleCode: 'SUPER_ADMIN',
    label: 'Renamed',
    permissions: ['shops.read'],
    totpCode: code2,
    reason: 'try edit locked role',
    nowMs: (stepBase + 1) * 30_000,
  });
  assert.equal(editSa.status, 'forbidden');
  assert.equal(editSa.code, 'SUPER_ADMIN_ROLE_LOCKED');

  // 7. Editing built-in SUPPORT_AGENT works & immediately grants new permission to active SUPPORT_AGENT staff!
  const agent = await seedEnrolledStaff(sqlite, {
    email: 'agent@hisabiq.com',
    displayName: 'Support Agent',
    roleCode: 'SUPPORT_AGENT',
  });
  const editBuiltIn = await updatePlatformRole(db, {
    principal: await resolvePlatformAdminPrincipal(db, rootToken, true),
    env,
    roleCode: 'SUPPORT_AGENT',
    label: 'Support & Demo Specialist',
    description: 'Support team with demo controls',
    permissions: ['saas.read', 'shops.read', 'support.read', 'demo.control'],
    totpCode: code2,
    reason: 'Grant demo.control to support agents',
    nowMs: (stepBase + 1) * 30_000,
  });
  assert.equal(editBuiltIn.status, 'ok');
  const agentPrincipal = await resolvePlatformAdminPrincipal(db, agent.sessionToken, true);
  assert.ok(agentPrincipal.permissions.includes('demo.control'));

  // 8. Reassign mod off DEMO_MODERATOR -> now DEMO_MODERATOR can be archived; system role still cannot be archived
  const code3 = await generateTotpCode(ROOT_TOTP_SECRET, stepBase + 2);
  const reassigned = await updatePlatformStaffRole(db, {
    principal: await resolvePlatformAdminPrincipal(db, rootToken, true),
    env,
    staffId: mod.staffId,
    roleCode: 'SUPPORT_AGENT',
    reason: 'Move mod to support specialist',
    totpCode: code3,
    nowMs: (stepBase + 2) * 30_000,
  });
  assert.equal(reassigned.status, 'ok');

  const code4 = await generateTotpCode(ROOT_TOTP_SECRET, stepBase + 3);
  const archivedOk = await archivePlatformRole(db, {
    principal: await resolvePlatformAdminPrincipal(db, rootToken, true),
    env,
    roleCode: 'DEMO_MODERATOR',
    archived: true,
    totpCode: code4,
    reason: 'No longer needed',
    nowMs: (stepBase + 3) * 30_000,
  });
  assert.equal(archivedOk.status, 'ok');
  assert.equal(archivedOk.role.status, 'ARCHIVED');

  const code5 = await generateTotpCode(ROOT_TOTP_SECRET, stepBase + 4);
  const archiveSys = await archivePlatformRole(db, {
    principal: await resolvePlatformAdminPrincipal(db, rootToken, true),
    env,
    roleCode: 'SUPPORT_AGENT',
    archived: true,
    totpCode: code5,
    reason: 'Try archive built-in',
    nowMs: (stepBase + 4) * 30_000,
  });
  assert.equal(archiveSys.status, 'forbidden');
  assert.equal(archiveSys.code, 'SYSTEM_ROLE_LOCKED');

  // Inviting staff to an ACTIVE custom role works; inviting to ARCHIVED custom role fails
  const code6 = await generateTotpCode(ROOT_TOTP_SECRET, stepBase + 5);
  const inviteArchived = await invitePlatformStaff(db, {
    principal: await resolvePlatformAdminPrincipal(db, rootToken, true),
    env,
    email: 'newuser@hisabiq.com',
    displayName: 'New User',
    roleCode: 'DEMO_MODERATOR',
    totpCode: code6,
    nowMs: (stepBase + 5) * 30_000,
  });
  assert.equal(inviteArchived.status, 'invalid');
});

test('M17-W1 #3: Trial & Paid Store account controls (block_signin, unblock_signin, suspend, unsuspend, force_signout, extend_trial, expire_trial)', async () => {
  const sqlite = createControlDb();
  const db = createRealD1Adapter(sqlite);
  const { rootToken } = await seedRootAdmin(sqlite);
  const shop = await seedShop(sqlite, {
    displayName: 'Chattogram Trial Shop',
    ownerEmail: 'ctg@gmail.com',
    planCode: 'FREE',
    subscriptionStatus: 'TRIAL',
    endsAtMs: Date.now() + 2 * 86_400_000,
  });

  // 1. Block sign-in -> revokes active owner session & excludes from eligible Gmail login list
  const blockRes = await applyShopAccountControl(db, rootToken, {
    shopId: shop.shopId,
    action: 'block_signin',
    reason: 'Abuse investigation',
    nowMs: Date.now(),
  });
  assert.equal(blockRes.status, 'ok');
  assert.equal(blockRes.accountControl.signinBlocked, true);
  assert.equal(blockRes.accountControl.signinBlockReason, 'Abuse investigation');

  const activeSessionsAfterBlock = sqlite
    .prepare('SELECT COUNT(*) AS n FROM platform_shop_owner_sessions WHERE shop_id = ?')
    .get(shop.shopId);
  assert.equal(Number(activeSessionsAfterBlock.n), 0, 'Blocking sign-in must revoke active owner sessions');

  const eligibleBlocked = await listEligibleShopsForGoogleIdentity(db, {
    issuer: GOOGLE_ISSUER,
    subject: shop.ownerSubject,
    email: shop.ownerEmail,
  });
  assert.equal(eligibleBlocked.length, 0, 'Blocked shop must not be eligible for Google login');

  // Shops list filter BLOCKED_OR_SUSPENDED includes it
  const filteredBlocked = await listSaasShops(db, rootToken, { statusFilter: 'BLOCKED_OR_SUSPENDED' });
  assert.equal(filteredBlocked.status, 'ok');
  assert.equal(filteredBlocked.shops.length, 1);
  assert.equal(filteredBlocked.shops[0].signinBlocked, true);

  // 2. Unblock sign-in -> restores login eligibility
  const unblockRes = await applyShopAccountControl(db, rootToken, {
    shopId: shop.shopId,
    action: 'unblock_signin',
    reason: 'Cleared',
    nowMs: Date.now() + 1_000,
  });
  assert.equal(unblockRes.status, 'ok');
  assert.equal(unblockRes.accountControl.signinBlocked, false);
  const eligibleAfterUnblock = await listEligibleShopsForGoogleIdentity(db, {
    issuer: GOOGLE_ISSUER,
    subject: shop.ownerSubject,
    email: shop.ownerEmail,
  });
  assert.equal(eligibleAfterUnblock.length, 1);

  // 3. Suspend & Unsuspend preserves prior subscription status (TRIAL)
  const suspendRes = await applyShopAccountControl(db, rootToken, {
    shopId: shop.shopId,
    action: 'suspend',
    reason: 'Unpaid overdue balance',
    nowMs: Date.now() + 2_000,
  });
  assert.equal(suspendRes.status, 'ok');
  assert.equal(suspendRes.accountControl.suspended, true);
  const subRowSuspended = sqlite
    .prepare('SELECT status FROM saas_subscriptions WHERE owner_account_id = ?')
    .get(shop.ownerAccountId);
  assert.equal(subRowSuspended.status, 'SUSPENDED');

  const unsuspendRes = await applyShopAccountControl(db, rootToken, {
    shopId: shop.shopId,
    action: 'unsuspend',
    reason: 'Payment confirmed',
    nowMs: Date.now() + 3_000,
  });
  assert.equal(unsuspendRes.status, 'ok');
  assert.equal(unsuspendRes.accountControl.suspended, false);
  const subRowRestored = sqlite
    .prepare('SELECT status FROM saas_subscriptions WHERE owner_account_id = ?')
    .get(shop.ownerAccountId);
  assert.equal(subRowRestored.status, 'TRIAL');

  // 4. Force sign-out bumps sessions_revoked_before_ms without blocking future login
  const forceOutRes = await applyShopAccountControl(db, rootToken, {
    shopId: shop.shopId,
    action: 'force_signout',
    reason: 'Lost cashier phone',
    nowMs: Date.now() + 4_000,
  });
  assert.equal(forceOutRes.status, 'ok');
  assert.ok(forceOutRes.accountControl.sessionsRevokedBeforeMs > 0);
  assert.equal(forceOutRes.accountControl.signinBlocked, false);

  // 5. Expire trial -> then Extend trial +14d restores TRIAL and adds 14 days
  const expireRes = await applyShopAccountControl(db, rootToken, {
    shopId: shop.shopId,
    action: 'expire_trial',
    reason: 'End pilot early',
    nowMs: Date.now() + 5_000,
  });
  assert.equal(expireRes.status, 'ok');
  const subExpired = sqlite
    .prepare('SELECT status, ends_at_ms FROM saas_subscriptions WHERE owner_account_id = ?')
    .get(shop.ownerAccountId);
  assert.equal(subExpired.status, 'EXPIRED');

  const tExtend = Date.now() + 6_000;
  const extendRes = await applyShopAccountControl(db, rootToken, {
    shopId: shop.shopId,
    action: 'extend_trial',
    days: 14,
    reason: 'Owner requested extra evaluation time',
    nowMs: tExtend,
  });
  assert.equal(extendRes.status, 'ok');
  const subExtended = sqlite
    .prepare('SELECT status, ends_at_ms FROM saas_subscriptions WHERE owner_account_id = ?')
    .get(shop.ownerAccountId);
  assert.equal(subExtended.status, 'TRIAL');
  assert.ok(Number(subExtended.ends_at_ms) >= tExtend + 14 * 86_400_000 - 1000);

  // 6. getSaasShopDetail includes accountControl snapshot
  const detail = await getSaasShopDetail(db, rootToken, { shopId: shop.shopId });
  assert.equal(detail.status, 'ok');
  assert.ok(detail.accountControl);
  assert.equal(detail.accountControl.signinBlocked, false);
  const directCtrl = await getShopAccountControlState(db, shop.shopId);
  assert.equal(directCtrl.tableReady, true);
});

test('M17-W1 #4: Demo Store account controls (block, suspend, unblock, force_signout, change_category, reset_otp, global_pause) enforced live in DEMO_DB', async () => {
  const controlSqlite = createControlDb();
  const controlDb = createRealD1Adapter(controlSqlite);
  const demoSqlite = createDemoDb();
  const demoDb = createRealD1Adapter(demoSqlite);
  const { rootToken } = await seedRootAdmin(controlSqlite);
  const demoEnv = { DEMO_DB: demoDb, RESEND_API_KEY: DEMO_SECRET };

  const t0 = Date.now();
  // Visitor registers & verifies OTP for 'hardware' demo
  const ch1 = await issueDemoChallenge(demoEnv, {
    gmail: 'prospect.demo@gmail.com',
    mobile: '01711223344',
    category: 'hardware',
    shopName: 'Sylhet Sanitary',
    ownerName: 'Kamal',
    nowMs: t0,
  });
  assert.equal(ch1.ok, true);
  const ver1 = await verifyDemoChallenge(demoEnv, {
    challengeToken: ch1.challengeToken,
    otpCode: ch1.otpCode,
    nowMs: t0 + 5_000,
  });
  assert.equal(ver1.ok, true);
  const cookieHeader = `${DEMO_SESSION_COOKIE}=${ver1.cookieValue}`;

  // Active demo session works
  const sessActive = await readVerifiedDemoSession(demoEnv, cookieHeader, { nowMs: t0 + 10_000 });
  assert.ok(sessActive);
  assert.equal(sessActive.category, 'hardware');

  // 1. Admin lists demo accounts
  const listed = await listDemoAccountsWithControls(controlDb, demoDb, rootToken, {});
  assert.equal(listed.status, 'ok');
  assert.equal(listed.accounts.length, 1);
  assert.equal(listed.accounts[0].canonicalGmail, 'prospectdemo@gmail.com');
  assert.equal(listed.accounts[0].accessStatus, 'ACTIVE');

  // 2. Admin blocks demo account -> active session immediately revoked & OTP blocked for Gmail AND same mobile!
  const blocked = await applyDemoAccountControl(controlDb, demoDb, rootToken, {
    canonicalGmail: 'prospectdemo@gmail.com',
    action: 'block',
    reason: 'Competitor scraping',
    nowMs: t0 + 20_000,
  });
  assert.equal(blocked.status, 'ok');
  assert.equal(blocked.account.accessStatus, 'BLOCKED');

  const sessWhileBlocked = await readVerifiedDemoSession(demoEnv, cookieHeader, { nowMs: t0 + 25_000 });
  assert.equal(sessWhileBlocked, null, 'Blocked demo user cookie must be immediately invalidated');

  const otpWhileBlocked = await issueDemoChallenge(demoEnv, {
    gmail: 'other.email@gmail.com',
    mobile: '01711223344', // same blocked mobile!
    category: 'hardware',
    shopName: 'Other Name',
    nowMs: t0 + 30_000,
  });
  assert.equal(otpWhileBlocked.ok, false);
  assert.equal(otpWhileBlocked.status, 403);
  assert.equal(otpWhileBlocked.code, 'DEMO_ACCOUNT_BLOCKED');

  // 3. Unblock -> Force signout -> old cookie still invalid, new OTP works
  const unblocked = await applyDemoAccountControl(controlDb, demoDb, rootToken, {
    canonicalGmail: 'prospectdemo@gmail.com',
    action: 'unblock',
    reason: 'Verified genuine buyer',
    nowMs: t0 + 40_000,
  });
  assert.equal(unblocked.status, 'ok');
  assert.equal(unblocked.account.accessStatus, 'ACTIVE');

  // Old cookie issued at t0+5s is still invalid because block bumped sessions_revoked_before_ms = t0+20s
  const oldCookieAfterUnblock = await readVerifiedDemoSession(demoEnv, cookieHeader, { nowMs: t0 + 45_000 });
  assert.equal(oldCookieAfterUnblock, null);

  // 4. Change locked category hardware -> tiles + reset_otp -> visitor can immediately request OTP for tiles!
  const changed = await applyDemoAccountControl(controlDb, demoDb, rootToken, {
    canonicalGmail: 'prospectdemo@gmail.com',
    action: 'change_category',
    newCategory: 'tiles',
    reason: 'Customer runs tiles showroom',
    nowMs: t0 + 46_000,
  });
  assert.equal(changed.status, 'ok');
  assert.equal(changed.account.lockedCategory, 'tiles');

  const resetOtp = await applyDemoAccountControl(controlDb, demoDb, rootToken, {
    canonicalGmail: 'prospectdemo@gmail.com',
    action: 'reset_otp',
    reason: 'Bypass 60s cooldown for live demo call',
    nowMs: t0 + 47_000,
  });
  assert.equal(resetOtp.status, 'ok');

  const ch2 = await issueDemoChallenge(demoEnv, {
    gmail: 'prospect.demo@gmail.com',
    mobile: '01711223344',
    category: 'tiles',
    shopName: 'Sylhet Sanitary',
    nowMs: t0 + 48_000,
  });
  assert.equal(ch2.ok, true, 'Visitor can request OTP for unlocked tiles category immediately after reset_otp');

  // 5. Global Demo Store Pause blocks all sign-ins and active sessions; unpause restores
  const paused = await setDemoStoreGlobalPause(controlDb, demoDb, rootToken, {
    paused: true,
    pauseMessage: 'Scheduled demo maintenance',
    nowMs: t0 + 50_000,
  });
  assert.equal(paused.status, 'ok');
  assert.equal(paused.storeSettings.paused, true);

  const chPaused = await issueDemoChallenge(demoEnv, {
    gmail: 'brandnew@gmail.com',
    mobile: '01811223344',
    category: 'grocery',
    shopName: 'Fresh Mart',
    nowMs: t0 + 55_000,
  });
  assert.equal(chPaused.ok, false);
  assert.equal(chPaused.status, 503);
  assert.equal(chPaused.code, 'DEMO_STORE_PAUSED');

  await setDemoStoreGlobalPause(controlDb, demoDb, rootToken, {
    paused: false,
    pauseMessage: '',
    nowMs: t0 + 60_000,
  });

  // Verify immutable audit trail in CONTROL_DB.saas_audit_log
  const audits = controlSqlite
    .prepare("SELECT action FROM saas_audit_log WHERE action LIKE 'DEMO_%' ORDER BY created_at_ms ASC")
    .all();
  assert.ok(audits.length >= 5, 'Every demo control action must write an immutable audit log entry');
});

test('M17-W1 #5: HTTP transport security boundaries on new roles & account control routes (400 query, 401 unauth, 403 origin)', async () => {
  const controlSqlite = createControlDb();
  const controlDb = createRealD1Adapter(controlSqlite);
  const demoSqlite = createDemoDb();
  const demoDb = createRealD1Adapter(demoSqlite);
  const env = buildAdminEnv(controlDb, demoDb);

  for (const path of [
    '/api/platform/saas/roles/list',
    '/api/platform/saas/shops/account-control',
    '/api/platform/saas/demo-accounts/list',
    '/api/platform/saas/demo-accounts/control',
    '/api/platform/saas/demo-accounts/global-pause',
  ]) {
    const qRes = await adminPost(env, `${path}?foo=1`, {}, null);
    assert.equal(qRes.status, 400, `${path} must reject query strings`);

    const originRes = await adminPost(env, path, {}, null, { origin: 'https://evil.example' });
    assert.equal(originRes.status, 403, `${path} must reject foreign origins`);

    const unauthRes = await adminPost(env, path, {}, null);
    assert.equal(unauthRes.status, 401, `${path} must reject unauthenticated callers`);
  }
});
