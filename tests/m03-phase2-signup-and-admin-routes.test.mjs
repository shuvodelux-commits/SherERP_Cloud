import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import ownerWorker from '../src/m03-owner-redemption-worker.js';
import { createRealD1Adapter } from './fixtures/m03-owner-real-sqlite-harness.mjs';
import { hashOpaqueSessionToken } from '../src/auth/session-token.ts';
import {
  PLATFORM_SESSION_COOKIE,
  registerPlatformSignupAdminRoutes,
} from '../src/modules/m03-platform-signup-admin-routes.ts';

const OWNER_ORIGIN = 'https://owner.example.test';
const ADMIN_ORIGIN = 'https://admin.example.test';

async function openControlDbWithAdmin() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec('PRAGMA foreign_keys = ON;');
  for (const file of [
    'staging-migrations/platform-auth/0001_platform_bootstrap.sql',
    'staging-migrations/platform-auth/0002_platform_sessions.sql',
    'staging-migrations/platform-onboarding/0001_shop_reservations.sql',
    'staging-migrations/platform-onboarding/0002_shop_bindings.sql',
    'staging-migrations/platform-onboarding/0007_owner_gmail_approvals.sql',
    'staging-migrations/platform-onboarding/0011_control_center_provisioning.sql',
    'staging-migrations/platform-onboarding/0013_platform_signup_requests.sql',
  ]) {
    sqlite.exec(readFileSync(file, 'utf8'));
  }
  const now = Date.now();
  const adminToken = 'b'.repeat(64);
  const setupHash = '3'.repeat(64);
  const bindingHash = '4'.repeat(64);
  sqlite.prepare('INSERT INTO platform_setup_tickets VALUES (?,?,?,?,?,?,NULL)')
    .run(setupHash, 'n'.repeat(43), 'https://accounts.google.com', 'super-admin-p2', now - 10_000, now + 60_000);
  sqlite.prepare('INSERT INTO platform_first_superadmin VALUES (1,?,?,?,?)')
    .run('https://accounts.google.com', 'super-admin-p2', setupHash, now - 5000);
  sqlite.prepare('INSERT INTO platform_admin_auth VALUES (1,1,1)').run();
  sqlite.prepare('INSERT INTO platform_login_challenges VALUES (?,?,?)')
    .run(bindingHash, 'c'.repeat(43), now + 60_000);
  sqlite.prepare('INSERT INTO platform_login_attempts VALUES (?,?)').run(bindingHash, now - 500);
  sqlite.prepare(`
    INSERT INTO platform_admin_sessions(token_hash, binding_hash, singleton, factor_version, otp_step, issued_at_ms, expires_at_ms)
    VALUES (?, ?, 1, 1, 1, ?, ?)
  `).run(await hashOpaqueSessionToken(adminToken), bindingHash, now - 200, now + 3_600_000);

  return { sqlite, controlDb: createRealD1Adapter(sqlite), adminToken, close: () => sqlite.close() };
}

function ownerBaseEnv(controlDb, overrides = {}) {
  return {
    OWNER_LOGIN_ENABLED: 'true',
    OWNER_AUTH_ORIGIN: OWNER_ORIGIN,
    PLATFORM_AUTH_ORIGIN: ADMIN_ORIGIN,
    PLATFORM_OWNER_CLIENT_ID: '1234567890-abcdefg.apps.googleusercontent.com',
    OWNER_INGRESS: { limit: async () => ({ success: true }) },
    CONTROL_DB: controlDb,
    ...overrides,
  };
}

