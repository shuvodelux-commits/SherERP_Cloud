import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import ownerWorker from '../src/m03-owner-redemption-worker.js';
import demoWorker from '../src/demo-preview-worker.js';
import { loadShopBootstrapSql } from '../scripts/build-admin-control-deploy.mjs';
import { bootstrapPoolShopDatabase } from '../src/provisioning/shop-pool-bootstrap.ts';
import { createRealD1Adapter } from './fixtures/m03-owner-real-sqlite-harness.mjs';
import { publishOwnerWriteGrant } from '../src/db/shop-owner-write-grant.ts';
import { addOwnerRole } from '../src/db/m03-owner-staff-vendors.ts';
import { issueOwnerStaffInvite } from '../src/auth/m04-owner-staff-browser-auth.ts';
import { STAFF_SESSION_COOKIE, STAFF_SHOP_COOKIE } from '../src/auth/m04-staff-rbac-policy.ts';
import { buildShopUserDeployment } from '../scripts/build-shop-user-deploy.mjs';
import { validateDemoWorkerConfig } from '../scripts/build-hisabiq-demo.mjs';
import {
  buildPortableAdminConfig,
  buildPortableOwnerConfig,
  PORTABLE_CONFIG_VERSION,
  validatePortableAccountConfig,
} from '../scripts/portable-account-config.mjs';

const wdev = (worker, sub) => ['https://', worker, '.', sub, '.workers', '.dev'].join('');
const OWNER_ORIGIN = 'https://owner.example.test';
const ADMIN_ORIGIN = 'https://admin.example.test';
const DEMO_ORIGIN = 'https://demo.example.test';
const GOOGLE_CLIENT_ID = ['9876543210-m16ux', 'apps', 'googleusercontent', 'com'].join('.');
const VALID_CLARITY_ID = 'p8x9k2m1ab';
const VALID_POSTHOG_KEY = 'phc_TestPublicKey_0123456789abcdef';
const PERSONAL_POSTHOG_KEY = 'phx_SecretPersonalKeyCanary_99999';
const US_HOST = 'https://us.i.posthog.com';
const EU_HOST = 'https://eu.i.posthog.com';
const CLARITY_SCRIPT_1 = 'https://www.clarity.ms';
const CLARITY_SCRIPT_2 = 'https://scripts.clarity.ms';
const CLARITY_WILD = 'https://*.clarity.ms';
const BING_HOST = 'https://c.bing.com';
const EVIL_HOST = ['https://', 'evil', '.example'].join('');
const EVIL_CANARY_HOST = ['https://', 'evil-canary', '.example'].join('');
const ANALYTICS_DOMAIN_RE = new RegExp('clarity\\.ms|c\\.bing\\.com|posthog\\.com', 'i');
const CLARITY_OR_PH_RE = new RegExp('clarity\\.ms|posthog\\.com', 'i');
const ADMIN_ANALYTICS_RE = new RegExp('ux-analytics-config|hisabiq-ux-config|clarity\\.ms|posthog\\.com', 'i');

const EXPECTED_HISABIQ_BASE_CSP = [
  "default-src 'self'",
  "base-uri 'self'",
  "frame-ancestors 'none'",
  "form-action 'none'",
  "script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' data: https://fonts.gstatic.com",
  "img-src 'self' data: blob:",
  "connect-src 'self'",
  "worker-src 'self'",
  "manifest-src 'self'",
  "object-src 'none'",
].join('; ');

const EXPECTED_DEMO_BASE_CSP = [
  "default-src 'self'",
  "base-uri 'self'",
  "frame-ancestors 'none'",
  "form-action 'none'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' data: https://fonts.gstatic.com",
  "img-src 'self' data: blob:",
  "connect-src 'self'",
  "object-src 'none'",
].join('; ');

function parseUxMeta(html) {
  const match = /<meta\s+name="hisabiq-ux-config"\s+content="([^"]+)">/i.exec(html);
  if (!match) return null;
  return JSON.parse(Buffer.from(match[1], 'base64').toString('utf8'));
}

function directiveMap(csp) {
  const map = new Map();
  for (const part of String(csp || '').split(';')) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const [name, ...vals] = trimmed.split(/\s+/);
    map.set(name, vals);
  }
  return map;
}

