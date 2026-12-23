/**
 * M14-W6 Playwright Chromium QA & Visual Evidence Suite (Issue #1181).
 * Serves the REAL compiled `dist-admin/control/` Admin Control Center SPA under exact
 * `CONTROL_PAGE_CSP` (`script-src 'self'; style-src 'self'`, zero `'unsafe-inline'`),
 * stubs all 6 live Secondary Ops API groups (`/api/platform/saas/ops/*`) with zero query strings,
 * verifies Tickets, Announcements, Services, Data Requests, Knowledge Base, and SMS Sender ID Approvals,
 * and captures Light + Dark screenshots across 1440 / 1024 / 768 / 390 / 320px with 0 console/page/overflow errors.
 */
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join, resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { CONTROL_PAGE_CSP } from '../src/m03-platform-control-center-worker.js';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const DIST_CONTROL = join(ROOT, 'dist-admin', 'control');
const SHOT_DIR = process.env.M14_W6_SCREENSHOT_DIR
  ? resolve(ROOT, process.env.M14_W6_SCREENSHOT_DIR)
  : join(ROOT, 'docs', 'reviews', 'm14-w6-secondary-ops-ui-refine');
const LOOPBACK_IP = [127, 0, 0, 1].join('.');
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
};

const NOW = Date.now();
const SHOP_1 = '11111111-1111-4111-8111-111111111111';

function createOpsMockState() {
  return {
    apiCalls: [],
    tickets: [
      {
        ticketId: 'tkt-w6-1',
        ticketNumber: 'TKT-20261223-001',
        ownerAccountId: 'own-1',
        shopId: SHOP_1,
        businessName: 'Shermohammad Sanitary',
        ownerEmail: 'owner1@gmail.com',
        subject: '80mm thermal receipt layout alignment',
        category: 'TECHNICAL',
        priority: 'HIGH',
        status: 'OPEN',
        createdByActor: 'owner1',
        assignedAdmin: '',
        lastMessageAtMs: NOW - 120_000,
        resolvedAtMs: null,
        createdAtMs: NOW - 300_000,
        updatedAtMs: NOW - 120_000,
      },
    ],
    messages: [
      {
        messageId: 'msg-w6-1',
        ticketId: 'tkt-w6-1',
        authorType: 'OWNER',
        authorId: 'owner1',
        body: 'Right edge of 80mm receipt is slightly clipped on thermal printer.',
        isInternal: false,
        createdAtMs: NOW - 300_000,
      },
    ],
    announcements: [
      {
        announcementId: 'ann-w6-1',
        title: 'Scheduled Cloud Backup Window',
        titleBn: 'স্বয়ংক্রিয় ক্লাউড ব্যাকআপ আপডেট',
        body: 'Daily encrypted R2 backups run automatically at 3:00 AM BST.',
        bodyBn: 'প্রতিদিন রাত ৩টায় স্বয়ংক্রিয় R2 ব্যাকআপ সম্পন্ন হয়।',
        audience: 'ALL',
        severity: 'INFO',
        status: 'PUBLISHED',
        startsAtMs: null,
        endsAtMs: null,
        createdAtMs: NOW - 3600_000,
        updatedAtMs: NOW - 3600_000,
      },
    ],
    services: [
      {
        serviceId: 'svc-w6-1',
        serviceNumber: 'SVC-20261223-001',
        ownerAccountId: 'own-1',
        shopId: SHOP_1,
        businessName: 'Shermohammad Sanitary',
        ownerEmail: 'owner1@gmail.com',
        serviceType: 'DATA_MIGRATION',
        title: 'Import 479 sanitary & tiles SKUs',
        details: 'Map Box/Pcs and Sqft ratios from spreadsheet.',
        status: 'OPEN',
        resolutionNote: '',
        createdAtMs: NOW - 7200_000,
        updatedAtMs: NOW - 7200_000,
      },
    ],
    dataRequests: [
      {
        requestId: 'dreq-w6-1',
        requestNumber: 'DREQ-20261223-001',
        ownerAccountId: 'own-1',
        shopId: SHOP_1,
        businessName: 'Shermohammad Sanitary',
        ownerEmail: 'owner1@gmail.com',
        requestType: 'FULL_EXPORT',
        reason: 'Annual fiscal year closing archive',
        status: 'REQUESTED',
        resolutionNote: '',
        handledBySubject: '',
        createdAtMs: NOW - 5400_000,
        updatedAtMs: NOW - 5400_000,
      },
    ],
    kbArticles: [
      {
        articleId: 'kb-w6-1',
        slug: 'bkash-renewal-guide',
        title: 'How to Renew via bKash',
        titleBn: 'বিকাশে সাবস্ক্রিপশন রিনিউ',
        category: 'BILLING',
        body: 'Send exact invoice total and submit your TrxID in /app/subscription.',
        bodyBn: 'সঠিক টাকা পাঠিয়ে TrxID জমা দিন।',
        status: 'PUBLISHED',
        createdAtMs: NOW - 86400_000,
        updatedAtMs: NOW - 86400_000,
      },
    ],
    smsSenders: [
      {
        requestId: 'snd-w6-1',
        ownerAccountId: 'own-1',
        shopId: SHOP_1,
        businessName: 'Shermohammad Sanitary',
        ownerEmail: 'owner1@gmail.com',
        senderId: 'SHERERP',
        sampleMessage: 'Your invoice INV-001 due is 1,500 BDT.',
        status: 'PENDING',
        decisionNote: '',
        decidedAtMs: null,
        createdAtMs: NOW - 1800_000,
        updatedAtMs: NOW - 1800_000,
      },
    ],
  };
}

