// M14-W3 RED/GREEN Acceptance & Security Suite (Issue #1178)
// Covers: hardened /control CSP (zero unsafe-inline), authenticated /control/assets/*
// (401 signed-out, 200 signed-in with private immutable cache & PLATFORM_INGRESS bypass),
// legacy src/ui/platform-control-mvp-page.ts removal, dist-admin/ build wiring,
// and live Admin Control Center API client contract (zero URL query strings).
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import platformControlCenterWorker from '../src/m03-platform-control-center-worker.js';
import { createOpaqueSessionToken, hashOpaqueSessionToken } from '../src/auth/session-token.ts';
import { PLATFORM_SESSION_COOKIE } from '../src/modules/m03-platform-signup-admin-routes.ts';
import { createRealD1Adapter } from './fixtures/m03-owner-real-sqlite-harness.mjs';
import { APPROVAL_TOKEN, buildAdminControlDeployment } from '../scripts/build-admin-control-deploy.mjs';
import { buildPortableAdminConfig, PORTABLE_CONFIG_VERSION } from '../scripts/portable-account-config.mjs';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const ADMIN_ORIGIN = 'https://admin.example.test';
const OWNER_ORIGIN = 'https://owner.example.test';
const GOOGLE_ISSUER = ['https://', 'accounts', '.google.', 'com'].join('');
const TEST_CLIENT_ID = ['1234567890-admin', 'apps', 'googleusercontent', 'com'].join('.');

async function openAdminControlFixture() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec('PRAGMA foreign_keys = ON;');
  for (const rel of [
    'staging-migrations/platform-auth/0001_platform_bootstrap.sql',
    'staging-migrations/platform-auth/0002_platform_sessions.sql',
    'staging-migrations/platform-onboarding/0001_shop_reservations.sql',
    'staging-migrations/platform-onboarding/0002_shop_bindings.sql',
    'staging-migrations/platform-onboarding/0003_owner_invitations.sql',
    'staging-migrations/platform-onboarding/0004_first_shop_owner.sql',
    'staging-migrations/platform-onboarding/0005_owner_sessions.sql',
    'staging-migrations/platform-onboarding/0006_owner_login_challenges.sql',
    'staging-migrations/platform-onboarding/0007_owner_gmail_approvals.sql',
    'staging-migrations/platform-onboarding/0008_owner_gmail_challenges.sql',
    'staging-migrations/platform-onboarding/0011_control_center_provisioning.sql',
    'staging-migrations/platform-onboarding/0013_platform_signup_requests.sql',
    'staging-migrations/platform-onboarding/0014_owner_trusted_device_pin_and_recovery.sql',
    'staging-migrations/platform-onboarding/0015_platform_shop_feature_grants.sql',
  ]) {
    sqlite.exec(readFileSync(join(ROOT, rel), 'utf8'));
  }

  const now = Date.now();
  const adminToken = createOpaqueSessionToken();
  const adminHash = await hashOpaqueSessionToken(adminToken);
  const setupHash = '1'.repeat(64);
  const bindingHash = '2'.repeat(64);

  sqlite.prepare('INSERT INTO platform_setup_tickets VALUES (?,?,?,?,?,?,NULL)')
    .run(setupHash, 'n'.repeat(43), GOOGLE_ISSUER, 'super-admin-w3', now - 10_000, now + 60_000);
  sqlite.prepare('INSERT INTO platform_first_superadmin VALUES (1,?,?,?,?)')
    .run(GOOGLE_ISSUER, 'super-admin-w3', setupHash, now - 5_000);
  sqlite.prepare('INSERT INTO platform_admin_auth VALUES (1,1,1)').run();
  sqlite.prepare('INSERT INTO platform_login_challenges VALUES (?,?,?)')
    .run(bindingHash, 'c'.repeat(43), now + 60_000);
  sqlite.prepare('INSERT INTO platform_login_attempts VALUES (?,?)').run(bindingHash, now - 500);
  sqlite.prepare(`
    INSERT INTO platform_admin_sessions(token_hash, binding_hash, singleton, factor_version, otp_step, issued_at_ms, expires_at_ms)
    VALUES (?, ?, 1, 1, 1, ?, ?)
  `).run(adminHash, bindingHash, now - 200, now + 3_600_000);

  return {
    sqlite,
    controlDb: createRealD1Adapter(sqlite),
    adminToken,
    close: () => sqlite.close(),
  };
}

