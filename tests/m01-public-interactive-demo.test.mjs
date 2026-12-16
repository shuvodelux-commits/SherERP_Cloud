import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

test('Demo sandbox helpers: resolveDemoSignupUrl validates safe URLs and resetDemoSandbox clears only hisabiq keys', async () => {
  const {
    DEFAULT_DEMO_SIGNUP_URL,
    resolveDemoSignupUrl,
    clearDemoBrowserStorage,
    resetDemoSandbox,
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
});

test('Public demo Worker fails closed on /api/*, enforces security headers, and serves SPA assets with zero D1 access', async () => {
  const { default: demoWorker } = await import('../src/demo-preview-worker.js');

  const mockAssets = {
    async fetch(req) {
      const url = new URL(req.url);
      if (url.pathname === '/index.html' || url.pathname === '/') {
        return new Response('<!doctype html><html><body>HisabIQ Demo</body></html>', {
          status: 200,
          headers: { 'Content-Type': 'text/html; charset=utf-8' },
        });
      }
      if (url.pathname === '/assets/index-demo123.js') {
        return new Response('console.log("demo");', {
          status: 200,
          headers: { 'Content-Type': 'application/javascript; charset=utf-8' },
        });
      }
      return new Response('Not found', { status: 404 });
    },
  };

  // 1. All /api/* calls fail closed with 403 and no-store
  for (const path of ['/api/owner/dashboard', '/api/owner/catalog', '/api/owner/auth/session', '/api']) {
    const res = await demoWorker.fetch(new Request(`https://demo.myhisabiq.com${path}`), { ASSETS: mockAssets });
    assert.equal(res.status, 403, `Expected 403 for ${path}`);
    assert.equal(res.headers.get('Cache-Control'), 'no-store');
    assert.equal(res.headers.get('X-Content-Type-Options'), 'nosniff');
    const body = await res.json();
    assert.equal(body.ok, false);
    assert.equal(body.error, 'DEMO_MODE_READ_ONLY_API');
  }

  // 2. Non-GET/HEAD methods are rejected with 405
  const postRes = await demoWorker.fetch(
    new Request('https://demo.myhisabiq.com/', { method: 'POST' }),
    { ASSETS: mockAssets },
  );
  assert.equal(postRes.status, 405);

  // 3. Root HTML serves 200 with strict CSP, no-store & anti-framing headers
  const htmlRes = await demoWorker.fetch(
    new Request('https://demo.myhisabiq.com/'),
    { ASSETS: mockAssets },
  );
  assert.equal(htmlRes.status, 200);
  assert.equal(htmlRes.headers.get('Cache-Control'), 'no-store');
  assert.equal(htmlRes.headers.get('X-Frame-Options'), 'DENY');
  assert.equal(htmlRes.headers.get('X-Content-Type-Options'), 'nosniff');
  assert.match(htmlRes.headers.get('Content-Security-Policy') || '', /frame-ancestors 'none'/);
  assert.match(await htmlRes.text(), /HisabIQ Demo/);

  // 4. SPA deep path falls back cleanly to /index.html
  const spaRes = await demoWorker.fetch(
    new Request('https://demo.myhisabiq.com/app/pos'),
    { ASSETS: mockAssets },
  );
  assert.equal(spaRes.status, 200);
  assert.match(await spaRes.text(), /HisabIQ Demo/);

  // 5. Hashed /assets/* get immutable cache headers
  const assetRes = await demoWorker.fetch(
    new Request('https://demo.myhisabiq.com/assets/index-demo123.js'),
    { ASSETS: mockAssets },
  );
  assert.equal(assetRes.status, 200);
  assert.match(assetRes.headers.get('Cache-Control') || '', /immutable/);
});

test('wrangler.demo.jsonc & validateDemoWorkerConfig enforce zero D1, zero KV, and zero secrets', async () => {
  const { validateDemoWorkerConfig } = await import('../scripts/build-hisabiq-demo.mjs');
  const demoCfg = JSON.parse(
    readFileSync(new URL('../wrangler.demo.jsonc', import.meta.url), 'utf8'),
  );
  assert.equal(validateDemoWorkerConfig(demoCfg), true);

  assert.throws(() => validateDemoWorkerConfig({
    ...demoCfg,
    d1_databases: [{ binding: 'CONTROL_DB', database_name: 'x', database_id: 'y' }],
  }), /Unexpected demo config field/);

  assert.throws(() => validateDemoWorkerConfig({
    ...demoCfg,
    vars: { SECRET: 'nope' },
  }), /Unexpected demo config field/);

  assert.throws(() => validateDemoWorkerConfig({
    ...demoCfg,
    main: 'src/m03-owner-redemption-worker.js',
  }), /Unexpected demo Worker entry point/);
});

test('App.tsx mounts DemoModeBanner strictly in preview mode and banner stays hidden on print', () => {
  const appSrc = readFileSync(
    new URL('../frontend/hisabiq-ui/src/App.tsx', import.meta.url),
    'utf8',
  );
  assert.match(appSrc, /import \{ DemoModeBanner \} from '\.\/components\/layout\/DemoModeBanner';/);
  assert.match(appSrc, /integrationMode === 'preview' && <DemoModeBanner \/>/);

  const bannerSrc = readFileSync(
    new URL('../frontend/hisabiq-ui/src/components/layout/DemoModeBanner.tsx', import.meta.url),
    'utf8',
  );
  assert.match(bannerSrc, /data-demo-banner/);
  assert.match(bannerSrc, /data-print-hide/);
  assert.match(bannerSrc, /resetDemoSandbox/);
  assert.match(bannerSrc, /resolveDemoSignupUrl/);
});
