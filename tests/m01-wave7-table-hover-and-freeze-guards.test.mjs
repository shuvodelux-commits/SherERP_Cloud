import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const readUi = (rel) => readFileSync(
  new URL(`../frontend/hisabiq-ui/src/${rel}`, import.meta.url),
  'utf8',
);

test('Wave 7 Cloudflare seamless row hover: full-row hover tint, zero action seam when not scrolled, and clean horizontal 3-dot trigger', () => {
  const css = readUi('styles/erp-table-wave7.css');
  assert.match(css, /tbody tr:hover > td,/, 'Must apply unified hover tint to all cells in hovered row');
  assert.match(css, /tbody tr:hover > td:last-child/, 'Must apply same hover tint to sticky action cell');
  assert.match(css, /border-left-color:\s*transparent\s*!important/, 'Must hide seam border when table is not scrolled right');
  assert.match(css, /\[data-table-scroll-right="true"\][\s\S]*border-left:/, 'Must show divider only when scrolled right');

  const actionMenu = readUi('components/layout/ActionMenu.tsx');
  assert.doesNotMatch(actionMenu, /rotate-90/);
  assert.match(actionMenu, /bg-transparent/);
  assert.match(actionMenu, /opacity-100/);

  const appShell = readUi('components/layout/AppShell.tsx');
  assert.match(appShell, /import ['"]\.\.\/\.\.\/styles\/erp-table-wave7\.css['"]/);
});

test('Wave 7 UI freeze guards: FloatingPanel rAF stability + exit pointer-events and bodyScrollLock reconciliation', async () => {
  const floatingPanel = readUi('components/layout/FloatingPanel.tsx');
  assert.doesNotMatch(floatingPanel, /\[open,\s*updatePosition,\s*children\]/, 'FloatingPanel must not depend on inline children render prop');
  assert.match(floatingPanel, /pointerEvents:\s*'none'/);
  assert.match(floatingPanel, /key="floating-panel-popover"/);

  const scrollLockSrc = readUi('utils/bodyScrollLock.ts');
  assert.match(scrollLockSrc, /export function reconcileBodyScrollLock/);
  assert.match(scrollLockSrc, /Math\.max\(0,\s*activeLocks\s*-\s*1\)/);

  const appShell = readUi('components/layout/AppShell.tsx');
  assert.match(appShell, /reconcileBodyScrollLock/);

  // Behavioral check of lockBodyScroll + reconcileBodyScrollLock with a minimal mock DOM
  const prevDoc = globalThis.document;
  const mockBody = { style: { overflow: '', pointerEvents: '' } };
  let hasModal = false;
  globalThis.document = {
    body: mockBody,
    querySelector: () => (hasModal ? {} : null),
  };
  try {
    const { lockBodyScroll, reconcileBodyScrollLock } = await import('../frontend/hisabiq-ui/src/utils/bodyScrollLock.ts');
    const release = lockBodyScroll();
    assert.equal(mockBody.style.overflow, 'hidden');

    // Simulating an unmounted modal leaving a stuck lock
    hasModal = false;
    const recovered = reconcileBodyScrollLock();
    assert.equal(recovered, true);
    assert.equal(mockBody.style.overflow, '');

    // Calling stale release after reconciliation must not underflow or throw
    release();
    assert.equal(mockBody.style.overflow, '');
  } finally {
    globalThis.document = prevDoc;
  }
});