function makeFakeAssets() {
  const files = new Map([
    ['/control/index.html', '<!doctype html><html><head><title>HisabIQ Control Center</title><link rel="stylesheet" href="/control/assets/admin-1234.css"></head><body><div id="root"></div><script type="module" src="/control/assets/admin-1234.js"></script></body></html>'],
    ['/control/assets/admin-1234.js', 'console.log("admin-spa");'],
    ['/control/assets/admin-1234.css', 'body{margin:0}'],
    ['/control/assets/logo-1234.svg', '<svg xmlns="http://www.w3.org/2000/svg"></svg>'],
    ['/index.html', '<!doctype html><html><body>Platform Login</body></html>'],
  ]);
  return {
    async fetch(req) {
      const pathname = new URL(req.url).pathname;
      const body = files.get(pathname);
      if (body === undefined) return new Response('Not found', { status: 404 });
      return new Response(body, { status: 200 });
    },
  };
}

test('M14-W3 RED/GREEN #1: legacy src/ui/platform-control-mvp-page.ts is deleted and removed from tsconfig.json', () => {
  assert.equal(
    existsSync(join(ROOT, 'src/ui/platform-control-mvp-page.ts')),
    false,
    'Legacy src/ui/platform-control-mvp-page.ts must be deleted in M14-W3',
  );
  const tsconfig = JSON.parse(readFileSync(join(ROOT, 'tsconfig.json'), 'utf8'));
  assert.equal(
    tsconfig.include.includes('src/ui/platform-control-mvp-page.ts'),
    false,
    'tsconfig.json must remove src/ui/platform-control-mvp-page.ts',
  );
});

test('M14-W3 RED/GREEN #2: /control serves dist-admin ASSETS with hardened CSP (zero unsafe-inline), /control/assets/* enforces Super Admin cookie + immutable private cache + bypasses 20/min ingress rate limit', async () => {
  const fx = await openAdminControlFixture();
  try {
    let ingressCalls = 0;
    let blockIngress = false;
    const baseEnv = {
      CONTROL_DB: fx.controlDb,
      ASSETS: makeFakeAssets(),
      PLATFORM_AUTH_ORIGIN: ADMIN_ORIGIN,
      PLATFORM_AUTH_SCOPE: 'private-platform-auth',
      PLATFORM_CLIENT_ID: TEST_CLIENT_ID,
      PLATFORM_INGRESS: {
        async limit() {
          ingressCalls += 1;
          return { success: !blockIngress };
        },
      },
      PLATFORM_SAAS_CONTROL_ENABLED: 'true',
      PLATFORM_SIGNUP_APPROVALS_ENABLED: 'true',
      PLATFORM_OWNER_RECOVERY_ENABLED: 'true',
      OWNER_AUTH_ORIGIN: OWNER_ORIGIN,
    };

    // 1. Flag-OFF fails closed (404) on both /control and /control/assets/*
    const offEnv = {
      ...baseEnv,
      PLATFORM_SAAS_CONTROL_ENABLED: 'false',
      PLATFORM_SIGNUP_APPROVALS_ENABLED: 'false',
    };
    const offPage = await platformControlCenterWorker.fetch(new Request(`${ADMIN_ORIGIN}/control`), offEnv);
    assert.equal(offPage.status, 404);
    const offAsset = await platformControlCenterWorker.fetch(
      new Request(`${ADMIN_ORIGIN}/control/assets/admin-1234.js`),
      offEnv,
    );
    assert.equal(offAsset.status, 404);

    // 2. Signed-out GET /control -> 302 /, signed-out GET /control/assets/* -> 401
    const unauthPage = await platformControlCenterWorker.fetch(new Request(`${ADMIN_ORIGIN}/control`), baseEnv);
    assert.equal(unauthPage.status, 302);
    assert.equal(unauthPage.headers.get('Location'), '/');

    const unauthAsset = await platformControlCenterWorker.fetch(
      new Request(`${ADMIN_ORIGIN}/control/assets/admin-1234.js`),
      baseEnv,
    );
    assert.equal(unauthAsset.status, 401);

    // 3. Signed-in GET /control -> 200 with hardened CSP (script-src 'self'; style-src 'self', ZERO unsafe-inline)
    const cookie = `${PLATFORM_SESSION_COOKIE}=${fx.adminToken}`;
    const authPage = await platformControlCenterWorker.fetch(
      new Request(`${ADMIN_ORIGIN}/control`, { headers: { Cookie: cookie } }),
      baseEnv,
    );
    assert.equal(authPage.status, 200);
    assert.match(authPage.headers.get('Content-Type') || '', /text\/html/);
    assert.equal(authPage.headers.get('Cache-Control'), 'no-store');
    const csp = authPage.headers.get('Content-Security-Policy') || '';
    assert.match(csp, /script-src 'self'/);
    assert.match(csp, /style-src 'self'/);
    assert.doesNotMatch(csp, /unsafe-inline/);
    const html = await authPage.text();
    assert.match(html, /HisabIQ Control Center/);
    assert.match(html, /\/control\/assets\/admin-1234\.js/);

    // 4. Signed-in GET /control/assets/* -> 200, immutable private cache, proper MIME, AND bypasses 20/min PLATFORM_INGRESS
    const callsBeforeAssets = ingressCalls;
    blockIngress = true;
    const jsAsset = await platformControlCenterWorker.fetch(
      new Request(`${ADMIN_ORIGIN}/control/assets/admin-1234.js`, { headers: { Cookie: cookie } }),
      baseEnv,
    );
    assert.equal(jsAsset.status, 200);
    assert.equal(jsAsset.headers.get('Cache-Control'), 'private, max-age=31536000, immutable');
    assert.equal(jsAsset.headers.get('X-Content-Type-Options'), 'nosniff');
    assert.match(jsAsset.headers.get('Content-Type') || '', /text\/javascript/);
    assert.equal(await jsAsset.text(), 'console.log("admin-spa");');

    const cssAsset = await platformControlCenterWorker.fetch(
      new Request(`${ADMIN_ORIGIN}/control/assets/admin-1234.css`, { headers: { Cookie: cookie } }),
      baseEnv,
    );
    assert.equal(cssAsset.status, 200);
    assert.match(cssAsset.headers.get('Content-Type') || '', /text\/css/);
    assert.equal(ingressCalls, callsBeforeAssets, '/control/assets/* must NEVER burn 20/min PLATFORM_INGRESS quota');

    // Meanwhile /control HTML still enforces PLATFORM_INGRESS -> 429 when throttled
    const throttledPage = await platformControlCenterWorker.fetch(
      new Request(`${ADMIN_ORIGIN}/control`, { headers: { Cookie: cookie } }),
      baseEnv,
    );
    assert.equal(throttledPage.status, 429);
    blockIngress = false;

    // 5. Invalid filenames, path traversal, query params fail closed
    const badExt = await platformControlCenterWorker.fetch(
      new Request(`${ADMIN_ORIGIN}/control/assets/secrets.env`, { headers: { Cookie: cookie } }),
      baseEnv,
    );
    assert.equal(badExt.status, 404);
    const traversal = await platformControlCenterWorker.fetch(
      new Request(`${ADMIN_ORIGIN}/control/assets/..%2Findex.html`, { headers: { Cookie: cookie } }),
      baseEnv,
    );
    assert.equal(traversal.status, 404);
    const badQuery = await platformControlCenterWorker.fetch(
      new Request(`${ADMIN_ORIGIN}/control/assets/admin-1234.js?v=1`, { headers: { Cookie: cookie } }),
      baseEnv,
    );
    assert.equal(badQuery.status, 400);
  } finally {
    fx.close();
  }
});

