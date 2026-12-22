// M13-MOD2b RED/GREEN TDD suite: direct zero-shim strict TypeScript migration
// for the 15 active Reports, Dashboard, Settings, and MVP POS projection modules under src/modules/.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { auditMigratedM03GasRuntime } from '../scripts/audit-m03-forbidden-gas-runtime.mjs';
import * as reportDateRangeTs from '../src/modules/report-date-range.ts';
import * as reportsBootstrapTs from '../src/modules/reports-bootstrap-read.ts';
import * as salesReportTs from '../src/modules/sales-report-read.ts';
import * as purchaseReportTs from '../src/modules/purchase-report-read.ts';
import * as stockReportTs from '../src/modules/stock-report-read.ts';
import * as cashBankReportTs from '../src/modules/cash-bank-report-read.ts';
import * as profitReportTs from '../src/modules/profit-report-read.ts';
import * as balanceSheetReportTs from '../src/modules/balance-sheet-report-read.ts';
import * as dashboardContractTs from '../src/modules/dashboard-contract.ts';
import * as dashboardDailyActivityTs from '../src/modules/dashboard-daily-activity.ts';
import * as dashboardDueStockTs from '../src/modules/dashboard-due-stock.ts';
import * as settingsInvoiceBootstrapTs from '../src/modules/settings-invoice-bootstrap-read.ts';
import * as settingsUpdatePreflightTs from '../src/modules/settings-update-preflight.ts';
import * as mvpPosSaleIntentTs from '../src/modules/mvp-pos-v2-sale-intent.ts';
import * as salesManagementListTs from '../src/modules/sales-management-list-read.ts';

const ROOT = fileURLToPath(new URL('../', import.meta.url));

function readRepoFile(relPath) {
  return readFileSync(join(ROOT, relPath), 'utf8');
}

async function collectBackendTsFiles(dir, out = []) {
  const entries = (await readdir(dir, { withFileTypes: true }))
    .sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    const abs = join(dir, entry.name);
    if (entry.isDirectory()) {
      await collectBackendTsFiles(abs, out);
    } else if (entry.isFile() && entry.name.endsWith('.ts') && !entry.name.endsWith('.d.ts')) {
      out.push('src/' + relative(join(ROOT, 'src'), abs).split(sep).join('/'));
    }
  }
  return out;
}

const MOD2B_MODULES = [
  ['src/modules/report-date-range', reportDateRangeTs, ['dateInReportRange', 'normalizeReportRange', 'reportDefaultRange']],
  ['src/modules/reports-bootstrap-read', reportsBootstrapTs, ['projectReportsBootstrap']],
  ['src/modules/sales-report-read', salesReportTs, ['projectSalesReport']],
  ['src/modules/purchase-report-read', purchaseReportTs, ['projectPurchaseReport']],
  ['src/modules/stock-report-read', stockReportTs, ['projectStockReport']],
  ['src/modules/cash-bank-report-read', cashBankReportTs, ['projectCashBankReport']],
  ['src/modules/profit-report-read', profitReportTs, ['projectProfitReport']],
  ['src/modules/balance-sheet-report-read', balanceSheetReportTs, ['projectBalanceSheetReport']],
  ['src/modules/dashboard-contract', dashboardContractTs, ['projectDashboardStats']],
  ['src/modules/dashboard-daily-activity', dashboardDailyActivityTs, ['projectDashboardDailyActivity']],
  ['src/modules/dashboard-due-stock', dashboardDueStockTs, ['projectDashboardDueStock']],
  ['src/modules/settings-invoice-bootstrap-read', settingsInvoiceBootstrapTs, ['projectInvoiceDesignBootstrap', 'projectSettingsBootstrap']],
  ['src/modules/settings-update-preflight', settingsUpdatePreflightTs, ['planSettingsUpdate']],
  ['src/modules/mvp-pos-v2-sale-intent', mvpPosSaleIntentTs, ['normalizeMvpPosV2SaleIntent']],
  ['src/modules/sales-management-list-read', salesManagementListTs, ['projectSalesManagementList']],
];

test('M13-MOD2b RED/GREEN: tsconfig.json includes all 15 Reports, Dashboard, Settings, and POS projection modules', () => {
  const tsconfig = JSON.parse(readRepoFile('tsconfig.json'));
  assert.ok(Array.isArray(tsconfig.include));
  for (const [basePath] of MOD2B_MODULES) {
    const pattern = `${basePath}.ts`;
    assert.ok(
      tsconfig.include.includes(pattern),
      `tsconfig.json include must contain "${pattern}"`,
    );
  }
});

test('M13-MOD2b RED/GREEN: all 15 MOD2b modules are migrated directly to strict erasable .ts with zero legacy .js files', () => {
  for (const [basePath, tsMod, expectedExports] of MOD2B_MODULES) {
    assert.equal(existsSync(join(ROOT, `${basePath}.ts`)), true, `Missing migrated ${basePath}.ts`);
    assert.equal(existsSync(join(ROOT, `${basePath}.js`)), false, `Legacy ${basePath}.js must be removed`);
    assert.deepEqual(Object.keys(tsMod).sort(), expectedExports.slice().sort());
  }
});

