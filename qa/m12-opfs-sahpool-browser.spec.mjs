import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join, resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { chromium } from 'playwright';
import { buildHisabiqReact } from '../scripts/build-hisabiq-react.mjs';

const DIST_DIR = resolve('dist-owner/hisabiq');
const SHOP_ID = '14b0d3af-fa43-4018-8882-62b7efa90276';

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
};

function readProductionHisabiqCsp() {
  const workerSrc = readFileSync(resolve('src/m03-owner-redemption-worker.js'), 'utf8');
  const match = workerSrc.match(/const\s+hisabiqPageCsp=\[([\s\S]*?)\]\.join\('; '\);/);
  assert.ok(match, 'Must extract hisabiqPageCsp from src/m03-owner-redemption-worker.js');
  const parts = Array.from(match[1].matchAll(/"([^"]+)"/g)).map((m) => m[1]);
  assert.ok(parts.length >= 6, 'Extracted hisabiqPageCsp must contain directives');
  return parts.join('; ');
}

let server;
let browser;
let baseUrl;
let wasmRequests = [];

before(async () => {
  if (!existsSync(join(DIST_DIR, 'index.html')) || !existsSync(join(DIST_DIR, 'sw.js'))) {
    await buildHisabiqReact({ outputDir: DIST_DIR });
  }
  const prodCsp = readProductionHisabiqCsp();

  server = createServer((req, res) => {
    void (async () => {
      const url = new URL(req.url, 'http://localhost');
      const pathname = url.pathname;
      res.setHeader('X-Content-Type-Options', 'nosniff');

      if (pathname === '/api/owner/auth/session') {
        res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify({
          role: 'Owner',
          ownerSubject: 'owner-opfs-e2e',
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
        }));
        return;
      }
      if (pathname === '/api/owner/app-shell') {
        res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify({
          success: true,
          data: { shopName: 'Shermohammad Sanitary', currencySymbol: '৳' },
        }));
        return;
      }
      if (pathname === '/api/owner/dashboard') {
        res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify({
          success: true,
          data: {
            currencySymbol: '৳',
            todaySalesTotal: 14500,
            todayCollectionTotal: 10000,
            todayExpenseTotal: 1200,
            todayPurchaseTotal: 8000,
            dueReceivable: 4500,
            borrowerReceivable: 0,
            supplierPayable: 3000,
            outstandingLoan: 0,
            cashBalance: 32000,
            todayProfit: 2800,
            lowStockCount: 1,
          },
        }));
        return;
      }
      if (pathname === '/api/owner/catalog') {
        res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify({
          data: [
            {
              productId: 'PRD-000001',
              name: 'Mirpur Ceramic 16x16',
              nameBn: 'মিরপুর সিরামিক ১৬x১৬',
              sku: 'MC-1616',
              category: 'Tiles',
              brand: 'Mirpur',
              unit: 'Box',
              listedPrice: '980.00',
              savedPurchasePrice: '750.00',
              stock: 6,
              minStock: '10',
              status: 'Active',
            },
            {
              productId: 'PRD-000002',
              name: 'Basin Mixer Tap',
              nameBn: 'বেসিন মিক্সার কল',
              sku: 'BM-02',
              category: 'Sanitary',
              brand: 'RFL',
              unit: 'Pcs',
              listedPrice: '1450.00',
              savedPurchasePrice: '1100.00',
              stock: 25,
              minStock: '5',
              status: 'Active',
            },
          ],
        }));
        return;
      }
      if (pathname === '/api/owner/parties') {
        res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify({
          success: true,
          data: {
            parties: [
              {
                partyId: 'PTY-000001',
                displayName: 'Karim Traders',
                nameBn: 'করিম ট্রেডার্স',
                phone: '01711000111',
                address: 'Dhaka',
                status: 'Active',
                roles: ['Customer'],
                roleBalances: [
                  { role: 'Customer', receivablePaisa: 450000, payablePaisa: 0 },
                ],
              },
            ],
          },
        }));
        return;
      }
      if (pathname === '/api/owner/sales') {
        res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify({
          success: true,
          data: [
            {
              invoiceId: 'INV-000101',
              date: '2026-12-19',
              customerName: 'Karim Traders',
              customerPhone: '01711000111',
              total: 14500,
              paid: 10000,
              due: 4500,
              discount: 0,
              paymentMethod: 'Cash',
            },
          ],
        }));
        return;
      }
      if (pathname === '/api/owner/bank/accounts') {
        res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify({
          success: true,
          data: [
            {
              bankAccountId: 'CASH-1',
              accountName: 'Shop Cash',
              accountType: 'Cash',
              balance: 32000,
              status: 'Active',
            },
          ],
        }));
        return;
      }
      if (pathname === '/api/owner/expenses/bootstrap') {
        res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify({
          success: true,
          data: {
            expenses: [
              { expenseId: 'EXP-1', date: '2026-12-19', category: 'Transport', amount: 1200 },
            ],
          },
        }));
        return;
      }
      if (pathname === '/api/owner/settings') {
        res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify({
          success: true,
          data: { settings: { 'Shop Name': 'Shermohammad Sanitary' } },
        }));
        return;
      }
      if (pathname.startsWith('/api/owner/')) {
        res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify({ success: true, data: [] }));
        return;
      }

      if (pathname === '/hisabiq' || pathname === '/hisabiq/') {
        const html = await readFile(join(DIST_DIR, 'index.html'), 'utf8');
        res.writeHead(200, {
          'Content-Type': MIME['.html'],
          'Cache-Control': 'no-store',
          'Content-Security-Policy': prodCsp,
          'Cross-Origin-Opener-Policy': 'same-origin-allow-popups',
        });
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
          const ext = extname(file).toLowerCase();
          const type = MIME[ext] || 'application/octet-stream';
          if (ext === '.wasm') {
            wasmRequests.push({ file, contentType: type });
          }
          res.writeHead(200, {
            'Content-Type': type,
            'Cache-Control': 'private, max-age=31536000, immutable',
          });
          res.end(data);
        } catch {
          res.writeHead(404);
          res.end('Not found');
        }
        return;
      }
      if (pathname === '/vite.svg' || pathname === '/favicon.ico') {
        res.writeHead(204);
        res.end();
        return;
      }
      res.writeHead(404);
      res.end('Not found');
    })();
  });

  await new Promise((resolveListen) => server.listen(0, 'localhost', resolveListen));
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
  await new Promise((resolveClose) => server?.close(resolveClose));
});

