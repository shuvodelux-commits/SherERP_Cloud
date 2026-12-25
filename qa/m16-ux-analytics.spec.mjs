/**
 * M16-W2: Privacy-First UX Analytics Unit + Static Isolation + Playwright Privacy QA Suite.
 *
 * Run unit + static isolation checks anywhere (no browser required):
 *   TZ=UTC node --test qa/m16-ux-analytics.spec.mjs
 *
 * Run full Playwright Chromium privacy & responsive QA (after `npm run build:hisabiq-ui`
 * and `npm run build:admin-frontend` on a machine with Chromium):
 *   M16_RUN_PLAYWRIGHT=1 TZ=UTC node --test qa/m16-ux-analytics.spec.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  UX_CONFIG_META_NAME,
  UX_OPT_OUT_STORAGE_KEY,
  isUxAnalyticsOptedOut,
  readUxAnalyticsRuntimeConfig,
  setUxAnalyticsOptOut,
} from '../frontend/hisabiq-ui/src/analytics/uxConfig.ts';
import {
  ALLOWED_UX_EVENTS,
  buildOwnerDistinctId,
  containsForbiddenPiiValue,
  getOrCreateDemoDistinctId,
  sanitizeUxRoutePath,
  scrubUxEvent,
  scrubUxProperties,
} from '../frontend/hisabiq-ui/src/analytics/piiScrubber.ts';
import {
  CLARITY_SCRIPT_ID,
  CLARITY_TAG_BASE_URL,
  loadClarity,
  setClarityConsent,
} from '../frontend/hisabiq-ui/src/analytics/clarityLoader.ts';
import {
  POSTHOG_FLAGS_SESSION_KEY,
  createPosthogClient,
} from '../frontend/hisabiq-ui/src/analytics/posthogClient.ts';

const VALID_CLARITY_ID = 'p8x9k2m1ab';
const VALID_POSTHOG_KEY = 'phc_TestPublicKey_0123456789abcdef';
const PERSONAL_POSTHOG_KEY = 'phx_SecretPersonalKey_9999999999';
const US_HOST = 'https://us.i.posthog.com';
const EU_HOST = 'https://eu.i.posthog.com';

function createMemoryStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)); },
    removeItem: (k) => { map.delete(k); },
    _map: map,
  };
}

function encodeMeta(obj) {
  return Buffer.from(JSON.stringify(obj), 'utf8').toString('base64');
}

function makeMetaDoc(obj) {
  const content = obj === null ? null : encodeMeta(obj);
  return {
    querySelector(sel) {
      if (sel !== `meta[name="${UX_CONFIG_META_NAME}"]` || content === null) return null;
      return { getAttribute: (name) => (name === 'content' ? content : null) };
    },
  };
}

function listFilesRecursive(dir) {
  const out = [];
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) {
      out.push(...listFilesRecursive(full));
    } else if (st.isFile()) {
      out.push(full);
    }
  }
  return out;
}

test('M16-W2 uxConfig: validates locked meta DTO, rejects phx_ & invalid hosts, respects DNT, opt-out & admin isolation', () => {
  const storage = createMemoryStorage();
  const validDto = {
    v: 1,
    enabled: true,
    surface: 'owner_erp',
    clarityProjectId: VALID_CLARITY_ID,
    posthogKey: VALID_POSTHOG_KEY,
    posthogHost: EU_HOST,
    strictMasking: true,
    posthogReplayDisabled: true,
  };

  const parsed = readUxAnalyticsRuntimeConfig({
    doc: makeMetaDoc(validDto),
    storage,
    nav: { doNotTrack: null },
    loc: { pathname: '/hisabiq', hash: '#/pos' },
  });
  assert.deepEqual(parsed, validDto);

  // Absent meta -> null
  assert.equal(readUxAnalyticsRuntimeConfig({ doc: makeMetaDoc(null), storage }), null);

  // Admin Control Center paths ALWAYS fail closed -> null
  assert.equal(
    readUxAnalyticsRuntimeConfig({
      doc: makeMetaDoc(validDto),
      storage,
      loc: { pathname: '/control', hash: '' },
    }),
    null,
  );
  assert.equal(
    readUxAnalyticsRuntimeConfig({
      doc: makeMetaDoc(validDto),
      storage,
      loc: { pathname: '/hisabiq', hash: '#/saas/crm' },
    }),
    null,
  );

  // Rejects phx_ personal key & evil host
  assert.equal(
    readUxAnalyticsRuntimeConfig({
      doc: makeMetaDoc({ ...validDto, clarityProjectId: null, posthogKey: PERSONAL_POSTHOG_KEY }),
      storage,
    }),
    null,
  );
  assert.equal(
    readUxAnalyticsRuntimeConfig({
      doc: makeMetaDoc({ ...validDto, posthogHost: ['https://', 'evil', '.example'].join('') }),
      storage,
    }),
    null,
  );

  // Browser Do-Not-Track -> null
  assert.equal(
    readUxAnalyticsRuntimeConfig({
      doc: makeMetaDoc(validDto),
      storage,
      nav: { doNotTrack: '1' },
    }),
    null,
  );

  // Local opt-out toggle backed by hisabiq:ux-analytics-opt-out
  assert.equal(isUxAnalyticsOptedOut(storage), false);
  setUxAnalyticsOptOut(true, storage);
  assert.equal(storage.getItem(UX_OPT_OUT_STORAGE_KEY), '1');
  assert.equal(isUxAnalyticsOptedOut(storage), true);
  assert.equal(
    readUxAnalyticsRuntimeConfig({ doc: makeMetaDoc(validDto), storage, nav: { doNotTrack: null } }),
    null,
  );
  setUxAnalyticsOptOut(false, storage);
  assert.equal(isUxAnalyticsOptedOut(storage), false);
  assert.deepEqual(
    readUxAnalyticsRuntimeConfig({ doc: makeMetaDoc(validDto), storage, nav: { doNotTrack: null } }),
    validDto,
  );
});

test('M16-W2 piiScrubber: enforces 15-event allowlist, strips forbidden keys/values, sanitizes routes & hashes distinct_id', async () => {
  assert.equal(ALLOWED_UX_EVENTS.length, 15);
  assert.equal(scrubUxEvent('unlisted_custom_event', { route: '/pos' }), null);
  assert.equal(scrubUxEvent('$autocapture', { route: '/pos' }), null);

  const scrubbed = scrubUxEvent('pos_checkout_completed', {
    durationMs: 1450,
    itemCount: 3,
    paymentMethod: 'cash',
    // All forbidden PII / financial fields below MUST be stripped:
    amount: 5000,
    total: 5000,
    grandTotal: 5000,
    balance: 1200,
    dueAmount: 800,
    gmail: 'owner@gmail.com',
    customerName: 'Karim Enterprise',
    mobile: '01711223344',
    phone: '+8801812345678',
    pin: '1234',
    otp: '654321',
    note: 'Secret invoice note',
    // Safe-looking key carrying PII value MUST ALSO be stripped:
    paymentTag: 'buyer@gmail.com',
    channelHint: 'Call 01711-223344 now',
    banglaHint: 'ফোন ০১৭১১২২৩৩৪৪',
    tooLong: 'x'.repeat(81),
    nestedObj: { leaked: true },
  });

  assert.deepEqual(scrubbed, {
    event: 'pos_checkout_completed',
    properties: {
      durationMs: 1450,
      itemCount: 3,
      paymentMethod: 'cash',
    },
  });

  assert.equal(containsForbiddenPiiValue('safe-label'), false);
  assert.equal(containsForbiddenPiiValue('user@gmail.com'), true);
  assert.equal(containsForbiddenPiiValue('01912345678'), true);
  assert.equal(containsForbiddenPiiValue('+8801712345678'), true);
  assert.equal(containsForbiddenPiiValue('০১৮১২৩৪৫৬৭৮'), true);
  assert.equal(containsForbiddenPiiValue('a'.repeat(81)), true);
  assert.deepEqual(scrubUxProperties({ ok: true, count: Number.NaN }), { ok: true });

  // Route sanitizer removes query strings, UUIDs, numeric IDs, and invoice codes
  assert.equal(sanitizeUxRoutePath('#/pos?customer=Karim'), '/pos');
  assert.equal(sanitizeUxRoutePath('/parties/11111111-1111-4111-8111-111111111111'), '/parties/:id');
  assert.equal(sanitizeUxRoutePath('/sales/INV-000123'), '/sales/:id');

  // Owner distinct_id is deterministic SHA-256 ux_<24 hex> with zero raw shopId/role leakage
  const id1 = await buildOwnerDistinctId('11111111-1111-4111-8111-111111111111', 'Owner');
  const id2 = await buildOwnerDistinctId('11111111-1111-4111-8111-111111111111', 'owner');
  const id3 = await buildOwnerDistinctId('22222222-2222-4222-8222-222222222222', 'owner');
  assert.match(id1, /^ux_[0-9a-f]{24}$/);
  assert.equal(id1, id2);
  assert.notEqual(id1, id3);
  assert.equal(id1.includes('11111111'), false);

  // Demo distinct_id is ephemeral per tab in sessionStorage
  const sessionStore = createMemoryStorage();
  const demo1 = getOrCreateDemoDistinctId(sessionStore);
  const demo2 = getOrCreateDemoDistinctId(sessionStore);
  assert.match(demo1, /^demo_[a-zA-Z0-9-]{8,64}$/);
  assert.equal(demo1, demo2);
});

test('M16-W2 clarityLoader: idempotent injection, non-PII tags only, admin & opt-out blocked, consent revoke works', () => {
  const appended = [];
  const doc = {
    getElementById: (id) => appended.find((s) => s.id === id) ?? null,
    querySelector: (sel) => appended.find((s) => sel.includes(s.src)) ?? null,
    createElement: () => ({ id: '', async: false, src: '', referrerPolicy: '' }),
    head: { appendChild: (el) => { appended.push(el); } },
  };
  const win = { location: { pathname: '/hisabiq', hash: '#/pos' } };
  const storage = createMemoryStorage();
  const cfg = {
    v: 1,
    enabled: true,
    surface: 'owner_erp',
    clarityProjectId: VALID_CLARITY_ID,
    posthogKey: null,
    posthogHost: US_HOST,
    strictMasking: true,
    posthogReplayDisabled: true,
  };

  // Admin Control Center blocked
  assert.equal(
    loadClarity(cfg, {
      immediate: true,
      doc,
      win: { location: { pathname: '/control', hash: '' } },
      storage,
    }).reason,
    'admin_blocked',
  );
  assert.equal(appended.length, 0);

  // Opted-out blocked
  setUxAnalyticsOptOut(true, storage);
  assert.equal(loadClarity(cfg, { immediate: true, doc, win, storage }).reason, 'opted_out');
  assert.equal(appended.length, 0);
  setUxAnalyticsOptOut(false, storage);

  // First load injects once + queues consent + allowlisted tags ONLY
  const first = loadClarity(cfg, {
    immediate: true,
    doc,
    win,
    storage,
    tags: { surface: 'owner_erp', category: 'tiles', role: 'owner', shopName: 'Leaked Shop' },
  });
  assert.equal(first.loaded, true);
  assert.equal(first.reason, 'injected');
  assert.equal(appended.length, 1);
  assert.equal(appended[0].id, CLARITY_SCRIPT_ID);
  assert.equal(appended[0].async, true);
  assert.equal(appended[0].src, `${CLARITY_TAG_BASE_URL}${VALID_CLARITY_ID}`);
  const queueJson = JSON.stringify(win.clarity?.q ?? []);
  assert.match(queueJson, /"consent",true/);
  assert.match(queueJson, /"set","category","tiles"/);
  assert.doesNotMatch(queueJson, /Leaked Shop|shopName/);

  // Second load is idempotent (never injects twice)
  const second = loadClarity(cfg, { immediate: true, doc, win, storage });
  assert.equal(second.reason, 'already_loaded');
  assert.equal(appended.length, 1);

  // Consent revoke does not throw
  setClarityConsent(false, win);
  assert.match(JSON.stringify(win.clarity?.q ?? []), /"consent",false/);
});

test('M16-W2 posthogClient: batches events, caps /flags/?v=2 to 1 call/session, swallows network errors, respects opt-out', async () => {
  const sessionStore = createMemoryStorage();
  const localStore = createMemoryStorage();
  const requests = [];
  const beacons = [];

  const mockFetch = async (url, init) => {
    requests.push({ url, body: JSON.parse(String(init?.body ?? '{}')) });
    if (String(url).includes('/flags/?v=2')) {
      return new Response(
        JSON.stringify({
          flags: {
            pos_quick_bar: { enabled: true, variant: 'compact_v2' },
            disabled_flag: { enabled: false },
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    return new Response(JSON.stringify({ status: 1 }), { status: 200 });
  };

  const client = createPosthogClient({
    fetchImpl: mockFetch,
    sessionStorage: sessionStore,
    localStorage: localStore,
    nav: {
      doNotTrack: null,
      onLine: true,
      sendBeacon: (url, data) => {
        beacons.push({ url, data });
        return true;
      },
    },
    win: { location: { pathname: '/hisabiq', hash: '#/pos' } },
    maxBatchSize: 3,
    flushIntervalMs: 60_000,
  });

  // Before init: evaluateExperiment returns fallback immediately
  assert.equal(client.evaluateExperiment('pos_quick_bar', 'control'), 'control');
  assert.equal(client.trackUxEvent('erp_route_viewed', { route: '/pos' }), false);

  const cfg = {
    v: 1,
    enabled: true,
    surface: 'owner_erp',
    clarityProjectId: null,
    posthogKey: VALID_POSTHOG_KEY,
    posthogHost: EU_HOST,
    strictMasking: true,
    posthogReplayDisabled: true,
  };
  client.init(cfg, { distinctId: 'ux_0123456789abcdef01234567', surface: 'owner_erp' });

  // /flags/?v=2 fires ONCE and caches in sessionStorage under hisabiq:ux-flags:v1
  const flags1 = await client.loadFeatureFlags();
  const flags2 = await client.loadFeatureFlags();
  assert.deepEqual(flags1, { pos_quick_bar: 'compact_v2', disabled_flag: false });
  assert.deepEqual(flags2, flags1);
  assert.equal(requests.filter((r) => r.url === `${EU_HOST}/flags/?v=2`).length, 1);
  assert.ok(sessionStore.getItem(POSTHOG_FLAGS_SESSION_KEY));

  // Experiment evaluation returns variant and falls back to 'control' for disabled/missing flags
  assert.equal(client.evaluateExperiment('pos_quick_bar', 'control'), 'compact_v2');
  assert.equal(client.evaluateExperiment('pos_quick_bar', 'control'), 'compact_v2');
  assert.equal(client.evaluateExperiment('disabled_flag', 'control'), 'control');
  assert.equal(client.evaluateExperiment('unknown_flag', 'control'), 'control');

  // Batching: $feature_flag_called (1) + 2 events = 3 -> auto-flushes to official /batch/ with ZERO PII
  assert.equal(client.trackUxEvent('pos_checkout_started', { itemCount: 2, customerName: 'Blocked PII' }), true);
  assert.equal(client.trackUxEvent('non_allowlisted_event', { ok: true }), false);
  assert.equal(client.trackUxEvent('pos_checkout_completed', { itemCount: 2, durationMs: 900, amount: 9999 }), true);

  await new Promise((r) => setTimeout(r, 10));
  const captureReqs = requests.filter((r) => r.url === `${EU_HOST}/batch/`);
  assert.equal(captureReqs.length, 1);
  assert.equal(captureReqs[0].body.api_key, VALID_POSTHOG_KEY);
  assert.equal(captureReqs[0].body.historical_migration, false);
  assert.equal(captureReqs[0].body.batch.length, 3);
  for (const item of captureReqs[0].body.batch) {
    assert.equal(item.distinct_id, 'ux_0123456789abcdef01234567', 'Each batch event must carry top-level distinct_id');
    assert.equal(item.properties.$process_person_profile, false, 'Each event must mark $process_person_profile: false for anonymous $0 billing');
  }
  const captureStr = JSON.stringify(captureReqs[0].body);
  assert.doesNotMatch(captureStr, /Blocked PII|customerName|9999|amount/);

  // Beacon flush on pagehide -> official /batch/
  client.trackUxEvent('erp_print_triggered', { format: 'thermal' });
  assert.equal(await client.flush({ useBeacon: true }), true);
  assert.equal(beacons.length, 1);
  assert.equal(beacons[0].url, `${EU_HOST}/batch/`);

  // Opt-out blocks tracking & returns fallback immediately
  setUxAnalyticsOptOut(true, localStore);
  assert.equal(client.trackUxEvent('erp_route_viewed', { route: '/sales' }), false);
  assert.equal(client.evaluateExperiment('pos_quick_bar', 'control'), 'control');
  client.resetUxIdentity();
  assert.equal(sessionStore.getItem(POSTHOG_FLAGS_SESSION_KEY), null);

  // Network / ad-blocker errors are swallowed silently without throwing
  const failingClient = createPosthogClient({
    fetchImpl: async () => { throw new Error('ERR_BLOCKED_BY_CLIENT'); },
    sessionStorage: createMemoryStorage(),
    localStorage: createMemoryStorage(),
    nav: { doNotTrack: null, onLine: true },
    win: { location: { pathname: '/hisabiq', hash: '' } },
  });
  failingClient.init(cfg, { distinctId: 'ux_abcdef0123456789abcdef01', surface: 'owner_erp' });
  assert.deepEqual(await failingClient.loadFeatureFlags(), {});
  failingClient.trackUxEvent('erp_route_viewed', { route: '/dashboard' });
  assert.equal(await failingClient.flush(), false);
});

test('M16-W2 admin isolation: admin-control sources & compiled dist-admin/ contain ZERO Clarity or PostHog references', () => {
  const analyticsPattern = new RegExp('clarity\\.ms|posthog\\.com|hisabiq-ux-config|src/analytics', 'i');

  const adminSrcFiles = listFilesRecursive(resolve('frontend/hisabiq-ui/src/admin-control'));
  assert.ok(adminSrcFiles.length > 0, 'admin-control source directory must exist');
  for (const file of adminSrcFiles) {
    const text = readFileSync(file, 'utf8');
    assert.equal(
      analyticsPattern.test(text),
      false,
      `Admin Control source file must never reference UX analytics: ${file}`,
    );
  }

  const distAdminDir = resolve('dist-admin');
  if (existsSync(distAdminDir)) {
    const distFiles = listFilesRecursive(distAdminDir).filter((f) => /\.(?:html|js|mjs|css)$/i.test(f));
    for (const file of distFiles) {
      const text = readFileSync(file, 'utf8');
      assert.equal(
        analyticsPattern.test(text),
        false,
        `Compiled dist-admin/ asset must contain 0 occurrences of Clarity/PostHog: ${file}`,
      );
    }
  }
});

test(
  'M16-W2 Playwright browser QA: Clarity masking, PostHog PII-free capture/flags, opt-out toggle & 1440px/390px layout',
  { skip: process.env.M16_RUN_PLAYWRIGHT !== '1' ? 'Set M16_RUN_PLAYWRIGHT=1 after building dist-owner/hisabiq & dist-admin' : false },
  async () => {
    const { chromium } = await import('playwright');
    const distDir = resolve('dist-owner/hisabiq');
    assert.equal(existsSync(join(distDir, 'index.html')), true, 'Build dist-owner/hisabiq first');

    const http = await import('node:http');
    const SHOP_ID = '11111111-1111-4111-8111-111111111111';
    const LOOPBACK_IP = [127, 0, 0, 1].join('.');
    const CLARITY_DOMAIN = ['clarity', 'ms'].join('.');
    const POSTHOG_DOMAIN = ['posthog', 'com'].join('.');
    const PII_LEAK_RE = new RegExp('@gmail\\.com|01[3-9]\\d{8}|Shermohammad Sanitary|"amount"|"customerName"|"pin"', 'i');

    const validMetaTag = `<meta name="${UX_CONFIG_META_NAME}" content="${encodeMeta({
      v: 1,
      enabled: true,
      surface: 'owner_erp',
      clarityProjectId: VALID_CLARITY_ID,
      posthogKey: VALID_POSTHOG_KEY,
      posthogHost: US_HOST,
      strictMasking: true,
      posthogReplayDisabled: true,
    })}">`;

    const MIME = {
      '.html': 'text/html; charset=utf-8',
      '.js': 'text/javascript; charset=utf-8',
      '.css': 'text/css; charset=utf-8',
      '.wasm': 'application/wasm',
      '.webmanifest': 'application/manifest+json; charset=utf-8',
      '.svg': 'image/svg+xml',
      '.png': 'image/png',
      '.woff2': 'font/woff2',
      '.json': 'application/json; charset=utf-8',
    };

    let injectMeta = true;
    const server = http.createServer((req, res) => {
      const reqPath = (req.url || '/').split('?')[0];
      const sendJson = (status, body) => {
        res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify(body));
      };

      if (reqPath.startsWith('/api/owner/')) {
        if (reqPath === '/api/owner/auth/session') {
          return sendJson(200, {
            role: 'Owner',
            ownerSubject: 'owner-m16-qa',
            shopId: SHOP_ID,
            dashboard: { displayName: 'Shermohammad Sanitary', shopId: SHOP_ID },
            analyticsEnabled: true,
            settingsEnabled: true,
            productsMasterEnabled: true,
            partiesEnabled: true,
            bankCashEnabled: true,
            expenseFinanceEnabled: true,
            partyCounterEnabled: true,
            returnsEditsEnabled: true,
            staffVendorsEnabled: true,
            deleteEngineEnabled: true,
            supportAuditEnabled: true,
          });
        }
        if (reqPath === '/api/owner/app-shell') {
          return sendJson(200, { success: true, data: { shopName: 'Shermohammad Sanitary', currencySymbol: '৳' } });
        }
        if (reqPath === '/api/owner/dashboard') {
          return sendJson(200, {
            success: true,
            data: {
              currencySymbol: '৳',
              todaySalesTotal: 32500,
              todayCollectionTotal: 28000,
              todayExpenseTotal: 2100,
              todayPurchaseTotal: 14000,
              dueReceivable: 18500,
              borrowerReceivable: 0,
              supplierPayable: 7500,
              outstandingLoan: 0,
              cashBalance: 54000,
              todayProfit: 6200,
              lowStockCount: 0,
            },
          });
        }
        return sendJson(200, { success: true, data: [] });
      }

      let relPath = '';
      if (reqPath === '/' || reqPath === '/hisabiq' || reqPath === '/hisabiq/' || reqPath === '/hisabiq/index.html') {
        relPath = 'index.html';
      } else if (reqPath.startsWith('/hisabiq/')) {
        relPath = reqPath.slice('/hisabiq/'.length);
      } else {
        relPath = reqPath.replace(/^\/+/, '');
      }

      const filePath = join(distDir, relPath);
      if (!existsSync(filePath) || statSync(filePath).isDirectory()) {
        res.writeHead(404);
        res.end('Not found');
        return;
      }
      if (filePath.endsWith('.html')) {
        let html = readFileSync(filePath, 'utf8');
        if (injectMeta) {
          html = html.replace('</head>', `  ${validMetaTag}\n</head>`);
        }
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(html);
        return;
      }
      const dotIdx = filePath.lastIndexOf('.');
      const ext = dotIdx >= 0 ? filePath.slice(dotIdx).toLowerCase() : '';
      res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
      res.end(readFileSync(filePath));
    });

    await new Promise((r) => server.listen(0, LOOPBACK_IP, r));
    const addr = server.address();
    const baseUrl = `http://${LOOPBACK_IP}:${addr.port}`;
    const browser = await chromium.launch({
      headless: true,
      executablePath: existsSync('/usr/bin/chromium') ? '/usr/bin/chromium' : undefined,
    });

    try {
      const captured = [];
      const attachAnalyticsInterceptor = async (targetPage) => {
        await targetPage.route('**/*', async (route) => {
          const url = route.request().url();
          if (url.includes(CLARITY_DOMAIN) || url.includes(POSTHOG_DOMAIN)) {
            captured.push({ url, postData: route.request().postData() || '' });
            if (url.includes('/flags/?v=2')) {
              await route.fulfill({
                status: 200,
                contentType: 'application/json',
                body: JSON.stringify({ flags: { ux_test: { enabled: true, variant: 'v1' } } }),
              });
              return;
            }
            if (url.includes('/batch/')) {
              await route.fulfill({
                status: 200,
                contentType: 'application/json',
                body: JSON.stringify({ status: 1 }),
              });
              return;
            }
            await route.fulfill({ status: 200, contentType: 'text/javascript', body: '' });
            return;
          }
          await route.continue();
        });
      };

      // 1. Desktop 1440px with meta injected -> Clarity tag loads, masking active, PostHog flags + /batch/ PII-free
      const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      const page = await context.newPage();
      await attachAnalyticsInterceptor(page);

      await page.goto(`${baseUrl}/hisabiq/#/app/dashboard`, { waitUntil: 'networkidle' });
      await page.waitForTimeout(2200);

      const maskedCount = await page.locator('[data-clarity-mask="true"]').count();
      const unmaskedCount = await page.locator('[data-clarity-unmask="true"]').count();
      assert.ok(maskedCount > 0, 'Root/financial regions must carry data-clarity-mask="true"');
      assert.ok(unmaskedCount > 0, 'Static UI labels must carry data-clarity-unmask="true"');
      assert.equal(await page.locator(`#${CLARITY_SCRIPT_ID}`).count(), 1, 'Clarity script tag must be injected once');
      assert.ok(captured.some((r) => r.url.includes(CLARITY_DOMAIN)), 'Expected Clarity script request');
      assert.ok(captured.some((r) => r.url.includes(`${POSTHOG_DOMAIN}/flags/?v=2`)), 'Expected PostHog flags call');

      // Navigate to Settings -> Personal (triggers erp_route_viewed), then trigger pagehide flush
      await page.goto(`${baseUrl}/hisabiq/#/app/settings/personal`, { waitUntil: 'networkidle' });
      const toggle = page.locator('#hisabiq-ux-telemetry-toggle');
      await toggle.waitFor({ state: 'visible', timeout: 8000 });
      const desktopOverflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 2);
      assert.equal(desktopOverflow, false, '1440px Settings view must have zero horizontal overflow');

      await page.evaluate(() => { window.dispatchEvent(new Event('pagehide')); });
      await page.waitForTimeout(300);
      const batchCalls = captured.filter((r) => r.url.includes(`${POSTHOG_DOMAIN}/batch/`));
      assert.ok(batchCalls.length > 0, 'Expected PostHog /batch/ flush on pagehide');
      const allBatchEvents = batchCalls.flatMap((call) => {
        const parsed = JSON.parse(call.postData || '{}');
        assert.equal(parsed.historical_migration, false, 'PostHog /batch/ must send historical_migration: false');
        return Array.isArray(parsed.batch) ? parsed.batch : [];
      });
      assert.ok(
        allBatchEvents.some((ev) => ev.event === 'erp_route_viewed' && ev.properties?.route === '/app/dashboard'),
        'Initial /app/dashboard route view must not be dropped during async SHA-256 distinct_id boot',
      );
      assert.ok(
        allBatchEvents.every((ev) => ev.distinct_id && ev.properties?.$process_person_profile === false),
        'All PostHog batch events must carry top-level distinct_id and $process_person_profile: false',
      );
      for (const req of captured) {
        assert.doesNotMatch(req.postData, PII_LEAK_RE, `Analytics payload must never contain PII: ${req.postData}`);
      }

      // 2. Toggle opt-out ON -> persists hisabiq:ux-analytics-opt-out='1' and blocks all analytics on reload
      await toggle.click();
      assert.equal(
        await page.evaluate((k) => window.localStorage.getItem(k), UX_OPT_OUT_STORAGE_KEY),
        '1',
        'Turning off telemetry toggle must persist hisabiq:ux-analytics-opt-out="1"',
      );
      captured.length = 0;
      await page.reload({ waitUntil: 'networkidle' });
      await page.waitForTimeout(2000);
      assert.equal(captured.length, 0, 'Opted-out session must fire ZERO Clarity or PostHog requests');
      await context.close();

      // 3. Mobile 390px without meta -> ZERO analytics requests & Settings opt-out toggle renders with zero overflow
      captured.length = 0;
      injectMeta = false;
      const cleanCtx = await browser.newContext({ viewport: { width: 390, height: 844 } });
      const cleanPage = await cleanCtx.newPage();
      await attachAnalyticsInterceptor(cleanPage);

      await cleanPage.goto(`${baseUrl}/hisabiq/#/app/settings/personal`, { waitUntil: 'networkidle' });
      await cleanPage.locator('#hisabiq-ux-telemetry-toggle').waitFor({ state: 'visible', timeout: 8000 });
      await cleanPage.waitForTimeout(1800);
      assert.equal(captured.length, 0, 'Disabled surface (no meta) must fire ZERO Clarity/PostHog requests');
      const mobileOverflow = await cleanPage.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 2);
      assert.equal(mobileOverflow, false, '390px mobile Settings view must have zero horizontal overflow');
      await cleanCtx.close();
    } finally {
      await browser.close();
      server.close();
    }
  },
);