function extractCookie(response, name) {
  const raw = response.headers.get('Set-Cookie') || '';
  const re = new RegExp(`(?:^|,\\s*)(${name}=[^;,\\s]+)`);
  const match = re.exec(raw);
  return match ? match[1] : null;
}

test('M16-W1 unit: default OFF, strict regex/allowlist validation, zero PII, and conditional CSP builders', async () => {
  const {
    DEFAULT_POSTHOG_HOST,
    ALLOWED_POSTHOG_HOSTS,
    isValidClarityProjectId,
    isValidPosthogPublicKey,
    isValidPosthogHost,
    resolveOwnerUxAnalyticsConfig,
    resolveDemoUxAnalyticsConfig,
    applyUxAnalyticsCsp,
    injectUxAnalyticsMeta,
  } = await import('../src/runtime/ux-analytics-config.ts');

  assert.equal(DEFAULT_POSTHOG_HOST, US_HOST);
  assert.deepEqual([...ALLOWED_POSTHOG_HOSTS].sort(), [EU_HOST, US_HOST]);

  // Validators
  assert.equal(isValidClarityProjectId(VALID_CLARITY_ID), true);
  assert.equal(isValidClarityProjectId('abc12'), false);
  assert.equal(isValidClarityProjectId('p8x9k2"><script>alert(1)</script>'), false);
  assert.equal(isValidClarityProjectId('a'.repeat(21)), false);

  assert.equal(isValidPosthogPublicKey(VALID_POSTHOG_KEY), true);
  assert.equal(isValidPosthogPublicKey(PERSONAL_POSTHOG_KEY), false);
  assert.equal(isValidPosthogPublicKey('phc_short'), false);
  assert.equal(isValidPosthogPublicKey('phc_bad key with spaces 123456'), false);

  assert.equal(isValidPosthogHost(US_HOST), true);
  assert.equal(isValidPosthogHost(EU_HOST), true);
  assert.equal(isValidPosthogHost(EVIL_HOST), false);
  assert.equal(isValidPosthogHost('http://us.i.posthog.com'), false);
  assert.equal(isValidPosthogHost('https://us.i.posthog.com/'), false);

  // Flag OFF -> null config, byte-identical CSP, unchanged HTML
  assert.equal(resolveOwnerUxAnalyticsConfig({
    UX_CLARITY_PROJECT_ID: VALID_CLARITY_ID,
    UX_POSTHOG_PUBLIC_KEY: VALID_POSTHOG_KEY,
  }), null);
  assert.equal(resolveDemoUxAnalyticsConfig({
    OWNER_UX_ANALYTICS_ENABLED: 'true',
    UX_CLARITY_PROJECT_ID: VALID_CLARITY_ID,
  }), null);
  assert.equal(applyUxAnalyticsCsp(EXPECTED_HISABIQ_BASE_CSP, null), EXPECTED_HISABIQ_BASE_CSP);
  const sampleHtml = '<!doctype html><html><head><title>HisabIQ</title></head><body>ok</body></html>';
  assert.equal(injectUxAnalyticsMeta(sampleHtml, null), sampleHtml);

  // Flag ON but all IDs invalid/missing -> fail closed (null)
  assert.equal(resolveOwnerUxAnalyticsConfig({
    OWNER_UX_ANALYTICS_ENABLED: 'true',
    UX_CLARITY_PROJECT_ID: '<script>x</script>',
    UX_POSTHOG_PUBLIC_KEY: PERSONAL_POSTHOG_KEY,
    UX_POSTHOG_HOST: EVIL_HOST,
  }), null);
  assert.equal(resolveOwnerUxAnalyticsConfig({
    OWNER_UX_ANALYTICS_ENABLED: 'true',
    UX_POSTHOG_PUBLIC_KEY: VALID_POSTHOG_KEY,
    UX_POSTHOG_HOST: EVIL_HOST,
  }), null, 'Invalid PostHog host must disable PostHog rather than silently redirecting');

  // Clarity-only
  const clarityOnly = resolveOwnerUxAnalyticsConfig({
    OWNER_UX_ANALYTICS_ENABLED: 'true',
    UX_CLARITY_PROJECT_ID: VALID_CLARITY_ID,
    UX_POSTHOG_PUBLIC_KEY: PERSONAL_POSTHOG_KEY,
  });
  assert.deepEqual(clarityOnly, {
    v: 1,
    enabled: true,
    surface: 'owner_erp',
    clarityProjectId: VALID_CLARITY_ID,
    posthogKey: null,
    posthogHost: US_HOST,
    strictMasking: true,
    posthogReplayDisabled: true,
  });
  const clarityDirs = directiveMap(applyUxAnalyticsCsp(EXPECTED_HISABIQ_BASE_CSP, clarityOnly));
  assert.deepEqual(clarityDirs.get('script-src'), ["'self'", "'unsafe-inline'", "'wasm-unsafe-eval'", CLARITY_SCRIPT_1, CLARITY_SCRIPT_2]);
  assert.deepEqual(clarityDirs.get('connect-src'), ["'self'", CLARITY_WILD, BING_HOST]);
  assert.deepEqual(clarityDirs.get('img-src'), ["'self'", 'data:', 'blob:', CLARITY_WILD, BING_HOST]);

  // PostHog-only (EU cloud) -> NO Clarity hosts and NO external PostHog script-src host
  const posthogEu = resolveDemoUxAnalyticsConfig({
    DEMO_UX_ANALYTICS_ENABLED: 'true',
    UX_POSTHOG_PUBLIC_KEY: VALID_POSTHOG_KEY,
    UX_POSTHOG_HOST: EU_HOST,
  });
  assert.deepEqual(posthogEu, {
    v: 1,
    enabled: true,
    surface: 'demo',
    clarityProjectId: null,
    posthogKey: VALID_POSTHOG_KEY,
    posthogHost: EU_HOST,
    strictMasking: true,
    posthogReplayDisabled: true,
  });
  const phDirs = directiveMap(applyUxAnalyticsCsp(EXPECTED_DEMO_BASE_CSP, posthogEu));
  assert.deepEqual(phDirs.get('script-src'), ["'self'", "'unsafe-inline'"]);
  assert.deepEqual(phDirs.get('img-src'), ["'self'", 'data:', 'blob:']);
  assert.deepEqual(phDirs.get('connect-src'), ["'self'", EU_HOST]);

  // Combined Clarity + PostHog US
  const both = resolveOwnerUxAnalyticsConfig({
    OWNER_UX_ANALYTICS_ENABLED: 'true',
    UX_CLARITY_PROJECT_ID: VALID_CLARITY_ID,
    UX_POSTHOG_PUBLIC_KEY: VALID_POSTHOG_KEY,
  });
  const injected = injectUxAnalyticsMeta(sampleHtml, both);
  const decoded = parseUxMeta(injected);
  assert.deepEqual(decoded, both);
  for (const forbidden of ['shopName', 'gmail', 'mobile', 'ownerName']) {
    assert.equal(forbidden in decoded, false);
  }
});

