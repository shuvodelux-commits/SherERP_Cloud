// M13-DB4 RED/GREEN TDD suite: direct zero-shim strict TypeScript migration
// for the 4 active V2 Owner DB bank-cash/analytics/expense-finance/delete-engine modules under src/db/.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { auditMigratedM03GasRuntime } from '../scripts/audit-m03-forbidden-gas-runtime.mjs';
import {
  auditM03PrivateD1Terminals,
  readM03PrivateRuntimeSources,
} from '../scripts/audit-m03-run2-acceptance.mjs';
import * as bankCashTs from '../src/db/m03-owner-bank-cash.ts';
import * as analyticsSnapshotTs from '../src/db/m03-owner-analytics-snapshot.ts';
import * as expenseFinanceTs from '../src/db/m03-owner-expense-finance.ts';
import * as deleteEngineTs from '../src/db/m03-owner-delete-engine.ts';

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

test('M13-DB4 RED/GREEN: tsconfig.json includes all 4 DB4 Owner DB modules', () => {
  const tsconfig = JSON.parse(readRepoFile('tsconfig.json'));
  assert.ok(Array.isArray(tsconfig.include));
  for (const pattern of [
    'src/db/m03-owner-bank-cash.ts',
    'src/db/m03-owner-analytics-snapshot.ts',
    'src/db/m03-owner-expense-finance.ts',
    'src/db/m03-owner-delete-engine.ts',
  ]) {
    assert.ok(
      tsconfig.include.includes(pattern),
      `tsconfig.json include must contain "${pattern}"`,
    );
  }
});

test('M13-DB4 RED/GREEN: all 4 DB4 modules are migrated directly to strict erasable .ts with zero legacy .js files', () => {
  const modules = [
    [
      'src/db/m03-owner-bank-cash',
      bankCashTs,
      [
        'CASH_BOOK_SOURCE_MODULES',
        'addOwnerBankAccount',
        'addOwnerBankManualEntry',
        'postOwnerCashBookEntry',
        'readOwnerBankAccountsBootstrap',
        'readOwnerBankLedger',
        'readOwnerBankLedgerBootstrap',
        'readOwnerBankTransfers',
        'readOwnerCashReconciliationCandidates',
        'readOwnerCashReconciliationRows',
        'readOwnerSalesBankAccounts',
        'readOwnerUnifiedCashBook',
        'reverseOwnerBankEntry',
        'saveOwnerCashReconciliationExplanation',
        'setOwnerBankAccountStatus',
        'transferOwnerBankAccounts',
        'updateOwnerBankAccount',
      ],
    ],
    [
      'src/db/m03-owner-analytics-snapshot',
      analyticsSnapshotTs,
      ['loadOwnerOperationalSnapshot'],
    ],
    [
      'src/db/m03-owner-expense-finance',
      expenseFinanceTs,
      [
        'FINANCE_TRANSACTION_SPECS',
        'addOwnerExpense',
        'addOwnerExpenseCategory',
        'addOwnerExpensePayee',
        'addOwnerFinancePerson',
        'addOwnerFinanceTransaction',
        'readOwnerExpenseBootstrap',
        'readOwnerExpenseDetail',
        'readOwnerExpenseLedger',
        'readOwnerExpensePayees',
        'readOwnerExpenseSettingsBootstrap',
        'readOwnerFinanceBootstrap',
        'readOwnerFinanceLedger',
        'setOwnerExpenseCategoryStatus',
        'setOwnerExpensePayeeStatus',
        'setOwnerFinancePersonStatus',
        'updateOwnerExpense',
        'updateOwnerExpenseCategory',
        'updateOwnerExpensePayee',
        'updateOwnerFinancePerson',
      ],
    ],
    [
      'src/db/m03-owner-delete-engine',
      deleteEngineTs,
      [
        'DELETABLE_MODULES',
        'DELETE_MODULE_KEYS',
        'DELETE_WINDOW_OPTIONS',
        'EDITABLE_KINDS',
        'deleteOwnerRecord',
        'readOwnerDeletableModules',
        'readOwnerDeletedRecords',
        'readOwnerRecordForEdit',
        'updateOwnerEditableRecord',
      ],
    ],
  ];

  for (const [basePath, tsMod, expectedExports] of modules) {
    assert.equal(existsSync(join(ROOT, `${basePath}.ts`)), true, `Missing migrated ${basePath}.ts`);
    assert.equal(existsSync(join(ROOT, `${basePath}.js`)), false, `Legacy ${basePath}.js must be removed`);
    assert.deepEqual(Object.keys(tsMod).sort(), expectedExports.slice().sort());
  }
});

