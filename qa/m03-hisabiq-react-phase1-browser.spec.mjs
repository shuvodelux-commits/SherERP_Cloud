import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join, resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { chromium } from 'playwright';
import { buildHisabiqReact } from '../scripts/build-hisabiq-react.mjs';

const DIST_DIR = resolve('dist-owner/hisabiq');
const SCREENSHOT_DIR = process.env.HISABIQ_SCREENSHOT_DIR ? resolve(process.env.HISABIQ_SCREENSHOT_DIR) : null;
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
};

let server;
let browser;
let baseUrl;

async function snap(page, filename) {
  if (!SCREENSHOT_DIR) return;
  await mkdir(SCREENSHOT_DIR, { recursive: true });
  await page.screenshot({ path: join(SCREENSHOT_DIR, filename), fullPage: true });
}

before(async () => {
  if (!existsSync(join(DIST_DIR, 'index.html')) || !existsSync(join(DIST_DIR, 'sw.js'))) {
    await buildHisabiqReact({ outputDir: DIST_DIR });
  }
  server = createServer((req, res) => {
    void (async () => {
      const url = new URL(req.url, 'http://localhost');
      const pathname = url.pathname;
      res.setHeader('X-Content-Type-Options', 'nosniff');

      if (pathname === '/api/owner/auth/session') {
        res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify({
          role: 'Owner',
          ownerSubject: 'owner-qa-1',
          shopId: 'shop-qa-001',
          dashboard: { displayName: 'Kathmahal Hardware', shopId: 'shop-qa-001' },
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
        }));
        return;
      }
      if (pathname === '/api/owner/app-shell') {
        res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify({
          success: true,
          data: { shopName: 'Kathmahal Hardware', currencySymbol: '৳' },
        }));
        return;
      }
      if (pathname === '/api/owner/dashboard') {
        res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify({
          success: true,
          data: {
            currencySymbol: '৳',
            todaySalesTotal: 24500,
            todayCollectionTotal: 19800,
            todayExpenseTotal: 3200,
            todayPurchaseTotal: 12000,
            dueReceivable: 15400,
            borrowerReceivable: 5000,
            supplierPayable: 9200,
            outstandingLoan: 20000,
            cashBalance: 48600,
            lowStockCount: 3,
          },
        }));
        return;
      }
      if (pathname === '/api/owner/auth/logout') {
        res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify({ signedOut: true }));
        return;
      }

      if (pathname === '/hisabiq' || pathname === '/hisabiq/') {
        const html = await readFile(join(DIST_DIR, 'index.html'), 'utf8');
        res.writeHead(200, { 'Content-Type': MIME['.html'], 'Cache-Control': 'no-store' });
        res.end(html);
        return;
      }
      if (pathname === '/hisabiq/sw.js') {
        const sw = await readFile(join(DIST_DIR, 'sw.js'), 'utf8');
        res.writeHead(200, {
          'Content-Type': MIME['.js'],
          'Cache-Control': 'no-cache',
          'Service-Worker-Allowed': '/hisabiq',
        });
        res.end(sw);
        return;
      }
      if (pathname === '/hisabiq/manifest.webmanifest') {
        const mf = await readFile(join(DIST_DIR, 'manifest.webmanifest'), 'utf8');
        res.writeHead(200, { 'Content-Type': MIME['.webmanifest'], 'Cache-Control': 'no-cache' });
        res.end(mf);
        return;
      }
      if (pathname.startsWith('/hisabiq/assets/')) {
        const file = pathname.slice('/hisabiq/assets/'.length);
        if (!file || file.includes('..') || file.includes('/')) {
          res.writeHead(404);
          res.end('Not found');
          return;
        }
        try {
          const data = await readFile(join(DIST_DIR, 'assets', file));
          const type = MIME[extname(file).toLowerCase()] || 'application/octet-stream';
          res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'private, max-age=31536000, immutable' });
          res.end(data);
        } catch {
          res.writeHead(404);
          res.end('Not found');
        }
        return;
      }
      res.writeHead(404);
      res.end('Not found');
    })();
  });
  await new Promise(resolveListen => server.listen(0, 'localhost', resolveListen));
  const { port } = server.address();
  baseUrl = `http://localhost:${port}`;
  const launchOpts = { headless: true };
  if (process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH) {
    launchOpts.executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH;
  } else if (!existsSync(chromium.executablePath()) && existsSync('/usr/bin/chromium')) {
    launchOpts.executablePath = '/usr/bin/chromium';
  }
  browser = await chromium.launch(launchOpts);
});

after(async () => {
  await browser?.close();
  await new Promise(resolveClose => server?.close(resolveClose));
});

