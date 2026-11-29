import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve, join, extname } from 'node:path';
import { before, after, test } from 'node:test';
import { chromium } from 'playwright';
import { buildOwnerFrontend } from '../scripts/build-owner-frontend.mjs';
import { buildSourceAppShellData } from '../src/modules/source-app-shell-reader.js';
import { openRealOwnerShopDb } from '../tests/fixtures/m03-owner-real-sqlite-harness.mjs';
import {
  readOwnerPartiesDirectory,
  readOwnerPartyDetail,
  readOwnerPartyRoleLedger,
} from '../src/db/m03-owner-parties-read.js';
import {
  createOwnerParty,
  updateOwnerParty,
  searchOwnerPartyMatches,
  addOwnerPartyNote,
  updateOwnerPartyNote,
  deleteOwnerPartyNote,
  setOwnerPartyOpening,
  deleteOwnerParty,
} from '../src/db/m03-owner-parties-write.js';
import {
  receiveOwnerCustomerPayment,
  refundOwnerCustomerAdvance,
} from '../src/db/m03-owner-party-counter.js';
import { postOwnerSupplierCashPayment } from '../src/db/m08-owner-supplier-cash-pay.js';
import { addOwnerBankAccount } from '../src/db/m03-owner-bank-cash.js';
import { addOwnerFinanceTransaction, addOwnerExpense } from '../src/db/m03-owner-expense-finance.js';

const DHAKA_TODAY = new Date(Date.now() + 21600000).toISOString().slice(0, 10);

let browser, server, url, outputDir, h;

const send = (res, status, body) => {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
};

