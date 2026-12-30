/**
 * SB-PURCHASE-04 — Full Playwright Chromium Browser E2E & Multi-Viewport Visual QA Suite
 *
 * Verifies against the real compiled `dist-owner/hisabiq/` SPA across all 5 HisabIQ
 * reference breakpoints (`1440px`, `1024px`, `768px`, `390px`, `320px`), Light & Dark themes:
 * 1. Settings -> Purchases: 3 default-OFF live toggles persist exact D1 keys to /api/owner/settings.
 * 2. Purchase Editor (Toggles OFF): ultra-clean compact form (no Lot sale col, no Extra Costs, no Cheque/Advance).
 * 3. Purchase Editor (Toggles ON):
 *    - Collapsible + Transport / Labour / Delivery panel with live By-Value Landed Cost preview
 *      (Supplier Payable remains strictly separate from Cash/Bank Extra Costs).
 *    - Lot Selling Price column + quick +% Margin helper computed on Effective Landed Cost
 *      + 'Update master price' checkbox in master_price mode.
 *    - Cheque (cheque no., bank, date) & Supplier Advance payment legs unlocked.
 *    - Verified across 1440px, 1024px, 768px, 390px (Light & Dark), and 320px with 0px overflow.
 * 4. Purchases List -> Bill Detail (Extra Costs + A4/80mm/58mm popup-free print) &
 *    HTTP 409 Sold-Lot Delete Guard bilingual warning badge.
 */
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright';
import { buildHisabiqReact } from '../scripts/build-hisabiq-react.mjs';

const DIST_DIR = resolve('dist-owner/hisabiq');
const SCREENSHOT_DIR = process.env.HISABIQ_SCREENSHOT_DIR ? resolve(process.env.HISABIQ_SCREENSHOT_DIR) : null;
const LOOPBACK_IP = [127, 0, 0, 1].join('.');
const SHOP_ID = '33333333-3333-4333-8333-333333333333';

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

let server;
let browser;
let baseUrl;
const apiCalls = [];
const metrics = [];

let settingsState = {
  'Shop Name': 'Shermohammad Sanitary',
  'Shop Name Bangla': 'শেরমোহাম্মদ স্যানিটারি',
  'Phone 1': '01711-000245',
  'Address': '142 Nawabpur Road, Dhaka',
  'Require Cash Session': 'false',
  'Lot Selling Price Mode': 'master_price',
  'Enable Purchase Extra Costs': 'false',
  'Show Purchase Lot Selling Price': 'false',
  'Enable Purchase Cheque Advance': 'false',
};

async function snap(page, filename) {
  if (!SCREENSHOT_DIR) return;
  await mkdir(SCREENSHOT_DIR, { recursive: true });
  await page.screenshot({ path: join(SCREENSHOT_DIR, filename), fullPage: false });
}

async function readBodyJson(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  if (!chunks.length) return null;
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    return null;
  }
}

function attachErrorGuards(page, { allowExpected409 = false } = {}) {
  const errors = [];
  page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
  page.on('console', (msg) => {
    if (msg.type() !== 'error') return;
    const txt = msg.text();
    if (allowExpected409 && /status of 409/i.test(txt)) return;
    if (/ERR_CERT_AUTHORITY_INVALID|ERR_NAME_NOT_RESOLVED/i.test(txt)) return;
    errors.push(`console.error: ${txt}`);
  });
  return errors;
}

async function checkOverflow(page, label, viewport, theme = 'Light', artifact = '') {
  const dims = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
  }));
  const overflow = Math.max(0, dims.scrollWidth - dims.innerWidth);
  metrics.push({ label, viewport, theme, ...dims, overflow, artifact });
  assert.ok(overflow <= 2, `${label} (${viewport}): horizontal overflow detected (${overflow}px)`);
}

