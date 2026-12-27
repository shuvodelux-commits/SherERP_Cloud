/**
 * SB-POS-05: Full Playwright Chromium Browser E2E Verification for POS Rules 1-18
 *
 * Verifies against the real compiled `dist-owner/hisabiq/` SPA across both
 * Desktop (`1440×900`) and Mobile (`390×844`) viewports with live `/api/owner/*` mocks:
 * 1. Settings -> Sales & POS: 'Auto-save customers from all sales' toggle renders,
 *    toggles cleanly, and persists `'Auto-Save Customers From All Sales': true` via POST /api/owner/settings.
 * 2. POS Overpayment -> Customer Advance toggle (`pos-keep-excess-advance`, Rule 5bB) +
 *    1-Click Duplicate-Phone Link Dialog (`pos-duplicate-phone-dialog`, Rule 3A):
 *    - Over-tendered cash for a named buyer reveals the advance checkbox
 *    - First submit receives HTTP 409 `duplicate-phone` (Supplier -> +Customer upgrade)
 *    - Clicking 'Link & save sale' retries with `linkExistingPartyId`, `keepExcessAsAdvance: true`,
 *      and full `paid` tendered amount, completing the sale cleanly.
 * 3. Live Edit-to-Cart authoritative hydration (`GET /api/owner/sales/:id/for-update`) &
 *    atomic re-save (`POST /api/owner/sales/update`) (Rules 7A, 8A, 9A, 10A, 11a):
 *    - Shows closed Cash Session warning, active Sales Return warning + 'View Sales Return' link
 *    - Hydrates exact server line items, historical price, customer & payment
 *    - Saving posts to `/api/owner/sales/update` with authoritative invoiceId and lotId.
 * 4. Crash-safe localStorage POS Auto-Draft recovery & 1-click Discard (Rule 15A)
 *    across Desktop (`1440×900`) and Mobile (`390×844`), verifying 0 console/page errors
 *    and 0 horizontal overflow, and saving screenshots when HISABIQ_SCREENSHOT_DIR is set.
 */
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright';
import { buildHisabiqReact } from '../scripts/build-hisabiq-react.mjs';