async function readBody(req) {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

before(async () => {
  h = await openRealOwnerShopDb();
  // Seed active cash session with ৳2,000.00 opening so Cash refund + Supplier Cash Pay succeed atomically
  h.seedOpenCashSession({ openingPaisa: 200000 });
  h.seedProduct({ productId: 'PRD-000001', name: 'Cement 50kg', unit: 'Bag' });
  await addOwnerBankAccount(h.scope, {
    token: h.token,
    payload: { accountName: 'DBBL Main', bankName: 'DBBL', accountType: 'Bank', openingBalance: '5000' },
  });

  outputDir = await mkdtemp(join(tmpdir(), 'shererp-parties-unified-e2e-'));
  await buildOwnerFrontend({ outputDir });

  const session = {
    role: 'Owner',
    shopId: h.scope.shopId,
    dashboard: { displayName: 'Unified Parties E2E Shop', dataAvailable: true },
    partiesEnabled: true,
    partyCounterEnabled: true,
    bankCashEnabled: true,
    supplierCashPayEnabled: true,
  };
  const shell = buildSourceAppShellData({ shopName: 'Unified Parties E2E Shop', currencySymbol: '৳' }).data;

  server = createServer((req, res) => {
    void (async () => {
      const path = new URL(req.url, 'http://localhost').pathname;
      if (req.method === 'GET' && path === '/api/owner/auth/session') {
        send(res, 200, session);
        return;
      }
      if (req.method === 'GET' && path === '/api/owner/app-shell') {
        send(res, 200, { success: true, data: shell });
        return;
      }
      if (req.method === 'GET' && path === '/api/owner/parties') {
        const data = await readOwnerPartiesDirectory(h.shopDb, { includeCustomers: true });
        send(res, 200, { success: true, data });
        return;
      }
      if (req.method === 'POST' && path === '/api/owner/parties') {
        const body = await readBody(req);
        const result = await createOwnerParty(h.scope, {
          token: h.token,
          ownerSubject: h.ownerSubject,
          input: body,
        });
        if (result.status === 'created' || result.status === 'replayed') {
          send(res, result.status === 'created' ? 201 : 200, {
            success: true,
            data: { partyId: result.partyId, roles: result.roles, sourceIds: result.sourceIds },
          });
        } else {
          send(res, result.status === 'conflict' ? 409 : 400, { success: false, message: result.message || 'Rejected' });
        }
        return;
      }
      if (req.method === 'POST' && path === '/api/owner/parties/matches') {
        const body = await readBody(req);
        const data = await searchOwnerPartyMatches(h.shopDb, { name: body.name || '', phone: body.phone || '' });
        send(res, 200, { success: true, data });
        return;
      }
      const updateMatch = path.match(/^\/api\/owner\/parties\/([^/]+)\/update$/);
      if (req.method === 'POST' && updateMatch) {
        const body = await readBody(req);
        const result = await updateOwnerParty(h.scope, {
          token: h.token,
          ownerSubject: h.ownerSubject,
          partyId: decodeURIComponent(updateMatch[1]),
          payload: body,
        });
        if (result.status === 'updated') {
          send(res, 200, {
            success: true,
            data: { partyId: result.partyId, roles: result.roles, sourceIds: result.sourceIds },
          });
        } else {
          send(res, result.status === 'conflict' ? 409 : 400, { success: false, message: result.message || 'Update failed' });
        }
        return;
      }
      const addNoteMatch = path.match(/^\/api\/owner\/parties\/([^/]+)\/notes$/);
      if (req.method === 'POST' && addNoteMatch) {
        const body = await readBody(req);
        const result = await addOwnerPartyNote(h.scope, {
          token: h.token,
          ownerSubject: h.ownerSubject,
          partyId: decodeURIComponent(addNoteMatch[1]),
          role: body.role || '',
          text: body.text,
          date: body.date,
        });
        if (result.status === 'created') send(res, 201, { success: true, data: result.note });
        else send(res, 400, { success: false, message: result.message || 'Note failed' });
        return;
      }
      const updNoteMatch = path.match(/^\/api\/owner\/parties\/([^/]+)\/notes\/update$/);
      if (req.method === 'POST' && updNoteMatch) {
        const body = await readBody(req);
        const result = await updateOwnerPartyNote(h.scope, {
          token: h.token,
          partyId: decodeURIComponent(updNoteMatch[1]),
          noteId: body.noteId,
          text: body.text,
        });
        if (result.status === 'updated') send(res, 200, { success: true, data: result.note });
        else send(res, 400, { success: false, message: result.message || 'Note update failed' });
        return;
      }
      const delNoteMatch = path.match(/^\/api\/owner\/parties\/([^/]+)\/notes\/delete$/);
      if (req.method === 'POST' && delNoteMatch) {
        const body = await readBody(req);
        const result = await deleteOwnerPartyNote(h.scope, {
          token: h.token,
          partyId: decodeURIComponent(delNoteMatch[1]),
          noteId: body.noteId,
        });
        if (result.status === 'deleted') send(res, 200, { success: true, data: { noteId: result.noteId, deleted: true } });
        else send(res, 400, { success: false, message: result.message || 'Note delete failed' });
        return;
      }
      const openMatch = path.match(/^\/api\/owner\/parties\/([^/]+)\/opening$/);
      if (req.method === 'POST' && openMatch) {
        const body = await readBody(req);
        const result = await setOwnerPartyOpening(h.scope, {
          token: h.token,
          ownerSubject: h.ownerSubject,
          partyId: decodeURIComponent(openMatch[1]),
          payload: body,
        });
        if (result.status === 'updated') send(res, 200, { success: true, data: result });
        else send(res, result.status === 'conflict' ? 409 : 400, { success: false, message: result.message || 'Opening failed' });
        return;
      }
      const delPartyMatch = path.match(/^\/api\/owner\/parties\/([^/]+)\/delete$/);
      if (req.method === 'POST' && delPartyMatch) {
        const body = await readBody(req);
        const result = await deleteOwnerParty(h.scope, {
          token: h.token,
          ownerSubject: h.ownerSubject,
          partyId: decodeURIComponent(delPartyMatch[1]),
          reason: body.reason || '',
        });
        if (result.status === 'deleted') send(res, 200, { success: true, data: { partyId: result.partyId, deleted: true } });
        else send(res, result.status === 'conflict' ? 409 : 400, { success: false, message: result.message || 'Delete failed' });
        return;
      }
      if (req.method === 'POST' && path === '/api/owner/finance/transactions') {
        const body = await readBody(req);
        const result = await addOwnerFinanceTransaction(h.scope, {
          token: h.token,
          ownerSubject: h.ownerSubject,
          payload: body,
        });
        if (result.status === 'created') send(res, 201, { success: true, data: result });
        else send(res, 400, { success: false, message: result.message || 'Finance tx failed' });
        return;
      }
      const ledgerMatch = path.match(/^\/api\/owner\/parties\/([^/]+)\/ledger\/([^/]+)$/);
      if (req.method === 'GET' && ledgerMatch) {
        const data = await readOwnerPartyRoleLedger(
          h.shopDb,
          decodeURIComponent(ledgerMatch[1]),
          decodeURIComponent(ledgerMatch[2])
        );
        if (data) send(res, 200, { success: true, data });
        else send(res, 404, { success: false, message: 'Not found' });
        return;
      }
      const detailMatch = path.match(/^\/api\/owner\/parties\/([^/]+)$/);
      if (req.method === 'GET' && detailMatch) {
        const data = await readOwnerPartyDetail(h.shopDb, decodeURIComponent(detailMatch[1]));
        if (data) send(res, 200, { success: true, data });
        else send(res, 404, { success: false, message: 'Not found' });
        return;
      }
      if (req.method === 'POST' && path === '/api/owner/customers/receive-payment') {
        const body = await readBody(req);
        const result = await receiveOwnerCustomerPayment(h.scope, {
          ...body,
          token: h.token,
          ownerSubject: h.ownerSubject,
        });
        if (result.status === 'created') {
          send(res, 201, { success: true, data: { entryId: result.entryId, amount: result.amount } });
        } else {
          send(res, 400, { success: false, message: result.message || 'Payment failed' });
        }
        return;
      }
      if (req.method === 'POST' && path === '/api/owner/customers/refund-advance') {
        const body = await readBody(req);
        const result = await refundOwnerCustomerAdvance(h.scope, {
          ...body,
          token: h.token,
          ownerSubject: h.ownerSubject,
        });
        if (result.status === 'created') {
          send(res, 201, { success: true, data: { entryId: result.entryId, amount: result.amount } });
        } else {
          send(res, 409, { success: false, message: result.message || 'Refund failed' });
        }
        return;
      }
      const supPayMatch = path.match(/^\/api\/owner\/suppliers\/([^/]+)\/cash-pay$/);
      if (req.method === 'POST' && supPayMatch) {
        const body = await readBody(req);
        const result = await postOwnerSupplierCashPayment(h.scope, {
          token: h.token,
          ownerSubject: h.ownerSubject,
          operationId: body.operationId,
          payload: body.payload,
        });
        if (result.status === 'created' || result.status === 'replayed') {
          send(res, result.status === 'created' ? 201 : 200, {
            success: true,
            data: { paymentId: result.paymentId, amount: result.amount, currentDue: result.currentDue },
          });
        } else {
          send(res, 409, { success: false, message: 'Supplier cash payment rejected: ' + result.status });
        }
        return;
      }

      const filePath = resolve(outputDir, '.' + (path === '/app' ? '/owner-erp.html' : path));
      if (!filePath.startsWith(resolve(outputDir) + '/')) {
        res.writeHead(404);
        res.end();
        return;
      }
      try {
        const body = await readFile(filePath);
        const suffix = extname(filePath);
        res.writeHead(200, {
          'Content-Type': suffix === '.html' ? 'text/html; charset=utf-8'
            : suffix === '.css' ? 'text/css; charset=utf-8'
            : suffix === '.js' || suffix === '.mjs' ? 'text/javascript; charset=utf-8'
            : 'application/octet-stream',
        });
        res.end(body);
      } catch {
        res.writeHead(404);
        res.end('Not found');
      }
    })().catch(() => {
      if (!res.headersSent) res.writeHead(500);
      res.end();
    });
  });

  await new Promise((resolvePromise, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolvePromise);
  });
  url = 'http://127.0.0.1:' + server.address().port;
  browser = await chromium.launch({
    headless: true,
    ...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE
      ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE }
      : {}),
  });
});

