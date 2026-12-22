// M13-DB3 RED/GREEN TDD suite: direct zero-shim strict TypeScript migration
// for the 5 active V2 Owner DB catalog/parties/counter/staff-vendors modules under src/db/.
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
import * as catalogReadTs from '../src/db/m03-owner-catalog-read.ts';
import * as partiesReadTs from '../src/db/m03-owner-parties-read.ts';
import * as partiesWriteTs from '../src/db/m03-owner-parties-write.ts';
import * as partyCounterTs from '../src/db/m03-owner-party-counter.ts';
import * as staffVendorsTs from '../src/db/m03-owner-staff-vendors.ts';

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

test('M13-DB3 RED/GREEN: tsconfig.json includes all 5 DB3 Owner DB modules', () => {
  const tsconfig = JSON.parse(readRepoFile('tsconfig.json'));
  assert.ok(Array.isArray(tsconfig.include));
  for (const pattern of [
    'src/db/m03-owner-catalog-read.ts',
    'src/db/m03-owner-parties-read.ts',
    'src/db/m03-owner-parties-write.ts',
    'src/db/m03-owner-party-counter.ts',
    'src/db/m03-owner-staff-vendors.ts',
  ]) {
    assert.ok(
      tsconfig.include.includes(pattern),
      `tsconfig.json include must contain "${pattern}"`,
    );
  }
});

test('M13-DB3 RED/GREEN: all 5 DB3 modules are migrated directly to strict erasable .ts with zero legacy .js files', () => {
  const modules = [
    [
      'src/db/m03-owner-catalog-read',
      catalogReadTs,
      ['readCleanOwnerCatalog', 'readOwnerCatalog'],
    ],
    [
      'src/db/m03-owner-parties-read',
      partiesReadTs,
      [
        'PARTY_ROLES',
        'readOwnerPartiesDirectory',
        'readOwnerPartyDetail',
        'readOwnerPartyRoleLedger',
      ],
    ],
    [
      'src/db/m03-owner-parties-write',
      partiesWriteTs,
      [
        'addOwnerPartyNote',
        'createOwnerParty',
        'deleteOwnerParty',
        'deleteOwnerPartyNote',
        'searchOwnerPartyMatches',
        'setOwnerPartyOpening',
        'updateOwnerParty',
        'updateOwnerPartyNote',
      ],
    ],
    [
      'src/db/m03-owner-party-counter',
      partyCounterTs,
      [
        'deleteOwnerCustomer',
        'readOwnerCounterBootstrap',
        'readOwnerCounterCustomers',
        'readOwnerCounterSuppliers',
        'readOwnerCustomerDetail',
        'readOwnerCustomerLedgerPage',
        'readOwnerCustomerLedgerStatement',
        'readOwnerCustomerPaymentContext',
        'readOwnerInvoicePaymentContext',
        'readOwnerSupplierLedgerPage',
        'readOwnerSupplierLedgerStatement',
        'receiveOwnerCustomerPayment',
        'refundOwnerCustomerAdvance',
        'setOwnerSupplierStatus',
        'updateOwnerCustomer',
        'updateOwnerSupplier',
      ],
    ],
    [
      'src/db/m03-owner-staff-vendors',
      staffVendorsTs,
      [
        'addOwnerRole',
        'addOwnerVendor',
        'createOwnerUser',
        'deleteOwnerRole',
        'deleteOwnerUser',
        'readOwnerRolesBootstrap',
        'readOwnerUsersBootstrap',
        'readOwnerVendorDetail',
        'readOwnerVendorsBootstrap',
        'recordOwnerVendorEntry',
        'resetOwnerUserPassword',
        'setOwnerRoleStatus',
        'setOwnerUserStatus',
        'setOwnerVendorStatus',
        'updateOwnerRole',
        'updateOwnerUser',
        'updateOwnerVendor',
      ],
    ],
  ];

  for (const [basePath, tsMod, expectedExports] of modules) {
    assert.equal(existsSync(join(ROOT, `${basePath}.ts`)), true, `Missing migrated ${basePath}.ts`);
    assert.equal(existsSync(join(ROOT, `${basePath}.js`)), false, `Legacy ${basePath}.js must be removed`);
    assert.deepEqual(Object.keys(tsMod).sort(), expectedExports.slice().sort());
  }
});

