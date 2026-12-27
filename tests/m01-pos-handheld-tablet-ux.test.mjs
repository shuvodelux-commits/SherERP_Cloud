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
  assert.match(checkoutSheet, /data-testid="pos-mobile-warning-btn"/);
  assert.doesNotMatch(checkoutSheet, /<span[^>]*>\s*<AlertTriangle[\s\S]*?Check cart/);
});

test('CartTable wires handheld compact cards + Framer Motion Reorder drag + line edit sheet while preserving desktop/tablet table', () => {
  const cart = readUi('components/pos/CartTable.tsx');
  assert.match(cart, /Reorder/);
  assert.match(cart, /useDragControls/);
  assert.match(cart, /PosLineEditSheet/);
  assert.match(cart, /data-testid="pos-mobile-cart-row"/);
  assert.match(cart, /data-testid="pos-mobile-add-row"/);
  // Desktop table contracts stay intact
  assert.match(cart, /data-testid="pos-cart-row"/);
  assert.match(cart, /data-testid="pos-add-row"/);
});

test('Pos.tsx wires 2-tab handheld workspace, PosCheckoutSheet Pay Bar, + New product, and suppresses empty-cart red validation error', () => {
  const pos = readUi('pages/Pos.tsx');
  assert.match(pos, /PosCheckoutSheet/);
  assert.match(pos, /data-testid="pos-tab-cart"/);
  assert.match(pos, /data-testid="pos-tab-checkout"/);
  assert.match(pos, /data-testid="pos-mobile-checkout-tab"/);
  assert.match(pos, /data-testid="pos-new-product-btn"/);
  assert.match(pos, /AddProductDialog/);
  assert.match(pos, /persistSherErpProductCreate/);
  assert.match(pos, /createPreviewProduct/);
  assert.match(pos, /findFirstPosCheckoutProblem/);
  assert.match(pos, /cart\.lines\.length\s*===\s*0\s*\?\s*''/);
  assert.match(pos, /pb-24 md:pb-0/);
});

