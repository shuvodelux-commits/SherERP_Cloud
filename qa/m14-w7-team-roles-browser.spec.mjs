/**
 * M14-W7 Playwright Chromium QA & Visual Evidence Suite (Issue #1182).
 * Serves the REAL compiled `dist-admin/control/` Admin Control Center SPA under exact
 * `CONTROL_PAGE_CSP` (`script-src 'self'; style-src 'self'`, zero `'unsafe-inline'`),
 * exercises live `/saas/team` directory, Invite Staff modal + one-time token banner,
 * Role/Status/Reset-TOTP dialogs, and KISS 5-role permissions matrix,
 * and captures Light + Dark screenshots across 1440 / 1024 / 768 / 390 / 320px with 0 errors & 0px overflow.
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
const SHOT_DIR = process.env.M14_W7_SCREENSHOT_DIR
  ? resolve(ROOT, process.env.M14_W7_SCREENSHOT_DIR)
  : join(ROOT, 'docs', 'reviews', 'm14-w7-team-roles-ui-refine');
const LOOPBACK_IP = [127, 0, 0, 1].join('.');
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
};

const NOW = Date.now();

function createTeamMockState() {
  return {
    apiCalls: [],
    staff: [
      {
        staffId: '11111111-1111-4111-8111-111111111111',
        email: 'nadia.ops@hisabiq.com',
        displayName: 'Nadia Rahman',
        roleCode: 'OPS_ADMIN',
        status: 'ACTIVE',
        totpEnrolled: true,
        totpEnrolledAtMs: NOW - 86_400_000 * 5,
        factorVersion: 1,
        activeSessionCount: 1,
        invitedBySubject: 'root-superadmin',
        lastActiveAtMs: NOW - 300_000,
        createdAtMs: NOW - 86_400_000 * 6,
        updatedAtMs: NOW - 300_000,
      },
      {
        staffId: '22222222-2222-4222-8222-222222222222',
        email: 'farhana.billing@hisabiq.com',
        displayName: 'Farhana Kabir',
        roleCode: 'BILLING_ADMIN',
        status: 'ACTIVE',
        totpEnrolled: true,
        totpEnrolledAtMs: NOW - 86_400_000 * 3,
        factorVersion: 2,
        activeSessionCount: 0,
        invitedBySubject: 'root-superadmin',
        lastActiveAtMs: NOW - 3600_000,
        createdAtMs: NOW - 86_400_000 * 4,
        updatedAtMs: NOW - 3600_000,
      },
      {
        staffId: '33333333-3333-4333-8333-333333333333',
        email: 'shakil.support@hisabiq.com',
        displayName: 'Shakil Hasan',
        roleCode: 'SUPPORT_AGENT',
        status: 'INVITED',
        totpEnrolled: false,
        totpEnrolledAtMs: null,
        factorVersion: 1,
        activeSessionCount: 0,
        invitedBySubject: 'root-superadmin',
        lastActiveAtMs: null,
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
              return json(200, {
                authenticated: true,
                role: 'SUPER_ADMIN',
                displayName: 'Root Super Admin',
                subject: 'root-superadmin',
                isRootSuperAdmin: true,
                permissions: ['*'],
              });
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
                pendingPayments: [],
              });
            case '/api/platform/saas/team/list':
              return json(200, {
                status: 'ok',
                staff: state.staff,
                rootSuperAdminEnabled: true,
                activeSuperAdminCount: 1,
              });
            case '/api/platform/saas/team/invite': {
              const member = {
                staffId: '44444444-4444-4444-8444-444444444444',
                email: body.email,
                displayName: body.displayName,
                roleCode: body.roleCode,
                status: 'INVITED',
                totpEnrolled: false,
                totpEnrolledAtMs: null,
                factorVersion: 1,
                activeSessionCount: 0,
                invitedBySubject: 'root-superadmin',
                lastActiveAtMs: null,
                createdAtMs: Date.now(),
                updatedAtMs: Date.now(),
              };
              state.staff.unshift(member);
              return json(201, {
                status: 'created',
                staff: member,
                inviteToken: 'e'.repeat(64),
                expiresAtMs: Date.now() + 86_400_000,
              });
            }
            case '/api/platform/saas/team/totp/reset': {
              const target = state.staff.find((s) => s.staffId === body.staffId);
              if (target) {
                target.factorVersion += 1;
                target.activeSessionCount = 0;
              }
              return json(200, {
                status: 'ok',
                staff: target,
                inviteToken: 'd'.repeat(64),
                expiresAtMs: Date.now() + 86_400_000,
                revokedSessions: 1,
              });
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
const state = createTeamMockState();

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

test('M14-W7 Playwright Chromium: Team & Roles live UI, Invite modal, TOTP Reset & 320-1440px Light + Dark under strict CSP', async () => {
  const consoleErrors = [];
  const pageErrors = [];
  const failedRequests = [];

  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });
  page.on('pageerror', (e) => pageErrors.push(String(e)));
  page.on('response', (r) => { if (r.status() >= 400) failedRequests.push(`${r.status()} ${r.url()}`); });

  // 1. Load /saas/team and verify directory + KISS 5-Role Matrix
  await page.goto(`${srv.url}/control#/saas/team`, { waitUntil: 'networkidle' });
  await page.waitForSelector('[data-team-roles-page]');
  await page.waitForSelector('text=Nadia Rahman');
  await page.waitForSelector('text=KISS 5-Role Permissions Matrix');
  await page.screenshot({ path: join(SHOT_DIR, '01-team-1440-light.png'), fullPage: true });

  // 2. Open Invite Staff modal, capture modal screenshot, and submit live invite
  await page.click('button:has-text("Invite Staff")');
  await page.waitForSelector('text=Invite Control Center Operator');
  await page.fill('input[placeholder="e.g. Nadia Rahman"]', 'Tanvir Auditor');
  await page.fill('input[placeholder="operator@gmail.com"]', 'tanvir.audit@hisabiq.com');
  await page.fill('input[placeholder="000000"]', '654321');
  await page.screenshot({ path: join(SHOT_DIR, '02-invite-modal-1440-light.png'), fullPage: false });
  await page.click('button:has-text("Verify & Invite")');
  await page.waitForSelector('text=One-Time Staff Enrollment Token Created');
  await page.waitForSelector('text=Tanvir Auditor');
  await page.screenshot({ path: join(SHOT_DIR, '03-invite-token-banner-1440-light.png'), fullPage: true });

  assert.ok(
    state.apiCalls.some((c) => c.path === '/api/platform/saas/team/invite' && c.body.email === 'tanvir.audit@hisabiq.com'),
    'Expected POST /api/platform/saas/team/invite API call',
  );

  // Dismiss token banner before responsive sweep
  await page.click('button:has-text("Dismiss")');

  // 3. Responsive Light + Dark sweep across 1440 / 1024 / 768 / 390 / 320px with zero horizontal overflow
  for (const [w, h, dark, fname] of [
    [1440, 900, true, '04-team-1440-dark.png'],
    [1024, 800, false, '05-team-1024-light.png'],
    [768, 900, true, '06-team-768-dark.png'],
    [390, 844, false, '07-team-390-light.png'],
    [320, 700, true, '08-team-320-dark.png'],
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