async function setupPilotOwnerWorkerFixture() {
  const sqlBundle = await loadShopBootstrapSql();
  const controlSqlite = new DatabaseSync(':memory:');
  controlSqlite.exec('PRAGMA foreign_keys = ON;');
  for (const file of [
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
    'staging-migrations/platform-owner-write/0009_owner_session_generation.sql',
    'staging-migrations/platform-owner-write/0010_owner_grant_claim.sql',
    'staging-migrations/platform-onboarding/0011_control_center_provisioning.sql',
  ]) {
    controlSqlite.exec(readFileSync(file, 'utf8'));
  }

  const now = Date.now();
  const shopId = crypto.randomUUID();
  const dbId = crypto.randomUUID();
  const marker = crypto.randomUUID();
  const shopSqlite = new DatabaseSync(':memory:');
  const shopDb = createRealD1Adapter(shopSqlite);
  await bootstrapPoolShopDatabase({ shopDb, shopId, databaseId: dbId, databaseMarker: marker, ...sqlBundle });

  controlSqlite.prepare(`
    INSERT INTO platform_shop_reservations(shop_id, operation_id, display_name, created_by_subject, created_at_ms)
    VALUES (?, ?, ?, 'admin-root', ?)
  `).run(shopId, crypto.randomUUID(), 'Secret Tenant Shop Name', now);
  controlSqlite.prepare(`
    INSERT INTO platform_shop_bindings(shop_id, database_id, database_marker, verified_by_subject, verified_at_ms)
    VALUES (?, ?, ?, 'admin-root', ?)
  `).run(shopId, dbId, marker, now);
  controlSqlite.prepare(`
    INSERT INTO platform_owner_gmail_approvals(shop_id, email, approved_by_subject, approved_at_ms)
    VALUES (?, 'owner@gmail.com', 'admin-root', ?)
  `).run(shopId, now);

  const scope = { shopId, databaseId: dbId, databaseMarker: marker, shopDb };
  const ownerToken = 'a'.repeat(64);
  assert.equal(await publishOwnerWriteGrant(shopDb, scope, ownerToken, 1, now + 3_600_000), true);
  assert.equal((await addOwnerRole(scope, {
    token: ownerToken,
    ownerSubject: 'owner-m16',
    payload: { name: 'Cashier', permissions: { pos: { view: true, add: true, edit: false, delete: 'disabled' } } },
  })).status, 'created');
  const invite = await issueOwnerStaffInvite(scope, {
    token: ownerToken,
    ownerSubject: 'owner-m16',
    payload: { fullName: 'M16 Cashier', mobile: '01720000099', roleName: 'Cashier' },
  });
  assert.equal(invite.status, 'created');

  return {
    controlDb: createRealD1Adapter(controlSqlite),
    shopDb,
    shopId,
    dbId,
    marker,
    invite,
    close() {
      shopSqlite.close();
      controlSqlite.close();
    },
  };
}