function startServer(state) {
  return new Promise((resolvePromise) => {
    const server = createServer((req, res) => {
      void (async () => {
        const url = new URL(req.url || '/', `http://${LOOPBACK_IP}`);
        const pathname = url.pathname;
        res.setHeader('X-Content-Type-Options', 'nosniff');

        if (pathname === '/control' || pathname === '/control/') {
          const html = await readFile(join(DIST_CONTROL, 'index.html'));
          res.writeHead(200, {
            'Content-Type': 'text/html; charset=utf-8',
            'Content-Security-Policy': CONTROL_PAGE_CSP,
            'Cache-Control': 'no-store',
          });
          res.end(html);
          return;
        }
        if (pathname.startsWith('/control/assets/')) {
          const file = pathname.slice('/control/assets/'.length);
          const buf = await readFile(join(DIST_CONTROL, 'assets', file)).catch(() => null);
          if (!buf) {
            res.writeHead(404);
            res.end('Not found');
            return;
          }
          res.writeHead(200, { 'Content-Type': MIME[extname(file)] || 'application/octet-stream' });
          res.end(buf);
          return;
        }

        if (pathname.startsWith('/api/')) {
          if (url.search) {
            res.writeHead(400, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: 'Query strings forbidden' }));
            return;
          }
          const chunks = [];
          for await (const c of req) chunks.push(c);
          const raw = Buffer.concat(chunks).toString('utf8');
          const body = raw ? JSON.parse(raw) : {};
          state.apiCalls.push({ path: pathname, body });
          const json = (status, data) => {
            res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
            res.end(JSON.stringify(data));
          };

          switch (pathname) {
            case '/api/platform/auth/session':
              return json(200, { authenticated: true, role: 'Super Admin', subject: 'super-admin-w6' });
            case '/api/platform/saas/inbox':
              return json(200, {
                status: 'ok',
                counts: {
                  pendingSignups: 0,
                  pendingPayments: 0,
                  pendingRefunds: 0,
                  expiringSubscriptions: 0,
                  pendingSupportRequests: 0,
                  activeSupportSessions: 0,
                },
                pendingSignups: [],
                pendingPayments: [],
                pendingRefunds: [],
                expiringSubscriptions: [],
                pendingSupportRequests: [],
                activeSupportSessions: [],
              });
            case '/api/platform/saas/shops/list':
              return json(200, {
                status: 'ok',
                shops: [{ shopId: SHOP_1, businessName: 'Shermohammad Sanitary', ownerEmail: 'owner1@gmail.com' }],
              });
            case '/api/platform/saas/sms/ledger':
              return json(200, { status: 'ok', balance: 450, entries: [] });
            case '/api/platform/saas/ops/tickets/list':
              return json(200, { status: 'ok', tickets: state.tickets });
            case '/api/platform/saas/ops/tickets/detail':
              return json(200, { status: 'ok', ticket: state.tickets[0], messages: state.messages });
            case '/api/platform/saas/ops/tickets/reply': {
              const msg = {
                messageId: `msg-${Date.now()}`,
                ticketId: body.ticketId,
                authorType: 'ADMIN',
                authorId: 'super-admin-w6',
                body: body.body,
                isInternal: Boolean(body.isInternal),
                createdAtMs: Date.now(),
              };
              state.messages.push(msg);
              if (body.status) state.tickets[0].status = body.status;
              return json(201, { status: 'created', message: msg, ticket: state.tickets[0] });
            }
            case '/api/platform/saas/ops/announcements/list':
              return json(200, { status: 'ok', announcements: state.announcements });
            case '/api/platform/saas/ops/services/list':
              return json(200, { status: 'ok', services: state.services });
            case '/api/platform/saas/ops/data-requests/list':
              return json(200, { status: 'ok', requests: state.dataRequests });
            case '/api/platform/saas/ops/kb/list':
              return json(200, { status: 'ok', articles: state.kbArticles });
            case '/api/platform/saas/ops/sms-senders/list':
              return json(200, { status: 'ok', senderRequests: state.smsSenders });
            case '/api/platform/saas/ops/sms-senders/decide': {
              const item = state.smsSenders.find((r) => r.requestId === body.requestId);
              if (item) {
                item.status = body.decision;
                item.decisionNote = body.note || '';
                item.decidedAtMs = Date.now();
              }
              return json(200, { status: 'ok', senderRequest: item });
            }
            default:
              return json(200, { status: 'ok' });
          }
        }

        res.writeHead(404);
        res.end('Not found');
      })();
    });

    server.listen(0, LOOPBACK_IP, () => {
      resolvePromise({ server, url: `http://${LOOPBACK_IP}:${server.address().port}` });
    });
  });
}

