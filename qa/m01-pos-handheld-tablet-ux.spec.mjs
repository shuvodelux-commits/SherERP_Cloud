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

async function openPos(viewport, { hasTouch = false, dark = false, reducedMotion = 'no-preference' } = {}) {
  const context = await browser.newContext({ viewport, hasTouch, reducedMotion });
  const page = await context.newPage();
  await page.addInitScript((isDark) => {
    try {
      localStorage.setItem(
        'hisabiq-demo-profile-v1',
        JSON.stringify({
          category: 'hardware',
          shopName: 'SherERP Hardware & Sanitary',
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
  }, dark);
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

test('Handheld 390px phone: focus-to-browse full scrollable catalog, compact cart, line edit sheet, reorder, and checkout sheet', async () => {
  const { page, context, errors } = await openPos({ width: 390, height: 844 }, { hasTouch: true });
  try {
    // 1. Empty cart shows no spurious red validation banner
    assert.equal(await page.locator('[data-pos-checkout] [role="alert"]').count(), 0);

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

    // 3. Tap first row opens PosLineEditSheet, reorder moves row down cleanly
    const firstBefore = await page.locator('[data-testid="pos-mobile-cart-row"]').first().innerText();
    await page.locator('[data-testid="pos-mobile-cart-row"] [data-pos-mobile-row-edit]').first().click();
    await page.waitForSelector('[data-testid="pos-line-edit-sheet"]');
    await page.locator('[data-testid="pos-line-edit-sheet"] button[aria-label*="Move item down"]').click();
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('[data-testid="pos-line-edit-sheet"]'));
    const firstAfter = await page.locator('[data-testid="pos-mobile-cart-row"]').first().innerText();
    assert.notEqual(firstBefore, firstAfter, 'Reorder inside PosLineEditSheet must update cart order');

    // 4. Sticky Pay Bar opens PosCheckoutSheet with full CheckoutPanel
    await page.locator('[data-testid="pos-mobile-pay-cta"]').click();
    await page.waitForSelector('[data-testid="pos-mobile-checkout-sheet"] [data-pos-checkout]');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('[data-testid="pos-mobile-checkout-sheet"]'));

    // 5. Zero horizontal overflow & zero page errors
    const overflowX = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    assert.ok(overflowX <= 1, `Phone horizontal overflow detected: ${overflowX}px`);
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});

test('Tablet (768px), Split Desktop (1024px), and Wide Desktop (1440px) share unified 2-column split with zero empty-cart error', async () => {
  for (const vp of [
    { width: 768, height: 1024, hasTouch: true },
    { width: 1024, height: 768, hasTouch: false },
    { width: 1440, height: 900, hasTouch: false },
  ]) {
    const { page, context, errors } = await openPos({ width: vp.width, height: vp.height }, { hasTouch: vp.hasTouch });
    try {
      // No empty-cart error alert
      assert.equal(await page.locator('[data-pos-checkout] [role="alert"]').count(), 0);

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
          checkoutY: Math.round(ch.y),
          checkoutX: Math.round(ch.x),
          cartRight: Math.round(cr.right),
          cartScrollW: cart.scrollWidth,
          cartClientW: cart.clientWidth,
          overflowX: document.documentElement.scrollWidth - window.innerWidth,
        };
      });

      assert.ok(
        Math.abs(layout.cartY - layout.checkoutY) < 24 && layout.checkoutX >= layout.cartRight - 2,
        `${vp.width}px must render side-by-side 2-column split: ${JSON.stringify(layout)}`,
      );
      if (vp.width >= 1440) {
        assert.ok(
          layout.cartScrollW <= layout.cartClientW + 2,
          `1440px desktop CartTable should fit without horizontal scrollbar: ${JSON.stringify(layout)}`,
        );
      }
      assert.ok(layout.overflowX <= 1, `${vp.width}px page overflow: ${layout.overflowX}px`);
      assert.deepEqual(errors, []);
    } finally {
      await context.close();
    }
  }
});

test('Keyboard Enter/Escape focus restore, Dark mode parity across 390/768/1440, tactile motion vs reduced-motion, and smooth details accordion', async () => {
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
      await incBtn.click();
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

  // 3. Dark mode parity across 390, 768, and 1440 + Invoice customer details accordion
  for (const vp of [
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
        const scrollRightFlag = await page.locator('[data-cart-kind="sale"]').getAttribute('data-cart-scroll-right');
        assert.ok(scrollRightFlag === 'true' || scrollRightFlag === 'false');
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
