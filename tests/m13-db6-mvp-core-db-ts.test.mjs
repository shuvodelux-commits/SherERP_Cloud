// M13-DB6 RED/GREEN TDD suite: direct zero-shim strict TypeScript migration
// for the 7 MVP core Owner DB modules under src/db/.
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
import * as productCreateTs from '../src/db/m03-owner-product-create.ts';
import * as supplierCreateTs from '../src/db/m03-owner-supplier-create.ts';
import * as cashSaleTs from '../src/db/m03-owner-mvp-cash-sale.ts';
import * as cashReturnTs from '../src/db/m03-owner-mvp-cash-return.ts';
import * as mvpPurchaseTs from '../src/db/m03-owner-mvp-purchase.ts';
import * as pilotLedgerReadTs from '../src/db/m03-owner-pilot-ledger-read.ts';
import * as supplierCashPayTs from '../src/db/m08-owner-supplier-cash-pay.ts';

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

test('M13-DB6 RED/GREEN: tsconfig.json includes all 7 DB6 MVP core Owner DB modules', () => {
  const tsconfig = JSON.parse(readRepoFile('tsconfig.json'));
  assert.ok(Array.isArray(tsconfig.include));
  for (const pattern of [
    'src/db/m03-owner-product-create.ts',
    'src/db/m03-owner-supplier-create.ts',
    'src/db/m03-owner-mvp-cash-sale.ts',
    'src/db/m03-owner-mvp-cash-return.ts',
    'src/db/m03-owner-mvp-purchase.ts',
    'src/db/m03-owner-pilot-ledger-read.ts',
    'src/db/m08-owner-supplier-cash-pay.ts',
  ]) {
    assert.ok(
      tsconfig.include.includes(pattern),
      `tsconfig.json include must contain "${pattern}"`,
    );
  }
});

test('M13-DB6 RED/GREEN: all 7 DB6 modules are migrated directly to strict erasable .ts with zero legacy .js files', () => {
  const modules = [
    [
      'src/db/m03-owner-product-create',
      productCreateTs,
      ['CLEAN_PRODUCT_SOURCE', 'createOwnerProduct', 'validateOwnerProductDraft'],
    ],
    [
      'src/db/m03-owner-supplier-create',
      supplierCreateTs,
      ['createOwnerSupplier', 'readOwnerSupplierBootstrap', 'recordOwnerSupplierOpening'],
    ],
    [
      'src/db/m03-owner-mvp-cash-sale',
      cashSaleTs,
      [
        'OwnerSalesHistoryLimitError',
        'ownerInvoiceSequence',
        'ownerSalesSchemaReady',
        'postOwnerCashSale',
        'readOwnerCashSaleInvoice',
        'readOwnerPosBootstrap',
        'readOwnerSalesManagement',
      ],
    ],
    [
      'src/db/m03-owner-mvp-cash-return',
      cashReturnTs,
      ['postOwnerCashReturn', 'readOwnerInvoiceForReturn', 'searchOwnerInvoicesForReturn'],
    ],
    [
      'src/db/m03-owner-mvp-purchase',
      mvpPurchaseTs,
      [
        'closeOwnerCashSession',
        'openOwnerCashSession',
        'postOwnerCreditPurchase',
        'readOwnerCashOpeningSuggestion',
        'readOwnerCashSession',
        'readOwnerPurchaseBootstrap',
        'readOwnerPurchaseDetail',
        'readOwnerPurchaseHistory',
      ],
    ],
    [
      'src/db/m03-owner-pilot-ledger-read',
      pilotLedgerReadTs,
      ['readOwnerPilotCashBook', 'readOwnerPilotSupplierPurchaseLedger'],
    ],
    [
      'src/db/m08-owner-supplier-cash-pay',
      supplierCashPayTs,
      ['postOwnerSupplierCashPayment', 'readOwnerSupplierCashPayments'],
    ],
  ];

  for (const [basePath, tsMod, expectedExports] of modules) {
    assert.equal(existsSync(join(ROOT, `${basePath}.ts`)), true, `Missing migrated ${basePath}.ts`);
    assert.equal(existsSync(join(ROOT, `${basePath}.js`)), false, `Legacy ${basePath}.js must be removed`);
    assert.deepEqual(Object.keys(tsMod).sort(), expectedExports.slice().sort());
  }
});

