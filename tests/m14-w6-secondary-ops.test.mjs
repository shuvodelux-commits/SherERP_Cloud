// M14-W6 RED/GREEN Acceptance & Security Suite (Issue #1181)
// Secondary Ops Modules on Real Control D1:
// 1. Support Tickets (+ immutable messages, internal notes hidden from Owners)
// 2. Announcements (scheduled/audience-targeted published banners)
// 3. Services (concierge onboarding / setup requests)
// 4. Data Requests (export / backup / retention tracking, zero auto-delete)
// 5. Knowledge Base (bilingual EN/BN help articles)
// 6. SMS Sender ID Approvals (3-11 char alphanumeric mask approval queue)
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import controlCenterWorker from '../src/m03-platform-control-center-worker.js';
import ownerRedemptionWorker from '../src/m03-owner-redemption-worker.js';
import { createRealD1Adapter } from './fixtures/m03-owner-real-sqlite-harness.mjs';
import { hashOpaqueSessionToken } from '../src/auth/session-token.ts';
import { CONTROL_D1_MIGRATIONS } from '../scripts/portable-account-config.mjs';
import { splitSqlStatements, bootstrapPoolShopDatabase } from '../src/provisioning/shop-pool-bootstrap.ts';
import { PLATFORM_SESSION_COOKIE } from '../src/modules/m03-platform-signup-admin-routes.ts';
import { loadShopBootstrapSql } from '../scripts/build-admin-control-deploy.mjs';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const MIGRATION_0020_PATH = 'staging-migrations/platform-onboarding/0020_control_saas_ops.sql';
const ADMIN_ORIGIN = 'https://admin.example.test';
const OWNER_ORIGIN = 'https://owner.example.test';
const GOOGLE_ISSUER = ['https://', 'accounts', '.google.', 'com'].join('');
const CLIENT_DOMAIN = ['apps', 'googleusercontent', 'com'].join('.');

const PRE_0020_CONTROL_FILES = CONTROL_D1_MIGRATIONS
  .map(m => m.path)
  .filter(p => p !== MIGRATION_0020_PATH && !p.includes('0002_support_write_authority'));

