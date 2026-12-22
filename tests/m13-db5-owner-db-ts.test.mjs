// M13-DB5 RED/GREEN TDD suite: direct zero-shim strict TypeScript migration
// for the final 3 large active V2 Owner DB modules under src/db/.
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
import * as productsMasterTs from '../src/db/m03-owner-products-master.ts';
import * as returnsEditsTs from '../src/db/m03-owner-returns-edits.ts';
import * as fullTransactionsV2Ts from '../src/db/m03-owner-full-transactions-v2.ts';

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

test('M13-DB5 RED/GREEN: tsconfig.json includes all 3 DB5 Owner DB modules', () => {
  const tsconfig = JSON.parse(readRepoFile('tsconfig.json'));
  assert.ok(Array.isArray(tsconfig.include));
  for (const pattern of [
    'src/db/m03-owner-products-master.ts',
    'src/db/m03-owner-returns-edits.ts',
    'src/db/m03-owner-full-transactions-v2.ts',
  ]) {
    assert.ok(
      tsconfig.include.includes(pattern),
      `tsconfig.json include must contain "${pattern}"`,
    );
  }
});

test('M13-DB5 RED/GREEN: all 3 DB5 modules are migrated directly to strict erasable .ts with zero legacy .js files', () => {
  const modules = [
    [
      'src/db/m03-owner-products-master',
      productsMasterTs,
      [
        'addOwnerProductCategory',
        'addOwnerProductUnit',
        'adjustOwnerProductStock',
        'correctOwnerStockLotCosts',
        'createOwnerProductWithMetadata',
        'deleteOwnerProductCategory',
        'deleteOwnerProductUnit',
        'readOwnerAllStockLots',
        'readOwnerProductLots',
        'readOwnerStockHistory',
        'readOwnerUnpricedStockLots',
        'setOwnerProductCategoryStatus',
        'setOwnerProductStatus',
        'setOwnerProductUnitStatus',
        'updateOwnerProduct',
        'updateOwnerProductCategory',
        'updateOwnerProductUnit',
      ],
    ],
    [
      'src/db/m03-owner-returns-edits',
      returnsEditsTs,
      [
        'completeOwnerPurchaseReturn',
        'completeOwnerReturnBatch',
        'deleteOwnerPurchaseReturn',
        'deleteOwnerSalesReturn',
        'readOwnerCustomerInvoicesForReturn',
        'readOwnerPurchaseForReturn',
        'readOwnerPurchaseForUpdate',
        'readOwnerPurchaseReturnDetail',
        'readOwnerPurchaseReturnHistory',
        'readOwnerReturnBatchDetail',
        'readOwnerReturnDetail',
        'readOwnerReturnHistory',
        'readOwnerSaleForUpdate',
        'searchOwnerCustomersForReturn',
        'searchOwnerPurchasesForReturn',
        'updateOwnerPurchase',
        'updateOwnerSale',
        'updateOwnerSalesReturn',
      ],
    ],
    [
      'src/db/m03-owner-full-transactions-v2',
      fullTransactionsV2Ts,
      [
        'deleteOwnerPurchaseV2',
        'deleteOwnerSupplierPaymentV2',
        'postOwnerFullPurchaseV2',
        'postOwnerFullSaleV2',
        'postOwnerSupplierPaymentV2',
        'readOwnerFullPurchasesV2',
        'readOwnerFullSalesV2',
        'readOwnerSupplierPaymentsV2',
        'updateOwnerPurchaseV2',
        'voidOwnerSaleV2',
      ],
    ],
  ];

  for (const [basePath, tsMod, expectedExports] of modules) {
    assert.equal(existsSync(join(ROOT, `${basePath}.ts`)), true, `Missing migrated ${basePath}.ts`);
    assert.equal(existsSync(join(ROOT, `${basePath}.js`)), false, `Legacy ${basePath}.js must be removed`);
    assert.deepEqual(Object.keys(tsMod).sort(), expectedExports.slice().sort());
  }
});

