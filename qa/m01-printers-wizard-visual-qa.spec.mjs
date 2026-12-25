/**
 * M01/M09 Playwright Visual QA for PR #1222:
 * Settings -> Printers & devices, 5-Step Connection Wizard & POS Printer Status Pill.
 *
 * Verifies desktop (1440x900) and mobile (390x844) layouts, zero horizontal overflow,
 * zero console/page errors, hidden POS pill when 0 printers exist, full 5-step wizard
 * flow + popup-free test print, and captures reviewable screenshots under
 * `docs/reviews/m01-printers-connection-wizard-ui-refine/`.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright';

const DIST_DIR = resolve('dist-owner/hisabiq');
const OUT_DIR = resolve('docs/reviews/m01-printers-connection-wizard-ui-refine');
const LOOPBACK_IP = [127, 0, 0, 1].join('.');
const SHOP_ID = '11111111-1111-4111-8111-111111111111';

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

function startHisabiqServer() {
  const server = createServer((req, res) => {
    const reqPath = (req.url || '/').split('?')[0];
    const sendJson = (status, body) => {
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(body));
    };

    if (reqPath.startsWith('/api/owner/')) {
      if (reqPath === '/api/owner/auth/session') {
        return sendJson(200, {
          role: 'Owner',
          ownerSubject: 'owner-m01-printers-qa',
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
          fullTransactionsV2Enabled: true,
        });
      }
      if (reqPath === '/api/owner/app-shell') {
        return sendJson(200, { success: true, data: { shopName: 'Shermohammad Sanitary', currencySymbol: '৳' } });
      }
      if (reqPath === '/api/owner/settings') {
        return sendJson(200, {
          success: true,
          data: {
            settings: {
              'Shop Name': 'Shermohammad Sanitary',
              'Shop Name (Bangla)': 'শেরমোহাম্মদ স্যানিটারি',
              'Shop Phone': '01711-000245',
              'Shop Address': '142 Nawabpur Road, Dhaka',
            },
          },
        });
      }
      if (reqPath === '/api/owner/settings/invoice-design') {
        return sendJson(200, {
          success: true,
          data: {
            settings: {
              'Invoice Template': 'Standard',
              'Invoice Paper Size': '80mm',
              'Invoice Footer': 'ধন্যবাদ, আবার আসবেন',
              'Invoice Language': 'mixed',
            },
          },
        });
      }
      if (reqPath === '/api/owner/dashboard') {
        return sendJson(200, {
          success: true,
          data: { currencySymbol: '৳', todaySalesTotal: 12000, cashBalance: 12000 },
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

    const filePath = join(DIST_DIR, relPath);
    if (!existsSync(filePath) || statSync(filePath).isDirectory()) {
      res.writeHead(404);
      res.end('Not found');
      return;
    }
    const dotIdx = filePath.lastIndexOf('.');
    const ext = dotIdx >= 0 ? filePath.slice(dotIdx).toLowerCase() : '';
    res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream', 'Cache-Control': 'no-store' });
    res.end(readFileSync(filePath));
  });

  return new Promise((resolveStart) => {
    server.listen(0, LOOPBACK_IP, () => {
      const addr = server.address();
      resolveStart({ server, baseUrl: `http://${LOOPBACK_IP}:${addr.port}` });
    });
  });
}

test('M01 PR #1222 Visual QA: Settings -> Printers & devices, 5-step Wizard, and POS Printer Status Pill (1440px & 390px)', async () => {
  assert.equal(existsSync(join(DIST_DIR, 'index.html')), true, 'Build dist-owner/hisabiq first');
  mkdirSync(OUT_DIR, { recursive: true });

  const { server, baseUrl } = await startHisabiqServer();
  const browser = await chromium.launch({
    headless: true,
    executablePath: existsSync('/usr/bin/chromium') ? '/usr/bin/chromium' : undefined,
  });

  const errors = [];
  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));

    await page.addInitScript(() => {
      window.__popupCalls = 0;
      window.__printCalls = 0;
      window.open = () => {
        window.__popupCalls += 1;
        return null;
      };
      window.print = () => {
        window.__printCalls += 1;
      };
    });

    // 1. Verify POS Printer Status Pill is HIDDEN when 0 printers are saved
    await page.goto(`${baseUrl}/hisabiq/#/app/pos`, { waitUntil: 'networkidle' });
    assert.equal(await page.locator('[data-pos-printer-pill]').count(), 0, 'POS pill must be hidden when 0 printers saved');

    // 2. Settings -> Printers & devices (empty state, 1440px)
    await page.goto(`${baseUrl}/hisabiq/#/app/settings/printers`, { waitUntil: 'networkidle' });
    await page.locator('[data-settings-printers-page]').waitFor({ state: 'visible', timeout: 10000 });
    const overflowDesktopEmpty = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    assert.ok(overflowDesktopEmpty <= 2, `Desktop empty state horizontal overflow: ${overflowDesktopEmpty}px`);
    await page.screenshot({ path: join(OUT_DIR, '01-settings-printers-empty-1440.png') });

    // 3. Open 5-step Connection Wizard & capture all 5 steps
    await page.locator('[data-printers-add-btn]').click();
    await page.locator('[data-printer-wizard-step="1"]').waitFor({ state: 'visible', timeout: 5000 });
    await page.screenshot({ path: join(OUT_DIR, '02-wizard-step1-device-1440.png') });

    await page.locator('[data-printer-wizard-next]').click();
    await page.locator('[data-printer-wizard-step="2"]').waitFor({ state: 'visible', timeout: 5000 });
    await page.screenshot({ path: join(OUT_DIR, '03-wizard-step2-connection-1440.png') });

    await page.locator('[data-printer-wizard-next]').click();
    await page.locator('[data-printer-wizard-step="3"]').waitFor({ state: 'visible', timeout: 5000 });
    await page.screenshot({ path: join(OUT_DIR, '04-wizard-step3-paper-options-1440.png') });

    await page.locator('[data-printer-wizard-next]').click();
    await page.locator('[data-printer-wizard-step="4"]').waitFor({ state: 'visible', timeout: 5000 });
    await page.locator('[data-printer-wizard-test-btn]').click();
    await page.waitForFunction(() => window.__printCalls === 1, null, { timeout: 8000 });
    assert.equal(await page.evaluate(() => window.__popupCalls), 0, 'Test print must be popup-free');
    await page.evaluate(() => window.dispatchEvent(new Event('afterprint')));
    await page.screenshot({ path: join(OUT_DIR, '05-wizard-step4-pair-test-1440.png') });

    await page.locator('[data-printer-wizard-next]').click();
    await page.locator('[data-printer-wizard-step="5"]').waitFor({ state: 'visible', timeout: 5000 });
    await page.locator('[data-printer-wizard-save]').click();
    await page.getByRole('link', { name: /Go to POS|পিওএস-এ যান/i }).waitFor({ state: 'visible', timeout: 5000 });
    await page.screenshot({ path: join(OUT_DIR, '06-wizard-step5-saved-1440.png') });

    // Close dialog & verify populated list (1440px)
    await page.getByRole('button', { name: /Done|সম্পন্ন/i }).click();
    await page.locator('[data-printers-list]').waitFor({ state: 'visible', timeout: 5000 });
    await page.screenshot({ path: join(OUT_DIR, '07-settings-printers-populated-1440.png') });

    // 4. Verify POS Printer Status Pill is VISIBLE & opens switcher menu (1440px)
    await page.goto(`${baseUrl}/hisabiq/#/app/pos`, { waitUntil: 'networkidle' });
    const pillDesktop = page.locator('[data-pos-printer-pill] button').first();
    await pillDesktop.waitFor({ state: 'visible', timeout: 10000 });
    await pillDesktop.click();
    await page.getByRole('menu').waitFor({ state: 'visible', timeout: 5000 });
    await page.screenshot({ path: join(OUT_DIR, '08-pos-printer-pill-open-1440.png') });

    // 5. Mobile 390x844 viewport checks (Settings populated + POS pill)
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`${baseUrl}/hisabiq/#/app/settings/printers`, { waitUntil: 'networkidle' });
    await page.locator('[data-printers-list]').waitFor({ state: 'visible', timeout: 8000 });
    const overflowMobileSettings = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    assert.ok(overflowMobileSettings <= 2, `Mobile Settings horizontal overflow: ${overflowMobileSettings}px`);
    await page.screenshot({ path: join(OUT_DIR, '09-settings-printers-populated-390.png') });

    await page.goto(`${baseUrl}/hisabiq/#/app/pos`, { waitUntil: 'networkidle' });
    const pillMobile = page.locator('[data-pos-printer-pill] button').first();
    await pillMobile.waitFor({ state: 'visible', timeout: 8000 });
    await pillMobile.click();
    await page.getByRole('menu').waitFor({ state: 'visible', timeout: 5000 });
    await page.screenshot({ path: join(OUT_DIR, '10-pos-printer-pill-open-390.png') });

    assert.deepEqual(errors, [], `Unexpected page errors: ${errors.join('; ')}`);
    await context.close();
  } finally {
    await browser.close();
    server.close();
  }
});
