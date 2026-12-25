/**
 * M14-W3 Playwright Chromium Browser QA & Visual Refine Suite (Issue #1178).
 *
 * Serves the REAL compiled `dist-admin/control/` SPA under the exact hardened CSP
 * (`CONTROL_PAGE_CSP`: `script-src 'self'; style-src 'self'`, ZERO `unsafe-inline`),
 * stubs live Control D1 API responses via POST JSON (asserting zero URL query strings),
 * exercises core Admin Control Center flows & modals, and captures Light + Dark
 * screenshots across 320 / 390 / 768 / 1024 / 1440px viewports.
 */
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { existsSync } from 'node:fs';
import { mkdir, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { CONTROL_PAGE_CSP } from '../src/m03-platform-control-center-worker.js';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const DIST_CONTROL = join(ROOT, 'dist-admin', 'control');
const SHOT_DIR = process.env.M14_W3_SCREENSHOT_DIR
  ? resolve(ROOT, process.env.M14_W3_SCREENSHOT_DIR)
  : join(ROOT, 'docs', 'reviews', 'm14-w3-admin-control-ui-refine');
const LOOPBACK_IP = [127, 0, 0, 1].join('.');
const MIME = {
  html: 'text/html; charset=utf-8',
  js: 'text/javascript; charset=utf-8',
  css: 'text/css; charset=utf-8',
  svg: 'image/svg+xml',
  png: 'image/png',
  woff2: 'font/woff2',
  json: 'application/json; charset=utf-8',
};

const SHOP_1_ID = '11111111-1111-4111-8111-111111111111';
const SHOP_2_ID = '22222222-2222-4222-8222-222222222222';
const NOW = Date.now();

function createMockState() {
  return {
    apiCalls: [],
    signups: [
      {
        signupId: 'sgn-001',
        gmail: 'rahim.hardware@gmail.com',
        mobile: '01711223344',
        businessName: 'Rahim Sanitary & Tiles',
        businessCategory: 'Tiles & Ceramics',
        status: 'PENDING',
        shopId: null,
        rejectionReason: '',
        createdAtMs: NOW - 3600_000,
        reviewedAtMs: null,
        trialDays: 14,
        source: 'interactive-demo',
      },
    ],
    shops: [
      {
        shopId: SHOP_1_ID,
        businessName: 'Shermohammad Sanitary',
        createdAtMs: NOW - 86_400_000 * 30,
        ownerAccountId: 'own-001',
        ownerEmail: 'owner@gmail.com',
        billingState: 'ACTIVE',
        legacyFullAccess: false,
        frozenReason: '',
        planCode: 'PRO',
        subscriptionStatus: 'ACTIVE',
        startsAtMs: NOW - 86_400_000 * 10,
        endsAtMs: NOW + 86_400_000 * 20,
        graceEndsAtMs: NOW + 86_400_000 * 27,
        expiryNote: '',
        maxShops: 2,
        maxUsers: 10,
        securityFrozen: false,
        provisioningStage: 'ready',
        bindingKey: 'SHOP_POOL_01',
        bound: true,
      },
      {
        shopId: SHOP_2_ID,
        businessName: 'Kathmahal Woodcraft',
        createdAtMs: NOW - 86_400_000 * 12,
        ownerAccountId: 'own-001',
        ownerEmail: 'owner@gmail.com',
        billingState: 'PLAN_FROZEN',
        legacyFullAccess: false,
        frozenReason: 'Trial expired',
        planCode: 'COUNTER',
        subscriptionStatus: 'EXPIRED',
        startsAtMs: NOW - 86_400_000 * 12,
        endsAtMs: NOW - 86_400_000 * 2,
        graceEndsAtMs: NOW - 86_400_000,
        expiryNote: 'Grace ended',
        maxShops: 1,
        maxUsers: 2,
        securityFrozen: true,
        provisioningStage: 'ready',
        bindingKey: 'SHOP_POOL_02',
        bound: true,
      },
    ],
    featureGrants: [
      {
        shopId: SHOP_1_ID,
        featureKey: 'invoices.premium',
        enabled: true,
        active: true,
        grantType: 'GRANT',
        expiresAtMs: NOW + 86_400_000 * 30,
        usageLimit: null,
        usageUsed: 0,
        usagePeriod: 'NONE',
        reason: 'Early adopter unlock',
        grantedBy: 'super-admin',
        updatedAtMs: NOW - 10_000,
      },
      {
        shopId: SHOP_1_ID,
        featureKey: 'pos.receipt_print',
        enabled: true,
        active: true,
        grantType: 'GRANT',
        expiresAtMs: null,
        usageLimit: 50,
        usageUsed: 12,
        usagePeriod: 'MONTHLY',
        reason: 'Monthly receipt cap',
        grantedBy: 'super-admin',
        updatedAtMs: NOW - 5_000,
      },
    ],
    payments: [
      {
        id: 'pay-001',
        paymentNumber: 'PAY-20261223-001',
        operationId: 'op-1',
        invoiceId: 'inv-001',
        ownerAccountId: 'own-001',
        shopId: SHOP_1_ID,
        method: 'BKASH',
        senderNumber: '01711998877',
        trxId: 'BKS987654321',
        amountMinor: 49900,
        referenceNote: 'Pro monthly renewal',
        status: 'VERIFICATION_PENDING',
        verifiedBySubject: null,
        verifiedAtMs: null,
        rejectionReason: '',
        createdAtMs: NOW - 1800_000,
      },
    ],
    invoices: [
      {
        id: 'inv-001',
        invoiceNumber: 'INV-20261223-001',
        operationId: 'op-inv-1',
        ownerAccountId: 'own-001',
        shopId: SHOP_1_ID,
        kind: 'PLAN_RENEWAL',
        planCode: 'PRO',
        addonCode: null,
        offerCode: null,
        months: 1,
        description: 'Pro Plan Renewal (1 month)',
        amountMinor: 49900,
        currency: 'BDT',
        status: 'VERIFICATION_PENDING',
        dueDateMs: NOW + 86_400_000 * 3,
        paidAtMs: null,
        meta: {},
        createdAtMs: NOW - 7200_000,
        updatedAtMs: NOW - 1800_000,
      },
    ],
    supportRequests: [
      {
        requestId: 'sreq-001',
        shopId: SHOP_1_ID,
        businessName: 'Shermohammad Sanitary',
        ownerAccountId: 'own-001',
        requestedBySubject: 'super-admin',
        reason: 'Investigating invoice tile sqft rounding',
        status: 'APPROVED',
        effectiveStatus: 'APPROVED',
        requestedAtMs: NOW - 600_000,
        requestExpiresAtMs: NOW + 1200_000,
        decidedAtMs: NOW - 300_000,
        approvedUntilMs: NOW + 1200_000,
        revokedAtMs: null,
      },
    ],
    supportSessions: [
      {
        sessionId: 'ssess-001',
        shopId: SHOP_1_ID,
        businessName: 'Shermohammad Sanitary',
        requestId: 'sreq-001',
        accessMode: 'OWNER_APPROVED',
        ownerVisible: true,
        actorSubject: 'super-admin',
        reason: 'Investigating invoice tile sqft rounding',
        startedAtMs: NOW - 120_000,
        expiresAtMs: NOW + 480_000,
        maxExpiresAtMs: NOW + 3480_000,
        extensionsCount: 0,
        endedAtMs: null,
        active: true,
      },
    ],
    auditEvents: [
      {
        id: 'aud-001',
        actorType: 'ADMIN',
        actorId: 'admin@hisabiq.test',
        ownerAccountId: 'own-001',
        shopId: SHOP_1_ID,
        action: 'SUPPORT_SESSION_STARTED',
        targetType: 'SUPPORT_SESSION',
        targetId: 'ssess-001',
        details: { accessMode: 'OWNER_APPROVED' },
        createdAtMs: NOW - 120_000,
      },
    ],
  };
}

function startMockControlServer(state) {
  return new Promise((resolvePromise) => {
    const server = http.createServer(async (req, res) => {
      const url = new URL(req.url || '/', `http://${LOOPBACK_IP}`);
      if (url.search) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Query parameters are unsupported' }));
        return;
      }

      if (url.pathname === '/control' || url.pathname === '/control/') {
        const html = await readFile(join(DIST_CONTROL, 'index.html'), 'utf8');
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Content-Security-Policy': CONTROL_PAGE_CSP,
          'Cache-Control': 'no-store',
        });
        res.end(html);
        return;
      }

      if (url.pathname.startsWith('/control/assets/')) {
        const file = url.pathname.slice('/control/assets/'.length);
        const abs = resolve(DIST_CONTROL, 'assets', file);
        const ext = file.slice(file.lastIndexOf('.') + 1);
        const buf = await readFile(abs).catch(() => null);
        if (!buf) {
          res.writeHead(404);
          res.end('Not Found');
          return;
        }
        res.writeHead(200, {
          'Content-Type': MIME[ext] || 'application/octet-stream',
          'Cache-Control': 'private, max-age=31536000, immutable',
        });
        res.end(buf);
        return;
      }

      const chunks = [];
      for await (const c of req) chunks.push(c);
      const rawBody = Buffer.concat(chunks).toString('utf8');
      const body = rawBody ? JSON.parse(rawBody) : {};
      state.apiCalls.push({ method: req.method, path: url.pathname, body });

      const json = (status, data) => {
        res.writeHead(status, {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store',
        });
        res.end(JSON.stringify(data));
      };

      switch (url.pathname) {
        case '/api/platform/auth/session':
          return json(200, {
            role: 'PlatformSuperAdmin',
            subject: 'super-admin-1',
            email: 'admin@hisabiq.test',
            supportDiagnosticsEnabled: true,
          });
        case '/api/platform/saas/inbox':
          return json(200, {
            status: 'ok',
            counts: {
              pendingSignups: state.signups.filter((s) => s.status === 'PENDING').length,
              pendingPayments: state.payments.filter((p) => p.status === 'VERIFICATION_PENDING').length,
              pendingRefunds: 0,
              expiringSubscriptions: 1,
              pendingSupportRequests: state.supportRequests.filter((r) => r.effectiveStatus === 'PENDING').length,
              activeSupportSessions: state.supportSessions.filter((s) => s.active).length,
            },
            pendingPayments: state.payments.filter((p) => p.status === 'VERIFICATION_PENDING'),
          });
        case '/api/platform/signups/list':
          return json(200, {
            signups: body.statusFilter && body.statusFilter !== 'ALL'
              ? state.signups.filter((s) => s.status === body.statusFilter)
              : state.signups,
          });
        case '/api/platform/signups/approve': {
          const item = state.signups.find((s) => s.signupId === body.signupId);
          if (item) item.status = 'APPROVED';
          return json(200, { status: 'approved', shopId: SHOP_1_ID });
        }
        case '/api/platform/saas/shops/list':
          return json(200, { status: 'ok', shops: state.shops });
        case '/api/platform/saas/shops/detail': {
          const s = state.shops.find((x) => x.shopId === body.shopId) || state.shops[0];
          return json(200, {
            status: 'ok',
            shop: {
              shopId: s.shopId,
              businessName: s.businessName,
              createdAtMs: s.createdAtMs,
              billingState: s.billingState,
              legacyFullAccess: s.legacyFullAccess,
              frozenReason: s.frozenReason,
              securityFrozen: s.securityFrozen,
              provisioningStage: s.provisioningStage,
              bindingKey: s.bindingKey,
              bound: s.bound,
            },
            ownerAccount: {
              ownerAccountId: 'own-001',
              primaryEmail: 'owner@gmail.com',
              googleSubject: 'google-sub-1',
              displayName: 'Mohammad Shoaib',
              createdAtMs: NOW - 86_400_000 * 30,
            },
            siblingShops: state.shops
              .filter((x) => x.shopId !== s.shopId)
              .map((x) => ({ shopId: x.shopId, businessName: x.businessName, billingState: x.billingState })),
            subscription: {
              ownerAccountId: 'own-001',
              planCode: s.planCode,
              planName: s.planCode === 'PRO' ? 'Pro' : 'Counter',
              maxShops: s.maxShops,
              maxUsers: s.maxUsers,
              features: ['invoices.premium', 'reports.sales_summary'],
              status: s.subscriptionStatus,
              startsAtMs: s.startsAtMs,
              endsAtMs: s.endsAtMs,
              graceEndsAtMs: s.graceEndsAtMs,
              expiryNote: s.expiryNote,
            },
            featureGrants: state.featureGrants,
            smsBalance: 420,
            recentInvoices: state.invoices,
            recentPayments: state.payments,
          });
        }
        case '/api/platform/shops/feature-grants/set': {
          const existing = state.featureGrants.find((g) => g.featureKey === body.featureKey);
          const next = {
            shopId: body.shopId,
            featureKey: body.featureKey,
            enabled: body.enabled,
            active: body.enabled,
            grantType: body.grantType || 'GRANT',
            expiresAtMs: null,
            usageLimit: body.usageLimit ?? null,
            usageUsed: body.resetUsage ? 0 : (existing?.usageUsed ?? 0),
            usagePeriod: body.usagePeriod || 'NONE',
            reason: body.reason || '',
            grantedBy: 'super-admin-1',
            updatedAtMs: Date.now(),
          };
          if (existing) Object.assign(existing, next);
          else state.featureGrants.push(next);
          return json(200, { status: body.enabled ? 'granted' : 'revoked', grant: next });
        }
        case '/api/platform/saas/support/requests/list':
          return json(200, { status: 'ok', requests: state.supportRequests });
        case '/api/platform/saas/support/sessions/list':
          return json(200, { status: 'ok', sessions: state.supportSessions, events: [] });
        case '/api/platform/saas/support/sessions/extend': {
          const sess = state.supportSessions.find((s) => s.sessionId === body.sessionId);
          if (sess) {
            sess.expiresAtMs += Number(body.addMinutes || 10) * 60_000;
            sess.extensionsCount += 1;
          }
          return json(200, { status: 'extended', session: sess });
        }
        case '/api/platform/saas/support/sessions/start': {
          const newSess = {
            sessionId: 'ssess-override-1',
            shopId: body.shopId,
            businessName: 'Shermohammad Sanitary',
            requestId: null,
            accessMode: body.overrideMode ? 'SUPER_ADMIN_TOTP_OVERRIDE' : 'OWNER_APPROVED',
            ownerVisible: !body.overrideMode,
            actorSubject: 'super-admin-1',
            reason: body.reason,
            startedAtMs: Date.now(),
            expiresAtMs: Date.now() + 600_000,
            maxExpiresAtMs: Date.now() + 3600_000,
            extensionsCount: 0,
            endedAtMs: null,
            active: true,
          };
          state.supportSessions.unshift(newSess);
          return json(200, { status: 'started', session: newSess });
        }
        case '/api/platform/shops/recovery-events':
          return json(200, { events: [] });
        case '/api/platform/saas/audit/list':
          return json(200, { status: 'ok', events: state.auditEvents });
        case '/api/platform/saas/payments/list':
          return json(200, { status: 'ok', payments: state.payments });
        case '/api/platform/saas/invoices/list':
          return json(200, { status: 'ok', invoices: state.invoices });
        case '/api/platform/saas/refunds/list':
          return json(200, { status: 'ok', refunds: [] });
        case '/api/platform/saas/catalog/list':
          return json(200, {
            status: 'ok',
            plans: [
              { id: 'p1', code: 'FREE', name: 'Free', priceMinor: 0, maxShops: 1, maxUsers: 1, features: ['reports.sales_summary'], status: 'ACTIVE', createdAtMs: NOW, updatedAtMs: NOW },
              { id: 'p2', code: 'PRO', name: 'Pro', priceMinor: 49900, maxShops: 2, maxUsers: 10, features: ['invoices.premium', 'reports.profit'], status: 'ACTIVE', createdAtMs: NOW, updatedAtMs: NOW },
            ],
            addons: [],
            offers: [],
          });
        case '/api/platform/saas/reports/summary':
          return json(200, {
            status: 'ok',
            summary: {
              shopsTotal: 2,
              shopsPlanFrozen: 1,
              shopsSecurityFrozen: 1,
              subscriptionsByStatus: { ACTIVE: 1, EXPIRED: 1 },
              mrrMinor: 49900,
              revenueApprovedMinor: 99800,
              refundsCompletedMinor: 0,
              netRevenueMinor: 99800,
              pendingPaymentsCount: 1,
              pendingPaymentsMinor: 49900,
              smsCreditsIssued: 1000,
              smsCreditsUsed: 580,
              smsCreditsOutstanding: 420,
            },
          });
        case '/api/platform/saas/settings':
          return json(200, {
            status: 'ok',
            settings: {
              default_trial_days: 14,
              default_grace_days: 7,
              payment_channels: {
                bkash: { enabled: true, number: '01700000000', accountType: 'Personal' },
                nagad: { enabled: true, number: '01800000000', accountType: 'Personal' },
                rocket: { enabled: false, number: '', accountType: 'Personal' },
              },
              support_contact: { phone: '+8801700000000', whatsapp: '+8801700000000', hours: '10:00-22:00 BST' },
            },
            meta: {},
          });
        case '/api/platform/saas/team/list':
          return json(200, {
            status: 'ok',
            staff: [],
            rootSuperAdminEnabled: true,
            activeSuperAdminCount: 1,
          });
        case '/api/platform/saas/roles/list':
          return json(200, {
            status: 'ok',
            tableReady: true,
            roles: [],
            permissionCatalog: [],
          });
        default:
          return json(404, { error: `Unhandled mock route: ${url.pathname}` });
      }
    });

    server.listen(0, LOOPBACK_IP, () => {
      const addr = server.address();
      resolvePromise({ server, url: `http://${LOOPBACK_IP}:${addr.port}` });
    });
  });
}

