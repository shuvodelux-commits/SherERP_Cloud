/**
 * SB-PARTY-05: Full Playwright Chromium Browser E2E + Visual QA for Party Ledger Rules
 *
 * Verifies against the real compiled `dist-owner/hisabiq/` SPA across both
 * Desktop (`1440×900`, Light + Dark) and Mobile (`390×844`, Light + Dark) viewports
 * with live `/api/owner/*` mocks, asserting 0 console errors, 0 page errors, and
 * 0px horizontal overflow (`scrollWidth <= innerWidth`) on every workflow:
 *
 * 1. SB-PARTY-05-01 (1440×900, Light + Dark): 7-Role Combined View & Non-Cash Contra Offset
 * 2. SB-PARTY-05-02 (1440×900): Split Payment, Progressive Bill Allocation, Settlement Discount & 409 Overpayment Advance
 * 3. SB-PARTY-05-03 (1440×900): Store-Header Statement Print (A4 & 80mm, Clean Title, Zero "Invoice", Popup-Free Print)
 * 4. SB-PARTY-05-04 (390×844, Light + Dark): Adjustment/Bad Debt, Zero-Balance Archive, Show Voided & 1-Tap SMS Parity
 * 5. SB-PARTY-05-05 (1440×900): Settings View/Edit/Delete Day-Windows & Staff Row Action Gating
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
let sessionMode = 'owner'; // 'owner' | 'staff'
let requireOverpaymentConfirmOnce = true;
const apiCalls = [];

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

async function setTheme(page, mode) {
  await page.evaluate((target) => {
    document.documentElement.classList.toggle('dark', target === 'dark');
    document.documentElement.dataset.theme = target;
  }, mode);
  await page.waitForTimeout(150);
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
        if (method === 'POST') {
          apiCalls.push({ method, path: reqPath, body });
        }

        if (reqPath === '/api/owner/auth/session') {
          if (sessionMode === 'staff') {
            return sendJson(401, { error: 'Owner session required' });
          }
          return sendJson(200, {
            role: 'Owner',
            ownerSubject: 'owner-sbparty05',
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

        if (reqPath === '/api/owner/staff/session') {
          if (sessionMode !== 'staff') {
            return sendJson(401, { error: 'Staff session not active' });
          }
          return sendJson(200, {
            authenticated: true,
            shopId: SHOP_ID,
            role: 'Cashier',
            user: {
              id: 'USR-STAFF-01',
              name: 'Anis Cashier',
              mobile: '01711000009',
              role: 'Cashier',
            },
            permissions: {
              parties: { view: '7', add: true, edit: 'same', delete: 'none', editOpening: false, manualAdjustment: false },
              sales: { view: '7', add: true, edit: 'same', delete: 'none' },
            },
            userOverrides: {},
            allowedModules: ['parties', 'sales'],
          });
        }

        if (reqPath === '/api/owner/app-shell') {
          return sendJson(200, { success: true, data: { shopName: 'Shermohammad Sanitary', currencySymbol: '৳' } });
        }

        if (reqPath === '/api/owner/dashboard') {
          return sendJson(200, {
            success: true,
            data: { currencySymbol: '৳', todaySalesTotal: 5000, cashBalance: 25000 },
          });
        }

        if (reqPath === '/api/owner/cash-session') {
          return sendJson(200, {
            success: true,
            data: {
              sessionId: 'CS-OPEN-01',
              status: 'Open',
              businessDate: '2026-12-28',
              openingBalancePaisa: 1000000,
              expectedClosingPaisa: 2500000,
            },
          });
        }

        if (reqPath === '/api/owner/settings') {
          return sendJson(200, {
            success: true,
            data: {
              settings: {
                'Shop Name': 'Shermohammad Sanitary',
                'Shop Name Bangla': 'শেরমোহাম্মদ স্যানিটারি',
                'Phone 1': '01711-000245',
                'Address': '142 Nawabpur Road, Dhaka',
                'Require Cash Session': 'true',
              },
            },
          });
        }

        if (reqPath === '/api/owner/settings/invoice-design') {
          return sendJson(200, {
            success: true,
            data: {
              settings: {
                'Invoice Template': 'Modern',
                'Invoice Paper Size': 'A4',
                'Invoice Footer': 'Thank you for your business.',
                'Invoice Language': 'en',
              },
            },
          });
        }

        if (reqPath === '/api/owner/parties' && method === 'GET') {
          return sendJson(200, {
            success: true,
            data: {
              parties: [
                {
                  partyId: 'PTY-000001',
                  customerId: 'CUS-000001',
                  supplierId: 'SUP-000001',
                  displayName: 'Karim Multi-Role Trading',
                  nameBn: 'করিম মাল্টি-রোল ট্রেডিং',
                  phone: '01711223344',
                  address: 'Nawabpur, Dhaka',
                  roles: ['Customer', 'Supplier', 'Vendor', 'Owner', 'Payee'],
                  status: 'ACTIVE',
                  updatedAt: '2026-12-20',
                  roleBalances: [
                    { role: 'Customer', receivablePaisa: 500000, payablePaisa: 0, asOfDate: '2026-12-10' },
                    { role: 'Supplier', receivablePaisa: 0, payablePaisa: 200000, asOfDate: '2026-12-10' },
                    { role: 'Vendor', receivablePaisa: 0, payablePaisa: 100000, asOfDate: '2026-12-10' },
                    { role: 'Owner', receivablePaisa: 0, payablePaisa: 5000000, asOfDate: '2026-12-01' },
                    { role: 'Payee', receivablePaisa: 0, payablePaisa: 0, asOfDate: '2026-12-01' },
                  ],
                },
                {
                  partyId: 'PTY-000002',
                  customerId: 'CUS-000002',
                  displayName: 'Settled Zero Traders',
                  nameBn: 'সেটেল্ড জিরো ট্রেডার্স',
                  phone: '01822334455',
                  address: 'Mirpur, Dhaka',
                  roles: ['Customer'],
                  status: 'ACTIVE',
                  updatedAt: '2026-12-15',
                  roleBalances: [
                    { role: 'Customer', receivablePaisa: 0, payablePaisa: 0, asOfDate: '2026-12-15' },
                  ],
                },
              ],
            },
          });
        }

        if (reqPath === '/api/owner/roles' && method === 'GET') {
          return sendJson(200, {
            success: true,
            data: {
              roles: [
                {
                  id: 'ROLE-MANAGER',
                  name: 'Manager',
                  status: 'Active',
                  userCount: 1,
                  permissions: {
                    parties: { view: '30', add: true, edit: '7', delete: '1', editOpening: false, manualAdjustment: true },
                    sales: { view: '30', add: true, edit: '7', delete: '1' },
                  },
                },
                {
                  id: 'ROLE-CASHIER',
                  name: 'Cashier',
                  status: 'Active',
                  userCount: 1,
                  permissions: {
                    parties: { view: '7', add: true, edit: 'same', delete: 'none', editOpening: false, manualAdjustment: false },
                  },
                },
              ],
            },
          });
        }

        if (reqPath === '/api/owner/roles' && method === 'POST') {
          return sendJson(201, {
            success: true,
            data: { id: 'ROLE-CUSTOM-01', name: body?.name || 'Custom Role', status: 'Active' },
          });
        }

        if (reqPath === '/api/owner/roles/update' && method === 'POST') {
          return sendJson(200, { success: true, data: { updated: true } });
        }

        if (reqPath === '/api/owner/users' && method === 'GET') {
          return sendJson(200, {
            success: true,
            data: {
              users: [
                {
                  id: 'USR-STAFF-01',
                  name: 'Anis Cashier',
                  mobile: '01711000009',
                  role: 'Cashier',
                  status: 'Active',
                },
              ],
            },
          });
        }

        // 16 SB-PARTY-03 party ledger rule endpoints
        if (/^\/api\/owner\/parties\/[^/]+\/combined-ledger$/.test(reqPath)) {
          return sendJson(200, { success: true, data: { summary: { netPaisa: 200000 } } });
        }
        if (/^\/api\/owner\/parties\/[^/]+\/statement$/.test(reqPath)) {
          return sendJson(200, { success: true, data: { documentTitleEn: 'Customer Statement' } });
        }
        if (/^\/api\/owner\/parties\/[^/]+\/contra-offset$/.test(reqPath)) {
          return sendJson(201, { success: true, data: { contraId: 'CNT-000001' } });
        }
        if (/^\/api\/owner\/parties\/[^/]+\/contra-offset\/void$/.test(reqPath)) {
          return sendJson(200, { success: true, data: { status: 'voided' } });
        }
        if (reqPath === '/api/owner/parties/customer-payments/split' && method === 'POST') {
          if (requireOverpaymentConfirmOnce && !body?.keepExcessAsAdvance) {
            return sendJson(409, {
              success: false,
              code: 'overpayment-confirmation-required',
              excessPaisa: 50000,
              openDuePaisa: 500000,
              message: 'Payment exceeds open due. Confirm keeping excess as Party Advance.',
            });
          }
          return sendJson(201, { success: true, data: { entryId: 'CLD-000001' } });
        }
        if (reqPath === '/api/owner/parties/customer-payments/update' && method === 'POST') {
          return sendJson(200, { success: true, data: { status: 'updated' } });
        }
        if (reqPath === '/api/owner/parties/customer-payments/void' && method === 'POST') {
          return sendJson(200, { success: true, data: { status: 'voided' } });
        }
        if (reqPath === '/api/owner/parties/supplier-payments/split' && method === 'POST') {
          return sendJson(201, { success: true, data: { paymentId: 'SPY-000001' } });
        }
        if (reqPath === '/api/owner/parties/supplier-payments/update' && method === 'POST') {
          return sendJson(200, { success: true, data: { status: 'updated' } });
        }
        if (reqPath === '/api/owner/parties/supplier-payments/void' && method === 'POST') {
          return sendJson(200, { success: true, data: { status: 'voided' } });
        }
        if (/^\/api\/owner\/parties\/[^/]+\/opening-audited$/.test(reqPath)) {
          return sendJson(200, { success: true, data: { status: 'updated' } });
        }
        if (/^\/api\/owner\/parties\/[^/]+\/archive$/.test(reqPath)) {
          return sendJson(200, { success: true, data: { status: 'archived' } });
        }
        if (reqPath === '/api/owner/parties/cheques' && method === 'POST') {
          return sendJson(201, { success: true, data: { chequeId: 'CHQ-000001' } });
        }
        if (reqPath === '/api/owner/parties/cheques/status' && method === 'POST') {
          return sendJson(200, { success: true, data: { status: 'updated' } });
        }
        if (/^\/api\/owner\/parties\/[^/]+\/adjustments$/.test(reqPath)) {
          return sendJson(201, { success: true, data: { adjustmentId: 'ADJ-000001' } });
        }
        if (/^\/api\/owner\/parties\/[^/]+\/adjustments\/void$/.test(reqPath)) {
          return sendJson(200, { success: true, data: { status: 'voided' } });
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

async function setupPage(context, opts = {}) {
  const page = await context.newPage();
  await page.route(/^https:\/\/fonts\.(googleapis|gstatic)\.com\//, (route) =>
    route.fulfill({ status: 200, contentType: 'text/css; charset=utf-8', body: '' }),
  );
  const errors = attachErrorGuards(page, opts);
  return { page, errors };
}

async function selectFormOption(page, dialog, selectIndex, optionText) {
  await dialog.locator('button[aria-haspopup="listbox"]').nth(selectIndex).click();
  await page.getByRole('option', { name: new RegExp(`^${optionText}$`, 'i') }).first().click();
}

function attachErrorGuards(page, { allowExpected409 = false, allowExpected401 = false } = {}) {
  const errors = [];
  page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
  page.on('console', (msg) => {
    if (msg.type() !== 'error') return;
    const txt = msg.text();
    if (allowExpected409 && /status of 409/i.test(txt)) return;
    if (allowExpected401 && /status of 401/i.test(txt)) return;
    errors.push(`console.error: ${txt}`);
  });
  return errors;
}

async function assertNoHorizontalOverflow(page, label) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  assert.ok(overflow <= 0, `${label}: horizontal overflow detected (${overflow}px)`);
}

// ---------------------------------------------------------------------------
// Test 1: 7-Role Combined View & Non-Cash Contra Offset (1440×900, Light + Dark)
// ---------------------------------------------------------------------------

test('SB-PARTY-05-01 (1440×900, Light + Dark): 7-Role Combined View defaults Owner/Payee unchecked, updates badge on toggle, blocks Owner/Payee contra, and posts valid Customer<->Supplier contra offset', async () => {
  sessionMode = 'owner';
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const { page, errors } = await setupPage(context);
  apiCalls.length = 0;

  try {
    await page.goto(`${baseUrl}/hisabiq/#/app/parties?id=PTY-000001&role=Customer`, { waitUntil: 'networkidle' });
    const combinedToggle = page.getByTestId('party-combined-view-toggle');
    await combinedToggle.waitFor({ state: 'visible', timeout: 10000 });
    await combinedToggle.click();

    const chips = page.getByTestId('party-combined-role-chips');
    await chips.waitFor({ state: 'visible', timeout: 5000 });

    const chipCheckbox = (roleName) =>
      chips.locator('label', { hasText: new RegExp(`^${roleName}$`) }).locator('input[type="checkbox"]');

    assert.equal(await chipCheckbox('Customer').isChecked(), true, 'Customer should default checked');
    assert.equal(await chipCheckbox('Supplier').isChecked(), true, 'Supplier should default checked');
    assert.equal(await chipCheckbox('Vendor').isChecked(), true, 'Vendor should default checked');
    assert.equal(await chipCheckbox('Owner').isChecked(), false, 'Owner must default unchecked');
    assert.equal(await chipCheckbox('Payee').isChecked(), false, 'Payee must default unchecked');

    const badge = page.getByTestId('party-combined-direction-badge');
    const initialBadgeText = await badge.innerText();
    assert.match(initialBadgeText, /receive|2,000|2000/i, `Expected receivable net badge, got: ${initialBadgeText}`);

    await assertNoHorizontalOverflow(page, 'Combined View Light 1440px');
    await snap(page, 'sb-party-05-combined-view-light-1440.png');

    await setTheme(page, 'dark');
    await assertNoHorizontalOverflow(page, 'Combined View Dark 1440px');
    await snap(page, 'sb-party-05-combined-view-dark-1440.png');
    await setTheme(page, 'light');

    // Unchecking Customer flips net from +৳2,000 receivable to -৳3,000 payable
    await chipCheckbox('Customer').uncheck();
    const payableBadgeText = await badge.innerText();
    assert.match(payableBadgeText, /pay|3,000|3000/i, `Expected payable net badge after unchecking Customer, got: ${payableBadgeText}`);
    await chipCheckbox('Customer').check();

    // Open Contra / Offset dialog
    await page.getByTestId('party-contra-offset-btn').click();
    const dialog = page.getByRole('dialog', { name: /Non-cash contra offset/i });
    await dialog.waitFor({ state: 'visible', timeout: 5000 });

    const submitBtn = dialog.getByRole('button', { name: /Post Contra Offset/i });

    // Selecting Owner blocks submit with validation alert
    await selectFormOption(page, dialog, 1, 'Owner');
    await dialog.locator('[role="alert"]').waitFor({ state: 'visible', timeout: 3000 });
    assert.equal(await submitBtn.isDisabled(), true, 'Owner contra offset must be blocked');

    // Selecting Payee also blocks submit with validation alert
    await selectFormOption(page, dialog, 1, 'Payee');
    await dialog.locator('[role="alert"]').waitFor({ state: 'visible', timeout: 3000 });
    assert.equal(await submitBtn.isDisabled(), true, 'Payee contra offset must be blocked');

    // Valid Customer <-> Supplier contra offset
    await selectFormOption(page, dialog, 0, 'Customer');
    await selectFormOption(page, dialog, 1, 'Supplier');
    assert.equal(await submitBtn.isDisabled(), false, 'Customer<->Supplier contra offset must be enabled');

    await dialog.locator('input[inputmode="decimal"]').fill('1500');
    await dialog.locator('input[placeholder*="settlement" i]').fill('Monthly cross-role settlement');
    await submitBtn.click();
    await dialog.waitFor({ state: 'hidden', timeout: 5000 });

    const contraPost = apiCalls.find((c) => c.method === 'POST' && c.path === '/api/owner/parties/PTY-000001/contra-offset');
    assert.ok(contraPost, 'Must POST /api/owner/parties/PTY-000001/contra-offset');
    assert.equal(contraPost.body.receivableRole, 'Customer');
    assert.equal(contraPost.body.payableRole, 'Supplier');
    assert.equal(contraPost.body.amount, 1500);
    assert.equal(contraPost.body.reason, 'Monthly cross-role settlement');
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});

// ---------------------------------------------------------------------------
// Test 2: Split Payment, Allocation Panel, Settlement Discount & 409 Overpayment
// ---------------------------------------------------------------------------

test('SB-PARTY-05-02 (1440×900): Split Payment expands bill allocation panel, applies Settlement Discount, handles 409 overpayment confirmation without ghost posting, and retries with keepExcessAsAdvance: true', async () => {
  sessionMode = 'owner';
  requireOverpaymentConfirmOnce = true;
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const { page, errors } = await setupPage(context, { allowExpected409: true });
  apiCalls.length = 0;

  try {
    await page.goto(`${baseUrl}/hisabiq/#/app/parties?id=PTY-000001&role=Customer`, { waitUntil: 'networkidle' });
    await page.getByRole('button', { name: /Receive payment/i }).first().click();

    const dialog = page.getByRole('dialog', { name: /Party payment/i });
    await dialog.waitFor({ state: 'visible', timeout: 8000 });

    // Expand progressive bill allocation panel
    const allocPanel = dialog.getByTestId('party-bill-allocation-panel');
    await allocPanel.waitFor({ state: 'visible', timeout: 5000 });
    await allocPanel.locator('summary').click();
    assert.equal(await allocPanel.evaluate((el) => el.open), true, 'Allocation panel must expand');

    // Enter amount exceeding open due (5000) + Settlement Discount (200) + Reason
    await dialog.getByRole('textbox', { name: 'Payment amount' }).fill('5300');
    await dialog.getByTestId('party-settlement-discount-input').fill('200');
    await dialog.getByRole('textbox', { name: /Payment reason/i }).fill('Early cash settlement');

    // First submit triggers server 409 overpayment-confirmation-required
    await dialog.getByRole('button', { name: /Review payment/i }).click();
    await dialog.getByRole('button', { name: /Confirm receive payment/i }).click();

    // Verify modal stays open, alert shown, and keepExcessAsAdvance checkbox is visible
    const keepExcess = dialog.getByTestId('party-keep-excess-advance');
    await keepExcess.waitFor({ state: 'visible', timeout: 5000 });
    await dialog.locator('[role="alert"]').waitFor({ state: 'visible', timeout: 5000 });
    assert.equal(await dialog.isVisible(), true, 'Dialog must stay open on 409 without ghost posting');

    // Tick keepExcessAsAdvance, capture screenshot, and re-confirm
    await keepExcess.check();
    await assertNoHorizontalOverflow(page, 'Payment Overpayment Modal 1440px');
    await snap(page, 'sb-party-05-payment-overpayment-1440.png');

    await dialog.getByRole('button', { name: /Review payment/i }).click();
    await dialog.getByRole('button', { name: /Confirm receive payment/i }).click();
    await dialog.waitFor({ state: 'hidden', timeout: 8000 });

    const splitPosts = apiCalls.filter((c) => c.method === 'POST' && c.path === '/api/owner/parties/customer-payments/split');
    assert.equal(splitPosts.length, 2, 'Expected initial 409 attempt and confirmed retry');
    assert.equal(splitPosts[0].body.keepExcessAsAdvance, false);
    assert.equal(splitPosts[1].body.keepExcessAsAdvance, true);
    assert.equal(splitPosts[1].body.discount, 200);
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});

// ---------------------------------------------------------------------------
// Test 3: Store-Header Statement Print (A4 & 80mm, Clean Title, Zero "Invoice")
// ---------------------------------------------------------------------------

test('SB-PARTY-05-03 (1440×900): Statement Print matches active Invoice Studio design, has zero "Invoice" in title/header, toggles A4/80mm cleanly, renders Settlement Discount, and prints popup-free', async () => {
  sessionMode = 'owner';
  requireOverpaymentConfirmOnce = false;
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const { page, errors } = await setupPage(context);
  apiCalls.length = 0;

  try {
    await page.goto(`${baseUrl}/hisabiq/#/app/parties?id=PTY-000001&role=Customer`, { waitUntil: 'networkidle' });

    // Record a payment with Settlement Discount so the statement renders the Settlement Discount sub-line
    await page.getByRole('button', { name: /Receive payment/i }).first().click();
    const payDlg = page.getByRole('dialog', { name: /Party payment/i });
    await payDlg.waitFor({ state: 'visible', timeout: 8000 });
    await payDlg.getByRole('textbox', { name: 'Payment amount' }).fill('1000');
    await payDlg.getByTestId('party-settlement-discount-input').fill('150');
    await payDlg.getByRole('textbox', { name: /Payment reason/i }).fill('Settlement discount waiver');
    await payDlg.getByRole('button', { name: /Review payment/i }).click();
    await payDlg.getByRole('button', { name: /Confirm receive payment/i }).click();
    await payDlg.waitFor({ state: 'hidden', timeout: 8000 });

    // Open Statement Print
    await page.getByRole('button', { name: /Print statement|Statement/i }).first().click();
    const stmtDlg = page.locator('[data-party-statement-dialog]');
    await stmtDlg.waitFor({ state: 'visible', timeout: 8000 });

    const printRoot = stmtDlg.locator('#party-statement-print');
    assert.equal(await printRoot.getAttribute('data-statement-design'), 'modern', 'Must mirror active Invoice Studio design');
    assert.equal(await printRoot.getAttribute('data-statement-paper'), 'A4', 'Default statement paper must be A4');

    const titleText = await stmtDlg.locator('h2, [role="heading"]').first().innerText();
    assert.match(titleText, /Customer Statement|Account Statement/i);
    assert.doesNotMatch(titleText, /invoice|ইনভয়েস/i, 'Statement dialog title must never contain "Invoice"');

    const headerText = await printRoot.locator('> div').first().innerText();
    assert.doesNotMatch(headerText, /invoice|ইনভয়েস/i, 'Statement header must never contain "Invoice"');

    const fullStmtText = await printRoot.innerText();
    assert.match(fullStmtText, /Settlement Discount/i, 'Statement must render Settlement Discount sub-line');

    await assertNoHorizontalOverflow(page, 'Statement A4 1440px');
    await page.waitForTimeout(300);
    await snap(page, 'sb-party-05-statement-a4-1440.png');

    // Toggle to 80mm thermal and verify attribute + 0px overflow
    const paperToggle = stmtDlg.getByTestId('party-statement-paper-toggle');
    await paperToggle.getByRole('button', { name: '80mm' }).click();
    assert.equal(await printRoot.getAttribute('data-statement-paper'), '80mm');
    await assertNoHorizontalOverflow(page, 'Statement 80mm 1440px');
    await snap(page, 'sb-party-05-statement-80mm-1440.png');

    // Toggle back to A4
    await paperToggle.getByRole('button', { name: 'A4' }).click();
    assert.equal(await printRoot.getAttribute('data-statement-paper'), 'A4');

    // Verify popup-free printing: window.open must never be called; stub window.print to avoid headless hang
    await page.evaluate(() => {
      window.__sbPartyOpenCalls = 0;
      window.open = () => {
        window.__sbPartyOpenCalls += 1;
        return null;
      };
      window.print = () => {};
    });
    await stmtDlg.locator('[data-party-statement-print-btn]').click();
    await page.waitForTimeout(200);
    const openCalls = await page.evaluate(() => window.__sbPartyOpenCalls);
    assert.equal(openCalls, 0, 'Popup-free statement print must never call window.open');
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});

// ---------------------------------------------------------------------------
// Test 4: Mobile 390×844 (Light + Dark) — Adjustment/Bad Debt, Zero-Balance Archive, Show Voided & SMS
// ---------------------------------------------------------------------------

test('SB-PARTY-05-04 (390×844 Mobile, Light + Dark): PartyDetailResponsive renders with 0px overflow, toggles Show Voided, posts Bad Debt adjustment, enforces zero-balance archive, and opens SmsReminderDialog', async () => {
  sessionMode = 'owner';
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const { page, errors } = await setupPage(context);
  apiCalls.length = 0;

  try {
    await page.goto(`${baseUrl}/hisabiq/#/app/parties?id=PTY-000001&role=Customer`, { waitUntil: 'networkidle' });
    await page.getByTestId('party-mobile-actions').waitFor({ state: 'visible', timeout: 10000 });
    await assertNoHorizontalOverflow(page, 'PartyDetail Mobile Light 390px');
    await snap(page, 'sb-party-05-mobile-detail-light-390.png');

    // Open responsive toolbar advanced filters & toggle Show Voided
    await page.locator('[data-party-ledger-filter-toggle]:visible').first().click();
    const showVoided = page.getByTestId('party-show-voided-toggle');
    await showVoided.waitFor({ state: 'visible', timeout: 5000 });
    await showVoided.check();
    assert.equal(await showVoided.isChecked(), true);

    // Open Mobile More sheet -> Adjustment / Bad Debt
    await page.getByTestId('party-mobile-actions').getByRole('button', { name: /More/i }).click();
    await page.getByRole('button', { name: /Adjustment \/ Bad Debt/i }).click();

    const adjDlg = page.getByRole('dialog', { name: /Manual adjustment or bad debt write-off/i });
    await adjDlg.waitFor({ state: 'visible', timeout: 5000 });
    await adjDlg.locator('select').first().selectOption('bad_debt');
    await adjDlg.locator('input[inputmode="decimal"]').fill('400');
    await adjDlg.locator('input[placeholder*="Explain" i]').fill('Uncollectible balance write-off');
    await adjDlg.getByRole('button', { name: /Post Adjustment/i }).click();
    await adjDlg.waitFor({ state: 'hidden', timeout: 5000 });

    const adjPost = apiCalls.find((c) => c.method === 'POST' && c.path === '/api/owner/parties/PTY-000001/adjustments');
    assert.ok(adjPost, 'Must POST /api/owner/parties/PTY-000001/adjustments');
    assert.equal(adjPost.body.adjustmentType, 'bad_debt');
    assert.equal(adjPost.body.amount, 400);

    // Open Mobile More sheet -> Archive on non-zero party (must block confirm)
    await page.getByTestId('party-mobile-actions').getByRole('button', { name: /More/i }).click();
    await page.getByTestId('party-archive-btn').click();
    const blockedArchiveDlg = page.getByRole('dialog', { name: /Archive party/i });
    await blockedArchiveDlg.waitFor({ state: 'visible', timeout: 5000 });
    await blockedArchiveDlg.locator('[role="alert"]').waitFor({ state: 'visible', timeout: 3000 });
    assert.equal(
      await blockedArchiveDlg.getByRole('button', { name: /Confirm Archive/i }).isDisabled(),
      true,
      'Non-zero balance party must block archive confirm',
    );
    await blockedArchiveDlg.getByRole('button', { name: /Cancel/i }).click();
    await blockedArchiveDlg.waitFor({ state: 'hidden', timeout: 5000 });

    // Navigate to ৳0-balance party (PTY-000002) and confirm archive succeeds
    await page.goto(`${baseUrl}/hisabiq/#/app/parties?id=PTY-000002&role=Customer`, { waitUntil: 'networkidle' });
    await page.getByTestId('party-mobile-actions').waitFor({ state: 'visible', timeout: 10000 });
    await page.getByTestId('party-mobile-actions').getByRole('button', { name: /More/i }).click();
    await page.getByTestId('party-archive-btn').click();
    const zeroArchiveDlg = page.getByRole('dialog', { name: /Archive party/i });
    await zeroArchiveDlg.waitFor({ state: 'visible', timeout: 5000 });
    const confirmArchiveBtn = zeroArchiveDlg.getByRole('button', { name: /Confirm Archive/i });
    assert.equal(await confirmArchiveBtn.isDisabled(), false, '৳0-balance party must allow archive confirm');
    await confirmArchiveBtn.click();
    await zeroArchiveDlg.waitFor({ state: 'hidden', timeout: 5000 });

    const archivePost = apiCalls.find((c) => c.method === 'POST' && c.path === '/api/owner/parties/PTY-000002/archive');
    assert.ok(archivePost, 'Must POST /api/owner/parties/PTY-000002/archive');

    // Verify 1-tap SMS Reminder parity on mobile
    await page.getByTestId('party-detail-mobile-sms-btn').click();
    const smsDialog = page.getByRole('dialog').last();
    await smsDialog.waitFor({ state: 'visible', timeout: 5000 });
    assert.match(await smsDialog.innerText(), /SMS|Reminder|রিমাইন্ডার/i);
    await page.keyboard.press('Escape');
    await page.waitForTimeout(150);

    // Dark mode mobile overflow + screenshot
    await setTheme(page, 'dark');
    await assertNoHorizontalOverflow(page, 'PartyDetail Mobile Dark 390px');
    await snap(page, 'sb-party-05-mobile-detail-dark-390.png');
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});

// ---------------------------------------------------------------------------
// Test 5: Settings View/Edit/Delete Day-Windows & Staff Row Action Gating
// ---------------------------------------------------------------------------

test('SB-PARTY-05-05 (1440×900): Settings Team role modal saves clean View/Edit/Delete day-windows (zero delete:"disabled") and Staff session gates aged PartyLedgerRowActions', async () => {
  // Part A: Owner Settings -> Team & roles
  sessionMode = 'owner';
  const ownerCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const { page: ownerPage, errors: ownerErrors } = await setupPage(ownerCtx);
  apiCalls.length = 0;

  try {
    await ownerPage.goto(`${baseUrl}/hisabiq/#/app/settings/team`, { waitUntil: 'networkidle' });
    const createRoleBtn = ownerPage.getByRole('button', { name: /Create role/i }).first();
    await createRoleBtn.waitFor({ state: 'visible', timeout: 10000 });
    await createRoleBtn.click();

    const viewSel = ownerPage.getByTestId('role-window-view-parties');
    const editSel = ownerPage.getByTestId('role-window-edit-parties');
    const delSel = ownerPage.getByTestId('role-window-delete-parties');
    const editOpeningCb = ownerPage.getByTestId('role-party-edit-opening');
    const manualAdjCb = ownerPage.getByTestId('role-party-manual-adjustment');

    await viewSel.waitFor({ state: 'visible', timeout: 5000 });
    await editSel.waitFor({ state: 'visible', timeout: 5000 });
    await delSel.waitFor({ state: 'visible', timeout: 5000 });
    await editOpeningCb.waitFor({ state: 'visible', timeout: 5000 });
    await manualAdjCb.waitFor({ state: 'visible', timeout: 5000 });

    const roleModal = ownerPage.getByRole('dialog');
    await roleModal.locator('input[type="text"]').first().fill('Ledger Auditor');
    await viewSel.selectOption('7');
    await editSel.selectOption('same');
    await delSel.selectOption('none');
    await editOpeningCb.check();
    await manualAdjCb.check();

    await assertNoHorizontalOverflow(ownerPage, 'TeamSettings Role Modal 1440px');
    await snap(ownerPage, 'sb-party-05-team-role-modal-1440.png');

    await roleModal.getByRole('button', { name: /Save role|Create role/i }).click();
    await roleModal.waitFor({ state: 'hidden', timeout: 5000 });

    const rolePost = apiCalls.find((c) => c.method === 'POST' && c.path === '/api/owner/roles');
    assert.ok(rolePost, 'Must POST /api/owner/roles');
    assert.equal(rolePost.body.name, 'Ledger Auditor');
    assert.equal(rolePost.body.permissions.parties.view, '7');
    assert.equal(rolePost.body.permissions.parties.edit, 'same');
    assert.equal(rolePost.body.permissions.parties.delete, 'none');
    assert.notEqual(rolePost.body.permissions.parties.delete, 'disabled');
    assert.equal(rolePost.body.permissions.parties.editOpening, true);
    assert.equal(rolePost.body.permissions.parties.manualAdjustment, true);
    assert.deepEqual(ownerErrors, []);
  } finally {
    await ownerCtx.close();
  }

  // Part B: Staff session boots with edit:'same', delete:'none' -> disables edit/delete on 2026-12-10 entry
  sessionMode = 'staff';
  const staffCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const { page: staffPage, errors: staffErrors } = await setupPage(staffCtx, { allowExpected401: true });

  try {
    await staffPage.goto(`${baseUrl}/hisabiq/#/app/parties?id=PTY-000001&role=Customer`, { waitUntil: 'domcontentloaded' });
    const rowActionBtn = staffPage.getByRole('button', { name: /Actions for OPEN-CUSTOMER/i });
    await rowActionBtn.waitFor({ state: 'visible', timeout: 15000 });
    await rowActionBtn.click();

    const menu = staffPage.locator('[aria-label="Transaction row actions"]');
    await menu.waitFor({ state: 'visible', timeout: 5000 });

    const editItem = menu.getByRole('button', { name: /^Edit$/i });
    const deleteItem = menu.getByRole('button', { name: /Delete/i });

    assert.equal(await editItem.isDisabled(), true, 'Staff edit on aged entry must be disabled');
    assert.match(await editItem.getAttribute('title') || '', /edit window \(same\)/i);

    assert.equal(await deleteItem.isDisabled(), true, 'Staff delete with delete:none must be disabled');
    assert.match(await deleteItem.getAttribute('title') || '', /delete window \(none\)|permission/i);

    await assertNoHorizontalOverflow(staffPage, 'Staff PartyLedgerRowActions 1440px');
    assert.deepEqual(staffErrors, []);
  } finally {
    sessionMode = 'owner';
    await staffCtx.close();
  }
});
