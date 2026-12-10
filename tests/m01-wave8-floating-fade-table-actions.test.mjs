import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const readUi = (rel) => readFileSync(
  new URL(`../frontend/hisabiq-ui/src/${rel}`, import.meta.url),
  'utf8',
);

test('Wave 8 + Wave 9 floating fade 3-dot ERP table actions: single-frame unified hover, compact width, zero vertical border line, 16px right-to-left fade, and tablet-safe Products clickability', () => {
  const css = readUi('styles/erp-table-wave7.css');

  // 1. Zero transition lag between tr, td, sticky action cell, and ::before gradient (never splits into two parts)
  assert.match(css, /transition:\s*none\s*!important/, 'Row/cell hover must paint in one frame with ::before fade');
  assert.match(css, /tbody tr:hover,/, 'Hover background must unify tr, td, and sticky action cell');

  // 2. Compact width & zero vertical border line (Warranty-clean)
  assert.match(css, /width:\s*48px\s*!important/, 'Action column must be compact (48px)');
  assert.match(css, /border-left:\s*0\s*!important/, 'Vertical border line before 3-dot actions must be removed');
  assert.match(css, /border-left-color:\s*transparent\s*!important/);

  // 3. Subtle 16px floating fade + breathing room on penultimate column so badges aren't clipped
  assert.match(css, /\[data-table-scroll-right="true"\][\s\S]*::before/, 'Must render floating ::before fade when scrolled right');
  assert.match(css, /width:\s*16px;/, 'Floating fade must stay compact (16px)');
  assert.match(css, /nth-last-child\(2\)[\s\S]*padding-right:\s*16px/, 'Penultimate column must reserve 16px right padding');
  assert.match(css, /linear-gradient\(to left,\s*var\(--erp-action-bg/, 'Fade must transition from row/card background on right to transparent on left');
  assert.match(css, /pointer-events:\s*none;/, 'Floating fade ::before must not intercept clicks');

  // 4. Products & Bangla coverage + elevated z-index for tablet clickability
  assert.match(css, /\[data-products-actions-cell\]/, 'Must explicitly cover Products table action column');
  assert.match(css, /aria-label\*="কাজ"/, 'Must cover Bangla action button labels');
  assert.match(css, /z-index:\s*20\s*!important/, 'Sticky action cells must sit above scrolled row content on tablet');
  assert.match(css, /pointer-events:\s*auto\s*!important/, 'Action buttons must remain clickable');
  assert.match(css, /touch-action:\s*manipulation/, 'Action buttons must respond cleanly on tablet touch');
});
