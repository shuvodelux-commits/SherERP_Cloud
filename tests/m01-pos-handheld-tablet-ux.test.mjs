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

test('buttonFeedback.css defines tactile POS button animations, Quick Item micro-motion, and reduced-motion guards above row-flash keyframes', () => {
  const css = readUi('motion/buttonFeedback.css');
  const rowFlashIdx = css.indexOf('@keyframes hisabiq-row-flash-success');
  assert.ok(rowFlashIdx > 0, 'buttonFeedback.css must keep @keyframes hisabiq-row-flash-success');
  const beforeRowFlash = css.slice(0, rowFlashIdx);

  assert.match(beforeRowFlash, /\.hisabiq-pos-pressable/);
  assert.match(beforeRowFlash, /\.hisabiq-pos-stepper-btn/);
  assert.match(beforeRowFlash, /\.hisabiq-pos-quick-card/);
  assert.match(beforeRowFlash, /\.hisabiq-pos-quick-plus/);
  assert.match(beforeRowFlash, /\.hisabiq-pos-cta-arrow/);
  assert.match(beforeRowFlash, /@keyframes hisabiq-pos-row-added/);
  assert.match(beforeRowFlash, /@keyframes hisabiq-pos-badge-pop/);
  assert.match(beforeRowFlash, /@media \(hover: hover\) and \(pointer: fine\)/);

  // Ensure reduced-motion disables all new POS animation primitives
  const reducedSection = css.slice(css.indexOf('@media (prefers-reduced-motion: reduce)'));
  assert.match(reducedSection, /\.hisabiq-pos-pressable/);
  assert.match(reducedSection, /\.hisabiq-pos-stepper-btn/);
  assert.match(reducedSection, /\.hisabiq-pos-quick-card/);
  assert.match(reducedSection, /\.hisabiq-pos-cta-arrow/);
  assert.match(reducedSection, /\[data-pos-just-added="true"\]/);
  assert.match(reducedSection, /\.hisabiq-pos-badge-pop/);
});