test('M13-MOD2b RED/GREEN: all 15 migrated MOD2b .ts modules preserve exact fail-closed runtime contracts under Node 22 strip-types', () => {
  const TODAY = '2026-12-22';

  // 1. report-date-range.ts
  assert.deepEqual(reportDateRangeTs.reportDefaultRange(TODAY), {
    defaultFrom: '2026-12-01',
    defaultTo: '2026-12-22',
  });
  assert.deepEqual(reportDateRangeTs.normalizeReportRange({}, TODAY), {
    from: '2026-12-01',
    to: '2026-12-22',
  });
  assert.equal(reportDateRangeTs.dateInReportRange('2026-12-10', { from: '2026-12-01', to: '2026-12-22' }), true);
  assert.throws(() => reportDateRangeTs.reportDefaultRange('2026-02-30'), TypeError);

  // 2. reports-bootstrap-read.ts
  assert.throws(() => reportsBootstrapTs.projectReportsBootstrap(null, TODAY), TypeError);
  const rptBoot = reportsBootstrapTs.projectReportsBootstrap({ 'Shop Name': 'Demo', 'Currency Symbol': '৳' }, TODAY);
  assert.equal(rptBoot.shopName, 'Demo');
  assert.equal(rptBoot.reportTypes.length, 6);

  // 3. sales-report-read.ts
  assert.throws(() => salesReportTs.projectSalesReport(null, {}, TODAY), TypeError);
  assert.equal(
    salesReportTs.projectSalesReport({ allSales: [], salesReturnItems: [], settlementsByInvoice: {} }, {}, TODAY).totals.invoices,
    0,
  );

  // 4. purchase-report-read.ts
  assert.throws(() => purchaseReportTs.projectPurchaseReport(null, {}, TODAY), TypeError);
  assert.equal(
    purchaseReportTs.projectPurchaseReport({ activePurchases: [], purchaseReturnItems: [], settlementsByPurchase: {} }, {}, TODAY).totals.purchases,
    0,
  );

  // 5. stock-report-read.ts
  assert.throws(() => stockReportTs.projectStockReport(null), TypeError);
  assert.equal(stockReportTs.projectStockReport({ activeProducts: [], stockLots: [] }).totals.products, 0);

  // 6. cash-bank-report-read.ts
  assert.throws(() => cashBankReportTs.projectCashBankReport(null, {}, TODAY), TypeError);
  assert.equal(
    cashBankReportTs.projectCashBankReport({ cashRows: [], bankRows: [], bankAccounts: [] }, {}, TODAY).combined.closing,
    0,
  );

  // 7. profit-report-read.ts
  assert.throws(() => profitReportTs.projectProfitReport(null, {}, TODAY), TypeError);
  assert.equal(
    profitReportTs.projectProfitReport(
      {
        allSales: [],
        saleItems: [],
        saleReturnItems: [],
        lotConsumptions: [],
        vendorSourcing: [],
        expenses: [],
        saleBundleComponents: [],
        settlementDiscount: { customerDiscountGiven: 0, supplierDiscountReceived: 0, netProfitImpact: 0 },
      },
      {},
      TODAY,
    ).totals.netProfit,
    0,
  );

  // 8. balance-sheet-report-read.ts
  assert.throws(() => balanceSheetReportTs.projectBalanceSheetReport(null, TODAY), TypeError);
  assert.equal(
    balanceSheetReportTs.projectBalanceSheetReport(
      {
        activeCashRows: [],
        bankAccounts: [],
        stockLots: [],
        financeSummary: { ownerCapital: 0, outstandingLoan: 0 },
      },
      TODAY,
    ).assets.total,
    0,
  );

  // 9–11. dashboard-daily-activity.ts, dashboard-due-stock.ts, dashboard-contract.ts
  const emptyDash = {
    sales: [],
    salesReturnItems: [],
    customerLedger: [],
    expenses: [],
    purchases: [],
    customers: [],
    suppliers: [],
    products: [],
    financeSummary: { borrowerReceivable: 0, outstandingLoan: 0 },
    cashBalance: 0,
    currencySymbol: '৳',
  };
  assert.throws(() => dashboardDailyActivityTs.projectDashboardDailyActivity(null, TODAY), TypeError);
  assert.equal(dashboardDailyActivityTs.projectDashboardDailyActivity(emptyDash, TODAY).todaySalesTotal, 0);
  assert.throws(() => dashboardDueStockTs.projectDashboardDueStock(null), TypeError);
  assert.equal(dashboardDueStockTs.projectDashboardDueStock(emptyDash).lowStockCount, 0);
  assert.throws(() => dashboardContractTs.projectDashboardStats(null, TODAY), TypeError);
  assert.equal(dashboardContractTs.projectDashboardStats(emptyDash, TODAY).currencySymbol, '৳');

  // 12. settings-invoice-bootstrap-read.ts
  assert.throws(() => settingsInvoiceBootstrapTs.projectSettingsBootstrap(null, []), TypeError);
  assert.deepEqual(settingsInvoiceBootstrapTs.projectSettingsBootstrap({}, []), { settings: {}, bankAccounts: [] });
  assert.deepEqual(settingsInvoiceBootstrapTs.projectInvoiceDesignBootstrap({}, ''), { settings: {}, logoDataUri: '' });

  // 13. settings-update-preflight.ts
  assert.equal(settingsUpdatePreflightTs.planSettingsUpdate(null, []).success, false);
  assert.equal(settingsUpdatePreflightTs.planSettingsUpdate({ 'Shop Name': 'HisabIQ' }, []).success, true);

  // 14. mvp-pos-v2-sale-intent.ts
  assert.throws(() => mvpPosSaleIntentTs.normalizeMvpPosV2SaleIntent({}), TypeError);

  // 15. sales-management-list-read.ts
  assert.throws(() => salesManagementListTs.projectSalesManagementList({}, { canViewSales: false }), /Permission denied/);
  assert.deepEqual(
    salesManagementListTs.projectSalesManagementList(
      {
        sales: [],
        items: [],
        returnItems: [],
        sessions: [],
        bundleComponents: [],
        saleItemLots: [],
        vendorSourcing: [],
        settlementsByInvoice: {},
      },
      { canViewSales: true, canViewProfit: false },
    ),
    [],
  );

  // Regression: string money fields without a settlement entry must still coerce to numbers
  const stringMoneyRows = salesManagementListTs.projectSalesManagementList(
    {
      sales: [
        {
          'Invoice ID': 'INV-000001',
          Date: TODAY,
          Time: '12:00:00',
          'Created At': `${TODAY}T12:00:00Z`,
          'Customer ID': '',
          'Customer Name': 'Walk-in',
          'Customer Phone': '',
          Subtotal: '100.00',
          'Grand Total': '100.00',
          'Paid Amount': '100.00',
          'Due Amount': '0.00',
          'Payment Status': 'Paid',
          'Is Deleted': 'FALSE',
        },
        {
          'Invoice ID': 'INV-000002',
          Date: TODAY,
          Time: '11:00:00',
          'Created At': `${TODAY}T11:00:00Z`,
          'Customer ID': '',
          'Customer Name': 'Walk-in Partial',
          'Customer Phone': '',
          Subtotal: '100.00',
          'Grand Total': '100.00',
          'Paid Amount': '60.00',
          'Due Amount': '40.00',
          'Payment Status': 'Partial',
          'Is Deleted': 'FALSE',
        },
      ],
      items: [
        { 'Invoice ID': 'INV-000001', 'Product ID': 'PRD-000001', Quantity: 1 },
        { 'Invoice ID': 'INV-000002', 'Product ID': 'PRD-000001', Quantity: 1 },
      ],
      returnItems: [],
      sessions: [],
      bundleComponents: [],
      saleItemLots: [],
      vendorSourcing: [],
      settlementsByInvoice: {},
    },
    { canViewSales: true, canViewProfit: false },
  );
  assert.equal(stringMoneyRows.length, 2);
  assert.strictEqual(stringMoneyRows[0].invoiceId, 'INV-000001');
  assert.strictEqual(stringMoneyRows[0].grandTotal, 100);
  assert.strictEqual(stringMoneyRows[0].paidAmount, 100);
  assert.strictEqual(stringMoneyRows[0].dueAmount, 0);
  assert.strictEqual(stringMoneyRows[0].customerCreditUsed, 0);
  assert.strictEqual(stringMoneyRows[1].invoiceId, 'INV-000002');
  assert.strictEqual(stringMoneyRows[1].grandTotal, 100);
  assert.strictEqual(stringMoneyRows[1].paidAmount, 60);
  assert.strictEqual(stringMoneyRows[1].dueAmount, 40);
  assert.strictEqual(stringMoneyRows[1].customerCreditUsed, 0);
});