test('M13-DB3 RED/GREEN: all 5 migrated DB3 .ts modules preserve exact fail-closed runtime contracts under Node 22 strip-types', async () => {
  // 1. m03-owner-catalog-read.ts
  await assert.rejects(() => catalogReadTs.readOwnerCatalog(null), /Owner catalog unavailable/);

  // 2. m03-owner-parties-read.ts
  assert.deepEqual([...partiesReadTs.PARTY_ROLES], [
    'Customer', 'Supplier', 'Vendor', 'Lender', 'Borrower', 'Payee', 'Owner',
  ]);
  await assert.rejects(() => partiesReadTs.readOwnerPartyDetail(null, 'bad-id'), TypeError);
  await assert.rejects(() => partiesReadTs.readOwnerPartyRoleLedger(null, 'PTY-000001', 'BadRole'), TypeError);

  // 3. m03-owner-parties-write.ts
  assert.deepEqual(await partiesWriteTs.searchOwnerPartyMatches(null, { name: 'a', phone: '1' }), []);
  assert.equal((await partiesWriteTs.createOwnerParty(null, { input: null })).status, 'invalid');
  assert.equal((await partiesWriteTs.updateOwnerParty(null, { partyId: 'bad' })).status, 'invalid');
  assert.equal((await partiesWriteTs.addOwnerPartyNote(null, { partyId: 'bad', text: '' })).status, 'invalid');
  assert.equal((await partiesWriteTs.setOwnerPartyOpening(null, { partyId: 'bad' })).status, 'invalid');
  assert.equal((await partiesWriteTs.deleteOwnerParty(null, { partyId: 'bad' })).status, 'invalid');

  // 4. m03-owner-party-counter.ts
  await assert.rejects(() => partyCounterTs.readOwnerCustomerDetail(null, 'bad-id'), TypeError);
  await assert.rejects(() => partyCounterTs.readOwnerInvoicePaymentContext(null, 'bad-id'), TypeError);
  assert.equal((await partyCounterTs.updateOwnerCustomer(null, { customerId: 'bad' })).status, 'invalid');
  assert.equal((await partyCounterTs.deleteOwnerCustomer(null, { customerId: 'bad' })).status, 'invalid');
  assert.equal((await partyCounterTs.receiveOwnerCustomerPayment(null, { customerId: 'bad', amount: 0 })).status, 'invalid');
  assert.equal((await partyCounterTs.refundOwnerCustomerAdvance(null, { customerId: 'bad', amount: 0 })).status, 'invalid');
  assert.equal((await partyCounterTs.updateOwnerSupplier(null, { supplierId: 'bad' })).status, 'invalid');
  assert.equal((await partyCounterTs.setOwnerSupplierStatus(null, { supplierId: 'bad', status: 'Bad' })).status, 'invalid');

  // 5. m03-owner-staff-vendors.ts
  await assert.rejects(() => staffVendorsTs.readOwnerVendorDetail(null, 'bad-id'), TypeError);
  assert.equal((await staffVendorsTs.addOwnerRole(null, { payload: null })).status, 'invalid');
  assert.equal((await staffVendorsTs.createOwnerUser(null, { payload: null })).status, 'invalid');
  assert.equal((await staffVendorsTs.addOwnerVendor(null, { payload: null })).status, 'invalid');
  assert.equal((await staffVendorsTs.recordOwnerVendorEntry(null, { vendorId: 'bad' })).status, 'invalid');
});

test('M13-DB3 RED/GREEN (M13-F02, M13-F06 & M13-DB-F01): 87+ backend .ts files pass Node 22 strip + GAS audit, and Run2 D1 audit covers all 5 src/db/*.ts files', async () => {
  const tsFiles = await collectBackendTsFiles(join(ROOT, 'src'));
  assert.ok(tsFiles.length >= 87, `Expected at least 87 migrated backend .ts files, found ${tsFiles.length}`);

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

  // Verify M13-DB0 Run2 D1 terminal await-safety audit covers all 5 newly migrated src/db/*.ts files
  const privateSources = await readM03PrivateRuntimeSources();
  for (const relPath of [
    'src/db/m03-owner-catalog-read.ts',
    'src/db/m03-owner-parties-read.ts',
    'src/db/m03-owner-parties-write.ts',
    'src/db/m03-owner-party-counter.ts',
    'src/db/m03-owner-staff-vendors.ts',
  ]) {
    assert.ok(Object.hasOwn(privateSources, relPath), `Run2 audit must include ${relPath}`);
  }
  const run2Audit = auditM03PrivateD1Terminals(privateSources);
  assert.equal(run2Audit.status, 'M03_PRIVATE_D1_TERMINALS_AWAITED');
  assert.equal(run2Audit.violations, 0);
});
