// M13-MOD2a RED/GREEN TDD suite: direct zero-shim strict TypeScript migration
// for the 10 active Daybook projection modules under src/modules/.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { auditMigratedM03GasRuntime } from '../scripts/audit-m03-forbidden-gas-runtime.mjs';
import * as bootstrapTs from '../src/modules/daybook-bootstrap-read.ts';
import * as completeSnapshotTs from '../src/modules/daybook-complete-snapshot.ts';
import * as salesPurchasesTs from '../src/modules/daybook-sales-purchases.ts';
import * as returnsTs from '../src/modules/daybook-returns.ts';
import * as partySettlementsTs from '../src/modules/daybook-party-settlements.ts';
import * as expenseFinanceTs from '../src/modules/daybook-expense-finance.ts';
import * as bankDedupTs from '../src/modules/daybook-bank-dedup.ts';
import * as transfersStockTs from '../src/modules/daybook-transfers-stock.ts';
import * as runningCashTs from '../src/modules/daybook-running-cash.ts';
import * as windowTotalsTs from '../src/modules/daybook-window-totals.ts';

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

const MOD2A_MODULES = [
  ['src/modules/daybook-bootstrap-read', bootstrapTs, ['projectDayBookBootstrap']],
  ['src/modules/daybook-complete-snapshot', completeSnapshotTs, ['projectDayBookCompleteSnapshot']],
  ['src/modules/daybook-sales-purchases', salesPurchasesTs, ['projectDayBookSalesPurchases']],
  ['src/modules/daybook-returns', returnsTs, ['projectDayBookReturnRows']],
  ['src/modules/daybook-party-settlements', partySettlementsTs, ['projectDayBookPartySettlements']],
  ['src/modules/daybook-expense-finance', expenseFinanceTs, ['projectDayBookExpenseFinanceRows']],
  ['src/modules/daybook-bank-dedup', bankDedupTs, ['projectDayBookBankRows']],
  ['src/modules/daybook-transfers-stock', transfersStockTs, ['projectDayBookTransferStockRows']],
  ['src/modules/daybook-running-cash', runningCashTs, ['projectDayBookRunningCash']],
  ['src/modules/daybook-window-totals', windowTotalsTs, ['projectDayBookWindow']],
];

test('M13-MOD2a RED/GREEN: tsconfig.json includes all 10 Daybook projection modules', () => {
  const tsconfig = JSON.parse(readRepoFile('tsconfig.json'));
  assert.ok(Array.isArray(tsconfig.include));
  for (const [basePath] of MOD2A_MODULES) {
    const pattern = `${basePath}.ts`;
    assert.ok(
      tsconfig.include.includes(pattern),
      `tsconfig.json include must contain "${pattern}"`,
    );
  }
});

test('M13-MOD2a RED/GREEN: all 10 Daybook modules are migrated directly to strict erasable .ts with zero legacy .js files', () => {
  for (const [basePath, tsMod, expectedExports] of MOD2A_MODULES) {
    assert.equal(existsSync(join(ROOT, `${basePath}.ts`)), true, `Missing migrated ${basePath}.ts`);
    assert.equal(existsSync(join(ROOT, `${basePath}.js`)), false, `Legacy ${basePath}.js must be removed`);
    assert.deepEqual(Object.keys(tsMod).sort(), expectedExports.slice().sort());
  }
});

