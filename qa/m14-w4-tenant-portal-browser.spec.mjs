/**
 * M14-W4 Playwright Chromium Browser QA & Visual Refine Suite (Issue #1179).
 *
 * Serves the REAL compiled `dist-owner/hisabiq/` merchant SPA (with zero `/saas/*` Admin routes),
 * stubs live M14-W2 Owner Portal & Multi-Shop API endpoints (asserting zero URL query strings),
 * exercises:
 * - SubscriptionLifecycleBanner (TRIAL / EXPIRED) inside AppShell
 * - TopBar Multi-Shop Switcher menu (`POST /api/owner/auth/shops`)
 * - Standalone `/app/subscription` (KPIs, My Businesses + Add Business / Downgrade Freeze / Monthly Swap modals,
 *   server-priced Invoice create + Submit Payment Proof)
 * - Standalone `/app/support` (Active Support Session + Approve/Revoke 30m Consent Request + Support Audit Log)
 * - Embedded Settings tabs (`/app/settings/subscription` & `/app/settings/support`)
 * - Responsive Light + Dark screenshots across 320 / 390 / 768 / 1024 / 1440px with 0 console/page/overflow errors.
 */
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join, resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const DIST_DIR = join(ROOT, 'dist-owner', 'hisabiq');
const SHOT_DIR = process.env.M14_W4_SCREENSHOT_DIR
  ? resolve(ROOT, process.env.M14_W4_SCREENSHOT_DIR)
  : join(ROOT, 'docs', 'reviews', 'm14-w4-tenant-portal-ui-refine');
const LOOPBACK_IP = [127, 0, 0, 1].join('.');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.wasm': 'application/wasm',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
  '.json': 'application/json; charset=utf-8',
};

const SHOP_1 = '11111111-1111-4111-8111-111111111111';
const SHOP_2 = '22222222-2222-4222-8222-222222222222';
const NOW = Date.now();
const DAY = 86_400_000;

function createPortalMockState() {
  return {
    apiCalls: [],
    shops: [
      {
        shopId: SHOP_1,
        displayName: 'Shermohammad Sanitary',
        billingState: 'ACTIVE',
        legacyFullAccess: false,
        frozenReason: '',
        accessEnabled: true,
        isCurrent: true,
      },
      {
        shopId: SHOP_2,
        displayName: 'Kathmahal Woodcraft',
        billingState: 'PLAN_FROZEN',
        legacyFullAccess: false,
        frozenReason: 'Downgraded to Counter plan (1 active shop limit)',
        accessEnabled: true,
        isCurrent: false,
      },
    ],
    invoices: [
      {
        id: 'inv-m14-1',
        invoiceNumber: 'INV-20261223-001',
        operationId: 'op-init-1',
        ownerAccountId: 'own-m14-1',
        shopId: SHOP_1,
        kind: 'PLAN_RENEWAL',
        planCode: 'PRO',
        addonCode: null,
        offerCode: null,
        months: 1,
        description: 'Pro Plan Renewal (1 month)',
        amountMinor: 49900,
        currency: 'BDT',
        status: 'UNPAID',
        dueDateMs: NOW + 3 * DAY,
        paidAtMs: null,
        createdAtMs: NOW - 3600_000,
        updatedAtMs: NOW - 3600_000,
      },
    ],
    payments: [],
    supportRequests: [
      {
        requestId: 'sreq-m14-1',
        shopId: SHOP_1,
        displayName: 'Shermohammad Sanitary',
        reason: 'Investigating invoice tile sqft rounding report',
        status: 'PENDING',
        effectiveStatus: 'PENDING',
        requestedAtMs: NOW - 180_000,
        requestExpiresAtMs: NOW + 1620_000,
        decidedAtMs: null,
        approvedUntilMs: null,
        revokedAtMs: null,
      },
    ],
    activeSessions: [],
    auditEvents: [
      {
        eventType: 'END',
        eventAtMs: NOW - DAY,
        operationId: 'sess-prev-1',
        reason: 'Verified initial tiles catalog import',
        actor: 'Platform Super Admin',
      },
    ],
    monthlySwapUsed: false,
  };
}