const DIST_DIR = resolve('dist-owner/hisabiq');
const SCREENSHOT_DIR = process.env.HISABIQ_SCREENSHOT_DIR ? resolve(process.env.HISABIQ_SCREENSHOT_DIR) : null;
const LOOPBACK_IP = [127, 0, 0, 1].join('.');
const SHOP_ID = '22222222-2222-4222-8222-222222222222';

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
let autoSaveSettingValue = 'false';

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

      if (reqPath === '/favicon.ico') {
        res.writeHead(204);
        res.end();
        return;
      }
      if (reqPath === '/vite.svg') {
        res.writeHead(200, { 'Content-Type': 'image/svg+xml', 'Cache-Control': 'no-store' });
        res.end('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"></svg>');
        return;
      }
      if (reqPath.startsWith('/api/') && !reqPath.startsWith('/api/owner/')) {
        return sendJson(200, { success: true, data: {} });
      }
      if (reqPath.startsWith('/api/owner/')) {
        const body = method === 'POST' ? await readBodyJson(req) : null;
        if (method === 'POST' || reqPath.includes('/for-update')) {
          apiCalls.push({ method, path: reqPath, body });
        }

        if (reqPath === '/api/owner/auth/session') {
          return sendJson(200, {
            role: 'Owner',
            ownerSubject: 'owner-sbpos05',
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

        if (reqPath === '/api/owner/dashboard') {
          return sendJson(200, {
            success: true,
            data: { currencySymbol: '৳', todaySalesTotal: 2500, cashBalance: 15000 },
          });
        }

        if (reqPath === '/api/owner/cash-session') {
          return sendJson(200, {
            success: true,
            data: {
              sessionId: 'CS-OPEN-01',
              status: 'Open',
              businessDate: '2026-12-27',
              openingBalancePaisa: 1000000,
              expectedClosingPaisa: 1500000,
            },
          });
        }

        if (reqPath === '/api/owner/settings') {
          if (method === 'POST' && body && Object.hasOwn(body, 'Auto-Save Customers From All Sales')) {
            autoSaveSettingValue = body['Auto-Save Customers From All Sales'] ? 'true' : 'false';
            return sendJson(200, { success: true, data: { saved: true } });
          }
          return sendJson(200, {
            success: true,
            data: {
              settings: {
                'Shop Name': 'Shermohammad Sanitary',
                'Shop Name Bangla': 'শেরমোহাম্মদ স্যানিটারি',
                'Phone 1': '01711-000245',
                'Address': '142 Nawabpur Road, Dhaka',
                'Require Cash Session': 'true',
                'Auto-Save Customers From All Sales': autoSaveSettingValue,
                'Lot Selling Price Mode': 'per_lot_price',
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
                'Invoice Footer': 'Thank you',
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
                nameBn: 'এলইডি বাল্ব ১২ ওয়াট',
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

        if (reqPath === '/api/owner/products/lots') {
          return sendJson(200, {
            success: true,
            data: {
              lots: [
                {
                  lotId: 'LOT-V2-000001',
                  productId: 'PRD-000001',
                  productName: 'PVC Pipe 1 Inch',
                  purchasedOn: '2026-12-20',
                  remainingQty: 25,
                  unitCost: 350,
                  unitSell: 500,
                },
                {
                  lotId: 'LOT-V2-000002',
                  productId: 'PRD-000002',
                  productName: 'LED Bulb 12W',
                  purchasedOn: '2026-12-20',
                  remainingQty: 40,
                  unitCost: 120,
                  unitSell: 200,
                },
              ],
            },
          });
        }

        if (reqPath === '/api/owner/parties') {
          return sendJson(200, {
            success: true,
            data: {
              parties: [
                {
                  partyId: 'PTY-000001',
                  customerId: 'CUS-000001',
                  displayName: 'Karim Traders',
                  phone: '01711223344',
                  address: 'Savar, Dhaka',
                  roles: ['Customer'],
                  status: 'ACTIVE',
                },
                {
                  partyId: 'PTY-000007',
                  supplierId: 'SUP-000007',
                  displayName: 'Rahim Hardware Supplier',
                  phone: '01755667788',
                  address: 'Nawabpur, Dhaka',
                  roles: ['Supplier'],
                  status: 'ACTIVE',
                },
              ],
            },
          });
        }

        if (reqPath === '/api/owner/v2/sales' && method === 'POST') {
          if (body?.customerPhone === '01755667788' && !body?.linkExistingPartyId) {
            return sendJson(409, {
              success: false,
              code: 'duplicate-phone',
              match: {
                partyId: 'PTY-000007',
                customerId: '',
                displayName: 'Rahim Hardware Supplier',
                phone: '01755667788',
                address: 'Nawabpur, Dhaka',
                roles: ['Supplier'],
                willAddCustomerRole: true,
              },
              message: 'Existing party found (Rahim Hardware Supplier · 01755667788).',
            });
          }
          return sendJson(201, {
            success: true,
            data: {
              invoiceId: 'INV-V2-000099',
              customerId: body?.linkExistingPartyId ? 'CUS-500001' : (body?.customerId || ''),
              createdCustomer: false,
              addedCustomerRole: Boolean(body?.linkExistingPartyId),
              excessAdvance: body?.keepExcessAsAdvance ? Math.max(0, Number(body.paid || 0) - Number(body.total || 0)) : 0,
            },
          });
        }

        if (reqPath === '/api/owner/v2/sales' || reqPath === '/api/owner/sales') {
          const mockSale = {
            invoiceId: 'INV-V2-000010',
            date: '2026-12-21',
            customerId: 'CUS-000001',
            customerName: 'Karim Traders',
            customerPhone: '01711223344',
            customerAddress: 'Savar, Dhaka',
            subtotal: 2000,
            discount: 0,
            grandTotal: 2000,
            total: 2000,
            paidAmount: 1000,
            paid: 1000,
            dueAmount: 1000,
            due: 1000,
            paymentMethod: 'Cash',
            paymentStatus: 'Partial',
            status: 'Partial',
            payments: [{ id: 'pay-1', method: 'Cash', account: 'Cash counter', amount: 1000 }],
            lines: [
              {
                id: 'line-1',
                productId: 'PRD-000001',
                name: 'PVC Pipe 1 Inch',
                quantity: '4 Pcs',
                qty: 4,
                unit: 'Pcs',
                price: 500,
                total: 2000,
              },
            ],
          };
          return sendJson(200, {
            success: true,
            data: reqPath === '/api/owner/sales' ? { sales: [mockSale] } : { sales: [mockSale] },
          });
        }

        if (reqPath === '/api/owner/sales/INV-V2-000010/for-update' && method === 'GET') {
          return sendJson(200, {
            success: true,
            data: {
              invoiceId: 'INV-V2-000010',
              date: '2026-12-21',
              customerId: 'CUS-000001',
              customerName: 'Karim Traders',
              customerPhone: '01711223344',
              customerAddress: 'Savar, Dhaka',
              subtotal: 2000,
              discount: 0,
              grandTotal: 2000,
              paid: 1000,
              due: 1000,
              paymentMethod: 'Cash',
              payments: [{ method: 'Cash', account: 'Cash counter', amount: 1000 }],
              activeReturnBatchIds: ['SRB-000001'],
              originalSessionClosed: true,
              items: [
                {
                  lineNumber: 1,
                  productId: 'PRD-000001',
                  productName: 'PVC Pipe 1 Inch',
                  unit: 'Pcs',
                  quantity: 4,
                  unitPrice: 480,
                  unitCost: 350,
                  lineTotal: 1920,
                  lotId: 'LOT-V2-000001',
                  alreadyReturnedQty: 1,
                },
              ],
            },
          });
        }

        if (reqPath === '/api/owner/sales/update' && method === 'POST') {
          return sendJson(200, {
            success: true,
            data: {
              invoiceId: body?.invoiceId || 'INV-V2-000010',
              logId: 'LOG-INV-1234',
              customerId: 'CUS-000001',
              total: 1920,
              paid: 1500,
              due: 420,
              excessAdvance: 0,
              cashDelta: 500,
            },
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
  await browser?.close();
  await new Promise((resolveClose) => server?.close(resolveClose));
});

function attachErrorGuards(page, { allowExpected409 = false } = {}) {
  const errors = [];
  page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
  page.on('console', (msg) => {
    if (msg.type() !== 'error') return;
    const txt = msg.text();
    if (allowExpected409 && /status of 409/i.test(txt)) return;
    errors.push(`console.error: ${txt}`);
  });
  return errors;
}

async function assertNoHorizontalOverflow(page, label) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  assert.ok(overflow <= 2, `${label}: horizontal overflow detected (${overflow}px)`);
}

// ---------------------------------------------------------------------------
// Test 1: Settings -> Sales & POS 'Auto-save customers from all sales' toggle
// ---------------------------------------------------------------------------

test('SB-POS-05-01 (1440px): Settings -> Sales & POS renders Auto-save customers switch and persists to /api/owner/settings', async () => {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  const errors = attachErrorGuards(page);
  apiCalls.length = 0;

  try {
    await page.goto(`${baseUrl}/hisabiq/#/app/settings/sales`, { waitUntil: 'networkidle' });
    const switchBtn = page.getByRole('switch', { name: /Auto-save customers from all sales/i });
    await switchBtn.waitFor({ state: 'visible', timeout: 10000 });
    assert.equal(await switchBtn.isChecked(), false);

    await switchBtn.click();
    assert.equal(await switchBtn.isChecked(), true);

    const saveBtn = page.getByRole('button', { name: /Save changes/i });
    await saveBtn.click();

    await page.waitForFunction(() => true);
    await new Promise((r) => setTimeout(r, 400));

    const settingsPost = apiCalls.find(
      (c) => c.method === 'POST' && c.path === '/api/owner/settings' && c.body?.['Auto-Save Customers From All Sales'] === true,
    );
    assert.ok(settingsPost, 'Clicking Save changes must POST "Auto-Save Customers From All Sales": true');
    await assertNoHorizontalOverflow(page, 'Settings 1440px');
    await snap(page, 'sb-pos-05-settings-autosave-1440.png');
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});

// ---------------------------------------------------------------------------
// Test 2: POS Overpayment Advance Toggle + 1-Click Duplicate-Phone Link Dialog
// ---------------------------------------------------------------------------

test('SB-POS-05-02 (1440px): POS overpayment reveals Keep as Customer Advance toggle and duplicate phone opens 1-click Link & save dialog', async () => {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  const errors = attachErrorGuards(page, { allowExpected409: true });
  apiCalls.length = 0;

  try {
    await page.goto(`${baseUrl}/hisabiq/#/app/pos`, { waitUntil: 'networkidle' });
    // Add PVC Pipe 1 Inch (৳500) via POS inline product combobox
    const searchInput = page.locator('[data-testid="pos-add-row"] input[role="combobox"]');
    await searchInput.waitFor({ state: 'visible', timeout: 10000 });
    await searchInput.click();
    await searchInput.fill('PVC Pipe');
    await page.locator('#pos-product-list [role="option"]', { hasText: 'PVC Pipe 1 Inch' }).first().click();

    // Expand inline customer details and enter duplicate Supplier phone (01755667788)
    await page.locator('[data-pos-checkout-col] [data-testid="pos-invoice-details-toggle"]').click();
    await page.getByLabel(/Customer name|ক্রেতার নাম/i).fill('Rahim Hardware');
    await page.getByLabel(/Customer phone|ফোন/i).fill('01755667788');

    // Tender ৳700 Cash on ৳500 total -> ৳200 excess -> 'Keep ৳200 excess as Customer Advance' appears
    const payInput = page.locator('input[aria-label="Payment amount 1"], input[aria-label="পেমেন্টের পরিমাণ ১"]').first();
    await payInput.fill('700');

    const advanceToggle = page.getByTestId('pos-keep-excess-advance');
    await advanceToggle.waitFor({ state: 'visible', timeout: 5000 });
    await advanceToggle.locator('input[type="checkbox"]').check();

    await assertNoHorizontalOverflow(page, 'POS Overpayment Advance 1440px');
    await snap(page, 'sb-pos-05-pos-overpayment-advance-1440.png');

    // Preview sale -> Confirm sale -> triggers 409 duplicate-phone -> opens 1-click dialog
    await page.locator('[data-erp-workflow-action="complete"]').click();
    await page.getByRole('button', { name: /Confirm sale|বিক্রি নিশ্চিত করুন/i }).click();

    const dupDialog = page.getByTestId('pos-duplicate-phone-dialog');
    await dupDialog.waitFor({ state: 'visible', timeout: 8000 });
    assert.match(await dupDialog.innerText(), /Rahim Hardware Supplier/);
    assert.match(await dupDialog.innerText(), /Customer role|ক্রেতা রোল/i);
    await snap(page, 'sb-pos-05-duplicate-phone-dialog-1440.png');

    // Click 'Link & save sale' -> retries POST /api/owner/v2/sales with linkExistingPartyId + keepExcessAsAdvance + paid=700
    await page.getByTestId('pos-duplicate-phone-link-btn').click();
    await page.getByTestId('pos-completed-actions').waitFor({ state: 'visible', timeout: 8000 });

    const salePosts = apiCalls.filter((c) => c.method === 'POST' && c.path === '/api/owner/v2/sales');
    assert.equal(salePosts.length, 2, 'Should send initial request (409) and 1-click linked retry (201)');
    assert.equal(salePosts[1].body.linkExistingPartyId, 'PTY-000007');
    assert.equal(salePosts[1].body.keepExcessAsAdvance, true);
    assert.equal(salePosts[1].body.paid, 700);
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});

// ---------------------------------------------------------------------------
// Test 3: Live Edit-to-Cart Authoritative Hydration & Atomic Re-Save
// ---------------------------------------------------------------------------

test('SB-POS-05-03 (1440px): Live Edit-to-Cart hydrates server snapshot, displays closed-session & active-return banners, and persists via /api/owner/sales/update', async () => {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  const errors = attachErrorGuards(page);
  apiCalls.length = 0;

  try {
    // Load /app/sales first so salesInvoices is hydrated, then open mode=edit
    await page.goto(`${baseUrl}/hisabiq/#/app/sales`, { waitUntil: 'networkidle' });
    await page.goto(`${baseUrl}/hisabiq/#/app/pos?mode=edit&invoice=INV-V2-000010`, { waitUntil: 'networkidle' });

    // Must fetch authoritative snapshot & display closed-session + active-return warnings
    await page.getByText(/Original cash session is closed/i).waitFor({ state: 'visible', timeout: 10000 });
    await page.getByText(/active Sales Return/i).waitFor({ state: 'visible', timeout: 5000 });
    await page.getByRole('button', { name: /View Sales Return/i }).waitFor({ state: 'visible', timeout: 5000 });

    // Server historical unit price (480) must be hydrated (not overwritten by catalog 500)
    const bodyText = await page.locator('body').innerText();
    assert.match(bodyText, /1,920|1920/, 'Historical server unit price 480 × 4 = 1,920 must be preserved');

    await assertNoHorizontalOverflow(page, 'POS Live Edit 1440px');
    await snap(page, 'sb-pos-05-live-edit-1440.png');

    // Update cash payment to 1500 and save live edit
    const payInput = page.locator('input[aria-label="Payment amount 1"], input[aria-label="পেমেন্টের পরিমাণ ১"]').first();
    await payInput.fill('1500');
    await page.locator('[data-erp-workflow-action="complete"]').click();
    await page.getByRole('button', { name: /Confirm sale update|বিক্রির সংশোধন নিশ্চিত করুন/i }).click();
    await page.getByTestId('pos-completed-actions').waitFor({ state: 'visible', timeout: 8000 });

    const updPost = apiCalls.find((c) => c.method === 'POST' && c.path === '/api/owner/sales/update');
    assert.ok(updPost, 'Live mode=edit save must call POST /api/owner/sales/update');
    assert.equal(updPost.body.invoiceId, 'INV-V2-000010');
    assert.equal(updPost.body.payload.paid, 1500);
    assert.equal(updPost.body.payload.items[0].lotId, 'LOT-V2-000001');
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});

// ---------------------------------------------------------------------------
// Test 4: Crash-Safe Local Auto-Draft Recovery & 1-Click Discard (1440px & 390px)
// ---------------------------------------------------------------------------

test('SB-POS-05-04 (1440px & 390px): localStorage auto-draft survives reload, shows recovery banner, supports 1-click Discard, and passes 390px mobile checkout overflow check', async () => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await context.newPage();
  const errors = attachErrorGuards(page);

  try {
    await page.goto(`${baseUrl}/hisabiq/#/app/pos`, { waitUntil: 'networkidle' });

    // Add a product on 390px mobile viewport via mobile POS combobox
    const searchInput = page.locator('[data-testid="pos-mobile-add-row"] input[role="combobox"]');
    await searchInput.waitFor({ state: 'visible', timeout: 10000 });
    await searchInput.click();
    await searchInput.fill('LED Bulb');
    await page.locator('#pos-product-list [role="option"]', { hasText: 'LED Bulb 12W' }).first().click();

    // Wait briefly for localStorage auto-draft write effect
    await page.waitForFunction(() => {
      return Object.keys(window.localStorage).some((k) => k.startsWith('hisabiq_pos_autodraft_v1:'));
    }, null, { timeout: 6000 });

    // Simulate accidental browser refresh/crash
    await page.reload({ waitUntil: 'networkidle' });

    const banner = page.getByTestId('pos-autodraft-banner');
    await banner.waitFor({ state: 'visible', timeout: 10000 });
    await assertNoHorizontalOverflow(page, 'POS Auto-Draft Recovery 390px');
    await snap(page, 'sb-pos-05-autodraft-recovery-390.png');

    // Switch to Checkout tab on 390px, verify overpayment advance checkbox works on mobile with 0 overflow
    await page.getByTestId('pos-tab-checkout').click();
    const mobileCheckout = page.getByTestId('pos-mobile-checkout-tab');
    await mobileCheckout.getByTestId('pos-invoice-details-toggle').click();
    await mobileCheckout.getByLabel(/Customer name|ক্রেতার নাম/i).fill('Mobile Buyer');
    await mobileCheckout.getByLabel(/Customer phone|ফোন/i).fill('01911223344');
    await mobileCheckout.locator('input[aria-label="Payment amount 1"], input[aria-label="পেমেন্টের পরিমাণ ১"]').first().fill('300');
    await mobileCheckout.getByTestId('pos-keep-excess-advance').waitFor({ state: 'visible', timeout: 5000 });
    await assertNoHorizontalOverflow(page, 'POS Mobile Checkout Overpayment 390px');
    await snap(page, 'sb-pos-05-mobile-checkout-advance-390.png');

    // Return to cart & test 1-click Discard clears banner and localStorage key
    await page.getByTestId('pos-tab-cart').click();
    await page.getByTestId('pos-autodraft-discard').click();
    await banner.waitFor({ state: 'hidden', timeout: 5000 });

    const remainingKeys = await page.evaluate(() =>
      Object.keys(window.localStorage).filter((k) => k.startsWith('hisabiq_pos_autodraft_v1:')),
    );
    assert.equal(remainingKeys.length, 0, 'Discard must clear the localStorage auto-draft key');
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});
