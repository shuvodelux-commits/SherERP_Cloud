import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const readUi = (rel) => readFileSync(
  new URL(`../frontend/hisabiq-ui/src/${rel}`, import.meta.url),
  'utf8',
);

test('Wave 10 universal ERP table system: applies identical single-piece hover, borderless sticky 3-dot actions & empty-state colspan safety across Expenses, Daybook, Sales, Purchases, Finance, Parties, Products, Warranty & all other ERP tables', () => {
  const css = readUi('styles/erp-table-wave7.css');

  // 1. Universal base rules apply to EVERY [data-erp-table] (including Reports, Ledger, TrialBalance, Dashboard, etc.)
  assert.match(css, /\[data-erp-table\]\s*\{\s*border-collapse:\s*separate;/);
  assert.match(css, /\[data-erp-table\]\s*:is\(tbody tr,\s*tbody tr > td\)\s*\{\s*transition:\s*none\s*!important;/);
  assert.match(css, /\[data-erp-table\]\s*tbody tr:not\(:has\(> td\[colspan\]\)\):hover/);

  // 2. Empty-state colspan rows are protected from turning into 48px sticky action cells
  assert.match(css, /td:last-child:not\(\[colspan\]\)/);

  // 3. Covers sticky-right action columns even when empty or using any action trigger variant
  assert.match(css, /thead tr th:last-child\.sticky\.right-0/);
  assert.match(css, /tbody tr td:last-child\.sticky\.right-0/);
  assert.match(css, /button\[aria-label\*="More"\]/);

  // 4. RowActionMenu matches ActionMenuTrigger sleek transparent 3-dot styling
  const rowActionMenu = readUi('components/layout/RowActionMenu.tsx');
  assert.match(rowActionMenu, /size-8/);
  assert.match(rowActionMenu, /bg-transparent/);
  assert.match(rowActionMenu, /opacity-100/);
  assert.match(rowActionMenu, /hover:bg-ink-200\/60/);
});