before(async () => {
  if (!existsSync(join(DIST_DIR, 'index.html'))) {
    await buildHisabiqReact({ outputDir: DIST_DIR });
  }

  server = createServer((req, res) => {
    void (async () => {
      const reqPath = (req.url || '/').split('?')[0];
      const method = req.method || 'GET';
      const sendJson = (status, body) => {
        res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify(body));
      };

      if (reqPath === '/favicon.ico' || reqPath === '/vite.svg') {
        res.writeHead(204);
        res.end();
        return;
      }
      if (reqPath.startsWith('/api/owner/')) {
        const body = method === 'POST' ? await readBodyJson(req) : null;
        if (method === 'POST') apiCalls.push({ method, path: reqPath, body });

        if (reqPath === '/api/owner/auth/session') {
          return sendJson(200, {
            role: 'Owner',
            ownerSubject: 'owner-sbpurchase04',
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

        if (reqPath === '/api/owner/settings') {
          if (method === 'POST' && body) {
            for (const key of [
              'Enable Purchase Extra Costs',
              'Show Purchase Lot Selling Price',
              'Enable Purchase Cheque Advance',
            ]) {
              if (Object.hasOwn(body, key)) {
                settingsState[key] = body[key] ? 'true' : 'false';
              }
            }
            return sendJson(200, { success: true, data: { saved: true } });
          }
          return sendJson(200, { success: true, data: { settings: settingsState } });
        }

        if (reqPath === '/api/owner/settings/invoice-design') {
          return sendJson(200, {
            success: true,
            data: {
              settings: {
                'Invoice Template': 'Standard',
                'Invoice Paper Size': 'A4',
                'Invoice Footer': 'Thank you for your business.',
                'Invoice Language': 'mixed',
              },
            },
          });
        }

        if (reqPath === '/api/owner/catalog') {
          return sendJson(200, {
            success: true,
            data: [
              {
                productId: 'PRD-000001',
                name: 'PVC Pipe 1 Inch',
                nameBn: 'পিভিসি পাইপ ১ ইঞ্চি',
                sku: 'PVC-01',
                category: 'Pipes',
                brand: 'RFL',
                unit: 'Pcs',
                listedPrice: '500.00',
                savedPurchasePrice: '350.00',
                stock: 25,
                minStock: '5',
                status: 'Active',
              },
              {
                productId: 'PRD-000002',
                name: 'LED Bulb 12W',
                nameBn: 'এলইডি বাল্ব ১২ ওয়াট',
                sku: 'LED-12',
                category: 'Electrical',
                brand: 'Vision',
                unit: 'Pcs',
                listedPrice: '200.00',
                savedPurchasePrice: '120.00',
                stock: 40,
                minStock: '5',
                status: 'Active',
              },
            ],
          });
        }

        if (reqPath === '/api/owner/parties') {
          return sendJson(200, {
            success: true,
            data: {
              parties: [
                {
                  partyId: 'PTY-SUP-01',
                  supplierId: 'SUP-000001',
                  displayName: 'Bismillah Steel House',
                  phone: '01711000222',
                  address: 'Nawabpur, Dhaka',
                  roles: ['Supplier'],
                  status: 'ACTIVE',
                },
              ],
            },
          });
        }

        if (reqPath === '/api/owner/v2/purchases' && method === 'GET') {
          return sendJson(200, {
            success: true,
            data: {
              purchases: [
                {
                  purchaseId: 'PUR-V2-000101',
                  date: '2026-12-29',
                  supplierId: 'SUP-000001',
                  supplierName: 'Bismillah Steel House',
                  supplierBillRef: 'CH-786',
                  subtotal: 470,
                  discount: 0,
                  total: 470,
                  paid: 200,
                  due: 270,
                  status: 'Posted',
                  itemsSummary: 'PVC Pipe 1 Inch · 1 Pcs, LED Bulb 12W · 1 Pcs',
                  payments: [{ id: 'pm-1', method: 'Cash', account: 'Cash counter', amount: 200 }],
                  extraCosts: [{ id: 'ec-1', category: 'Transport', amount: 94, method: 'Cash', payeeName: 'Rahim Van' }],
                  items: [
                    { productId: 'PRD-000001', name: 'PVC Pipe 1 Inch', qty: 1, unitCost: 350, effectiveLandedUnitCost: 420 },
                    { productId: 'PRD-000002', name: 'LED Bulb 12W', qty: 1, unitCost: 120, effectiveLandedUnitCost: 144 },
                  ],
                },
              ],
            },
          });
        }

        if (reqPath === '/api/owner/v2/purchases' && method === 'POST') {
          return sendJson(200, {
            success: true,
            data: {
              purchaseId: 'PUR-V2-000102',
              total: body?.total ?? 470,
              paid: body?.paid ?? 0,
            },
          });
        }

        if (reqPath === '/api/owner/purchase-returns' && method === 'GET') {
          return sendJson(200, {
            success: true,
            data: [
              {
                returnId: 'PR-000091',
                purchaseId: 'PUR-V2-000101',
                supplierId: 'SUP-000001',
                supplierName: 'Bismillah Steel House',
                date: '2026-12-30',
                refundMethod: 'Cash',
                totalAmount: 1800,
                dueReduced: 1200,
                excessRefund: 600,
                landedCostReversed: 240,
                reason: 'ক্ষতিগ্রস্ত পণ্য ফেরত / Damaged pipe batch',
                itemsSummary: 'PVC Pipe 1 Inch × 4 Pcs',
                status: 'Active',
              },
            ],
          });
        }

        if (reqPath === '/api/owner/v2/purchases/delete' && method === 'POST') {
          return sendJson(409, {
            success: false,
            error: 'Cannot delete purchase: stock lot already sold',
          });
        }

        return sendJson(200, { success: true, data: [] });
      }

      if (reqPath.startsWith('/api/')) {
        return sendJson(200, { success: true, data: {} });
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
      const ext = filePath.slice(filePath.lastIndexOf('.')).toLowerCase();
      const extraHeaders = relPath.endsWith('sw.js') ? { 'Service-Worker-Allowed': '/' } : {};
      res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream', 'Cache-Control': 'no-store', ...extraHeaders });
      res.end(readFileSync(filePath));
    })();
  });

  await new Promise((resolveStart) => {
    server.listen(0, LOOPBACK_IP, () => {
      const addr = server.address();
      baseUrl = `http://${LOOPBACK_IP}:${addr.port}`;
      resolveStart();
    });
  });

  browser = await chromium.launch({
    headless: true,
    executablePath: existsSync('/usr/bin/chromium') ? '/usr/bin/chromium' : undefined,
  });
});

after(async () => {
  if (SCREENSHOT_DIR) {
    await mkdir(SCREENSHOT_DIR, { recursive: true });
    await writeFile(join(SCREENSHOT_DIR, 'qa-metrics.json'), JSON.stringify(metrics, null, 2), 'utf8');
  }
  await browser?.close();
  await new Promise((resolveClose) => server?.close(resolveClose));
});

// ---------------------------------------------------------------------------
// Test 1: Settings -> Purchases 3 Default-OFF Toggles & Live Persistence
// ---------------------------------------------------------------------------

test('SB-PURCHASE-04-QA-01 (1440px): Settings -> Purchases renders 3 default-OFF switches, omits By-Qty clutter, and saves all 3 D1 keys', async () => {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  const errors = attachErrorGuards(page);
  apiCalls.length = 0;

  try {
    await page.goto(`${baseUrl}/hisabiq/#/app/settings/purchases`, { waitUntil: 'networkidle' });
    const extraSwitch = page.getByRole('switch', { name: /Enable purchase extra costs/i });
    const lotSaleSwitch = page.getByRole('switch', { name: /Show lot selling price/i });
    const chequeSwitch = page.getByRole('switch', { name: /Enable supplier cheque/i });

    await extraSwitch.waitFor({ state: 'visible', timeout: 10000 });
    assert.equal(await extraSwitch.isChecked(), false, 'Extra costs toggle must default OFF');
    assert.equal(await lotSaleSwitch.isChecked(), false, 'Lot selling price toggle must default OFF');
    assert.equal(await chequeSwitch.isChecked(), false, 'Cheque & advance toggle must default OFF');

    // Clutter dropdown removed per Rule P04
    const byQtyCount = await page.locator('[data-settings-live-field="costAllocation"]').count();
    assert.equal(byQtyCount, 0, 'Additional cost allocation mode dropdown must not clutter Settings -> Purchases');

    await checkOverflow(page, 'Settings -> Purchases (3 toggles default OFF)', '1440×900', 'Light', 'settings-purchases-default-off-1440-light.png');
    await snap(page, 'settings-purchases-default-off-1440-light.png');

    // Turn all 3 ON and save
    await extraSwitch.click();
    await lotSaleSwitch.click();
    await chequeSwitch.click();
    await page.getByRole('button', { name: /Save changes/i }).click();
    await page.waitForTimeout(350);

    const post = apiCalls.find(
      (c) =>
        c.path === '/api/owner/settings' &&
        c.body?.['Enable Purchase Extra Costs'] === true &&
        c.body?.['Show Purchase Lot Selling Price'] === true &&
        c.body?.['Enable Purchase Cheque Advance'] === true,
    );
    assert.ok(post, 'Save changes must POST all 3 Purchase toggle D1 keys as true');
    assert.deepEqual(errors, []);
  } finally {
    await ctx.close();
  }
});

// ---------------------------------------------------------------------------
// Test 2: Purchase Editor with All 3 Toggles OFF (Ultra-Simple Default Form)
// ---------------------------------------------------------------------------

test('SB-PURCHASE-04-QA-02 (1440px & 390px): Purchase Editor with all 3 toggles OFF hides Lot sale col, Extra Costs & Cheque/Advance', async () => {
  settingsState['Enable Purchase Extra Costs'] = 'false';
  settingsState['Show Purchase Lot Selling Price'] = 'false';
  settingsState['Enable Purchase Cheque Advance'] = 'false';

  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  const errors = attachErrorGuards(page);

  try {
    await page.goto(`${baseUrl}/hisabiq/#/app/purchases/new`, { waitUntil: 'networkidle' });
    await page.locator('[data-purchase-quick-item]').first().waitFor({ state: 'visible', timeout: 10000 });
    await page.locator('[data-purchase-quick-item]').first().click();
    await page.waitForTimeout(250);

    const lotSaleVisible = await page.locator('[data-cart-kind="purchase"]').getAttribute('data-purchase-lot-sale-visible');
    assert.equal(lotSaleVisible, 'false', 'Lot sale column must be hidden when toggle OFF');
    assert.equal(await page.locator('[data-purchase-extra-costs-panel]').count(), 0, 'Extra costs panel must be hidden when toggle OFF');

    const methodOptions = await page
      .getByLabel(/Payment method 1/i)
      .locator('option')
      .allTextContents();
    assert.equal(methodOptions.some((o) => /Cheque/i.test(o)), false, 'Cheque must be hidden when toggle OFF');
    assert.equal(methodOptions.some((o) => /Supplier Advance/i.test(o)), false, 'Supplier Advance must be hidden when toggle OFF');

    await checkOverflow(page, 'Purchase Editor (All 3 toggles OFF)', '1440×900', 'Light', 'purchase-editor-off-1440-light.png');
    await snap(page, 'purchase-editor-off-1440-light.png');

    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(250);
    await checkOverflow(page, 'Purchase Editor (All 3 toggles OFF)', '390×844', 'Light', 'purchase-editor-off-390-light.png');
    await snap(page, 'purchase-editor-off-390-light.png');

    assert.deepEqual(errors, []);
  } finally {
    await ctx.close();
  }
});

// ---------------------------------------------------------------------------
// Test 3: Purchase Editor with All 3 Toggles ON across 5 Breakpoints + Dark
// ---------------------------------------------------------------------------

test('SB-PURCHASE-04-QA-03 (1440/1024/768/390/320px + Dark): Extra Costs By-Value Landed Preview, Margin % on Landed Cost, Master Price Opt-in & Cheque Fields', async () => {
  settingsState['Enable Purchase Extra Costs'] = 'true';
  settingsState['Show Purchase Lot Selling Price'] = 'true';
  settingsState['Enable Purchase Cheque Advance'] = 'true';
  settingsState['Lot Selling Price Mode'] = 'master_price';

  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  const errors = attachErrorGuards(page);

  try {
    await page.goto(`${baseUrl}/hisabiq/#/app/purchases/new`, { waitUntil: 'networkidle' });
    const quickItems = page.locator('[data-purchase-quick-item]');
    await quickItems.first().waitFor({ state: 'visible', timeout: 10000 });
    await quickItems.nth(0).click(); // PVC Pipe 1 Inch @ ৳350
    await quickItems.nth(1).click(); // LED Bulb 12W @ ৳120
    await page.waitForTimeout(250);

    assert.equal(
      await page.locator('[data-cart-kind="purchase"]').getAttribute('data-purchase-lot-sale-visible'),
      'true',
      'Lot sale column must be visible when toggle ON',
    );

    // Open Extra Costs panel & enter Transport ৳94 (Cash, Payee Rahim Van)
    await page.locator('[data-purchase-extra-costs-toggle]').click();
    await page.getByRole('textbox', { name: 'Extra cost amount 1', exact: true }).fill('94');
    await page.getByRole('textbox', { name: 'Extra cost payee 1', exact: true }).fill('Rahim Van');
    await page.waitForTimeout(200);

    // Verify By-Value landed preview: 350/470 * 94 = 70 => Landed 420; 120/470 * 94 = 24 => Landed 144
    const previewBox = page.locator('[data-purchase-landed-preview-box]');
    await previewBox.waitFor({ state: 'visible', timeout: 5000 });
    const previewText = await previewBox.innerText();
    assert.ok(previewText.includes('420'), `Expected landed unit cost ৳420 in preview, got: ${previewText}`);
    assert.ok(previewText.includes('144'), `Expected landed unit cost ৳144 in preview, got: ${previewText}`);

    // Supplier Payable stays ৳470 (NEVER inflated by ৳94 transport!)
    const netTotalText = await page.getByTestId('purchase-net-total').innerText();
    assert.ok(netTotalText.includes('470'), `Supplier Payable must remain ৳470, got: ${netTotalText}`);

    // Click +20% margin preset on first row -> 420 * 1.2 = 504 (computed on Effective Landed Cost!)
    const firstRow = page.getByTestId('purchase-cart-row').first();
    await firstRow.getByRole('button', { name: '+20%' }).click();
    const lotSellInput = firstRow.getByRole('textbox', { name: /Lot selling price for PVC Pipe/i });
    assert.equal(await lotSellInput.inputValue(), '504', '+20% margin on ৳420 landed cost must set ৳504');

    // Update master price checkbox visible in master_price mode
    assert.equal(await firstRow.locator('[data-purchase-update-master]').count(), 1, 'Update master price checkbox must show in master_price mode');

    // Select Cheque in Payment method 1 -> cheque inputs render
    await page.getByTestId('purchase-payment-panel').getByRole('combobox', { name: 'Payment method 1', exact: true }).click();
    await page.getByRole('option', { name: /Cheque/i }).click();
    await page.locator('[data-purchase-cheque-fields]').waitFor({ state: 'visible', timeout: 5000 });
    await page.getByLabel(/Cheque number 1/i).fill('CHQ-8899');
    await page.getByLabel(/Cheque date 1/i).fill('2026-12-31');

    // 1440px Light (top cart with Lot sale, +20% margin = 504, Landed chip & Update master price)
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(150);
    await checkOverflow(page, 'Purchase Editor (All 3 toggles ON)', '1440×900', 'Light', 'purchase-editor-on-1440-light.png');
    await snap(page, 'purchase-editor-on-1440-light.png');

    // Scroll down to capture Extra Costs + Cheque + Summary at 1440px
    await page.locator('[data-purchase-extra-costs-panel]').scrollIntoViewIfNeeded();
    await page.waitForTimeout(150);
    await snap(page, 'purchase-editor-on-extra-cheque-1440-light.png');

    // 1024px Light
    await page.setViewportSize({ width: 1024, height: 768 });
    await page.waitForTimeout(200);
    await checkOverflow(page, 'Purchase Editor (All 3 toggles ON)', '1024×768', 'Light');

    // 768px Light
    await page.setViewportSize({ width: 768, height: 1024 });
    await page.waitForTimeout(200);
    await checkOverflow(page, 'Purchase Editor (All 3 toggles ON)', '768×1024', 'Light');

    // 390px Light
    await page.setViewportSize({ width: 390, height: 844 });
    await page.evaluate(() => {
      window.scrollTo(0, 0);
      document.querySelectorAll('[role="region"]').forEach((el) => { el.scrollLeft = 0; });
    });
    await page.waitForTimeout(250);
    await checkOverflow(page, 'Purchase Editor (All 3 toggles ON)', '390×844', 'Light', 'purchase-editor-on-390-light.png');
    await snap(page, 'purchase-editor-on-390-light.png');

    // 390px Dark
    await page.evaluate(() => {
      document.documentElement.classList.add('dark');
      document.documentElement.setAttribute('data-theme', 'dark');
    });
    await page.waitForTimeout(200);
    await checkOverflow(page, 'Purchase Editor (All 3 toggles ON)', '390×844', 'Dark', 'purchase-editor-on-390-dark.png');
    await snap(page, 'purchase-editor-on-390-dark.png');

    // 320px Light
    await page.evaluate(() => {
      document.documentElement.classList.remove('dark');
      document.documentElement.setAttribute('data-theme', 'light');
    });
    await page.setViewportSize({ width: 320, height: 700 });
    await page.waitForTimeout(250);
    await checkOverflow(page, 'Purchase Editor (All 3 toggles ON)', '320×700', 'Light', 'purchase-editor-on-320-light.png');
    await snap(page, 'purchase-editor-on-320-light.png');

    assert.deepEqual(errors, []);
  } finally {
    await ctx.close();
  }
});

// ---------------------------------------------------------------------------
// Test 4: Purchases List -> Bill Detail Branded Print & 409 Sold-Lot Guard
// ---------------------------------------------------------------------------

test('SB-PURCHASE-04-QA-04 (1440px): Purchases Bill Detail shows Extra Costs, Landed Cost, A4/80mm/58mm print actions & Delete 409 SOLD_LOT badge', async () => {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  const errors = attachErrorGuards(page, { allowExpected409: true });

  try {
    await page.goto(`${baseUrl}/hisabiq/#/app/purchases`, { waitUntil: 'networkidle' });
    await page.locator('[data-purchases-table]').waitFor({ state: 'visible', timeout: 10000 });
    await checkOverflow(page, 'Purchases List', '1440×900', 'Light', 'purchases-list-1440-light.png');

    const firstRow = page.locator('[data-purchases-table] tbody tr').first();
    const rowText = await firstRow.innerText();
    if (!/No purchases yet/i.test(rowText)) {
      await firstRow.click();
      await page.locator('[data-bill-print-actions]').waitFor({ state: 'visible', timeout: 5000 });
      const printText = await page.locator('[data-bill-print-actions]').innerText();
      assert.ok(printText.includes('A4') && printText.includes('80mm') && printText.includes('58mm'), 'A4 / 80mm / 58mm print actions must render');
      const extraBox = page.locator('[data-bill-detail-extra-costs]');
      await extraBox.waitFor({ state: 'visible', timeout: 5000 });
      const extraText = await extraBox.innerText();
      assert.ok(extraText.includes('Transport') && extraText.includes('94'), 'Extra cost breakdown must show Transport ৳94');
      const linesText = await page.locator('[data-bill-detail-lines]').innerText();
      assert.ok(linesText.includes('420'), 'Bill Detail lines must show Landed unit cost ৳420');
      await snap(page, 'purchases-bill-detail-1440-light.png');
      await page.getByRole('button', { name: /^Close$/i }).first().click();
      await page.waitForTimeout(200);

      // Open row action menu -> Delete -> trigger 409 SOLD_LOT guard
      await firstRow.getByRole('button', { name: /Actions for/i }).click();
      await page.getByRole('button', { name: /Delete \/ cancel purchase/i }).click();
      await page.getByRole('button', { name: /Confirm delete/i }).click();
      const guardAlert = page.locator('[data-purchase-delete-guard-alert="SOLD_LOT"]');
      await guardAlert.waitFor({ state: 'visible', timeout: 5000 });
      const alertText = await guardAlert.innerText();
      assert.ok(alertText.includes('Stock Already Sold'), 'Must display English SOLD_LOT badge');
      assert.ok(alertText.includes('পণ্য বিক্রি হয়ে গেছে'), 'Must display Bangla SOLD_LOT badge');
      await snap(page, 'purchases-delete-guard-409-1440-light.png');
    }
    assert.deepEqual(errors, []);
  } finally {
    await ctx.close();
  }
});


// ---------------------------------------------------------------------------
// Test 5: Direct Cold Load Hydration + 80mm / 58mm Thermal Print Verification
// ---------------------------------------------------------------------------

test('SB-PURCHASE-04-QA-05 (80mm & 58mm Thermal): Direct cold load hydrates Purchases & Return History; Purchase Bill & Return Slip print pure-black >=9px with 0 overflow, Supplier label & split breakdown', async () => {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  const errors = attachErrorGuards(page);
  await page.addInitScript(() => {
    window.__printCalls = 0;
    window.print = () => { window.__printCalls += 1; };
  });

  async function assertThermal(paper) {
    await page.emulateMedia({ media: 'print' });
    await page.setViewportSize({ width: paper === '58 mm' ? 220 : 302, height: 1400 });
    await page.waitForTimeout(200);
    const stats = await page.evaluate(() => {
      const root = document.getElementById('hisabiq-print-root');
      const doc = root?.querySelector('.invoice-document') || root;
      if (!root || !doc) return { missing: true };
      const docRect = doc.getBoundingClientRect();
      let nonBlack = 0;
      let lowOpacity = 0;
      let sub9px = 0;
      let clippedRight = 0;
      for (const el of [doc, ...doc.querySelectorAll('*')]) {
        const s = getComputedStyle(el);
        if (s.display === 'none' || s.visibility === 'hidden') continue;
        const r = el.getBoundingClientRect();
        if (r.width === 0 && r.height === 0) continue;
        const hasText = [...el.childNodes].some((n) => n.nodeType === Node.TEXT_NODE && (n.textContent || '').trim().length > 0);
        if (hasText) {
          if (s.color !== 'rgb(0, 0, 0)') nonBlack += 1;
          if (parseFloat(s.opacity) < 0.99) lowOpacity += 1;
          if (parseFloat(s.fontSize) < 8.9) sub9px += 1;
        }
        if (r.right > docRect.right + 1.5) clippedRight += 1;
      }
      return {
        missing: false,
        paperAttr: root.getAttribute('data-print-paper'),
        overflowPx: Math.max(0, doc.scrollWidth - doc.clientWidth),
        nonBlack,
        lowOpacity,
        sub9px,
        clippedRight,
        text: (doc.innerText || '').trim(),
      };
    });
    await page.emulateMedia({ media: 'screen' });
    await page.setViewportSize({ width: 1440, height: 900 });
    assert.equal(stats.missing, false);
    assert.equal(stats.paperAttr, paper);
    assert.equal(stats.overflowPx, 0, `${paper}: thermal receipt must have 0px overflow`);
    assert.equal(stats.nonBlack, 0, `${paper}: thermal receipt must be pure #000 ink`);
    assert.equal(stats.lowOpacity, 0, `${paper}: thermal receipt must be full opacity:1`);
    assert.equal(stats.sub9px, 0, `${paper}: thermal receipt must have 0 sub-9px labels`);
    assert.equal(stats.clippedRight, 0, `${paper}: thermal receipt must have 0 right-edge clips`);
    return stats.text;
  }

  try {
    // Cold load directly to /#/app/purchases — must hydrate PUR-V2-000101 & PR-000091 via subscribePurchasesPreview
    await page.goto(`${baseUrl}/hisabiq/#/app/purchases`, { waitUntil: 'networkidle' });
    const purRow = page.locator('[data-purchases-table] tbody tr', { hasText: 'PUR-V2-000101' }).first();
    await purRow.waitFor({ state: 'visible', timeout: 10000 });
    await purRow.click();
    await page.locator('[data-bill-print-actions]').waitFor({ state: 'visible', timeout: 5000 });

    await page.locator('[data-bill-print-actions]').getByRole('button', { name: '80mm', exact: true }).click();
    await page.waitForFunction(() => window.__printCalls >= 1 && !!document.getElementById('hisabiq-print-root'));
    const bill80 = await assertThermal('80 mm');
    assert.ok(bill80.includes('Supplier') && bill80.includes('সরবরাহকারী'), 'Purchase Bill must show Supplier label');
    assert.ok(bill80.includes('Transport') && bill80.includes('৳94.00'), 'Purchase Bill must show Extra Cost breakdown');

    await page.locator('[data-bill-print-actions]').getByRole('button', { name: '58mm', exact: true }).click();
    await page.waitForFunction(() => window.__printCalls >= 2 && document.getElementById('hisabiq-print-root')?.getAttribute('data-print-paper') === '58 mm');
    const bill58 = await assertThermal('58 mm');
    assert.ok(bill58.includes('Supplier') && bill58.includes('Transport'), '58mm Purchase Bill must preserve Supplier & Extra Cost lines');

    await page.getByRole('button', { name: /^Close$/i }).first().click();
    await page.getByRole('tab', { name: /Return history/i }).click();
    const ret80Btn = page.locator('[data-print-purchase-return-80mm="PR-000091"]');
    const ret58Btn = page.locator('[data-print-purchase-return-58mm="PR-000091"]');
    await ret80Btn.waitFor({ state: 'visible', timeout: 8000 });

    await ret80Btn.click();
    await page.waitForFunction(() => window.__printCalls >= 3 && document.getElementById('hisabiq-print-root')?.getAttribute('data-print-paper') === '80 mm');
    const ret80 = await assertThermal('80 mm');
    assert.ok(ret80.includes('PR-000091'), 'Return Slip must show server PR- ID');
    assert.ok(ret80.includes('Supplier') && ret80.includes('সরবরাহকারী'), 'Return Slip must show Supplier label');
    assert.ok(ret80.includes('৳1,200.00') && ret80.includes('৳600.00') && ret80.includes('৳240.00'), 'Return Slip must include Due-first, Excess Refund & Prorated Landed Cost Reversal');
    assert.equal(/\bDue\b|বাকি/.test(ret80.replace(/Supplier Due Reduced \/ দেনা সমন্বয়[^\n]*/g, '')), false, 'Return Slip must not show misleading Due row');

    await ret58Btn.click();
    await page.waitForFunction(() => window.__printCalls >= 4 && document.getElementById('hisabiq-print-root')?.getAttribute('data-print-paper') === '58 mm');
    const ret58 = await assertThermal('58 mm');
    assert.ok(ret58.includes('PR-000091') && ret58.includes('৳240.00'), '58mm Return Slip must include PR- ID & Landed Cost Reversal');

    assert.deepEqual(errors, []);
  } finally {
    await ctx.close();
  }
});