test('M16-W1 Owner Worker: injects meta & conditional CSP ONLY on authenticated /hisabiq shell; OFF stays byte-identical; /, /app, /signup excluded', async t => {
  const fx = await setupPilotOwnerWorkerFixture();
  t.after(() => fx.close());

  const baseEnv = {
    CONTROL_DB: fx.controlDb,
    PLATFORM_PILOT_DB: fx.shopDb,
    PLATFORM_PILOT_SHOP_ID: fx.shopId,
    PLATFORM_PILOT_D1_ID: fx.dbId,
    PLATFORM_PILOT_MARKER: fx.marker,
    OWNER_AUTH_ORIGIN: OWNER_ORIGIN,
    PLATFORM_AUTH_ORIGIN: ADMIN_ORIGIN,
    PLATFORM_OWNER_CLIENT_ID: GOOGLE_CLIENT_ID,
    OWNER_INGRESS: { limit: async () => ({ success: true }) },
    OWNER_LOGIN_ENABLED: 'true',
    OWNER_PUBLIC_SIGNUP_ENABLED: 'true',
    OWNER_DASHBOARD_BOOTSTRAP_ENABLED: 'true',
    OWNER_WRITE_GRANTS_ENABLED: 'true',
    OWNER_STAFF_VENDORS_ENABLED: 'true',
    OWNER_STAFF_LOGIN_ENABLED: 'true',
    OWNER_STAFF_RBAC_ENABLED: 'true',
    ASSETS: {
      fetch: async (req) => {
        const p = new URL(req.url).pathname;
        if (p === '/hisabiq/index.html') {
          return new Response('<!doctype html><html><head><title>HisabIQ ERP</title></head><body>erp</body></html>', {
            status: 200,
            headers: { 'Content-Type': 'text/html; charset=utf-8' },
          });
        }
        return new Response('<!doctype html><html><head><title>Login</title></head><body>login</body></html>', {
          status: 200,
          headers: { 'Content-Type': 'text/html; charset=utf-8' },
        });
      },
    },
  };

  // Sign in staff to obtain a verified UI session for /hisabiq
  const actRes = await ownerWorker.fetch(
    new Request(OWNER_ORIGIN + '/api/owner/staff/activate', {
      method: 'POST',
      headers: { Origin: OWNER_ORIGIN, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        selectedShopId: fx.shopId,
        activationToken: fx.invite.activationToken,
        password: 'Staff-M16-Password!',
      }),
    }),
    baseEnv,
  );
  assert.equal(actRes.status, 200);
  const loginRes = await ownerWorker.fetch(
    new Request(OWNER_ORIGIN + '/api/owner/staff/login', {
      method: 'POST',
      headers: { Origin: OWNER_ORIGIN, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        selectedShopId: fx.shopId,
        mobile: '01720000099',
        password: 'Staff-M16-Password!',
      }),
    }),
    baseEnv,
  );
  assert.equal(loginRes.status, 200);
  const cookies = `${extractCookie(loginRes, STAFF_SESSION_COOKIE)}; ${extractCookie(loginRes, STAFF_SHOP_COOKIE)}`;

  // 1. Flag OFF -> byte-identical CSP, zero meta
  const offRes = await ownerWorker.fetch(
    new Request(OWNER_ORIGIN + '/hisabiq', { headers: { Cookie: cookies } }),
    baseEnv,
  );
  assert.equal(offRes.status, 200);
  assert.equal(offRes.headers.get('Content-Security-Policy'), EXPECTED_HISABIQ_BASE_CSP);
  const offHtml = await offRes.text();
  assert.equal(parseUxMeta(offHtml), null);
  assert.doesNotMatch(offHtml, CLARITY_OR_PH_RE);

  // 2. Flag ON -> /hisabiq and /hisabiq/ receive meta + conditional CSP with zero PII
  const onEnv = {
    ...baseEnv,
    OWNER_UX_ANALYTICS_ENABLED: 'true',
    UX_CLARITY_PROJECT_ID: VALID_CLARITY_ID,
    UX_POSTHOG_PUBLIC_KEY: VALID_POSTHOG_KEY,
    UX_POSTHOG_HOST: EU_HOST,
  };
  for (const path of ['/hisabiq', '/hisabiq/']) {
    const onRes = await ownerWorker.fetch(
      new Request(OWNER_ORIGIN + path, { headers: { Cookie: cookies } }),
      onEnv,
    );
    assert.equal(onRes.status, 200);
    const onHtml = await onRes.text();
    const meta = parseUxMeta(onHtml);
    assert.deepEqual(meta, {
      v: 1,
      enabled: true,
      surface: 'owner_erp',
      clarityProjectId: VALID_CLARITY_ID,
      posthogKey: VALID_POSTHOG_KEY,
      posthogHost: EU_HOST,
      strictMasking: true,
      posthogReplayDisabled: true,
    });
    assert.doesNotMatch(onHtml, /Secret Tenant Shop Name|owner@gmail\.com|01720000099/);
    const dirs = directiveMap(onRes.headers.get('Content-Security-Policy'));
    assert.ok(dirs.get('script-src')?.includes(CLARITY_SCRIPT_1));
    assert.ok(dirs.get('script-src')?.includes(CLARITY_SCRIPT_2));
    assert.ok(dirs.get('connect-src')?.includes(CLARITY_WILD));
    assert.ok(dirs.get('connect-src')?.includes(BING_HOST));
    assert.ok(dirs.get('connect-src')?.includes(EU_HOST));
    assert.ok(dirs.get('img-src')?.includes(CLARITY_WILD));
    assert.ok(dirs.get('img-src')?.includes(BING_HOST));
  }

  // 3. Login `/` and `/signup` NEVER get analytics meta or relaxed CSP even when flag is ON
  for (const path of ['/', '/signup']) {
    const res = await ownerWorker.fetch(new Request(OWNER_ORIGIN + path), onEnv);
    assert.equal(res.status, 200, `${path} should respond 200`);
    const csp = res.headers.get('Content-Security-Policy') || '';
    const html = await res.text();
    assert.doesNotMatch(csp, ANALYTICS_DOMAIN_RE, `${path} CSP must stay strict`);
    assert.equal(parseUxMeta(html), null, `${path} must never inject analytics meta`);
  }
});