test('M13-MOD2b RED/GREEN (M13-F02 & M13-F06): 126+ backend .ts files pass Node 22 strip + GAS audit and zero c.req.query in src/modules/*.ts', async () => {
  const tsFiles = await collectBackendTsFiles(join(ROOT, 'src'));
  assert.ok(tsFiles.length >= 126, `Expected at least 126 migrated backend .ts files, found ${tsFiles.length}`);

  const strippedSources = {};
  for (const relPath of tsFiles) {
    const raw = await readFile(join(ROOT, relPath), 'utf8');
    if (relPath.startsWith('src/modules/')) {
      assert.doesNotMatch(
        raw,
        /\bc\.req\.query\b/,
        `${relPath} must never call c.req.query (protectLogin rejects URL query strings fail-closed)`,
      );
    }
    const stripped = stripTypeScriptTypes(raw, { mode: 'strip' });
    strippedSources[relPath.replace(/\.ts$/, '.ts-audit.js')] = stripped;
  }

  const gasAudit = auditMigratedM03GasRuntime(strippedSources);
  assert.equal(gasAudit.status, 'MIGRATED_BACKEND_NO_DIRECT_GAS_RUNTIME');
  assert.equal(gasAudit.files, tsFiles.length);
  assert.equal(gasAudit.violations, 0);
});