test('M14-W3 RED/GREEN #3: deploy & portable configs point ASSETS.directory to dist-admin and package.json exposes build:admin-frontend', () => {
  const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
  assert.equal(pkg.scripts['build:admin-frontend'], 'node scripts/build-admin-frontend.mjs');

  const deployCfg = buildAdminControlDeployment({
    WORKERS_CI: '1',
    WORKERS_CI_BRANCH: 'main',
    ADMIN_CONTROL_RELEASE: APPROVAL_TOKEN,
    ADMIN_WORKER_NAME: 'admin-hisabiq',
    ADMIN_ACCOUNT_ID: '0123456789abcdef0123456789abcdef',
    ADMIN_CONTROL_DB_NAME: 'control-fixture',
    ADMIN_CONTROL_DB_ID: '11111111-1111-4111-8111-111111111111',
    ADMIN_RATE_LIMIT_NAMESPACE: '658957',
  });
  assert.equal(deployCfg.assets.directory, '../dist-admin');

  const wdev = (worker, sub) => ['https://', worker, '.', sub, '.workers', '.dev'].join('');
  const portableAdmin = buildPortableAdminConfig({
    formatVersion: PORTABLE_CONFIG_VERSION,
    accountId: 'a'.repeat(32),
    workersSubdomain: 'newtenant',
    origins: { admin: wdev('admin', 'newtenant'), owner: wdev('shererp', 'newtenant') },
    googleClientId: TEST_CLIENT_ID,
    workers: { admin: 'admin', owner: 'shererp' },
    d1: {
      control: { name: 'hisabiq-control-db', id: '11111111-1111-4111-8111-111111111111' },
      pilot: {
        name: 'hisabiq-shop-001',
        id: '22222222-2222-4222-8222-222222222222',
        shopId: '33333333-3333-4333-8333-333333333333',
        marker: '44444444-4444-4444-8444-444444444444',
      },
      pool: [],
    },
    rateLimits: { adminNamespaceId: '658957', ownerNamespaceId: '658960' },
    email: { provider: 'disabled', from: '', fromName: 'HisabIQ' },
    provisioningMode: 'pool',
    smsProvider: 'disabled',
  });
  assert.equal(portableAdmin.assets.directory, '../dist-admin');
  assert.equal(portableAdmin.vars.PLATFORM_SAAS_CONTROL_ENABLED, 'true');
});

