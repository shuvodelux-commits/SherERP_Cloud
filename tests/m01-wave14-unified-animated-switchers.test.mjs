import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const readUi = (rel) => readFileSync(
  new URL(`../frontend/hisabiq-ui/src/${rel}`, import.meta.url),
  'utf8',
);

test('Wave 14 unified animated segmented switchers: spring-gliding inverse thumb across all ERP modules', () => {
  // 1. Shared AnimatedSegmentedSwitch uses card shell, border, inverse spring thumb, and inverse-foreground text
  const switcher = readUi('components/layout/AnimatedSegmentedSwitch.tsx');
  assert.match(switcher, /data-sabab-segmented=""/);
  assert.match(switcher, /data-sabab-segmented-thumb=""/);
  assert.match(switcher, /bg-inverse/);
  assert.match(switcher, /text-inverse-foreground/);
  assert.match(switcher, /stiffness:\s*520,\s*damping:\s*38,\s*mass:\s*0\.7/);

  // 2. SegmentedControl & Invoice Studio Segmented share the exact same inverse spring design
  const productSeg = readUi('components/products/fields/SegmentedControl.tsx');
  assert.match(productSeg, /data-sabab-segmented=""/);
  assert.match(productSeg, /bg-inverse/);
  assert.match(productSeg, /text-inverse-foreground/);
  assert.doesNotMatch(productSeg, /bg-ink-100 p-1/);

  const invoiceSeg = readUi('settings/magic/invoice/Ui.tsx');
  assert.match(invoiceSeg, /data-sabab-segmented=""/);
  assert.match(invoiceSeg, /bg-inverse/);
  assert.match(invoiceSeg, /text-inverse-foreground/);
  assert.match(invoiceSeg, /stiffness:520,damping:38,mass:0\.7/);

  // 3. Every ERP switcher surface adopts AnimatedSegmentedSwitch
  const adoptedFiles = [
    'pages/Daybook.tsx',
    'pages/AuditLedger.tsx',
    'pages/Accounts.tsx',
    'components/accounts/StatementsView.tsx',
    'components/layout/CashSessionDialog.tsx',
    'components/pos/CheckoutPanel.tsx',
    'components/pos/CartTable.tsx',
    'components/pos/TileQuantityControl.tsx',
    'components/purchases/PurchasePaymentPanel.tsx',
    'components/purchases/PurchaseCart.tsx',
    'components/transactions/TransactionCartEditor.tsx',
    'components/products/BundleEditor.tsx',
  ];
  for (const file of adoptedFiles) {
    const src = readUi(file);
    assert.match(src, /<AnimatedSegmentedSwitch/, `${file} must render AnimatedSegmentedSwitch`);
    assert.doesNotMatch(src, /bg-ink-50 p-0\.5/, `${file} must not keep legacy bg-ink-50 p-0.5 switcher`);
  }
});
