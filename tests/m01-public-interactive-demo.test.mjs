import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { createRealD1Adapter } from './fixtures/m03-owner-real-sqlite-harness.mjs';

test('Demo sandbox helpers: resolveDemoSignupUrl, resetDemoSandbox, locked meta reader & category lock enforcement', async () => {
  const {
    DEFAULT_DEMO_SIGNUP_URL,
    resolveDemoSignupUrl,
    clearDemoBrowserStorage,
    resetDemoSandbox,
    readLockedDemoSessionFromMeta,
    saveDemoShopProfile,
    readDemoShopProfile,
  } = await import('../frontend/hisabiq-ui/src/utils/demoSandbox.ts');

  assert.equal(DEFAULT_DEMO_SIGNUP_URL, 'https://pos.myhisabiq.com/signup');
  assert.equal(resolveDemoSignupUrl(undefined), 'https://pos.myhisabiq.com/signup');
  assert.equal(resolveDemoSignupUrl(''), 'https://pos.myhisabiq.com/signup');
  assert.equal(resolveDemoSignupUrl('https://myhisabiq.com/signup'), 'https://myhisabiq.com/signup');
  assert.equal(resolveDemoSignupUrl('/signup'), '/signup');
  assert.equal(resolveDemoSignupUrl('javascript:alert(1)'), 'https://pos.myhisabiq.com/signup');
  assert.equal(resolveDemoSignupUrl('http://insecure.example/signup'), 'https://pos.myhisabiq.com/signup');
  assert.equal(resolveDemoSignupUrl('//evil.example/signup'), 'https://pos.myhisabiq.com/signup');

  const backing = new Map([
    ['hisabiq-theme', 'dark'],
    ['hisabiq:personal', '{"language":"Bangla"}'],
    ['hisabiq.dashboard.layout.v1', '[]'],
    ['hisabiq-settings:t1', '{}'],
    ['unrelated-browser-key', 'keep-me'],
  ]);
  const mockStorage = {
    get length() { return backing.size; },
    key(index) { return Array.from(backing.keys())[index] ?? null; },
    getItem(k) { return backing.get(k) ?? null; },
    setItem(k, v) { backing.set(k, String(v)); },
    removeItem(k) { backing.delete(k); },
    clear() { backing.clear(); },
  };

  assert.equal(clearDemoBrowserStorage(mockStorage), 4);
  assert.equal(backing.size, 1);
  assert.equal(backing.get('unrelated-browser-key'), 'keep-me');

  backing.set('hisabiq-test', '1');
  let reloaded = false;
  const cleared = resetDemoSandbox({
    storage: mockStorage,
    reload: () => { reloaded = true; },
  });
  assert.equal(cleared, 1);
  assert.equal(reloaded, true);
  assert.equal(backing.has('hisabiq-test'), false);

  // Server-injected meta lock parses Bangla & English shop names cleanly
  const rawPayload = JSON.stringify({
    locked: true,
    category: 'pharmacy',
    shopName: 'শিফা ফার্মেসি',
    ownerName: 'Dr. Kamal',
    gmailMasked: 'k***l@gmail.com',
    mobileMasked: '017****4567',
    expiresAtMs: Date.now() + 60_000,
  });
  const encoded = Buffer.from(rawPayload, 'utf8').toString('base64');
  const fakeDoc = {
    querySelector(sel) {
      if (sel !== 'meta[name="hisabiq-demo-session"]') return null;
      return { getAttribute: (name) => (name === 'content' ? encoded : null) };
    },
  };
  const parsedMeta = readLockedDemoSessionFromMeta(fakeDoc);
  assert.equal(parsedMeta?.locked, true);
  assert.equal(parsedMeta?.category, 'pharmacy');
  assert.equal(parsedMeta?.shopName, 'শিফা ফার্মেসি');
  assert.equal(parsedMeta?.gmailMasked, 'k***l@gmail.com');

  // Once locked to pharmacy, client-side attempts to switch to tiles are ignored
  saveDemoShopProfile({ category: 'pharmacy', shopName: 'Shifa', locked: true, gmailMasked: 'k***l@gmail.com' }, mockStorage);
  saveDemoShopProfile({ category: 'tiles', shopName: 'Tampered' }, mockStorage);
  assert.equal(readDemoShopProfile(mockStorage)?.category, 'pharmacy');
  assert.equal(readDemoShopProfile(mockStorage)?.locked, true);
});

