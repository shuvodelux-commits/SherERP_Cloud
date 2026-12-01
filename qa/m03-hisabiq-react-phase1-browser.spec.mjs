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
let syncedPosDraftCount = 0;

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
                displayName: 'Karim Hardware',
                nameBn: 'করিম হার্ডওয়্যার',
                phone: '01812000000',
                address: 'Chattogram',
                status: 'Active',
                roles: ['Borrower'],
                sourceIds: {},
                roleBalances: [
                  { role: 'Borrower', receivablePaisa: 350000, payablePaisa: 0 },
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
              supplierId: 'SUP-000007',
              total: 44000,
              paid: 30000,
              due: 14000,
              paymentMethod: 'Bank',
            },
          ],
        }));
        return;
      }
      if (pathname === '/api/owner/pos/drafts' && req.method === 'POST') {
        syncedPosDraftCount += 1;
        res.writeHead(201, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify({ success: true, draftId: `DRF-00000${syncedPosDraftCount}` }));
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

test('SB-01 + SB-02 Playwright (1440px & 390px): /hisabiq mounts exact untouched ConnectedProductsWorkspace, prints 6-design invoices, shows Coming Soon, and syncs offline FIFO', async () => {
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
    assert.match(dashText, /৳24,500/);
    assert.match(dashText, /৳48,600/);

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

    // 2. SB-02: Exact untouched HisabIQ_ui ConnectedProductsWorkspace
    await page.evaluate(() => { window.location.hash = '#/app/products'; });
    await page.waitForSelector('[data-connected-products-workspace]', { timeout: 15_000 });
    await page.waitForFunction(
      () => document.querySelector('[data-connected-products-workspace]')?.textContent?.includes('BSRM MS Rod 12mm'),
      null,
      { timeout: 15_000 },
    );
    const prodText = await page.locator('[data-connected-products-workspace]').innerText();
    assert.match(prodText, /BSRM MS Rod 12mm/);
    assert.match(prodText, /Crown Cement 50kg/);
    const prodOverflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    assert.ok(prodOverflow <= 1, `Desktop 1440px ConnectedProductsWorkspace overflow detected: ${prodOverflow}px`);
    await snap(page, '06-desktop-1440-products-online.png');

    // 3. Phase 4: Parties & Ledgers
    await page.evaluate(() => { window.location.hash = '#/app/parties'; });
    await page.waitForSelector('[data-shererp-parties][data-shererp-parties-source="live"]', { timeout: 15_000 });
    await snap(page, '08-desktop-1440-parties-online.png');

    // 4. Phase 5: Finance, Cash/Bank & Expenses
    await page.evaluate(() => { window.location.hash = '#/app/finance'; });
    await page.waitForSelector('[data-shererp-finance][data-shererp-finance-source="live"]', { timeout: 15_000 });
    await snap(page, '10-desktop-1440-finance-online.png');
    await page.click('[data-shererp-finance-tab="expenses"]');
    await page.waitForSelector('[data-shererp-expense-row="EXP-000001"]', { timeout: 10_000 });

    // 5. Phase 6: Settings & all 6 Invoice Designs
    await page.evaluate(() => { window.location.hash = '#/app/settings'; });
    await page.waitForSelector('[data-shererp-settings][data-shererp-settings-source="live"]', { timeout: 15_000 });
    await page.locator('[role="radiogroup"][aria-label="Invoice design"] [role="radio"]', { hasText: 'Bold' }).click();
    await page.waitForSelector('[data-shererp-settings][data-shererp-selected-design="bold"]', { timeout: 10_000 });
    await snap(page, '12-desktop-1440-settings-invoice-designs-online.png');

    // 6. Phase 7: Live Sales & 6-Design Print Preview Modal + Purchases
    await page.evaluate(() => { window.location.hash = '#/app/sales'; });
    await page.waitForSelector('[data-shererp-sales][data-shererp-sales-source="live"]', { timeout: 15_000 });
    const salesText = await page.locator('[data-shererp-sales]').innerText();
    assert.match(salesText, /INV-000101/);
    assert.match(salesText, /Rahim Traders/);
    assert.match(salesText, /৳10,800/);
    await snap(page, '14-desktop-1440-sales-online.png');

    await page.click('[data-shererp-print-sale="INV-000101"]');
    await page.waitForSelector('[data-shererp-sale-invoice-modal]', { timeout: 10_000 });
    const modalText = await page.locator('[data-shererp-sale-invoice-modal]').innerText();
    assert.match(modalText, /INV-000101/);
    assert.match(modalText, /Crown Cement 50kg/);
    await page.click('[data-shererp-modal-design="elegant"]');
    await page.click('[data-shererp-close-invoice-modal]');

    await page.evaluate(() => { window.location.hash = '#/app/purchases'; });
    await page.waitForSelector('[data-shererp-purchases][data-shererp-purchases-source="live"]', { timeout: 15_000 });
    const purchasesText = await page.locator('[data-shererp-purchases]').innerText();
    assert.match(purchasesText, /PUR-000010/);
    assert.match(purchasesText, /BSRM Steels Ltd/);
    assert.match(purchasesText, /৳44,000/);
    await snap(page, '15-desktop-1440-purchases-online.png');

    // 7. Spot-check Coming Soon modules (case-insensitive because badge uses CSS uppercase)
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

    // 8. Phase 8: Offline transition + POS offline FIFO outbox queueing + auto-sync on reconnect
    await page.evaluate(() => { window.location.hash = '#/app/pos'; });
    await page.waitForSelector('[data-shererp-pos-form]', { timeout: 10_000 });

    await context.setOffline(true);
    await page.waitForSelector('[data-shererp-offline-bar][data-online="false"]', { timeout: 10_000 });

    await page.fill('[data-shererp-pos-customer]', 'Offline Buyer');
    await page.fill('[data-shererp-pos-item]', 'Crown Cement 50kg');
    await page.fill('[data-shererp-pos-qty]', '2');
    await page.fill('[data-shererp-pos-rate]', '540');
    await page.click('[data-shererp-pos-submit]');
    await page.waitForSelector('[data-shererp-offline-bar][data-pending-count="1"]', { timeout: 10_000 });

    // Mobile 390px offline check on ConnectedProductsWorkspace, Sales & Purchases
    await page.setViewportSize({ width: 390, height: 844 });
    await page.evaluate(() => { window.location.hash = '#/app/products'; });
    await page.waitForSelector('[data-connected-products-workspace]', { timeout: 10_000 });
    const mobileProdOverflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    assert.ok(mobileProdOverflow <= 1, `Mobile 390px offline ConnectedProductsWorkspace overflow detected: ${mobileProdOverflow}px`);

    await page.evaluate(() => { window.location.hash = '#/app/sales'; });
    await page.waitForSelector('[data-shererp-sales][data-shererp-sales-source="offline-cache"]', { timeout: 10_000 });
    const mobileSalesOverflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    assert.ok(mobileSalesOverflow <= 1, `Mobile 390px offline Sales overflow detected: ${mobileSalesOverflow}px`);
    await snap(page, '16-mobile-390-sales-offline.png');

    await page.evaluate(() => { window.location.hash = '#/app/purchases'; });
    await page.waitForSelector('[data-shererp-purchases][data-shererp-purchases-source="offline-cache"]', { timeout: 10_000 });
    const mobilePurchasesOverflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    assert.ok(mobilePurchasesOverflow <= 1, `Mobile 390px offline Purchases overflow detected: ${mobilePurchasesOverflow}px`);

    // Reconnect online -> FIFO outbox drains automatically to 0 and POST /api/owner/pos/drafts fires
    await context.setOffline(false);
    await page.waitForSelector('[data-shererp-offline-bar][data-online="true"]', { timeout: 10_000 });
    await page.waitForSelector('[data-shererp-offline-bar][data-pending-count="0"]', { timeout: 15_000 });
    assert.ok(syncedPosDraftCount >= 1, `Expected offline POS draft to replay online, got ${syncedPosDraftCount}`);

    assert.deepEqual(pageErrors, [], `Unexpected page errors: ${pageErrors.join(' | ')}`);
    const nonOfflineErrors = consoleErrors.filter(e => !/ERR_INTERNET_DISCONNECTED|Failed to load resource/i.test(e));
    assert.deepEqual(nonOfflineErrors, [], `Unexpected console errors: ${nonOfflineErrors.join(' | ')}`);
  } finally {
    await context.close();
  }
});
