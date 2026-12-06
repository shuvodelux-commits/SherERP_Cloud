import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

function readUi(relPath) {
  return readFileSync(new URL(`../frontend/hisabiq-ui/src/${relPath}`, import.meta.url), 'utf8');
}

test('Wave 2 forms wire useActionFeedback and Button feedbackState across POS, Sales, and Products', () => {
  const pos = readUi('pages/Pos.tsx');
  assert.match(pos, /import\s+\{\s*useActionFeedback\s*\}\s+from\s+['"]\.\.\/hooks\/useActionFeedback['"]/);
  assert.match(pos, /completeFeedbackState=\{completeFeedbackState\}/);
  assert.match(pos, /saveFeedbackState=\{draftFeedbackState\}/);
  assert.match(pos, /flashedSaleId:\s*sourceInvoice\?\.id/);

  const checkoutPanel = readUi('components/pos/CheckoutPanel.tsx');
  assert.match(checkoutPanel, /feedbackState=\{props\.completeFeedbackState\}/);
  assert.match(checkoutPanel, /workingLabel=/);
  assert.match(checkoutPanel, /successLabel=/);

  const draftsMenu = readUi('components/pos/DraftsMenu.tsx');
  assert.match(draftsMenu, /feedbackState=\{saveFeedbackState\}/);

  const sales = readUi('pages/Sales.tsx');
  assert.match(sales, /import\s+\{\s*useActionFeedback\s*\}\s+from\s+['"]\.\.\/hooks\/useActionFeedback['"]/);
  assert.match(sales, /feedbackState=\{saveFeedbackState\}/);

  const productFormHook = readUi('components/products/form/useAddProductForm.ts');
  assert.match(productFormHook, /import\s+\{\s*useActionFeedback\s*\}\s+from\s+['"]\.\.\/\.\.\/\.\.\/hooks\/useActionFeedback['"]/);
  assert.match(productFormHook, /saveFeedbackState/);

  const productActionBar = readUi('components/products/form/ActionBar.tsx');
  assert.match(productActionBar, /feedbackState=\{saveFeedbackState\}/);
});

test('Wave 2 tables and responsive records wire useRowFlash / rowFlashProps across Sales and Products', () => {
  const sales = readUi('pages/Sales.tsx');
  assert.match(sales, /import\s+\{\s*useRowFlash\s*\}\s+from\s+['"]\.\.\/hooks\/useRowFlash['"]/);
  assert.match(sales, /\{\.\.\.rowProps\(invoice\.id\)\}/);
  assert.match(sales, /flashed=\{isFlashed\(invoice\.id\)\}/);
  assert.match(sales, /flashRow\(flashedSaleId\)/);
  assert.match(sales, /flashRow\(invoice\.id\)/);

  const salesMobile = readUi('components/sales/SalesMobileLayout.tsx');
  assert.match(salesMobile, /import\s+\{\s*rowFlashProps\s*\}\s+from\s+['"]\.\.\/\.\.\/hooks\/useRowFlash['"]/);
  assert.match(salesMobile, /\{\.\.\.rowFlashProps\(flashed\)\}/);

  const products = readUi('pages/Products.tsx');
  assert.match(products, /import\s+\{\s*useRowFlash\s*\}\s+from\s+['"]\.\.\/hooks\/useRowFlash['"]/);
  assert.match(products, /\{\.\.\.rowProps\(p\.id\)\}/);
  assert.match(products, /flashRow\(product\.id\)/);
  assert.match(products, /flashRow\(adjustProduct\.id\)/);
});

test('Wave 2 touched UI components do not gate saves with artificial setTimeout delays', () => {
  const files = [
    'components/pos/CheckoutPanel.tsx',
    'components/pos/DraftsMenu.tsx',
    'components/sales/SalesMobileLayout.tsx',
    'components/products/form/ActionBar.tsx',
    'pages/Sales.tsx',
    'pages/Products.tsx',
  ];
  for (const file of files) {
    const src = readUi(file);
    assert.doesNotMatch(src, /setTimeout\s*\(/, `${file} should delegate feedback timers to useActionFeedback/useRowFlash`);
  }
});