test('M16-W1 Demo Worker: injects meta & conditional CSP ONLY on verified demo app HTML; OTP gate & /api/* excluded', async () => {
  const sqlite = new DatabaseSync(':memory:');
  const demoDb = createRealD1Adapter(sqlite);
  try {
    let lastOtp = '';
    const baseDemoEnv = {
      ASSETS: {
        async fetch(req) {
          const url = new URL(req.url);
          if (url.pathname === '/index.html' || url.pathname === '/') {
            return new Response('<!doctype html><html><head><title>HisabIQ Demo</title></head><body>demo</body></html>', {
              status: 200,
              headers: { 'Content-Type': 'text/html; charset=utf-8' },
            });
          }
          return new Response('not found', { status: 404 });
        },
      },
      DEMO_DB: demoDb,
      EMAIL_PROVIDER: 'resend',
      EMAIL_FROM: ['noreply', 'example.test'].join('@'),
      EMAIL_FROM_NAME: 'HisabIQ Demo',
      RESEND_API_KEY: 're_test_m16_demo_key_123',
      DEMO_OTP_LIMITER: { limit: async () => ({ success: true }) },
      __EMAIL_FETCH_IMPL: async (_url, init) => {
        const body = JSON.parse(String(init.body));
        const match = /Verification code:\s*([0-9]{6})/.exec(body.text || '');
        if (match) lastOtp = match[1];
        return new Response(JSON.stringify({ id: 'm16_email_1' }), { status: 200 });
      },
    };
    const onDemoEnv = {
      ...baseDemoEnv,
      DEMO_UX_ANALYTICS_ENABLED: 'true',
      UX_CLARITY_PROJECT_ID: VALID_CLARITY_ID,
      UX_POSTHOG_PUBLIC_KEY: VALID_POSTHOG_KEY,
    };

    // 1. Unauthenticated OTP gate HTML must NEVER receive analytics meta or Clarity/PostHog CSP
    const gateRes = await demoWorker.fetch(new Request(DEMO_ORIGIN + '/'), onDemoEnv);
    assert.equal(gateRes.status, 200);
    assert.doesNotMatch(gateRes.headers.get('Content-Security-Policy') || '', ANALYTICS_DOMAIN_RE);
    assert.equal(parseUxMeta(await gateRes.text()), null);

    // 2. Verify Gmail OTP to obtain a demo session cookie
    const sendRes = await demoWorker.fetch(
      new Request(DEMO_ORIGIN + '/demo-auth/otp/send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: DEMO_ORIGIN },
        body: JSON.stringify({
          gmail: 'buyer@gmail.com',
          mobile: '01711223344',
          category: 'tiles',
          shopName: 'Private Demo Shop',
          ownerName: 'Private Owner',
        }),
      }),
      onDemoEnv,
    );
    assert.equal(sendRes.status, 200);
    const sendBody = await sendRes.json();
    const verifyRes = await demoWorker.fetch(
      new Request(DEMO_ORIGIN + '/demo-auth/otp/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: DEMO_ORIGIN },
        body: JSON.stringify({
          challengeToken: sendBody.challengeToken,
          otpCode: lastOtp,
          gmail: 'buyer@gmail.com',
          mobile: '01711223344',
        }),
      }),
      onDemoEnv,
    );
    assert.equal(verifyRes.status, 200);
    const demoCookie = extractCookie(verifyRes, '__Host-hisabiq-demo-session');
    assert.ok(demoCookie);

    // 3. Flag OFF -> byte-identical CSP and no meta
    const offApp = await demoWorker.fetch(
      new Request(DEMO_ORIGIN + '/', { headers: { Cookie: demoCookie } }),
      baseDemoEnv,
    );
    assert.equal(offApp.status, 200);
    assert.equal(offApp.headers.get('Content-Security-Policy'), EXPECTED_DEMO_BASE_CSP);
    assert.equal(parseUxMeta(await offApp.text()), null);

    // 4. Flag ON -> injects meta with surface 'demo' and conditional CSP; /api/* stays locked
    const onApp = await demoWorker.fetch(
      new Request(DEMO_ORIGIN + '/', { headers: { Cookie: demoCookie } }),
      onDemoEnv,
    );
    assert.equal(onApp.status, 200);
    const onHtml = await onApp.text();
    const uxMeta = parseUxMeta(onHtml);
    assert.deepEqual(uxMeta, {
      v: 1,
      enabled: true,
      surface: 'demo',
      clarityProjectId: VALID_CLARITY_ID,
      posthogKey: VALID_POSTHOG_KEY,
      posthogHost: US_HOST,
      strictMasking: true,
      posthogReplayDisabled: true,
    });
    const decodedStr = JSON.stringify(uxMeta);
    assert.doesNotMatch(decodedStr, /Private Demo Shop|Private Owner|buyer@gmail\.com|01711223344/);
    const dirs = directiveMap(onApp.headers.get('Content-Security-Policy'));
    assert.ok(dirs.get('script-src')?.includes(CLARITY_SCRIPT_1));
    assert.ok(dirs.get('connect-src')?.includes(US_HOST));
    assert.ok(dirs.get('connect-src')?.includes(CLARITY_WILD));

    const apiRes = await demoWorker.fetch(
      new Request(DEMO_ORIGIN + '/api/owner/dashboard', { headers: { Cookie: demoCookie } }),
      onDemoEnv,
    );
    assert.equal(apiRes.status, 403);
    assert.doesNotMatch(apiRes.headers.get('Content-Security-Policy') || '', CLARITY_OR_PH_RE);
  } finally {
    sqlite.close();
  }
});

