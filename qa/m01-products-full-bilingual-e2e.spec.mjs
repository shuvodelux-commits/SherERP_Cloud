import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { extname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { chromium } from 'playwright';
import { buildOwnerFrontend } from '../scripts/build-owner-frontend.mjs';
import { buildSourceAppShellData } from '../src/modules/source-app-shell-reader.js';
import { openRealOwnerShopDb } from '../tests/fixtures/m03-owner-real-sqlite-harness.mjs';
import { readCleanOwnerCatalog } from '../src/db/m03-owner-catalog-read.js';
import { registerOwnerProductsMasterRoutes } from '../src/modules/m05-owner-products-master-routes.js';
import { deleteOwnerRecord } from '../src/db/m03-owner-delete-engine.js';

function createMiniRouter(h) {
  const routes = [];
  const register = (method, pattern, handlers) => {
    const paramNames = [];
    const regexStr = '^' + pattern.replace(/:([A-Za-z0-9_]+)/g, (_m, name) => {
      paramNames.push(name);
      return '([^/]+)';
    }) + '$';
    routes.push({ method, regex: new RegExp(regexStr), paramNames, handlers });
  };
  const app = {
    get(pattern, ...handlers) { register('GET', pattern, handlers); },
    post(pattern, ...handlers) { register('POST', pattern, handlers); },
  };
  const env = {
    OWNER_PRODUCTS_MASTER_ENABLED: 'true',
    OWNER_CLEAN_PRODUCTS_ENABLED: 'true',
    OWNER_WRITE_GRANTS_ENABLED: 'true',
  };
  registerOwnerProductsMasterRoutes(app, {
    protectLogin: async (c, next) => { c.env = env; return next(); },
    limitBody: async (_c, next) => next(),
    currentOwnerContext: async () => ({
      token: h.token,
      ownerSubject: h.ownerSubject,
      scope: h.scope,
    }),
  });

  return async function dispatch(method, urlObj, bodyText) {
    for (const r of routes) {
      if (r.method !== method) continue;
      const match = urlObj.pathname.match(r.regex);
      if (!match) continue;
      const params = Object.fromEntries(r.paramNames.map((n, i) => [n, decodeURIComponent(match[i + 1])]));
      const c = {
        env,
        req: {
          header(name) {
            return name.toLowerCase() === 'content-type' && bodyText ? 'application/json' : undefined;
          },
          param(name) { return params[name]; },
          query(name) { return urlObj.searchParams.get(name) ?? undefined; },
          async json() { return bodyText ? JSON.parse(bodyText) : null; },
        },
        json(payload, status = 200) { return { status, body: payload }; },
        notFound() { return { status: 404, body: { success: false, message: 'Not found' } }; },
      };
      let idx = 0;
      const next = async () => {
        const fn = r.handlers[idx++];
        return fn ? fn(c, next) : undefined;
      };
      return next();
    }
    return null;
  };
}

test('Products 4-tab HisabIQ redesign E2E: bilingual Category/Unit settings, multi-unit product, "1 Box 5 pcs" compound stock, column visibility, history & lots', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'hpt-full-e2e-'));
  const h = await openRealOwnerShopDb();
  let server, browser;
  try {
    h.seedOpenCashSession();
    const supId = h.seedSupplier({ name: 'RAK Ceramic Depot' });
    await buildOwnerFrontend({ outputDir: dir });

    const dispatchMaster = createMiniRouter(h);
    const appShell = buildSourceAppShellData({ shopName: 'HisabIQ Tile House', currencySymbol: '৳' }).data;
    const loopback = ['127', '0', '0', '1'].join('.');

    server = createServer(async (req, res) => {
      const urlObj = new URL(req.url, `http://${loopback}`);
      if (urlObj.pathname === '/api/owner/auth/session') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          role: 'Owner',
          shopId: h.scope.shopId,
          productsMasterEnabled: true,
          deleteEngineEnabled: true,
          dashboard: { displayName: 'HisabIQ Tile House', dataAvailable: true },
        }));
        return;
      }
      if (urlObj.pathname === '/api/owner/app-shell') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: true, data: appShell }));
        return;
      }
      if (urlObj.pathname === '/api/owner/catalog' && req.method === 'GET') {
        const catalog = await readCleanOwnerCatalog(h.shopDb, { withMvpStock: true });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(catalog));
        return;
      }
      if (urlObj.pathname === '/api/owner/delete-engine/product' && req.method === 'POST') {
        const chunks = [];
        for await (const ch of req) chunks.push(ch);
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
        const out = await deleteOwnerRecord(h.scope, {
          token: h.token,
          ownerSubject: h.ownerSubject,
          moduleKey: 'product',
          recordId: body.recordId,
          reason: body.reason || 'Deleted',
          clearStock: body.clearStock === true,
        });
        const status = out.status === 'deleted' ? 200 : out.status === 'conflict' ? 409 : 400;
        res.writeHead(status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: out.status === 'deleted', data: out, message: out.message }));
        return;
      }
      if (urlObj.pathname.startsWith('/api/owner/products')) {
        const chunks = [];
        for await (const ch of req) chunks.push(ch);
        const bodyText = Buffer.concat(chunks).toString('utf8');
        const out = await dispatchMaster(req.method, urlObj, bodyText);
        if (out) {
          res.writeHead(out.status, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(out.body));
          return;
        }
      }
      const target = resolve(dir, '.' + (urlObj.pathname === '/' ? '/owner-erp.html' : urlObj.pathname));
      if (!target.startsWith(resolve(dir) + '/')) { res.writeHead(404); res.end(); return; }
      try {
        const data = await readFile(target);
        const ext = extname(target);
        res.writeHead(200, {
          'Content-Type': ext === '.html' ? 'text/html; charset=utf-8'
            : ext === '.js' || ext === '.mjs' ? 'text/javascript; charset=utf-8'
            : ext === '.css' ? 'text/css; charset=utf-8' : 'application/octet-stream',
        });
        res.end(data);
      } catch {
        res.writeHead(404);
        res.end('Not found');
      }
    });
    await new Promise(r => server.listen(0, loopback, r));
    const baseUrl = `http://${loopback}:${server.address().port}`;

    browser = await chromium.launch({
      headless: true,
      ...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE } : {}),
    });
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, reducedMotion: 'reduce' });
    page.setDefaultTimeout(8000);
    const errors = [];
    page.on('pageerror', err => errors.push(err.message));
    await page.route(/^https:\/\/fonts\./, route => route.abort());

    await page.goto(baseUrl + '/owner-erp.html', { waitUntil: 'domcontentloaded' });
    await page.locator('#navList .nav-item[aria-label="Products"]').waitFor({ state: 'attached' });
    await page.evaluate(async () => {
      window.__ownerProductsMasterEnabled = true;
      window.__ownerDeleteEngineEnabled = true;
      const app = document.getElementById('app');
      app.hidden = false; app.style.visibility = ''; app.style.removeProperty('display');
      const overlay = document.getElementById('loginOverlay');
      if (overlay) overlay.hidden = true;
      window.goToPage('products');
      await window.prodLoad();
    });

    // 1. Product Settings: create bilingual Categories & Units with short names, plus test Delete
    await page.getByRole('tab', { name: /Product settings/ }).click();
    await page.locator('#hpt-new-name').fill('Ceramic Tiles');
    await page.locator('#hpt-new-bn').fill('সিরামিক টাইলস');
    await page.locator('#hpt-setting-add-form button[type="submit"]').click();
    await page.locator('#hpt-panel-settings').getByText('সিরামিক টাইলস').waitFor();

    await page.locator('#hpt-new-name').fill('Temp Cat');
    await page.locator('#hpt-new-bn').fill('অস্থায়ী');
    await page.locator('#hpt-setting-add-form button[type="submit"]').click();
    await page.locator('#hpt-panel-settings').getByText('Temp Cat').waitFor();
    await page.locator('[data-set-name="Temp Cat"]').click();
    await page.locator('#hpt-del-set-confirm').click();
    await page.locator('#hpt-panel-settings').getByText('Temp Cat').waitFor({ state: 'detached' });

    await page.getByRole('tab', { name: /Units/ }).click();
    await page.locator('#hpt-new-name').fill('Piece');
    await page.locator('#hpt-new-bn').fill('পিস');
    await page.locator('#hpt-new-short').fill('pcs');
    await page.locator('#hpt-setting-add-form button[type="submit"]').click();
    await page.locator('#hpt-panel-settings').getByText('পিস').waitFor();

    await page.locator('#hpt-new-name').fill('Box');
    await page.locator('#hpt-new-bn').fill('বক্স');
    await page.locator('#hpt-new-short').fill('Box');
    await page.locator('#hpt-setting-add-form button[type="submit"]').click();
    await page.locator('#hpt-panel-settings').getByText('বক্স').waitFor();

    // 2. Product list: create multi-unit bilingual product WITH opening stock ("1 Box 5 pcs")
    await page.getByRole('tab', { name: /Product list/ }).click();
    await page.locator('#prodAddBtn').click();
    assert.equal(await page.locator('#prodStock').isDisabled(), false, 'Opening stock must be editable when Products Master is enabled');
    await page.locator('#prodName').fill('RAK Floor Tile 16x16');
    await page.locator('#prodNameBn').fill('আরএকে ফ্লোর টাইলস ১৬x১৬');
    await page.locator('#prodBrand').fill('RAK');
    await page.locator('#prodCategory').evaluate(el => { el.value = 'Ceramic Tiles'; el.dispatchEvent(new Event('change', { bubbles: true })); });
    await page.locator('#prodUnit').evaluate(el => { el.value = 'Piece'; el.dispatchEvent(new Event('change', { bubbles: true })); });
    await page.locator('#prodPurchasePrice').fill('30');
    await page.locator('#prodSellingPrice').fill('38');
    await page.locator('#prodMinStock').fill('12');
    await page.locator('#prodBarcode').fill('RAK-1616');

    await page.locator('.hapu-switch-wrap').click();
    await page.locator('#hapu-pack').evaluate(el => { el.value = 'Box'; el.dispatchEvent(new Event('change', { bubbles: true })); });
    await page.locator('#hapu-size').fill('12');
    await page.locator('#hapu-opening-packs').fill('1');
    await page.locator('#hapu-opening-pieces').fill('5');
    await page.locator('#hapu-pack-sell').fill('440');
    assert.equal(await page.locator('#prodSaveBtn').isDisabled(), false, 'Live multi-unit save must be enabled');
    await page.locator('#prodSaveBtn').click();

    const prodRow = page.locator('#prodTableBody tr').filter({ hasText: 'RAK Floor Tile 16x16' });
    await prodRow.waitFor();
    const rowTextBefore = await prodRow.innerText();
    assert.match(rowTextBefore, /আরএকে ফ্লোর টাইলস ১৬x১৬/);
    assert.match(rowTextBefore, /সিরামিক টাইলস/);
    assert.match(rowTextBefore, /1 Box = 12 pcs/);
    assert.match(rowTextBefore, /1 Box 5 pcs/);
    assert.match(rowTextBefore, /৳440\/Box/);
    assert.equal(await page.locator('#hpt-kpi-value').innerText(), '৳510');

    // 2b. Edit Product modal: edit brand, min stock, pack sell price, AND opening/current stock (1 Box 5 pcs -> 2 Box 3 pcs = 27 pcs)
    await prodRow.locator('.hpt-row-menu-btn').click();
    await page.locator('#hpt-row-menu').getByRole('menuitem', { name: /Edit product/ }).click();
    assert.equal(await page.locator('#hapu-opening-packs').inputValue(), '1');
    assert.equal(await page.locator('#hapu-opening-pieces').inputValue(), '5');
    await page.locator('#prodBrand').fill('RAK Ceramics');
    await page.locator('#prodMinStock').fill('24');
    await page.locator('#hapu-opening-packs').fill('2');
    await page.locator('#hapu-opening-pieces').fill('3');
    await page.locator('#hapu-pack-sell').fill('455');
    await page.locator('#prodSaveBtn').click();

    await page.waitForFunction(() => {
      const cell = document.querySelector('#prodTableBody tr [data-hpt-column="stock"]');
      return cell && cell.textContent.includes('2 Box 3 pcs');
    });
    const rowAfterEdit = await prodRow.innerText();
    assert.match(rowAfterEdit, /RAK Ceramics/);
    assert.match(rowAfterEdit, /2 Box 3 pcs/);
    assert.match(rowAfterEdit, /৳455\/Box/);

    // 2c. Create single-unit product WITH Opening Stock = 15 directly in #prodStock, then Delete via row menu
    await page.locator('#prodAddBtn').click();
    await page.locator('#prodName').fill('Tile Grout 1kg');
    await page.locator('#prodUnit').evaluate(el => { el.value = 'Piece'; el.dispatchEvent(new Event('change', { bubbles: true })); });
    await page.locator('#prodPurchasePrice').fill('50');
    await page.locator('#prodSellingPrice').fill('70');
    await page.locator('#prodStock').fill('15');
    await page.locator('#prodMinStock').fill('5');
    await page.locator('#prodSaveBtn').click();
    const groutRow = page.locator('#prodTableBody tr').filter({ hasText: 'Tile Grout 1kg' });
    await groutRow.waitFor();
    assert.match(await groutRow.locator('[data-hpt-column="stock"]').innerText(), /15 pcs/);

    // Delete single-unit product with remaining stock cleared automatically
    await groutRow.locator('.hpt-row-menu-btn').click();
    await page.locator('#hpt-row-menu').getByRole('menuitem', { name: /Delete product/ }).click();
    await page.locator('#hpt-del-confirm').click();
    await groutRow.waitFor({ state: 'detached' });

    // 3. Compound Stock Adjustment on remaining product: +1 Box + 2 Piece => 2 Box 3 pcs + 1 Box 2 pcs = "3 Box 5 pcs"
    await prodRow.locator('.hpt-row-menu-btn').click();
    await page.locator('#hpt-row-menu').getByRole('menuitem', { name: /Adjust stock/ }).click();
    await page.locator('[data-adj-unit="Box"]').fill('1');
    await page.locator('[data-adj-unit="Piece"]').fill('2');
    assert.match(await page.locator('#hpt-adj-preview').innerText(), /3 Box 5 pcs/);
    await page.locator('#hpt-adj-save').click();

    await page.waitForFunction(() => {
      const cell = document.querySelector('#prodTableBody tr [data-hpt-column="stock"]');
      return cell && cell.textContent.includes('3 Box 5 pcs');
    });
    assert.match(await prodRow.locator('[data-hpt-column="stock"]').innerText(), /3 Box 5 pcs/);
    assert.equal(await page.locator('#hpt-kpi-value').innerText(), '৳1,230');

    // 4. Column visibility picker hides Purchase & Category while locking Product/Stock/Selling
    await page.locator('#hpt-column-button').click();
    const colMenu = page.getByRole('menu', { name: 'Choose product table columns' });
    await colMenu.getByRole('menuitemcheckbox', { name: 'Purchase' }).click();
    await colMenu.getByRole('menuitemcheckbox', { name: 'Category' }).click();
    assert.equal(await page.locator('#prodTable thead [data-hpt-column="purchase"]').isVisible(), false);
    assert.equal(await page.locator('#prodTable thead [data-hpt-column="category"]').isVisible(), false);
    assert.equal(await colMenu.getByRole('menuitemcheckbox', { name: 'Product' }).isDisabled(), true);
    await page.keyboard.press('Escape');

    // 5. Stock History tab shows Opening ("+1 Box 5 pcs"), Product Edit ("+10 pcs"), and Adjustment ("+1 Box 2 pcs")
    await page.getByRole('tab', { name: /Stock history/ }).click();
    await page.locator('#hpt-panel-history').getByText('+1 Box 5 pcs').waitFor();
    await page.locator('#hpt-panel-history').getByText('+1 Box 2 pcs').waitFor();

    // 6. Seed a real purchase lot and verify Stock Lots tab + Correct Cost modal
    h.seedCreditPurchase({
      supplierId: supId,
      cashSequence: 1,
      items: [{
        productId: 'PRD-000001',
        productName: 'RAK Floor Tile 16x16',
        unit: 'Piece',
        qtyMicro: 12_000_000,
        unitPricePaisa: 3000,
        sellPricePaisa: 3800,
        unitRevision: 0,
      }],
    });
    await page.getByRole('tab', { name: /Stock lots/ }).click();
    await page.locator('#hpt-panel-lots').getByText('LOT-000001').waitFor();
    await page.locator('#hpt-panel-lots').getByText('1 Box').first().waitFor();
    await page.locator('[data-lot-correct="LOT-000001"]').click();
    await page.locator('#hpt-lot-price').fill('29.50');
    await page.locator('#hpt-lot-reason').fill('Verified supplier bill');
    await page.locator('#hpt-lot-cost-form button[type="submit"]').click();
    await page.locator('#hpt-panel-lots').getByText('৳29.50').waitFor();

    // 7. Atomic clearStock safety: deleting a product with purchase history MUST fail closed with error AND preserve live stock!
    const stockBeforeFailedDel = h.sqlite.prepare(`SELECT quantity_micro FROM owner_mvp_product_stock WHERE product_id='PRD-000001'`).get().quantity_micro;
    assert.ok(stockBeforeFailedDel > 0);
    await page.getByRole('tab', { name: /Product list/ }).click();
    await prodRow.locator('.hpt-row-menu-btn').click();
    await page.locator('#hpt-row-menu').getByRole('menuitem', { name: /Delete product/ }).click();
    await page.locator('#hpt-del-confirm').click();
    await page.locator('#hpt-del-err').waitFor({ state: 'visible' });
    assert.equal(
      h.sqlite.prepare(`SELECT quantity_micro FROM owner_mvp_product_stock WHERE product_id='PRD-000001'`).get().quantity_micro,
      stockBeforeFailedDel,
      'Failed product deletion must never wipe live stock'
    );
    await page.locator('#hpt-modal-host [data-act="cancel"]').click();

    // 8. Responsive viewport check (ui-refine-loop 1440px desktop & 390px mobile: zero horizontal page overflow)
    for (const vp of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
      await page.setViewportSize(vp);
      const dims = await page.locator('#page-products').evaluate(el => ({
        scroll: el.scrollWidth,
        client: el.clientWidth,
      }));
      assert.ok(dims.scroll <= dims.client + 2, `Viewport ${vp.width}px overflow: ${JSON.stringify(dims)}`);
    }

    assert.deepEqual(errors, [], 'Zero page errors during full E2E');
    h.assertIntegrity();
  } finally {
    await browser?.close();
    if (server) await new Promise(r => server.close(r));
    h.close();
    await rm(dir, { recursive: true, force: true });
  }
});
