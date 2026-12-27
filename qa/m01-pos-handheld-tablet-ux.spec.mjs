import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { chromium } from 'playwright';
import { buildHisabiqDemo } from '../scripts/build-hisabiq-demo.mjs';

const mime = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.json': 'application/json',
  '.woff2': 'font/woff2',
};

let server;
let browser;
let baseUrl;
const distDir = resolve(process.cwd(), '.wrangler/hisabiq-demo-dist');

before(async () => {
  await buildHisabiqDemo({ skipWranglerCheck: true }).catch(async () => {
    // Fallback: distDir already built by npm run build:hisabiq-demo
  });
  server = createServer((req, res) => {
    void (async () => {
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      let pathname = url.pathname;
      if (pathname === '/' || pathname === '') pathname = '/index.html';
      const file = resolve(distDir, '.' + pathname);
      if (!file.startsWith(distDir)) {
        res.writeHead(403);
        res.end();
        return;
      }
      try {
        const bytes = await readFile(file);
        res.writeHead(200, { 'Content-Type': mime[extname(file)] || 'application/octet-stream' });
        res.end(bytes);
      } catch {
        const fallback = await readFile(join(distDir, 'index.html'));
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(fallback);
      }
    })();
  });
  await new Promise((ok, err) => {
    server.once('error', err);
    server.listen(0, '127.0.0.1', ok);
  });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch({
    headless: true,
    ...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE
      ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE }
      : {}),
    args: ['--no-sandbox'],
  });
});

after(async () => {
  await browser?.close();
  if (server?.listening) await new Promise((done) => server.close(done));
});