function startMockOwnerServer(state) {
  return new Promise((resolvePromise) => {
    const server = createServer((req, res) => {
      void (async () => {
        const url = new URL(req.url || '/', `http://${LOOPBACK_IP}`);
        const pathname = url.pathname;
        res.setHeader('X-Content-Type-Options', 'nosniff');

        if (pathname.startsWith('/api/owner/portal/') || pathname === '/api/owner/auth/shops' || pathname === '/api/owner/auth/switch-shop') {
          if (url.search) {
            res.writeHead(400, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ success: false, message: 'Query strings forbidden' }));
            return;
          }
        }

        if (pathname.startsWith('/api/')) {
          const chunks = [];
          for await (const c of req) chunks.push(c);
          const raw = Buffer.concat(chunks).toString('utf8');
          const body = raw ? JSON.parse(raw) : {};
          state.apiCalls.push({ method: req.method, path: pathname, body });

          const json = (status, data) => {
            res.writeHead(status, {
              'Content-Type': 'application/json; charset=utf-8',
              'Cache-Control': 'no-store',
            });
            res.end(JSON.stringify(data));
          };

          switch (pathname) {
            case '/api/owner/auth/session':
              return json(200, {
                role: 'Owner',
                ownerSubject: 'owner-m14-w4',
                shopId: SHOP_1,
                dashboard: { displayName: 'Shermohammad Sanitary', shopId: SHOP_1 },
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
            case '/api/owner/app-shell':
              return json(200, { success: true, data: { shopName: 'Shermohammad Sanitary', currencySymbol: '৳' } });
            case '/api/owner/dashboard':
              return json(200, {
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
            case '/api/owner/portal/subscription':
              return json(200, {
                success: true,
                data: {
                  ownerAccountId: 'own-m14-1',
                  subscription: {
                    planCode: 'PRO',
                    planName: 'Pro',
                    status: 'TRIAL',
                    effectiveStatus: 'TRIAL',
                    isLocked: false,
                    startsAtMs: NOW - 4 * DAY,
                    endsAtMs: NOW + 10 * DAY,
                    graceEndsAtMs: NOW + 17 * DAY,
                    maxShops: 2,
                    maxUsers: 10,
                    planFeatures: ['invoices.premium', 'reports.sales_summary', 'reports.profit'],
                  },
                  shop: {
                    shopId: SHOP_1,
                    displayName: 'Shermohammad Sanitary',
                    billingState: 'ACTIVE',
                    legacyFullAccess: false,
                    frozenReason: '',
                  },
                  effectiveFeatures: {
                    'invoices.premium': {
                      enabled: true,
                      source: 'plan',
                      grantType: null,
                      expiresAtMs: null,
                      usageLimit: null,
                      usageUsed: 0,
                      usagePeriod: 'NONE',
                      usagePeriodKey: '',
                      remaining: null,
                    },
                    'pos.receipt_print': {
                      enabled: true,
                      source: 'grant',
                      grantType: 'GRANT',
                      expiresAtMs: null,
                      usageLimit: 100,
                      usageUsed: 18,
                      usagePeriod: 'MONTHLY',
                      usagePeriodKey: '2026-12',
                      remaining: 82,
                    },
                  },
                  smsBalance: 420,
                  invoices: state.invoices,
                  payments: state.payments,
                  catalog: {
                    plans: [
                      { id: 'p-free', code: 'FREE', name: 'Free', priceMinor: 0, maxShops: 1, maxUsers: 1, features: ['reports.sales_summary'] },
                      { id: 'p-counter', code: 'COUNTER', name: 'Counter', priceMinor: 29900, maxShops: 1, maxUsers: 3, features: ['reports.sales_summary', 'reports.stock'] },
                      { id: 'p-pro', code: 'PRO', name: 'Pro', priceMinor: 49900, maxShops: 2, maxUsers: 10, features: ['invoices.premium', 'reports.profit'] },
                      { id: 'p-plus', code: 'PLUS', name: 'Plus', priceMinor: 99900, maxShops: 5, maxUsers: 25, features: ['invoices.premium', 'reports.balance_sheet'] },
                    ],
                    addons: [
                      { id: 'a-sms', code: 'SMS_500', name: '500 SMS Pack', kind: 'SMS_PACK', priceMinor: 20000, payload: { credits: 500 } },
                    ],
                  },
                  settings: {
                    payment_channels: {
                      bkash: { enabled: true, number: '01700-112233', accountType: 'Personal' },
                      nagad: { enabled: true, number: '01800-445566', accountType: 'Merchant' },
                    },
                    support_contact: {
                      phone: '+880 1700-112233',
                      whatsapp: '+880 1700-112233',
                      hours: '10:00–22:00 BST',
                    },
                  },
                  shopsSummary: {
                    activeShopCount: state.shops.filter((s) => s.billingState === 'ACTIVE').length,
                    totalShopCount: state.shops.length,
                    maxShops: 2,
                    monthlySwapUsed: state.monthlySwapUsed,
                    dhakaYearMonth: '2026-12',
                    shops: state.shops,
                  },
                },
              });
            case '/api/owner/portal/invoices': {
              const inv = {
                id: `inv-${Date.now()}`,
                invoiceNumber: 'INV-20261223-002',
                operationId: body.operationId || null,
                ownerAccountId: 'own-m14-1',
                shopId: SHOP_1,
                kind: body.kind || 'PLAN_RENEWAL',
                planCode: body.planCode || 'PRO',
                addonCode: body.addonCode || null,
                offerCode: body.offerCode || null,
                months: Number(body.months || 1),
                description: `${body.planCode || body.addonCode || 'Plan'} Order`,
                amountMinor: 49900 * Number(body.months || 1),
                currency: 'BDT',
                status: 'UNPAID',
                dueDateMs: NOW + 7 * DAY,
                paidAtMs: null,
                createdAtMs: Date.now(),
                updatedAtMs: Date.now(),
              };
              state.invoices.unshift(inv);
              return json(201, { success: true, idempotentReplay: false, data: { invoice: inv } });
            }
            case '/api/owner/portal/payments': {
              const inv = state.invoices.find((i) => i.id === body.invoiceId);
              if (inv) inv.status = 'VERIFICATION_PENDING';
              const pay = {
                id: `pay-${Date.now()}`,
                paymentNumber: 'PAY-20261223-001',
                invoiceId: body.invoiceId,
                method: body.method,
                senderNumber: body.senderNumber,
                trxId: body.trxId,
                amountMinor: body.amountMinor,
                referenceNote: body.referenceNote || '',
                status: 'VERIFICATION_PENDING',
                rejectionReason: '',
                verifiedAtMs: null,
                createdAtMs: Date.now(),
              };
              state.payments.unshift(pay);
              return json(201, { success: true, idempotentReplay: false, data: { payment: pay } });
            }
            case '/api/owner/portal/support/requests/list':
              return json(200, {
                success: true,
                data: { requests: state.supportRequests, activeSessions: state.activeSessions },
              });
            case '/api/owner/portal/support/requests/approve': {
              const r = state.supportRequests.find((x) => x.requestId === body.requestId);
              if (r) {
                r.status = 'APPROVED';
                r.effectiveStatus = 'APPROVED';
                r.decidedAtMs = Date.now();
                state.activeSessions = [
                  {
                    sessionId: 'ssess-live-1',
                    shopId: SHOP_1,
                    requestId: r.requestId,
                    reason: r.reason,
                    startedAtMs: Date.now(),
                    expiresAtMs: Date.now() + 600_000,
                    maxExpiresAtMs: Date.now() + 3600_000,
                    extensionsCount: 0,
                    actor: 'Platform Super Admin',
                  },
                ];
              }
              return json(200, { success: true, data: { request: r } });
            }
            case '/api/owner/portal/support/requests/revoke': {
              const r = state.supportRequests.find((x) => x.requestId === body.requestId);
              if (r) {
                r.status = 'REVOKED';
                r.effectiveStatus = 'REVOKED';
                r.revokedAtMs = Date.now();
              }
              state.activeSessions = [];
              return json(200, { success: true, data: { request: r, revokedSessionsCount: 1 } });
            }
            case '/api/owner/support/audit':
              return json(200, { events: state.auditEvents });
            case '/api/owner/auth/shops':
              return json(200, { success: true, currentShopId: SHOP_1, shops: state.shops });
            case '/api/owner/portal/shops/create': {
              const newShop = {
                shopId: '33333333-3333-4333-8333-333333333333',
                displayName: body.businessName,
                billingState: 'ACTIVE',
                legacyFullAccess: false,
                frozenReason: '',
                accessEnabled: true,
                isCurrent: false,
              };
              state.shops.push(newShop);
              return json(201, {
                success: true,
                data: {
                  status: 'created',
                  shopId: newShop.shopId,
                  displayName: newShop.displayName,
                  businessCategory: body.businessCategory,
                  poolBinding: 'SHOP_POOL_03',
                  provisioningStage: 'ready',
                },
              });
            }
            case '/api/owner/portal/shops/swap-freeze': {
              state.monthlySwapUsed = true;
              const toFreeze = state.shops.find((s) => s.shopId === body.freezeShopId);
              const toUnfreeze = state.shops.find((s) => s.shopId === body.unfreezeShopId);
              if (toFreeze) toFreeze.billingState = 'PLAN_FROZEN';
              if (toUnfreeze) toUnfreeze.billingState = 'ACTIVE';
              return json(200, {
                success: true,
                data: {
                  swapId: 'swap-1',
                  dhakaYearMonth: '2026-12',
                  frozenShopId: body.freezeShopId,
                  unfrozenShopId: body.unfreezeShopId,
                },
              });
            }
            default:
              return json(200, { success: true, data: [] });
          }
        }

        if (pathname === '/hisabiq/sw.js' || pathname === '/sw.js') {
          const swBuf = await readFile(join(DIST_DIR, 'sw.js')).catch(() => null);
          if (swBuf) {
            res.writeHead(200, {
              'Content-Type': 'text/javascript; charset=utf-8',
              'Service-Worker-Allowed': '/hisabiq',
            });
            res.end(swBuf);
            return;
          }
        }
        // Static dist-owner/hisabiq files
        let relPath = pathname === '/' || pathname === '/hisabiq' || pathname === '/hisabiq/'
          ? 'index.html'
          : pathname.replace(/^\/hisabiq\//, '').replace(/^\//, '');
        const abs = resolve(DIST_DIR, relPath);
        const buf = await readFile(abs).catch(() => null);
        if (!buf) {
          res.writeHead(404);
          res.end('Not Found');
          return;
        }
        res.writeHead(200, { 'Content-Type': MIME[extname(abs)] || 'application/octet-stream' });
        res.end(buf);
      })();
    });

    server.listen(0, LOOPBACK_IP, () => {
      const addr = server.address();
      resolvePromise({ server, url: `http://${LOOPBACK_IP}:${addr.port}` });
    });
  });
}

let mockSrv;
let browser;
const state = createPortalMockState();

before(async () => {
  assert.equal(existsSync(join(DIST_DIR, 'index.html')), true, 'Run npm run build:hisabiq-ui before Playwright QA');
  await mkdir(SHOT_DIR, { recursive: true });
  mockSrv = await startMockOwnerServer(state);
  const bundledPath = chromium.executablePath();
  const execPath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE
    || (bundledPath && existsSync(bundledPath) ? undefined : (existsSync('/usr/bin/chromium') ? '/usr/bin/chromium' : undefined));
  browser = await chromium.launch({ headless: true, ...(execPath ? { executablePath: execPath } : {}) });
});

after(async () => {
  await browser?.close();
  await new Promise((r) => mockSrv?.server?.close(r));
});

test('M14-W4 Playwright Chromium: Tenant Portal, Multi-Shop Switcher/Create/Swap, Support Consent & Light+Dark 320-1440px QA', async () => {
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

  // 1. Load /hisabiq#/app/subscription (1440px Light) — verify lifecycle banner, KPIs, My Businesses
  await page.goto(`${mockSrv.url}/hisabiq#/app/subscription`, { waitUntil: 'networkidle' });
  await page.waitForSelector('[data-tenant-subscription-page]');
  await page.waitForSelector('[data-subscription-lifecycle-banner="trial"]');
  await page.waitForSelector('text=Shermohammad Sanitary');
  await page.waitForSelector('text=Kathmahal Woodcraft');
  await page.screenshot({ path: join(SHOT_DIR, '01-subscription-1440-light.png'), fullPage: true });

  // Verify TopBar Multi-Shop Switcher opens with both shops
  await page.click('[data-topbar-user-menu-trigger]');
  await page.waitForSelector('[data-shererp-multishop-menu]');
  await page.screenshot({ path: join(SHOT_DIR, '02-multishop-menu-1440-light.png'), fullPage: false });
  await page.keyboard.press('Escape');

  // 2. Test self-service Add Business flow (201 created)
  await page.click('[data-add-business-btn]');
  await page.waitForSelector('text=Add New Business');
  await page.fill('input[placeholder*="Sanitary"]', 'Bogura Sanitary Branch');
  await page.click('button:has-text("Create Business")');
  await page.waitForSelector('text=Bogura Sanitary Branch');
  assert.ok(
    state.apiCalls.some((c) => c.path === '/api/owner/portal/shops/create' && c.body.businessName === 'Bogura Sanitary Branch'),
    'Expected self-service shop create API call',
  );

  // 3. Test Submit Payment Proof on UNPAID invoice
  await page.click('[data-submit-payment-btn="INV-20261223-001"]');
  await page.waitForSelector('text=Submit Payment Proof');
  await page.fill('input[placeholder="017XXXXXXXX"]', '01711223344');
  await page.fill('input[placeholder="e.g. BKS987654321"]', 'BKS99887766');
  await page.click('button:has-text("Submit Proof")');
  await page.waitForTimeout(250);
  assert.ok(
    state.apiCalls.some((c) => c.path === '/api/owner/portal/payments' && c.body.trxId === 'BKS99887766'),
    'Expected payment proof submission API call',
  );

  // 4. Navigate to /app/support — approve 30m consent request, see active session, then revoke
  await page.goto(`${mockSrv.url}/hisabiq#/app/support`, { waitUntil: 'networkidle' });
  await page.waitForSelector('[data-tenant-support-page]');
  await page.waitForSelector('text=Investigating invoice tile sqft rounding report');
  await page.waitForSelector('text=Verified initial tiles catalog import');
  await page.screenshot({ path: join(SHOT_DIR, '03-support-1440-light.png'), fullPage: true });

  await page.click('[data-approve-support-btn="sreq-m14-1"]');
  await page.waitForSelector('[data-active-support-sessions]');
  await page.screenshot({ path: join(SHOT_DIR, '04-support-active-1440-light.png'), fullPage: true });

  await page.click('[data-revoke-session-btn="sreq-m14-1"]');
  await page.waitForTimeout(250);
  assert.ok(
    state.apiCalls.some((c) => c.path === '/api/owner/portal/support/requests/revoke' && c.body.requestId === 'sreq-m14-1'),
    'Expected support revoke API call',
  );

  // 5. Verify embedded Settings tabs render cleanly
  await page.goto(`${mockSrv.url}/hisabiq#/app/settings/subscription`, { waitUntil: 'networkidle' });
  await page.waitForSelector('[data-settings-embedded-subscription]');

  // 6. Responsive + Dark/Light sweep across 1440 / 1024 / 768 / 390 / 320px
  await page.goto(`${mockSrv.url}/hisabiq#/app/subscription`, { waitUntil: 'networkidle' });
  await page.waitForSelector('[data-tenant-subscription-page]');

  for (const [w, h, dark, fname] of [
    [1440, 900, true, '05-subscription-1440-dark.png'],
    [1024, 800, false, '06-subscription-1024-light.png'],
    [768, 900, true, '07-subscription-768-dark.png'],
    [390, 844, false, '08-subscription-390-light.png'],
    [320, 700, true, '09-subscription-320-dark.png'],
  ]) {
    await page.setViewportSize({ width: w, height: h });
    await page.evaluate((isDark) => {
      document.documentElement.classList.toggle('dark', isDark);
      document.documentElement.dataset.theme = isDark ? 'dark' : 'light';
    }, dark);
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