test('Phase 2: Owner Worker mounts flag-gated /signup UI and /api/owner/signup intake with BD categories and rate limiting', async () => {
  const { controlDb, close } = await openControlDbWithAdmin();
  try {
    // 1. Flag-OFF by default: /signup and /api/owner/signup return 404
    const offPage = await ownerWorker.fetch(new Request(OWNER_ORIGIN + '/signup'), ownerBaseEnv(controlDb));
    assert.equal(offPage.status, 404);
    assert.doesNotMatch(offPage.headers.get('Content-Security-Policy') || '', /unsafe-inline/);
    const offPost = await ownerWorker.fetch(
      new Request(OWNER_ORIGIN + '/api/owner/signup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: OWNER_ORIGIN },
        body: JSON.stringify({
          businessName: 'Off Shop',
          businessCategory: 'Hardware & Sanitary',
          gmail: 'off.shop@gmail.com',
          mobile: '01712345678',
        }),
      }),
      ownerBaseEnv(controlDb),
    );
    assert.equal(offPost.status, 404);

    const onEnv = ownerBaseEnv(controlDb, { OWNER_PUBLIC_SIGNUP_ENABLED: 'true' });

    // 2. GET /signup returns HTML page with BD categories & page-level CSP allowing inline style/script + same-origin POST
    const pageRes = await ownerWorker.fetch(new Request(OWNER_ORIGIN + '/signup'), onEnv);
    assert.equal(pageRes.status, 200);
    assert.equal(pageRes.headers.get('Cache-Control'), 'no-store');
    assert.equal(pageRes.headers.get('X-Frame-Options'), 'DENY');
    const signupCsp = pageRes.headers.get('Content-Security-Policy') || '';
    assert.match(signupCsp, /default-src 'none'/);
    assert.match(signupCsp, /base-uri 'none'/);
    assert.match(signupCsp, /frame-ancestors 'none'/);
    assert.match(signupCsp, /form-action 'none'/);
    assert.match(signupCsp, /script-src 'unsafe-inline'/);
    assert.match(signupCsp, /style-src 'unsafe-inline'/);
    assert.match(signupCsp, /connect-src 'self'/);
    const html = await pageRes.text();
    assert.match(html, /Hardware &amp; Sanitary/);
    assert.match(html, /Electronics &amp; Mobile/);
    assert.match(html, /Check your Gmail for administrator approval/i);
    assert.doesNotMatch(html, /workers\.dev/, 'Signup UI must never hardcode workers.dev');

    // 3. GET /api/owner/signup/categories returns allowlisted Bangladeshi categories
    const catRes = await ownerWorker.fetch(new Request(OWNER_ORIGIN + '/api/owner/signup/categories'), onEnv);
    assert.equal(catRes.status, 200);
    const catJson = await catRes.json();
    assert.equal(catJson.success, true);
    assert.ok(catJson.categories.includes('Garments & Fashion'));

    // 4. POST /api/owner/signup creates PENDING signup with Bangla mobile normalization
    const createRes = await ownerWorker.fetch(
      new Request(OWNER_ORIGIN + '/api/owner/signup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: OWNER_ORIGIN },
        body: JSON.stringify({
          businessName: 'Meghna Hardware',
          businessCategory: 'Hardware & Sanitary',
          gmail: 'Meghna.Owner@gmail.com',
          mobile: '০১৭১১২২৩৩৪৪',
        }),
      }),
      onEnv,
    );
    assert.equal(createRes.status, 201);
    const createJson = await createRes.json();
    assert.equal(createJson.success, true);
    assert.equal(createJson.data.gmail, 'meghna.owner@gmail.com');
    assert.equal(createJson.data.mobileKey, '01711223344');
    assert.equal(createJson.data.status, 'PENDING');

    // 5. Duplicate submission fails with 409 Conflict
    const dupRes = await ownerWorker.fetch(
      new Request(OWNER_ORIGIN + '/api/owner/signup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: OWNER_ORIGIN },
        body: JSON.stringify({
          businessName: 'Meghna Duplicate',
          businessCategory: 'Hardware & Sanitary',
          gmail: 'meghna.owner@gmail.com',
          mobile: '01811223344',
        }),
      }),
      onEnv,
    );
    assert.equal(dupRes.status, 409);

    // 6. Rate limiter blocks excessive signup requests with 429
    const limitedRes = await ownerWorker.fetch(
      new Request(OWNER_ORIGIN + '/api/owner/signup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: OWNER_ORIGIN },
        body: JSON.stringify({
          businessName: 'Spam Shop',
          businessCategory: 'Other',
          gmail: 'spam.shop@gmail.com',
          mobile: '01911223344',
        }),
      }),
      { ...onEnv, OWNER_SIGNUP_INGRESS: { limit: async () => ({ success: false }) } },
    );
    assert.equal(limitedRes.status, 429);
  } finally {
    close();
  }
});

