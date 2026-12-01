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
      if (pathname === '/api/owner/cash-session') {
        res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify({
          success: true,
          data: {
            sessionId: 'CS-2026-12-01',
            status: 'OPEN',
            businessDate: '2026-12-01',
            openingBalancePaisa: 150000,
            expectedClosingPaisa: 245000,
          },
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
                roles: ['Customer', 'Supplier', 'Lender'],
                sourceIds: { Customer: 'CUS-000001', Supplier: 'SUP-000007' },
                roleBalances: [
                  { role: 'Customer', receivablePaisa: 500000, payablePaisa: 0 },
                  { role: 'Supplier', receivablePaisa: 0, payablePaisa: 120055 },
                  { role: 'Lender', receivablePaisa: 0, payablePaisa: 2000000 },
                ],
              },
              {
                partyId: 'PTY-000015',
                displayName: 'BSRM Steels Ltd',
                nameBn: 'বিএসআরএম স্টিলস',
                phone: '01812000000',
                address: 'Chattogram',
                status: 'Active',
                roles: ['Supplier', 'Vendor'],
                sourceIds: {},
                roleBalances: [
                  { role: 'Supplier', receivablePaisa: 0, payablePaisa: 1400000 },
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
            {
              bankAccountId: 'BNK-000002',
              accountName: 'bKash Merchant',
              bankName: 'bKash',
              accountType: 'MFS',
              accountNumber: '01711009988',
              balance: 28500,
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
            summary: {
              ownerCapital: 500000,
              ownerAdvance: 15000,
              outstandingLoan: 20000,
              lenderCredit: 0,
              borrowerReceivable: 3500,
              borrowerCredit: 0,
            },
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
              'Currency Symbol': '৳',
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
              'Invoice Accent Color': '#0d7c74',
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
              supplierBillRef: 'BILL-889',
              total: 44000,
              paid: 30000,
              due: 14000,
              paymentMethod: 'Bank',
              items: [
                { productId: 'PRD-000001', name: 'BSRM MS Rod 12mm', qty: 500, unit: 'Kg', unitCost: 88, lineTotal: 44000 },
              ],
            },
          ],
        }));
        return;
      }
      if (pathname === '/api/owner/purchase-returns') {
        res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify({ success: true, data: [] }));
        return;
      }
      if (pathname === '/api/owner/returns/history') {
        res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify({ success: true, data: [] }));
        return;
      }
      if (pathname === '/api/owner/pos/drafts') {
        res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify({ success: true, data: [] }));
        return;
      }
      if (pathname === '/api/owner/pos/cash-sale' && req.method === 'POST') {
        res.writeHead(201, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify({ success: true, invoiceId: 'INV-000102' }));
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

test('SB-01..SB-04 Playwright (1440px & 390px): /hisabiq mounts untouched ConnectedProducts, ConnectedPos, ConnectedSales, ConnectedParties & ConnectedPurchases workspaces, shows Coming Soon, and works offline', async () => {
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

    const desktopOverflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    assert.ok(desktopOverflow <= 1, `Desktop 1440px overflow detected: ${desktopOverflow}px`);
    await snap(page, '01-desktop-1440-dashboard-online.png');

    const swActive = await page.evaluate(async () => {
      if (!('serviceWorker' in navigator)) return false;
      const reg = await navigator.serviceWorker.ready;
      return Boolean(reg.active);
    });
    assert.equal(swActive, true, 'Service Worker must activate for /hisabiq');

    // 2. SB-02: Exact untouched ConnectedProductsWorkspace
    await page.evaluate(() => { window.location.hash = '#/app/products'; });
    await page.waitForSelector('[data-connected-products-workspace]', { timeout: 15_000 });
    await page.waitForFunction(
      () => document.querySelector('[data-connected-products-workspace]')?.textContent?.includes('BSRM MS Rod 12mm'),
      null,
      { timeout: 15_000 },
    );
    await snap(page, '06-desktop-1440-products-online.png');

    // 3. SB-03: Exact untouched ConnectedPosWorkspace
    await page.evaluate(() => { window.location.hash = '#/app/pos'; });
    await page.waitForSelector('[data-connected-pos-workspace]', { timeout: 15_000 });
    await page.waitForSelector('#pos-product-search', { timeout: 15_000 });
    await page.click('#pos-product-search');
    await page.fill('#pos-product-search', 'BSRM');
    await page.waitForSelector('#pos-product-listbox', { timeout: 15_000 });
    await page.waitForFunction(
      () => document.querySelector('#pos-product-listbox')?.textContent?.includes('BSRM MS Rod 12mm'),
      null,
      { timeout: 15_000 },
    );
    await snap(page, '13-desktop-1440-pos-online.png');

    // 4. SB-03: Exact untouched ConnectedSalesWorkspace
    await page.evaluate(() => { window.location.hash = '#/app/sales'; });
    await page.waitForSelector('[data-connected-sales-workspace]', { timeout: 15_000 });
    await page.waitForFunction(
      () => document.querySelector('[data-connected-sales-workspace]')?.textContent?.includes('INV-000101'),
      null,
      { timeout: 15_000 },
    );
    await snap(page, '14-desktop-1440-sales-online.png');

    // 5. SB-04: Exact untouched ConnectedPartiesWorkspace
    await page.evaluate(() => { window.location.hash = '#/app/parties'; });
    await page.waitForSelector('[data-connected-parties-workspace]', { timeout: 15_000 });
    await page.waitForFunction(
      () => document.querySelector('[data-connected-parties-workspace]')?.textContent?.includes('Rahim Traders'),
      null,
      { timeout: 15_000 },
    );
    const partiesOverflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    assert.ok(partiesOverflow <= 1, `Desktop 1440px ConnectedPartiesWorkspace overflow detected: ${partiesOverflow}px`);
    await snap(page, '08-desktop-1440-parties-online.png');

    // 6. SB-04: Exact untouched ConnectedPurchasesWorkspace
    await page.evaluate(() => { window.location.hash = '#/app/purchases'; });
    await page.waitForSelector('[data-connected-purchases]', { timeout: 15_000 });
    await page.waitForFunction(
      () => document.querySelector('[data-connected-purchases]')?.textContent?.includes('PUR-000010'),
      null,
      { timeout: 15_000 },
    );
    const purchasesOverflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    assert.ok(purchasesOverflow <= 1, `Desktop 1440px ConnectedPurchasesWorkspace overflow detected: ${purchasesOverflow}px`);
    await snap(page, '15-desktop-1440-purchases-online.png');

    // 7. Existing Finance & Settings views
    await page.evaluate(() => { window.location.hash = '#/app/finance'; });
    await page.waitForSelector('[data-shererp-finance][data-shererp-finance-source="live"]', { timeout: 15_000 });
    await page.evaluate(() => { window.location.hash = '#/app/settings'; });
    await page.waitForSelector('[data-shererp-settings][data-shererp-settings-source="live"]', { timeout: 15_000 });

    // 8. Spot-check Coming Soon modules
    const gatedChecks = [
      ['#/app/quotations', /Coming Soon[\s\S]*Quotations & Estimates/i],
      ['#/app/finance?tab=cheques', /Coming Soon[\s\S]*Cheques Register/i],
      ['#/app/accounts?tab=trial', /Coming Soon[\s\S]*Double-Entry GL/i],
    ];
    for (const [hash, expectedRe] of gatedChecks) {
      await page.evaluate(h => { window.location.hash = h; }, hash);
      await page.waitForSelector('[data-shererp-gated-module]', { timeout: 10_000 });
      const text = await page.locator('[data-shererp-gated-module]').innerText();
      assert.match(text, expectedRe, `Expected Coming Soon panel for ${hash}, got: ${text}`);
    }

    // 9. Offline + Mobile 390px zero-overflow check on untouched ConnectedParties & ConnectedPurchases
    await context.setOffline(true);
    await page.waitForSelector('[data-shererp-offline-bar][data-online="false"]', { timeout: 10_000 });
    await page.setViewportSize({ width: 390, height: 844 });

    await page.evaluate(() => { window.location.hash = '#/app/parties'; });
    await page.waitForSelector('[data-connected-parties-workspace]', { timeout: 10_000 });
    const mobilePartiesOverflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    assert.ok(mobilePartiesOverflow <= 1, `Mobile 390px offline ConnectedPartiesWorkspace overflow detected: ${mobilePartiesOverflow}px`);
    await snap(page, '18-mobile-390-parties-offline.png');

    await page.evaluate(() => { window.location.hash = '#/app/purchases'; });
    await page.waitForSelector('[data-connected-purchases]', { timeout: 10_000 });
    const mobilePurchasesOverflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    assert.ok(mobilePurchasesOverflow <= 1, `Mobile 390px offline ConnectedPurchasesWorkspace overflow detected: ${mobilePurchasesOverflow}px`);
    await snap(page, '19-mobile-390-purchases-offline.png');

    await context.setOffline(false);
    await page.waitForSelector('[data-shererp-offline-bar][data-online="true"]', { timeout: 10_000 });

    assert.deepEqual(pageErrors, [], `Unexpected page errors: ${pageErrors.join(' | ')}`);
    const nonOfflineErrors = consoleErrors.filter(e => !/ERR_INTERNET_DISCONNECTED|Failed to load resource/i.test(e));
    assert.deepEqual(nonOfflineErrors, [], `Unexpected console errors: ${nonOfflineErrors.join(' | ')}`);
  } finally {
    await context.close();
  }
});
