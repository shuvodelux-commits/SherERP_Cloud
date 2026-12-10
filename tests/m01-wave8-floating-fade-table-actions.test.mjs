import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const readUi = (rel) => readFileSync(
  new URL(`../frontend/hisabiq-ui/src/${rel}`, import.meta.url),
  'utf8',
);

test('Wave 8 floating fade 3-dot ERP table actions: compact width, zero vertical border line, right-to-left transparent fade, and tablet-safe Products clickability', () => {
  const css = readUi('styles/erp-table-wave7.css');

  // 1. Compact width & zero vertical border line (Warranty-clean)
  assert.match(css, /width:\s*48px\s*!important/, 'Action column must be compact (48px)');
  assert.match(css, /border-left:\s*0\s*!important/, 'Vertical border line before 3-dot actions must be removed');
  assert.match(css, /border-left-color:\s*transparent\s*!important/);

  // 2. Floating white-right-to-transparent-left gradient fade on horizontal scroll
  assert.match(css, /\[data-table-scroll-right="true"\][\s\S]*::before/, 'Must render floating ::before fade when scrolled right');
  assert.match(css, /linear-gradient\(to left,\s*var\(--erp-action-bg/, 'Fade must transition from row/card background on right to transparent on left');
  assert.match(css, /pointer-events:\s*none;/, 'Floating fade ::before must not intercept clicks');

  // 3. Products & Bangla coverage + elevated z-index for tablet clickability
  assert.match(css, /\[data-products-actions-cell\]/, 'Must explicitly cover Products table action column');
  assert.match(css, /aria-label\*="কাজ"/, 'Must cover Bangla action button labels');
  assert.match(css, /z-index:\s*20\s*!important/, 'Sticky action cells must sit above scrolled row content on tablet');
  assert.match(css, /pointer-events:\s*auto\s*!important/, 'Action buttons must remain clickable');
  assert.match(css, /touch-action:\s*manipulation/, 'Action buttons must respond cleanly on tablet touch');
});
