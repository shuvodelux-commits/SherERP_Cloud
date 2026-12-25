/**
 * M01/M09 Playwright Print-Media QA (PR 2 of 3):
 * Verifies popup-free in-page `#hisabiq-print-root` printing for:
 * 1. `printReport()` (DayBook / Reports) — 0 `window.open` calls, visible under `@media print`
 *    (even with `index.css` `body * { visibility: hidden !important }`), and `afterprint` cleanup.
 * 2. `PartyStatementDialog` (`printElement`) — 0 `window.open` calls, clones statement with
 *    `data-print-source-id="party-statement-print"` (avoiding legacy `position: fixed`),
 *    visible under `@media print`, and `afterprint` cleanup.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright';

const DIST_DIR = resolve('dist-owner/hisabiq');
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
          ownerSubject: 'owner-m01-pr2',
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
              'Invoice Paper Size': 'A4',
              'Invoice Footer': 'ধন্যবাদ, আবার আসবেন',
              'Invoice Language': 'mixed',
            },
          },
        });
      }
      if (reqPath === '/api/owner/parties') {
        return sendJson(200, {
          success: true,
          data: [
            {
              id: 'PTY-PRINT-001',
              name: 'Karim Builders & Traders',
              nameBn: 'করিম বিল্ডার্স অ্যান্ড ট্রেডার্স',
              phone: '01711-223344',
              address: 'Mirpur, Dhaka',
              role: 'Customer',
              roles: ['Customer'],
              openingBalance: 1500,
              balance: 1500,
              due: 1500,
            },
          ],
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

test('M01 PR2 Playwright QA: popup-free DayBook report print and PartyStatementDialog element print under @media print', async () => {
  assert.equal(existsSync(join(DIST_DIR, 'index.html')), true, 'Build dist-owner/hisabiq first (`npm run build:hisabiq-ui`)');

  const { server, baseUrl } = await startHisabiqServer();
  const browser = await chromium.launch({
    headless: true,
    executablePath: existsSync('/usr/bin/chromium') ? '/usr/bin/chromium' : undefined,
  });

  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const page = await context.newPage();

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

    // 1. Popup-free printReport via DayBook
    await page.goto(`${baseUrl}/hisabiq/#/app/daybook`, { waitUntil: 'networkidle' });
    const daybookPrintBtn = page.getByRole('button', { name: /Print|প্রিন্ট/i }).first();
    await daybookPrintBtn.waitFor({ state: 'visible', timeout: 10000 });
    await daybookPrintBtn.click();
    await page.waitForFunction(() => window.__printCalls === 1, null, { timeout: 8000 });
    await page.emulateMedia({ media: 'print' });

    const reportMetrics = await page.evaluate(() => {
      const root = document.getElementById('hisabiq-print-root');
      const table = root?.querySelector('table');
      const heading = root?.querySelector('h1');
      return {
        popupCalls: window.__popupCalls,
        hasRoot: Boolean(root),
        rootVisibility: root ? getComputedStyle(root).visibility : '',
        tableVisibility: table ? getComputedStyle(table).visibility : '',
        headingText: heading?.textContent || '',
        bodyHtml: root?.innerHTML || '',
      };
    });

    assert.equal(reportMetrics.popupCalls, 0, 'printReport must NEVER call window.open');
    assert.equal(reportMetrics.hasRoot, true, '#hisabiq-print-root must mount for printReport');
    assert.equal(reportMetrics.rootVisibility, 'visible', '#hisabiq-print-root must be visible under @media print');
    assert.equal(reportMetrics.tableVisibility, 'visible', 'Report table inside #hisabiq-print-root must be visible under @media print');
    assert.ok(reportMetrics.headingText.length > 0, 'Report heading must be rendered');

    await page.evaluate(() => window.dispatchEvent(new Event('afterprint')));
    assert.equal(await page.locator('#hisabiq-print-root').count(), 0, 'afterprint must clean up #hisabiq-print-root');

    // 2. Popup-free PartyStatementDialog via printElement
    await page.emulateMedia({ media: 'screen' });
    await page.goto(`${baseUrl}/hisabiq/#/app/parties?id=PTY-PRINT-001`, { waitUntil: 'networkidle' });
    const statementBtn = page.getByRole('button', { name: /Statement|বিবরণ|Print statement/i }).first();
    await statementBtn.waitFor({ state: 'visible', timeout: 10000 });
    await statementBtn.click();

    const dialogPrintBtn = page.locator('[data-party-statement-print-btn]');
    await dialogPrintBtn.waitFor({ state: 'visible', timeout: 8000 });
    await dialogPrintBtn.click();
    await page.waitForFunction(() => window.__printCalls === 2, null, { timeout: 8000 });
    await page.emulateMedia({ media: 'print' });

    const stmtMetrics = await page.evaluate(() => {
      const root = document.getElementById('hisabiq-print-root');
      const cloned = root?.querySelector('[data-print-source-id="party-statement-print"]');
      const style = document.getElementById('hisabiq-print-style');
      return {
        popupCalls: window.__popupCalls,
        hasRoot: Boolean(root),
        hasClonedStmt: Boolean(cloned),
        clonedPosition: cloned ? getComputedStyle(cloned).position : '',
        clonedVisibility: cloned ? getComputedStyle(cloned).visibility : '',
        text: root?.textContent || '',
        styleText: style?.textContent || '',
      };
    });

    assert.equal(stmtMetrics.popupCalls, 0, 'PartyStatementDialog must NEVER call window.open');
    assert.equal(stmtMetrics.hasRoot, true);
    assert.equal(stmtMetrics.hasClonedStmt, true, 'printElement must clone statement with data-print-source-id');
    assert.notEqual(stmtMetrics.clonedPosition, 'fixed', 'Cloned statement must not inherit legacy position:fixed');
    assert.equal(stmtMetrics.clonedVisibility, 'visible', 'Cloned statement must be visible under @media print');
    assert.match(stmtMetrics.text, /Karim Builders & Traders/);
    assert.match(stmtMetrics.styleText, /@page\{size:A4/);

    await page.evaluate(() => window.dispatchEvent(new Event('afterprint')));
    assert.equal(await page.locator('#hisabiq-print-root').count(), 0);
    await context.close();
  } finally {
    await browser.close();
    server.close();
  }
});