test('M14-W3 RED/GREEN #4: Vite Admin config, zero-inline admin.html, build-admin-frontend.mjs, and live adminApi client exist with zero query strings', async () => {
  for (const rel of [
    'scripts/build-admin-frontend.mjs',
    'frontend/hisabiq-ui/vite.admin.config.ts',
    'frontend/hisabiq-ui/admin.html',
    'frontend/hisabiq-ui/src/admin-control/adminApi.ts',
    'frontend/hisabiq-ui/src/admin-control/main.tsx',
    'frontend/hisabiq-ui/src/admin-control/AdminControlApp.tsx',
  ]) {
    assert.equal(existsSync(join(ROOT, rel)), true, `Expected M14-W3 file ${rel}`);
  }

  const adminHtml = readFileSync(join(ROOT, 'frontend/hisabiq-ui/admin.html'), 'utf8');
  assert.doesNotMatch(adminHtml, /<script(?![^>]*\bsrc=)[^>]*>/i, 'admin.html must have zero inline <script> blocks for script-src self CSP');
  assert.doesNotMatch(adminHtml, /<style\b/i, 'admin.html must have zero inline <style> blocks for style-src self CSP');

  const apiClient = await import('../frontend/hisabiq-ui/src/admin-control/adminApi.ts');
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({
      url: String(url),
      method: init?.method || 'GET',
      credentials: init?.credentials,
      cache: init?.cache,
      body: init?.body ? JSON.parse(String(init.body)) : null,
    });
    return new Response(JSON.stringify({ status: 'ok', shops: [], counts: {} }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  };

  await apiClient.fetchSaasInbox({ fetchImpl });
  await apiClient.fetchSaasShops({ search: 'Sanitary', statusFilter: 'ACTIVE' }, { fetchImpl });
  await apiClient.fetchSaasShopDetail('11111111-1111-4111-8111-111111111111', { fetchImpl });
  await apiClient.setShopFeatureGrant({
    shopId: '11111111-1111-4111-8111-111111111111',
    featureKey: 'pos.receipt_print',
    enabled: true,
    usageLimit: 100,
    usagePeriod: 'MONTHLY',
    resetUsage: false,
    reason: 'Quota test',
  }, { fetchImpl });
  await apiClient.startSupportSessionOverride({
    shopId: '11111111-1111-4111-8111-111111111111',
    totpCode: '123456',
    reason: 'Emergency frozen shop check',
  }, { fetchImpl });
  await apiClient.extendSupportSession('22222222-2222-4222-8222-222222222222', 15, { fetchImpl });
  await apiClient.recoverOwnerGmail({
    shopId: '11111111-1111-4111-8111-111111111111',
    newGmail: 'new.owner@gmail.com',
    reason: 'Account compromised',
    applyToAllOwnerShops: true,
  }, { fetchImpl });

  assert.equal(calls.length, 7);
  for (const call of calls) {
    assert.equal(call.url.includes('?'), false, `Admin API call must never use URL query strings: ${call.url}`);
    assert.equal(call.credentials, 'same-origin');
    assert.equal(call.cache, 'no-store');
  }
  assert.equal(calls[0].url, '/api/platform/saas/inbox');
  assert.equal(calls[1].url, '/api/platform/saas/shops/list');
  assert.deepEqual(calls[1].body, { search: 'Sanitary', statusFilter: 'ACTIVE' });
  assert.equal(calls[2].url, '/api/platform/saas/shops/detail');
  assert.equal(calls[3].url, '/api/platform/shops/feature-grants/set');
  assert.equal(calls[3].body.usageLimit, 100);
  assert.equal(calls[3].body.usagePeriod, 'MONTHLY');
  assert.equal(calls[4].url, '/api/platform/saas/support/sessions/start');
  assert.equal(calls[4].body.overrideMode, true);
  assert.equal(calls[4].body.totpCode, '123456');
  assert.equal(calls[5].url, '/api/platform/saas/support/sessions/extend');
  assert.equal(calls[5].body.addMinutes, 15);
  assert.equal(calls[6].url, '/api/platform/shops/recover-owner');
  assert.equal(calls[6].body.applyToAllOwnerShops, true);
});