test('Gated Demo Worker: blocks unauthenticated ERP/assets, enforces Gmail OTP + BD mobile + single-category lock, and fails closed on /api/*', async () => {
  const { default: demoWorker } = await import('../src/demo-preview-worker.js');

  const sqlite = new DatabaseSync(':memory:');
  const demoDb = createRealD1Adapter(sqlite);
  try {
    const mockAssets = {
      async fetch(req) {
        const url = new URL(req.url);
        if (url.pathname === '/index.html' || url.pathname === '/') {
          return new Response('<!doctype html><html><head><title>HisabIQ</title></head><body>HisabIQ React App</body></html>', {
            status: 200,
            headers: { 'Content-Type': 'text/html; charset=utf-8' },
          });
        }
        if (url.pathname === '/assets/index-demo123.js') {
          return new Response('console.log("hisabiq-erp");', {
            status: 200,
            headers: { 'Content-Type': 'application/javascript; charset=utf-8' },
          });
        }
        return new Response('Not found', { status: 404 });
      },
    };

    let lastSentOtp = '';
    const sentEmails = [];
    const env = {
      ASSETS: mockAssets,
      DEMO_DB: demoDb,
      EMAIL_PROVIDER: 'resend',
      EMAIL_FROM: 'noreply@myhisabiq.com',
      EMAIL_FROM_NAME: 'HisabIQ Demo',
      RESEND_API_KEY: 're_test_demo_secret_key_999',
      DEMO_OTP_LIMITER: { limit: async () => ({ success: true }) },
      __EMAIL_FETCH_IMPL: async (_url, init) => {
        const body = JSON.parse(String(init.body));
        sentEmails.push(body);
        const match = /Verification code:\s*([0-9]{6})/.exec(body.text || '');
        if (match) lastSentOtp = match[1];
        return new Response(JSON.stringify({ id: `demo_email_${sentEmails.length}` }), { status: 200 });
      },
    };

    // 1. All /api/* calls fail closed with 403 and no-store
    for (const path of ['/api/owner/dashboard', '/api/owner/catalog', '/api/owner/auth/session', '/api']) {
      const res = await demoWorker.fetch(new Request(`https://demo.myhisabiq.com${path}`), env);
      assert.equal(res.status, 403, `Expected 403 for ${path}`);
      assert.equal(res.headers.get('Cache-Control'), 'no-store');
      const body = await res.json();
      assert.equal(body.ok, false);
      assert.equal(body.error, 'DEMO_MODE_READ_ONLY_API');
    }

    // 2. Unauthenticated GET / serves standalone OTP Gate HTML (NEVER React ERP bundle)
    const gateRes = await demoWorker.fetch(new Request('https://demo.myhisabiq.com/'), env);
    assert.equal(gateRes.status, 200);
    assert.equal(gateRes.headers.get('Cache-Control'), 'no-store');
    assert.equal(gateRes.headers.get('X-Frame-Options'), 'DENY');
    const gateHtml = await gateRes.text();
    assert.match(gateHtml, /data-demo-access-gate="true"/);
    assert.doesNotMatch(gateHtml, /HisabIQ React App/);

    // 3. Unauthenticated GET /assets/* fails closed with 401 so competitors cannot scrape JS
    const blockedJs = await demoWorker.fetch(new Request('https://demo.myhisabiq.com/assets/index-demo123.js'), env);
    assert.equal(blockedJs.status, 401);
    assert.equal((await blockedJs.json()).error, 'DEMO_AUTH_REQUIRED');

    // 4. Reject invalid BD mobile, +alias Gmail, and honeypot bots
    const badMobile = await demoWorker.fetch(
      new Request('https://demo.myhisabiq.com/demo-auth/otp/send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'https://demo.myhisabiq.com' },
        body: JSON.stringify({
          gmail: 'visitor@gmail.com',
          mobile: '123456',
          category: 'tiles',
          shopName: 'Padma Tiles',
        }),
      }),
      env,
    );
    assert.equal(badMobile.status, 400);

    const aliasGmail = await demoWorker.fetch(
      new Request('https://demo.myhisabiq.com/demo-auth/otp/send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'https://demo.myhisabiq.com' },
        body: JSON.stringify({
          gmail: 'visitor+copy@gmail.com',
          mobile: '01711223344',
          category: 'tiles',
          shopName: 'Padma Tiles',
        }),
      }),
      env,
    );
    assert.equal(aliasGmail.status, 400);

    // 5. Valid Gmail + BD mobile (Bangla digits accepted!) sends 6-digit OTP email
    const sendRes = await demoWorker.fetch(
      new Request('https://demo.myhisabiq.com/demo-auth/otp/send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'https://demo.myhisabiq.com' },
        body: JSON.stringify({
          gmail: 'real.buyer@gmail.com',
          mobile: '০১৭১১-২২৩৩৪৪',
          category: 'tiles',
          shopName: 'Padma Tiles Gallery',
          ownerName: 'Karim',
        }),
      }),
      env,
    );
    assert.equal(sendRes.status, 200);
    const sendBody = await sendRes.json();
    assert.equal(sendBody.ok, true);
    assert.equal(sendBody.category, 'tiles');
    assert.match(lastSentOtp, /^[0-9]{6}$/);
    assert.equal(sentEmails.length, 1);

    // 6. Wrong OTP is rejected with 401
    const wrongVerify = await demoWorker.fetch(
      new Request('https://demo.myhisabiq.com/demo-auth/otp/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'https://demo.myhisabiq.com' },
        body: JSON.stringify({
          challengeToken: sendBody.challengeToken,
          otpCode: lastSentOtp === '000000' ? '111111' : '000000',
          gmail: 'real.buyer@gmail.com',
          mobile: '01711223344',
        }),
      }),
      env,
    );
    assert.equal(wrongVerify.status, 401);

    // 7. Correct OTP verifies, sets HttpOnly cookie, and locks visitor to 'tiles'
    const okVerify = await demoWorker.fetch(
      new Request('https://demo.myhisabiq.com/demo-auth/otp/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'https://demo.myhisabiq.com' },
        body: JSON.stringify({
          challengeToken: sendBody.challengeToken,
          otpCode: lastSentOtp,
          gmail: 'real.buyer@gmail.com',
          mobile: '01711223344',
        }),
      }),
      env,
    );
    assert.equal(okVerify.status, 200);
    const setCookie = okVerify.headers.get('Set-Cookie') || '';
    assert.match(setCookie, /__Host-hisabiq-demo-session=/);
    assert.match(setCookie, /HttpOnly/);
    assert.match(setCookie, /Secure/);
    const cookiePair = setCookie.split(';')[0];

    // 8. Verified cookie unlocks React ERP HTML with injected locked meta tag & private-cached JS assets
    const appRes = await demoWorker.fetch(
      new Request('https://demo.myhisabiq.com/?demo=pharmacy', { headers: { Cookie: cookiePair } }),
      env,
    );
    assert.equal(appRes.status, 200);
    const appHtml = await appRes.text();
    assert.match(appHtml, /HisabIQ React App/);
    assert.match(appHtml, /<meta name="hisabiq-demo-session" content="/);
    const metaMatch = /<meta name="hisabiq-demo-session" content="([^"]+)"/.exec(appHtml);
    assert.ok(metaMatch);
    const metaDecoded = JSON.parse(Buffer.from(metaMatch[1], 'base64').toString('utf8'));
    assert.equal(metaDecoded.locked, true);
    assert.equal(metaDecoded.category, 'tiles', 'URL ?demo=pharmacy must NEVER override locked session category');
    assert.equal(metaDecoded.shopName, 'Padma Tiles Gallery');

    const assetRes = await demoWorker.fetch(
      new Request('https://demo.myhisabiq.com/assets/index-demo123.js', { headers: { Cookie: cookiePair } }),
      env,
    );
    assert.equal(assetRes.status, 200);
    assert.match(assetRes.headers.get('Cache-Control') || '', /private/);

    // 9. Competitor trying to access a second category using dot-variant Gmail OR same BD mobile is blocked with 403!
    const hopGmail = await demoWorker.fetch(
      new Request('https://demo.myhisabiq.com/demo-auth/otp/send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'https://demo.myhisabiq.com' },
        body: JSON.stringify({
          gmail: 'r.e.a.l.buyer@gmail.com',
          mobile: '01899887766',
          category: 'pharmacy',
          shopName: 'Copycat Pharma',
        }),
      }),
      env,
    );
    assert.equal(hopGmail.status, 403);
    assert.equal((await hopGmail.json()).error, 'DEMO_CATEGORY_LOCKED');

    const hopMobile = await demoWorker.fetch(
      new Request('https://demo.myhisabiq.com/demo-auth/otp/send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'https://demo.myhisabiq.com' },
        body: JSON.stringify({
          gmail: 'another.person@gmail.com',
          mobile: '01711223344',
          category: 'fabric',
          shopName: 'Copycat Cloth',
        }),
      }),
      env,
    );
    assert.equal(hopMobile.status, 403);
    assert.equal((await hopMobile.json()).error, 'DEMO_CATEGORY_LOCKED');

    // 10. Non-GET/HEAD on root rejected with 405
    const postRoot = await demoWorker.fetch(new Request('https://demo.myhisabiq.com/', { method: 'POST' }), env);
    assert.equal(postRoot.status, 405);
  } finally {
    sqlite.close();
  }
});