after(async () => {
  await browser?.close();
  if (server?.listening) await new Promise(done => server.close(done));
  if (outputDir) await rm(outputDir, { recursive: true, force: true });
  h?.close();
});

test('Slice 2 E2E (real node:sqlite + Chromium): removes legacy Customer/Supplier nav, redirects deep links, creates & edits multi-role Party, posts Bank/Cash payments & refunds, and reconciles 7-role ledgers', async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [];
  page.on('pageerror', err => errors.push(err.message));
  try {
    await page.route(/^https:\/\/fonts\./, route => route.abort());
    await page.goto(url + '/app', { waitUntil: 'domcontentloaded' });
    await page.locator('#navList [data-page="hisabiqParties"]').waitFor({ state: 'visible' });

    // 1. Old Customer & Supplier modules are removed from sidebar and mobile More menu
    assert.equal(await page.locator('#navList [data-nav-group="customers"]').count(), 0);
    assert.equal(await page.locator('#navList [data-nav-group="suppliers"]').count(), 0);
    assert.equal(await page.locator('#mobileMoreList [data-mobile-target="customers"]').count(), 0);
    assert.equal(await page.locator('#mobileMoreList [data-mobile-target="suppliers"]').count(), 0);

    // 2. Legacy goToPage('customers') deep link redirects straight into Parties & Ledger (Customer filter)
    await page.evaluate(() => window.goToPage('customers'));
    await page.locator('#page-hisabiqParties').waitFor({ state: 'visible' });
    await page.locator('#hparty-source-mode').getByText('Unified Party identities').waitFor();
    assert.equal(await page.locator('#hparty-add-party').isEnabled(), true);

    // 3. Create unified multi-role Party (Customer + Supplier + Vendor + Bangla name)
    await page.locator('#hparty-add-party').click();
    await page.locator('#hparty-supplier-modal[data-open="true"]').waitFor({ state: 'visible' });
    await page.locator('#hparty-supplier-name').fill('Rahim Traders');
    await page.locator('#hparty-supplier-name-bn').fill('রহিম ট্রেডার্স');
    await page.locator('#hparty-supplier-phone').fill('01711223344');
    await page.locator('#hparty-supplier-address').fill('Chawk Bazar, Dhaka');
    await page.locator('#hparty-editor-role-grid input[value="Supplier"]').check();
    await page.locator('#hparty-editor-role-grid input[value="Vendor"]').check();
    await page.locator('#hparty-supplier-save').click();

    await page.locator('#hparty-detail h2').getByText('Rahim Traders').waitFor({ state: 'visible' });
    await page.locator('#hparty-supplier-modal').waitFor({ state: 'hidden' });
    assert.equal(await page.locator('#hparty-detail .hparty-bn').textContent(), 'রহিম ট্রেডার্স');
    assert.equal(await page.locator('#hparty-detail .hparty-badge').count(), 3);

    // 4. Duplicate-awareness check inside Add Party surfaces existing match without auto-merging
    await page.locator('#hparty-add-party').click();
    await page.locator('#hparty-supplier-modal[data-open="true"]').waitFor({ state: 'visible' });
    await page.locator('#hparty-supplier-name').fill('Rahim');
    await page.locator('#hparty-duplicate-matches').waitFor({ state: 'visible' });
    assert.match(await page.locator('#hparty-duplicate-matches').innerText(), /Rahim Traders/);
    await page.locator('#hparty-supplier-close').click();

    // 5. Edit Party & attach Lender + Payee roles on the SAME partyId (existing roles locked)
    await page.locator('#hparty-edit-party').click();
    await page.locator('#hparty-supplier-modal[data-open="true"]').waitFor({ state: 'visible' });
    assert.equal(await page.locator('#hparty-editor-role-grid input[value="Customer"]').isDisabled(), true);
    await page.locator('#hparty-supplier-address').fill('Motijheel, Dhaka');
    await page.locator('#hparty-editor-role-grid input[value="Lender"]').check();
    await page.locator('#hparty-editor-role-grid input[value="Payee"]').check();
    await page.locator('#hparty-supplier-save').click();

    await page.locator('#hparty-supplier-modal').waitFor({ state: 'hidden' });
    await page.waitForFunction(() => document.querySelectorAll('#hparty-detail .hparty-badge').length === 5);
    assert.match(await page.locator('#hparty-detail .hparty-meta').innerText(), /Motijheel, Dhaka/);

    // Verify source IDs in real SQLite and seed Customer credit sale (৳1,000), Supplier credit purchase (৳4,500), Lender loan (৳2,000), Payee expense (৳150)
    const dir = await readOwnerPartiesDirectory(h.shopDb, { includeCustomers: true });
    const rahim = dir.parties.find(p => p.displayName === 'Rahim Traders');
    assert.ok(rahim);
    h.sqlite.prepare(`
      INSERT INTO owner_customer_ledger(
        entry_id, customer_id, entry_date, entry_type, debit_paisa, credit_paisa,
        discount_paisa, payment_method, bank_account_id, invoice_id, notes_text,
        status, actor_id, created_at_ms
      ) VALUES ('CSL-E2E-1', ?, ?, 'Sale', 100000, 0, 0, '', '', 'INV-000001', 'Credit sale', 'Active', 'google:owner-test-1', ?)
    `).run(rahim.sourceIds.Customer, DHAKA_TODAY, Date.now());
    h.seedCreditPurchase({ supplierId: rahim.sourceIds.Supplier, cashSequence: 1 });
    await addOwnerFinanceTransaction(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: { personId: rahim.sourceIds.Lender, roleType: 'Lender', type: 'Loan Received', amount: '2000', paymentMethod: 'Cash', date: DHAKA_TODAY },
    });
    await addOwnerExpense(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: { categoryName: 'Transport', payeeId: rahim.sourceIds.Payee, payeeName: 'Rahim Traders', amount: '150', paymentMethod: 'Cash', date: DHAKA_TODAY },
    });

    // 6. Refresh & receive ৳1,200 Bank payment on Customer -> creates ৳200 Customer Credit & updates Bank Book
    await page.locator('#hparty-refresh').click();
    await page.getByLabel('Selected Party relationship').selectOption('Customer');
    await page.locator('#hparty-tab-content').getByText('INV-000001').waitFor({ state: 'visible' });
    assert.match(await page.locator('.hparty-balance-card[data-kind="Receivable"]').innerText(), /1,000\.00/);

    await page.locator('#hparty-action-receive').click();
    await page.locator('#hparty-payment-modal').waitFor({ state: 'visible' });
    await page.locator('#hparty-payment-rows select').first().selectOption('Bank');
    await page.locator('#hparty-payment-amount').fill('1200');
    await page.locator('#hparty-payment-note').fill('Bank transfer with advance');
    await page.locator('#hparty-payment-submit').click();
    await page.locator('#hparty-payment-modal').waitFor({ state: 'hidden' });

    // Customer now has ৳200.00 Customer Credit (Payable card), and Refund credit button is enabled!
    await page.locator('.hparty-balance-card[data-kind="Payable"]').getByText('200.00').waitFor({ state: 'visible' });
    assert.equal(await page.locator('#hparty-action-refund').isEnabled(), true);

    // 7. Refund ৳150 Cash from Customer Credit -> drops Customer Credit to ৳50.00
    await page.locator('#hparty-action-refund').click();
    await page.locator('#hparty-payment-modal').waitFor({ state: 'visible' });
    await page.locator('#hparty-payment-amount').fill('150');
    await page.locator('#hparty-payment-note').fill('Cash advance refund');
    await page.locator('#hparty-payment-submit').click();
    await page.locator('#hparty-payment-modal').waitFor({ state: 'hidden' });
    await page.locator('.hparty-balance-card[data-kind="Payable"]').getByText('50.00').waitFor({ state: 'visible' });

    // 8. Switch to Supplier -> ৳4,500 Payable (gross, never netted with Customer!), pay ৳500 Cash -> ৳4,000 Payable
    await page.getByLabel('Selected Party relationship').selectOption('Supplier');
    await page.locator('.hparty-balance-card[data-kind="Payable"]').getByText('4,500.00').waitFor({ state: 'visible' });
    await page.locator('#hparty-action-receive').click();
    await page.locator('#hparty-payment-modal').waitFor({ state: 'visible' });
    await page.locator('#hparty-payment-amount').fill('500');
    await page.locator('#hparty-payment-note').fill('Cash partial payment');
    await page.locator('#hparty-payment-submit').click();
    await page.locator('#hparty-payment-modal').waitFor({ state: 'hidden' });
    await page.locator('.hparty-balance-card[data-kind="Payable"]').getByText('4,000.00').waitFor({ state: 'visible' });
    await page.locator('#hparty-tab-content').getByText('SPY-000001').waitFor({ state: 'visible' });

    // 9. Switch to Lender & Payee -> real D1 ledgers render cleanly with independent balances
    await page.getByLabel('Selected Party relationship').selectOption('Lender');
    await page.locator('.hparty-balance-card[data-kind="Payable"]').getByText('2,000.00').waitFor({ state: 'visible' });
    await page.locator('#hparty-tab-content tbody').getByText('Loan Received').waitFor({ state: 'visible' });

    await page.getByLabel('Selected Party relationship').selectOption('Payee');
    await page.locator('#hparty-tab-content tbody').getByText('Transport').waitFor({ state: 'visible' });

    // 9b. Persistent Notes CRUD in browser (Add note -> appears in Notes tab & Ledger timeline -> Edit -> Delete)
    await page.getByLabel('Selected Party relationship').selectOption('Customer');
    await page.locator('#hparty-action-note').click();
    await page.locator('#hparty-note-input').fill('Promised to clear dues after Eid');
    await page.locator('#hparty-note-add-btn').click();
    await page.locator('#hparty-notes-list').getByText('Promised to clear dues after Eid').waitFor({ state: 'visible' });
    assert.ok(await page.locator('#hparty-detail .hparty-svg').count() >= 6, 'Party detail buttons must render crisp SVG icons');

    // Edit note via pencil icon button
    await page.locator('[data-note-edit]').first().click();
    await page.locator('#hparty-note-modal').waitFor({ state: 'visible' });
    await page.locator('#hparty-note-edit-input').fill('Promised to pay ৳500 after Eid');
    await page.locator('#hparty-note-modal-confirm').click();
    await page.locator('#hparty-note-modal').waitFor({ state: 'hidden' });
    await page.locator('.hparty-tab[data-tab="Notes"]').click();
    await page.locator('#hparty-notes-list').getByText('Promised to pay ৳500 after Eid').waitFor({ state: 'visible' });

    // Verify note appears in Ledger timeline too
    await page.locator('.hparty-tab[data-tab="Ledger"]').click();
    await page.locator('#hparty-tab-content tbody').getByText('Promised to pay ৳500 after Eid').waitFor({ state: 'visible' });

    // Delete note via trash icon button
    await page.locator('.hparty-tab[data-tab="Notes"]').click();
    await page.locator('[data-note-delete]').first().click();
    await page.locator('#hparty-note-modal').waitFor({ state: 'visible' });
    await page.locator('#hparty-note-modal-confirm').click();
    await page.locator('#hparty-note-modal').waitFor({ state: 'hidden' });

    // 10. Mobile 390px viewport check: zero horizontal overflow & More menu has no legacy Customer/Supplier
    await page.setViewportSize({ width: 390, height: 844 });
    const dims = await page.locator('#page-hisabiqParties').evaluate(el => ({
      scroll: el.scrollWidth,
      client: el.clientWidth,
    }));
    assert.ok(dims.scroll <= dims.client + 2, 'Mobile 390px overflow: ' + JSON.stringify(dims));

    assert.deepEqual(errors, []);
    h.assertIntegrity();
  } finally {
    await page.close();
  }
});