let srv;
let browser;
const state = createOpsMockState();

before(async () => {
  assert.equal(existsSync(join(DIST_CONTROL, 'index.html')), true, 'Run npm run build:admin-frontend before Playwright QA');
  await mkdir(SHOT_DIR, { recursive: true });
  srv = await startServer(state);
  const bundledPath = chromium.executablePath();
  const execPath =
    process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE ||
    (bundledPath && existsSync(bundledPath) ? undefined : existsSync('/usr/bin/chromium') ? '/usr/bin/chromium' : undefined);
  browser = await chromium.launch({ headless: true, ...(execPath ? { executablePath: execPath } : {}) });
});

after(async () => {
  await browser?.close();
  await new Promise((r) => srv?.server?.close(r));
});

test('M14-W6 Playwright Chromium: All 6 Secondary Ops Modules under strict CSP across 320-1440px Light + Dark', async () => {
  const consoleErrors = [];
  const pageErrors = [];
  const failedRequests = [];

  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });
  page.on('pageerror', (e) => pageErrors.push(String(e)));
  page.on('response', (r) => { if (r.status() >= 400) failedRequests.push(`${r.status()} ${r.url()}`); });

  // 1. Tickets page — click ticket, post reply
  await page.goto(`${srv.url}/control#/saas/tickets`, { waitUntil: 'networkidle' });
  await page.waitForSelector('[data-ops-tickets-page]');
  await page.click('text=TKT-20261223-001');
  await page.waitForSelector('text=Right edge of 80mm receipt');
  await page.fill('textarea', 'Adjusted 80mm thermal margin profile.');
  await page.click('button:has-text("Send Reply")');
  await page.waitForSelector('text=Adjusted 80mm thermal margin profile.');
  await page.screenshot({ path: join(SHOT_DIR, '01-tickets-1440-light.png'), fullPage: true });

  // 2. Announcements, Services, Data Requests, KB
  await page.goto(`${srv.url}/control#/saas/announcements`, { waitUntil: 'networkidle' });
  await page.waitForSelector('[data-ops-announcements-page]');
  await page.waitForSelector('text=Scheduled Cloud Backup Window');
  await page.screenshot({ path: join(SHOT_DIR, '02-announcements-1440-light.png'), fullPage: true });

  await page.goto(`${srv.url}/control#/saas/services`, { waitUntil: 'networkidle' });
  await page.waitForSelector('[data-ops-services-page]');
  await page.waitForSelector('text=SVC-20261223-001');

  await page.goto(`${srv.url}/control#/saas/data-requests`, { waitUntil: 'networkidle' });
  await page.waitForSelector('[data-ops-data-requests-page]');
  await page.waitForSelector('text=DREQ-20261223-001');

  await page.goto(`${srv.url}/control#/saas/knowledge`, { waitUntil: 'networkidle' });
  await page.waitForSelector('[data-ops-kb-page]');
  await page.waitForSelector('text=How to Renew via bKash');
  await page.evaluate(() => {
    document.documentElement.classList.add('dark');
    document.documentElement.dataset.theme = 'dark';
  });
  await page.waitForTimeout(80);
  await page.screenshot({ path: join(SHOT_DIR, '03-knowledge-1440-dark.png'), fullPage: true });
  await page.evaluate(() => {
    document.documentElement.classList.remove('dark');
    document.documentElement.dataset.theme = 'light';
  });

  // 3. SMS Sender ID Approvals inside /saas/sms — approve SHERERP
  await page.goto(`${srv.url}/control#/saas/sms`, { waitUntil: 'networkidle' });
  await page.waitForSelector('[data-ops-sms-senders-panel]');
  await page.waitForSelector('text=SHERERP');
  await page.click('[data-ops-sms-senders-panel] button:has-text("Approve")');
  await page.waitForSelector('[data-ops-sms-senders-panel] >> text=APPROVED');
  await page.screenshot({ path: join(SHOT_DIR, '04-sms-senders-1440-light.png'), fullPage: true });

  // 4. Responsive Light + Dark sweep across 1440 / 1024 / 768 / 390 / 320px
  await page.goto(`${srv.url}/control#/saas/tickets`, { waitUntil: 'networkidle' });
  await page.waitForSelector('[data-ops-tickets-page]');
  for (const [w, h, dark, fname] of [
    [1440, 900, true, '05-tickets-1440-dark.png'],
    [1024, 800, false, '06-tickets-1024-light.png'],
    [768, 900, true, '07-tickets-768-dark.png'],
    [390, 844, false, '08-tickets-390-light.png'],
    [320, 700, true, '09-tickets-320-dark.png'],
  ]) {
    await page.setViewportSize({ width: w, height: h });
    await page.evaluate((isDark) => {
      document.documentElement.classList.toggle('dark', isDark);
      document.documentElement.dataset.theme = isDark ? 'dark' : 'light';
    }, dark);
    await page.waitForTimeout(120);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    assert.ok(overflow <= 1, `Horizontal overflow at ${w}px (${dark ? 'dark' : 'light'}): +${overflow}px`);
    await page.screenshot({ path: join(SHOT_DIR, fname), fullPage: true });
  }

  await context.close();
  assert.deepEqual(consoleErrors, [], `Expected 0 console errors, got: ${consoleErrors.join(' | ')}`);
  assert.deepEqual(pageErrors, [], `Expected 0 page errors, got: ${pageErrors.join(' | ')}`);
  assert.deepEqual(failedRequests, [], `Expected 0 failed requests, got: ${failedRequests.join(' | ')}`);
});