test('wrangler.demo.jsonc & validateDemoWorkerConfig bind isolated hisabiq-demo-leads DEMO_DB and reject production D1s or secrets', async () => {
  const { validateDemoWorkerConfig } = await import('../scripts/build-hisabiq-demo.mjs');
  const demoCfg = JSON.parse(
    readFileSync(new URL('../wrangler.demo.jsonc', import.meta.url), 'utf8'),
  );
  assert.equal(validateDemoWorkerConfig(demoCfg), true);
  assert.equal(Array.isArray(demoCfg.d1_databases), true);
  assert.equal(demoCfg.d1_databases.length, 1);
  assert.equal(demoCfg.d1_databases[0].binding, 'DEMO_DB');
  assert.equal(demoCfg.d1_databases[0].database_name, 'hisabiq-demo-leads');
  assert.equal(demoCfg.d1_databases[0].database_id, '673911bb-afcc-4255-9552-864e584d32d9');

  // Production D1 bindings MUST fail closed
  assert.throws(() => validateDemoWorkerConfig({
    ...demoCfg,
    d1_databases: [{ binding: 'CONTROL_DB', database_name: 'shererp-admin-control-v2', database_id: 'y' }],
  }), /never bind production Control or Shop D1/);

  assert.throws(() => validateDemoWorkerConfig({
    ...demoCfg,
    d1_databases: [{ binding: 'DEMO_DB', database_name: 'shererp-shop-001', database_id: 'y' }],
  }), /never bind production Control or Shop D1/);

  // Isolated DEMO_DB is permitted
  assert.equal(validateDemoWorkerConfig({
    ...demoCfg,
    d1_databases: [{ binding: 'DEMO_DB', database_name: 'hisabiq-demo-leads', database_id: '11111111-1111-4111-8111-111111111111' }],
  }), true);

  // Plaintext secrets in vars MUST fail closed
  assert.throws(() => validateDemoWorkerConfig({
    ...demoCfg,
    vars: { ...demoCfg.vars, RESEND_API_KEY: 're_nope' },
  }), /Unexpected demo var field/);

  assert.throws(() => validateDemoWorkerConfig({
    ...demoCfg,
    main: 'src/m03-owner-redemption-worker.js',
  }), /Unexpected demo Worker entry point/);
});

