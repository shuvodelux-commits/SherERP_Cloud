import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import vm from 'node:vm';
import { buildOwnerFrontend } from '../scripts/build-owner-frontend.mjs';
import { openRealOwnerShopDb } from './fixtures/m03-owner-real-sqlite-harness.mjs';
import { addOwnerBankAccount, readOwnerBankLedger } from '../src/db/m03-owner-bank-cash.js';

function createLedgerDom(accountId = 'BNK-000001') {
  const elements = new Map();
  const makeEl = (id, extra = {}) => {
    let htmlVal = '';
    const el = {
      id,
      value: '',
      textContent: '',
      get innerHTML() { return htmlVal; },
      set innerHTML(v) { htmlVal = String(v ?? ''); if (htmlVal === '') this.children = []; },
      hidden: false,
      children: [],
      appendChild(child) { this.children.push(child); return child; },
      addEventListener() {},
      ...extra,
    };
    elements.set(id, el);
    return el;
  };
  makeEl('bnkLedAccount', { value: accountId });
  makeEl('bnkLedFrom', { value: '' });
  makeEl('bnkLedTo', { value: '' });
  makeEl('bnkLedOpening');
  makeEl('bnkLedIn');
  makeEl('bnkLedOut');
  makeEl('bnkLedClosing');
  makeEl('bnkLedIntegrityCard', { hidden: true });
  makeEl('bnkLedComputed');
  makeEl('bnkLedStored');
  makeEl('bnkLedDrift');
  makeEl('bnkLedOpeningCard', { hidden: true });
  makeEl('bnkLedHasMoreNotice', { hidden: true });
  makeEl('bnkLedBody');
  makeEl('bnkLedEmpty', { hidden: true });
  return {
    elements,
    document: {
      getElementById(id) { return elements.get(id) || null; },
      createElement(tag) { return { tagName: tag.toUpperCase(), innerHTML: '' }; },
    },
  };
}

function extractBnkLoadLedger(html) {
  const start = html.indexOf('  function bnkLoadLedger_() {');
  assert.ok(start >= 0, 'Compiled Owner HTML must contain bnkLoadLedger_()');
  const end = html.indexOf("\n  document.getElementById('bnkLedRunBtn')", start);
  assert.ok(end > start, 'Compiled Owner HTML must contain bnkLedRunBtn listener after bnkLoadLedger_()');
  return html.slice(start, end);
}

