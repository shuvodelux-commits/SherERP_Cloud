import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const readUi = (rel) => readFileSync(
  new URL(`../frontend/hisabiq-ui/src/${rel}`, import.meta.url),
  'utf8',
);

test('Wave 15 compact POS module layout: Title Case cart header, snug switchers, invoice-aligned tiles control & plain Total payable', () => {
  const pos = readUi('pages/Pos.tsx');
  assert.match(pos, /data-pos-compact=""/);
  assert.match(pos, /space-y-2\.5/);
  assert.match(pos, /grid-cols-2 gap-1\.5 md:grid-cols-3 xl:grid-cols-4 2xl:grid-cols-5/);
  assert.match(pos, /ProductThumb src=\{p\.image\} size=\{32\}/);
  assert.match(pos, /text-ink-500 xl:flex/);

  const cart = readUi('components/pos/CartTable.tsx');
  assert.match(cart, /px-3\.5 py-1\.5/);
  assert.match(cart, /px-3\.5 py-2\.5/);
  assert.match(cart, /ProductThumb src=\{l\.product\.image\} size=\{28\}/);
  assert.match(cart, /data-pos-joined-price-unit=""/);
  assert.match(cart, /data-pos-tile-qty-readout=""/);
  assert.match(cart, /data-pos-hybrid-unit-label=""/);
  assert.match(cart, /data-pos-cost-peek=""/);
  assert.match(cart, /setTimeout\(\(\) => setRevealedPurchase\(null\), 1500\)/);
  assert.match(cart, /onMouseEnter=\{\(\) => setHoveredPurchase\(l\.key\)\}/);
  assert.match(cart, /absolute left-0 top-1\/2 z-20 -translate-y-1\/2/);
  assert.doesNotMatch(cart, /data-pos-cost-inline=""/);
  assert.doesNotMatch(cart, /absolute right-0 top-full z-30/);
  assert.match(cart, /optionClassName="px-1\.5 text-\[11px\]"/);
  assert.doesNotMatch(cart, /data-cart-header[^>]*uppercase/);

  const tile = readUi('components/pos/TileQuantityControl.tsx');
  assert.match(tile, /flex h-9 w-full min-w-0 items-center gap-1/);
  assert.match(tile, /data-numeric-joined/);
  assert.match(tile, /data-tile-options-trigger=""/);
  assert.match(tile, /FloatingPanel/);
  assert.match(tile, /data-tile-qty-summary/);

  const switcher = readUi('components/layout/AnimatedSegmentedSwitch.tsx');
  assert.match(switcher, /hasCustomPx/);
  assert.match(switcher, /hasCustomText/);
  assert.match(switcher, /inline-flex w-fit shrink-0 justify-self-start/);
  assert.match(switcher, /fullWidth \? 'relative z-\[1\] truncate' : 'relative z-\[1\]'/);

  const checkout = readUi('components/pos/CheckoutPanel.tsx');
  assert.match(checkout, /data-pos-summary-strip=""/);
  assert.match(checkout, /grid grid-cols-3 gap-1\.5 rounded-lg bg-ink-50/);
  assert.match(checkout, /data-pos-payable className="border-y border-primary\/20 bg-primary\/\[0\.08\] px-3 py-2\.5 text-ink"/);
  assert.match(checkout, /AmountInWordsDisplay amount=\{totals\.total\} variant="plain"/);
  assert.match(checkout, /optionClassName="w-8 px-0"/);
  assert.match(checkout, /h-10 w-full gap-2 px-3 text-sm font-semibold/);

  const words = readUi('components/AmountInWordsDisplay.tsx');
  assert.match(words, /plain:\s*\{/);

  const css = readUi('index.css');
  assert.match(css, /grid-template-columns:\s*minmax\(0,\s*1fr\)\s*332px;/);
  assert.match(css, /44px minmax\(120px, 1fr\) var\(--cart-quantity-width, 144px\) 96px/);
  assert.match(css, /44px minmax\(130px, 1fr\) var\(--cart-quantity-width, 150px\) 96px/);
  assert.match(css, /\[data-cart-kind="sale"\]:has\(\[data-tile-qty-control\]\)\s*\{\s*--cart-quantity-width:\s*224px;\s*\}/);
  assert.match(css, /padding-top:\s*6px;\s*padding-bottom:\s*6px;/);
});