test('DEMO_DB migration 0001_demo_access_leads.sql is idempotent and enforces 60s cooldown, 5/24h cap & permanent category lock', async () => {
  const {
    DEMO_OTP_COOLDOWN_MS,
    DEMO_OTP_MAX_PER_DAY,
    issueDemoChallenge,
    verifyDemoChallenge,
  } = await import('../src/auth/demo-access-gate.ts');

  const migrationSql = readFileSync(
    new URL('../staging-migrations/demo-leads/0001_demo_access_leads.sql', import.meta.url),
    'utf8',
  );
  const sqlite = new DatabaseSync(':memory:');
  try {
    // Apply twice to guarantee idempotency
    sqlite.exec(migrationSql);
    sqlite.exec(migrationSql);
    const demoDb = createRealD1Adapter(sqlite);
    const env = {
      DEMO_DB: demoDb,
      DEMO_SESSION_SECRET: 'test-demo-signing-secret-0123456789',
    };

    const t0 = 1_765_000_000_000;
    const first = await issueDemoChallenge(env, {
      gmail: 'shop.lead@gmail.com',
      mobile: '01712345678',
      category: 'hardware',
      shopName: 'Dhaka Hardware',
      ownerName: 'Karim',
      nowMs: t0,
    });
    assert.equal(first.ok, true);

    // 1. Immediate resend using dot-variant Gmail hits 60s cooldown
    const tooFast = await issueDemoChallenge(env, {
      gmail: 'shoplead@gmail.com',
      mobile: '01712345678',
      category: 'hardware',
      shopName: 'Dhaka Hardware',
      nowMs: t0 + 15_000,
    });
    assert.equal(tooFast.ok, false);
    assert.equal(tooFast.status, 429);
    assert.equal(tooFast.code, 'OTP_COOLDOWN');
    assert.equal(tooFast.retryAfterSeconds, 45);

    // 2. Verify first challenge -> permanently records lead locked to 'hardware'
    const verified = await verifyDemoChallenge(env, {
      challengeToken: first.challengeToken,
      otpCode: first.otpCode,
      gmail: 'shop.lead@gmail.com',
      mobile: '01712345678',
      nowMs: t0 + 20_000,
    });
    assert.equal(verified.ok, true);
    assert.equal(verified.session.category, 'hardware');

    // 3. Single-use OTP replay fails closed
    const replay = await verifyDemoChallenge(env, {
      challengeToken: first.challengeToken,
      otpCode: first.otpCode,
      gmail: 'shop.lead@gmail.com',
      mobile: '01712345678',
      nowMs: t0 + 21_000,
    });
    assert.equal(replay.ok, false);
    assert.equal(replay.status, 401);

    // 4. Same Gmail (dot-variant) or same BD mobile cannot switch to another category
    const switchByGmail = await issueDemoChallenge(env, {
      gmail: 's.h.o.p.lead@gmail.com',
      mobile: '01899998888',
      category: 'tiles',
      shopName: 'Other Tiles',
      nowMs: t0 + DEMO_OTP_COOLDOWN_MS + 5_000,
    });
    assert.equal(switchByGmail.ok, false);
    assert.equal(switchByGmail.status, 403);
    assert.equal(switchByGmail.code, 'DEMO_CATEGORY_LOCKED');
    assert.equal(switchByGmail.lockedCategory, 'hardware');

    const switchByMobile = await issueDemoChallenge(env, {
      gmail: 'new.person@gmail.com',
      mobile: '+8801712345678',
      category: 'pharmacy',
      shopName: 'Other Pharma',
      nowMs: t0 + DEMO_OTP_COOLDOWN_MS + 5_000,
    });
    assert.equal(switchByMobile.ok, false);
    assert.equal(switchByMobile.status, 403);
    assert.equal(switchByMobile.code, 'DEMO_CATEGORY_LOCKED');
    assert.equal(switchByMobile.lockedCategory, 'hardware');

    // 5. Same category re-entry works up to 5 codes/24h, increments visit_count, and 6th code hits daily cap
    let lastValid = first;
    for (let i = 1; i < DEMO_OTP_MAX_PER_DAY; i += 1) {
      const next = await issueDemoChallenge(env, {
        gmail: 'shoplead@gmail.com',
        mobile: '01712345678',
        category: 'hardware',
        shopName: 'Dhaka Hardware',
        nowMs: t0 + i * (DEMO_OTP_COOLDOWN_MS + 5_000),
      });
      assert.equal(next.ok, true, `re-entry code #${i + 1} should succeed`);
      lastValid = next;
    }

    const dailyCapped = await issueDemoChallenge(env, {
      gmail: 'shop.lead@gmail.com',
      mobile: '01712345678',
      category: 'hardware',
      shopName: 'Dhaka Hardware',
      nowMs: t0 + DEMO_OTP_MAX_PER_DAY * (DEMO_OTP_COOLDOWN_MS + 5_000),
    });
    assert.equal(dailyCapped.ok, false);
    assert.equal(dailyCapped.status, 429);
    assert.equal(dailyCapped.code, 'OTP_DAILY_LIMIT');

    // Re-verifying increments visit_count to 2 in demo_access_leads
    const reVerified = await verifyDemoChallenge(env, {
      challengeToken: lastValid.challengeToken,
      otpCode: lastValid.otpCode,
      gmail: 'shoplead@gmail.com',
      mobile: '01712345678',
      nowMs: t0 + (DEMO_OTP_MAX_PER_DAY - 1) * (DEMO_OTP_COOLDOWN_MS + 5_000) + 5_000,
    });
    assert.equal(reVerified.ok, true);
    const leadRow = sqlite.prepare('SELECT locked_category, visit_count FROM demo_access_leads WHERE canonical_gmail = ?').get('shoplead@gmail.com');
    assert.equal(leadRow.locked_category, 'hardware');
    assert.equal(leadRow.visit_count, 2);
  } finally {
    sqlite.close();
  }
});