test('index.css aligns bare .hisabiq-button transform transition, hides orphaned row-4 Total, fixes drag-handle >=24px, and boosts dark segmented thumb', () => {
  const css = readUi('index.css');
  assert.match(css, /\.hisabiq-button\s*\{[^}]*transform\s+var\(--duration-fast\)\s+var\(--ease-enter\)/);
  assert.match(css, /\[data-cart-add\]\s*>\s*:nth-child\(6\)\s*\{\s*display:\s*none;\s*\}/);
  assert.match(css, /\[data-testid="pos-drag-handle"\]\s*\{\s*width:\s*24px;/);
  assert.match(css, /\.dark\s+\[data-sabab-segmented-thumb\]/);
});

test('CartTable wires non-nested semantic edit buttons, semantic info tokens, tactile buttons, row-added highlight, and non-overlapping tablet scroll cue', () => {
  const cart = readUi('components/pos/CartTable.tsx');
  assert.match(cart, /data-hold-drag-ok=""[\s\S]*?data-pos-mobile-row-edit=""/);
  assert.doesNotMatch(cart, /data-testid="pos-mobile-cart-row"[\s\S]*?role="button"/);
  assert.doesNotMatch(cart, /bg-blue-50|text-blue-700/);
  assert.doesNotMatch(cart, /dark:bg-teal-950|dark:text-teal-200/);
  assert.doesNotMatch(cart, /rgba\(15,\s*23,\s*42/);
  assert.match(cart, /handleCloseEditSheet = useCallback/);
  assert.match(cart, /bg-info-bg text-info/);
  assert.match(cart, /hisabiq-pos-stepper-btn/);
  assert.match(cart, /hisabiq-pos-pressable/);
  assert.match(cart, /data-pos-just-added=/);
  assert.match(cart, /data-cart-scroll-right=/);
  assert.match(cart, /data-pos-cart-scroll-cue=""/);
  assert.match(cart, /32px\]/);
  assert.match(cart, /sababDuration/);
});

test('PosLineEditSheet and PosCheckoutSheet use sababMotion tokens, semantic scrim/shadow tokens, stable focus trap/return, semantic info tokens, and badge pop', () => {
  for (const rel of ['components/pos/PosLineEditSheet.tsx', 'components/pos/PosCheckoutSheet.tsx']) {
    const src = readUi(rel);
    assert.match(src, /from '\.\.\/\.\.\/motion\/sababMotion'/);
    assert.doesNotMatch(src, /bg-ink-900\/45/);
    assert.doesNotMatch(src, /dark:bg-ink-700/);
    assert.doesNotMatch(src, /bg-black\/50/);
    assert.match(src, /bg-\[var\(--scrim-bg\)\]/);
    assert.match(src, /previousActive|openerRef/);
    assert.match(src, /onCloseRef|onOpenChangeRef/);
    assert.match(src, /event\.key === 'Tab'/);
    assert.match(src, /hisabiq-pos-pressable/);
  }
  const edit = readUi('components/pos/PosLineEditSheet.tsx');
  assert.doesNotMatch(edit, /bg-blue-50|text-blue-700|border-blue-200|dark:bg-teal-950/);
  assert.match(edit, /bg-info-bg text-info/);
  assert.match(edit, /hisabiq-pos-stepper-btn/);

  const checkoutSheet = readUi('components/pos/PosCheckoutSheet.tsx');
  assert.match(checkoutSheet, /hisabiq-pos-cta-arrow/);
  assert.match(checkoutSheet, /hisabiq-pos-badge-pop/);
  assert.match(checkoutSheet, /var\(--shadow-rgb\)/);
});

test('CheckoutPanel adds tactile button classes, smooth Framer Motion details accordion, sheetMode header dedupe, 36px delete track, and keeps zero setTimeout', () => {
  const cp = readUi('components/pos/CheckoutPanel.tsx');
  assert.match(cp, /AnimatePresence/);
  assert.match(cp, /useReducedMotion/);
  assert.match(cp, /hisabiq-pos-pressable/);
  assert.match(cp, /!props\.sheetMode && \(/);
  assert.match(cp, /grid-cols-\[92px_minmax\(0,1fr\)_36px\]/);
  assert.match(cp, /data-pos-payment-row=""/);
  assert.doesNotMatch(cp, /dark:bg-ink-100\/5/);
  assert.doesNotMatch(cp, /setTimeout\s*\(/);
});

test('buttonFeedback.css and theme.css guarantee dark-mode contrast and non-inverting shadow/scrim tokens', () => {
  const theme = readUi('theme.css');
  assert.equal((theme.match(/--shadow-rgb:/g) ?? []).length, 2);
  assert.equal((theme.match(/--scrim-bg:/g) ?? []).length, 2);

  const bf = readUi('motion/buttonFeedback.css');
  assert.match(bf, /\[data-hisabiq-feedback="success"\][\s\S]*?color:\s*var\(--inverse-foreground\)/);
  assert.match(bf, /\[data-hisabiq-feedback="error"\][\s\S]*?color:\s*var\(--inverse-foreground\)/);
  assert.doesNotMatch(bf, /rgb\(var\(--color-ink-900\)/);
});

test('Pos.tsx wires Quick Item tactile card animation, ProductCombobox tactile dismiss, and removes dark-mode teal-950/900 wash bugs', () => {
  const pos = readUi('pages/Pos.tsx');
  assert.match(pos, /hisabiq-pos-quick-card/);
  assert.match(pos, /hisabiq-pos-quick-plus/);
  assert.match(pos, /data-pos-header-actions=""/);
  assert.doesNotMatch(pos, /dark:bg-teal-900\/20/);
  assert.match(pos, /line-clamp-2/);

  const combo = readUi('components/pos/ProductCombobox.tsx');
  assert.match(combo, /hisabiq-pos-pressable/);
  assert.match(combo, /min-h-6/);
  assert.match(combo, /data-slot="dialog-content"/);
  assert.match(combo, /<kbd[^>]*hidden[^>]*sm:block/);
});