test('M16-W1 deploy builders & surface isolation: validate allowlisted vars, reject bad values without leaks, keep admin & preview untouched', () => {
  const shopBaseEnv = {
    WORKERS_CI: '1',
    WORKERS_CI_BRANCH: 'main',
    SHERERP_OWNER_LOGIN_RELEASE: 'OWNER_LOGIN_ONLY_APPROVED',
    SHERERP_ACCOUNT_ID: '0123456789abcdef0123456789abcdef',
    SHERERP_CONTROL_DB_NAME: 'shop-control',
    SHERERP_CONTROL_DB_ID: '11111111-1111-4111-8111-111111111111',
    SHERERP_SHOP_DB_NAME: 'shop-first',
    SHERERP_SHOP_DB_ID: '22222222-2222-4222-8222-222222222222',
    SHERERP_SHOP_ID: '33333333-3333-4333-8333-333333333333',
    SHERERP_SHOP_MARKER: '44444444-4444-4444-8444-444444444444',
    SHERERP_OWNER_GOOGLE_CLIENT_ID: GOOGLE_CLIENT_ID,
    SHERERP_OWNER_RATE_LIMIT_NAMESPACE: '654322',
  };

  // build-shop-user-deploy.mjs
  const plainShop = buildShopUserDeployment(shopBaseEnv);
  assert.equal(plainShop.vars.OWNER_UX_ANALYTICS_ENABLED, undefined);
  assert.equal(plainShop.vars.UX_CLARITY_PROJECT_ID, undefined);

  const uxShop = buildShopUserDeployment({
    ...shopBaseEnv,
    OWNER_UX_ANALYTICS_ENABLED: 'true',
    UX_CLARITY_PROJECT_ID: VALID_CLARITY_ID,
    UX_POSTHOG_PUBLIC_KEY: VALID_POSTHOG_KEY,
    UX_POSTHOG_HOST: EU_HOST,
  });
  assert.equal(uxShop.vars.OWNER_UX_ANALYTICS_ENABLED, 'true');
  assert.equal(uxShop.vars.UX_CLARITY_PROJECT_ID, VALID_CLARITY_ID);
  assert.equal(uxShop.vars.UX_POSTHOG_PUBLIC_KEY, VALID_POSTHOG_KEY);
  assert.equal(uxShop.vars.UX_POSTHOG_HOST, EU_HOST);

  for (const patch of [
    { OWNER_UX_ANALYTICS_ENABLED: 'CANARY_FLAG_1' },
    { UX_CLARITY_PROJECT_ID: 'bad<script>CANARY' },
    { UX_POSTHOG_PUBLIC_KEY: PERSONAL_POSTHOG_KEY },
    { UX_POSTHOG_HOST: EVIL_CANARY_HOST },
  ]) {
    assert.throws(
      () => buildShopUserDeployment({ ...shopBaseEnv, ...patch }),
      err => (
        (err.code === 'RELEASE_UX_ANALYTICS_INVALID' || err.code === 'RELEASE_OWNER_MVP_FLAGS_INVALID') &&
        !err.message.includes('CANARY') &&
        !err.message.includes('phx_') &&
        !err.message.includes('evil-canary')
      ),
    );
  }

  // build-hisabiq-demo.mjs
  const demoCfg = JSON.parse(readFileSync('wrangler.demo.jsonc', 'utf8'));
  assert.equal(validateDemoWorkerConfig({
    ...demoCfg,
    vars: {
      ...demoCfg.vars,
      DEMO_UX_ANALYTICS_ENABLED: 'true',
      UX_CLARITY_PROJECT_ID: VALID_CLARITY_ID,
      UX_POSTHOG_PUBLIC_KEY: VALID_POSTHOG_KEY,
      UX_POSTHOG_HOST: US_HOST,
    },
  }), true);
  for (const badVars of [
    { DEMO_UX_ANALYTICS_ENABLED: 'yes' },
    { UX_CLARITY_PROJECT_ID: 'bad<id>' },
    { UX_POSTHOG_PUBLIC_KEY: PERSONAL_POSTHOG_KEY },
    { UX_POSTHOG_HOST: EVIL_HOST },
  ]) {
    assert.throws(
      () => validateDemoWorkerConfig({ ...demoCfg, vars: { ...demoCfg.vars, ...badVars } }),
      err => !err.message.includes(PERSONAL_POSTHOG_KEY) && !err.message.includes('evil.example'),
    );
  }

  // portable-account-config.mjs (owner ONLY, NEVER admin)
  const portableBase = {
    formatVersion: PORTABLE_CONFIG_VERSION,
    accountId: 'abcdef0123456789abcdef0123456789',
    workersSubdomain: 'uxtest',
    workers: { admin: 'admin', owner: 'shererp' },
    origins: { admin: wdev('admin', 'uxtest'), owner: wdev('shererp', 'uxtest') },
    googleClientId: GOOGLE_CLIENT_ID,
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
  };
  const portableWithUx = validatePortableAccountConfig({
    ...portableBase,
    uxAnalytics: {
      enabled: true,
      clarityProjectId: VALID_CLARITY_ID,
      posthogKey: VALID_POSTHOG_KEY,
      posthogHost: EU_HOST,
    },
  });
  const pOwner = buildPortableOwnerConfig(portableWithUx);
  const pAdmin = buildPortableAdminConfig(portableWithUx);
  assert.equal(pOwner.vars.OWNER_UX_ANALYTICS_ENABLED, 'true');
  assert.equal(pOwner.vars.UX_CLARITY_PROJECT_ID, VALID_CLARITY_ID);
  assert.equal(pOwner.vars.UX_POSTHOG_PUBLIC_KEY, VALID_POSTHOG_KEY);
  assert.equal(pOwner.vars.UX_POSTHOG_HOST, EU_HOST);
  assert.equal(pAdmin.vars.OWNER_UX_ANALYTICS_ENABLED, undefined);
  assert.equal(pAdmin.vars.UX_CLARITY_PROJECT_ID, undefined);
  assert.equal(pAdmin.vars.UX_POSTHOG_PUBLIC_KEY, undefined);
  assert.equal(pAdmin.vars.UX_POSTHOG_HOST, undefined);

  for (const badUx of [
    { enabled: 'true' },
    { enabled: true, clarityProjectId: 'bad!' },
    { enabled: true, posthogKey: PERSONAL_POSTHOG_KEY },
    { enabled: true, posthogHost: EVIL_HOST },
  ]) {
    assert.throws(
      () => validatePortableAccountConfig({ ...portableBase, uxAnalytics: badUx }),
      err => err.code === 'PORTABLE_CONFIG_UX_ANALYTICS_INVALID' && !err.message.includes('phx_'),
    );
  }

  // Hard surface isolation check: wrangler.preview.jsonc stays DB-free & analytics-free
  const previewRaw = readFileSync('wrangler.preview.jsonc', 'utf8');
  assert.doesNotMatch(previewRaw, /d1_databases|CLARITY|POSTHOG|UX_ANALYTICS/i);
  const adminWorkerRaw = readFileSync('src/m03-platform-control-center-worker.js', 'utf8');
  assert.doesNotMatch(adminWorkerRaw, ADMIN_ANALYTICS_RE);
});