test('App.tsx, Sidebar, TopBar & DemoModeBanner enforce locked single-category UI and hide Brand Guide in demo and main ERP', () => {
  const appSrc = readFileSync(
    new URL('../frontend/hisabiq-ui/src/App.tsx', import.meta.url),
    'utf8',
  );
  assert.match(appSrc, /import \{ DemoModeBanner \} from '\.\/components\/layout\/DemoModeBanner';/);
  assert.match(appSrc, /integrationMode === 'preview' && <DemoModeBanner \/>/);
  assert.match(appSrc, /readLockedDemoSessionFromMeta/);
  assert.doesNotMatch(appSrc, /path="\/saas"/, 'Admin /saas routes must not be mounted in merchant App.tsx');
  assert.match(appSrc, /path="\/design-system" element=\{<Navigate to="\/app\/dashboard" replace \/>\}/);
  assert.doesNotMatch(appSrc, /BrandGuide/, 'Brand Guide must not be mounted in demo or main ERP');

  const sidebarSrc = readFileSync(
    new URL('../frontend/hisabiq-ui/src/components/layout/Sidebar.tsx', import.meta.url),
    'utf8',
  );
  assert.doesNotMatch(sidebarSrc, /\/design-system|Brand guide/, 'Sidebar must hide Brand Guide in demo and main ERP');

  const topBarSrc = readFileSync(
    new URL('../frontend/hisabiq-ui/src/components/layout/TopBar.tsx', import.meta.url),
    'utf8',
  );
  assert.doesNotMatch(topBarSrc, /\/design-system|Brand guide/, 'TopBar menu must hide Brand Guide in demo and main ERP');

  const bannerSrc = readFileSync(
    new URL('../frontend/hisabiq-ui/src/components/layout/DemoModeBanner.tsx', import.meta.url),
    'utf8',
  );
  assert.match(bannerSrc, /data-demo-banner/);
  assert.match(bannerSrc, /data-print-hide/);
  assert.match(bannerSrc, /data-demo-locked-category/);
  assert.match(bannerSrc, /data-demo-logout-btn/);
  assert.doesNotMatch(bannerSrc, /data-demo-category-select/, 'Category switcher dropdown must be removed to enforce single-category lock');
});