test('Phase 1 & 2 Playwright (1440px & 390px): /hisabiq boots live Dashboard KPIs, gates unavailable modules, reloads offline from IndexedDB, and captures screenshots', async () => {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  const pageErrors = [];
  const consoleErrors = [];
  page.on('pageerror', err => pageErrors.push(err.message));
  page.on('console', msg => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });

  try {
    // 1. Desktop 1440px online boot + live /api/owner/dashboard KPIs
    await page.goto(`${baseUrl}/hisabiq`, { waitUntil: 'networkidle' });
    await page.waitForSelector('[data-shererp-app-shell]', { timeout: 15_000 });
    await page.waitForSelector('[data-shererp-dashboard][data-shererp-dashboard-source="live"]', { timeout: 15_000 });
    await page.waitForSelector('[data-shererp-offline-bar][data-online="true"]', { timeout: 15_000 });

    const dashText = await page.locator('[data-shererp-dashboard]').innerText();
    assert.match(dashText, /Kathmahal Hardware/);
    assert.match(dashText, /Asia\/Dhaka/);
    assert.match(dashText, /৳24,500/);
    assert.match(dashText, /৳48,600/);
    assert.match(dashText, /৳15,400/);
    assert.match(dashText, /৳9,200/);
    assert.match(dashText, /14 features present in HisabIQ UI are explicitly gated/);

    const desktopOverflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    assert.ok(desktopOverflow <= 1, `Desktop 1440px overflow detected: ${desktopOverflow}px`);
    await snap(page, '01-desktop-1440-dashboard-online.png');

    // Wait for Service Worker registration & precaching so offline reload works
    const swActive = await page.evaluate(async () => {
      if (!('serviceWorker' in navigator)) return false;
      const reg = await navigator.serviceWorker.ready;
      return Boolean(reg.active);
    });
    assert.equal(swActive, true, 'Service Worker must activate for /hisabiq');

    // 2. Spot-check gated modules (route & tab level)
    const gatedChecks = [
      ['#/app/quotations', /Quotations & Estimates/],
      ['#/app/online-sales', /Online Sales & COD/],
      ['#/app/warranty', /Warranty Management/],
      ['#/app/finance?tab=cheques', /Cheques Register/],
      ['#/app/accounts?tab=trial', /Double-Entry GL/],
      ['#/app/notifications', /Notifications & SMS/],
      ['#/app/recycle-bin', /Recycle Bin Restore/],
      ['#/app/subscription', /SaaS Admin & Subscription Billing/],
    ];
    for (const [hash, expectedRe] of gatedChecks) {
      await page.evaluate(h => { window.location.hash = h; }, hash);
      await page.waitForSelector('[data-shererp-gated-module]', { timeout: 10_000 });
      const text = await page.locator('[data-shererp-gated-module]').innerText();
      assert.match(text, expectedRe, `Expected gated panel for ${hash}, got: ${text}`);
      if (hash === '#/app/quotations') {
        await snap(page, '02-desktop-1440-gated-module.png');
      }
    }

    // Pending Phase 2-4 adapter panel (never preview demo data)
    await page.evaluate(() => { window.location.hash = '#/app/pos'; });
    await page.waitForSelector('[data-shererp-pending-adapter]', { timeout: 10_000 });

    // Return to Dashboard
    await page.evaluate(() => { window.location.hash = '#/app/dashboard'; });
    await page.waitForSelector('[data-shererp-dashboard][data-shererp-dashboard-source="live"]', { timeout: 10_000 });

    // 3. Offline transition + full browser reload while completely offline
    await context.setOffline(true);
    await page.waitForSelector('[data-shererp-offline-bar][data-online="false"]', { timeout: 10_000 });

    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('[data-shererp-app-shell]', { timeout: 15_000 });
    await page.waitForSelector('[data-shererp-dashboard][data-shererp-dashboard-source="offline-cache"]', { timeout: 15_000 });
    await page.waitForSelector('[data-shererp-offline-bar][data-online="false"]', { timeout: 15_000 });
    const offlineReloadText = await page.locator('[data-shererp-dashboard]').innerText();
    assert.match(offlineReloadText, /Kathmahal Hardware/);
    assert.match(offlineReloadText, /Offline Cached Session Active/);
    assert.match(offlineReloadText, /৳24,500/);
    assert.match(offlineReloadText, /৳48,600/);
    await snap(page, '03-desktop-1440-dashboard-offline-reload.png');

    // 4. Mobile 390px viewport check (offline + back online)
    await page.setViewportSize({ width: 390, height: 844 });
    const mobileOfflineOverflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    assert.ok(mobileOfflineOverflow <= 1, `Mobile 390px offline overflow detected: ${mobileOfflineOverflow}px`);
    await snap(page, '04-mobile-390-dashboard-offline.png');

    await context.setOffline(false);
    await page.waitForSelector('[data-shererp-offline-bar][data-online="true"]', { timeout: 10_000 });
    await page.waitForSelector('[data-shererp-dashboard][data-shererp-dashboard-source="live"]', { timeout: 10_000 });
    const mobileOnlineOverflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    assert.ok(mobileOnlineOverflow <= 1, `Mobile 390px online overflow detected: ${mobileOnlineOverflow}px`);
    await snap(page, '05-mobile-390-dashboard-online.png');

    assert.deepEqual(pageErrors, [], `Unexpected page errors: ${pageErrors.join(' | ')}`);
    const nonOfflineErrors = consoleErrors.filter(e => !/ERR_INTERNET_DISCONNECTED|Failed to load resource/i.test(e));
    assert.deepEqual(nonOfflineErrors, [], `Unexpected console errors: ${nonOfflineErrors.join(' | ')}`);
  } finally {
    await context.close();
  }
});
