/**
 * M01/M09 Playwright Print-Media QA for Thermal 58mm/80mm Print Engine & Dynamic Buttons.
 *
 * Verifies against the real compiled `dist-owner/hisabiq/` SPA in Chromium:
 * 1. Popup-free printing (0 `window.open` calls; uses in-page `#hisabiq-print-root`).
 * 2. Dynamic default-size print buttons: ONE prominent primary button (`Print (80mm)` /
 *    `Print (58mm)` / `Print (A4)`) and ONLY the other two sizes beside it (no duplicates).
 * 3. Emulated `@media print` for 58mm and 80mm thermal rolls with long EN + BN product names:
 *    - Zero horizontal overflow inside `#document-receipt`
 *    - Dynamic measured `@page` height != `297mm`
 *    - Pure-black ink (`rgb(0, 0, 0)`) and 2-line 58mm item rows (`[data-thermal-58-row]`)
 *    - Cleanup removes `#hisabiq-print-root` cleanly on `afterprint`.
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

function startHisabiqServer(defaultPaper = '80mm') {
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
          ownerSubject: 'owner-m01-thermal',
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
              'Invoice Paper Size': defaultPaper,
              'Invoice Footer': 'ধন্যবাদ, আবার আসবেন',
              'Invoice Language': 'mixed',
            },
          },
        });
      }
      if (reqPath === '/api/owner/v2/sales' || reqPath === '/api/owner/sales') {
        const mockSale = {
          invoiceId: 'INV-THERMAL-001',
          date: '2026-12-25',
          customerName: 'Karim Builders & Traders',
          customerPhone: '01711-223344',
          subtotal: 12450,
          discount: 450,
          rounding: 0,
          grandTotal: 12000,
          total: 12000,
          paidAmount: 12000,
          paid: 12000,
          dueAmount: 0,
          due: 0,
          paymentMethod: 'Cash',
          paymentStatus: 'Paid',
          status: 'Paid',
          payments: [{ id: 'pay-1', method: 'Cash', account: 'Cash Drawer', amount: 12000 }],
          lines: [
            {
              id: 'line-1',
              productId: 'PRD-001',
              name: 'RAK Ceramics Super Glossy Wall Tile 24x48 · আরএকে সিরামিকস সুপার গ্লসি ওয়াল টাইলস ২৪x৪৮',
              nameBn: 'আরএকে সিরামিকস সুপার গ্লসি ওয়াল টাইলস প্রিমিয়াম গ্রেড',
              quantity: '10 Box',
              qty: 10,
              unit: 'Box',
              price: 1245,
              total: 12450,
            },
          ],
        };
        return sendJson(200, {
          success: true,
          data: reqPath === '/api/owner/sales' ? { sales: [mockSale] } : [mockSale],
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

test('M01 Playwright Print-Media QA: popup-free 58mm & 80mm thermal receipts with long EN+BN names, dynamic height != 297mm, zero overflow, dynamic buttons', async () => {
  assert.equal(existsSync(join(DIST_DIR, 'index.html')), true, 'Build dist-owner/hisabiq first (`npm run build:hisabiq-ui`)');

  const { server, baseUrl } = await startHisabiqServer('80mm');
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
      window.open = (...args) => {
        window.__popupCalls += 1;
        return null;
      };
      window.print = () => {
        window.__printCalls += 1;
      };
    });

    await page.goto(`${baseUrl}/hisabiq/#/app/sales`, { waitUntil: 'networkidle' });
    const invoiceRow = page.locator('tbody tr', { hasText: 'INV-THERMAL-001' }).first();
    await invoiceRow.waitFor({ state: 'visible', timeout: 10000 });
    await invoiceRow.click();

    // 1. Dynamic default-size print buttons: default is 80mm -> 1 primary `Print (80mm)` + ONLY `A4` & `58mm` (no duplicate 80mm)
    const primaryBtn = page.locator('[data-sales-print-primary]');
    await primaryBtn.waitFor({ state: 'visible', timeout: 8000 });
    assert.match(await primaryBtn.innerText(), /Print \(80mm\)|প্রিন্ট \(80mm\)/);
    assert.equal(await page.locator('[data-print-paper="80 mm"]').count(), 1, '80 mm button must not be duplicated');
    assert.equal(await page.locator('[data-print-paper="A4"]').count(), 1, 'A4 secondary button must be present');
    assert.equal(await page.locator('[data-print-paper="58 mm"]').count(), 1, '58 mm secondary button must be present');

    // 2. Print 58mm thermal receipt (popup-free, emulated print media)
    await page.locator('[data-print-paper="58 mm"]').click();
    await page.waitForFunction(() => window.__printCalls === 1, null, { timeout: 8000 });
    await page.emulateMedia({ media: 'print' });

    const metrics58 = await page.evaluate(() => {
      const root = document.getElementById('hisabiq-print-root');
      const style = document.getElementById('hisabiq-print-style');
      const receipt = root?.querySelector('#document-receipt');
      const article = receipt?.querySelector('.invoice-document');
      const row58Count = receipt?.querySelectorAll('[data-thermal-58-row]').length ?? 0;
      const computedColor = article ? getComputedStyle(article).color : '';
      return {
        popupCalls: window.__popupCalls,
        printCalls: window.__printCalls,
        hasRoot: Boolean(root),
        paper: root?.getAttribute('data-print-paper'),
        measuredHeightMm: Number(root?.getAttribute('data-measured-height-mm') || '0'),
        styleText: style?.textContent || '',
        receiptScrollWidth: receipt ? receipt.scrollWidth : 0,
        receiptClientWidth: receipt ? receipt.clientWidth : 0,
        articleWidth: article ? Math.round(article.getBoundingClientRect().width) : 0,
        row58Count,
        computedColor,
      };
    });

    assert.equal(metrics58.popupCalls, 0, 'Must NEVER call window.open (popup-free printing)');
    assert.equal(metrics58.hasRoot, true, '#hisabiq-print-root must be mounted during print');
    assert.equal(metrics58.paper, '58 mm');
    assert.ok(metrics58.measuredHeightMm >= 60 && metrics58.measuredHeightMm !== 297, `Expected dynamic 58mm height != 297mm, got ${metrics58.measuredHeightMm}`);
    assert.match(metrics58.styleText, new RegExp(`@page\\{size:58mm ${metrics58.measuredHeightMm}mm;margin:0\\}`));
    assert.ok(metrics58.row58Count >= 1, '58mm receipt must use 2-line [data-thermal-58-row] layout');
    assert.ok(
      metrics58.receiptScrollWidth <= metrics58.receiptClientWidth + 2,
      `58mm horizontal overflow detected: scrollWidth=${metrics58.receiptScrollWidth} > clientWidth=${metrics58.receiptClientWidth}`,
    );
    assert.equal(metrics58.computedColor, 'rgb(0, 0, 0)', 'Thermal ink must be pure black #000');

    // Trigger afterprint cleanup and verify DOM cleaned
    await page.evaluate(() => window.dispatchEvent(new Event('afterprint')));
    assert.equal(await page.locator('#hisabiq-print-root').count(), 0, 'afterprint must clean up #hisabiq-print-root');

    // 3. Print 80mm thermal receipt via primary button
    await page.emulateMedia({ media: 'screen' });
    await primaryBtn.click();
    await page.waitForFunction(() => window.__printCalls === 2, null, { timeout: 8000 });
    await page.emulateMedia({ media: 'print' });

    const metrics80 = await page.evaluate(() => {
      const root = document.getElementById('hisabiq-print-root');
      const style = document.getElementById('hisabiq-print-style');
      const receipt = root?.querySelector('#document-receipt');
      return {
        popupCalls: window.__popupCalls,
        paper: root?.getAttribute('data-print-paper'),
        measuredHeightMm: Number(root?.getAttribute('data-measured-height-mm') || '0'),
        styleText: style?.textContent || '',
        receiptScrollWidth: receipt ? receipt.scrollWidth : 0,
        receiptClientWidth: receipt ? receipt.clientWidth : 0,
      };
    });

    assert.equal(metrics80.popupCalls, 0);
    assert.equal(metrics80.paper, '80 mm');
    assert.ok(metrics80.measuredHeightMm >= 60 && metrics80.measuredHeightMm !== 297, `Expected dynamic 80mm height != 297mm, got ${metrics80.measuredHeightMm}`);
    assert.match(metrics80.styleText, new RegExp(`@page\\{size:80mm ${metrics80.measuredHeightMm}mm;margin:0\\}`));
    assert.ok(
      metrics80.receiptScrollWidth <= metrics80.receiptClientWidth + 2,
      `80mm horizontal overflow detected: scrollWidth=${metrics80.receiptScrollWidth} > clientWidth=${metrics80.receiptClientWidth}`,
    );

    await page.evaluate(() => window.dispatchEvent(new Event('afterprint')));
    await context.close();
  } finally {
    await browser.close();
    server.close();
  }
});