test('Demo gate & Public Signup share HisabIQ Brand Guide split-card and 3-step progressive UX (Contact -> Shop -> 6-slot OTP)', async () => {
  const { renderDemoAccessGateHtml } = await import('../src/ui/demo-access-gate-page.ts');
  const { renderPublicSignupHtml } = await import('../src/ui/public-signup-page.ts');

  const demoHtml = renderDemoAccessGateHtml();
  const signupHtml = renderPublicSignupHtml();

  for (const [label, html] of [['demo', demoHtml], ['signup', signupHtml]]) {
    assert.match(html, /class="auth-brand"/, `${label} must use HisabIQ Brand Guide split-card`);
    assert.match(html, /class="auth-ledger"/, `${label} must include ledger backdrop`);
    assert.match(html, /সহজ হিসাব/, `${label} must include Bangla brand tagline`);
    assert.match(html, /Hisab<span class="brand-iq">IQ<\/span>/, `${label} must include HisabIQ wordmark`);
    assert.match(html, /class="bd-phone-prefix"[^>]*>\+880</, `${label} must include +880 BD phone prefix`);
    assert.match(html, /class="lang-switch"/, `${label} must include EN/Bangla switcher`);
    assert.match(html, /class="pin-slots"/, `${label} must include 6-slot OTP input`);
    assert.match(html, /data-step-indicator="1"/, `${label} must start on Step 1`);
  }

  // Demo gate progressive 3-step structure: Step 1 visible, Step 2 (category) & Step 3 (OTP) hidden initially
  assert.match(demoHtml, /id="gate-step-1"[^>]*data-gate-step="1">/);
  assert.match(demoHtml, /id="gate-step-2"[^>]*data-gate-step="2"\s+hidden>/);
  assert.match(demoHtml, /id="gate-step-3"[^>]*data-gate-step="3"\s+hidden>/);

  // Public signup progressive 3-step structure: Step 1 visible, Step 2 (shop/category) & Step 3 (OTP) hidden initially
  assert.match(signupHtml, /id="signup-step-1"[^>]*data-signup-step="1">/);
  assert.match(signupHtml, /id="signup-step-2"[^>]*data-signup-step="2"\s+hidden>/);
  assert.match(signupHtml, /id="signup-otp-wrap"[^>]*data-signup-step="3"\s+hidden>/);
});
