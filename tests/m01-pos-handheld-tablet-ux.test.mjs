import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';

const uiUrl = (rel) => new URL(`../frontend/hisabiq-ui/src/${rel}`, import.meta.url);
const readUi = (rel) => readFileSync(uiUrl(rel), 'utf8');

test('ProductCombobox supports focus-to-browse full scrollable catalog with touch-scroll-safe selection', () => {
  const src = readUi('components/pos/ProductCombobox.tsx');

  // Must not cap focus-to-browse suggestions to only 8 items
  assert.doesNotMatch(src, /\.slice\(0,\s*8\)/, 'ProductCombobox should allow scrolling through full catalog on focus');
  assert.match(src, /\.slice\(0,\s*(?:[4-9]\d|100)\)/, 'ProductCombobox should render a scrollable catalog slice (>=40 items)');

  // Must not call choose(p) directly inside onMouseDown (breaks touch scrolling)
  assert.doesNotMatch(src, /onMouseDown=\{\(e\)\s*=>\s*\{\s*e\.preventDefault\(\);\s*choose\(p\);/s);
  assert.match(src, /onClick=\{\(\)\s*=>\s*\{[\s\S]*?choose\(p\)/);

  // Must guard against layout thrash when scrolling inside the dropdown list itself
  assert.match(src, /listRef\.current\?\.contains\(event\.target as Node\)/);

  // Must include sticky catalog count + Done dismiss header inside the floating listbox
  assert.match(src, /data-pos-combobox-header=""/);
  assert.match(src, /data-pos-combobox-close=""/);
});

test('Handheld 60fps FLIP press-and-hold drag hook exists with GPU translate3d and scroll cancellation', () => {
  assert.equal(existsSync(uiUrl('hooks/useSmoothCartDrag.ts')), true, 'useSmoothCartDrag.ts must exist');
  const src = readUi('hooks/useSmoothCartDrag.ts');

  assert.match(src, /HOLD_DELAY_MS\s*=\s*220/);
  assert.match(src, /translate3d\(/);
  assert.match(src, /requestAnimationFrame/);
  assert.match(src, /onReorder/);
  assert.match(src, /navigator\.vibrate/);
});

test('Handheld PosLineEditSheet and PosCheckoutSheet exist and reuse real POS controls without duplicating accounting logic', () => {
  assert.equal(existsSync(uiUrl('components/pos/PosLineEditSheet.tsx')), true, 'PosLineEditSheet.tsx must exist');
  assert.equal(existsSync(uiUrl('components/pos/PosCheckoutSheet.tsx')), true, 'PosCheckoutSheet.tsx must exist');

  const editSheet = readUi('components/pos/PosLineEditSheet.tsx');
  assert.match(editSheet, /data-testid="pos-line-edit-sheet"/);
  assert.match(editSheet, /TileQuantityControl/);
  assert.match(editSheet, /MultiUnitQuantityInput/);
  assert.match(editSheet, /CompoundQuantityInput/);
  assert.match(editSheet, /data-pos-cost-eye/);
  assert.match(editSheet, /onOpenSerial/);
  assert.match(editSheet, /onOpenShortage/);
  assert.match(editSheet, /onMove/);
  assert.match(editSheet, /onRemove/);

  const checkoutSheet = readUi('components/pos/PosCheckoutSheet.tsx');
  assert.match(checkoutSheet, /data-testid="pos-mobile-paybar"/);
  assert.match(checkoutSheet, /data-testid="pos-mobile-pay-cta"/);
  assert.match(checkoutSheet, /data-testid="pos-mobile-checkout-sheet"/);
  assert.match(checkoutSheet, /<CheckoutPanel[\s\S]*sheetMode/);
});

test('CartTable wires handheld compact cards + smooth drag + line edit sheet while preserving desktop/tablet table', () => {
  const cart = readUi('components/pos/CartTable.tsx');
  assert.match(cart, /useSmoothCartDrag/);
  assert.match(cart, /PosLineEditSheet/);
  assert.match(cart, /data-testid="pos-mobile-cart-row"/);
  assert.match(cart, /data-testid="pos-mobile-add-row"/);
  // Desktop table contracts stay intact
  assert.match(cart, /data-testid="pos-cart-row"/);
  assert.match(cart, /data-testid="pos-add-row"/);
});

test('Pos.tsx wires PosCheckoutSheet on handheld and suppresses empty-cart red validation error', () => {
  const pos = readUi('pages/Pos.tsx');
  assert.match(pos, /PosCheckoutSheet/);
  assert.match(pos, /cart\.lines\.length\s*===\s*0\s*\?\s*''/);
  assert.match(pos, /pb-24 md:pb-0/);
});

test('index.css unifies Tablet (768px) and Split Desktop (1024px) with Desktop 2-column split and widens desktop inline add input', () => {
  const css = readUi('index.css');
  // Unified tablet + split-desktop 2-column split container rule
  assert.match(css, /@container pos-screen \(min-width:\s*680px\)/);
  // Preserves wide desktop 332px checkout column contract
  assert.match(css, /grid-template-columns:\s*minmax\(0,\s*1fr\)\s*332px;/);
  // Wide inline add product input on desktop/tablet
  assert.match(css, /\[data-cart-kind="sale"\]\s*\[data-cart-add\]\s*>\s*:nth-child\(2\)\s*\{[^}]*grid-column:\s*2\s*\/\s*6/);
  // Compact min-width so 1440px desktop has zero horizontal scrollbar inside CartTable
  assert.match(css, /min-width:\s*calc\(608px \+ var\(--cart-quantity-width, 144px\)\)\s*!important;/);
});

test('GlobalSearchBox avoids overlapping ThemePicker icon on 390px phone viewports', () => {
  const search = readUi('components/layout/GlobalSearchBox.tsx');
  assert.match(search, /max-\[420px\]:order-last/);
  assert.match(search, /pr-3 sm:pr-11/);
});