test('index.css restores stacked Tablet (768px-1055px) Cart-over-Checkout layout, 1056px+ 2-column Desktop split, and full Desktop/Tablet add-row columns with zero scroll cue', () => {
  const css = readUi('index.css');
  // Tablet must NOT split into 2 narrow columns at 680px/900px (Cart stays full width above Checkout)
  assert.doesNotMatch(css, /@container pos-screen \(min-width:\s*680px\)/);
  assert.doesNotMatch(css, /@container pos-screen \(min-width:\s*900px\)/);
  // Wide desktop keeps exact 1056px+ 332px checkout split
  assert.match(css, /@container pos-screen \(min-width:\s*1056px\)/);
  assert.match(css, /grid-template-columns:\s*minmax\(0,\s*1fr\)\s*332px;/);
  // Desktop/Tablet inline add row preserves Qty | Unit | Price | Total columns (does not hide cols 3-6)
  assert.doesNotMatch(css, /\[data-cart-kind="sale"\]\s*\[data-cart-add\]\s*>\s*:nth-child\(2\)\s*\{[^}]*grid-column:\s*2\s*\/\s*6/);
  // Compact min-width so both 768px tablet and 1440px desktop fit with zero horizontal scrollbar
  assert.match(css, /min-width:\s*calc\(540px \+ var\(--cart-quantity-width, 144px\)\)\s*!important;/);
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

test('index.css aligns bare .hisabiq-button transform transition, keeps full row-4 placeholders, fixes drag-handle >=24px, and boosts dark segmented thumb', () => {
  const css = readUi('index.css');
  assert.match(css, /\.hisabiq-button\s*\{[^}]*transform\s+var\(--duration-fast\)\s+var\(--ease-enter\)/);
  assert.doesNotMatch(css, /\[data-cart-add\]\s*>\s*:nth-child\(6\)\s*\{\s*display:\s*none;\s*\}/);
  assert.match(css, /\[data-testid="pos-drag-handle"\]\s*\{\s*width:\s*24px;/);
  assert.match(css, /\.dark\s+\[data-sabab-segmented-thumb\]/);
});

test('CartTable wires non-nested semantic edit buttons, semantic info tokens, tactile buttons, row-added highlight, and removes tablet scroll-right cue', () => {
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
  assert.doesNotMatch(cart, /data-pos-cart-scroll-cue/);
  assert.doesNotMatch(cart, /Scroll table right for Price & Total/);
  assert.match(cart, /data-cart-motion=/);
});

test('PosLineEditSheet and PosCheckoutSheet use sababMotion tokens, semantic scrim/shadow tokens, stable focus trap/return, semantic info tokens, and badge pop', () => {
  for (const rel of ['components/pos/PosLineEditSheet.tsx', 'components/pos/PosCheckoutSheet.tsx']) {
    const src = readUi(rel);
    assert.match(src, /from '\.\.\/\.\.\/motion\/sababMotion'/);
    assert.doesNotMatch(src, /bg-ink-900\/45/);
    assert.doesNotMatch(src, /dark:bg-ink-700/);
    assert.doesNotMatch(src, /bg-black\/50/);
    assert.match(src, /hisabiq-pos-pressable/);
  }
  const edit = readUi('components/pos/PosLineEditSheet.tsx');
  assert.match(edit, /bg-\[var\(--scrim-bg\)\]/);
  assert.match(edit, /previousActive|openerRef/);
  assert.match(edit, /onCloseRef|onOpenChangeRef/);
  assert.match(edit, /event\.key === 'Tab'/);
  assert.doesNotMatch(edit, /bg-blue-50|text-blue-700|border-blue-200|dark:bg-teal-950/);
  assert.match(edit, /bg-info-bg text-info/);
  assert.match(edit, /hisabiq-pos-stepper-btn/);

  const checkoutSheet = readUi('components/pos/PosCheckoutSheet.tsx');
  assert.match(checkoutSheet, /hisabiq-pos-cta-arrow/);
  assert.match(checkoutSheet, /hisabiq-pos-badge-pop/);
  assert.match(checkoutSheet, /var\(--shadow-rgb\)/);
});

test('CheckoutPanel adds tactile button classes, smooth Framer Motion details accordion, sheetMode header dedupe, 36px delete track, KISS Draft button, clickable warning, and keeps payment UI untouched + zero setTimeout', () => {
  const cp = readUi('components/pos/CheckoutPanel.tsx');
  assert.match(cp, /AnimatePresence/);
  assert.match(cp, /useReducedMotion/);
  assert.match(cp, /hisabiq-pos-pressable/);
  assert.match(cp, /!props\.sheetMode && \(/);
  assert.match(cp, /grid-cols-\[92px_minmax\(0,1fr\)_36px\]/);
  assert.match(cp, /data-pos-payment-row=""/);
  assert.match(cp, /data-testid="pos-save-draft-btn"/);
  assert.match(cp, /data-testid="pos-checkout-warning-btn"/);
  assert.match(cp, /data-testid="pos-checkout-back-to-cart"/);
  // Keep original Payment section untouched (FormSelect method/account + exact + quick-cash + summary strip)
  assert.match(cp, /Payment method \$\{index\+1\}/);
  assert.match(cp, /Payment account \$\{index\+1\}/);
  assert.match(cp, /data-pos-summary-strip=""/);
  assert.match(cp, /word\("exact"\)/);
  assert.match(cp, /word\("remaining"\)/);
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

test('Pos.tsx wires Quick Item tactile card animation, ProductCombobox tactile dismiss + viaKeyboard + onCreate, and removes dark-mode teal-950/900 wash bugs', () => {
  const pos = readUi('pages/Pos.tsx');
  assert.match(pos, /hisabiq-pos-quick-card/);
  assert.match(pos, /hisabiq-pos-quick-plus/);
  assert.match(pos, /data-pos-header-actions=""/);
  assert.doesNotMatch(pos, /dark:bg-teal-900\/20/);
  assert.match(pos, /line-clamp-2/);
  assert.match(pos, /lastAddedViaKeyboard/);
  assert.match(pos, /e\.key === 'Enter'/);

  const combo = readUi('components/pos/ProductCombobox.tsx');
  assert.match(combo, /hisabiq-pos-pressable/);
  assert.match(combo, /min-h-6/);
  assert.match(combo, /data-slot="dialog-content"/);
  assert.match(combo, /<kbd[^>]*hidden[^>]*sm:block/);
  assert.match(combo, /viaKeyboard/);
  assert.match(combo, /choose\(results\[active\],\s*true\)/);
});

test('validatePosCheckout and findFirstPosCheckoutProblem accept valid tile lines (Sqft/Box/Pcs) and pinpoint invalid lines', async () => {
  const { computeTileLine } = await import('../frontend/hisabiq-ui/src/utils/tileMath.ts');
  const validation = await import('../frontend/hisabiq-ui/src/utils/posCheckoutValidation.ts');
  assert.equal(typeof validation.findFirstPosCheckoutProblem, 'function', 'findFirstPosCheckoutProblem must be exported');

  const spec = {
    enabled: true,
    length: '24',
    width: '24',
    dimensionUnit: 'in',
    piecesPerBox: 4,
    boxUnitName: 'Box',
    coveragePolicy: 'nominal',
    defaultFulfillment: 'loose',
    sellingPricingUnit: 'Sqft',
    sellingSqftPrice: 85,
    sellingSqftPricePaisa: 8500,
  };
  const tileProduct = {
    id: 'tl-p1',
    name: '24x24" Mirror Polish Floor Tile',
    unit: 'Pcs',
    sellPrice: 340,
    purchasePrice: 280,
    stock: 320,
    minStock: 40,
    category: 'Floor Tiles',
    active: true,
    tileSpec: spec,
  };
  const baseDraft = {
    discount: '',
    discountMode: 'amount',
    payments: [{ id: 'p-1', method: 'Cash', account: 'Cash counter', amount: '1360' }],
    total: 1360,
    availableCredit: 0,
  };

  for (const unit of ['Sqft', 'Box', 'Pcs']) {
    const req = { mode: 'area', requestedSqft: '16', wastagePct: '0', fulfillment: 'loose', pricingUnit: unit, unitRate: unit === 'Sqft' ? 85 : unit === 'Box' ? 1360 : 340 };
    const snap = computeTileLine(spec, req, req.unitRate);
    assert.ok(snap && snap.pieces === 4, `Expected valid tile snapshot for ${unit}`);
    const issue = validation.validatePosCheckout({
      ...baseDraft,
      lines: [{ key: 'k-tile', product: tileProduct, qty: String(snap.pieces), secondaryQty: '', unit, price: String(req.unitRate), tileRequest: req, tileSnapshot: snap }],
    });
    assert.equal(issue, null, `Valid tile line priced in ${unit} must NOT fail checkout validation`);
  }

  // Invalid tile line (missing snapshot & request) returns quantity on unit tab
  const badTile = validation.findFirstPosCheckoutProblem({
    ...baseDraft,
    lines: [{ key: 'k-bad-tile', product: tileProduct, qty: '0', secondaryQty: '', unit: 'Sqft', price: '85' }],
  });
  assert.deepEqual(badTile, { issue: 'quantity', lineKey: 'k-bad-tile', productName: tileProduct.name, tab: 'unit' });

  // Standard product with qty 0 returns quantity on price tab
  const stdProduct = { id: 'p-std', name: 'LED Bulb 12W', unit: 'Pcs', sellPrice: 220, purchasePrice: 150, stock: 20, minStock: 5, category: 'Lighting', active: true };
  const badQty = validation.findFirstPosCheckoutProblem({
    ...baseDraft,
    lines: [{ key: 'k-std', product: stdProduct, qty: '0', secondaryQty: '', unit: 'Pcs', price: '220' }],
  });
  assert.deepEqual(badQty, { issue: 'quantity', lineKey: 'k-std', productName: 'LED Bulb 12W', tab: 'price' });

  // Invalid price returns price on price tab
  const badPrice = validation.findFirstPosCheckoutProblem({
    ...baseDraft,
    lines: [{ key: 'k-price', product: stdProduct, qty: '2', secondaryQty: '', unit: 'Pcs', price: 'abc' }],
  });
  assert.deepEqual(badPrice, { issue: 'price', lineKey: 'k-price', productName: 'LED Bulb 12W', tab: 'price' });
});

test('usePosCart merges duplicate tile products and derives tile unit prices without resolveLotSalePrice clobber', () => {
  const hook = readUi('hooks/usePosCart.ts');
  assert.match(hook, /l\.product\.tileSpec\?\.enabled[\s\S]*?deriveTileUnitPrice/);
  assert.match(hook, /if\s*\(patch\.unit\s*&&\s*patch\.unit\s*!==\s*l\.unit\s*&&\s*!l\.product\.tileSpec\?\.enabled\)/);
  assert.match(hook, /l\.product\.id\s*===\s*product\.id\s*&&\s*Boolean\(l\.product\.tileSpec\?\.enabled\)/);
});

test('NumericInput, index.css, TileQuantityControl, and quantity inputs support always-visible steppers and hover mouse wheel', () => {
  const num = readUi('components/NumericInput.tsx');
  assert.match(num, /alwaysShowStepper\?:\s*boolean/);
  assert.match(num, /wheelOnHover\?:\s*boolean/);
  assert.match(num, /data-always-stepper=/);
  assert.match(num, /hoveredRef/);
  assert.match(num, /addEventListener\('wheel',\s*wheel,\s*\{\s*passive:\s*false\s*\}\)/);

  const css = readUi('index.css');
  assert.match(css, /\[data-numeric-input\]\[data-always-stepper="true"\]\s*>\s*\[data-number-stepper\]/);

  const tile = readUi('components/pos/TileQuantityControl.tsx');
  assert.match(tile, /inlineOptions\?:\s*boolean/);
  assert.match(tile, /alwaysShowStepper\?:\s*boolean/);
  assert.match(tile, /wheelOnHover\?:\s*boolean/);
  assert.match(tile, /NumericInput/);

  const compound = readUi('components/transactions/CompoundQuantityInput.tsx');
  assert.match(compound, /alwaysShowStepper\?:\s*boolean/);
  assert.match(compound, /wheelOnHover\?:\s*boolean/);

  const multi = readUi('components/transactions/MultiUnitQuantityInput.tsx');
  assert.match(multi, /alwaysShowStepper\?:\s*boolean/);
  assert.match(multi, /wheelOnHover\?:\s*boolean/);
});

test('PosLineEditSheet renders Photo-4 docked bottom tabbed editor with inline Tile options and CartTable wires editable mobile qty + editing highlight', () => {
  const sheet = readUi('components/pos/PosLineEditSheet.tsx');
  assert.match(sheet, /max-h-\[64dvh\]/);
  assert.match(sheet, /initialTab\?:\s*PosEditTab/);
  assert.match(sheet, /data-testid="pos-edit-tab-price"/);
  assert.match(sheet, /data-testid="pos-edit-tab-unit"/);
  assert.match(sheet, /data-testid="pos-edit-tab-serial"/);
  assert.match(sheet, /<TileQuantityControl[\s\S]*?inlineOptions/);
  assert.match(sheet, /alwaysShowStepper/);
  assert.match(sheet, /wheelOnHover/);
  assert.match(sheet, /Move item up/);
  assert.match(sheet, /Move item down/);
  assert.match(sheet, /key="pos-line-edit-overlay"/);
  assert.match(sheet, /pointerEvents:\s*closing\s*\?\s*'none'/);

  const cart = readUi('components/pos/CartTable.tsx');
  assert.match(cart, /data-testid="pos-mobile-qty-input"/);
  assert.match(cart, /data-editing=/);
  assert.match(cart, /data-error-line=/);
  assert.match(cart, /onCreate=\{onCreateProduct\}/);
  assert.match(cart, /lastAddedViaKeyboard/);
});

test('Mobile cart uses compact 2-line info-rich cards with live stock badge, zero dead min-h-6 gap, and no Bangla name', () => {
  const cart = readUi('components/pos/CartTable.tsx');
  const mobileStart = cart.indexOf('data-pos-mobile-cart=""');
  const desktopStart = cart.indexOf('<div data-cart-header');
  assert.ok(mobileStart > 0 && desktopStart > mobileStart);
  const mobileBlock = cart.slice(mobileStart, desktopStart);

  assert.match(mobileBlock, /data-pos-mobile-stock=""/);
  assert.match(mobileBlock, /data-pos-mobile-row-meta=""/);
  assert.doesNotMatch(mobileBlock, /min-h-6\s+w-full/);
  assert.doesNotMatch(mobileBlock, /min-h-6\s+min-w-0/);
  assert.doesNotMatch(mobileBlock, /l\.product\.nameBn/);
});

test('All screen sizes (Desktop, Tablet, Mobile) restore previous Framer Motion Reorder.Group floating-shadow drag animation without teal border ring', () => {
  const cart = readUi('components/pos/CartTable.tsx');
  assert.match(cart, /<Reorder\.Group/);
  assert.match(cart, /<Reorder\.Item/);
  assert.match(cart, /SortableCartRow/);
  assert.match(cart, /SortableMobileCartRow/);
  assert.match(cart, /whileDrag=\{\{\s*zIndex:\s*20,\s*boxShadow:\s*'0 4px 16px rgb\(var\(--shadow-rgb\) \/ 0\.13\)'\s*\}\}/);
  assert.doesNotMatch(cart, /ring-2 ring-inset ring-teal-500/, 'Must not render bordered teal ring during drag');
});

test('Both POS mobile tabs and PosLineEditSheet tabs use HisabIQ MotionTabList + MotionTabIndicator underline strip', () => {
  const pos = readUi('pages/Pos.tsx');
  assert.match(pos, /import\s*\{\s*MotionTabList,\s*MotionTabIndicator\s*\}\s*from\s*'\.\.\/motion\/MotionTabList'/);
  assert.match(pos, /<MotionTabList[\s\S]*?data-testid="pos-mobile-tabs"/);
  assert.match(pos, /<MotionTabIndicator\s+active=\{mobileTab\s*===\s*'cart'\}/);
  assert.match(pos, /<MotionTabIndicator\s+active=\{mobileTab\s*===\s*'checkout'\}/);
  // No filled teal pill box on the mobile tabs bar
  const tabsStart = pos.indexOf('data-testid="pos-mobile-tabs"');
  const tabsEnd = pos.indexOf('</MotionTabList>', tabsStart);
  assert.ok(tabsStart > 0 && tabsEnd > tabsStart);
  assert.doesNotMatch(pos.slice(tabsStart, tabsEnd), /bg-primary text-primary-foreground/);

  const sheet = readUi('components/pos/PosLineEditSheet.tsx');
  assert.match(sheet, /import\s*\{\s*MotionTabList,\s*MotionTabIndicator\s*\}\s*from\s*'\.\.\/\.\.\/motion\/MotionTabList'/);
  assert.match(sheet, /<MotionTabList[\s\S]*?aria-label=\{text\('Edit item sections'/);
  assert.match(sheet, /<MotionTabIndicator\s+active=\{effectiveTab\s*===\s*'price'\}/);
  assert.match(sheet, /<MotionTabIndicator\s+active=\{effectiveTab\s*===\s*'unit'\}/);
  assert.match(sheet, /<MotionTabIndicator\s+active=\{effectiveTab\s*===\s*'serial'\}/);
  assert.doesNotMatch(sheet, /border-b-2/);
});

test('Sale Complete modal uses ScaledDocumentPreview, compact 2-row action bar, and populated receipt dateTime', () => {
  const pos = readUi('pages/Pos.tsx');
  assert.ok(existsSync(uiUrl('components/brand/ScaledDocumentPreview.tsx')), 'ScaledDocumentPreview.tsx must exist');
  assert.match(pos, /<ScaledDocumentPreview>/);
  assert.match(pos, /data-testid="pos-completed-actions"/);
  assert.match(pos, /data-testid="pos-completed-print-row"/);
  assert.match(pos, /data-testid="pos-completed-workflow-row"/);
  assert.match(pos, /dateTime:\s*/);
});

test('A4 Invoice renderer enforces non-empty date, fixed colgroup/nowrap numeric columns, single-line signatures, and clean printMode width', () => {
  const adapter = readUi('documents/InvoiceDocument.tsx');
  assert.match(adapter, /currentReceiptDateTime/);

  const doc = readUi('settings/magic/invoice/InvoiceDocument.tsx');
  assert.match(doc, /<colgroup>/);
  assert.match(doc, /data-invoice-col=/);
  assert.match(doc, /whitespace-nowrap/);
  assert.match(doc, /min-w-\[200px\]/);
  assert.match(doc, /break-inside-avoid/);
  assert.match(doc, /printMode\s*\?\s*\{\s*width:\s*'100%'/);

  const printReceipt = readUi('components/brand/printReceipt.tsx');
  const sharedCssLine = printReceipt.slice(
    printReceipt.indexOf('const css = design'),
    printReceipt.indexOf('const docLang ='),
  );
  assert.doesNotMatch(sharedCssLine, /overflow-wrap:anywhere/, 'A4/Pad shared CSS must not force mid-word breaks');
  assert.match(printReceipt, /data-invoice-paper="a4"/);
  assert.match(printReceipt, /data-invoice-col="rate"/);
});
