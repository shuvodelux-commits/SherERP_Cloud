// M13-DB1b RED/GREEN TDD suite: direct zero-shim strict TypeScript migration
// for the final 5 active platform/support infra DB modules under src/db/.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { auditMigratedM03GasRuntime } from '../scripts/audit-m03-forbidden-gas-runtime.mjs';
import * as d1BindingTs from '../src/db/d1-binding.ts';
import * as portP2ShopSchemaTs from '../src/db/port-p2-shop-schema.ts';
import * as ownerReadyMigrationsTs from '../src/db/m03-owner-ready-shop-migrations.ts';
import * as supportProductCreateTs from '../src/db/m03-support-product-create.ts';
import * as approvedSupplierOverlayTs from '../src/db/m03-approved-supplier-overlay.ts';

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

const DB1B_MODULES = [
  ['src/db/d1-binding', d1BindingTs, ['requireD1Binding']],
  [
    'src/db/port-p2-shop-schema',
    portP2ShopSchemaTs,
    ['PORT_P2_SHOP_SCHEMA', 'matchesPortP2MigrationPrefix', 'readPortP2ShopCheckpoint'],
  ],
  [
    'src/db/m03-owner-ready-shop-migrations',
    ownerReadyMigrationsTs,
    ['OWNER_READY_SHOP_MIGRATION_PLAN', 'isOwnerReadyShopMigrationPlan'],
  ],
  ['src/db/m03-support-product-create', supportProductCreateTs, ['createSupportProduct']],
  [
    'src/db/m03-approved-supplier-overlay',
    approvedSupplierOverlayTs,
    [
      'matchesApprovedFirstDayOpeningSchemaOverlay',
      'matchesApprovedSupplierCashSchemaOverlay',
      'matchesApprovedSupplierOpeningSchemaOverlay',
      'matchesApprovedSupportProductSchemaOverlay',
    ],
  ],
];

test('M13-DB1b RED/GREEN: tsconfig.json includes the final 5 active src/db/* infra modules', () => {
  const tsconfig = JSON.parse(readRepoFile('tsconfig.json'));
  assert.ok(Array.isArray(tsconfig.include));
  for (const [basePath] of DB1B_MODULES) {
    const pattern = `${basePath}.ts`;
    assert.ok(
      tsconfig.include.includes(pattern),
      `tsconfig.json include must contain "${pattern}"`,
    );
  }
});

test('M13-DB1b RED/GREEN: all 5 DB1b infra modules are migrated directly to strict erasable .ts with zero legacy .js files', () => {
  for (const [basePath, tsMod, expectedExports] of DB1B_MODULES) {
    assert.equal(existsSync(join(ROOT, `${basePath}.ts`)), true, `Missing migrated ${basePath}.ts`);
    assert.equal(existsSync(join(ROOT, `${basePath}.js`)), false, `Legacy ${basePath}.js must be removed`);
    assert.deepEqual(Object.keys(tsMod).sort(), expectedExports.slice().sort());
  }
});

test('M13-DB1b RED/GREEN: all 5 migrated DB1b infra .ts modules preserve exact fail-closed runtime contracts under Node 22 strip-types', async () => {
  // 1. d1-binding.ts
  assert.throws(() => d1BindingTs.requireD1Binding(null), /D1 database binding unavailable/);
  assert.throws(() => d1BindingTs.requireD1Binding({}), /D1 database binding unavailable/);
  const fakeDb = { prepare() {} };
  assert.strictEqual(d1BindingTs.requireD1Binding({ DB: fakeDb }), fakeDb);

  // 2. port-p2-shop-schema.ts
  assert.match(portP2ShopSchemaTs.PORT_P2_SHOP_SCHEMA, /sqlite_schema/);
  assert.match(portP2ShopSchemaTs.PORT_P2_SHOP_SCHEMA, /port_p2_shop_migrations/);
  assert.equal(portP2ShopSchemaTs.matchesPortP2MigrationPrefix([], []), true);
  assert.equal(portP2ShopSchemaTs.matchesPortP2MigrationPrefix([], null), false);
  assert.equal(
    portP2ShopSchemaTs.matchesPortP2MigrationPrefix(
      [{ position: 1, name: 'a.sql', checksum: 'abc' }],
      [{ name: 'a.sql', checksum: 'abc' }],
    ),
    true,
  );
  assert.equal(
    portP2ShopSchemaTs.matchesPortP2MigrationPrefix(
      [{ position: 1, name: 'a.sql', checksum: 'wrong' }],
      [{ name: 'a.sql', checksum: 'abc' }],
    ),
    false,
  );
  await assert.rejects(
    () =>
      portP2ShopSchemaTs.readPortP2ShopCheckpoint({
        prepare() {
          return {};
        },
        async batch() {
          return [{ success: false }, { success: true, results: [{ schema: '[]' }] }];
        },
      }),
    /Shop schema evidence unavailable/,
  );

  // 3. m03-owner-ready-shop-migrations.ts
  assert.equal(ownerReadyMigrationsTs.OWNER_READY_SHOP_MIGRATION_PLAN.length, 13);
  assert.equal(Object.isFrozen(ownerReadyMigrationsTs.OWNER_READY_SHOP_MIGRATION_PLAN), true);
  assert.equal(
    ownerReadyMigrationsTs.isOwnerReadyShopMigrationPlan(
      ownerReadyMigrationsTs.OWNER_READY_SHOP_MIGRATION_PLAN,
    ),
    true,
  );
  assert.equal(ownerReadyMigrationsTs.isOwnerReadyShopMigrationPlan([]), false);
  assert.equal(ownerReadyMigrationsTs.isOwnerReadyShopMigrationPlan(null), false);

  // 4. m03-support-product-create.ts
  assert.deepEqual(await supportProductCreateTs.createSupportProduct({}, {}), { status: 'denied' });
  assert.deepEqual(await supportProductCreateTs.createSupportProduct(null, {}), { status: 'denied' });
  assert.deepEqual(
    await supportProductCreateTs.createSupportProduct(
      {
        M03_SUPPORT_WRITE_ENABLED: 'true',
        M03_SUPPORT_PRODUCT_WRITES_ENABLED: 'true',
        CONTROL_DB: { prepare() {} },
      },
      { grantId: '11111111-1111-4111-8111-111111111111', sessionToken: '', input: {} },
    ),
    { status: 'invalid' },
  );

  // 5. m03-approved-supplier-overlay.ts
  assert.equal(await approvedSupplierOverlayTs.matchesApprovedSupplierCashSchemaOverlay('', ''), false);
  assert.equal(await approvedSupplierOverlayTs.matchesApprovedSupplierCashSchemaOverlay(null, '[]'), false);
  assert.equal(await approvedSupplierOverlayTs.matchesApprovedFirstDayOpeningSchemaOverlay('{}', '{}'), false);
  assert.equal(await approvedSupplierOverlayTs.matchesApprovedSupplierOpeningSchemaOverlay('[]', '[]'), false);
  assert.equal(await approvedSupplierOverlayTs.matchesApprovedSupportProductSchemaOverlay('bad', 'bad'), false);
});

test('M13-DB1b RED/GREEN (M13-F02 & M13-F06): 146+ backend .ts files pass Node 22 strip + GAS audit and zero c.req.query in src/modules/*.ts', async () => {
  const tsFiles = await collectBackendTsFiles(join(ROOT, 'src'));
  assert.ok(tsFiles.length >= 146, `Expected at least 146 migrated backend .ts files, found ${tsFiles.length}`);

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