test('T16 RED/GREEN: compiled Owner frontend includes accessible #bnkLedHasMoreNotice and toggles it cleanly for real readOwnerBankLedger responses', async () => {
  const outDir = await mkdtemp(join(tmpdir(), 'shererp-t16-bank-ui-'));
  const h = await openRealOwnerShopDb();
  try {
    const built = await buildOwnerFrontend({ outputDir: outDir });
    const html = await readFile(built.indexPath, 'utf8');

    // 1. Static markup contract in compiled Owner HTML
    assert.match(html, /id="bnkLedHasMoreNotice"/, 'Owner HTML must include #bnkLedHasMoreNotice banner');
    assert.match(html, /id="bnkLedHasMoreNotice"[^>]*role="status"/, '#bnkLedHasMoreNotice must expose role="status"');
    assert.match(html, /id="bnkLedHasMoreNotice"[^>]*hidden/, '#bnkLedHasMoreNotice must be hidden by default');
    assert.equal(html.split('id="bnkLedHasMoreNotice"').length - 1, 1, '#bnkLedHasMoreNotice must appear exactly once');

    // 2. Seed >1,000 real bank book entries in SQLite so readOwnerBankLedger returns hasMore: true
    const b1 = await addOwnerBankAccount(h.scope, {
      token: h.token,
      payload: { accountName: 'DBBL Ops', bankName: 'DBBL', accountType: 'Bank', openingBalance: '1000' },
    });
    assert.equal(b1.status, 'created');

    const ins = h.sqlite.prepare(`
      INSERT INTO owner_bank_book(
        entry_id, bank_account_id, entry_date, entry_type, debit_paisa, credit_paisa,
        reference_text, description_text, notes_text, reversal_of, is_reversed, actor_id, created_at_ms
      ) VALUES (?, ?, ?, 'Manual Credit', 0, ?, '', 'Seed', '', '', 0, 'google:owner-test-1', ?)
    `);
    const baseMs = Date.UTC(2026, 10, 1);
    for (let i = 1; i <= 1002; i++) {
      ins.run('BKE-' + String(i).padStart(6, '0'), b1.id, i <= 1000 ? '2026-11-10' : '2026-11-29', 1000, baseMs + i);
    }
    h.sqlite.prepare(`UPDATE owner_bank_accounts SET current_balance_paisa=1102000 WHERE account_id=?`).run(b1.id);

    const truncated = await readOwnerBankLedger(h.shopDb, { bankAccountId: b1.id });
    assert.equal(truncated.status, 'ok');
    assert.equal(truncated.data.hasMore, true);
    assert.equal(truncated.data.totalCredit, 10000);
    assert.equal(truncated.data.totalDebit, 0);

    const narrowed = await readOwnerBankLedger(h.shopDb, {
      bankAccountId: b1.id, from: '2026-11-29', to: '2026-11-29',
    });
    assert.equal(narrowed.status, 'ok');
    assert.equal(narrowed.data.hasMore, false);
    assert.equal(narrowed.data.totalCredit, 20);
    assert.equal(narrowed.data.totalDebit, 0);

    // 3. Execute compiled bnkLoadLedger_() against real readOwnerBankLedger payloads
    const fnSource = extractBnkLoadLedger(html);
    const { elements, document } = createLedgerDom(b1.id);
    const toasts = [];
    let currentResponse = truncated.data;
    const ctx = vm.createContext({
      document,
      authToken: 'tok',
      bnkState: { ledger: null },
      withLoader: p => p,
      serverCall: async () => currentResponse,
      formatMoney: n => '৳' + Number(n || 0).toFixed(2),
      escapeHtml: s => String(s ?? ''),
      showToast: (msg, kind) => toasts.push({ msg, kind }),
    });
    vm.runInContext(fnSource, ctx);

    // 3a. hasMore === true -> notice shown, no crash on missing integrity, Money In/Out populated
    await ctx.bnkLoadLedger_();
    assert.equal(toasts.length, 0, 'bnkLoadLedger_ must not error on real Owner payload: ' + JSON.stringify(toasts));
    assert.equal(elements.get('bnkLedHasMoreNotice').hidden, false, 'Notice must be visible when hasMore === true');
    assert.equal(elements.get('bnkLedIntegrityCard').hidden, true);
    assert.equal(elements.get('bnkLedOpeningCard').hidden, true);
    assert.equal(elements.get('bnkLedIn').textContent, '৳10000.00');
    assert.equal(elements.get('bnkLedOut').textContent, '৳0.00');
    assert.equal(elements.get('bnkLedBody').children.length, 1000);

    // 3b. Narrowed query (hasMore === false) -> notice hidden again
    currentResponse = narrowed.data;
    await ctx.bnkLoadLedger_();
    assert.equal(toasts.length, 0);
    assert.equal(elements.get('bnkLedHasMoreNotice').hidden, true, 'Notice must hide when hasMore === false');
    assert.equal(elements.get('bnkLedIn').textContent, '৳20.00');
    assert.equal(elements.get('bnkLedBody').children.length, 2);

    // 3c. Legacy integrity drift payload still surfaces #bnkLedIntegrityCard
    currentResponse = {
      ...narrowed.data,
      integrity: { balanced: false, computedBalance: 100, storedBalance: 90, drift: 10, hasOpeningRow: false },
    };
    await ctx.bnkLoadLedger_();
    assert.equal(elements.get('bnkLedIntegrityCard').hidden, false);
    assert.equal(elements.get('bnkLedOpeningCard').hidden, false);
    assert.equal(elements.get('bnkLedDrift').textContent, '৳10.00');

    h.assertIntegrity();
  } finally {
    h.close();
    await rm(outDir, { recursive: true, force: true });
  }
});

test('T16 RED/GREEN: patchOwnerBankLedger fails closed on missing boundary or double-install', async () => {
  const { patchOwnerBankLedger } = await import('../scripts/patch-owner-bank-ledger.mjs');
  assert.throws(() => patchOwnerBankLedger('<html><body>empty</body></html>'), /Bank Ledger/);
  assert.throws(
    () => patchOwnerBankLedger('<div id="bnkLedHasMoreNotice"></div>'),
    /already installed/
  );
});