async function openW6Fixture({ apply0020 = true } = {}) {
  const controlSqlite = new DatabaseSync(':memory:');
  controlSqlite.exec('PRAGMA foreign_keys = ON;');
  for (const rel of PRE_0020_CONTROL_FILES) {
    controlSqlite.exec(readFileSync(join(ROOT, rel), 'utf8'));
  }
  if (apply0020) {
    const sql0020 = readFileSync(join(ROOT, MIGRATION_0020_PATH), 'utf8');
    const stmts = splitSqlStatements(sql0020);
    for (const s of stmts) controlSqlite.exec(s);
  }
  const controlDb = createRealD1Adapter(controlSqlite);

  const now = Date.now();
  const adminToken = 'a'.repeat(64);
  const setupHash = '1'.repeat(64);
  const bindingHash = '2'.repeat(64);
  controlSqlite.prepare('INSERT INTO platform_setup_tickets VALUES (?,?,?,?,?,?,NULL)')
    .run(setupHash, 'n'.repeat(43), GOOGLE_ISSUER, 'super-admin-w6', now - 10_000, now + 60_000);
  controlSqlite.prepare('INSERT INTO platform_first_superadmin VALUES (1,?,?,?,?)')
    .run(GOOGLE_ISSUER, 'super-admin-w6', setupHash, now - 5_000);
  controlSqlite.prepare('INSERT INTO platform_admin_auth VALUES (1,1,1)').run();
  controlSqlite.prepare('INSERT INTO platform_login_challenges VALUES (?,?,?)')
    .run(bindingHash, 'c'.repeat(43), now + 60_000);
  controlSqlite.prepare('INSERT INTO platform_login_attempts VALUES (?,?)').run(bindingHash, now - 500);
  controlSqlite.prepare(`
    INSERT INTO platform_admin_sessions(token_hash, binding_hash, singleton, factor_version, otp_step, issued_at_ms, expires_at_ms)
    VALUES (?, ?, 1, 1, 1, ?, ?)
  `).run(await hashOpaqueSessionToken(adminToken), bindingHash, now - 200, now + 3_600_000);

  const sqlBundle = await loadShopBootstrapSql();
  async function createShopOwner({ name, email, sub, tokenChar, planCode = 'PRO', subStatus = 'ACTIVE' }) {
    const shopId = crypto.randomUUID();
    const databaseId = crypto.randomUUID();
    const databaseMarker = crypto.randomUUID();
    const ownerAccountId = crypto.randomUUID();
    const inviteHash = tokenChar.repeat(64);
    const ownerToken = String.fromCharCode(tokenChar.charCodeAt(0) + 1).repeat(64);

    const shopSqlite = new DatabaseSync(':memory:');
    shopSqlite.exec('PRAGMA foreign_keys = ON;');
    const shopDb = createRealD1Adapter(shopSqlite);
    await bootstrapPoolShopDatabase({
      shopDb,
      shopId,
      databaseId,
      databaseMarker,
      identitySql: sqlBundle.identitySql,
      schemaSql: sqlBundle.schemaSql,
      upgradeSql: sqlBundle.upgradeSql || [],
      businessName: name,
      businessCategory: 'Hardware & Sanitary',
    });

    controlSqlite.prepare('INSERT INTO platform_shop_reservations VALUES (?,?,?,?,?)')
      .run(shopId, crypto.randomUUID(), name, 'super-admin-w6', now - 50_000);
    controlSqlite.prepare('INSERT INTO platform_shop_bindings(shop_id, database_id, database_marker, verified_by_subject, verified_at_ms) VALUES (?,?,?,?,?)')
      .run(shopId, databaseId, databaseMarker, 'super-admin-w6', now - 49_000);
    controlSqlite.prepare('INSERT INTO platform_owner_invitations VALUES (?,?,?,?,?,?,?)')
      .run(inviteHash, shopId, GOOGLE_ISSUER, sub, 'super-admin-w6', now - 48_000, now + 60_000);
    controlSqlite.prepare('INSERT INTO platform_first_shop_owners VALUES (?,?,?,?,?)')
      .run(shopId, inviteHash, GOOGLE_ISSUER, sub, now - 47_000);
    controlSqlite.prepare('INSERT INTO platform_shop_owner_sessions(shop_id, token_hash, issued_at_ms) VALUES (?, ?, ?)')
      .run(shopId, await hashOpaqueSessionToken(ownerToken), now - 1000);

    controlSqlite.prepare(`
      INSERT INTO saas_owner_accounts(owner_account_id, primary_email, google_subject, display_name, created_at_ms, updated_at_ms)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(ownerAccountId, email, sub, name, now - 46_000, now - 46_000);
    controlSqlite.prepare(`
      INSERT INTO saas_subscriptions(owner_account_id, plan_code, status, starts_at_ms, ends_at_ms, grace_ends_at_ms, expiry_note, updated_at_ms)
      VALUES (?, ?, ?, ?, ?, NULL, '', ?)
    `).run(ownerAccountId, planCode, subStatus, now - 46_000, subStatus === 'TRIAL' ? now + 10 * 86_400_000 : null, now - 46_000);
    controlSqlite.prepare(`
      INSERT INTO saas_shop_billing_state(shop_id, owner_account_id, billing_state, legacy_full_access, frozen_reason, updated_at_ms)
      VALUES (?, ?, 'ACTIVE', 0, '', ?)
    `).run(shopId, ownerAccountId, now - 46_000);

    const ownerEnv = {
      CONTROL_DB: controlDb,
      PLATFORM_PILOT_DB: shopDb,
      PLATFORM_PILOT_SHOP_ID: shopId,
      PLATFORM_PILOT_D1_ID: databaseId,
      PLATFORM_PILOT_MARKER: databaseMarker,
      OWNER_AUTH_ORIGIN: OWNER_ORIGIN,
      PLATFORM_AUTH_ORIGIN: ADMIN_ORIGIN,
      PLATFORM_OWNER_CLIENT_ID: `123456-owner.${CLIENT_DOMAIN}`,
      OWNER_INGRESS: { limit: async () => ({ success: true }) },
      OWNER_LOGIN_ENABLED: 'true',
      OWNER_PORTAL_ENABLED: 'true',
      OWNER_DASHBOARD_BOOTSTRAP_ENABLED: 'true',
    };

    return { shopId, ownerAccountId, ownerToken, shopSqlite, shopDb, ownerEnv, email, name };
  }

  const shop1 = await createShopOwner({
    name: 'Shermohammad Sanitary',
    email: 'owner1.w6@gmail.com',
    sub: 'sub-w6-owner-1',
    tokenChar: 'b',
    planCode: 'PRO',
    subStatus: 'TRIAL',
  });
  const shop2 = await createShopOwner({
    name: 'Kathmahal Woodcraft',
    email: 'owner2.w6@gmail.com',
    sub: 'sub-w6-owner-2',
    tokenChar: 'd',
    planCode: 'PLUS',
    subStatus: 'ACTIVE',
  });

  const adminEnv = {
    CONTROL_DB: controlDb,
    PLATFORM_AUTH_ORIGIN: ADMIN_ORIGIN,
    PLATFORM_AUTH_SCOPE: 'private-platform-auth',
    PLATFORM_CLIENT_ID: `123456-admin.${CLIENT_DOMAIN}`,
    PLATFORM_INGRESS: { limit: async () => ({ success: true }) },
    PLATFORM_SAAS_CONTROL_ENABLED: 'true',
  };

  async function callAdmin(path, { method = 'POST', body = undefined, origin = ADMIN_ORIGIN, cookie = true, env = adminEnv } = {}) {
    const headers = {};
    if (cookie) headers.Cookie = `${PLATFORM_SESSION_COOKIE}=${adminToken}`;
    if (origin !== null) headers.Origin = origin;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    return controlCenterWorker.fetch(
      new Request(`${ADMIN_ORIGIN}${path}`, {
        method,
        headers,
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      }),
      env,
      {},
    );
  }

  async function callOwner(shop, path, { method = 'POST', body = undefined, origin = OWNER_ORIGIN, cookie = true, env = shop.ownerEnv } = {}) {
    const headers = {};
    if (cookie) headers.Cookie = `__Host-shererp-owner-session=${shop.ownerToken}`;
    if (origin !== null) headers.Origin = origin;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    return ownerRedemptionWorker.fetch(
      new Request(`${OWNER_ORIGIN}${path}`, {
        method,
        headers,
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      }),
      env,
      {},
    );
  }

  return {
    controlSqlite,
    controlDb,
    shop1,
    shop2,
    adminEnv,
    callAdmin,
    callOwner,
    close: () => {
      controlSqlite.close();
      shop1.shopSqlite.close();
      shop2.shopSqlite.close();
    },
  };
}

test('M14-W6 RED/GREEN #1: 0020_control_saas_ops.sql registered in CONTROL_D1_MIGRATIONS, STRICT tables, idempotent re-apply & immutable ticket messages', () => {
  assert.equal(existsSync(join(ROOT, MIGRATION_0020_PATH)), true, 'Missing 0020_control_saas_ops.sql');
  const entry = CONTROL_D1_MIGRATIONS.find(m => m.path === MIGRATION_0020_PATH);
  assert.ok(entry, '0020_control_saas_ops.sql must be registered in CONTROL_D1_MIGRATIONS');
  assert.equal(entry.table, 'saas_sms_sender_requests', 'Sentinel table must be final table saas_sms_sender_requests');

  const sql = readFileSync(join(ROOT, MIGRATION_0020_PATH), 'utf8');
  const stmts = splitSqlStatements(sql);
  assert.ok(stmts.length >= 10);

  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec('PRAGMA foreign_keys = ON;');
  for (const rel of PRE_0020_CONTROL_FILES) {
    sqlite.exec(readFileSync(join(ROOT, rel), 'utf8'));
  }
  for (let pass = 0; pass < 2; pass++) {
    for (const s of stmts) sqlite.exec(s);
  }

  for (const tbl of [
    'saas_support_tickets',
    'saas_support_ticket_messages',
    'saas_announcements',
    'saas_service_requests',
    'saas_data_requests',
    'saas_kb_articles',
    'saas_sms_sender_requests',
  ]) {
    const row = sqlite.prepare("SELECT name, sql FROM sqlite_master WHERE type = 'table' AND name = ?").get(tbl);
    assert.ok(row, `Missing table ${tbl}`);
    assert.match(row.sql, /\bSTRICT\b/i, `${tbl} must be STRICT`);
  }
  sqlite.close();
});

test('M14-W6 RED/GREEN #2: Support Tickets — Owner create/reply, Admin reply + internal note (hidden from Owner), status transitions & cross-owner isolation', async t => {
  const fx = await openW6Fixture();
  t.after(() => fx.close());

  const createRes = await fx.callOwner(fx.shop1, '/api/owner/portal/ops/tickets/create', {
    body: {
      subject: 'Need help with thermal printer margins',
      category: 'BILLING_OR_SETUP',
      priority: 'HIGH',
      message: 'My 80mm receipt printer cuts off the right edge.',
    },
  });
  assert.equal(createRes.status, 201);
  const { data: created } = await createRes.json();
  const ticketId = created.ticket.ticketId;
  assert.equal(created.ticket.status, 'OPEN');

  const adminList = await fx.callAdmin('/api/platform/saas/ops/tickets/list', { body: {} });
  assert.equal(adminList.status, 200);
  const adminListBody = await adminList.json();
  assert.equal(adminListBody.tickets.length, 1);
  assert.equal(adminListBody.tickets[0].ticketId, ticketId);

  const internalNote = await fx.callAdmin('/api/platform/saas/ops/tickets/reply', {
    body: { ticketId, body: 'Internal triage: check 80mm CSS margin override', isInternal: true },
  });
  assert.equal(internalNote.status, 201);

  const publicReply = await fx.callAdmin('/api/platform/saas/ops/tickets/reply', {
    body: { ticketId, body: 'We can adjust your 80mm receipt layout right away.', isInternal: false, status: 'IN_PROGRESS' },
  });
  assert.equal(publicReply.status, 201);

  const ownerDetail = await fx.callOwner(fx.shop1, '/api/owner/portal/ops/tickets/detail', {
    body: { ticketId },
  });
  assert.equal(ownerDetail.status, 200);
  const ownerDetailBody = await ownerDetail.json();
  assert.equal(ownerDetailBody.data.ticket.status, 'IN_PROGRESS');
  assert.equal(ownerDetailBody.data.messages.length, 2);
  assert.equal(JSON.stringify(ownerDetailBody.data.messages).includes('Internal triage'), false);

  const crossDetail = await fx.callOwner(fx.shop2, '/api/owner/portal/ops/tickets/detail', {
    body: { ticketId },
  });
  assert.ok(crossDetail.status === 403 || crossDetail.status === 404);
  const crossReply = await fx.callOwner(fx.shop2, '/api/owner/portal/ops/tickets/reply', {
    body: { ticketId, body: 'Cross-tenant probe' },
  });
  assert.ok(crossReply.status === 403 || crossReply.status === 404);

  assert.throws(() => {
    fx.controlSqlite.prepare('DELETE FROM saas_support_ticket_messages').run();
  }, /immutable/i);
  assert.throws(() => {
    fx.controlSqlite.prepare("UPDATE saas_support_ticket_messages SET body = 'tampered'").run();
  }, /immutable/i);
});

test('M14-W6 RED/GREEN #3: Announcements & Knowledge Base — Admin CRUD/publish, Owner sees only PUBLISHED & audience-matched entries', async t => {
  const fx = await openW6Fixture();
  t.after(() => fx.close());

  const annDraft = await fx.callAdmin('/api/platform/saas/ops/announcements/upsert', {
    body: { title: 'Draft Notice', body: 'Hidden draft body', audience: 'ALL', severity: 'INFO', status: 'DRAFT' },
  });
  assert.equal(annDraft.status, 200);

  const annTrial = await fx.callAdmin('/api/platform/saas/ops/announcements/upsert', {
    body: { title: 'Trial Welcome Offer', body: 'Upgrade within 14 days for 20% off.', audience: 'TRIAL', severity: 'INFO', status: 'PUBLISHED' },
  });
  assert.equal(annTrial.status, 200);

  const annAll = await fx.callAdmin('/api/platform/saas/ops/announcements/upsert', {
    body: { title: 'Scheduled Maintenance', body: '5 min maintenance window on Friday 3 AM BST.', audience: 'ALL', severity: 'WARNING', status: 'PUBLISHED' },
  });
  assert.equal(annAll.status, 200);

  const s1Ann = await fx.callOwner(fx.shop1, '/api/owner/portal/ops/announcements/list', { body: {} });
  assert.equal(s1Ann.status, 200);
  const s1AnnBody = await s1Ann.json();
  assert.equal(s1AnnBody.data.announcements.length, 2);
  assert.equal(JSON.stringify(s1AnnBody).includes('Draft Notice'), false);

  const s2Ann = await fx.callOwner(fx.shop2, '/api/owner/portal/ops/announcements/list', { body: {} });
  assert.equal(s2Ann.status, 200);
  const s2AnnBody = await s2Ann.json();
  assert.equal(s2AnnBody.data.announcements.length, 1);
  assert.equal(s2AnnBody.data.announcements[0].title, 'Scheduled Maintenance');

  const kbDraft = await fx.callAdmin('/api/platform/saas/ops/kb/upsert', {
    body: {
      slug: 'internal-draft-guide',
      title: 'Internal Draft Guide',
      titleBn: 'খসড়া গাইড',
      category: 'BILLING',
      body: 'Not published yet.',
      status: 'DRAFT',
    },
  });
  assert.equal(kbDraft.status, 200);

  const kbPub = await fx.callAdmin('/api/platform/saas/ops/kb/upsert', {
    body: {
      slug: 'bkash-renewal-guide',
      title: 'How to Renew via bKash',
      titleBn: 'বিকাশে রিনিউ করার নিয়ম',
      category: 'BILLING',
      body: 'Send exact invoice amount and paste your TrxID in /app/subscription.',
      bodyBn: 'সঠিক টাকা পাঠিয়ে TrxID জমা দিন।',
      status: 'PUBLISHED',
    },
  });
  assert.equal(kbPub.status, 200);

  const ownerKb = await fx.callOwner(fx.shop1, '/api/owner/portal/ops/kb/list', { body: {} });
  assert.equal(ownerKb.status, 200);
  const ownerKbBody = await ownerKb.json();
  assert.equal(ownerKbBody.data.articles.length, 1);
  assert.equal(ownerKbBody.data.articles[0].slug, 'bkash-renewal-guide');
});

test('M14-W6 RED/GREEN #4: Services, Data Requests & SMS Sender ID Approvals — full Owner->Admin lifecycle, duplicate mask 409 & audit trail', async t => {
  const fx = await openW6Fixture();
  t.after(() => fx.close());

  const svcCreate = await fx.callOwner(fx.shop1, '/api/owner/portal/ops/services/create', {
    body: {
      serviceType: 'DATA_MIGRATION',
      title: 'Import 500 sanitary products from Excel',
      details: 'Need help mapping boxes and sqft units.',
    },
  });
  assert.equal(svcCreate.status, 201);
  const svcId = (await svcCreate.json()).data.service.serviceId;

  const svcUpdate = await fx.callAdmin('/api/platform/saas/ops/services/update', {
    body: { serviceId: svcId, status: 'COMPLETED', resolutionNote: 'Imported 500 SKUs and verified stock.' },
  });
  assert.equal(svcUpdate.status, 200);
  assert.equal((await svcUpdate.json()).service.status, 'COMPLETED');

  const drCreate = await fx.callOwner(fx.shop1, '/api/owner/portal/ops/data-requests/create', {
    body: {
      requestType: 'FULL_EXPORT',
      reason: 'Annual tax filing archive copy',
    },
  });
  assert.equal(drCreate.status, 201);
  const drId = (await drCreate.json()).data.request.requestId;

  const drUpdate = await fx.callAdmin('/api/platform/saas/ops/data-requests/update', {
    body: { requestId: drId, status: 'FULFILLED', resolutionNote: 'Verified R2 export snapshot delivered.' },
  });
  assert.equal(drUpdate.status, 200);
  assert.equal((await drUpdate.json()).request.status, 'FULFILLED');

  const badMask = await fx.callOwner(fx.shop1, '/api/owner/portal/ops/sms-senders/request', {
    body: { senderId: 'bad mask!!', sampleMessage: 'Hello customer' },
  });
  assert.equal(badMask.status, 400);

  const mask1 = await fx.callOwner(fx.shop1, '/api/owner/portal/ops/sms-senders/request', {
    body: { senderId: 'SHERERP', sampleMessage: 'Your invoice INV-001 due is 500 BDT.' },
  });
  assert.equal(mask1.status, 201);
  const senderReqId = (await mask1.json()).data.senderRequest.requestId;

  const maskDup = await fx.callOwner(fx.shop1, '/api/owner/portal/ops/sms-senders/request', {
    body: { senderId: 'SHERERP', sampleMessage: 'Duplicate attempt' },
  });
  assert.equal(maskDup.status, 409);

  const maskApprove = await fx.callAdmin('/api/platform/saas/ops/sms-senders/decide', {
    body: { requestId: senderReqId, decision: 'APPROVED', note: 'BTRC masking paperwork verified' },
  });
  assert.equal(maskApprove.status, 200);
  assert.equal((await maskApprove.json()).senderRequest.status, 'APPROVED');

  const o2Services = await fx.callOwner(fx.shop2, '/api/owner/portal/ops/services/list', { body: {} });
  assert.equal((await o2Services.json()).data.services.length, 0);
  const o2Data = await fx.callOwner(fx.shop2, '/api/owner/portal/ops/data-requests/list', { body: {} });
  assert.equal((await o2Data.json()).data.requests.length, 0);
  const o2Senders = await fx.callOwner(fx.shop2, '/api/owner/portal/ops/sms-senders/list', { body: {} });
  assert.equal((await o2Senders.json()).data.senderRequests.length, 0);

  const auditCount = fx.controlSqlite
    .prepare("SELECT COUNT(*) AS n FROM saas_audit_log WHERE action LIKE 'OPS_%'")
    .get();
  assert.ok(Number(auditCount.n) >= 3, 'Admin ops transitions must write immutable saas_audit_log rows');
});

test('M14-W6 RED/GREEN #5: Security & transport boundaries — flag-off 404, query-string 400, bad origin 403, unauth 401 & UI live wiring', async t => {
  const fx = await openW6Fixture();
  t.after(() => fx.close());

  const adminOff = await fx.callAdmin('/api/platform/saas/ops/tickets/list', {
    body: {},
    env: { ...fx.adminEnv, PLATFORM_SAAS_CONTROL_ENABLED: 'false' },
  });
  assert.equal(adminOff.status, 404);

  const ownerOff = await fx.callOwner(fx.shop1, '/api/owner/portal/ops/tickets/list', {
    body: {},
    env: { ...fx.shop1.ownerEnv, OWNER_PORTAL_ENABLED: 'false' },
  });
  assert.equal(ownerOff.status, 404);

  const adminQs = await fx.callAdmin('/api/platform/saas/ops/tickets/list?status=OPEN', { body: {} });
  assert.equal(adminQs.status, 400);
  const ownerQs = await fx.callOwner(fx.shop1, '/api/owner/portal/ops/tickets/list?limit=5', { body: {} });
  assert.equal(ownerQs.status, 400);

  const adminUnauth = await fx.callAdmin('/api/platform/saas/ops/tickets/list', { body: {}, cookie: false });
  assert.equal(adminUnauth.status, 401);
  const adminBadOrigin = await fx.callAdmin('/api/platform/saas/ops/tickets/list', { body: {}, origin: 'https://evil.example' });
  assert.equal(adminBadOrigin.status, 403);

  const appSrc = readFileSync(join(ROOT, 'frontend/hisabiq-ui/src/admin-control/AdminControlApp.tsx'), 'utf8');
  assert.doesNotMatch(appSrc, /wave="M14-W6"/, 'All 5 M14-W6 routes in AdminControlApp.tsx must be wired live');
  assert.match(appSrc, /TicketsPage/);
  assert.match(appSrc, /ServicesPage/);
  assert.match(appSrc, /DataRequestsPage/);
  assert.match(appSrc, /KnowledgeBasePage/);
  assert.match(appSrc, /AnnouncementsPage/);

  const commerceSrc = readFileSync(join(ROOT, 'frontend/hisabiq-ui/src/admin-control/pages/CommercePages.tsx'), 'utf8');
  assert.doesNotMatch(commerceSrc, /Coming in M14-W6/, 'SmsLedgerPage must wire live SmsSenderApprovalsPanel');
  assert.match(commerceSrc, /SmsSenderApprovalsPanel/);

  const opsApiPath = join(ROOT, 'frontend/hisabiq-ui/src/admin-control/opsApi.ts');
  assert.equal(existsSync(opsApiPath), true, 'Missing admin-control/opsApi.ts');
  const opsApiSrc = readFileSync(opsApiPath, 'utf8');
  assert.doesNotMatch(opsApiSrc, /\/api\/platform\/saas\/ops\/[^'"]*\?/, 'opsApi.ts must not construct URL query strings');
});
