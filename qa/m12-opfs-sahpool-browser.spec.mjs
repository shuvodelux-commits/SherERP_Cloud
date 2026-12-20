import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join, resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { chromium } from 'playwright';
import { buildHisabiqReact } from '../scripts/build-hisabiq-react.mjs';

const DIST_DIR = resolve('dist-owner/hisabiq');
const SHOP_ID = '14b0d3af-fa43-4018-8882-62b7efa90276';
const SCREENSHOT_DIR = process.env.HISABIQ_SCREENSHOT_DIR
  ? resolve(process.env.HISABIQ_SCREENSHOT_DIR)
  : '';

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

async function captureScreenshot(page, name) {
  if (!SCREENSHOT_DIR) return;
  mkdirSync(SCREENSHOT_DIR, { recursive: true });
  await page.screenshot({ path: join(SCREENSHOT_DIR, name), fullPage: true });
}

let server;
let browser;
let baseUrl;
let wasmRequests = [];
let conflictSaleOnce = false;
let salePosts = [];
let deltaSyncPosts = 0;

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
          deltaSyncEnabled: true,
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
      if (pathname === '/api/owner/v2/sales' && req.method === 'POST') {
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        const raw = Buffer.concat(chunks).toString('utf8');
        let parsed = {};
        try { parsed = JSON.parse(raw || '{}'); } catch { parsed = {}; }
        salePosts.push(parsed);
        if (conflictSaleOnce) {
          conflictSaleOnce = false;
          res.writeHead(409, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
          res.end(JSON.stringify({
            success: false,
            message: 'Stock quantity changed on server while offline.',
          }));
          return;
        }
        res.writeHead(201, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify({
          success: true,
          data: { invoiceId: 'INV-2026-0999' },
        }));
        return;
      }
      if (pathname === '/api/owner/sync/delta' && req.method === 'POST') {
        deltaSyncPosts += 1;
        res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify({
          success: true,
          data: {
            format: 'hisabiq-delta-sync-v1',
            shopId: SHOP_ID,
            generatedAtMs: Date.now(),
            fullRefreshRequired: false,
            slices: {
              sales: {
                mode: 'incremental',
                cursor: 'v1:1797770000000:1',
                watermarkMs: 1797770000000,
                fullRefreshRequired: false,
                upserts: [
                  {
                    invoiceId: 'INV-2026-0999',
                    date: '2026-12-20',
                    partyId: 'PTY-000001',
                    partyName: 'Karim Traders',
                    total: 2940,
                    paid: 2940,
                    due: 0,
                    status: 'Posted',
                  },
                ],
                deletes: [],
              },
            },
            cursors: [
              { slice: 'sales', cursor: 'v1:1797770000000:1', watermarkMs: 1797770000000 },
            ],
            deniedSlices: [],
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

test('P3-T5 Chromium E2E: default-OFF Phase 3 write-path toggle, offline POS queue -> 409 conflict inspector -> Retry -> delta sync at 1440px & 390px', async () => {
  wasmRequests = [];
  salePosts = [];
  deltaSyncPosts = 0;
  conflictSaleOnce = true;

  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  const pageErrors = [];
  const consoleErrors = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });

  try {
    await page.goto(`${baseUrl}/hisabiq`, { waitUntil: 'networkidle' });
    await page.waitForSelector('#erp-main', { timeout: 15_000 });
    await page.evaluate(() => { window.location.hash = '#/app/settings/offline'; });

    const card = page.locator('[data-local-storage-shadow-card]');
    await card.waitFor({ state: 'visible', timeout: 15_000 });

    // 1. Phase 3 write-path flag is strictly default-OFF
    const initialFlag = await page.evaluate(() => localStorage.getItem('hisabiq_local_sqlite_write_path_v1'));
    assert.equal(initialFlag, null, 'Phase 3 write-path flag must be default-OFF');

    // 2. Opt into local mirror + Phase 3 offline write-path toggle
    await card.locator('[data-slot="switch"]').first().click();
    await page.locator('[data-local-storage-write-path-toggle] [data-slot="switch"]').waitFor({ state: 'visible', timeout: 5_000 });
    await page.locator('[data-local-storage-write-path-toggle] [data-slot="switch"]').click();
    await page.waitForFunction(
      () => localStorage.getItem('hisabiq_local_sqlite_write_path_v1') === '1',
      null,
      { timeout: 5_000 },
    );

    // 3. Reload so OPFS-SAHPool initializes cleanly with Phase 3 sharing the single OPFS Worker
    await page.reload({ waitUntil: 'networkidle' });
    await card.waitFor({ state: 'visible', timeout: 15_000 });
    await page.waitForFunction(
      () => (document.querySelector('[data-local-storage-shadow-card]')?.textContent || '').includes('Verified'),
      null,
      { timeout: 20_000 },
    );

    // 4. Queue an offline POS sale with strict UUID-v4 operationId directly in IndexedDB outbox while offline
    const opId = '99999999-9999-4999-8999-999999999999';
    await page.evaluate(async ({ operationId, shopId }) => {
      const db = await new Promise((resolveDb, rejectDb) => {
        const req = indexedDB.open('shererp-offline-v1', 1);
        req.onsuccess = () => resolveDb(req.result);
        req.onerror = () => rejectDb(req.error);
      });
      await new Promise((resolveTx, rejectTx) => {
        const tx = db.transaction('outbox', 'readwrite');
        tx.objectStore('outbox').put({
          operationId,
          shopId,
          endpoint: '/api/owner/v2/sales',
          method: 'POST',
          payload: {
            operationId,
            customerName: 'Karim Traders',
            total: 2940,
            paid: 2940,
          },
          createdAtMs: Date.now(),
          status: 'queued',
          retryCount: 0,
        });
        tx.oncomplete = () => { db.close(); resolveTx(); };
        tx.onerror = () => { db.close(); rejectTx(tx.error); };
      });
    }, { operationId: opId, shopId: SHOP_ID });

    // Trigger Sync now -> server returns 409 Conflict -> Bilingual Conflict Inspector displays cleanly
    await page.locator('[data-settings-live-offline] button', { hasText: 'Sync now' }).click();
    const inspector = page.locator('[data-offline-conflict-inspector]');
    await inspector.waitFor({ state: 'visible', timeout: 15_000 });

    const inspectorText = await inspector.innerText();
    assert.match(inspectorText, /POS Sale/);
    assert.match(inspectorText, /Karim Traders/);
    assert.match(inspectorText, /Stock quantity changed on server while offline/);
    assert.doesNotMatch(inspectorText, /\/api\/owner\//, 'Conflict inspector must never show raw API paths');

    // Capture 1440px desktop screenshot + verify zero horizontal overflow
    const desktopOverflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    assert.ok(desktopOverflow <= 1, `Desktop 1440px Offline Conflict Inspector overflow: ${desktopOverflow}px`);
    await captureScreenshot(page, '09-desktop-1440-m12-phase3-conflict-inspector.png');

    // Capture 390px mobile screenshot + verify zero horizontal overflow
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(200);
    const mobileOverflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    assert.ok(mobileOverflow <= 1, `Mobile 390px Offline Conflict Inspector overflow: ${mobileOverflow}px`);
    await captureScreenshot(page, '10-mobile-390-m12-phase3-conflict-inspector.png');

    // 5. Click Retry -> await both the 201 retry response AND the post-retry POST /api/owner/sync/delta response
    await page.setViewportSize({ width: 1440, height: 900 });
    const retrySaleResPromise = page.waitForResponse(
      (res) => res.url().endsWith('/api/owner/v2/sales') && res.request().method() === 'POST' && res.status() === 201,
      { timeout: 15_000 },
    );
    const deltaSyncResPromise = page.waitForResponse(
      (res) => res.url().endsWith('/api/owner/sync/delta') && res.request().method() === 'POST' && res.status() === 200,
      { timeout: 15_000 },
    );

    await inspector.locator('button', { hasText: 'Retry' }).click();
    await Promise.all([retrySaleResPromise, deltaSyncResPromise]);
    await inspector.waitFor({ state: 'detached', timeout: 15_000 });
    await page.waitForFunction(
      () => (document.querySelector('[data-settings-live-offline]')?.textContent || '').includes('No pending offline writes'),
      null,
      { timeout: 10_000 },
    );

    assert.equal(salePosts.length, 2, 'Sale must be retried with the exact original UUID-v4 operationId');
    assert.equal(salePosts[0].operationId, opId);
    assert.equal(salePosts[1].operationId, opId);
    assert.ok(deltaSyncPosts >= 1, 'POST /api/owner/sync/delta must run after conflict retry succeeds');

    assert.deepEqual(pageErrors, [], `Unexpected page errors: ${pageErrors.join(' | ')}`);
    const unexpectedConsoleErrors = consoleErrors.filter(
      (e) => !/Failed to load resource: the server responded with a status of 409/i.test(e),
    );
    assert.deepEqual(
      unexpectedConsoleErrors,
      [],
      `Unexpected console errors: ${unexpectedConsoleErrors.join(' | ')}`,
    );
  } finally {
    await context.close();
  }
});

test('P4-T3 Chromium E2E: live POS offline sale writes directly to Local SQLite OPFS outbox (0 IndexedDB duplicates) and auto-replays + delta-syncs on reconnect', async () => {
  wasmRequests = [];
  salePosts = [];
  deltaSyncPosts = 0;
  conflictSaleOnce = false;

  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  const pageErrors = [];
  const consoleErrors = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });

  try {
    // 1. Boot online and opt into Local SQLite mirror + Phase 3/4 offline write-path
    await page.goto(`${baseUrl}/hisabiq`, { waitUntil: 'networkidle' });
    await page.waitForSelector('#erp-main', { timeout: 15_000 });
    await page.evaluate(() => { window.location.hash = '#/app/settings/offline'; });

    const card = page.locator('[data-local-storage-shadow-card]');
    await card.waitFor({ state: 'visible', timeout: 15_000 });
    await card.locator('[data-slot="switch"]').first().click();
    await page.locator('[data-local-storage-write-path-toggle] [data-slot="switch"]').waitFor({ state: 'visible', timeout: 5_000 });
    await page.locator('[data-local-storage-write-path-toggle] [data-slot="switch"]').click();
    await page.waitForFunction(
      () => localStorage.getItem('hisabiq_local_sqlite_write_path_v1') === '1',
      null,
      { timeout: 5_000 },
    );

    await page.reload({ waitUntil: 'networkidle' });
    await card.waitFor({ state: 'visible', timeout: 15_000 });
    await page.waitForFunction(
      () => (document.querySelector('[data-local-storage-shadow-card]')?.textContent || '').includes('Verified'),
      null,
      { timeout: 20_000 },
    );

    // 2. Open live POS, add Basin Mixer Tap (৳1,450), and set Exact Cash payment
    await page.evaluate(() => { window.location.hash = '#/app/pos'; });
    const posRoot = page.locator('[data-pos-compact]');
    await posRoot.waitFor({ state: 'visible', timeout: 15_000 });
    await posRoot.locator('button', { hasText: 'Basin Mixer Tap' }).first().click();
    const checkout = page.locator('[data-pos-checkout]');
    await checkout.locator('button', { hasText: 'Exact' }).click();

    // 3. Go genuinely offline and complete the POS sale through the live UI review dialog
    await context.setOffline(true);
    await page.waitForFunction(() => navigator.onLine === false, null, { timeout: 5_000 });

    await checkout.locator('[data-erp-workflow-action="complete"]').click();
    const confirmBtn = page.locator('[role="dialog"] button', { hasText: 'Confirm sale' });
    await confirmBtn.waitFor({ state: 'visible', timeout: 10_000 });
    await confirmBtn.click();

    const completedDialog = page.locator('[role="dialog"]', { hasText: 'Sale completed' });
    await completedDialog.waitFor({ state: 'visible', timeout: 10_000 });

    // Zero HTTP posts while offline AND zero duplicates in IndexedDB outbox (stored in OPFS SQLite only)
    assert.equal(salePosts.length, 0, 'Must not dispatch HTTP sale while offline');
    const idbOutboxCount = await page.evaluate(async () => {
      const db = await new Promise((resolveDb, rejectDb) => {
        const req = indexedDB.open('shererp-offline-v1', 1);
        req.onsuccess = () => resolveDb(req.result);
        req.onerror = () => rejectDb(req.error);
      });
      return new Promise((resolveTx, rejectTx) => {
        const tx = db.transaction('outbox', 'readonly');
        const countReq = tx.objectStore('outbox').count();
        countReq.onsuccess = () => { db.close(); resolveTx(countReq.result); };
        countReq.onerror = () => { db.close(); rejectTx(countReq.error); };
      });
    });
    assert.equal(idbOutboxCount, 0, 'Opted-in live POS offline sale must enqueue in Local SQLite OPFS without duplicating in IndexedDB');

    // 4. Inspect Settings -> Offline while still offline: queued SQLite POS Sale renders cleanly
    await page.keyboard.press('Escape');
    await page.evaluate(() => { window.location.hash = '#/app/settings/offline'; });
    const offlinePanel = page.locator('[data-settings-live-offline]');
    await offlinePanel.waitFor({ state: 'visible', timeout: 15_000 });
    await page.waitForFunction(
      () => {
        const txt = document.querySelector('[data-settings-live-offline]')?.textContent || '';
        return txt.includes('POS Sale') && txt.includes('1,450');
      },
      null,
      { timeout: 10_000 },
    );

    const desktopOverflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    assert.ok(desktopOverflow <= 1, `Desktop 1440px live POS offline queue overflow: ${desktopOverflow}px`);
    await captureScreenshot(page, '11-desktop-1440-m12-phase4-live-pos-offline-queue.png');

    // 5. Reconnect online WITHOUT clicking Sync now -> SessionProvider auto-replays SQLite outbox + pulls delta sync
    const saleReplayResPromise = page.waitForResponse(
      (res) => res.url().endsWith('/api/owner/v2/sales') && res.request().method() === 'POST' && res.status() === 201,
      { timeout: 15_000 },
    );
    const deltaSyncResPromise = page.waitForResponse(
      (res) => res.url().endsWith('/api/owner/sync/delta') && res.request().method() === 'POST' && res.status() === 200,
      { timeout: 15_000 },
    );

    await context.setOffline(false);
    await Promise.all([saleReplayResPromise, deltaSyncResPromise]);

    await page.waitForFunction(
      () => (document.querySelector('[data-settings-live-offline]')?.textContent || '').includes('No pending offline writes'),
      null,
      { timeout: 15_000 },
    );

    assert.equal(salePosts.length, 1, 'Live POS offline sale must auto-replay exactly once on reconnect');
    assert.match(
      String(salePosts[0].operationId || ''),
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
      'Replayed live POS sale must carry strict RFC 4122 UUID-v4 operationId',
    );
    assert.equal(salePosts[0].total, 1450);
    assert.equal(salePosts[0].items?.[0]?.productId, 'PRD-000002');
    assert.ok(deltaSyncPosts >= 1, 'Auto-reconnect must trigger POST /api/owner/sync/delta after SQLite outbox replay');

    assert.deepEqual(pageErrors, [], `Unexpected page errors: ${pageErrors.join(' | ')}`);
    assert.deepEqual(consoleErrors, [], `Unexpected console errors: ${consoleErrors.join(' | ')}`);
  } finally {
    await context.close();
  }
});