test('P2-T7 Chromium E2E: OPFS-SAHPool sqlite-wasm runs under production CSP without COEP, stays default-OFF, verifies parity when opted in, and clears cleanly', async () => {
  wasmRequests = [];
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  const pageErrors = [];
  const consoleErrors = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });

  try {
    // 1. Cold boot with default-OFF flag -> zero .wasm downloads & crossOriginIsolated === false
    await page.goto(`${baseUrl}/hisabiq`, { waitUntil: 'networkidle' });
    await page.waitForSelector('#erp-main', { timeout: 15_000 });
    await page.waitForFunction(
      () => document.body.innerText.includes('Shermohammad Sanitary'),
      null,
      { timeout: 15_000 },
    );

    const crossOriginIsolated = await page.evaluate(() => window.crossOriginIsolated);
    assert.equal(crossOriginIsolated, false, 'Must work without COEP / SharedArrayBuffer');
    assert.equal(wasmRequests.length, 0, 'Must NOT fetch sqlite3.wasm while shadow flag is default-OFF');

    // 2. Navigate to Settings -> Offline and verify LocalStorageShadowCard renders cleanly in Off state
    await page.evaluate(() => { window.location.hash = '#/app/settings/offline'; });
    const card = page.locator('[data-local-storage-shadow-card]');
    await card.waitFor({ state: 'visible', timeout: 15_000 });
    assert.match(await card.innerText(), /Fast local offline mirror/);
    assert.match(await card.innerText(), /Off/);

    // 3. Opt in by clicking the visible local verification mirror switch pill
    await card.locator('[data-slot="switch"]').first().click();
    await page.waitForFunction(
      () => localStorage.getItem('hisabiq_local_sqlite_shadow_v1') === '1',
      null,
      { timeout: 5_000 },
    );

    // 4. Reload /hisabiq so live hydration triggers real OPFS-SAHPool Worker + sqlite3.wasm + parity check
    await page.reload({ waitUntil: 'networkidle' });
    await card.waitFor({ state: 'visible', timeout: 15_000 });

    await page.waitForFunction(
      () => {
        const el = document.querySelector('[data-local-storage-shadow-card]');
        const txt = el?.textContent || '';
        return txt.includes('Verified') && txt.includes('Matched');
      },
      null,
      { timeout: 20_000 },
    );

    const verifiedText = await card.innerText();
    assert.match(verifiedText, /Verified/);
    assert.match(verifiedText, /Matched/);
    assert.match(verifiedText, /2 products · 1 parties/);
    assert.ok(
      wasmRequests.some((r) => r.file.endsWith('.wasm') && r.contentType === 'application/wasm'),
      'Real sqlite3.wasm must have been loaded with application/wasm MIME type',
    );

    // 5. Cutover toggle is visible & interactive
    await card.locator('[data-local-storage-cutover-toggle] [data-slot="switch"]').click();
    await page.waitForFunction(
      () => localStorage.getItem('hisabiq_local_sqlite_read_cutover_v1') === '1',
      null,
      { timeout: 5_000 },
    );

    // 6. Clear local copy wipes OPFS data and returns card to Standby
    await card.locator('[data-local-storage-shadow-clear]').click();
    await page.waitForFunction(
      () => {
        const el = document.querySelector('[data-local-storage-shadow-card]');
        return (el?.textContent || '').includes('Standby');
      },
      null,
      { timeout: 10_000 },
    );

    assert.deepEqual(pageErrors, [], `Unexpected page errors: ${pageErrors.join(' | ')}`);
    assert.deepEqual(consoleErrors, [], `Unexpected console errors: ${consoleErrors.join(' | ')}`);
  } finally {
    await context.close();
  }
});