let mockSrv;
let browser;
const state = createMockState();

before(async () => {
  assert.equal(existsSync(join(DIST_CONTROL, 'index.html')), true, 'Run npm run build:admin-frontend before Playwright QA');
  await mkdir(SHOT_DIR, { recursive: true });
  mockSrv = await startMockControlServer(state);
  const bundledPath = chromium.executablePath();
  const execPath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE
    || (bundledPath && existsSync(bundledPath) ? undefined : (existsSync('/usr/bin/chromium') ? '/usr/bin/chromium' : undefined));
  browser = await chromium.launch({ headless: true, ...(execPath ? { executablePath: execPath } : {}) });
});

after(async () => {
  await browser?.close();
  await new Promise((r) => mockSrv?.server?.close(r));
});

test('M14-W3 Playwright Chromium: hardened CSP zero-error render, live flows/modals, Light+Dark 320–1440px zero-overflow screenshots', async () => {
  const consoleErrors = [];
  const pageErrors = [];
  const failedRequests = [];

  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });
  page.on('pageerror', (err) => pageErrors.push(String(err)));
  page.on('response', (res) => {
    if (res.status() >= 400) failedRequests.push(`${res.status()} ${res.url()}`);
  });

  // 1. Load /control in Light mode (1440px)
  await page.goto(`${mockSrv.url}/control`, { waitUntil: 'networkidle' });
  await page.waitForSelector('text=Rahim Sanitary & Tiles');
  await page.waitForSelector('text=14-Day Free Trial');
  await page.waitForSelector('text=From Demo');
  await page.screenshot({ path: join(SHOT_DIR, '01-inbox-1440-light.png'), fullPage: true });

  const overflow1440 = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  assert.ok(overflow1440 <= 1, `Expected zero overflow at 1440px, got ${overflow1440}`);

  // 2. Toggle Dark theme and capture Inbox Dark (1440px)
  await page.click('[data-admin-theme-toggle]');
  await page.waitForFunction(() => document.documentElement.classList.contains('dark'));
  await page.screenshot({ path: join(SHOT_DIR, '02-inbox-1440-dark.png'), fullPage: true });

  // Switch back to Light for core workflow checks
  await page.click('[data-admin-theme-toggle]');
  await page.waitForFunction(() => !document.documentElement.classList.contains('dark'));

  // 3. Navigate to Businesses -> Shop Detail
  await page.click('a[href="#/saas/tenants"]');
  await page.waitForSelector('text=Shermohammad Sanitary');
  await page.click('text=Shermohammad Sanitary');
  await page.waitForSelector('[data-support-extend-bar]');
  await page.screenshot({ path: join(SHOT_DIR, '03-shop-detail-1440-light.png'), fullPage: true });

  // 4. Test Support +10m extend button live call
  await page.click('[data-support-extend-bar] button:has-text("+10m")');
  await page.waitForTimeout(250);
  assert.ok(
    state.apiCalls.some((c) => c.path === '/api/platform/saas/support/sessions/extend' && c.body.addMinutes === 10),
    'Expected +10m extend API call',
  );

  // 5. Open Feature & Quota Override modal
  await page.click('button:has-text("Feature / Quota")');
  await page.waitForSelector('text=Feature & Quota Override');
  await page.screenshot({ path: join(SHOT_DIR, '04-feature-quota-modal-1440-light.png'), fullPage: false });
  await page.click('button:has-text("Cancel")');

  // 6. Open 6-digit TOTP Emergency Override modal & submit
  await page.click('button:has-text("TOTP Override")');
  await page.waitForSelector('text=Super Admin TOTP Emergency Override');
  await page.fill('input[placeholder="000000"]', '123456');
  await page.fill('textarea', 'Urgent security investigation on frozen tenant account');
  await page.screenshot({ path: join(SHOT_DIR, '05-totp-override-modal-1440-light.png'), fullPage: false });
  await page.click('button:has-text("Verify & Start 10m Override")');
  await page.waitForTimeout(250);
  assert.ok(
    state.apiCalls.some((c) => c.path === '/api/platform/saas/support/sessions/start' && c.body.overrideMode === true && c.body.totpCode === '123456'),
    'Expected TOTP emergency override API call',
  );

  // 7. Verify Team & Roles route (now live in M14-W7) renders cleanly without JS/CSP errors
  await page.click('a[href="#/saas/team"]');
  await page.waitForSelector('[data-team-roles-page]');

  // 8. Responsive sweep across 1024 / 768 / 390 / 320px (Light + Dark) with strict zero-overflow check
  await page.click('a[href="#/saas/tenants"]');
  await page.waitForSelector('text=Shermohammad Sanitary');
  for (const [w, h, dark, fname] of [
    [1024, 800, false, '06-shops-1024-light.png'],
    [768, 900, true, '07-shops-768-dark.png'],
    [390, 844, false, '08-shops-390-light.png'],
    [320, 700, true, '09-shops-320-dark.png'],
  ]) {
    await page.setViewportSize({ width: w, height: h });
    const isDark = await page.evaluate(() => document.documentElement.classList.contains('dark'));
    if (isDark !== dark) {
      await page.click('[data-admin-theme-toggle]');
      await page.waitForTimeout(150);
    }
    await page.waitForTimeout(150);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    assert.ok(overflow <= 1, `Horizontal overflow at ${w}px (${dark ? 'dark' : 'light'}): +${overflow}px`);
    await page.screenshot({ path: join(SHOT_DIR, fname), fullPage: true });
  }

  await context.close();

  assert.deepEqual(consoleErrors, [], `Expected 0 console errors, got: ${consoleErrors.join(' | ')}`);
  assert.deepEqual(pageErrors, [], `Expected 0 page errors, got: ${pageErrors.join(' | ')}`);
  assert.deepEqual(failedRequests, [], `Expected 0 failed network requests, got: ${failedRequests.join(' | ')}`);
});