test('M13-DB6 RED/GREEN: all 7 migrated DB6 .ts modules preserve exact fail-closed runtime contracts under Node 22 strip-types', async () => {
  // 1. m03-owner-product-create.ts
  assert.ok(productCreateTs.CLEAN_PRODUCT_SOURCE.includes('legacy_product_snapshots'));
  assert.equal(productCreateTs.validateOwnerProductDraft(null), null);
  assert.equal((await productCreateTs.createOwnerProduct(null, { input: null })).status, 'invalid');

  // 2. m03-owner-supplier-create.ts
  assert.equal((await supplierCreateTs.createOwnerSupplier(null, { input: null })).status, 'invalid');
  assert.equal(
    (await supplierCreateTs.recordOwnerSupplierOpening(null, {
      supplierId: 'bad',
      openingBalance: 'bad',
      operationId: 'bad',
    })).status,
    'invalid',
  );

  // 3. m03-owner-mvp-cash-sale.ts
  assert.ok(new cashSaleTs.OwnerSalesHistoryLimitError('limit') instanceof Error);
  assert.equal(cashSaleTs.ownerInvoiceSequence('bad'), null);
  assert.equal(cashSaleTs.ownerInvoiceSequence('INV-000001'), 1);
  assert.equal(await cashSaleTs.readOwnerCashSaleInvoice(null, 'bad'), null);
  await assert.rejects(() => cashSaleTs.readOwnerPosBootstrap(null, { shopName: '' }), TypeError);
  assert.equal((await cashSaleTs.postOwnerCashSale(null, { operationId: 'bad' })).status, 'invalid');

  // 4. m03-owner-mvp-cash-return.ts
  assert.equal(await cashReturnTs.readOwnerInvoiceForReturn(null, 'bad'), null);
  assert.deepEqual(await cashReturnTs.searchOwnerInvoicesForReturn(null, ''), []);
  assert.equal((await cashReturnTs.postOwnerCashReturn(null, { operationId: 'bad' })).status, 'invalid');

  // 5. m03-owner-mvp-purchase.ts
  assert.equal((await mvpPurchaseTs.openOwnerCashSession(null, { operationId: 'bad' })).status, 'invalid');
  assert.equal((await mvpPurchaseTs.closeOwnerCashSession(null, { operationId: 'bad' })).status, 'invalid');
  assert.equal((await mvpPurchaseTs.postOwnerCreditPurchase(null, { operationId: 'bad' })).status, 'invalid');
  assert.equal(await mvpPurchaseTs.readOwnerPurchaseDetail(null, 'bad'), null);

  // 6. m03-owner-pilot-ledger-read.ts
  assert.equal(await pilotLedgerReadTs.readOwnerPilotSupplierPurchaseLedger(null, 'bad'), null);

  // 7. m08-owner-supplier-cash-pay.ts
  assert.equal((await supplierCashPayTs.postOwnerSupplierCashPayment(null, { operationId: 'bad' })).status, 'invalid');
  assert.equal((await supplierCashPayTs.readOwnerSupplierCashPayments(null, { supplierId: 'bad' })).status, 'invalid');
});

test('M13-DB6 RED/GREEN (M13-F02, M13-F06 & M13-DB-F01): 101+ backend .ts files pass Node 22 strip + GAS audit, and Run2 D1 audit covers all 7 src/db/*.ts files', async () => {
  const tsFiles = await collectBackendTsFiles(join(ROOT, 'src'));
  assert.ok(tsFiles.length >= 101, `Expected at least 101 migrated backend .ts files, found ${tsFiles.length}`);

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

  // Verify M13-DB0 Run2 D1 terminal await-safety audit covers all 7 newly migrated src/db/*.ts files
  const privateSources = await readM03PrivateRuntimeSources();
  for (const relPath of [
    'src/db/m03-owner-product-create.ts',
    'src/db/m03-owner-supplier-create.ts',
    'src/db/m03-owner-mvp-cash-sale.ts',
    'src/db/m03-owner-mvp-cash-return.ts',
    'src/db/m03-owner-mvp-purchase.ts',
    'src/db/m03-owner-pilot-ledger-read.ts',
    'src/db/m08-owner-supplier-cash-pay.ts',
  ]) {
    assert.ok(Object.hasOwn(privateSources, relPath), `Run2 audit must include ${relPath}`);
  }
  const run2Audit = auditM03PrivateD1Terminals(privateSources);
  assert.equal(run2Audit.status, 'M03_PRIVATE_D1_TERMINALS_AWAITED');
  assert.equal(run2Audit.violations, 0);
});