test('M13-MOD2a RED/GREEN: all 10 migrated Daybook .ts modules preserve exact fail-closed runtime contracts under Node 22 strip-types', () => {
  // 1. daybook-bootstrap-read.ts
  assert.throws(() => bootstrapTs.projectDayBookBootstrap(null, { Role: 'Administrator' }), TypeError);
  const boot = bootstrapTs.projectDayBookBootstrap(
    { 'Currency Symbol': '৳', 'Day Book Editable Days': 7 },
    { Role: 'Administrator' },
  );
  assert.equal(boot.currencySymbol, '৳');
  assert.equal(boot.editableDays, 7);
  assert.equal(boot.isAdmin, true);
  assert.equal(boot.modules.length, 12);

  // 2. daybook-window-totals.ts
  assert.throws(() => windowTotalsTs.projectDayBookWindow(null, {}, false), TypeError);
  const emptyWindow = windowTotalsTs.projectDayBookWindow([], {}, false);
  assert.deepEqual(emptyWindow, {
    rows: [],
    totals: { cashIn: 0, cashOut: 0, bankIn: 0, bankOut: 0, netCash: 0, netBank: 0 },
    isAdmin: false,
    count: 0,
  });

  // 3. daybook-running-cash.ts
  assert.throws(() => runningCashTs.projectDayBookRunningCash(null, []), TypeError);
  assert.deepEqual(runningCashTs.projectDayBookRunningCash([], []), []);

  // 4. daybook-sales-purchases.ts
  assert.throws(() => salesPurchasesTs.projectDayBookSalesPurchases(null), TypeError);
  assert.deepEqual(salesPurchasesTs.projectDayBookSalesPurchases({ sales: [], purchases: [] }), []);

  // 5. daybook-returns.ts
  assert.throws(() => returnsTs.projectDayBookReturnRows(null), TypeError);
  assert.deepEqual(
    returnsTs.projectDayBookReturnRows({ salesReturns: [], purchaseReturns: [], supplierLedgerRows: [] }),
    [],
  );

  // 6. daybook-party-settlements.ts
  assert.throws(() => partySettlementsTs.projectDayBookPartySettlements(null), TypeError);
  assert.deepEqual(
    partySettlementsTs.projectDayBookPartySettlements({ customerLedgerRows: [], supplierLedgerRows: [] }),
    [],
  );

  // 7. daybook-expense-finance.ts
  assert.throws(() => expenseFinanceTs.projectDayBookExpenseFinanceRows(null), TypeError);
  assert.deepEqual(
    expenseFinanceTs.projectDayBookExpenseFinanceRows({ expenses: [], financeTransactions: [] }),
    [],
  );

  // 8. daybook-bank-dedup.ts
  assert.throws(() => bankDedupTs.projectDayBookBankRows(null), TypeError);
  assert.deepEqual(
    bankDedupTs.projectDayBookBankRows({
      sales: [],
      purchases: [],
      expenses: [],
      customerPayments: [],
      customerAdvanceRefunds: [],
      supplierPayments: [],
      financeTransactions: [],
      bankTransfers: [],
      bankEntries: [],
    }),
    [],
  );

  // 9. daybook-transfers-stock.ts
  assert.throws(() => transfersStockTs.projectDayBookTransferStockRows(null), TypeError);
  assert.deepEqual(
    transfersStockTs.projectDayBookTransferStockRows({ bankTransfers: [], stockMovements: [] }),
    [],
  );

  // 10. daybook-complete-snapshot.ts
  assert.throws(() => completeSnapshotTs.projectDayBookCompleteSnapshot(null), TypeError);
  const emptySnap = completeSnapshotTs.projectDayBookCompleteSnapshot(
    {
      sales: [],
      salesReturns: [],
      purchases: [],
      purchaseReturns: [],
      customerLedgerRows: [],
      supplierLedgerRows: [],
      expenses: [],
      financeTransactions: [],
      bankTransfers: [],
      bankEntries: [],
      stockMovements: [],
      cashBookRows: [],
    },
    {},
    false,
  );
  assert.equal(emptySnap.count, 0);
  assert.equal(emptySnap.totals.netCash, 0);
  assert.equal(emptySnap.totals.netBank, 0);
});

test('M13-MOD2a RED/GREEN (M13-F02 & M13-F06): 111+ backend .ts files pass Node 22 strip + GAS audit and zero c.req.query in src/modules/*.ts', async () => {
  const tsFiles = await collectBackendTsFiles(join(ROOT, 'src'));
  assert.ok(tsFiles.length >= 111, `Expected at least 111 migrated backend .ts files, found ${tsFiles.length}`);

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
