import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const readUi = (rel) => readFileSync(
  new URL(`../frontend/hisabiq-ui/src/${rel}`, import.meta.url),
  'utf8',
);

test('Wave 14 side-by-side PageHeader & one-line table toolbars across all ERP modules', () => {
  // 1. PageHeader keeps module title/description on the left and actions side-by-side on the right
  const pageHeader = readUi('components/PageHeader.tsx');
  assert.match(pageHeader, /data-erp-page-header=""/);
  assert.match(pageHeader, /sm:flex-row sm:items-center sm:justify-between/);
  assert.match(pageHeader, /min-w-0 flex-1/);
  assert.match(pageHeader, /data-erp-page-header-actions=""/);

  // 2. AnimatedAdvancedFilters supports collapsibleOnDesktop so desktop toolbars stay 1 line
  const adv = readUi('components/layout/AnimatedAdvancedFilters.tsx');
  assert.match(adv, /collapsibleOnDesktop\s*=\s*false/);
  assert.match(adv, /collapsibleOnDesktop \? open : \(desktop \|\| open\)/);

  // 3. SalesWideToolbar (Sales, Quotations, OnlineSales) stays 1 line at rest on all viewports
  const salesToolbar = readUi('components/sales/SalesWideToolbar.tsx');
  assert.match(salesToolbar, /data-erp-one-line-toolbar=""/);
  assert.doesNotMatch(salesToolbar, /border-t border-border pt-2 lg:flex/);
  assert.doesNotMatch(salesToolbar, /lg:hidden/);

  // 4. Expenses, Daybook, AuditLedger, Finance, Warranty, Products all expose one-line toolbars
  const modules = [
    'pages/Products.tsx',
    'pages/Expenses.tsx',
    'pages/Finance.tsx',
    'pages/Warranty.tsx',
    'components/daybook/DaybookFilters.tsx',
    'components/audit/AuditFilters.tsx',
  ];
  for (const file of modules) {
    const src = readUi(file);
    assert.match(src, /data-erp-one-line-toolbar=""/, `${file} must use one-line table toolbar`);
  }

  // 5. Daybook, Expenses, and AuditLedger keep advanced filters collapsed on desktop until toggled
  assert.match(readUi('components/daybook/DaybookFilters.tsx'), /collapsibleOnDesktop/);
  assert.match(readUi('pages/Expenses.tsx'), /collapsibleOnDesktop/);
  assert.doesNotMatch(readUi('components/audit/AuditFilters.tsx'), /lg:grid xl:grid-cols-7/);
});