test('M13-DB4 RED/GREEN: all 4 migrated DB4 .ts modules preserve exact fail-closed runtime contracts under Node 22 strip-types', async () => {
  // 1. m03-owner-bank-cash.ts
  assert.ok(bankCashTs.CASH_BOOK_SOURCE_MODULES.has('Expense'));
  assert.equal((await bankCashTs.addOwnerBankAccount(null, { payload: null })).status, 'invalid');
  assert.equal((await bankCashTs.updateOwnerBankAccount(null, { bankAccountId: 'bad', payload: null })).status, 'invalid');
  assert.equal((await bankCashTs.setOwnerBankAccountStatus(null, { bankAccountId: 'bad', status: 'Bad' })).status, 'invalid');
  assert.equal((await bankCashTs.transferOwnerBankAccounts(null, { payload: null })).status, 'invalid');
  assert.equal((await bankCashTs.addOwnerBankManualEntry(null, { payload: null })).status, 'invalid');
  assert.equal((await bankCashTs.reverseOwnerBankEntry(null, { entryId: 'bad' })).status, 'invalid');
  assert.equal((await bankCashTs.saveOwnerCashReconciliationExplanation(null, { sessionId: 'bad', phase: 'bad', entryIds: [] })).status, 'invalid');
  assert.equal((await bankCashTs.postOwnerCashBookEntry(null, { sourceModule: 'Bad', sourceId: '', debitPaisa: 0, creditPaisa: 0 })).status, 'invalid');

  // 2. m03-owner-analytics-snapshot.ts
  await assert.rejects(() => analyticsSnapshotTs.loadOwnerOperationalSnapshot(null), TypeError);

  // 3. m03-owner-expense-finance.ts
  assert.equal(expenseFinanceTs.FINANCE_TRANSACTION_SPECS['Loan Received'].balanceEffect, 1);
  assert.equal((await expenseFinanceTs.addOwnerExpenseCategory(null, { payload: null })).status, 'invalid');
  assert.equal((await expenseFinanceTs.addOwnerExpensePayee(null, { payload: null })).status, 'invalid');
  assert.equal((await expenseFinanceTs.addOwnerExpense(null, { payload: null })).status, 'invalid');
  await assert.rejects(() => expenseFinanceTs.readOwnerExpenseDetail(null, 'bad-id'), TypeError);
  assert.equal((await expenseFinanceTs.updateOwnerExpense(null, { expenseId: 'bad', payload: null })).status, 'invalid');
  assert.equal((await expenseFinanceTs.addOwnerFinancePerson(null, { payload: null })).status, 'invalid');
  assert.equal((await expenseFinanceTs.addOwnerFinanceTransaction(null, { payload: null })).status, 'invalid');

  // 4. m03-owner-delete-engine.ts
  assert.ok(deleteEngineTs.EDITABLE_KINDS.has('customer-payment'));
  assert.ok(deleteEngineTs.DELETE_MODULE_KEYS.has('sales'));
  assert.ok(Array.isArray(deleteEngineTs.readOwnerDeletableModules().modules));
  await assert.rejects(() => deleteEngineTs.readOwnerRecordForEdit(null, 'bad', 'ID-1'), TypeError);
  assert.equal((await deleteEngineTs.updateOwnerEditableRecord(null, { kind: 'bad', recordId: 'ID-1', payload: {} })).status, 'invalid');
  assert.equal((await deleteEngineTs.deleteOwnerRecord(null, { moduleKey: 'bad', recordId: 'ID-1' })).status, 'invalid');
});

test('M13-DB4 RED/GREEN (M13-F02, M13-F06 & M13-DB-F01): 91+ backend .ts files pass Node 22 strip + GAS audit, and Run2 D1 audit covers all 4 src/db/*.ts files', async () => {
  const tsFiles = await collectBackendTsFiles(join(ROOT, 'src'));
  assert.ok(tsFiles.length >= 91, `Expected at least 91 migrated backend .ts files, found ${tsFiles.length}`);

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

  // Verify M13-DB0 Run2 D1 terminal await-safety audit covers all 4 newly migrated src/db/*.ts files
  const privateSources = await readM03PrivateRuntimeSources();
  for (const relPath of [
    'src/db/m03-owner-bank-cash.ts',
    'src/db/m03-owner-analytics-snapshot.ts',
    'src/db/m03-owner-expense-finance.ts',
    'src/db/m03-owner-delete-engine.ts',
  ]) {
    assert.ok(Object.hasOwn(privateSources, relPath), `Run2 audit must include ${relPath}`);
  }
  const run2Audit = auditM03PrivateD1Terminals(privateSources);
  assert.equal(run2Audit.status, 'M03_PRIVATE_D1_TERMINALS_AWAITED');
  assert.equal(run2Audit.violations, 0);
});
