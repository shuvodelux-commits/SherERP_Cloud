import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const readUi = (rel) => readFileSync(
  new URL(`../frontend/hisabiq-ui/src/${rel}`, import.meta.url),
  'utf8',
);

test('Wave 11A summary card style switcher: supports Cards & Compact Strip modes across all ERP modules', async () => {
  // 1. ThemePicker exposes 1-click Summary cards toggle (Cards vs Compact strip)
  const picker = readUi('components/layout/ThemePicker.tsx');
  assert.match(picker, /useSummaryCardStyle/);
  assert.match(picker, /data-summary-card-style-picker/);
  assert.match(picker, /Compact strip/);

  // 2. AppShell binds data-card-style on .erp-workspace
  const appShell = readUi('components/layout/AppShell.tsx');
  assert.match(appShell, /useSummaryCardStyle/);
  assert.match(appShell, /data-card-style=\{summaryCardStyle\}/);

  // 3. Global stylesheet transforms all module KPI grids into a compact single-bar strip
  const css = readUi('styles/erp-table-wave7.css');
  assert.match(css, /\.erp-workspace\[data-card-style="strip"\]/);
  assert.match(css, /display:\s*flex\s*!important;/);
  assert.match(css, /p:nth-of-type\(n \+ 3\)/);

  // 4. Behavioral persistence & subscription test
  const store = new Map();
  const prevWin = globalThis.window;
  const prevDoc = globalThis.document;
  const mockDoc = { documentElement: { dataset: {} } };
  globalThis.window = {
    localStorage: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => { store.set(k, String(v)); },
    },
  };
  globalThis.document = mockDoc;
  try {
    const mod = await import('../frontend/hisabiq-ui/src/utils/summaryCardStyle.ts');
    assert.equal(mod.getSummaryCardStyle(), 'cards');

    let notified = 0;
    const unsub = mod.subscribeSummaryCardStyle(() => { notified += 1; });
    mod.setSummaryCardStyle('strip');
    assert.equal(mod.getSummaryCardStyle(), 'strip');
    assert.equal(mockDoc.documentElement.dataset.cardStyle, 'strip');
    assert.equal(store.get('hisabiq-summary-card-style-v1'), 'strip');
    assert.equal(notified, 1);

    mod.setSummaryCardStyle('cards');
    assert.equal(mod.getSummaryCardStyle(), 'cards');
    assert.equal(mockDoc.documentElement.dataset.cardStyle, 'cards');
    assert.equal(notified, 2);
    unsub();
  } finally {
    globalThis.window = prevWin;
    globalThis.document = prevDoc;
  }
});