test('M13-DB5 RED/GREEN: all 3 migrated DB5 .ts modules preserve exact fail-closed runtime contracts under Node 22 strip-types', async () => {
  // 1. m03-owner-products-master.ts
  assert.equal((await productsMasterTs.createOwnerProductWithMetadata(null, { input: null })).status, 'invalid');
  assert.equal((await productsMasterTs.updateOwnerProduct(null, { productId: 'bad', payload: null })).status, 'invalid');
  assert.equal((await productsMasterTs.setOwnerProductStatus(null, { productId: 'bad', status: 'Bad' })).status, 'invalid');
  assert.equal((await productsMasterTs.adjustOwnerProductStock(null, { productId: 'bad' })).status, 'invalid');
  assert.equal((await productsMasterTs.addOwnerProductCategory(null, { name: '' })).status, 'invalid');
  assert.equal((await productsMasterTs.addOwnerProductUnit(null, { name: '' })).status, 'invalid');
  assert.equal((await productsMasterTs.correctOwnerStockLotCosts(null, { entries: [] })).status, 'invalid');

  // 2. m03-owner-returns-edits.ts
  await assert.rejects(() => returnsEditsTs.readOwnerPurchaseForUpdate(null, 'bad-id'), TypeError);
  assert.equal((await returnsEditsTs.updateOwnerPurchase(null, { purchaseId: 'bad', payload: null })).status, 'invalid');
  assert.equal((await returnsEditsTs.completeOwnerPurchaseReturn(null, { payload: null })).status, 'invalid');
  assert.equal((await returnsEditsTs.deleteOwnerPurchaseReturn(null, { returnId: 'bad' })).status, 'invalid');
  await assert.rejects(() => returnsEditsTs.readOwnerSaleForUpdate(null, 'bad-id'), TypeError);
  assert.equal((await returnsEditsTs.updateOwnerSale(null, { invoiceId: 'bad', payload: null })).status, 'invalid');
  assert.equal((await returnsEditsTs.completeOwnerReturnBatch(null, { payload: null })).status, 'invalid');
  assert.equal((await returnsEditsTs.updateOwnerSalesReturn(null, { payload: null })).status, 'invalid');
  assert.equal((await returnsEditsTs.deleteOwnerSalesReturn(null, { returnId: 'bad' })).status, 'invalid');

  // 3. m03-owner-full-transactions-v2.ts
  assert.equal((await fullTransactionsV2Ts.postOwnerFullSaleV2(null, { payload: null })).status, 'invalid');
  assert.equal((await fullTransactionsV2Ts.postOwnerFullPurchaseV2(null, { payload: null })).status, 'invalid');
  assert.equal((await fullTransactionsV2Ts.updateOwnerPurchaseV2(null, { purchaseId: 'bad', payload: null })).status, 'invalid');
  assert.equal((await fullTransactionsV2Ts.deleteOwnerPurchaseV2(null, { purchaseId: 'bad' })).status, 'invalid');
  assert.equal((await fullTransactionsV2Ts.postOwnerSupplierPaymentV2(null, { payload: null })).status, 'invalid');
  assert.equal((await fullTransactionsV2Ts.voidOwnerSaleV2(null, { invoiceId: 'bad' })).status, 'invalid');
  assert.equal((await fullTransactionsV2Ts.deleteOwnerSupplierPaymentV2(null, { paymentId: 'bad' })).status, 'invalid');
});

test('M13-DB5 RED/GREEN (M13-F02, M13-F06 & M13-DB-F01): 94+ backend .ts files pass Node 22 strip + GAS audit, and Run2 D1 audit covers all 3 src/db/*.ts files', async () => {
  const tsFiles = await collectBackendTsFiles(join(ROOT, 'src'));
  assert.ok(tsFiles.length >= 94, `Expected at least 94 migrated backend .ts files, found ${tsFiles.length}`);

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

  // Verify M13-DB0 Run2 D1 terminal await-safety audit covers all 3 newly migrated src/db/*.ts files
  const privateSources = await readM03PrivateRuntimeSources();
  for (const relPath of [
    'src/db/m03-owner-products-master.ts',
    'src/db/m03-owner-returns-edits.ts',
    'src/db/m03-owner-full-transactions-v2.ts',
  ]) {
    assert.ok(Object.hasOwn(privateSources, relPath), `Run2 audit must include ${relPath}`);
  }
  const run2Audit = auditM03PrivateD1Terminals(privateSources);
  assert.equal(run2Audit.status, 'M03_PRIVATE_D1_TERMINALS_AWAITED');
  assert.equal(run2Audit.violations, 0);
});