async function openPos(viewport, { hasTouch = false, dark = false, reducedMotion = 'no-preference', category = 'hardware' } = {}) {
  const context = await browser.newContext({ viewport, hasTouch, reducedMotion });
  const page = await context.newPage();
  await page.addInitScript(({ isDark, shopCategory }) => {
    try {
      localStorage.setItem(
        'hisabiq-demo-profile-v1',
        JSON.stringify({
          category: shopCategory,
          shopName: shopCategory === 'tiles' ? 'Mirpur Tiles & Sanitary Gallery' : 'SherERP Hardware & Sanitary',
          ownerName: 'Md. Shoaib',
          createdAt: '2026-12-26T00:00:00.000Z',
          actionCount: 1,
          completedSteps: [],
          backupNudgeDismissed: true,
        }),
      );
      if (isDark) {
        document.documentElement.classList.add('dark');
        localStorage.setItem('hisabiq-theme', 'dark');
      } else {
        document.documentElement.classList.remove('dark');
      }
    } catch {}
  }, { isDark: dark, shopCategory: category });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.route(
    /^https:\/\/(fonts\.googleapis|fonts\.gstatic|www\.googletagmanager|www\.clarity|us\.i\.posthog)/,
    (r) => r.abort(),
  );
  await page.goto(`${baseUrl}/#/app/pos`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('[data-pos-compact]', { timeout: 15000 });
  if (dark) {
    await page.evaluate(() => document.documentElement.classList.add('dark'));
  }
  return { page, context, errors };
}

test('Handheld 390px phone: focus-to-browse full scrollable catalog, compact cart, docked tabbed line edit sheet, reorder, and 2-tab checkout', async () => {
  const { page, context, errors } = await openPos({ width: 390, height: 844 }, { hasTouch: true });
  try {
    // 1. Empty cart shows no spurious red validation banner
    assert.equal(await page.locator('[data-pos-checkout] [role="alert"]').count(), 0);
    assert.equal(await page.locator('[data-testid="pos-mobile-warning-btn"]').count(), 0);

    // 2. Focus inline search without typing shows >8 catalog items and scrolls smoothly
    const combo = page.locator('[data-testid="pos-mobile-add-row"] input[role="combobox"]');
    await combo.click();
    await page.waitForSelector('#pos-product-list [role="option"]');
    const optionCount = await page.locator('#pos-product-list [role="option"]').count();
    assert.ok(optionCount > 8, `Expected >8 catalog products on focus, got ${optionCount}`);

    const scrolled = await page.evaluate(() => {
      const ul = document.getElementById('pos-product-list');
      if (!ul) return 0;
      ul.scrollTop = 160;
      return ul.scrollTop;
    });
    assert.ok(scrolled > 0, 'Product dropdown must scroll smoothly');

    // Pick first product from dropdown
    await page.locator('#pos-product-list [role="option"]').first().click();
    await page.waitForSelector('[data-testid="pos-mobile-cart-row"]');

    // Add second product from Quick items
    await page.locator('.pos-quick-grid button').nth(1).click();
    await page.waitForFunction(
      () => document.querySelectorAll('[data-testid="pos-mobile-cart-row"]').length >= 2,
    );

    // 3. Tap first row opens docked PosLineEditSheet, reorder moves row down cleanly
    const firstBefore = await page.locator('[data-testid="pos-mobile-cart-row"]').first().innerText();
    await page.locator('[data-testid="pos-mobile-cart-row"] [data-pos-mobile-row-edit]').first().click();
    await page.waitForSelector('[data-testid="pos-line-edit-sheet"]');
    assert.ok(await page.locator('[data-testid="pos-edit-tab-price"]').isVisible());
    assert.ok(await page.locator('[data-testid="pos-edit-tab-unit"]').isVisible());
    await page.locator('[data-testid="pos-line-edit-sheet"] button[aria-label*="Move item down"]').click();
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('[data-testid="pos-line-edit-sheet"]'));
    const firstAfter = await page.locator('[data-testid="pos-mobile-cart-row"]').first().innerText();
    assert.notEqual(firstBefore, firstAfter, 'Reorder inside PosLineEditSheet must update cart order');

    // 4. Sticky Pay Bar switches to 2-tab Customer & Pay view (preserving untouched payment rows + Draft btn)
    await page.locator('[data-testid="pos-mobile-pay-cta"]').click();
    await page.waitForSelector('[data-testid="pos-mobile-checkout-tab"] [data-pos-checkout]');
    assert.ok(await page.locator('[data-testid="pos-mobile-checkout-tab"] [data-pos-payment-row]').count() >= 1);
    assert.ok(await page.locator('[data-testid="pos-mobile-checkout-tab"] [data-testid="pos-save-draft-btn"]').isVisible());
    assert.equal(await page.locator('[data-testid="pos-mobile-paybar"]').count(), 0, 'Pay Bar must hide on Checkout tab');

    // Switch back to Cart tab via Back to Cart or top tab bar
    await page.locator('[data-testid="pos-checkout-back-to-cart"]').click();
    await page.waitForSelector('[data-testid="pos-mobile-paybar"]');

    // 5. Zero horizontal overflow & zero page errors
    const overflowX = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    assert.ok(overflowX <= 1, `Phone horizontal overflow detected: ${overflowX}px`);
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});

test('Tiles & Ceramics 390px phone: zero false warning, inline Tile options without overlap, steppers + wheel, and 2-tab state preservation', async () => {
  const { page, context, errors } = await openPos({ width: 390, height: 844 }, { hasTouch: true, category: 'tiles' });
  try {
    // Add two tile products from Quick items (tl-p1 & tl-p2)
    await page.locator('.pos-quick-grid button').nth(0).click();
    await page.locator('.pos-quick-grid button').nth(1).click();
    await page.waitForFunction(() => document.querySelectorAll('[data-testid="pos-mobile-cart-row"]').length >= 2);

    // Must have ZERO false warnings on Cart tab
    assert.equal(await page.locator('[data-testid="pos-mobile-warning-btn"]').count(), 0, 'Valid tile cart must NOT show warning pill');

    // Open docked Line Editor for first tile row -> opens Unit / Tile tab with inline options (no FloatingPanel overlap!)
    await page.locator('[data-testid="pos-mobile-cart-row"] [data-pos-mobile-row-edit]').first().click();
    await page.waitForSelector('[data-testid="pos-line-edit-sheet"] [data-tile-inline="true"]');
    assert.equal(await page.locator('[data-testid="pos-edit-tab-unit"]').getAttribute('aria-selected'), 'true');
    assert.equal(await page.locator('[data-testid="pos-line-edit-sheet"] [data-tile-options-trigger]').count(), 0, 'Inline tile options must not render floating popover trigger');

    // Always-visible stepper buttons & mouse-wheel increment on Requested Sqft + Price
    const sqftInput = page.locator('[data-testid="pos-line-edit-sheet"] input[aria-label="Requested Sqft"]');
    const beforeSqft = Number(await sqftInput.inputValue());
    const incSqftBtn = page.locator('[data-testid="pos-line-edit-sheet"] button[aria-label="Increase Requested Sqft"]');
    assert.equal(await incSqftBtn.evaluate((el) => getComputedStyle(el.parentElement).opacity), '1', 'Stepper must be always visible');
    await incSqftBtn.click();
    const afterClickSqft = Number(await sqftInput.inputValue());
    assert.ok(afterClickSqft > beforeSqft, `Expected Sqft stepper click to increase ${beforeSqft} -> ${afterClickSqft}`);

    // Dispatch mouse wheel up on Price / Sqft input wrapper while hovered
    const priceInput = page.locator('[data-testid="pos-line-edit-sheet"] input[aria-label^="Price for"]');
    const beforePrice = Number(await priceInput.inputValue());
    const priceWrapper = priceInput.locator('xpath=ancestor::span[@data-numeric-input]');
    await priceWrapper.hover();
    await priceInput.dispatchEvent('wheel', { deltaY: -120, cancelable: true, bubbles: true });
    await page.waitForTimeout(80);
    const afterWheelPrice = Number(await priceInput.inputValue());
    assert.ok(afterWheelPrice > beforePrice, `Expected mouse wheel up to increase price ${beforePrice} -> ${afterWheelPrice}`);

    await page.locator('[data-testid="pos-edit-tab-price"]').click();
    await page.waitForTimeout(80);
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('[data-testid="pos-line-edit-sheet"]'));

    // Switch to Customer & Pay tab: verify zero false error alert + enter customer note/discount state
    await page.locator('[data-testid="pos-tab-checkout"]').click();
    await page.waitForSelector('[data-testid="pos-mobile-checkout-tab"] [data-pos-checkout]');
    assert.equal(await page.locator('[data-testid="pos-mobile-checkout-tab"] [role="alert"]').count(), 0, 'Valid tile checkout must NOT show red alert');

    const discountInput = page.locator('[data-testid="pos-mobile-checkout-tab"] input[aria-label="Discount"]');
    await discountInput.fill('50');

    // Go back to Cart tab and add a 3rd item -> discount state stays preserved!
    await page.locator('[data-testid="pos-tab-cart"]').click();
    await page.locator('.pos-quick-grid button').nth(2).click();
    await page.waitForFunction(() => document.querySelectorAll('[data-testid="pos-mobile-cart-row"]').length >= 3);
    await page.locator('[data-testid="pos-tab-checkout"]').click();
    assert.equal(await page.locator('[data-testid="pos-mobile-checkout-tab"] input[aria-label="Discount"]').inputValue(), '50', 'Discount must persist across tab switches');

    const overflowX = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    assert.ok(overflowX <= 1, `Tiles 390px horizontal overflow: ${overflowX}px`);
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});

test('Clickable warning jump, KISS Draft button, + New Product dialog, and fast keyboard Enter loop', async () => {
  // 1. Phone: clickable warning jump, KISS Draft, and + New Product dialog
  const phone = await openPos({ width: 390, height: 844 }, { hasTouch: true });
  try {
    await phone.page.locator('.pos-quick-grid button').nth(0).click();
    const qtyInput = phone.page.locator('[data-testid="pos-mobile-qty-input"]').first();
    await qtyInput.waitFor();
    await qtyInput.fill('0');
    await phone.page.waitForSelector('[data-testid="pos-mobile-warning-btn"]');

    // Click warning pill -> jumps straight to line editor and marks row error
    await phone.page.locator('[data-testid="pos-mobile-warning-btn"]').click();
    await phone.page.waitForSelector('[data-testid="pos-line-edit-sheet"]');
    assert.equal(await phone.page.locator('[data-testid="pos-mobile-cart-row"][data-error-line="true"]').count(), 1);
    await phone.page.keyboard.press('Escape');
    await phone.page.waitForFunction(() => !document.querySelector('[data-testid="pos-line-edit-sheet"]'));

    // Fix quantity and save via KISS Draft button inside Customer & Pay tab
    await qtyInput.fill('2');
    await phone.page.locator('[data-testid="pos-tab-checkout"]').click();
    await phone.page.locator('[data-testid="pos-mobile-checkout-tab"] [data-testid="pos-save-draft-btn"]').click();
    await phone.page.waitForFunction(() => document.querySelectorAll('[data-testid="pos-mobile-cart-row"]').length === 0);

    // + New Product dialog opens cleanly
    await phone.page.locator('[data-testid="pos-new-product-btn"]').click();
    await phone.page.waitForSelector('[role="dialog"], [data-slot="dialog-content"]');
    await phone.page.keyboard.press('Escape');
    assert.deepEqual(phone.errors, []);
  } finally {
    await phone.context.close();
  }

  // 2. Desktop 1440px: idle Enter -> bottom search -> ArrowDown + Enter -> Qty auto-focus -> Enter -> back to search
  const desktop = await openPos({ width: 1440, height: 900 }, { hasTouch: false });
  try {
    await desktop.page.evaluate(() => document.activeElement?.blur?.());
    await desktop.page.keyboard.press('Enter');
    await desktop.page.waitForFunction(() =>
      Boolean(document.activeElement?.closest('[data-testid="pos-add-row"]')),
    );
    await desktop.page.keyboard.press('ArrowDown');
    await desktop.page.waitForSelector('#pos-product-list [role="option"]');
    await desktop.page.keyboard.press('Enter');
    await desktop.page.waitForSelector('[data-testid="pos-cart-row"]');
    const focusedQty = await desktop.page.evaluate(() => {
      const el = document.activeElement;
      return Boolean(el && el.tagName === 'INPUT' && el.closest('[data-testid="pos-cart-row"]'));
    });
    assert.ok(focusedQty, 'Selecting product with Enter must auto-focus cart Qty input');

    for (let step = 0; step < 4; step++) {
      await desktop.page.keyboard.press('Enter');
      const inSearch = await desktop.page.evaluate(() =>
        Boolean(document.activeElement?.closest('[data-testid="pos-add-row"]')),
      );
      if (inSearch) break;
      const stillInRow = await desktop.page.evaluate(() =>
        Boolean(document.activeElement?.closest('[data-testid="pos-cart-row"]')),
      );
      assert.ok(stillInRow, 'Enter inside cart row must advance to next unit input or return to bottom inline search');
    }
    const backInSearch = await desktop.page.evaluate(() =>
      Boolean(document.activeElement?.closest('[data-testid="pos-add-row"]')),
    );
    assert.ok(backInSearch, 'Pressing Enter through Qty fields must return focus to bottom inline search');
    assert.deepEqual(desktop.errors, []);
  } finally {
    await desktop.context.close();
  }
});

test('Tablet (768px) stacks full-width Cart over Checkout with zero horizontal scroll, and Wide Desktop (1440px) renders 2-column split with KISS Draft beside Preview sale', async () => {
  for (const vp of [
    { width: 768, height: 1024, hasTouch: true, expectStacked: true },
    { width: 1024, height: 768, hasTouch: false, expectStacked: true },
    { width: 1440, height: 900, hasTouch: false, expectStacked: false },
  ]) {
    const { page, context, errors } = await openPos({ width: vp.width, height: vp.height }, { hasTouch: vp.hasTouch });
    try {
      // No empty-cart error alert & zero horizontal scroll cue banner
      assert.equal(await page.locator('[data-pos-checkout] [role="alert"]').count(), 0);
      assert.equal(await page.locator('[data-pos-cart-scroll-cue]').count(), 0);
      assert.ok(await page.locator('[data-pos-checkout] [data-testid="pos-save-draft-btn"]').isVisible());

      // Add 2 items
      await page.locator('.pos-quick-grid button').nth(0).click();
      await page.locator('.pos-quick-grid button').nth(1).click();
      await page.waitForFunction(() => document.querySelectorAll('[data-testid="pos-cart-row"]').length >= 2);

      const layout = await page.evaluate(() => {
        const cart = document.querySelector('[data-cart-kind="sale"]');
        const checkout = document.querySelector('[data-pos-checkout]');
        const cr = cart.getBoundingClientRect();
        const ch = checkout.getBoundingClientRect();
        return {
          cartY: Math.round(cr.y),
          cartBottom: Math.round(cr.bottom),
          checkoutY: Math.round(ch.y),
          checkoutX: Math.round(ch.x),
          cartRight: Math.round(cr.right),
          cartScrollW: cart.scrollWidth,
          cartClientW: cart.clientWidth,
          overflowX: document.documentElement.scrollWidth - window.innerWidth,
        };
      });

      if (vp.expectStacked) {
        assert.ok(
          layout.checkoutY >= layout.cartBottom - 2,
          `${vp.width}px tablet must stack Cart above Checkout: ${JSON.stringify(layout)}`,
        );
      } else {
        assert.ok(
          Math.abs(layout.cartY - layout.checkoutY) < 24 && layout.checkoutX >= layout.cartRight - 2,
          `${vp.width}px wide desktop must render side-by-side 2-column split: ${JSON.stringify(layout)}`,
        );
      }
      assert.ok(
        layout.cartScrollW <= layout.cartClientW + 2,
        `${vp.width}px CartTable must fit without horizontal scrollbar: ${JSON.stringify(layout)}`,
      );
      assert.ok(layout.overflowX <= 1, `${vp.width}px page overflow: ${layout.overflowX}px`);
      assert.deepEqual(errors, []);
    } finally {
      await context.close();
    }
  }
});

test('Keyboard Enter/Escape focus restore, Dark mode parity across 320/390/768/1440, tactile motion vs reduced-motion, and smooth details accordion', async () => {
  // 1. Handheld keyboard open/close focus restore + zero focus steal on edit + reduced-motion disable check
  const phone = await openPos({ width: 390, height: 844 }, { hasTouch: true, reducedMotion: 'no-preference' });
  try {
    await phone.page.locator('.pos-quick-grid button').nth(0).click();
    const rowEdit = phone.page.locator('[data-testid="pos-mobile-cart-row"] [data-pos-mobile-row-edit]').first();
    await rowEdit.waitFor();
    await rowEdit.focus();
    await phone.page.keyboard.press('Enter');
    await phone.page.waitForSelector('[data-testid="pos-line-edit-sheet"]');
    await phone.page.waitForTimeout(150);
    const focusInside = await phone.page.evaluate(() => {
      const sheet = document.querySelector('[data-testid="pos-line-edit-sheet"]');
      return Boolean(sheet && sheet.contains(document.activeElement));
    });
    assert.ok(focusInside, 'Focus must move inside PosLineEditSheet on open');

    // Step quantity inside the sheet and ensure focus is NOT stolen back to Close button
    const incBtn = phone.page.locator('[data-testid="pos-line-edit-sheet"] button[aria-label*="Increase quantity"]');
    if (await incBtn.count()) {
      await incBtn.first().click();
      await phone.page.waitForTimeout(120);
      const stayedOnInc = await phone.page.evaluate(() =>
        (document.activeElement?.getAttribute('aria-label') || '').includes('Increase quantity'),
      );
      assert.ok(stayedOnInc, 'Stepping quantity inside PosLineEditSheet must not steal focus back to Close');
    }

    await phone.page.keyboard.press('Escape');
    await phone.page.waitForFunction(() => !document.querySelector('[data-testid="pos-line-edit-sheet"]'));
    const restored = await phone.page.evaluate(() =>
      document.activeElement?.hasAttribute('data-pos-mobile-row-edit'),
    );
    assert.ok(restored, 'Closing PosLineEditSheet with Escape must restore focus to the row edit button');

    // Tactile quick card transform transition enabled when reducedMotion is no-preference
    const transitionActive = await phone.page.evaluate(() => {
      const btn = document.querySelector('.hisabiq-pos-quick-card');
      if (!btn) return '';
      return getComputedStyle(btn).transitionProperty;
    });
    assert.match(transitionActive, /transform/);
    assert.deepEqual(phone.errors, []);
  } finally {
    await phone.context.close();
  }

  // 2. Reduced motion disables tactile transform transition
  const reduced = await openPos({ width: 390, height: 844 }, { hasTouch: true, reducedMotion: 'reduce' });
  try {
    const duration = await reduced.page.evaluate(() => {
      const btn = document.querySelector('.hisabiq-pos-quick-card');
      if (!btn) return '';
      return getComputedStyle(btn).transitionDuration;
    });
    assert.equal(duration, '0s', 'Reduced motion must disable quick card transition duration');
    assert.deepEqual(reduced.errors, []);
  } finally {
    await reduced.context.close();
  }

  // 3. Dark mode parity across 320, 390, 768, and 1440 + Invoice customer details accordion
  for (const vp of [
    { width: 320, height: 568, hasTouch: true },
    { width: 390, height: 844, hasTouch: true },
    { width: 768, height: 1024, hasTouch: true },
    { width: 1440, height: 900, hasTouch: false },
  ]) {
    const { page, context, errors } = await openPos({ width: vp.width, height: vp.height }, { hasTouch: vp.hasTouch, dark: true });
    try {
      await page.locator('.pos-quick-grid button').nth(0).click();
      await page.locator('.pos-quick-grid button').nth(1).click();
      const overflowX = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      assert.ok(overflowX <= 1, `Dark mode ${vp.width}px horizontal overflow: ${overflowX}px`);
      if (vp.width >= 768) {
        assert.equal(await page.locator('[data-pos-cart-scroll-cue]').count(), 0);
        const toggle = page.locator('[data-pos-checkout] button').filter({ hasText: /Invoice customer details/i }).first();
        if (await toggle.count()) {
          await toggle.click();
          await page.waitForSelector('[data-pos-checkout] input');
        }
      }
      assert.deepEqual(errors, []);
    } finally {
      await context.close();
    }
  }
});

test('2-line info-rich mobile cart (stock, zero Bangla name), HisabIQ underline tabs, compact 2-row Sale Complete modal with scaled A4 invoice, and unified Desktop/Tablet drag', async () => {
  // 1. Tiles 390px phone: 2-line compact row with stock + no Bangla name + HisabIQ underline tabs + Sale Complete modal
  const phone = await openPos({ width: 390, height: 844 }, { hasTouch: true, category: 'tiles' });
  try {
    await phone.page.locator('.pos-quick-grid button').nth(0).click();
    await phone.page.locator('.pos-quick-grid button').nth(1).click();
    await phone.page.waitForFunction(() => document.querySelectorAll('[data-testid="pos-mobile-cart-row"]').length >= 2);

    const rowAudit = await phone.page.evaluate(() => {
      const row = document.querySelector('[data-testid="pos-mobile-cart-row"]');
      const stock = row?.querySelector('[data-pos-mobile-stock]');
      const title = row?.querySelector('[data-pos-mobile-row-edit]');
      const meta = row?.querySelector('[data-pos-mobile-row-meta]');
      const mainTabIndicator = document.querySelector('[data-testid="pos-mobile-tabs"] [data-motion-tab-indicator]');
      return {
        stockText: stock?.textContent?.trim() || '',
        hasBanglaInRow: /[\u0980-\u09F2\u09F4-\u09FF]/.test((title?.textContent || '') + (meta?.textContent || '')),
        rowHeight: row ? Math.round(row.getBoundingClientRect().height) : 999,
        mainTabIndicatorH: mainTabIndicator ? Math.round(mainTabIndicator.getBoundingClientRect().height) : 0,
      };
    });
    assert.ok(rowAudit.stockText.length > 0, `Mobile cart row must display stock badge: ${JSON.stringify(rowAudit)}`);
    assert.equal(rowAudit.hasBanglaInRow, false, `Mobile cart row must omit Bangla name: ${JSON.stringify(rowAudit)}`);
    assert.ok(rowAudit.rowHeight <= 86, `Expected compact 2-line row height <=86px, got ${rowAudit.rowHeight}px`);
    assert.equal(rowAudit.mainTabIndicatorH, 2, `Expected 2px HisabIQ tab underline indicator, got ${rowAudit.mainTabIndicatorH}px`);

    // Check HisabIQ 2px underline indicator inside PosLineEditSheet
    await phone.page.locator('[data-testid="pos-mobile-cart-row"] [data-pos-mobile-row-edit]').first().click();
    await phone.page.waitForSelector('[data-testid="pos-line-edit-sheet"] [data-motion-tab-indicator]');
    const editIndicatorH = await phone.page.evaluate(() => {
      const ind = document.querySelector('[data-testid="pos-line-edit-sheet"] [data-motion-tab-indicator]');
      return ind ? Math.round(ind.getBoundingClientRect().height) : 0;
    });
    assert.equal(editIndicatorH, 2, `Expected 2px underline indicator inside PosLineEditSheet, got ${editIndicatorH}px`);
    await phone.page.keyboard.press('Escape');
    await phone.page.waitForFunction(() => !document.querySelector('[data-testid="pos-line-edit-sheet"]'));

    // Complete preview sale -> verify 2-row compact buttons, scaled A4 preview, populated Date, nowrap numeric cols & single-line signatures
    await phone.page.locator('[data-testid="pos-tab-checkout"]').click();
    await phone.page.waitForSelector('[data-testid="pos-mobile-checkout-tab"] [data-erp-workflow-action="complete"]');
    const exactBtn = phone.page.locator('[data-testid="pos-mobile-checkout-tab"] button').filter({ hasText: /Exact|Full|সমান|পুরো/i }).first();
    if (await exactBtn.count()) await exactBtn.click();
    await phone.page.locator('[data-testid="pos-mobile-checkout-tab"] [data-erp-workflow-action="complete"]').click();
    const reviewConfirm = phone.page.locator('[role="dialog"] button').filter({ hasText: /Confirm sale/i });
    if (await reviewConfirm.count()) {
      await reviewConfirm.first().click();
    }
    await phone.page.waitForSelector('[data-testid="pos-completed-actions"]');
    await phone.page.waitForTimeout(180);

    const modalAudit = await phone.page.evaluate(() => {
      const printRow = document.querySelector('[data-testid="pos-completed-print-row"]');
      const printBtns = [...(printRow?.querySelectorAll('button') || [])].map((b) => {
        const r = b.getBoundingClientRect();
        return { text: b.textContent?.trim(), y: Math.round(r.y), h: Math.round(r.height) };
      });
      const wfRow = document.querySelector('[data-testid="pos-completed-workflow-row"]');
      const wfBtns = [...(wfRow?.querySelectorAll('button') || [])].map((b) => {
        const r = b.getBoundingClientRect();
        return { text: b.textContent?.trim(), y: Math.round(r.y), h: Math.round(r.height) };
      });
      const scrollRegion = document.querySelector('[aria-label="Sale receipt preview"]');
      const article = document.querySelector('.invoice-document');
      const dateText = article?.textContent?.match(/Date[^:]*:\s*([^\n]+?)(?:\s{2,}|Item|$)/)?.[1]?.trim() || '';
      const numericWrapped = [...(article?.querySelectorAll('td[data-invoice-col="rate"], td[data-invoice-col="amount"]') || [])].filter((td) => {
        const cs = getComputedStyle(td);
        return cs.whiteSpace !== 'nowrap';
      }).length;
      const sigSpans = [...(article?.querySelectorAll('span') || [])].filter((s) => /Authorized signature|Customer signature/i.test(s.textContent || ''));
      const sigAllNowrap = sigSpans.every((s) => getComputedStyle(s).whiteSpace === 'nowrap');
      return {
        printBtns,
        wfBtns,
        previewOverflowX: scrollRegion ? scrollRegion.scrollWidth - scrollRegion.clientWidth : 999,
        dateText,
        hasPaperA4: article?.getAttribute('data-invoice-paper') === 'a4',
        numericWrapped,
        sigCount: sigSpans.length,
        sigAllNowrap,
        pageOverflowX: document.documentElement.scrollWidth - window.innerWidth,
      };
    });
    assert.ok(modalAudit.printBtns.length === 3, `Expected 3 print buttons on Row 1: ${JSON.stringify(modalAudit.printBtns)}`);
    assert.ok(
      modalAudit.printBtns.every((b) => Math.abs(b.y - modalAudit.printBtns[0].y) <= 4),
      `Print buttons must share Row 1: ${JSON.stringify(modalAudit.printBtns)}`,
    );
    assert.ok(modalAudit.wfBtns.length >= 2, `Expected >=2 workflow buttons on Row 2: ${JSON.stringify(modalAudit.wfBtns)}`);
    assert.ok(
      Math.abs(modalAudit.wfBtns[0].y - modalAudit.wfBtns[1].y) <= 4,
      `New sale & Return must share Row 2: ${JSON.stringify(modalAudit.wfBtns)}`,
    );
    assert.ok(modalAudit.previewOverflowX <= 2, `Scaled A4 preview must not overflow horizontally: ${modalAudit.previewOverflowX}px`);
    assert.ok(modalAudit.pageOverflowX <= 1, `Phone modal overflow: ${modalAudit.pageOverflowX}px`);
    assert.ok(modalAudit.hasPaperA4, 'Default invoice preview should be A4');
    assert.ok(modalAudit.dateText.length > 0, 'A4 invoice Date must be populated (not blank)');
    assert.equal(modalAudit.numericWrapped, 0, 'A4 Rate and Amount cells must use white-space: nowrap');
    assert.ok(modalAudit.sigCount >= 2 && modalAudit.sigAllNowrap, `Signatures must be nowrap: ${JSON.stringify(modalAudit)}`);
    assert.deepEqual(phone.errors, []);
  } finally {
    await phone.context.close();
  }

  // 2. Desktop 1440px: unified useSmoothCartDrag grip drag activates data-dragging="true" and reorders rows
  const desktop = await openPos({ width: 1440, height: 900 }, { hasTouch: false, category: 'tiles' });
  try {
    await desktop.page.locator('.pos-quick-grid button').nth(0).click();
    await desktop.page.locator('.pos-quick-grid button').nth(1).click();
    await desktop.page.waitForFunction(() => document.querySelectorAll('[data-testid="pos-cart-row"]').length >= 2);
    const firstKeyBefore = await desktop.page.locator('[data-testid="pos-cart-row"]').first().getAttribute('data-line-key');
    const secondRect = await desktop.page.locator('[data-testid="pos-cart-row"]').nth(1).boundingBox();
    const gripRect = await desktop.page.locator('[data-testid="pos-cart-row"] [data-testid="pos-drag-handle"]').first().boundingBox();
    assert.ok(secondRect && gripRect);

    await desktop.page.mouse.move(gripRect.x + gripRect.width / 2, gripRect.y + gripRect.height / 2);
    await desktop.page.mouse.down();
    await desktop.page.mouse.move(gripRect.x + gripRect.width / 2, secondRect.y + secondRect.height * 0.75, { steps: 6 });
    await desktop.page.waitForTimeout(80);
    const draggingAttr = await desktop.page.locator(`[data-testid="pos-cart-row"][data-line-key="${firstKeyBefore}"]`).getAttribute('data-dragging');
    assert.equal(draggingAttr, 'true', 'Desktop drag handle must activate unified data-dragging="true" card');
    await desktop.page.mouse.up();
    await desktop.page.waitForTimeout(80);
    const firstKeyAfter = await desktop.page.locator('[data-testid="pos-cart-row"]').first().getAttribute('data-line-key');
    assert.notEqual(firstKeyBefore, firstKeyAfter, 'Desktop unified drag must reorder cart rows');
    assert.deepEqual(desktop.errors, []);
  } finally {
    await desktop.context.close();
  }
});