test('Phase 2: Protected Admin Control Center routes enforce TOTP cookie, serve /control, and approve/reject signups with pool claim', async () => {
  const { sqlite, controlDb, adminToken, close } = await openControlDbWithAdmin();
  const poolSqlite = new DatabaseSync(':memory:');
  try {
    const poolDb = createRealD1Adapter(poolSqlite);
    const poolDbId = crypto.randomUUID();

    // Seed two pending signups via real Owner Worker public endpoint
    const onOwnerEnv = ownerBaseEnv(controlDb, { OWNER_PUBLIC_SIGNUP_ENABLED: 'true' });
    const s1 = await (await ownerWorker.fetch(
      new Request(OWNER_ORIGIN + '/api/owner/signup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: OWNER_ORIGIN },
        body: JSON.stringify({
          businessName: 'Surma Electronics',
          businessCategory: 'Electronics & Mobile',
          gmail: 'surma.owner@gmail.com',
          mobile: '01755667788',
        }),
      }),
      onOwnerEnv,
    )).json();
    const s2 = await (await ownerWorker.fetch(
      new Request(OWNER_ORIGIN + '/api/owner/signup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: OWNER_ORIGIN },
        body: JSON.stringify({
          businessName: 'Reject Mart',
          businessCategory: 'Grocery / Super Shop',
          gmail: 'reject.mart@gmail.com',
          mobile: '01855667799',
        }),
      }),
      onOwnerEnv,
    )).json();

    const adminApp = new Hono();
    registerPlatformSignupAdminRoutes(adminApp);

    const adminEnvOff = { CONTROL_DB: controlDb };
    assert.equal((await adminApp.request(ADMIN_ORIGIN + '/control', { method: 'GET' }, adminEnvOff)).status, 404);
    assert.equal((await adminApp.request(ADMIN_ORIGIN + '/api/platform/signups', { method: 'GET' }, adminEnvOff)).status, 404);

    const adminEnvOn = {
      CONTROL_DB: controlDb,
      PLATFORM_SIGNUP_APPROVALS_ENABLED: 'true',
      D1_PROVISION_MODE: 'pool',
      SHOP_POOL_01: poolDb,
      SHOP_POOL_INVENTORY: JSON.stringify([{ binding: 'SHOP_POOL_01', databaseId: poolDbId }]),
      EMAIL_PROVIDER: 'disabled',
      OWNER_AUTH_ORIGIN: OWNER_ORIGIN,
      ASSETS: {
        fetch: async (req) => new URL(req.url).pathname === '/control/index.html'
          ? new Response('<!doctype html><html><head><title>HisabIQ Control Center</title><script type="module" src="/control/assets/admin.js"></script></head><body><div id="root"></div></body></html>', { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' } })
          : new Response('Not Found', { status: 404 }),
      },
    };

    // Unauthenticated /control redirects to /, API returns 401
    const unauthPage = await adminApp.request(ADMIN_ORIGIN + '/control', { method: 'GET' }, adminEnvOn);
    assert.equal(unauthPage.status, 302);
    assert.equal(unauthPage.headers.get('location'), '/');
    const unauthApi = await adminApp.request(ADMIN_ORIGIN + '/api/platform/signups', { method: 'GET' }, adminEnvOn);
    assert.equal(unauthApi.status, 401);

    const cookieHeader = `${PLATFORM_SESSION_COOKIE}=${adminToken}`;

    // Authenticated /control serves hardened Control Center SPA shell from ASSETS
    const authPage = await adminApp.request(ADMIN_ORIGIN + '/control', {
      method: 'GET',
      headers: { Cookie: cookieHeader },
    }, adminEnvOn);
    assert.equal(authPage.status, 200);
    const controlHtml = await authPage.text();
    assert.match(controlHtml, /HisabIQ Control Center/);
    assert.match(controlHtml, /\/control\/assets\/admin\.js/);
    assert.doesNotMatch(controlHtml, /workers\.dev/);

    // Authenticated POST /api/platform/signups/list returns both PENDING signups
    const listRes = await adminApp.request(ADMIN_ORIGIN + '/api/platform/signups/list', {
      method: 'POST',
      headers: { Cookie: cookieHeader, 'Content-Type': 'application/json' },
      body: JSON.stringify({ statusFilter: 'PENDING' }),
    }, adminEnvOn);
    assert.equal(listRes.status, 200);
    const listJson = await listRes.json();
    assert.equal(listJson.signups.length, 2);

    // Approve first signup -> claims SHOP_POOL_01 and reserves Shop ID
    const approveRes = await adminApp.request(ADMIN_ORIGIN + '/api/platform/signups/approve', {
      method: 'POST',
      headers: { Cookie: cookieHeader, 'Content-Type': 'application/json' },
      body: JSON.stringify({ signupId: s1.data.signupId }),
    }, adminEnvOn);
    assert.equal(approveRes.status, 200);
    const approveJson = await approveRes.json();
    assert.equal(approveJson.status, 'approved');
    assert.equal(approveJson.poolBinding, 'SHOP_POOL_01');
    assert.equal(approveJson.provisioningStage, 'allocated');
    assert.equal(sqlite.prepare('SELECT status FROM platform_signup_requests WHERE signup_id=?').get(s1.data.signupId).status, 'APPROVED');

    // Re-approving returns 409 Conflict
    const repeatRes = await adminApp.request(ADMIN_ORIGIN + '/api/platform/signups/approve', {
      method: 'POST',
      headers: { Cookie: cookieHeader, 'Content-Type': 'application/json' },
      body: JSON.stringify({ signupId: s1.data.signupId }),
    }, adminEnvOn);
    assert.equal(repeatRes.status, 409);

    // Reject second signup
    const rejectRes = await adminApp.request(ADMIN_ORIGIN + '/api/platform/signups/reject', {
      method: 'POST',
      headers: { Cookie: cookieHeader, 'Content-Type': 'application/json' },
      body: JSON.stringify({ signupId: s2.data.signupId, reason: 'Duplicate business' }),
    }, adminEnvOn);
    assert.equal(rejectRes.status, 200);
    assert.equal(sqlite.prepare('SELECT status FROM platform_signup_requests WHERE signup_id=?').get(s2.data.signupId).status, 'REJECTED');

    // Static contract check: zero c.req.query in new route modules & React LiveApprovalQueueCard exports present
    for (const file of [
      'src/modules/m03-public-signup-routes.ts',
      'src/modules/m03-platform-signup-admin-routes.ts',
    ]) {
      assert.doesNotMatch(readFileSync(file, 'utf8'), /\bc\.req\.query\b/);
    }
    const cardSrc = readFileSync('frontend/hisabiq-ui/src/magic-saas/pages/saas/home/LiveApprovalQueueCard.tsx', 'utf8');
    assert.match(cardSrc, /export function LiveApprovalQueueCard/);
    const entrySrc = readFileSync('frontend/hisabiq-ui/src/magic-saas/MagicSaasEntry.tsx', 'utf8');
    assert.match(entrySrc, /export function MagicSaasMvpApprovalPanel/);
  } finally {
    poolSqlite.close();
    close();
  }
});
