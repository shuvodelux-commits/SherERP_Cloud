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
              'Shop Phone': '01686-402240',
              'Shop Address': 'Gurudaspur, Natore',
              'Currency Symbol': '৳',
              'Timezone': 'Asia/Dhaka',
              'Invoice Template': 'Standard',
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
              'Invoice Template': 'Standard',
              'Invoice Paper Size': 'A4',
              'Invoice Language': 'mixed',
              'Invoice Accent Color': '#0d7c74',
              'Invoice Footer Note': 'Thank you for your business!',
            },
            logoDataUri: null,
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

test('Phase 1–6 Playwright (1440px & 390px): /hisabiq boots live Dashboard, Products, Parties, Finance & all 6 Invoice Designs in Settings, gates unavailable modules, reloads offline from IndexedDB, and captures screenshots', async () => {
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

    // 2. Phase 3: Live Products & Inventory online + FIFO stock lots tab
    await page.evaluate(() => { window.location.hash = '#/app/products'; });
    await page.waitForSelector('[data-shererp-products][data-shererp-products-source="live"]', { timeout: 15_000 });
    const productsText = await page.locator('[data-shererp-products]').innerText();
    assert.match(productsText, /BSRM MS Rod 12mm/);
    assert.match(productsText, /Crown Cement 50kg/);
    assert.match(productsText, /৳96\.5/);
    const productsDesktopOverflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    assert.ok(productsDesktopOverflow <= 1, `Desktop 1440px Products overflow detected: ${productsDesktopOverflow}px`);
    await snap(page, '06-desktop-1440-products-online.png');

    await page.click('[data-shererp-products-tab="lots"]');
    await page.waitForSelector('[data-shererp-lot-row="LOT-000001"]', { timeout: 10_000 });

    // 3. Phase 4: Live Parties & Ledgers online (strictly non-netting gross balances)
    await page.evaluate(() => { window.location.hash = '#/app/parties'; });
    await page.waitForSelector('[data-shererp-parties][data-shererp-parties-source="live"]', { timeout: 15_000 });
    const partiesText = await page.locator('[data-shererp-parties]').innerText();
    assert.match(partiesText, /Rahim Traders/);
    assert.match(partiesText, /Karim Hardware/);
    assert.match(partiesText, /৳5,000/);
    assert.match(partiesText, /৳1,200\.55/);
    assert.match(partiesText, /৳20,000/);
    assert.match(partiesText, /৳3,500/);
    const partiesDesktopOverflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    assert.ok(partiesDesktopOverflow <= 1, `Desktop 1440px Parties overflow detected: ${partiesDesktopOverflow}px`);
    await snap(page, '08-desktop-1440-parties-online.png');

    // 4. Phase 5: Live Finance, Cash/Bank & Expenses online
    await page.evaluate(() => { window.location.hash = '#/app/finance'; });
    await page.waitForSelector('[data-shererp-finance][data-shererp-finance-source="live"]', { timeout: 15_000 });
    const financeText = await page.locator('[data-shererp-finance]').innerText();
    assert.match(financeText, /DBBL Main Business/);
    assert.match(financeText, /bKash Merchant/);
    assert.match(financeText, /৳1,73,500/);
    assert.match(financeText, /৳5,00,000/);
    const financeDesktopOverflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    assert.ok(financeDesktopOverflow <= 1, `Desktop 1440px Finance overflow detected: ${financeDesktopOverflow}px`);
    await snap(page, '10-desktop-1440-finance-online.png');

    await page.click('[data-shererp-finance-tab="expenses"]');
    await page.waitForSelector('[data-shererp-expense-row="EXP-000001"]', { timeout: 10_000 });

    // 5. Phase 6: Live Settings & all 6 HisabIQ Invoice Designs unlocked
    await page.evaluate(() => { window.location.hash = '#/app/settings'; });
    await page.waitForSelector('[data-shererp-settings][data-shererp-settings-source="live"]', { timeout: 15_000 });
    const settingsText = await page.locator('[data-shererp-settings]').innerText();
    assert.match(settingsText, /6 \/ 6 Unlocked/);
    for (const designName of ['Standard', 'Classic', 'Compact', 'Modern', 'Elegant', 'Bold']) {
      assert.match(settingsText, new RegExp(designName), `Expected invoice design ${designName} in Settings`);
    }
    // Switch to Bold design and verify live InvoiceDocument preview updates
    await page.locator('[data-shererp-design-gallery] [role="radio"]').nth(5).click();
    await page.waitForSelector('[data-shererp-invoice-preview][data-design="bold"]', { timeout: 10_000 });
    const settingsDesktopOverflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    assert.ok(settingsDesktopOverflow <= 1, `Desktop 1440px Settings overflow detected: ${settingsDesktopOverflow}px`);
    await snap(page, '12-desktop-1440-settings-invoice-designs.png');

    // 6. Spot-check gated modules (route & tab level, including #/app/finance?tab=cheques)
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

    // Pending adapter panel (never preview demo data)
    await page.evaluate(() => { window.location.hash = '#/app/pos'; });
    await page.waitForSelector('[data-shererp-pending-adapter]', { timeout: 10_000 });

    // Return to Dashboard
    await page.evaluate(() => { window.location.hash = '#/app/dashboard'; });
    await page.waitForSelector('[data-shererp-dashboard][data-shererp-dashboard-source="live"]', { timeout: 10_000 });

    // 7. Offline transition + full browser reload while completely offline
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

    // 8. Mobile 390px viewport check (offline Dashboard, Products, Parties, Finance, Settings + back online)
    await page.setViewportSize({ width: 390, height: 844 });
    const mobileOfflineOverflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    assert.ok(mobileOfflineOverflow <= 1, `Mobile 390px offline overflow detected: ${mobileOfflineOverflow}px`);
    await snap(page, '04-mobile-390-dashboard-offline.png');

    await page.evaluate(() => { window.location.hash = '#/app/products'; });
    await page.waitForSelector('[data-shererp-products][data-shererp-products-source="offline-cache"]', { timeout: 10_000 });
    const mobileProductsText = await page.locator('[data-shererp-products]').innerText();
    assert.match(mobileProductsText, /BSRM MS Rod 12mm/);
    assert.match(mobileProductsText, /Crown Cement 50kg/);
    const mobileProductsOverflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    assert.ok(mobileProductsOverflow <= 1, `Mobile 390px offline Products overflow detected: ${mobileProductsOverflow}px`);
    await snap(page, '07-mobile-390-products-offline.png');

    await page.evaluate(() => { window.location.hash = '#/app/parties'; });
    await page.waitForSelector('[data-shererp-parties][data-shererp-parties-source="offline-cache"]', { timeout: 10_000 });
    const mobilePartiesText = await page.locator('[data-shererp-parties]').innerText();
    assert.match(mobilePartiesText, /Rahim Traders/);
    assert.match(mobilePartiesText, /Karim Hardware/);
    const mobilePartiesOverflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    assert.ok(mobilePartiesOverflow <= 1, `Mobile 390px offline Parties overflow detected: ${mobilePartiesOverflow}px`);
    await snap(page, '09-mobile-390-parties-offline.png');

    await page.evaluate(() => { window.location.hash = '#/app/finance'; });
    await page.waitForSelector('[data-shererp-finance][data-shererp-finance-source="offline-cache"]', { timeout: 10_000 });
    const mobileFinanceText = await page.locator('[data-shererp-finance]').innerText();
    assert.match(mobileFinanceText, /DBBL Main Business/);
    assert.match(mobileFinanceText, /bKash Merchant/);
    const mobileFinanceOverflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    assert.ok(mobileFinanceOverflow <= 1, `Mobile 390px offline Finance overflow detected: ${mobileFinanceOverflow}px`);
    await snap(page, '11-mobile-390-finance-offline.png');

    await page.evaluate(() => { window.location.hash = '#/app/settings'; });
    await page.waitForSelector('[data-shererp-settings][data-shererp-settings-source="offline-cache"]', { timeout: 10_000 });
    await page.waitForSelector('[data-shererp-invoice-preview][data-design="bold"]', { timeout: 10_000 });
    const mobileSettingsOverflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    assert.ok(mobileSettingsOverflow <= 1, `Mobile 390px offline Settings overflow detected: ${mobileSettingsOverflow}px`);
    await snap(page, '13-mobile-390-settings-offline.png');

    await page.evaluate(() => { window.location.hash = '#/app/dashboard'; });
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
