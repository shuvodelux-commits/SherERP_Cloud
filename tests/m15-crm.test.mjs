/**
 * M15-W1: Demo + Trial Auto-Collect, Canonical Gmail / BD Mobile Auto-Merge,
 * Auto-Convert on Payment Approval, Manual Lead CRUD, Append-Only Activity Log,
 * Bilingual Templates, and Per-Admin In-App Notification Isolation (Issue #1195).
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
  syncCrmLeadsFromSources,
  listCrmLeads,
  getCrmLeadDetail,
  createCrmLead,
  updateCrmLead,
  createCrmActivity,
  getCrmOutreachTemplates,
  updateCrmOutreachTemplates,
  listAdminNotifications,
  markAdminNotificationsRead,
} from '../src/db/m15-crm.ts';
import {
  createSaasInvoice,
  submitSaasPaymentProof,
  verifySaasPayment,
  getSaasInbox,
} from '../src/db/m14-saas-commerce.ts';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const ROOT_SUBJECT = 'super-admin-crm-m15';
const GOOGLE_ISSUER = 'https://accounts.google.com';

function applySqlFile(sqlite, relPath) {
  const sql = readFileSync(join(ROOT, relPath), 'utf8');
  for (const stmt of splitSqlStatements(sql)) {
    sqlite.exec(stmt);
  }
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
  sqlite.exec(`
    CREATE TABLE demo_access_leads (
      canonical_gmail TEXT PRIMARY KEY CHECK(length(canonical_gmail) BETWEEN 11 AND 128),
      gmail TEXT NOT NULL CHECK(length(gmail) BETWEEN 11 AND 128),
      mobile_key TEXT NOT NULL UNIQUE CHECK(length(mobile_key) = 11),
      locked_category TEXT NOT NULL CHECK(locked_category IN ('hardware','pharmacy','fabric','tiles','electronics','grocery')),
      shop_name TEXT NOT NULL CHECK(length(shop_name) BETWEEN 2 AND 120),
      owner_name TEXT NOT NULL DEFAULT '' CHECK(length(owner_name) <= 80),
      verified_at_ms INTEGER NOT NULL CHECK(verified_at_ms > 0),
      last_visit_ms INTEGER NOT NULL CHECK(last_visit_ms > 0),
      visit_count INTEGER NOT NULL DEFAULT 1 CHECK(visit_count >= 1)
    ) STRICT
  `);
  return sqlite;
}

async function seedRootAdmin(controlSqlite) {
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
      VALUES (?, ?, 1, 1, 10, ?, ?)
    `)
    .run(tokenHash, bindingHash, now - 200, now + 3_600_000);

  return { rootToken, tokenHash };
}

test('M15-W1 CRM #1: Sync reads DEMO_DB + CONTROL_DB signups, auto-merges by canonical Gmail/BD mobile, auto-converts on payment approval, and isolates per-admin notifications', async () => {
  const controlSqlite = createControlDb();
  const controlDb = createRealD1Adapter(controlSqlite);
  const demoSqlite = createDemoDb();
  const demoDb = createRealD1Adapter(demoSqlite);
  const { rootToken } = await seedRootAdmin(controlSqlite);
  const now = Date.now();

  // Seed 2 Demo leads in DEMO_DB:
  // Lead 1: dot-variant Gmail that will later match a Trial signup
  demoSqlite
    .prepare(`
      INSERT INTO demo_access_leads(
        canonical_gmail, gmail, mobile_key, locked_category, shop_name, owner_name,
        verified_at_ms, last_visit_ms, visit_count
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `)
    .run('karimtraders@gmail.com', 'karim.traders@gmail.com', '01712345678', 'hardware', 'Karim Traders', 'Karim Mia', now - 100_000, now - 50_000, 3);
  // Lead 2: Demo-only lead
  demoSqlite
    .prepare(`
      INSERT INTO demo_access_leads(
        canonical_gmail, gmail, mobile_key, locked_category, shop_name, owner_name,
        verified_at_ms, last_visit_ms, visit_count
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `)
    .run('bismillahpharma@gmail.com', 'bismillahpharma@gmail.com', '01812345679', 'pharmacy', 'Bismillah Pharma', 'Rafiq', now - 80_000, now - 40_000, 1);

  // Seed Trial signup matching Lead 1 via canonical Gmail (without dot) + approved shop
  const shopId = crypto.randomUUID();
  const ownerAccountId = crypto.randomUUID();
  const signupId = crypto.randomUUID();
  controlSqlite
    .prepare('INSERT INTO platform_shop_reservations VALUES (?,?,?,?,?)')
    .run(shopId, crypto.randomUUID(), 'Karim Traders', ROOT_SUBJECT, now - 20_000);
  controlSqlite
    .prepare(`
      INSERT INTO platform_signup_requests(
        signup_id, gmail, mobile_key, business_name, business_category, status, shop_id,
        rejection_reason, reviewed_by_subject, created_at_ms, reviewed_at_ms
      ) VALUES (?, 'karimtraders@gmail.com', '01712345678', 'Karim Traders', 'Hardware / Sanitary', 'APPROVED', ?, '', ?, ?, ?)
    `)
    .run(signupId, shopId, ROOT_SUBJECT, now - 25_000, now - 20_000);
  controlSqlite
    .prepare('INSERT INTO platform_signup_funnel_metadata VALUES (?,?,?,?)')
    .run(signupId, 14, 'demo_cta', now - 25_000);
  controlSqlite
    .prepare('INSERT INTO saas_owner_accounts VALUES (?,?,NULL,?,?,?)')
    .run(ownerAccountId, 'karimtraders@gmail.com', 'Karim Traders', now - 20_000, now - 20_000);
  controlSqlite
    .prepare(`
      INSERT INTO saas_subscriptions VALUES (?, 'PRO', 'TRIAL', ?, ?, NULL, '', ?)
    `)
    .run(ownerAccountId, now - 20_000, now + 14 * 86_400_000, now - 20_000);
  controlSqlite
    .prepare("INSERT INTO saas_shop_billing_state VALUES (?, ?, 'ACTIVE', 0, '', ?)")
    .run(shopId, ownerAccountId, now - 20_000);

  // Run sync
  const syncRes = await syncCrmLeadsFromSources(controlDb, demoDb, { nowMs: now });
  assert.equal(syncRes.status, 'ok');
  assert.equal(syncRes.demoDbConnected, true);
  assert.equal(syncRes.syncedDemoCount, 2);
  assert.equal(syncRes.syncedTrialCount, 1);
  assert.equal(syncRes.createdLeads, 2);
  assert.equal(syncRes.mergedLeads, 1);

  // List leads -> 2 total (Karim merged DEMO+TRIAL -> TRIAL_ACTIVE; Bismillah -> DEMO_ACTIVE)
  const listRes = await listCrmLeads(controlDb, rootToken, { demoDb, skipAutoSync: true, nowMs: now });
  assert.equal(listRes.status, 'ok');
  assert.equal(listRes.counts.total, 2);
  assert.equal(listRes.counts.trialActive, 1);
  assert.equal(listRes.counts.demoActive, 1);

  const karim = listRes.leads.find((l) => l.mobileKey === '01712345678');
  assert.ok(karim);
  assert.deepEqual([...karim.sourcesSeen].sort(), ['DEMO', 'TRIAL']);
  assert.equal(karim.stage, 'TRIAL_ACTIVE');
  assert.equal(karim.shopId, shopId);
  assert.equal(karim.trialDays, 14);
  assert.equal(karim.demoVisitCount, 3);

  // Create invoice + payment + approve payment -> auto-converts Karim's CRM lead to CONVERTED_PAID
  const invRes = await createSaasInvoice(controlDb, rootToken, {
    ownerAccountId,
    shopId,
    kind: 'PLAN_RENEWAL',
    planCode: 'PRO',
    months: 1,
    amountMinor: 39900,
    nowMs: now + 1000,
  });
  assert.equal(invRes.status, 'ok');

  const payRes = await submitSaasPaymentProof(controlDb, {
    ownerAccountId,
    shopId,
    invoiceId: invRes.invoice.id,
    method: 'BKASH',
    senderNumber: '01712345678',
    trxId: 'M15PAY001',
    amountMinor: 39900,
    nowMs: now + 2000,
  });
  assert.ok(payRes.status === 'ok' || payRes.status === 'created', `Expected ok/created, got ${payRes.status}`);

  const verifyRes = await verifySaasPayment(controlDb, rootToken, {
    paymentId: payRes.payment.id,
    decision: 'APPROVE',
    nowMs: now + 3000,
  });
  assert.equal(verifyRes.status, 'approved');

  const detailAfterPay = await getCrmLeadDetail(controlDb, rootToken, { leadId: karim.leadId });
  assert.equal(detailAfterPay.status, 'ok');
  assert.equal(detailAfterPay.lead.stage, 'CONVERTED_PAID');

  // Notifications: per-admin read isolation (Admin A marks read -> Admin B still sees unread)
  const notifA1 = await listAdminNotifications(controlDb, {
    adminSubject: 'admin-a',
    demoDb,
    nowMs: now + 4000,
  });
  assert.equal(notifA1.status, 'ok');
  assert.ok(notifA1.unreadCount >= 2, 'Expected demo + trial notifications');

  const markA = await markAdminNotificationsRead(controlDb, {
    adminSubject: 'admin-a',
    markAll: true,
    nowMs: now + 4500,
  });
  assert.equal(markA.status, 'ok');
  assert.equal(markA.unreadCount, 0);

  const notifB = await listAdminNotifications(controlDb, {
    adminSubject: 'admin-b',
    demoDb,
    nowMs: now + 5000,
  });
  assert.equal(notifB.unreadCount, notifA1.unreadCount, 'Admin B unread count must remain isolated from Admin A');

  // Inbox additive fields
  const inbox = await getSaasInbox(controlDb, rootToken, {
    nowMs: now + 5000,
    demoDb,
    adminSubject: 'admin-b',
  });
  assert.equal(inbox.status, 'ok');
  assert.ok(typeof inbox.counts.newDemoLeads === 'number');
  assert.ok(typeof inbox.counts.dueFollowups === 'number');
  assert.ok(inbox.counts.unreadNotifications >= 2);
  assert.ok(Array.isArray(inbox.recentDemoLeads));
  assert.ok(Array.isArray(inbox.dueFollowupLeads));
});

test('M15-W1 CRM #2: Manual lead create + duplicate 409, contact edit, append-only activity log immutability, and outreach templates CRUD', async () => {
  const controlSqlite = createControlDb();
  const controlDb = createRealD1Adapter(controlSqlite);
  const { rootToken } = await seedRootAdmin(controlSqlite);
  const now = Date.now();

  const created = await createCrmLead(controlDb, rootToken, {
    shopName: 'Bogura Tiles House',
    ownerName: 'Jamal Uddin',
    mobile: '+880 1755-123456',
    gmail: 'jamal.tiles@gmail.com',
    district: 'Bogura',
    targetPlan: 'PRO',
    notesSummary: 'Interested in Sqft billing',
    actorSubject: ROOT_SUBJECT,
    nowMs: now,
  });
  assert.equal(created.status, 'ok');
  assert.equal(created.lead.mobileKey, '01755123456');
  assert.equal(created.lead.source, 'MANUAL');

  // Duplicate mobile or canonical Gmail -> 409 CRM_LEAD_DUPLICATE
  const dup = await createCrmLead(controlDb, rootToken, {
    shopName: 'Duplicate Shop',
    mobile: '01755123456',
    actorSubject: ROOT_SUBJECT,
    nowMs: now + 1000,
  });
  assert.equal(dup.status, 'conflict');
  assert.equal(dup.code, 'CRM_LEAD_DUPLICATE');
  assert.equal(dup.existingLeadId, created.lead.leadId);

  // Update contact fields + follow-up timestamp
  const updated = await updateCrmLead(controlDb, rootToken, {
    leadId: created.lead.leadId,
    whatsappNumber: '01755123456',
    stage: 'FOLLOW_UP',
    nextFollowupAtMs: now - 10_000, // overdue
    actorSubject: ROOT_SUBJECT,
    nowMs: now + 2000,
  });
  assert.equal(updated.status, 'ok');
  assert.equal(updated.lead.stage, 'FOLLOW_UP');

  // Create CALL activity & verify append-only immutability triggers
  const actRes = await createCrmActivity(controlDb, rootToken, {
    leadId: created.lead.leadId,
    channel: 'CALL',
    outcome: 'INTERESTED',
    note: 'Asked for live demo tomorrow morning',
    nextFollowupAtMs: now + 86_400_000,
    newStage: 'NEGOTIATING',
    actorId: ROOT_SUBJECT,
    actorName: 'Root Super Admin',
    nowMs: now + 3000,
  });
  assert.equal(actRes.status, 'ok');
  assert.equal(actRes.activity.channel, 'CALL');
  assert.equal(actRes.lead.stage, 'NEGOTIATING');
  assert.equal(actRes.lead.lastContactChannel, 'CALL');

  assert.throws(
    () => controlSqlite.prepare("UPDATE saas_crm_activities SET note = 'tampered' WHERE activity_id = ?").run(actRes.activity.activityId),
    /crm activities are immutable/,
  );
  assert.throws(
    () => controlSqlite.prepare('DELETE FROM saas_crm_activities WHERE activity_id = ?').run(actRes.activity.activityId),
    /crm activities are immutable/,
  );

  // Templates read & update
  const tplBefore = await getCrmOutreachTemplates(controlDb, rootToken);
  assert.equal(tplBefore.status, 'ok');
  assert.ok(tplBefore.templates.length >= 3);

  const customTemplates = [
    ...tplBefore.templates,
    {
      id: 'tpl-custom-1',
      key: 'custom_promo',
      title: 'Eid Offer',
      titleBn: 'ঈদ অফার',
      channel: 'WHATSAPP',
      bodyBn: 'হ্যালো {{ownerName}}, {{shopName}}-এর জন্য বিশেষ ছাড়।',
      bodyEn: 'Hello {{ownerName}}, special offer for {{shopName}}.',
    },
  ];
  const tplAfter = await updateCrmOutreachTemplates(controlDb, rootToken, {
    templates: customTemplates,
    nowMs: now + 4000,
  });
  assert.equal(tplAfter.status, 'ok');
  assert.equal(tplAfter.templates.length, customTemplates.length);
});
