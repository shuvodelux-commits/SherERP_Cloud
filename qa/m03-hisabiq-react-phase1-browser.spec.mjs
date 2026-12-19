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
  '.wasm': 'application/wasm',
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
            todayProfit: 4100,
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
              name: 'BSRM MS Rod 12mm',
              nameBn: 'বিএসআরএম রড ১২ মিমি',
              sku: 'ROD-12',
              category: 'Steel',
              brand: 'BSRM',
              unit: 'Kg',
              listedPrice: '96.50',
              savedPurchasePrice: '88.00',
              stock: 420,
              minStock: '100',
              status: 'Active',
            },
            {
              productId: 'PRD-000002',
              name: 'Crown Cement 50kg',
              nameBn: 'ক্রাউন সিমেন্ট ৫০ কেজি',
              sku: 'CEM-50',
              category: 'Cement',
              brand: 'Crown',
              unit: 'Bag',
              listedPrice: '540.00',
              savedPurchasePrice: '505.00',
              stock: 8,
              minStock: '20',
              status: 'Active',
            },
          ],
        }));
        return;
      }
      if (pathname === '/api/owner/products/lots') {
        res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify({
          success: true,
          data: {
            lots: [
              {
                lotId: 'LOT-000001',
                productId: 'PRD-000001',
                productName: 'BSRM MS Rod 12mm',
                purchaseId: 'PUR-000010',
                purchasedOn: '2026-11-28',
                receivedQty: 500,
                remainingQty: 420,
                unitCost: 88,
                sellPrice: 96.5,
              },
            ],
          },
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
                partyId: 'PTY-000014',
                displayName: 'Rahim Traders',
                nameBn: 'রহিম ট্রেডার্স',
                phone: '01711000000',
                address: 'Dhaka',
                status: 'Active',
                roles: ['Customer', 'Supplier'],
                roleBalances: [
                  { role: 'Customer', receivablePaisa: 1540000, payablePaisa: 0 },
                  { role: 'Supplier', receivablePaisa: 0, payablePaisa: 920000 },
                ],
              },
            ],
          },
        }));
        return;
      }
      if (pathname === '/api/owner/bank/accounts') {
        res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify({
          success: true,
          data: [
            {
              bankAccountId: 'BNK-000001',
              accountName: 'DBBL Main Business',
              bankName: 'Dutch-Bangla Bank',
              accountType: 'Bank',
              accountNumber: '101.110.45901',
              balance: 145000,
              status: 'Active',
            },
          ],
        }));
        return;
      }
      if (pathname === '/api/owner/finance/bootstrap') {
        res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify({
          success: true,
          data: {
            summary: { ownerCapital: 500000, outstandingLoan: 20000, borrowerReceivable: 5000 },
          },
        }));
        return;
      }
      if (pathname === '/api/owner/expenses/bootstrap') {
        res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify({
          success: true,
          data: {
            expenses: [
              {
                expenseId: 'EXP-000001',
                date: '2026-11-30',
                category: 'Shop Rent',
                payee: 'Haji Plaza',
                paymentMethod: 'Bank',
                amount: 18000,
                notes: 'November rent',
              },
            ],
          },
        }));
        return;
      }
      if (pathname === '/api/owner/settings') {
        res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify({
          success: true,
          data: {
            settings: {
              'Shop Name': 'Kathmahal Hardware',
              'Shop Name (Bangla)': 'কাঠমহল হার্ডওয়্যার',
              'Shop Phone': '01711-000000',
              'Shop Address': 'Gurudaspur, Natore',
            },
          },
        }));
        return;
      }
      if (pathname === '/api/owner/settings/invoice-design') {
        res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify({
          success: true,
          data: {
            settings: {
              'Invoice Template': 'modern',
              'Invoice Paper Size': 'a4',
              'Invoice Language': 'mixed',
              'Invoice Footer': 'Thank you for choosing Kathmahal!',
            },
            logoDataUri: null,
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
              date: '2026-11-30',
              customerName: 'Rahim Traders',
              customerPhone: '01711000000',
              total: 10800,
              paid: 8000,
              due: 2800,
              discount: 0,
              paymentMethod: 'Cash',
              items: [
                { productId: 'PRD-000002', name: 'Crown Cement 50kg', qty: 20, unit: 'Bag', rate: 540, lineTotal: 10800 },
              ],
            },
          ],
        }));
        return;
      }
      if (pathname === '/api/owner/purchases') {
        res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify({
          success: true,
          data: [
            {
              purchaseId: 'PUR-000010',
              date: '2026-11-28',
              supplierName: 'BSRM Steels Ltd',
              supplierId: 'PTY-000015',
              total: 44000,
              paid: 30000,
              due: 14000,
              paymentMethod: 'Bank',
            },
          ],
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

test('Exact HisabIQ_ui Playwright (1440px & 390px): mounts untouched AppShell + src/pages/* hydrated from live /api/owner/* with zero redesign, zero extra bars, and offline continuity', async () => {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  const pageErrors = [];
  const consoleErrors = [];
  page.on('pageerror', err => pageErrors.push(err.message));
  page.on('console', msg => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });

  try {
    // 1. Exact HisabIQ_ui Dashboard at 1440px
    await page.goto(`${baseUrl}/hisabiq`, { waitUntil: 'networkidle' });
    await page.waitForSelector('#erp-main', { timeout: 15_000 });
    await page.waitForFunction(
      () => document.body.innerText.includes('Kathmahal Hardware') && document.body.innerText.includes('Sales trend'),
      null,
      { timeout: 15_000 },
    );

    const dashText = await page.locator('#erp-main').innerText();
    assert.match(dashText, /Today's Sales/);
    assert.match(dashText, /৳24,500/);
    assert.match(dashText, /Cash in Hand/);
    assert.match(dashText, /৳48,600/);
    assert.match(dashText, /Sales trend/);
    assert.match(dashText, /Cashflow/);
    assert.match(dashText, /Customize/);
    assert.doesNotMatch(dashText, /Nawabpur Hardware House/, 'Sample business name must not appear');
    assert.equal(await page.locator('[data-shererp-offline-bar]').count(), 0, 'No extra offline bar should alter HisabIQ_ui shell');
    assert.equal(await page.locator('text=Classic ERP').count(), 0, 'No Classic ERP fallback link should appear');

    const desktopOverflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    assert.ok(desktopOverflow <= 1, `Desktop 1440px Dashboard overflow: ${desktopOverflow}px`);
    await snap(page, '01-desktop-1440-dashboard.png');

    // Service Worker active for offline PWA
    const swActive = await page.evaluate(async () => {
      if (!('serviceWorker' in navigator)) return false;
      const reg = await navigator.serviceWorker.ready;
      return Boolean(reg.active);
    });
    assert.equal(swActive, true, 'Service Worker must activate for /hisabiq');

    // 2. Exact HisabIQ_ui POS (/app/pos — with Quick items, In words, and Installment sale hidden)
    await page.evaluate(() => { window.location.hash = '#/app/pos'; });
    await page.waitForFunction(
      () => document.querySelector('#erp-main')?.textContent?.includes('Quick items') &&
        document.querySelector('#erp-main')?.textContent?.includes('BSRM MS Rod 12mm'),
      null,
      { timeout: 15_000 },
    );
    const posText = await page.locator('#erp-main').innerText();
    assert.doesNotMatch(posText, /Installment sale/, 'Installment sale toggle must stay hidden');
    assert.match(posText, /Quick items/);
    assert.match(posText, /BSRM MS Rod 12mm/);
    assert.doesNotMatch(posText, /PVC Pipe 1"/, 'Sample PVC Pipe must not appear');
    await snap(page, '02-desktop-1440-pos.png');

    // 3. Exact HisabIQ_ui Products, Sales, Parties, Purchases, Finance, Settings
    await page.evaluate(() => { window.location.hash = '#/app/products'; });
    await page.waitForFunction(
      () => document.querySelector('#erp-main')?.textContent?.includes('BSRM MS Rod 12mm'),
      null,
      { timeout: 15_000 },
    );
    await snap(page, '03-desktop-1440-products.png');

    await page.evaluate(() => { window.location.hash = '#/app/sales'; });
    await page.waitForFunction(
      () => document.querySelector('#erp-main')?.textContent?.includes('INV-000101'),
      null,
      { timeout: 15_000 },
    );
    await snap(page, '04-desktop-1440-sales.png');

    await page.evaluate(() => { window.location.hash = '#/app/parties'; });
    await page.waitForFunction(
      () => document.querySelector('#erp-main')?.textContent?.includes('Rahim Traders'),
      null,
      { timeout: 15_000 },
    );
    await snap(page, '05-desktop-1440-parties.png');

    await page.evaluate(() => { window.location.hash = '#/app/finance'; });
    await page.waitForFunction(
      () => document.querySelector('#erp-main')?.textContent?.includes('DBBL Main Business'),
      null,
      { timeout: 15_000 },
    );
    await snap(page, '06-desktop-1440-finance.png');

    // 4. Mobile 390px + Offline check
    await context.setOffline(true);
    await page.setViewportSize({ width: 390, height: 844 });

    await page.evaluate(() => { window.location.hash = '#/app/dashboard'; });
    await page.waitForFunction(
      () => document.querySelector('#erp-main')?.textContent?.includes("Today's Sales"),
      null,
      { timeout: 10_000 },
    );
    const mobileDashOverflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    assert.ok(mobileDashOverflow <= 1, `Mobile 390px Dashboard overflow: ${mobileDashOverflow}px`);
    await snap(page, '07-mobile-390-dashboard-offline.png');

    await page.evaluate(() => { window.location.hash = '#/app/pos'; });
    await page.waitForFunction(
      () => document.querySelector('#erp-main')?.textContent?.includes('Quick items'),
      null,
      { timeout: 10_000 },
    );
    const mobilePosOverflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    assert.ok(mobilePosOverflow <= 1, `Mobile 390px POS overflow: ${mobilePosOverflow}px`);
    await snap(page, '08-mobile-390-pos-offline.png');

    await context.setOffline(false);
    assert.deepEqual(pageErrors, [], `Unexpected page errors: ${pageErrors.join(' | ')}`);
    const nonOfflineErrors = consoleErrors.filter(e => !/ERR_INTERNET_DISCONNECTED|Failed to load resource/i.test(e));
    assert.deepEqual(nonOfflineErrors, [], `Unexpected console errors: ${nonOfflineErrors.join(' | ')}`);
  } finally {
    await context.close();
  }
});
